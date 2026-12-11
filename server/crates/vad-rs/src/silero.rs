//! The Silero VAD forward pass on ggml.
//!
//! A line-for-line port of whisper.cpp's `whisper_vad_build_graph` and
//! `whisper_vad_detect_speech` (whisper.cpp:4533-4667, 5104-5181) at the
//! pinned commit, so the per-window speech probabilities are bit-identical to
//! what `whisper_vad_segments_from_samples` computed. whisper.cpp forces the
//! VAD onto the CPU backend (whisper.cpp:4674), so this port does not carry a
//! GPU path at all. The backend and the graph allocator are the shared
//! runtime's; only the LSTM state and the graph itself are the VAD's own.

use std::ptr;

use asr_core::runtime::{read_f32, CpuRuntime, Graph};
use asr_core::sys;

use crate::model::{Model, Tensor};

pub(crate) struct Silero {
    /// The compute graph, allocated on its first execution and re-run for
    /// every window.
    graph: Graph,
    /// Field order is drop order: the graph, then the runtime, then the weights.
    runtime: CpuRuntime,
    model: Model,
    /// Context and buffer owning the LSTM hidden/cell state between windows;
    /// freed in `drop`, before the backend they were allocated on.
    state_ctx: *mut sys::ggml_context,
    state_buffer: sys::ggml_backend_buffer_t,
    frame: Tensor,
    prob: Tensor,
}

// SAFETY: the runtime, graph and contexts belong to this value alone and no
// method shares them across threads; `Send` only moves the whole owner.
unsafe impl Send for Silero {}

impl Drop for Silero {
    fn drop(&mut self) {
        // SAFETY: freeing the handles this value created, once, with no graph
        // or tensor left that references them, and before the fields drop.
        unsafe {
            if !self.state_buffer.is_null() {
                sys::ggml_backend_buffer_free(self.state_buffer);
            }
            if !self.state_ctx.is_null() {
                sys::ggml_free(self.state_ctx);
            }
        }
    }
}

impl Silero {
    pub(crate) fn n_window(&self) -> usize {
        self.model.hparams.n_window as usize
    }

    pub(crate) fn new(model: Model) -> Option<Self> {
        let runtime = CpuRuntime::new().ok()?;
        let mut graph = Graph::new().ok()?;
        // SAFETY: each call creates fresh handles and links them together;
        // null results are checked before use, and the runtime outlives them.
        unsafe {
            // LSTM hidden and cell state, allocated in a backend buffer so
            // resetting is a buffer clear, exactly like whisper_vad_init_context.
            let hidden = i64::from(model.hparams.lstm_hidden_size);
            let state_ctx = sys::ggml_init(sys::ggml_init_params {
                mem_size: 2 * sys::ggml_tensor_overhead(),
                mem_buffer: ptr::null_mut(),
                no_alloc: true,
            });
            if state_ctx.is_null() {
                return None;
            }
            let h_state = sys::ggml_new_tensor_1d(state_ctx, sys::ggml_type_GGML_TYPE_F32, hidden);
            let c_state = sys::ggml_new_tensor_1d(state_ctx, sys::ggml_type_GGML_TYPE_F32, hidden);
            if h_state.is_null() || c_state.is_null() {
                sys::ggml_free(state_ctx);
                return None;
            }
            let state_buffer = sys::ggml_backend_alloc_ctx_tensors(state_ctx, runtime.backend());
            if state_buffer.is_null() {
                sys::ggml_free(state_ctx);
                return None;
            }
            let Some((frame, prob)) = build_graph(&model, &mut graph, h_state, c_state) else {
                sys::ggml_backend_buffer_free(state_buffer);
                sys::ggml_free(state_ctx);
                return None;
            };
            Some(Self {
                graph,
                runtime,
                model,
                state_ctx,
                state_buffer,
                frame,
                prob,
            })
        }
    }

    /// Mirror of `whisper_vad_detect_speech`: reset the LSTM state, then run
    /// the graph over consecutive windows (the last one zero-padded) and
    /// collect one speech probability per window.
    pub(crate) fn probs(&mut self, samples: &[f32]) -> Option<Vec<f32>> {
        let n_window = self.n_window();
        let n_chunks = samples.len().div_ceil(n_window);
        let mut probs = Vec::with_capacity(n_chunks);
        let mut window = vec![0.0f32; n_window];
        // SAFETY: the state buffer belongs to this value; each chunk's input is
        // fully written before the shared runtime computes the graph in place.
        unsafe {
            sys::ggml_backend_buffer_clear(self.state_buffer, 0);
            for chunk in 0..n_chunks {
                let start = chunk * n_window;
                let end = (start + n_window).min(samples.len());
                window[..end - start].copy_from_slice(&samples[start..end]);
                window[end - start..].fill(0.0);
                self.runtime.execute(&mut self.graph, &[(self.frame, &window)]).ok()?;
                probs.push(read_f32(self.prob).ok()?[0]);
            }
        }
        Some(probs)
    }
}

/// Mirror of `whisper_vad_build_graph`, built into the shared graph `graph`
/// and registered as its output. `h_state`/`c_state` are read by the LSTM and
/// written back through `ggml_cpy`, carrying the recurrent state from one
/// window to the next.
///
/// # Safety
///
/// `graph` must be a live graph and the state tensors live for as long as it
/// runs. Returns the input frame and the probability tensor.
unsafe fn build_graph(model: &Model, graph: &mut Graph, h_state: Tensor, c_state: Tensor) -> Option<(Tensor, Tensor)> {
    let ctx0 = graph.ctx;
    let hparams = &model.hparams;
    let frame = sys::ggml_new_tensor_2d(ctx0, sys::ggml_type_GGML_TYPE_F32, i64::from(hparams.n_window), 1);
    sys::ggml_set_input(frame);

    // STFT as a strided convolution against the precomputed Fourier basis,
    // preceded by the 64-sample reflective pad. The hop size is
    // lstm_input_size in the C++, odd as that reads.
    let hop = hparams.lstm_input_size;
    let padded = sys::ggml_pad_reflect_1d(ctx0, frame, 64, 64);
    let stft = sys::ggml_conv_1d(ctx0, model.stft_basis, padded, hop, 0, 1);
    let n_frames = (hparams.n_window + 128 - (*model.stft_basis).ne[0] as i32) / hop + 1;

    // First half of the filter bank is the real part, second half the
    // imaginary part; combine into the magnitude spectrum.
    let cutoff = (*model.stft_basis).ne[2] / 2;
    let real = sys::ggml_view_2d(ctx0, stft, i64::from(n_frames), cutoff, (*stft).nb[1], 0);
    let imag = sys::ggml_view_2d(
        ctx0,
        stft,
        i64::from(n_frames),
        cutoff,
        (*stft).nb[1],
        cutoff as usize * (*stft).nb[1],
    );
    let sum_squares = sys::ggml_add(ctx0, sys::ggml_mul(ctx0, real, real), sys::ggml_mul(ctx0, imag, imag));
    let mut cur = sys::ggml_sqrt(ctx0, sum_squares);

    // Four Conv1d+ReLU encoder layers with strides 1, 2, 2, 1.
    for (layer, &stride) in [1, 2, 2, 1].iter().enumerate() {
        let (weight, bias) = model.encoder[layer];
        cur = sys::ggml_conv_1d(ctx0, weight, cur, stride, 1, 1);
        let channels = i64::from(hparams.encoder_out_channels[layer]);
        cur = sys::ggml_add(ctx0, cur, sys::ggml_reshape_3d(ctx0, bias, 1, channels, 1));
        cur = sys::ggml_relu(ctx0, cur);
    }

    // Equivalent of pytorch's [:, :, 0].
    let hidden = i64::from(hparams.lstm_hidden_size);
    cur = sys::ggml_view_2d(ctx0, cur, 1, hidden, (*cur).nb[1], 0);

    // Single LSTM cell.
    let x_t = sys::ggml_transpose(ctx0, cur);
    let inp_gate = sys::ggml_add(ctx0, sys::ggml_mul_mat(ctx0, model.lstm_ih_weight, x_t), model.lstm_ih_bias);
    let hid_gate = sys::ggml_add(
        ctx0,
        sys::ggml_mul_mat(ctx0, model.lstm_hh_weight, h_state),
        model.lstm_hh_bias,
    );
    let out_gate = sys::ggml_add(ctx0, inp_gate, hid_gate);

    let hidden_size = sys::ggml_row_size((*out_gate).type_, hidden);
    let i_t = sys::ggml_sigmoid(ctx0, sys::ggml_view_1d(ctx0, out_gate, hidden, 0));
    let f_t = sys::ggml_sigmoid(ctx0, sys::ggml_view_1d(ctx0, out_gate, hidden, hidden_size));
    let g_t = sys::ggml_tanh(ctx0, sys::ggml_view_1d(ctx0, out_gate, hidden, 2 * hidden_size));
    let o_t = sys::ggml_sigmoid(ctx0, sys::ggml_view_1d(ctx0, out_gate, hidden, 3 * hidden_size));

    let c_out = sys::ggml_add(ctx0, sys::ggml_mul(ctx0, f_t, c_state), sys::ggml_mul(ctx0, i_t, g_t));
    sys::ggml_build_forward_expand(graph.graph, sys::ggml_cpy(ctx0, c_out, c_state));
    let out = sys::ggml_mul(ctx0, o_t, sys::ggml_tanh(ctx0, c_out));
    sys::ggml_build_forward_expand(graph.graph, sys::ggml_cpy(ctx0, out, h_state));

    // ReLU, 1x1 conv down to a single logit, sigmoid.
    cur = sys::ggml_relu(ctx0, out);
    cur = sys::ggml_conv_1d(ctx0, model.final_conv_weight, cur, 1, 0, 1);
    cur = sys::ggml_add(ctx0, cur, model.final_conv_bias);
    cur = sys::ggml_sigmoid(ctx0, cur);
    // The probability is the graph's output.
    graph.output(cur);
    Some((frame, cur))
}
