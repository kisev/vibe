//! The GGML runtime every model computes on: one CPU backend per process,
//! optional GPU backends from the registry, and the graph allocator a
//! family's encoder and decoder run through. The ASR families and the
//! support models (the VAD, the diarizer, the speaker embedder) all compute
//! here, so no crate keeps a private copy of this layer.

use std::ffi::CStr;
use std::ptr;
use std::sync::Once;

use crate::devices::{self, LoadOptions};
use crate::{sys, Error, Result};

/// What an input tensor receives for one execution.
#[derive(Clone, Copy)]
pub enum Input<'a> {
    F32(&'a [f32]),
    I32(&'a [i32]),
}

impl Input<'_> {
    fn bytes(&self) -> (*const std::ffi::c_void, usize) {
        match self {
            Input::F32(values) => (values.as_ptr().cast(), std::mem::size_of_val(*values)),
            Input::I32(values) => (values.as_ptr().cast(), std::mem::size_of_val(*values)),
        }
    }
}

/// A CPU or GPU backend a graph executes on, with the scheduler a split
/// graph needs when its nodes live on more than one backend.
pub struct CpuRuntime {
    backend: sys::ggml_backend_t,
    owned: bool,
    /// The backend's name as the registry spells it, for logs and device reports.
    name: String,
    scheduler: sys::ggml_backend_sched_t,
    scheduler_cpu: sys::ggml_backend_t,
}

impl CpuRuntime {
    pub fn new() -> Result<Self> {
        Self::with_threads(default_threads())
    }

    fn with_threads(threads: usize) -> Result<Self> {
        // SAFETY: the backend registry is loaded by `init_cpu_backend` itself
        // before it is read; a null result is checked on the next line.
        let backend = unsafe { init_cpu_backend(threads.min(i32::MAX as usize) as i32) };
        if backend.is_null() {
            Err(Error::Ggml("cpu backend init"))
        } else {
            // SAFETY: the live backend created above owns its name.
            let name = unsafe { backend_name(backend) };
            tracing::debug!(threads, backend = %name, "cpu backend");
            Ok(Self {
                backend,
                owned: true,
                name,
                scheduler: ptr::null_mut(),
                scheduler_cpu: ptr::null_mut(),
            })
        }
    }

    /// The backend's name (`CPU`, `CUDA0`, `Vulkan0`, …).
    pub fn name(&self) -> &str {
        &self.name
    }

    /// The raw backend handle, for a model that drives the backend directly
    /// for state a graph cannot own (the VAD's recurrent state).
    pub fn backend(&self) -> sys::ggml_backend_t {
        self.backend
    }

    /// Allocates the graph on first use, uploads `inputs` and computes it.
    ///
    /// # Safety
    ///
    /// `graph` must be a live graph whose input tensors accept the slices
    /// handed in, and the runtime must not be shared across threads.
    pub unsafe fn execute(&self, graph: &mut Graph, inputs: &[(*mut sys::ggml_tensor, &[f32])]) -> Result<()> {
        let inputs: Vec<(*mut sys::ggml_tensor, Input<'_>)> =
            inputs.iter().map(|&(tensor, values)| (tensor, Input::F32(values))).collect();
        self.execute_with(graph, &inputs)
    }

    /// [`CpuRuntime::execute`] for inputs of other element types, such as
    /// the diarizer's I32 position ids.
    ///
    /// # Safety
    ///
    /// Same as [`CpuRuntime::execute`].
    pub unsafe fn execute_with(&self, graph: &mut Graph, inputs: &[(*mut sys::ggml_tensor, Input<'_>)]) -> Result<()> {
        for &(tensor, input) in inputs {
            // `tensor_set` copies `size` bytes unconditionally; a mismatch
            // would write past the tensor's buffer across the FFI boundary.
            if input.bytes().1 != sys::ggml_nbytes(tensor) {
                return Err(Error::Ggml("input tensor size mismatch"));
            }
            sys::ggml_set_input(tensor);
        }
        if self.scheduler.is_null() {
            if graph.allocator.is_null() {
                graph.allocator = sys::ggml_gallocr_new(sys::ggml_backend_get_default_buffer_type(self.backend));
                if graph.allocator.is_null() || !sys::ggml_gallocr_alloc_graph(graph.allocator, graph.graph) {
                    // A failed allocation must not leave the half-built
                    // allocator behind: the next execution would skip this
                    // block and upload into tensors that have no buffer.
                    if !graph.allocator.is_null() {
                        sys::ggml_gallocr_free(graph.allocator);
                        graph.allocator = ptr::null_mut();
                    }
                    return Err(Error::Ggml("ggml_gallocr_alloc_graph"));
                }
            }
        } else if !graph.scheduled {
            // All encoder ops are GPU-compatible. Pinning nodes also gives
            // the scheduler a concrete buffer id before its allocation pass.
            sys::ggml_backend_sched_reset(self.scheduler);
            for index in 0..sys::ggml_graph_n_nodes(graph.graph) {
                sys::ggml_backend_sched_set_tensor_backend(
                    self.scheduler,
                    sys::ggml_graph_node(graph.graph, index),
                    self.backend,
                );
            }
            if !sys::ggml_backend_sched_alloc_graph(self.scheduler, graph.graph) {
                return Err(Error::Ggml("ggml_backend_sched_alloc_graph"));
            }
            graph.scheduled = true;
        }
        for &(tensor, input) in inputs {
            let (data, size) = input.bytes();
            sys::ggml_backend_tensor_set(tensor, data, 0, size);
        }
        let status = if self.scheduler.is_null() {
            sys::ggml_backend_graph_compute(self.backend, graph.graph)
        } else {
            sys::ggml_backend_sched_graph_compute(self.scheduler, graph.graph)
        };
        if status == sys::ggml_status_GGML_STATUS_SUCCESS {
            Ok(())
        } else {
            Err(Error::Ggml("ggml graph compute"))
        }
    }
}

/// A runtime on `backend` (the backend the weights live on), else a fresh
/// CPU backend with the configured thread count.
pub fn accelerated_runtime(backend: Option<sys::ggml_backend_t>) -> Result<CpuRuntime> {
    match backend {
        Some(backend) => {
            // SAFETY: the caller's live backend owns its name.
            let name = unsafe { backend_name(backend) };
            Ok(CpuRuntime {
                backend,
                owned: false,
                name,
                scheduler: ptr::null_mut(),
                scheduler_cpu: ptr::null_mut(),
            })
        }
        None => CpuRuntime::with_threads(default_threads()),
    }
}

/// Reads an F32 output tensor back to the host.
///
/// # Safety
///
/// `tensor` must be a live F32 tensor that was computed.
pub unsafe fn read_f32(tensor: *mut sys::ggml_tensor) -> Result<Vec<f32>> {
    if (*tensor).type_ != sys::ggml_type_GGML_TYPE_F32 {
        return Err(Error::Ggml("output tensor is not F32"));
    }
    let count = sys::ggml_nelements(tensor) as usize;
    let mut data = vec![0.0f32; count];
    sys::ggml_backend_tensor_get(tensor, data.as_mut_ptr().cast(), 0, count * std::mem::size_of::<f32>());
    Ok(data)
}

/// A backend's name as the registry spells it; `unknown` for a backend without one.
///
/// # Safety
///
/// `backend` must be a live backend.
pub unsafe fn backend_name(backend: sys::ggml_backend_t) -> String {
    let name = sys::ggml_backend_name(backend);
    if name.is_null() {
        "unknown".into()
    } else {
        CStr::from_ptr(name).to_string_lossy().into_owned()
    }
}

impl Drop for CpuRuntime {
    fn drop(&mut self) {
        // SAFETY: releasing the scheduler, its CPU backend and, when owned,
        // the backend this value created; nothing else references them.
        unsafe {
            if !self.scheduler.is_null() {
                sys::ggml_backend_sched_free(self.scheduler);
            }
            if !self.scheduler_cpu.is_null() {
                sys::ggml_backend_free(self.scheduler_cpu);
            }
            if self.owned {
                sys::ggml_backend_free(self.backend);
            }
        }
    }
}

static DEFAULT_THREADS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// The thread count every CPU backend uses from now on; 0 keeps the default.
pub fn set_default_threads(threads: usize) {
    DEFAULT_THREADS.store(threads, std::sync::atomic::Ordering::Relaxed);
}

/// The thread count a CPU backend is created with: the `ASR_CORE_THREADS`
/// variable first, because an operator sets it for the whole host, then the
/// count `set_default_threads` stored, else four fifths of the CPUs.
pub fn default_threads() -> usize {
    if let Some(threads) = std::env::var("ASR_CORE_THREADS")
        .ok()
        .and_then(|value| value.parse().ok())
        .filter(|threads: &usize| *threads > 0)
    {
        return threads;
    }
    let configured = DEFAULT_THREADS.load(std::sync::atomic::Ordering::Relaxed);
    if configured > 0 {
        return configured;
    }
    std::thread::available_parallelism()
        .map(|count| count.get())
        .map(|threads| (threads * 4 / 5).max(1))
        .unwrap_or(4)
}

/// Metadata arena for one graph context; ggml aborts the process rather than
/// returning an error when it runs out, so the arena is generous.
const GRAPH_META_BYTES: usize = 64 * 1024 * 1024;
/// Node ceiling for `ggml_new_graph_custom`; the largest family graph is
/// well under this.
const GRAPH_MAX_NODES: usize = 8192;

/// A graph under construction: its metadata context, the graph, and the
/// allocator the first execution reserves.
pub struct Graph {
    pub ctx: *mut sys::ggml_context,
    pub graph: *mut sys::ggml_cgraph,
    allocator: sys::ggml_gallocr_t,
    scheduled: bool,
}

impl Graph {
    pub fn new() -> Result<Self> {
        // SAFETY: the parameter block is fully initialised and asks ggml to
        // allocate its own buffer; the call only reads the block.
        let ctx = unsafe {
            sys::ggml_init(sys::ggml_init_params {
                mem_size: GRAPH_META_BYTES,
                mem_buffer: ptr::null_mut(),
                no_alloc: true,
            })
        };
        if ctx.is_null() {
            return Err(Error::Ggml("ggml_init"));
        }
        // SAFETY: `ctx` is the live context created above.
        let graph = unsafe { sys::ggml_new_graph_custom(ctx, GRAPH_MAX_NODES, false) };
        if graph.is_null() {
            // SAFETY: nothing else owns the context on the failure path.
            unsafe { sys::ggml_free(ctx) };
            return Err(Error::Ggml("ggml_new_graph_custom"));
        }
        Ok(Self {
            ctx,
            graph,
            allocator: ptr::null_mut(),
            scheduled: false,
        })
    }

    /// # Safety
    ///
    /// `tensor` must belong to this graph's context.
    pub unsafe fn output(&mut self, tensor: *mut sys::ggml_tensor) {
        sys::ggml_set_output(tensor);
        sys::ggml_build_forward_expand(self.graph, tensor);
    }
}

impl Drop for Graph {
    fn drop(&mut self) {
        // SAFETY: freeing the allocator and context this graph created, once,
        // after every tensor borrowed from them is gone.
        unsafe {
            if !self.allocator.is_null() {
                sys::ggml_gallocr_free(self.allocator);
            }
            sys::ggml_free(self.ctx)
        }
    }
}

/// Loads statically linked backends once per process (a no-op where the
/// registry is already populated by the linker).
pub(crate) fn load_backends_once() {
    static LOAD: Once = Once::new();
    // SAFETY: the registry is process-global and the `Once` makes this the
    // single, synchronized call that populates it.
    LOAD.call_once(|| unsafe { sys::ggml_backend_load_all() });
}

/// Sets the thread count through the backend registry; the direct
/// `ggml_backend_cpu_set_n_threads` symbol does not exist in
/// GGML_BACKEND_DL builds, where the CPU backend is a loadable module.
///
/// # Safety
///
/// `backend` must be a live backend whose device is registered.
unsafe fn set_backend_n_threads(backend: sys::ggml_backend_t, n_threads: i32) {
    let dev = sys::ggml_backend_get_device(backend);
    if dev.is_null() {
        return;
    }
    let reg = sys::ggml_backend_dev_backend_reg(dev);
    if reg.is_null() {
        return;
    }
    let addr = sys::ggml_backend_reg_get_proc_address(reg, c"ggml_backend_set_n_threads".as_ptr());
    if !addr.is_null() {
        let set_n_threads: sys::ggml_backend_set_n_threads_t = std::mem::transmute(addr);
        if let Some(set_n_threads) = set_n_threads {
            set_n_threads(backend, n_threads);
        }
    }
}

/// Registry-based CPU backend init (`ggml_backend_cpu_init` does not link
/// against GGML_BACKEND_DL builds).
///
/// # Safety
///
/// Loads the backend registry on first use; safe to call before the first
/// model is loaded.
unsafe fn init_cpu_backend(n_threads: i32) -> sys::ggml_backend_t {
    load_backends_once();
    let backend = sys::ggml_backend_init_by_type(sys::ggml_backend_dev_type_GGML_BACKEND_DEVICE_TYPE_CPU, ptr::null());
    if !backend.is_null() {
        set_backend_n_threads(backend, n_threads);
    }
    backend
}

/// Applies the thread count of `options` to every CPU backend from now on.
pub fn apply_threads(options: LoadOptions) {
    if options.threads > 0 {
        set_default_threads(options.threads);
    }
}

/// Confirms that the shared GGML backend registry is available.
pub fn backend_device_count() -> usize {
    // SAFETY: a pure registry query with no preconditions.
    unsafe { sys::ggml_backend_dev_count() }
}

/// The GPUs of the registry, exposed for the host's device list.
pub fn gpu_devices() -> Vec<sys::ggml_backend_dev_t> {
    devices::gpu_devices()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn executes_direct_ggml_graph() {
        // SAFETY: the test builds its own runtime and graph and frees them
        // through their owners.
        unsafe {
            let runtime = CpuRuntime::new().unwrap();
            let mut graph = Graph::new().unwrap();
            let a = sys::ggml_new_tensor_1d(graph.ctx, sys::ggml_type_GGML_TYPE_F32, 4);
            let b = sys::ggml_new_tensor_1d(graph.ctx, sys::ggml_type_GGML_TYPE_F32, 4);
            let out = sys::ggml_add(graph.ctx, a, b);
            graph.output(out);
            runtime
                .execute(&mut graph, &[(a, &[1.0, 2.0, 3.0, 4.0]), (b, &[10.0, 20.0, 30.0, 40.0])])
                .unwrap();
            let mut result = [0.0f32; 4];
            sys::ggml_backend_tensor_get(out, result.as_mut_ptr().cast(), 0, 16);
            assert_eq!(result, [11.0, 22.0, 33.0, 44.0]);
        }
    }

    #[test]
    fn refuses_an_input_whose_size_does_not_match_its_tensor() {
        // `tensor_set` copies blindly; the check is what keeps a short slice from writing past the buffer.
        // SAFETY: the test builds its own runtime and graph and frees them through their owners.
        unsafe {
            let runtime = CpuRuntime::new().unwrap();
            let mut graph = Graph::new().unwrap();
            let a = sys::ggml_new_tensor_1d(graph.ctx, sys::ggml_type_GGML_TYPE_F32, 4);
            let out = sys::ggml_add(graph.ctx, a, a);
            graph.output(out);

            let error = runtime.execute(&mut graph, &[(a, &[1.0, 2.0, 3.0])]).unwrap_err();
            assert!(error.to_string().contains("input tensor size mismatch"), "{error}");

            // The refused upload left the graph untouched, so it still computes.
            runtime.execute(&mut graph, &[(a, &[1.0, 2.0, 3.0, 4.0])]).unwrap();
            let mut result = [0.0f32; 4];
            sys::ggml_backend_tensor_get(out, result.as_mut_ptr().cast(), 0, 16);
            assert_eq!(result, [2.0, 4.0, 6.0, 8.0]);
        }
    }

    #[test]
    fn uploads_i32_inputs() {
        // The diarizer gathers position embeddings by I32 ids beside F32 inputs.
        // SAFETY: the test builds its own runtime and graph and frees them through their owners.
        unsafe {
            let runtime = CpuRuntime::new().unwrap();
            let mut graph = Graph::new().unwrap();
            // A 3-row table and the ids picking its third and first rows.
            let table = sys::ggml_new_tensor_2d(graph.ctx, sys::ggml_type_GGML_TYPE_F32, 2, 3);
            let ids = sys::ggml_new_tensor_1d(graph.ctx, sys::ggml_type_GGML_TYPE_I32, 2);
            let out = sys::ggml_get_rows(graph.ctx, table, ids);
            graph.output(out);
            runtime
                .execute_with(
                    &mut graph,
                    &[
                        (table, Input::F32(&[1.0, 2.0, 3.0, 4.0, 5.0, 6.0])),
                        (ids, Input::I32(&[2, 0])),
                    ],
                )
                .unwrap();

            assert_eq!(read_f32(out).unwrap(), [5.0, 6.0, 1.0, 2.0]);
            // An I32 tensor is not read as F32.
            assert!(read_f32(ids).is_err());
        }
    }

    #[test]
    fn names_its_backend() {
        // A fresh CPU backend reports the registry's spelling, as the device reports show it.
        let runtime = CpuRuntime::new().unwrap();
        assert!(!runtime.name().is_empty());
        assert!(!runtime.backend().is_null());
    }
}
