//! The TitaNet-Large forward graph on GGML.
//!
//! Activations are `[channels, time]` in GGML order (`ne[0]` fastest), which is
//! row-major `[time, channels]` on the host — exactly the layout the fbank
//! frontend produces. Every 1x1 convolution is a matmul; depthwise kernels are
//! sum-of-taps products; the squeeze-excite and attention statistics reduce over
//! time through `sum_rows` on a transposed view.

use std::ptr;
use std::time::Instant;

use crate::model::{Model, Weights};
use crate::{sys, Error, Result};
use asr_core::ops::Tensor;
use asr_core::runtime::{read_f32, CpuRuntime, Graph, Input};

const F32: sys::ggml_type = sys::ggml_type_GGML_TYPE_F32;

/// One forward graph, kept for reuse while the frame count repeats.
pub(crate) struct EmbedGraph {
    graph: Graph,
    pub frames: usize,
    input: Tensor,
    output: Tensor,
}

impl EmbedGraph {
    pub fn build(model: &Model, frames: usize) -> Result<Self> {
        let started = Instant::now();
        let h = &model.hparams;
        let n = frames as i64;
        // SAFETY: `graph.ctx` owns every tensor created here, and the model's
        // weight tensors outlive the graph built from them.
        unsafe {
            let mut graph = Graph::new()?;
            let ctx = graph.ctx;
            let input = sys::ggml_new_tensor_2d(ctx, F32, h.feat_dim as i64, n);
            let mut x = input;
            for (index, block) in h.blocks.iter().enumerate() {
                let weights = &model.weights.blocks[index];
                let block_input = x;
                for (repeat, layer) in weights.repeats.iter().enumerate().take(block.repeats) {
                    x = depthwise(ctx, x, layer.dw, (*layer.dw).ne[0], n, block.kernel);
                    x = linear(ctx, layer.pw, x, Some(layer.pw_bias));
                    if repeat + 1 < block.repeats {
                        x = sys::ggml_relu(ctx, x);
                    }
                }
                x = squeeze_excite(ctx, x, weights.se_w1, weights.se_w2, n);
                if let (Some(weight), Some(bias)) = (weights.residual_w, weights.residual_b) {
                    let residual = linear(ctx, weight, block_input, Some(bias));
                    x = sys::ggml_add(ctx, x, residual);
                }
                x = sys::ggml_relu(ctx, x);
            }

            x = attentive_pool(ctx, x, &model.weights, n);
            let scale = model.weights.emb_bn_scale;
            let shift = model.weights.emb_bn_shift;
            x = sys::ggml_add(ctx, sys::ggml_mul(ctx, x, scale), shift);
            let output = linear(ctx, model.weights.emb_conv, x, Some(model.weights.emb_bias));
            graph.output(output);

            tracing::debug!(
                frames,
                nodes = sys::ggml_graph_n_nodes(graph.graph),
                ms = started.elapsed().as_secs_f64() * 1e3,
                "embedding graph built"
            );
            Ok(Self {
                graph,
                frames,
                input,
                output,
            })
        }
    }

    pub fn run(&mut self, runtime: &CpuRuntime, features: &[f32]) -> Result<Vec<f32>> {
        // SAFETY: the input buffer holds `frames * feat_dim` values, matching
        // the input tensor the graph was built with.
        unsafe {
            runtime.execute_with(&mut self.graph, &[(self.input, Input::F32(features))])?;
            read_f32(self.output).map_err(Error::from)
        }
    }
}

/// `y = w @ x + b`; `b` (and the output) are `[out, time]`, the bias broadcasts over time.
unsafe fn linear(ctx: *mut sys::ggml_context, w: Tensor, x: Tensor, bias: Option<Tensor>) -> Tensor {
    let y = sys::ggml_mul_mat(ctx, w, x);
    match bias {
        Some(bias) => sys::ggml_add(ctx, y, bias),
        None => y,
    }
}

/// Depthwise convolution with `same` padding: sum over kernel taps of the input
/// shifted in time and scaled per channel.
unsafe fn depthwise(ctx: *mut sys::ggml_context, x: Tensor, dw: Tensor, channels: i64, frames: i64, kernel: usize) -> Tensor {
    let pad = (kernel - 1) / 2;
    let padded = if pad > 0 {
        // `ggml_pad` appends zeros only at the end; a convolution needs the same
        // padding on both sides, so use the asymmetric form.
        sys::ggml_pad_ext(ctx, x, 0, 0, pad as i32, pad as i32, 0, 0, 0, 0)
    } else {
        x
    };
    let time_stride = (*padded).nb[1];
    let tap_stride = (*dw).nb[1];
    let mut y: Tensor = ptr::null_mut();
    for tap in 0..kernel {
        // `dw` is `[channels, kernel]`; each tap row is a contiguous `[channels]`
        // vector, and the matching input view is the same shift over time.
        let w_tap = sys::ggml_view_2d(ctx, dw, channels, 1, tap_stride, tap * tap_stride);
        let x_tap = sys::ggml_view_2d(ctx, padded, channels, frames, time_stride, tap * time_stride);
        let term = sys::ggml_mul(ctx, x_tap, w_tap);
        y = if y.is_null() { term } else { sys::ggml_add(ctx, y, term) };
    }
    y
}

/// Masked mean over time (`frames` is the full length, so the mask is trivial).
unsafe fn time_mean(ctx: *mut sys::ggml_context, x: Tensor, frames: i64) -> Tensor {
    let summed = sys::ggml_sum_rows(ctx, sys::ggml_cont(ctx, sys::ggml_transpose(ctx, x)));
    let mean = sys::ggml_scale(ctx, summed, 1.0 / frames as f32);
    sys::ggml_cont(ctx, sys::ggml_transpose(ctx, mean))
}

/// Squeeze-excite gate: global mean over time, a two-layer bottleneck, and a
/// sigmoid multiplier applied channel-wise.
unsafe fn squeeze_excite(ctx: *mut sys::ggml_context, x: Tensor, w1: Tensor, w2: Tensor, frames: i64) -> Tensor {
    let mean = time_mean(ctx, x, frames);
    let hidden = sys::ggml_relu(ctx, sys::ggml_mul_mat(ctx, w1, mean));
    let gate = sys::ggml_sigmoid(ctx, sys::ggml_mul_mat(ctx, w2, hidden));
    sys::ggml_mul(ctx, x, gate)
}

/// Attentive statistics pooling: softmax over time of a TDNN over
/// `[x, mean(x), std(x)]`, then the weighted mean and weighted standard
/// deviation concatenated into `[2 * channels, 1]`.
unsafe fn attentive_pool(ctx: *mut sys::ggml_context, x: Tensor, w: &Weights, frames: i64) -> Tensor {
    let mean = time_mean(ctx, x, frames);
    let mean_sq = time_mean(ctx, sys::ggml_sqr(ctx, x), frames);
    let variance = sys::ggml_relu(ctx, sys::ggml_sub(ctx, mean_sq, sys::ggml_mul(ctx, mean, mean)));
    let std = sys::ggml_sqrt(ctx, variance);
    let mean_b = sys::ggml_repeat(ctx, mean, x);
    let std_b = sys::ggml_repeat(ctx, std, x);
    let attn_in = sys::ggml_concat(ctx, sys::ggml_concat(ctx, x, mean_b, 0), std_b, 0);

    let mut attention = linear(ctx, w.attn_conv0, attn_in, Some(w.attn_conv0_bias));
    attention = sys::ggml_relu(ctx, attention);
    attention = sys::ggml_add(ctx, sys::ggml_mul(ctx, attention, w.attn_bn_scale), w.attn_bn_shift);
    attention = sys::ggml_tanh(ctx, attention);
    let attention = linear(ctx, w.attn_conv2, attention, Some(w.attn_conv2_bias));

    // `ggml_soft_max` normalizes over `ne0`; transposed, that is time.
    let transposed = sys::ggml_cont(ctx, sys::ggml_transpose(ctx, attention));
    let alpha = sys::ggml_cont(ctx, sys::ggml_transpose(ctx, sys::ggml_soft_max(ctx, transposed)));

    let mu = time_sum(ctx, sys::ggml_mul(ctx, alpha, x));
    let deviation = sys::ggml_sub(ctx, x, mu);
    let weighted = sys::ggml_mul(ctx, alpha, sys::ggml_sqr(ctx, deviation));
    let sg = sys::ggml_sqrt(ctx, time_sum(ctx, weighted));
    sys::ggml_concat(ctx, mu, sg, 0)
}

/// Sum over time, keeping `[channels, 1]` (no `1/frames` scaling).
unsafe fn time_sum(ctx: *mut sys::ggml_context, x: Tensor) -> Tensor {
    let summed = sys::ggml_sum_rows(ctx, sys::ggml_cont(ctx, sys::ggml_transpose(ctx, x)));
    sys::ggml_cont(ctx, sys::ggml_transpose(ctx, summed))
}
