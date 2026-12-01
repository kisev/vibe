//! Getting a Parakeet GGUF off disk and into a [`Model`]: reading the metadata
//! keys, checking the tensor catalog is complete, and uploading the weights to
//! a GPU backend when one is available.
//!
//! Inference itself lives in [`crate::model`]; nothing here runs a graph.

use std::ffi::CString;
use std::path::Path;
use std::ptr;
use std::time::Instant;

use crate::model::{Model, ModelInfo};
use asr_core::devices::{DeviceWeights, LoadOptions};
use asr_core::gguf;
use asr_core::{sys, Error, Result, Tokenizer};

pub use asr_core::devices::gpu_devices;

impl Model {
    /// Read model metadata without allocating or uploading tensor data.
    pub fn metadata(path: impl AsRef<Path>) -> Result<ModelInfo> {
        let path = CString::new(path.as_ref().to_string_lossy().as_bytes()).map_err(|_| Error::InvalidPath)?;
        let mut weights = ptr::null_mut();
        // SAFETY: the path is a valid C string, `weights` is a live slot the call
        // fills, and the params block is plain data.
        let gguf = unsafe {
            sys::gguf_init_from_file(
                path.as_ptr(),
                sys::gguf_init_params {
                    no_alloc: true,
                    ctx: &mut weights,
                },
            )
        };
        if gguf.is_null() {
            return Err(Error::Load(path.to_string_lossy().into_owned()));
        }
        // SAFETY: `gguf` is the live context created above; `read_info` only
        // queries its metadata.
        let result = unsafe { read_info(gguf) };
        // SAFETY: the contexts created above are released here on every path of
        // this probe, which never hands them out.
        unsafe {
            if !weights.is_null() {
                sys::ggml_free(weights);
            }
            sys::gguf_free(gguf);
        }
        result
    }

    pub fn load(path: impl AsRef<Path>) -> Result<Self> {
        Self::load_with(path, LoadOptions::default())
    }

    pub fn load_with(path: impl AsRef<Path>, options: LoadOptions) -> Result<Self> {
        let started = Instant::now();
        if options.threads > 0 {
            asr_core::runtime::set_default_threads(options.threads);
        }
        eprintln!("[parakeet][load] begin path={}", path.as_ref().display());
        let path = CString::new(path.as_ref().to_string_lossy().as_bytes()).map_err(|_| Error::InvalidPath)?;
        let mut weights = ptr::null_mut();
        // SAFETY: the path is a valid C string, `weights` is a live slot the call
        // fills, and the params block is plain data.
        let gguf = unsafe {
            sys::gguf_init_from_file(
                path.as_ptr(),
                sys::gguf_init_params {
                    no_alloc: false,
                    ctx: &mut weights,
                },
            )
        };
        if gguf.is_null() || weights.is_null() {
            if !gguf.is_null() {
                // SAFETY: the GGUF context created above has no owner on the
                // failure path; it is released here.
                unsafe { sys::gguf_free(gguf) };
            }
            return Err(Error::Load(path.to_string_lossy().into_owned()));
        }

        let loaded = match unsafe {
            // SAFETY: `gguf` is the live context created above; both readers only
            // query its metadata.
            read_info(gguf).and_then(|info| Tokenizer::load(gguf).map(|tok| (info, tok)))
        } {
            Ok(loaded) => loaded,
            Err(error) => {
                // SAFETY: on the failure path nothing else owns the two contexts
                // created above; each is released here exactly once.
                unsafe {
                    sys::ggml_free(weights);
                    sys::gguf_free(gguf);
                }
                return Err(error);
            }
        };
        let (info, tokenizer) = loaded;
        if info.architecture != "parakeet" {
            // SAFETY: on the failure path nothing else owns the two contexts
            // created above; each is released here exactly once.
            unsafe {
                sys::ggml_free(weights);
                sys::gguf_free(gguf);
            }
            return Err(Error::UnsupportedArchitecture(info.architecture, "parakeet"));
        }
        if info.head_kind != "tdt" {
            // SAFETY: on the failure path nothing else owns the two contexts
            // created above; each is released here exactly once.
            unsafe {
                sys::ggml_free(weights);
                sys::gguf_free(gguf);
            }
            return Err(Error::UnsupportedHead(info.head_kind, "tdt"));
        }
        let model = Self {
            gguf,
            weights,
            info,
            tokenizer,
            device: None,
        };
        if model.info.tdt_durations.is_empty() || model.info.tdt_durations.len() != model.info.joint_extra_outputs as usize {
            return Err(Error::InvalidMetadata {
                key: "stt.parakeet.tdt.durations",
                message: format!(
                    "duration count {} does not match joint extra outputs {}",
                    model.info.tdt_durations.len(),
                    model.info.joint_extra_outputs
                ),
            });
        }
        model.validate_tensor_catalog()?;
        let mut model = model;
        // SAFETY: the weights context is live and owned by `model`; the uploader
        // only duplicates its tensors into the device buffer.
        model.device = unsafe { DeviceWeights::load(model.weights, options, Some("PARAKEET_CPU"))? };
        eprintln!(
            "[parakeet][load] done elapsed_ms={} variant={} tensors={} backend={}",
            started.elapsed().as_millis(),
            model.info.variant,
            model.info.tensor_count,
            if model.device.is_some() { "gpu" } else { "cpu" }
        );
        Ok(model)
    }

    pub(crate) fn require(&self, name: impl AsRef<str>) -> Result<()> {
        let name = name.as_ref();
        self.cpu_tensor(name)
            .map(|_| ())
            .ok_or_else(|| Error::MissingTensor(name.to_owned()))
    }

    fn validate_tensor_catalog(&self) -> Result<()> {
        for name in [
            "enc.pre_encode.conv.0.weight",
            "enc.pre_encode.conv.0.bias",
            "enc.pre_encode.conv.2.weight",
            "enc.pre_encode.conv.2.bias",
            "enc.pre_encode.conv.3.weight",
            "enc.pre_encode.conv.3.bias",
            "enc.pre_encode.conv.5.weight",
            "enc.pre_encode.conv.5.bias",
            "enc.pre_encode.conv.6.weight",
            "enc.pre_encode.conv.6.bias",
            "enc.pre_encode.out.weight",
            "enc.pre_encode.out.bias",
            "pred.embed.weight",
            "joint.enc.weight",
            "joint.enc.bias",
            "joint.pred.weight",
            "joint.pred.bias",
            "joint.out.weight",
            "joint.out.bias",
        ] {
            self.require(name)?;
        }
        for layer in 0..self.info.encoder_layers {
            for suffix in [
                "norm_ff1.weight",
                "norm_ff1.bias",
                "ff1.linear1.weight",
                "ff1.linear2.weight",
                "norm_attn.weight",
                "norm_attn.bias",
                "attn.linear_q.weight",
                "attn.linear_k.weight",
                "attn.linear_v.weight",
                "attn.linear_out.weight",
                "attn.linear_pos.weight",
                "attn.pos_bias_u",
                "attn.pos_bias_v",
                "norm_conv.weight",
                "norm_conv.bias",
                "conv.pointwise1.weight",
                "conv.depthwise.weight",
                "conv.pointwise2.weight",
                "conv.bn.weight",
                "conv.bn.bias",
                "conv.bn.running_mean",
                "conv.bn.running_var",
                "norm_ff2.weight",
                "norm_ff2.bias",
                "ff2.linear1.weight",
                "ff2.linear2.weight",
                "norm_out.weight",
                "norm_out.bias",
            ] {
                self.require(format!("enc.blocks.{layer}.{suffix}"))?;
            }
            if self.info.encoder_uses_bias {
                for suffix in [
                    "ff1.linear1.bias",
                    "ff1.linear2.bias",
                    "attn.linear_q.bias",
                    "attn.linear_k.bias",
                    "attn.linear_v.bias",
                    "attn.linear_out.bias",
                    "conv.pointwise1.bias",
                    "conv.depthwise.bias",
                    "conv.pointwise2.bias",
                    "ff2.linear1.bias",
                    "ff2.linear2.bias",
                ] {
                    self.require(format!("enc.blocks.{layer}.{suffix}"))?;
                }
            }
        }
        for layer in 0..self.info.predictor_layers {
            for suffix in ["Wx", "Wh", "bias"] {
                if suffix == "bias" && self.cpu_tensor(&format!("pred.lstm.{layer}.bias")).is_none() {
                    self.require(format!("decoder.lstm.{layer}.b_ih"))?;
                    self.require(format!("decoder.lstm.{layer}.b_hh"))?;
                } else {
                    self.require(format!("pred.lstm.{layer}.{suffix}"))?;
                }
            }
        }
        Ok(())
    }
}

/// # Safety
///
/// `ctx` must be a live GGUF context.
unsafe fn read_info(ctx: *const sys::gguf_context) -> Result<ModelInfo> {
    if gguf::optional_key(ctx, "stt.variant").is_none() {
        return Ok(ModelInfo {
            architecture: gguf::string(ctx, "general.architecture")?,
            variant: "tdt-0.6b-v3".into(),
            head_kind: "tdt".into(),
            languages: V3_LANGUAGES.iter().map(|value| (*value).to_owned()).collect(),
            language_detection: true,
            tensor_count: sys::gguf_get_n_tensors(ctx) as usize,
            encoder_layers: gguf::u32_fallback(ctx, "parakeet.n_layers")? as i32,
            encoder_dimension: gguf::u32_fallback(ctx, "parakeet.d_model")? as i32,
            encoder_heads: gguf::u32_fallback(ctx, "parakeet.n_heads")? as i32,
            encoder_uses_bias: false,
            encoder_xscaling: true,
            encoder_conv_kernel: gguf::u32_fallback(ctx, "parakeet.conv_kernel")? as i32,
            vocabulary_size: gguf::u32_fallback(ctx, "parakeet.vocab_size")? as i32 + 1,
            predictor_hidden: gguf::u32_fallback(ctx, "parakeet.pred_hidden")? as i32,
            predictor_layers: gguf::u32_fallback(ctx, "parakeet.pred_layers")? as i32,
            joint_hidden: gguf::u32_fallback(ctx, "parakeet.joint_hidden")? as i32,
            joint_extra_outputs: gguf::u32_fallback(ctx, "parakeet.n_tdt_durations")? as i32,
            joint_activation: "relu".into(),
            tdt_durations: gguf::i32_array(ctx, "parakeet.tdt_durations")?,
            tdt_max_symbols: 10,
        });
    }
    Ok(ModelInfo {
        architecture: gguf::string(ctx, "general.architecture")?,
        variant: gguf::string(ctx, "stt.variant")?,
        head_kind: gguf::string(ctx, "stt.parakeet.head_kind")?,
        languages: gguf::strings(ctx, "general.languages")?,
        language_detection: gguf::optional_bool(ctx, "stt.capability.lang_detect").unwrap_or(false),
        tensor_count: sys::gguf_get_n_tensors(ctx) as usize,
        encoder_layers: gguf::u32(ctx, "stt.parakeet.encoder.n_layers")? as i32,
        encoder_dimension: gguf::u32(ctx, "stt.parakeet.encoder.d_model")? as i32,
        encoder_heads: gguf::u32(ctx, "stt.parakeet.encoder.n_heads")? as i32,
        encoder_uses_bias: gguf::boolean(ctx, "stt.parakeet.encoder.use_bias")?,
        encoder_xscaling: gguf::optional_bool(ctx, "stt.parakeet.encoder.xscaling").unwrap_or(false),
        encoder_conv_kernel: gguf::u32(ctx, "stt.parakeet.encoder.conv_kernel")? as i32,
        vocabulary_size: gguf::u32(ctx, "stt.parakeet.predictor.vocab")? as i32,
        predictor_hidden: gguf::u32(ctx, "stt.parakeet.predictor.hidden")? as i32,
        predictor_layers: gguf::u32(ctx, "stt.parakeet.predictor.n_layers")? as i32,
        joint_hidden: gguf::u32(ctx, "stt.parakeet.joint.hidden")? as i32,
        joint_extra_outputs: gguf::u32(ctx, "stt.parakeet.joint.num_extra_outputs")? as i32,
        joint_activation: gguf::string(ctx, "stt.parakeet.joint.activation")?,
        tdt_durations: gguf::i32_array(ctx, "stt.parakeet.tdt.durations")?,
        tdt_max_symbols: gguf::optional_u32(ctx, "stt.parakeet.tdt.max_symbols").unwrap_or(10) as i32,
    })
}

const V3_LANGUAGES: &[&str] = &[
    "bg", "hr", "cs", "da", "nl", "en", "et", "fi", "fr", "de", "el", "hu", "it", "lv", "lt", "mt", "pl", "pt", "ro", "ru", "sk",
    "sl", "es", "sv", "uk",
];

fn tensor_alias(name: &str) -> Option<String> {
    let direct = match name {
        "enc.pre_encode.conv.0.weight" => "encoder.pre.conv.0.weight",
        "enc.pre_encode.conv.0.bias" => "encoder.pre.conv.0.bias",
        "enc.pre_encode.conv.2.weight" => "encoder.pre.conv.2.weight",
        "enc.pre_encode.conv.2.bias" => "encoder.pre.conv.2.bias",
        "enc.pre_encode.conv.3.weight" => "encoder.pre.conv.3.weight",
        "enc.pre_encode.conv.3.bias" => "encoder.pre.conv.3.bias",
        "enc.pre_encode.conv.5.weight" => "encoder.pre.conv.5.weight",
        "enc.pre_encode.conv.5.bias" => "encoder.pre.conv.5.bias",
        "enc.pre_encode.conv.6.weight" => "encoder.pre.conv.6.weight",
        "enc.pre_encode.conv.6.bias" => "encoder.pre.conv.6.bias",
        "enc.pre_encode.out.weight" => "encoder.pre.out.weight",
        "enc.pre_encode.out.bias" => "encoder.pre.out.bias",
        "pred.embed.weight" => "decoder.embed.weight",
        _ => "",
    };
    if !direct.is_empty() {
        return Some(direct.into());
    }
    if let Some(rest) = name.strip_prefix("pred.lstm.") {
        return Some(format!(
            "decoder.lstm.{}",
            rest.replace(".Wx", ".w_ih").replace(".Wh", ".w_hh")
        ));
    }
    let rest = name.strip_prefix("enc.blocks.")?;
    let (layer, suffix) = rest.split_once('.')?;
    let suffix = suffix
        .replace("attn.linear_q", "attn.q")
        .replace("attn.linear_k", "attn.k")
        .replace("attn.linear_v", "attn.v")
        .replace("attn.linear_out", "attn.out")
        .replace("attn.linear_pos", "attn.pos")
        .replace("conv.pointwise1", "conv.pw1")
        .replace("conv.depthwise", "conv.dw")
        .replace("conv.pointwise2", "conv.pw2");
    Some(format!("encoder.layers.{layer}.{suffix}"))
}

pub(crate) fn lookup_tensor(ctx: *mut sys::ggml_context, name: &str) -> Option<*mut sys::ggml_tensor> {
    for candidate in [Some(name.to_owned()), tensor_alias(name)].into_iter().flatten() {
        let candidate = CString::new(candidate).ok()?;
        // SAFETY: `ctx` is a live context and `candidate` a valid C string.
        let tensor = unsafe { sys::ggml_get_tensor(ctx, candidate.as_ptr()) };
        if !tensor.is_null() {
            return Some(tensor);
        }
    }
    None
}
