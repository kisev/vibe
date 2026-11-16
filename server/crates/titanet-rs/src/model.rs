//! GGUF loading: hyperparameters, weights (uploaded to a GPU backend when there is one), tensor catalog.

use std::ffi::{CStr, CString};
use std::path::Path;
use std::ptr;
use std::time::Instant;

use crate::runtime::{backend_name, load_backends_once, Tensor};
use crate::{sys, Error, Result};

pub const ARCHITECTURE: &str = "titanet";

/// One TitaNet/Jasper block: `repeats` separable convolution pairs, a
/// squeeze-excite gate, and an optional residual projection.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BlockHParams {
    pub in_channels: usize,
    pub out_channels: usize,
    pub kernel: usize,
    pub repeats: usize,
    pub residual: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct HParams {
    pub sample_rate: usize,
    pub feat_dim: usize,
    pub embedding_dim: usize,
    pub n_fft: usize,
    pub frame_length: usize,
    pub frame_shift: usize,
    pub preemphasis: f32,
    pub mel_low_freq: f32,
    pub mel_high_freq: f32,
    pub log_eps: f32,
    pub attention_channels: usize,
    pub se_reduction: usize,
    pub blocks: Vec<BlockHParams>,
}

impl HParams {
    /// Channels entering the attention pool and the embedding layer.
    pub fn last_channels(&self) -> usize {
        self.blocks.last().map_or(0, |block| block.out_channels)
    }
}

pub(crate) struct RepeatWeights {
    /// `[kernel, in_channels]`: a depthwise kernel per input channel.
    pub dw: Tensor,
    /// `[in_channels, out_channels]` with its folded batch normalization.
    pub pw: Tensor,
    pub pw_bias: Tensor,
}

pub(crate) struct BlockWeights {
    pub repeats: Vec<RepeatWeights>,
    pub residual_w: Option<Tensor>,
    pub residual_b: Option<Tensor>,
    /// `[out_channels, se_hidden]` and `[se_hidden, out_channels]`.
    pub se_w1: Tensor,
    pub se_w2: Tensor,
}

pub(crate) struct Weights {
    pub blocks: Vec<BlockWeights>,
    /// `[3 * last_channels, attention_channels]` and its bias.
    pub attn_conv0: Tensor,
    pub attn_conv0_bias: Tensor,
    pub attn_bn_scale: Tensor,
    pub attn_bn_shift: Tensor,
    /// `[attention_channels, last_channels]` and its bias.
    pub attn_conv2: Tensor,
    pub attn_conv2_bias: Tensor,
    /// Folded embedding batch normalization over `2 * last_channels`.
    pub emb_bn_scale: Tensor,
    pub emb_bn_shift: Tensor,
    /// `[2 * last_channels, embedding_dim]` and its bias.
    pub emb_conv: Tensor,
    pub emb_bias: Tensor,
}

pub(crate) struct Model {
    gguf: *mut sys::gguf_context,
    host: *mut sys::ggml_context,
    device: Option<DeviceWeights>,
    pub hparams: HParams,
    pub weights: Weights,
}

// SAFETY: the raw ggml/gguf contexts and the device buffer are not thread-safe
// under concurrent access. `Embedder` exposes only `&mut self` methods, so the
// model can move between threads but is never used from two threads at once.
unsafe impl Send for Model {}

struct DeviceWeights {
    ctx: *mut sys::ggml_context,
    buffer: sys::ggml_backend_buffer_t,
    backend: sys::ggml_backend_t,
}

impl Model {
    pub fn load(path: &Path) -> Result<Self> {
        let _span = tracing::info_span!("load", path = %path.display()).entered();
        let started = Instant::now();
        let c_path = CString::new(path.to_string_lossy().as_bytes()).map_err(|_| Error::InvalidPath)?;
        let mut host = ptr::null_mut();
        // SAFETY: `c_path` is a valid NUL-terminated string; the call creates
        // both contexts and hands their ownership to the caller.
        let gguf = unsafe {
            sys::gguf_init_from_file(
                c_path.as_ptr(),
                sys::gguf_init_params {
                    no_alloc: false,
                    ctx: &mut host,
                },
            )
        };
        if gguf.is_null() || host.is_null() {
            // SAFETY: freeing the handle just created here; `Drop` cannot run
            // because `Model` has not been constructed yet.
            unsafe {
                if !gguf.is_null() {
                    sys::gguf_free(gguf);
                }
            }
            return Err(Error::Load(path.display().to_string()));
        }
        let read_ms = started.elapsed().as_secs_f64() * 1e3;

        // From here `Drop` owns both contexts, so every early return frees them.
        let mut model = Self {
            gguf,
            host,
            device: None,
            hparams: placeholder_hparams(),
            weights: Weights::empty(),
        };
        // SAFETY: `gguf` and `host` are the live contexts created above and are
        // exclusively owned by `model` from here on.
        unsafe {
            let architecture = string(gguf, "general.architecture")?;
            if architecture != ARCHITECTURE {
                return Err(Error::UnsupportedArchitecture(architecture));
            }
            model.hparams = read_hparams(gguf)?;
            model.device = DeviceWeights::upload(&model_tensors(gguf, host))?;
            model.weights = model.resolve_weights()?;
        }

        // SAFETY: `host` is alive and its tensors are not mutated by this read.
        let (tensors, bytes) = unsafe { tensor_stats(&model_tensors(gguf, host)) };
        tracing::info!(
            tensors,
            mb = bytes as f64 / 1e6,
            blocks = model.hparams.blocks.len(),
            embedding_dim = model.hparams.embedding_dim,
            device = model
                .device
                .as_ref()
                // SAFETY: `d` comes from `self.device`, which owns the backend.
                .map(|d| unsafe { backend_name(d.backend) })
                .unwrap_or_else(|| "cpu".into()),
            read_ms,
            total_ms = started.elapsed().as_secs_f64() * 1e3,
            "model loaded"
        );
        Ok(model)
    }

    pub fn device_backend(&self) -> Option<sys::ggml_backend_t> {
        self.device.as_ref().map(|device| device.backend)
    }

    unsafe fn tensor(&self, name: &str) -> Result<Tensor> {
        let c_name = CString::new(name).map_err(|_| Error::MissingTensor(name.to_owned()))?;
        let ctx = self.device.as_ref().map(|device| device.ctx).unwrap_or(self.host);
        let tensor = sys::ggml_get_tensor(ctx, c_name.as_ptr());
        if tensor.is_null() {
            Err(Error::MissingTensor(name.to_owned()))
        } else {
            Ok(tensor)
        }
    }

    unsafe fn resolve_weights(&self) -> Result<Weights> {
        let h = &self.hparams;
        let t = |name: &str| self.tensor(name);
        let checked = |name: &str, expected: &[i64]| -> Result<Tensor> {
            let tensor = t(name)?;
            expect_shape(tensor, expected, name)?;
            Ok(tensor)
        };

        let mut blocks = Vec::with_capacity(h.blocks.len());
        for (index, block) in h.blocks.iter().enumerate() {
            let mut repeats = Vec::with_capacity(block.repeats);
            for repeat in 0..block.repeats {
                let prefix = format!("b.{index}.r.{repeat}");
                // Every repeat after the first sees the block output width.
                let input_channels = if repeat == 0 { block.in_channels } else { block.out_channels };
                repeats.push(RepeatWeights {
                    dw: checked(&format!("{prefix}.dw"), &[input_channels as i64, block.kernel as i64])?,
                    pw: checked(&format!("{prefix}.pw"), &[input_channels as i64, block.out_channels as i64])?,
                    pw_bias: checked(&format!("{prefix}.pw.bias"), &[block.out_channels as i64])?,
                });
            }
            let (residual_w, residual_b) = if block.residual {
                (
                    Some(checked(
                        &format!("b.{index}.res"),
                        &[block.in_channels as i64, block.out_channels as i64],
                    )?),
                    Some(checked(&format!("b.{index}.res.bias"), &[block.out_channels as i64])?),
                )
            } else {
                (None, None)
            };
            let se_hidden = (block.out_channels / h.se_reduction) as i64;
            blocks.push(BlockWeights {
                repeats,
                residual_w,
                residual_b,
                se_w1: checked(&format!("b.{index}.se.w1"), &[block.out_channels as i64, se_hidden])?,
                se_w2: checked(&format!("b.{index}.se.w2"), &[se_hidden, block.out_channels as i64])?,
            });
        }

        let last = h.last_channels() as i64;
        let attention = h.attention_channels as i64;
        Ok(Weights {
            blocks,
            attn_conv0: checked("attn.conv0", &[3 * last, attention])?,
            attn_conv0_bias: checked("attn.conv0.bias", &[attention])?,
            attn_bn_scale: checked("attn.bn.scale", &[attention])?,
            attn_bn_shift: checked("attn.bn.shift", &[attention])?,
            attn_conv2: checked("attn.conv2", &[attention, last])?,
            attn_conv2_bias: checked("attn.conv2.bias", &[last])?,
            emb_bn_scale: checked("emb.bn.scale", &[2 * last])?,
            emb_bn_shift: checked("emb.bn.shift", &[2 * last])?,
            emb_conv: checked("emb.conv", &[2 * last, h.embedding_dim as i64])?,
            emb_bias: checked("emb.conv.bias", &[h.embedding_dim as i64])?,
        })
    }
}

impl Drop for Model {
    fn drop(&mut self) {
        // Device weights first: they hold a backend and a buffer, the host context only memory.
        self.device = None;
        // SAFETY: both handles were created in `load` and are freed exactly once
        // here; the tensors referenced by `weights` are gone after this drop.
        unsafe {
            sys::ggml_free(self.host);
            sys::gguf_free(self.gguf);
        }
    }
}

impl DeviceWeights {
    /// Copies every host tensor to a GPU backend. `None` runs on the CPU against the mapped host data.
    unsafe fn upload(source: &[Tensor]) -> Result<Option<Self>> {
        if std::env::var_os("TITANET_CPU").is_some() {
            tracing::info!("TITANET_CPU set, keeping weights on the CPU");
            return Ok(None);
        }
        load_backends_once();
        let backend = sys::ggml_backend_init_by_type(sys::ggml_backend_dev_type_GGML_BACKEND_DEVICE_TYPE_GPU, ptr::null());
        if backend.is_null() {
            tracing::info!("no GPU backend, running on the CPU");
            return Ok(None);
        }
        let started = Instant::now();
        let ctx = sys::ggml_init(sys::ggml_init_params {
            mem_size: sys::ggml_tensor_overhead() * (source.len() + 8),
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
                return Err(Error::Ggml("device weight tensor"));
            }
            sys::ggml_backend_tensor_set(dst, (*src).data, 0, sys::ggml_nbytes(src));
        }
        tracing::info!(
            backend = backend_name(backend),
            mb = sys::ggml_backend_buffer_get_size(buffer) as f64 / 1e6,
            ms = started.elapsed().as_secs_f64() * 1e3,
            "weights uploaded"
        );
        Ok(Some(Self { ctx, buffer, backend }))
    }
}

impl Drop for DeviceWeights {
    fn drop(&mut self) {
        // SAFETY: all three handles were created together in `upload` and are
        // freed once, the buffer before the context it was allocated from.
        unsafe {
            sys::ggml_backend_buffer_free(self.buffer);
            sys::ggml_free(self.ctx);
            sys::ggml_backend_free(self.backend);
        }
    }
}

impl Weights {
    fn empty() -> Self {
        let null = ptr::null_mut();
        Self {
            blocks: Vec::new(),
            attn_conv0: null,
            attn_conv0_bias: null,
            attn_bn_scale: null,
            attn_bn_shift: null,
            attn_conv2: null,
            attn_conv2_bias: null,
            emb_bn_scale: null,
            emb_bn_shift: null,
            emb_conv: null,
            emb_bias: null,
        }
    }
}

/// The GGUF's tensors. Iterating the host context instead would also yield the
/// data blob `gguf_init_from_file` adds when it loads data, duplicating every weight.
unsafe fn model_tensors(gguf: *const sys::gguf_context, host: *mut sys::ggml_context) -> Vec<Tensor> {
    (0..sys::gguf_get_n_tensors(gguf))
        .map(|id| sys::ggml_get_tensor(host, sys::gguf_get_tensor_name(gguf, id)))
        .filter(|tensor| !tensor.is_null())
        .collect()
}

/// Checks the leading `ne` dimensions against what the compute graph expects.
/// A mismatch would otherwise reach `ggml_mul_mat`, which aborts the process.
unsafe fn expect_shape(tensor: Tensor, expected: &[i64], name: &str) -> Result<()> {
    let ne = (*tensor).ne;
    let actual = &ne[..expected.len()];
    if actual != expected {
        return Err(Error::InvalidMetadata {
            key: "tensor shape",
            message: format!("{name}: shape {actual:?}, expected {expected:?} (re-export with scripts/export.py)"),
        });
    }
    Ok(())
}

unsafe fn tensor_stats(tensors: &[Tensor]) -> (usize, usize) {
    (tensors.len(), tensors.iter().map(|&tensor| sys::ggml_nbytes(tensor)).sum())
}

fn placeholder_hparams() -> HParams {
    HParams {
        sample_rate: 0,
        feat_dim: 0,
        embedding_dim: 0,
        n_fft: 0,
        frame_length: 0,
        frame_shift: 0,
        preemphasis: 0.0,
        mel_low_freq: 0.0,
        mel_high_freq: 0.0,
        log_eps: 0.0,
        attention_channels: 0,
        se_reduction: 0,
        blocks: Vec::new(),
    }
}

unsafe fn read_hparams(ctx: *const sys::gguf_context) -> Result<HParams> {
    let u = |key: &str| u32_value(ctx, key).map(|v| v as usize);
    let f = |key: &str| f32_value(ctx, key);
    let count = u("titanet.blocks")?;
    let mut blocks = Vec::with_capacity(count.min(MAX_BLOCKS));
    for index in 0..count {
        let name = |suffix: &str| format!("titanet.block.{index}.{suffix}");
        blocks.push(BlockHParams {
            in_channels: u(&name("in_channels"))?,
            out_channels: u(&name("out_channels"))?,
            kernel: u(&name("kernel"))?,
            repeats: u(&name("repeats"))?,
            residual: u(&name("residual"))? != 0,
        });
    }
    let hparams = HParams {
        sample_rate: u("titanet.sample_rate")?,
        feat_dim: u("titanet.feat_dim")?,
        embedding_dim: u("titanet.embedding_dim")?,
        n_fft: u("titanet.n_fft")?,
        frame_length: u("titanet.frame_length_samples")?,
        frame_shift: u("titanet.frame_shift_samples")?,
        preemphasis: f("titanet.preemphasis")?,
        mel_low_freq: f("titanet.mel_low_freq")?,
        mel_high_freq: f("titanet.mel_high_freq")?,
        log_eps: f("titanet.log_eps")?,
        attention_channels: u("titanet.attention_channels")?,
        se_reduction: u("titanet.se_reduction")?,
        blocks,
    };
    validate_hparams(&hparams)?;
    tracing::debug!(?hparams, "hparams");
    Ok(hparams)
}

/// Upper bounds for metadata-supplied sizes: far above any real TitaNet
/// variant, and low enough that dimensions cannot overflow when multiplied in
/// the graph builders or request absurd allocations.
const MAX_DIM: usize = 1 << 20;
const MAX_BLOCKS: usize = 64;
const MAX_REPEATS: usize = 1024;
const MAX_KERNEL: usize = 1024;
const MAX_SAMPLE_RATE: usize = 1 << 20;

fn validate_hparams(h: &HParams) -> Result<()> {
    let invalid = |key: &'static str, message: &str| Error::InvalidMetadata {
        key,
        message: message.into(),
    };
    for (key, value, max) in [
        ("titanet.sample_rate", h.sample_rate, MAX_SAMPLE_RATE),
        ("titanet.feat_dim", h.feat_dim, MAX_DIM),
        ("titanet.embedding_dim", h.embedding_dim, MAX_DIM),
        ("titanet.n_fft", h.n_fft, MAX_DIM),
        ("titanet.frame_length_samples", h.frame_length, MAX_DIM),
        ("titanet.frame_shift_samples", h.frame_shift, MAX_DIM),
        ("titanet.attention_channels", h.attention_channels, MAX_DIM),
        ("titanet.se_reduction", h.se_reduction, MAX_DIM),
    ] {
        if value == 0 {
            return Err(invalid(key, "must be greater than zero"));
        }
        if value > max {
            return Err(invalid(key, "value is out of range"));
        }
    }
    if h.frame_length > h.n_fft {
        return Err(invalid("titanet.frame_length_samples", "must not exceed n_fft"));
    }
    if !h.preemphasis.is_finite() || !(0.0..=1.0).contains(&h.preemphasis) {
        return Err(invalid("titanet.preemphasis", "must be finite and within [0, 1]"));
    }
    for (key, value) in [
        ("titanet.mel_low_freq", h.mel_low_freq),
        ("titanet.mel_high_freq", h.mel_high_freq),
        ("titanet.log_eps", h.log_eps),
    ] {
        if !value.is_finite() || value < 0.0 {
            return Err(invalid(key, "must be finite and non-negative"));
        }
    }
    if h.mel_high_freq <= h.mel_low_freq || h.mel_high_freq as usize > h.sample_rate / 2 {
        return Err(invalid("titanet.mel_high_freq", "must be above low_freq and at most Nyquist"));
    }
    if h.blocks.is_empty() || h.blocks.len() > MAX_BLOCKS {
        return Err(invalid("titanet.blocks", "must be within 1..=64"));
    }
    let mut channels = h.feat_dim;
    for (index, block) in h.blocks.iter().enumerate() {
        let key = "titanet.block";
        if block.in_channels != channels {
            return Err(invalid(key, &format!("block {index} expects {channels} input channels")));
        }
        if block.out_channels == 0 || block.out_channels > MAX_DIM {
            return Err(invalid(key, &format!("block {index} has an invalid output channel count")));
        }
        if block.repeats == 0 || block.repeats > MAX_REPEATS {
            return Err(invalid(key, &format!("block {index} has an invalid repeat count")));
        }
        if block.kernel == 0 || block.kernel > MAX_KERNEL || block.kernel % 2 == 0 {
            return Err(invalid(key, &format!("block {index} kernel must be odd and positive")));
        }
        if block.residual && block.in_channels != block.out_channels {
            return Err(invalid(
                key,
                &format!("block {index} cannot add a residual of a different width"),
            ));
        }
        if !block.out_channels.is_multiple_of(h.se_reduction) {
            return Err(invalid(key, &format!("block {index} width is not divisible by se_reduction")));
        }
        channels = block.out_channels;
    }
    Ok(())
}

unsafe fn key(ctx: *const sys::gguf_context, name: &str) -> Result<i64> {
    let c_name = CString::new(name).map_err(|_| Error::MissingMetadata(name.to_owned()))?;
    let id = sys::gguf_find_key(ctx, c_name.as_ptr());
    (id >= 0).then_some(id).ok_or_else(|| Error::MissingMetadata(name.to_owned()))
}

unsafe fn string(ctx: *const sys::gguf_context, name: &str) -> Result<String> {
    let value = sys::gguf_get_val_str(ctx, key(ctx, name)?);
    if value.is_null() {
        return Err(Error::InvalidMetadata {
            key: "general.architecture",
            message: "null string".into(),
        });
    }
    Ok(CStr::from_ptr(value).to_string_lossy().into_owned())
}

unsafe fn u32_value(ctx: *const sys::gguf_context, name: &str) -> Result<u32> {
    Ok(sys::gguf_get_val_u32(ctx, key(ctx, name)?))
}

unsafe fn f32_value(ctx: *const sys::gguf_context, name: &str) -> Result<f32> {
    Ok(sys::gguf_get_val_f32(ctx, key(ctx, name)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The shipped TitaNet-Large geometry.
    fn valid_hparams() -> HParams {
        HParams {
            sample_rate: 16_000,
            feat_dim: 80,
            embedding_dim: 192,
            n_fft: 512,
            frame_length: 400,
            frame_shift: 160,
            preemphasis: 0.97,
            mel_low_freq: 0.0,
            mel_high_freq: 7600.0,
            log_eps: f32::EPSILON,
            attention_channels: 128,
            se_reduction: 8,
            blocks: vec![
                BlockHParams {
                    in_channels: 80,
                    out_channels: 1024,
                    kernel: 3,
                    repeats: 1,
                    residual: false,
                },
                BlockHParams {
                    in_channels: 1024,
                    out_channels: 1024,
                    kernel: 7,
                    repeats: 3,
                    residual: true,
                },
                BlockHParams {
                    in_channels: 1024,
                    out_channels: 1024,
                    kernel: 11,
                    repeats: 3,
                    residual: true,
                },
                BlockHParams {
                    in_channels: 1024,
                    out_channels: 1024,
                    kernel: 15,
                    repeats: 3,
                    residual: true,
                },
                BlockHParams {
                    in_channels: 1024,
                    out_channels: 3072,
                    kernel: 1,
                    repeats: 1,
                    residual: false,
                },
            ],
        }
    }

    fn rejected_key(hparams: &HParams) -> &'static str {
        match validate_hparams(hparams) {
            Err(Error::InvalidMetadata { key, .. }) => key,
            other => panic!("expected InvalidMetadata, got {other:?}"),
        }
    }

    fn assert_rejects(mutate: impl Fn(&mut HParams), key: &'static str) {
        let mut hparams = valid_hparams();
        mutate(&mut hparams);
        assert_eq!(rejected_key(&hparams), key);
    }

    #[test]
    fn accepts_the_model_geometry() {
        assert!(validate_hparams(&valid_hparams()).is_ok());
    }

    #[test]
    fn zero_dimensions_are_rejected() {
        assert_rejects(|h| h.sample_rate = 0, "titanet.sample_rate");
        assert_rejects(|h| h.feat_dim = 0, "titanet.feat_dim");
        assert_rejects(|h| h.embedding_dim = 0, "titanet.embedding_dim");
        assert_rejects(|h| h.n_fft = 0, "titanet.n_fft");
        assert_rejects(|h| h.frame_length = 0, "titanet.frame_length_samples");
        assert_rejects(|h| h.frame_shift = 0, "titanet.frame_shift_samples");
        assert_rejects(|h| h.attention_channels = 0, "titanet.attention_channels");
        assert_rejects(|h| h.se_reduction = 0, "titanet.se_reduction");
    }

    #[test]
    fn geometry_cross_checks_are_enforced() {
        assert_rejects(|h| h.frame_length = h.n_fft + 1, "titanet.frame_length_samples");
        assert_rejects(|h| h.mel_high_freq = h.mel_low_freq, "titanet.mel_high_freq");
        assert_rejects(|h| h.blocks.clear(), "titanet.blocks");
        assert_rejects(|h| h.blocks[1].in_channels = 1023, "titanet.block");
        assert_rejects(|h| h.blocks[1].kernel = 6, "titanet.block");
        assert_rejects(|h| h.blocks[1].out_channels = 512, "titanet.block");
        assert_rejects(|h| h.se_reduction = 3, "titanet.block");
    }

    #[test]
    fn non_finite_floats_are_rejected() {
        assert_rejects(|h| h.preemphasis = f32::NAN, "titanet.preemphasis");
        assert_rejects(|h| h.preemphasis = 1.5, "titanet.preemphasis");
        assert_rejects(|h| h.log_eps = -1.0, "titanet.log_eps");
    }
}
