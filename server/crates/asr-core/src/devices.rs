//! Device selection and the upload of a model's weights to a GPU backend.

use std::ptr;

use crate::{sys, Error, Result};

/// How a model is loaded: which GPU holds the weights, or the CPU, and how
/// many threads the CPU backend uses. Defaults honour the legacy per-crate
/// `*_CPU` and `*_THREADS` variables the host still forwards; an explicit
/// value wins.
#[derive(Debug, Clone, Copy, Default)]
pub struct LoadOptions {
    /// The n-th entry of [`gpu_devices`]: discrete GPUs first, then integrated
    /// ones. `None` takes the first one there is; with `force_cpu`, none at all.
    pub gpu_device: Option<usize>,
    pub force_cpu: bool,
    /// CPU threads for every CPU backend; 0 keeps the default.
    pub threads: usize,
}

impl LoadOptions {
    pub fn cpu() -> Self {
        Self {
            gpu_device: None,
            force_cpu: true,
            threads: 0,
        }
    }
}

/// The GPUs the backend registry exposes, discrete ones first and integrated
/// ones after, each group in registry order (GGML files unified-memory devices
/// such as NVIDIA GB10 under IGPU although they drive the GPU backend). The
/// order is the index space `LoadOptions::gpu_device` counts, so taking the
/// first entry means taking a discrete GPU whenever the host has one.
pub fn gpu_devices() -> Vec<sys::ggml_backend_dev_t> {
    // Called on every model load and by the host's device dialog, so the
    // registry is populated by the crate's once-guarded loader instead of a
    // backend load per call.
    crate::runtime::load_backends_once();
    let mut discrete = Vec::new();
    let mut integrated = Vec::new();
    // SAFETY: the once-guarded loader above is the crate's single,
    // synchronized registry population; enumeration only reads it afterwards,
    // and the device handles it yields live for the process.
    unsafe {
        for index in 0..sys::ggml_backend_dev_count() {
            let device = sys::ggml_backend_dev_get(index);
            match sys::ggml_backend_dev_type(device) {
                sys::ggml_backend_dev_type_GGML_BACKEND_DEVICE_TYPE_GPU => discrete.push(device),
                sys::ggml_backend_dev_type_GGML_BACKEND_DEVICE_TYPE_IGPU => integrated.push(device),
                _ => {}
            }
        }
    }
    discrete.extend(integrated);
    discrete
}

fn pick_gpu_device(index: Option<usize>) -> Option<sys::ggml_backend_dev_t> {
    let devices = gpu_devices();
    match index {
        Some(index) => devices.get(index).copied(),
        None => devices.first().copied(),
    }
}

/// A model's weights duplicated on a GPU backend: the context holding the
/// copies, the buffer they live in, and the backend itself.
pub struct DeviceWeights {
    pub ctx: *mut sys::ggml_context,
    pub buffer: sys::ggml_backend_buffer_t,
    pub backend: sys::ggml_backend_t,
}

impl DeviceWeights {
    /// Uploads every tensor of `source` to the selected GPU, or returns
    /// `None` when the model stays on the CPU.
    ///
    /// # Safety
    ///
    /// `source` must be a live context holding the model's tensors for as
    /// long as the returned weights are used.
    pub unsafe fn load(
        source: *mut sys::ggml_context,
        options: LoadOptions,
        force_cpu_env: Option<&str>,
    ) -> Result<Option<Self>> {
        let mut tensors = Vec::new();
        let mut tensor = sys::ggml_get_first_tensor(source);
        while !tensor.is_null() {
            tensors.push(tensor);
            tensor = sys::ggml_get_next_tensor(source, tensor);
        }
        Self::upload(&tensors, options, force_cpu_env)
    }

    /// [`DeviceWeights::load`] for exactly `source`: a model loaded from a
    /// file hands the GGUF's named tensors, never the data blob its context
    /// also holds.
    ///
    /// # Safety
    ///
    /// `source` must hold live tensors for as long as the returned weights are used.
    pub unsafe fn upload(
        source: &[crate::ops::Tensor],
        options: LoadOptions,
        force_cpu_env: Option<&str>,
    ) -> Result<Option<Self>> {
        if options.force_cpu || force_cpu_env.is_some_and(|name| std::env::var_os(name).is_some()) {
            return Ok(None);
        }
        let Some(device) = pick_gpu_device(options.gpu_device) else {
            return Ok(None);
        };
        let backend = sys::ggml_backend_dev_init(device, ptr::null());
        if backend.is_null() {
            return Ok(None);
        }
        let count = source.len();
        tracing::debug!(count, backend = ?device_name(device), "uploading weights to the GPU");
        let ctx = sys::ggml_init(sys::ggml_init_params {
            mem_size: sys::ggml_tensor_overhead() * (count + 32),
            mem_buffer: ptr::null_mut(),
            no_alloc: true,
        });
        if ctx.is_null() {
            sys::ggml_backend_free(backend);
            return Err(Error::Ggml("device weight context"));
        }
        for &tensor in source {
            let copy = sys::ggml_dup_tensor(ctx, tensor);
            sys::ggml_set_name(copy, sys::ggml_get_name(tensor));
        }
        let buffer = sys::ggml_backend_alloc_ctx_tensors(ctx, backend);
        if buffer.is_null() {
            sys::ggml_free(ctx);
            sys::ggml_backend_free(backend);
            return Err(Error::Ggml("device weight buffer"));
        }
        for &src in source {
            let dst = sys::ggml_get_tensor(ctx, sys::ggml_get_name(src));
            if dst.is_null() {
                sys::ggml_backend_buffer_free(buffer);
                sys::ggml_free(ctx);
                sys::ggml_backend_free(backend);
                return Err(Error::Ggml("device weight lookup"));
            }
            sys::ggml_backend_tensor_set(dst, (*src).data, 0, sys::ggml_nbytes(src));
        }
        Ok(Some(Self { ctx, buffer, backend }))
    }
}

impl Drop for DeviceWeights {
    fn drop(&mut self) {
        // SAFETY: the buffer, context and backend were created by the loader
        // for this value alone and are released here once.
        unsafe {
            sys::ggml_backend_buffer_free(self.buffer);
            sys::ggml_free(self.ctx);
            sys::ggml_backend_free(self.backend);
        }
    }
}

unsafe fn device_name(device: sys::ggml_backend_dev_t) -> String {
    let name = sys::ggml_backend_dev_name(device);
    if name.is_null() {
        "unknown".into()
    } else {
        std::ffi::CStr::from_ptr(name).to_string_lossy().into_owned()
    }
}
