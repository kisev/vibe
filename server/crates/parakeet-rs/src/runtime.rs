use std::ptr;
use std::time::Instant;

use crate::{sys, Error, Result};

pub(crate) struct CpuRuntime {
    backend: sys::ggml_backend_t,
    owned: bool,
    scheduler: sys::ggml_backend_sched_t,
    scheduler_cpu: sys::ggml_backend_t,
}

static DEFAULT_THREADS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// The thread count every CPU backend of this crate uses from now on; 0
/// keeps the default.
pub fn set_default_threads(threads: usize) {
    DEFAULT_THREADS.store(threads, std::sync::atomic::Ordering::Relaxed);
}

fn default_threads() -> usize {
    if let Some(threads) = std::env::var("PARAKEET_THREADS")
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
            Ok(Self {
                backend,
                owned: true,
                scheduler: ptr::null_mut(),
                scheduler_cpu: ptr::null_mut(),
            })
        }
    }

    pub unsafe fn execute(&self, graph: &mut Graph, inputs: &[(*mut sys::ggml_tensor, &[f32])]) -> Result<()> {
        let started = Instant::now();
        let nodes = sys::ggml_graph_n_nodes(graph.graph);
        for &(tensor, _) in inputs {
            sys::ggml_set_input(tensor);
        }
        if self.scheduler.is_null() {
            if graph.allocator.is_null() {
                graph.allocator = sys::ggml_gallocr_new(sys::ggml_backend_get_default_buffer_type(self.backend));
                if graph.allocator.is_null() || !sys::ggml_gallocr_alloc_graph(graph.allocator, graph.graph) {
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
        for &(tensor, values) in inputs {
            sys::ggml_backend_tensor_set(tensor, values.as_ptr().cast(), 0, std::mem::size_of_val(values));
        }
        let status = if self.scheduler.is_null() {
            sys::ggml_backend_graph_compute(self.backend, graph.graph)
        } else {
            sys::ggml_backend_sched_graph_compute(self.scheduler, graph.graph)
        };
        if status == sys::ggml_status_GGML_STATUS_SUCCESS {
            eprintln!(
                "[parakeet][ggml] backend={} nodes={} inputs={} elapsed_ms={}",
                if self.owned { "cpu" } else { "gpu" },
                nodes,
                inputs.len(),
                started.elapsed().as_millis()
            );
            Ok(())
        } else {
            Err(Error::Ggml("ggml graph compute"))
        }
    }
}

pub(crate) fn accelerated_runtime(backend: Option<sys::ggml_backend_t>) -> Result<CpuRuntime> {
    match backend {
        Some(backend) => Ok(CpuRuntime {
            backend,
            owned: false,
            scheduler: ptr::null_mut(),
            scheduler_cpu: ptr::null_mut(),
        }),
        None => CpuRuntime::with_threads(default_threads()),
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

pub(crate) struct Graph {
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
                mem_size: 64 * 1024 * 1024,
                mem_buffer: ptr::null_mut(),
                no_alloc: true,
            })
        };
        if ctx.is_null() {
            return Err(Error::Ggml("ggml_init"));
        }
        // SAFETY: `ctx` is the live context created above.
        let graph = unsafe { sys::ggml_new_graph_custom(ctx, 8192, false) };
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

/// Loads dynamically-built backends once per process. A no-op on static
/// builds (macOS); on GGML_BACKEND_DL builds (x86 Linux/Windows) this picks
/// the best CPU-variant module for the running machine by cpuid score.
fn load_backends_once() {
    static LOAD: std::sync::Once = std::sync::Once::new();
    // SAFETY: the registry is process-global and the `Once` makes this the
    // single, synchronized call that populates it.
    LOAD.call_once(|| unsafe { sys::ggml_backend_load_all() });
}

/// Sets the thread count through the backend registry. The direct
/// `ggml_backend_cpu_set_n_threads` symbol does not exist in
/// GGML_BACKEND_DL builds, where the CPU backend is a loadable module.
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
/// # Safety
///
/// Loads the backend registry on first use; safe to call from any thread
/// before the first model is loaded.
unsafe fn init_cpu_backend(n_threads: i32) -> sys::ggml_backend_t {
    load_backends_once();
    let backend = sys::ggml_backend_init_by_type(sys::ggml_backend_dev_type_GGML_BACKEND_DEVICE_TYPE_CPU, std::ptr::null());
    if !backend.is_null() {
        set_backend_n_threads(backend, n_threads);
    }
    backend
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
                .execute(&mut graph, &[(a, &[1., 2., 3., 4.]), (b, &[4., 3., 2., 1.])])
                .unwrap();
            let mut values = [0.0f32; 4];
            sys::ggml_backend_tensor_get(out, values.as_mut_ptr().cast(), 0, 16);
            assert_eq!(values, [5.0f32; 4]);
        }
    }
}
