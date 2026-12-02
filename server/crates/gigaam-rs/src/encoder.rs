//! The GigaAM v3 Conformer encoder graph: the porting reference for the
//! Zapformer v4 port. Activations use the layout `[d_model, time]`: the
//! feature dimension is `ne[0]`, so a linear layer is
//! `ggml_mul_mat(weight[in, out], x)`. The norms and the macaron feed-forward
//! come from `asr_core::ops`; rotary attention and the biased, layer-normalised
//! convolution module are GigaAM's own and stay private here.

use asr_core::ops::{layer_norm, macaron, Context, Tensor};

use crate::model::Model;
use crate::sys;

/// # Safety
///
/// The model's tensor catalog must have been validated by its loader, which
/// guarantees every name the graph builders ask for is present.
unsafe fn weight(model: &Model, name: &str) -> Tensor {
    model
        .tensor(name)
        .unwrap_or_else(|| panic!("validated tensor catalog lacks {name}"))
}

/// A 1-D convolution bias `[channels]`, reshaped so it adds over time.
fn conv_bias(ctx: Context, bias: Tensor) -> Tensor {
    // SAFETY: reshaping a live tensor of the context.
    unsafe { sys::ggml_reshape_3d(ctx, bias, 1, (*bias).ne[0], 1) }
}

/// The subsampling stem: two stride-2 convolutions take `[mels, frames]` to
/// `[d_model, frames / 4]`, each followed by a ReLU.
///
/// # Safety
///
/// `ctx` must be a live context, `mel` an F32 tensor in it shaped
/// `[frames, mels, 1, 1]`, and the model's catalog validated.
pub(crate) unsafe fn build_pre_encode(ctx: Context, model: &Model, mel: Tensor) -> Tensor {
    let mut x = sys::ggml_conv_1d(ctx, weight(model, "enc.pre_encode.conv.0.weight"), mel, 2, 2, 1);
    x = sys::ggml_relu(
        ctx,
        sys::ggml_add(ctx, x, conv_bias(ctx, weight(model, "enc.pre_encode.conv.0.bias"))),
    );
    x = sys::ggml_conv_1d(ctx, weight(model, "enc.pre_encode.conv.2.weight"), x, 2, 2, 1);
    x = sys::ggml_relu(
        ctx,
        sys::ggml_add(ctx, x, conv_bias(ctx, weight(model, "enc.pre_encode.conv.2.bias"))),
    );
    let y = sys::ggml_cont(ctx, sys::ggml_permute(ctx, x, 1, 0, 2, 3));
    sys::ggml_cont(ctx, sys::ggml_reshape_2d(ctx, y, (*y).ne[0], (*y).ne[1]))
}

/// Output length after the two stride-2 convolutions.
#[cfg(test)]
fn subsampled_frames(frames: usize) -> usize {
    frames.div_ceil(2).div_ceil(2)
}

/// One Conformer block: a macaron feed-forward, rotary self-attention, the
/// convolution module, a second macaron feed-forward, then the block norm.
///
/// # Safety
///
/// `ctx` must be a live context, `x` an F32 tensor in it shaped
/// `[d_model, time]`, `cos` and `sin` `[head_dim, 1, time, 1]`, and the
/// model's catalog validated.
unsafe fn block(ctx: Context, model: &Model, x: Tensor, cos: Tensor, sin: Tensor, layer: i32) -> Tensor {
    let n = |suffix: &str| format!("enc.blocks.{layer}.{suffix}");
    let w = |suffix: &str| weight(model, &n(suffix));
    let dimension = model.info().encoder_dimension as i64;

    let residual = macaron(
        ctx,
        x,
        w("norm_ff1.weight"),
        w("norm_ff1.bias"),
        w("ff1.linear1.weight"),
        w("ff1.linear1.bias"),
        w("ff1.linear2.weight"),
        w("ff1.linear2.bias"),
    );

    let norm = layer_norm(ctx, residual, w("norm_attn.weight"), w("norm_attn.bias"));
    let attn = attention(
        ctx,
        norm,
        cos,
        sin,
        w("attn.linear_q.weight"),
        w("attn.linear_q.bias"),
        w("attn.linear_k.weight"),
        w("attn.linear_k.bias"),
        w("attn.linear_v.weight"),
        w("attn.linear_v.bias"),
        w("attn.linear_out.weight"),
        w("attn.linear_out.bias"),
        dimension,
        model.info().encoder_heads as i64,
    );
    let residual = sys::ggml_add(ctx, residual, attn);

    let norm = layer_norm(ctx, residual, w("norm_conv.weight"), w("norm_conv.bias"));
    let conv = conv_module(
        ctx,
        norm,
        w("conv.pointwise1.weight"),
        w("conv.pointwise1.bias"),
        w("conv.depthwise.weight"),
        w("conv.depthwise.bias"),
        w("conv.ln.weight"),
        w("conv.ln.bias"),
        w("conv.pointwise2.weight"),
        w("conv.pointwise2.bias"),
        dimension,
    );
    let residual = sys::ggml_add(ctx, residual, conv);

    let residual = macaron(
        ctx,
        residual,
        w("norm_ff2.weight"),
        w("norm_ff2.bias"),
        w("ff2.linear1.weight"),
        w("ff2.linear1.bias"),
        w("ff2.linear2.weight"),
        w("ff2.linear2.bias"),
    );
    layer_norm(ctx, residual, w("norm_out.weight"), w("norm_out.bias"))
}

pub(crate) struct EncoderBuild {
    pub output: Tensor,
    pub cos: Tensor,
    pub sin: Tensor,
}

/// The whole encoder: the stem, then every block, with the rotary tables as
/// graph inputs so one graph serves every length.
///
/// # Safety
///
/// `ctx` must be a live context, `mel` an F32 tensor in it shaped
/// `[frames, mels, 1, 1]`, and the model's catalog validated.
pub(crate) unsafe fn build_encoder(ctx: Context, model: &Model, mel: Tensor) -> EncoderBuild {
    let mut x = build_pre_encode(ctx, model, mel);
    let time = (*x).ne[1];
    let head_dim = model.info().encoder_dimension as i64 / model.info().encoder_heads as i64;
    let cos = sys::ggml_new_tensor_4d(ctx, sys::ggml_type_GGML_TYPE_F32, head_dim, 1, time, 1);
    let sin = sys::ggml_new_tensor_4d(ctx, sys::ggml_type_GGML_TYPE_F32, head_dim, 1, time, 1);
    for layer in 0..model.info().encoder_layers {
        x = block(ctx, model, x, cos, sin, layer);
    }
    EncoderBuild { output: x, cos, sin }
}

/// Rotary cos/sin tables for `time` positions, laid out `[head_dim, 1, time, 1]`.
///
/// `base` comes from the metadata: GigaAM passes `pos_emb_max_len` as the
/// positional-encoding base, so the usual 10000 is not what the model was
/// trained with.
pub(crate) fn rotary_tables(head_dim: usize, time: usize, base: f64) -> (Vec<f32>, Vec<f32>) {
    let half = head_dim / 2;
    let mut cos = vec![0.0f32; head_dim * time];
    let mut sin = vec![0.0f32; head_dim * time];
    for position in 0..time {
        for index in 0..half {
            let frequency = 1.0 / base.powf(2.0 * index as f64 / head_dim as f64);
            let angle = position as f64 * frequency;
            let (sine, cosine) = angle.sin_cos();
            cos[position * head_dim + index] = cosine as f32;
            cos[position * head_dim + half + index] = cosine as f32;
            sin[position * head_dim + index] = sine as f32;
            sin[position * head_dim + half + index] = sine as f32;
        }
    }
    (cos, sin)
}

/// Adds a linear layer's bias, `[out]` broadcast over `[out, time]`.
///
/// # Safety
///
/// `ctx` must be a live context and `y` and `bias` F32 tensors in it with the
/// shapes the operation expects.
unsafe fn add_bias(ctx: Context, y: Tensor, bias: Tensor) -> Tensor {
    if bias.is_null() {
        return y;
    }
    let bias = sys::ggml_reshape_2d(ctx, bias, (*bias).ne[0], 1);
    sys::ggml_add(ctx, y, bias)
}

/// A linear layer, `x · Wᵀ + b`.
///
/// # Safety
///
/// `ctx` must be a live context and every tensor an F32 tensor in it with the
/// shapes the operation expects.
unsafe fn linear(ctx: Context, x: Tensor, weight: Tensor, bias: Tensor) -> Tensor {
    add_bias(ctx, sys::ggml_mul_mat(ctx, weight, x), bias)
}

/// `sigmoid(x)` with the primitives every backend keeps, as the core's
/// convolution module spells it.
///
/// # Safety
///
/// `ctx` must be a live context and `x` an F32 tensor in it.
unsafe fn sigmoid(ctx: Context, x: Tensor) -> Tensor {
    let exp = sys::ggml_exp(ctx, sys::ggml_scale(ctx, x, -1.0));
    let ones = sys::ggml_fill(ctx, sys::ggml_dup_tensor(ctx, exp), 1.0);
    sys::ggml_div(ctx, ones, sys::ggml_add(ctx, ones, exp))
}

/// Rotary embeddings rotate the attention *input* before the linear
/// projections, matching `modeling_gigaam.py`. `cos` and `sin` are
/// `[head_dim, 1, time, 1]` tensors.
///
/// # Safety
///
/// `ctx` must be a live context and every tensor an F32 tensor in it with the
/// shapes the operation expects.
unsafe fn rotary(ctx: Context, x: Tensor, cos: Tensor, sin: Tensor, heads: i64, head_dim: i64) -> Tensor {
    let time = (*x).ne[1];
    let x4 = sys::ggml_reshape_4d(ctx, x, head_dim, heads, time, 1);
    let half = head_dim / 2;
    let nb1 = (*x4).nb[1];
    let nb2 = (*x4).nb[2];
    let nb3 = (*x4).nb[3];
    let first = sys::ggml_cont(ctx, sys::ggml_view_4d(ctx, x4, half, heads, time, 1, nb1, nb2, nb3, 0));
    let second = sys::ggml_cont(
        ctx,
        sys::ggml_view_4d(ctx, x4, half, heads, time, 1, nb1, nb2, nb3, half as usize * 4),
    );
    let rotated = sys::ggml_concat(ctx, sys::ggml_scale(ctx, second, -1.0), first, 0);
    let y = sys::ggml_add(ctx, sys::ggml_mul(ctx, x4, cos), sys::ggml_mul(ctx, rotated, sin));
    sys::ggml_cont(ctx, sys::ggml_reshape_2d(ctx, y, head_dim * heads, time))
}

/// Self-attention over the rotated input: `q` and `k` from the rotated `x`,
/// `v` from `x` itself.
///
/// # Safety
///
/// `ctx` must be a live context and every tensor an F32 tensor in it with the
/// shapes the operation expects.
#[allow(clippy::too_many_arguments)]
unsafe fn attention(
    ctx: Context,
    x: Tensor,
    cos: Tensor,
    sin: Tensor,
    q_w: Tensor,
    q_b: Tensor,
    k_w: Tensor,
    k_b: Tensor,
    v_w: Tensor,
    v_b: Tensor,
    out_w: Tensor,
    out_b: Tensor,
    d_model: i64,
    heads: i64,
) -> Tensor {
    let head_dim = d_model / heads;
    let time = (*x).ne[1];
    let rotated = rotary(ctx, x, cos, sin, heads, head_dim);
    let q = linear(ctx, rotated, q_w, q_b);
    let k = linear(ctx, rotated, k_w, k_b);
    let v = linear(ctx, x, v_w, v_b);

    // [d_model, time] -> [head_dim, time, heads, 1], materialized: the
    // following matmuls need contiguous operands.
    let head_shape = |t: Tensor| {
        let split = sys::ggml_reshape_4d(ctx, t, head_dim, heads, time, 1);
        sys::ggml_cont(ctx, sys::ggml_permute(ctx, split, 0, 2, 1, 3))
    };
    let q = head_shape(q);
    let k = head_shape(k);
    let v = head_shape(v);

    let scale = 1.0 / (head_dim as f32).sqrt();
    let scores = sys::ggml_scale(ctx, sys::ggml_mul_mat(ctx, k, q), scale);
    let scores = sys::ggml_soft_max(ctx, scores);
    let v_transposed = sys::ggml_cont(ctx, sys::ggml_permute(ctx, v, 1, 0, 2, 3));
    let output = sys::ggml_mul_mat(ctx, v_transposed, scores);
    // [head_dim, time, head] -> [head_dim, head, time] so folding the head
    // axis into d_model leaves time as the slow axis of [d_model, time].
    let output = sys::ggml_cont(ctx, sys::ggml_permute(ctx, output, 0, 2, 1, 3));
    let output = sys::ggml_reshape_2d(ctx, output, d_model, time);
    linear(ctx, output, out_w, out_b)
}

/// Depthwise 1-D convolution along time, padded symmetrically. `kernel` has
/// the GGUF shape `[k, 1, channels]`; input and output are `[channels, time]`.
///
/// # Safety
///
/// `ctx` must be a live context and every tensor an F32 tensor in it with the
/// shapes the operation expects.
unsafe fn depthwise_conv(ctx: Context, x: Tensor, kernel: Tensor, bias: Tensor) -> Tensor {
    let channels = (*x).ne[0];
    let kernel_size = (*kernel).ne[0];
    let padding = (kernel_size - 1) / 2;
    let y = sys::ggml_cont(ctx, sys::ggml_permute(ctx, x, 1, 0, 2, 3));
    let y = sys::ggml_reshape_3d(ctx, y, (*y).ne[0], channels, 1);
    let y = sys::ggml_conv_1d_dw(ctx, kernel, y, 1, padding as i32, 1);
    let y = sys::ggml_cont(ctx, sys::ggml_permute(ctx, y, 1, 0, 2, 3));
    add_bias(ctx, y, bias)
}

/// The Conformer convolution module as GigaAM v3 ships it: a gated linear
/// unit, the symmetric depthwise convolution, a layer norm and a SiLU. The
/// core's `conv_module` takes neither the three biases nor this
/// padding-with-layer-norm combination.
///
/// # Safety
///
/// `ctx` must be a live context and every tensor an F32 tensor in it with the
/// shapes the operation expects.
#[allow(clippy::too_many_arguments)]
unsafe fn conv_module(
    ctx: Context,
    x: Tensor,
    pw1_w: Tensor,
    pw1_b: Tensor,
    dw_w: Tensor,
    dw_b: Tensor,
    ln_w: Tensor,
    ln_b: Tensor,
    pw2_w: Tensor,
    pw2_b: Tensor,
    d_model: i64,
) -> Tensor {
    let time = (*x).ne[1];
    let pw1 = sys::ggml_reshape_2d(ctx, pw1_w, d_model, 2 * d_model);
    let y = add_bias(ctx, sys::ggml_mul_mat(ctx, pw1, x), pw1_b);
    let gate = sys::ggml_view_2d(ctx, y, d_model, time, (*y).nb[1], 0);
    let value = sys::ggml_view_2d(
        ctx,
        y,
        d_model,
        time,
        (*y).nb[1],
        d_model as usize * sys::ggml_element_size(y),
    );
    let y = sys::ggml_mul(ctx, gate, sigmoid(ctx, sys::ggml_cont(ctx, value)));
    let y = depthwise_conv(ctx, y, dw_w, dw_b);
    let y = layer_norm(ctx, y, ln_w, ln_b);
    let y = sys::ggml_silu(ctx, y);
    let pw2 = sys::ggml_reshape_2d(ctx, pw2_w, d_model, d_model);
    add_bias(ctx, sys::ggml_mul_mat(ctx, pw2, y), pw2_b)
}

#[cfg(test)]
mod tests {
    use super::*;
    use asr_core::runtime::{CpuRuntime, Graph};

    type InputSpec = (Vec<f32>, [i64; 4]);

    /// Builds `build` over F32 inputs, runs it on the core's runtime and
    /// compares the output with `expected`, element by element and by shape.
    fn run(
        build: impl FnOnce(Context, &[Tensor]) -> Tensor,
        specs: Vec<InputSpec>,
        expected: &[f32],
        expected_shape: &[i64],
    ) -> asr_core::Result<()> {
        // SAFETY: the runtime and graph are created here and freed by their
        // owners, every input is an F32 tensor whose data fills it exactly,
        // and the output is read back through the core.
        unsafe {
            let runtime = CpuRuntime::new()?;
            let mut graph = Graph::new()?;
            let inputs = specs
                .into_iter()
                .map(|(data, shape)| {
                    (
                        sys::ggml_new_tensor_4d(
                            graph.ctx,
                            sys::ggml_type_GGML_TYPE_F32,
                            shape[0],
                            shape[1],
                            shape[2],
                            shape[3],
                        ),
                        data,
                    )
                })
                .collect::<Vec<_>>();
            let pointers = inputs.iter().map(|(tensor, _)| *tensor).collect::<Vec<_>>();
            let output = build(graph.ctx, &pointers);
            graph.output(output);
            let refs = inputs
                .iter()
                .map(|(tensor, data)| (*tensor, data.as_slice()))
                .collect::<Vec<_>>();
            runtime.execute(&mut graph, &refs)?;
            let values = asr_core::runtime::read_f32(output)?;
            for (actual, expected) in values.iter().zip(expected) {
                assert!(
                    (actual - expected).abs() < 1e-2,
                    "{actual} != {expected} (ggml_conv_1d rounds the im2col operand to F16)"
                );
            }
            let shape = &(&(*output).ne)[..expected_shape.len()];
            assert_eq!(shape, expected_shape);
        }
        Ok(())
    }

    #[test]
    fn subsampling_halves_twice() {
        assert_eq!(subsampled_frames(100), 25);
        assert_eq!(subsampled_frames(99), 25);
        assert_eq!(subsampled_frames(101), 26);
    }

    #[test]
    fn rotary_tables_duplicate_halves() {
        let (cos, sin) = rotary_tables(4, 2, 10_000.0);
        assert_eq!(cos.len(), 8);
        assert!((cos[1] - 1.0f32).abs() < 1e-6);
        assert!(sin[0].abs() < 1e-6);
        assert!((sin[4] - 1.0f32.sin()).abs() < 1e-6);
    }

    #[test]
    fn rotary_rotates_halves_in_place_of_positions() {
        run(
            |ctx, inputs| {
                // SAFETY: every tensor is an F32 input of the shape the test created.
                unsafe { rotary(ctx, inputs[0], inputs[1], inputs[2], 1, 4) }
            },
            vec![
                (vec![1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0], [4, 2, 1, 1]),
                (vec![1.0; 8], [4, 1, 2, 1]),
                (vec![0.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 1.0], [4, 1, 2, 1]),
            ],
            &[1.0, 2.0, 3.0, 4.0, -2.0, -2.0, 12.0, 14.0],
            &[4, 2],
        )
        .unwrap();
    }

    #[test]
    fn rotary_matches_numpy_reference() {
        const X: [f32; 12] = [
            0.47942554,
            0.99923163,
            0.40921417,
            -0.635_308,
            0.76432894,
            0.917_438,
            0.05156977,
            -0.871_575_8,
            0.945_784,
            0.71147335,
            -0.31305436,
            -0.989_879_8,
        ];
        const COS: [f32; 6] = [1.0, 1.0, 0.54030231, 0.54030231, -0.41614684, -0.41614684];
        const SIN: [f32; 6] = [0.0, 0.0, 0.84147098, 0.84147098, 0.909_297_4, 0.909_297_4];
        const EXPECTED: [f32; 12] = [
            0.47942554,
            0.99923163,
            0.40921417,
            -0.635_308,
            -0.35902873,
            1.138_854_5,
            0.761_269,
            -0.42751993,
            -1.040_525_9,
            0.563_921_6,
            1.030_371_8,
            0.12727583,
        ];
        run(
            |ctx, inputs| {
                // SAFETY: every tensor is an F32 input of the shape the test created.
                unsafe { rotary(ctx, inputs[0], inputs[1], inputs[2], 2, 2) }
            },
            vec![
                (X.to_vec(), [4, 3, 1, 1]),
                (COS.to_vec(), [2, 1, 3, 1]),
                (SIN.to_vec(), [2, 1, 3, 1]),
            ],
            &EXPECTED,
            &[4, 3],
        )
        .unwrap();
    }

    #[test]
    fn attention_matches_numpy_reference() {
        const X: [f32; 12] = [
            0.47942554,
            0.99923163,
            0.40921417,
            -0.635_308,
            0.76432894,
            0.917_438,
            0.05156977,
            -0.871_575_8,
            0.945_784,
            0.71147335,
            -0.31305436,
            -0.989_879_8,
        ];
        const Q: [f32; 16] = [
            0.64421769,
            0.744_643_1,
            0.830_497_4,
            0.90010044,
            0.952_090_3,
            0.98544973,
            0.99952583,
            0.994_043_2,
            0.969_109_1,
            0.92521152,
            0.86320937,
            0.78431593,
            0.690_075,
            0.58233065,
            0.46319126,
            0.33498815,
        ];
        const QB: [f32; 4] = [0.09983342, 0.32404303, 0.531_186_2, 0.71035327];
        const K: [f32; 16] = [
            0.64421769,
            0.813_415_5,
            0.932_039_1,
            0.992_713,
            0.991_664_8,
            0.928_959_7,
            0.808_496_4,
            0.637_764_7,
            0.42737988,
            0.19042265,
            -0.05837414,
            -0.303_541_5,
            -0.529_836_1,
            -0.723_188_1,
            -0.871_575_8,
            -0.96577306,
        ];
        const KB: [f32; 4] = [0.09983342, 0.531_186_2, 0.852_108, 0.99588084];
        const V: [f32; 16] = [
            0.64421769,
            0.87235548,
            0.98865176,
            0.978_196_6,
            0.84233043,
            0.598_472_1,
            0.27788593,
            -0.07832703,
            -0.42449797,
            -0.716_245_6,
            -0.91616594,
            -0.998_628,
            -0.953_059_6,
            -0.78530295,
            -0.51686544,
            -0.182_162_5,
        ];
        const VB: [f32; 4] = [0.09983342, 0.71035327, 0.99588084, 0.825_785];
        const OW: [f32; 16] = [
            0.64421769,
            0.920_750_6,
            0.997_606_4,
            0.858_117_8,
            0.532_534_9,
            0.09146464,
            -0.36944096,
            -0.75022833,
            -0.968_318_6,
            -0.976_416,
            -0.772_764_5,
            -0.401_528_6,
            0.05678413,
            0.50278248,
            0.839_745_7,
            0.994_598_8,
        ];
        const OB: [f32; 4] = [0.09983342, 0.852_108, 0.932_615, 0.27788593];
        const COS: [f32; 6] = [1.0, 1.0, 0.54030231, 0.54030231, -0.41614684, -0.41614684];
        const SIN: [f32; 6] = [0.0, 0.0, 0.84147098, 0.84147098, 0.909_297_4, 0.909_297_4];
        const EXPECTED: [f32; 12] = [
            2.544_824_6,
            1.538_659,
            -1.930_211_3,
            1.333_652,
            2.568_493,
            1.521_454_7,
            -1.943_409_1,
            1.358_888_5,
            2.620_562,
            1.470_884_9,
            -1.964_701_7,
            1.422_416_9,
        ];
        run(
            |ctx, inputs| {
                // SAFETY: every tensor is an F32 input of the shape the test created.
                unsafe {
                    attention(
                        ctx, inputs[0], inputs[9], inputs[10], inputs[1], inputs[2], inputs[3], inputs[4], inputs[5], inputs[6],
                        inputs[7], inputs[8], 4, 2,
                    )
                }
            },
            vec![
                (X.to_vec(), [4, 3, 1, 1]),
                (Q.to_vec(), [4, 4, 1, 1]),
                (QB.to_vec(), [4, 1, 1, 1]),
                (K.to_vec(), [4, 4, 1, 1]),
                (KB.to_vec(), [4, 1, 1, 1]),
                (V.to_vec(), [4, 4, 1, 1]),
                (VB.to_vec(), [4, 1, 1, 1]),
                (OW.to_vec(), [4, 4, 1, 1]),
                (OB.to_vec(), [4, 1, 1, 1]),
                (COS.to_vec(), [2, 1, 3, 1]),
                (SIN.to_vec(), [2, 1, 3, 1]),
            ],
            &EXPECTED,
            &[4, 3],
        )
        .unwrap();
    }

    #[test]
    fn strided_conv_matches_direct_convolution() {
        let (time, channels, outputs, kernel, stride, padding) = (9usize, 3usize, 4usize, 3usize, 2i32, 1i32);
        let input = (0..time * channels)
            .map(|index| (index as f32 * 0.37).sin())
            .collect::<Vec<_>>();
        let weights = (0..kernel * channels * outputs)
            .map(|index| (index as f32 * 0.11).cos())
            .collect::<Vec<_>>();
        let out_time = (time as i32 + 2 * padding - kernel as i32) / stride + 1;
        let mut expected = vec![0.0f32; out_time as usize * outputs];
        for t in 0..out_time as usize {
            for o in 0..outputs {
                let mut sum = 0.0f32;
                for c in 0..channels {
                    for k in 0..kernel {
                        let position = t as i32 * stride + k as i32 - padding;
                        if position >= 0 && (position as usize) < time {
                            sum += input[position as usize + time * c] * weights[k + kernel * (c + channels * o)];
                        }
                    }
                }
                // ggml memory order: time is ne[0], so time varies fastest.
                expected[o * out_time as usize + t] = sum;
            }
        }
        run(
            |ctx, inputs| {
                // SAFETY: every tensor is an F32 input of the shape the test created.
                unsafe { sys::ggml_conv_1d(ctx, inputs[0], inputs[1], stride, padding, 1) }
            },
            vec![
                (weights, [kernel as i64, channels as i64, outputs as i64, 1]),
                (input, [time as i64, channels as i64, 1, 1]),
            ],
            &expected,
            &[out_time as i64, outputs as i64, 1],
        )
        .unwrap();
    }

    #[test]
    fn depthwise_conv_sums_neighbours() {
        run(
            |ctx, inputs| {
                // SAFETY: every tensor is an F32 input of the shape the test created.
                unsafe { depthwise_conv(ctx, inputs[0], inputs[1], inputs[2]) }
            },
            vec![
                (vec![1.0, 2.0, 3.0, 4.0], [1, 4, 1, 1]),
                (vec![1.0, 1.0, 1.0], [3, 1, 1, 1]),
                (vec![0.0], [1, 1, 1, 1]),
            ],
            &[3.0, 6.0, 9.0, 7.0],
            &[1, 4],
        )
        .unwrap();
    }
}
