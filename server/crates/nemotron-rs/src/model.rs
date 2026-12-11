use std::collections::HashMap;
use std::ffi::CString;
use std::path::Path;
use std::ptr;

use crate::encoder::{build_encoder, build_pre_encode, chunk_mask, positional_embedding};
use asr_core::devices::{DeviceWeights, LoadOptions};
use asr_core::gguf;
use asr_core::runtime::Graph;
use asr_core::{sys, Error, MelFeatures, MelFrontend, Result, Sentence, Tokenizer, Transcription};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelInfo {
    pub architecture: String,
    pub variant: String,
    pub head_kind: String,
    pub languages: Vec<String>,
    pub language_detection: bool,
    pub tensor_count: usize,
    pub encoder_layers: i32,
    pub encoder_dimension: i32,
    pub encoder_heads: i32,
    pub encoder_uses_bias: bool,
    pub vocabulary_size: i32,
    pub prompt_count: i32,
    pub predictor_hidden: i32,
    pub predictor_layers: i32,
    pub joint_hidden: i32,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct LongFormTranscription {
    pub segments: Vec<Transcription>,
}

impl LongFormTranscription {
    pub fn text(&self) -> String {
        self.segments
            .iter()
            .map(|segment| segment.text.trim())
            .filter(|text| !text.is_empty())
            .collect::<Vec<_>>()
            .join(" ")
    }
}

/// Loaded GGUF metadata and tensor storage.
///
/// The GGML context owns the mapped tensor data. It must outlive every tensor
/// pointer used by the inference graph, so it is kept beside the GGUF context.
pub struct Model {
    gguf: *mut sys::gguf_context,
    weights: *mut sys::ggml_context,
    info: ModelInfo,
    tokenizer: Tokenizer,
    prompts: HashMap<String, usize>,
    auto_prompt: usize,
    device: Option<DeviceWeights>,
}

// SAFETY: the model owns its contexts exclusively and carries no thread-bound
// state; `Send` only moves the whole owner, never shares it.
unsafe impl Send for Model {}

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
        if options.threads > 0 {
            asr_core::runtime::set_default_threads(options.threads);
        }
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
            // SAFETY: `gguf` is the live context created above; every reader only
            // queries its metadata.
            read_info(gguf).and_then(|info| Tokenizer::load(gguf).and_then(|tok| read_prompts(gguf).map(|p| (info, tok, p))))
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
        let (info, tokenizer, (prompts, auto_prompt)) = loaded;
        if info.architecture != "parakeet" {
            // SAFETY: on the failure path nothing else owns the two contexts
            // created above; each is released here exactly once.
            unsafe {
                sys::ggml_free(weights);
                sys::gguf_free(gguf);
            }
            return Err(Error::UnsupportedArchitecture(info.architecture, "parakeet"));
        }
        if info.head_kind != "rnnt" {
            // SAFETY: on the failure path nothing else owns the two contexts
            // created above; each is released here exactly once.
            unsafe {
                sys::ggml_free(weights);
                sys::gguf_free(gguf);
            }
            return Err(Error::UnsupportedHead(info.head_kind, "rnnt"));
        }
        let model = Self {
            gguf,
            weights,
            info,
            tokenizer,
            prompts,
            auto_prompt,
            device: None,
        };
        model.validate_tensor_catalog()?;
        let mut model = model;
        // SAFETY: the weights context is live and owned by `model`; the uploader
        // only duplicates its tensors into the device buffer.
        model.device = unsafe { DeviceWeights::load(model.weights, options, Some("NEMOTRON_CPU"))? };
        Ok(model)
    }

    pub fn info(&self) -> &ModelInfo {
        &self.info
    }

    pub fn tokenizer(&self) -> &Tokenizer {
        &self.tokenizer
    }

    pub fn prompt_id(&self, language: &str) -> Result<usize> {
        if language == "auto" {
            return Ok(self.auto_prompt);
        }
        self.prompts
            .get(language)
            .copied()
            .ok_or_else(|| Error::UnsupportedLanguage(language.to_owned()))
    }

    fn transcribe_chunk(&self, samples: &[f32], language: &str) -> Result<Transcription> {
        let features = MelFrontend::new(crate::mel_config())?.compute(samples)?;
        let (encoded, shape) = self.encode(&features, self.prompt_id(language)?)?;
        let tokens = self.decode(&encoded, shape[1] as usize)?;
        let ids = tokens.iter().map(|token| token.id).collect::<Vec<_>>();
        Ok(Transcription {
            text: self.tokenizer.decode_clean(&ids),
            tokens,
        })
    }

    pub fn transcribe(&self, vad: &mut vad_rs::Vad, samples: &[f32], language: &str) -> Result<LongFormTranscription> {
        self.transcribe_with(vad, samples, language, || false, |_| {}, |_| {})
    }

    pub fn transcribe_with(
        &self,
        vad: &mut vad_rs::Vad,
        samples: &[f32],
        language: &str,
        mut should_abort: impl FnMut() -> bool,
        mut on_segment: impl FnMut(&Transcription),
        mut on_progress: impl FnMut(i32),
    ) -> Result<LongFormTranscription> {
        let ranges = vad.segments(samples).map_err(|error| Error::Vad(error.to_string()))?;
        let total_samples = ranges
            .iter()
            .map(|range| range.end_sample.saturating_sub(range.start_sample))
            .sum::<usize>()
            .max(1);
        let mut processed_samples = 0;
        on_progress(0);
        let mut result = LongFormTranscription {
            segments: Vec::with_capacity(ranges.len()),
        };
        let mut last_frame = None;
        for range in ranges {
            if should_abort() {
                return Err(Error::Aborted);
            }
            let mut transcription = self.transcribe_chunk(&samples[range.start_sample..range.end_sample], language)?;
            let frame_offset = range.start_sample / 1280;
            for token in &mut transcription.tokens {
                token.frame += frame_offset;
            }
            if let Some(frame) = last_frame {
                transcription.tokens.retain(|token| token.frame > frame);
                let ids = transcription.tokens.iter().map(|token| token.id).collect::<Vec<_>>();
                transcription.text = self.tokenizer.decode_clean(&ids);
            }
            last_frame = transcription.tokens.last().map(|token| token.frame).or(last_frame);
            for segment in asr_core::segment::split_sentences(transcription.tokens, &self.tokenizer) {
                on_segment(&segment);
                result.segments.push(segment);
            }
            processed_samples += range.end_sample.saturating_sub(range.start_sample);
            on_progress(((processed_samples * 100) / total_samples).min(100) as i32);
        }
        Ok(result)
    }

    /// Transcribe one range the caller cut: no VAD and no long-form logic,
    /// for a host whose planner owns the ranges. Frames count from the range's
    /// first sample.
    pub fn transcribe_range(&self, samples: &[f32], language: &str) -> Result<Transcription> {
        self.transcribe_chunk(samples, language)
    }

    /// The sentences of a transcribed range, each with the frames it spans.
    pub fn sentences(&self, transcription: Transcription) -> Vec<Sentence> {
        asr_core::segment::sentences(transcription.tokens, &self.tokenizer, false)
    }

    pub fn encode_stem(&self, features: &MelFeatures) -> Result<(Vec<f32>, [i64; 3])> {
        // SAFETY: the model's contexts outlive the graph built here, and every
        // tensor is created in that graph's context from the model's catalog.
        unsafe {
            let runtime = asr_core::runtime::accelerated_runtime(self.device.as_ref().map(|device| device.backend()))?;
            let mut graph = Graph::new()?;
            let input = sys::ggml_new_tensor_4d(
                graph.ctx,
                sys::ggml_type_GGML_TYPE_F32,
                features.num_frames as i64,
                features.num_mels as i64,
                1,
                1,
            );
            let output = build_pre_encode(graph.ctx, self, input);
            graph.output(output);
            runtime.execute(&mut graph, &[(input, &features.data)])?;
            let shape = [(*output).ne[0], (*output).ne[1], (*output).ne[2]];
            let count = shape.iter().product::<i64>() as usize;
            let mut data = vec![0.0f32; count];
            sys::ggml_backend_tensor_get(output, data.as_mut_ptr().cast(), 0, data.len() * 4);
            Ok((data, shape))
        }
    }

    pub fn encode(&self, features: &MelFeatures, prompt_id: usize) -> Result<(Vec<f32>, [i64; 3])> {
        if prompt_id >= self.info.prompt_count as usize {
            return Err(Error::InvalidMetadata {
                key: "language",
                message: format!("prompt id {prompt_id} is out of range"),
            });
        }
        // SAFETY: the model's contexts outlive the graph built here, and every
        // tensor is created in that graph's context from the model's catalog.
        unsafe {
            let runtime = asr_core::runtime::accelerated_runtime(self.device.as_ref().map(|device| device.backend()))?;
            let mut graph = Graph::new()?;
            let input = sys::ggml_new_tensor_4d(
                graph.ctx,
                sys::ggml_type_GGML_TYPE_F32,
                features.num_frames as i64,
                features.num_mels as i64,
                1,
                1,
            );
            let built = build_encoder(graph.ctx, self, input, self.device.is_none());
            graph.output(built.output);
            let time = (*built.output).ne[1] as usize;
            let positions = positional_embedding(self.info.encoder_dimension as usize, time);
            let mask = chunk_mask(time, 56, 13);
            let mut prompt = vec![0.0f32; self.info.prompt_count as usize * time];
            for t in 0..time {
                prompt[t * self.info.prompt_count as usize + prompt_id] = 1.0;
            }
            runtime.execute(
                &mut graph,
                &[
                    (input, &features.data),
                    (built.position, &positions),
                    (built.mask, &mask),
                    (built.prompt, &prompt),
                ],
            )?;
            let shape = [(*built.output).ne[0], (*built.output).ne[1], (*built.output).ne[2]];
            let count = shape.iter().product::<i64>() as usize;
            let mut data = vec![0.0f32; count];
            sys::ggml_backend_tensor_get(built.output, data.as_mut_ptr().cast(), 0, data.len() * 4);
            Ok((data, shape))
        }
    }

    pub(crate) fn tensor(&self, name: &str) -> Option<*mut sys::ggml_tensor> {
        if let Some(device) = &self.device {
            let name = CString::new(name).ok()?;
            // SAFETY: the device context is live while the model owns it and
            // `name` is a valid C string.
            let tensor = unsafe { sys::ggml_get_tensor(device.ctx(), name.as_ptr()) };
            return (!tensor.is_null()).then_some(tensor);
        }
        self.cpu_tensor(name)
    }

    pub(crate) fn cpu_tensor(&self, name: &str) -> Option<*mut sys::ggml_tensor> {
        let name = CString::new(name).ok()?;
        // SAFETY: the weights context is live while the model owns it and
        // `name` is a valid C string.
        let tensor = unsafe { sys::ggml_get_tensor(self.weights, name.as_ptr()) };
        (!tensor.is_null()).then_some(tensor)
    }

    fn require(&self, name: impl AsRef<str>) -> Result<()> {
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
            "prompt.mlp.0.weight",
            "prompt.mlp.0.bias",
            "prompt.mlp.2.weight",
            "prompt.mlp.2.bias",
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
        // Nemotron 3.5 currently has two predictor LSTM layers.
        for layer in 0..2 {
            for suffix in ["Wx", "Wh", "bias"] {
                self.require(format!("pred.lstm.{layer}.{suffix}"))?;
            }
        }
        Ok(())
    }
}

impl Drop for Model {
    fn drop(&mut self) {
        // SAFETY: the weights context and the GGUF context were created by the
        // loader and are freed once, after every tensor borrowed from them.
        unsafe {
            sys::ggml_free(self.weights);
            sys::gguf_free(self.gguf);
        }
    }
}

/// # Safety
///
/// `ctx` must be a live GGUF context.
unsafe fn read_info(ctx: *const sys::gguf_context) -> Result<ModelInfo> {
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
        vocabulary_size: gguf::u32(ctx, "stt.parakeet.predictor.vocab")? as i32,
        prompt_count: gguf::optional_u32(ctx, "stt.parakeet.prompt.num_prompts").unwrap_or(0) as i32,
        predictor_hidden: gguf::u32(ctx, "stt.parakeet.predictor.hidden")? as i32,
        predictor_layers: gguf::u32(ctx, "stt.parakeet.predictor.n_layers")? as i32,
        joint_hidden: gguf::u32(ctx, "stt.parakeet.joint.hidden")? as i32,
    })
}

/// # Safety
///
/// `ctx` must be a live GGUF context.
unsafe fn read_prompts(ctx: *const sys::gguf_context) -> Result<(HashMap<String, usize>, usize)> {
    let locales = gguf::strings(ctx, "stt.parakeet.prompt.dictionary.locales")?;
    let indices_key = gguf::key(ctx, "stt.parakeet.prompt.dictionary.indices")?;
    let count = sys::gguf_get_arr_n(ctx, indices_key);
    if count != locales.len() {
        return Err(Error::InvalidMetadata {
            key: "stt.parakeet.prompt.dictionary.indices",
            message: "locale/index length mismatch".into(),
        });
    }
    let indices = std::slice::from_raw_parts(sys::gguf_get_arr_data(ctx, indices_key).cast::<i32>(), count);
    let prompts = locales.into_iter().zip(indices.iter().map(|&value| value as usize)).collect();
    let auto_prompt = sys::gguf_get_val_u32(ctx, gguf::key(ctx, "stt.parakeet.prompt.auto_id")?) as usize;
    Ok((prompts, auto_prompt))
}
