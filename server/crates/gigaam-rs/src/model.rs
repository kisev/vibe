//! The model and what it can do: run the Conformer encoder, decode a range
//! and split it into sentences. Nothing constructs a [`Model`] today —
//! [`Model::load`] refuses every GigaAM file by generation — so the methods
//! are the porting reference the Zapformer v4 work is written against.

use std::ffi::CString;
use std::path::Path;
use std::ptr;
use std::time::Instant;

use asr_core::devices::{DeviceWeights, LoadOptions};
use asr_core::gguf;
use asr_core::ops::Tensor;
use asr_core::runtime::{accelerated_runtime, read_f32, Graph};

use crate::encoder::{build_encoder, rotary_tables};
use crate::{sys, Error, MelFeatures, MelFrontend, Result, Sentence, Tokenizer, Transcription};

/// GigaAM is trained on utterances up to about 25 seconds.
pub const MAX_INPUT_SECONDS: f64 = 25.0;

/// The architecture every GigaAM export carries in `general.architecture`.
const ARCHITECTURE: &str = "gigaam";

/// The v3 Conformer metadata the reference encoder and head read, field for
/// field as the export's `stt.gigaam.*` schema names it. Nothing fills it
/// until the v4 loader lands.
#[derive(Debug, Clone, PartialEq)]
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
    pub encoder_d_ff: i32,
    pub encoder_conv_kernel: i32,
    pub subsampling_factor: i32,
    pub subs_kernel_size: i32,
    pub pos_emb_base: i32,
    pub predictor_hidden: i32,
    pub predictor_layers: i32,
    pub joint_hidden: i32,
    pub classes: i32,
    pub max_input_seconds: f64,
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
    device: Option<DeviceWeights>,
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

// SAFETY: the model owns its contexts exclusively and carries no thread-bound
// state; `Send` only moves the whole owner, never shares it.
unsafe impl Send for Model {}

impl Model {
    /// Read model metadata without allocating or uploading tensor data.
    ///
    /// Every GigaAM file is refused by generation today, so this names the
    /// generation it saw; a file of another architecture is refused by name.
    pub fn metadata(path: impl AsRef<Path>) -> Result<ModelInfo> {
        Err(Error::UnsupportedGeneration {
            generation: declared_generation(path.as_ref())?,
        })
    }

    pub fn load(path: impl AsRef<Path>) -> Result<Self> {
        Self::load_with(path, LoadOptions::default())
    }

    /// The load path today, and all of it: the file's metadata is read and the
    /// generation it declares is refused by name. No tensor is allocated, read
    /// or uploaded, so `options` changes nothing; it is taken for the host's
    /// loading contract.
    pub fn load_with(path: impl AsRef<Path>, _options: LoadOptions) -> Result<Self> {
        Err(Error::UnsupportedGeneration {
            generation: declared_generation(path.as_ref())?,
        })
    }

    pub fn info(&self) -> &ModelInfo {
        &self.info
    }

    pub fn tokenizer(&self) -> &Tokenizer {
        &self.tokenizer
    }

    /// v3 is Russian only; `""` and `auto` take the model's own language.
    fn validate_language(&self, language: &str) -> Result<()> {
        if language.is_empty() || language == "auto" || self.info.languages.iter().any(|known| known == language) {
            Ok(())
        } else {
            Err(Error::Core(asr_core::Error::UnsupportedLanguage(language.to_owned())))
        }
    }

    fn transcribe_chunk(&self, samples: &[f32], language: &str) -> Result<Transcription> {
        self.validate_language(language)?;
        let started = Instant::now();
        let features = MelFrontend::new(crate::mel_config())?.compute(samples)?;
        let mel_ms = started.elapsed().as_millis();
        let encoder_started = Instant::now();
        let (encoded, shape) = self.encode(&features)?;
        let encoder_ms = encoder_started.elapsed().as_millis();
        let time = shape[1] as usize;
        let decoder_started = Instant::now();
        let tokens = self.decode(&encoded, time)?;
        let ids = tokens.iter().map(|token| token.id).collect::<Vec<_>>();
        let text = self.tokenizer.decode_clean(&ids);
        eprintln!(
            "[gigaam][chunk] samples={} mel_ms={mel_ms} encoder_ms={encoder_ms} decoder_ms={} frames={time} tokens={} total_ms={}",
            samples.len(),
            decoder_started.elapsed().as_millis(),
            tokens.len(),
            started.elapsed().as_millis()
        );
        Ok(Transcription { text, tokens })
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

    /// Runs the Conformer encoder for already computed mel features.
    pub fn encode(&self, features: &MelFeatures) -> Result<(Vec<f32>, [i64; 3])> {
        // SAFETY: the model's contexts outlive the graph built here, every
        // tensor is created in that graph's context from the model's catalog,
        // and each input slice fills its tensor exactly.
        unsafe {
            let runtime = accelerated_runtime(self.device.as_ref().map(|device| device.backend()))?;
            let mut graph = Graph::new()?;
            let input = sys::ggml_new_tensor_4d(
                graph.ctx,
                sys::ggml_type_GGML_TYPE_F32,
                features.num_frames as i64,
                features.num_mels as i64,
                1,
                1,
            );
            let built = build_encoder(graph.ctx, self, input);
            graph.output(built.output);
            let time = (*built.output).ne[1] as usize;
            let head_dim = self.info.encoder_dimension as usize / self.info.encoder_heads as usize;
            let (cos, sin) = rotary_tables(head_dim, time, self.info.pos_emb_base as f64);
            runtime.execute(&mut graph, &[(input, &features.data), (built.cos, &cos), (built.sin, &sin)])?;
            let shape = [(*built.output).ne[0], (*built.output).ne[1], (*built.output).ne[2]];
            let data = read_f32(built.output)?;
            Ok((data, shape))
        }
    }

    /// A tensor of the model's weights by the export's name, on the device
    /// that holds them.
    pub(crate) fn tensor(&self, name: &str) -> Option<Tensor> {
        match &self.device {
            Some(device) => lookup_tensor(device.ctx(), name),
            None => self.cpu_tensor(name),
        }
    }

    pub(crate) fn cpu_tensor(&self, name: &str) -> Option<Tensor> {
        lookup_tensor(self.weights, name)
    }
}

/// The generation a GigaAM file at `path` declares, read through the shared
/// metadata readers. A file that is not GigaAM is refused by architecture
/// instead; one that cannot be opened reports the core's load error.
fn declared_generation(path: &Path) -> Result<String> {
    with_metadata(path, |ctx| {
        // SAFETY: `ctx` is the live context `with_metadata` opened for this read.
        unsafe { generation(ctx) }
    })
}

/// Opens `path` metadata-only, hands the live GGUF context to `read`, and
/// frees it again: no tensor data is allocated or read.
fn with_metadata<T>(path: &Path, read: impl FnOnce(*const sys::gguf_context) -> Result<T>) -> Result<T> {
    let name = CString::new(path.to_string_lossy().as_bytes()).map_err(|_| Error::Core(asr_core::Error::InvalidPath))?;
    let mut weights = ptr::null_mut();
    // SAFETY: the path is a valid C string, `weights` is a live slot the call
    // fills, and the params block is plain data.
    let gguf = unsafe {
        sys::gguf_init_from_file(
            name.as_ptr(),
            sys::gguf_init_params {
                no_alloc: true,
                ctx: &mut weights,
            },
        )
    };
    if gguf.is_null() {
        return Err(Error::Core(asr_core::Error::Load(path.display().to_string())));
    }
    // `read` receives the live context `gguf_init_from_file` created above and
    // queries only its metadata.
    let result = read(gguf);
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

/// The generation a GigaAM file names itself by: `general.version` when the
/// export carries it (the published v3 files write `v3`), else its
/// `stt.variant`. A file of another architecture is refused by name instead.
///
/// # Safety
///
/// `ctx` must be a live GGUF context.
unsafe fn generation(ctx: *const sys::gguf_context) -> Result<String> {
    let architecture = string_value(ctx, "general.architecture")?
        .ok_or(Error::Core(asr_core::Error::MissingMetadata("general.architecture")))?;
    if architecture != ARCHITECTURE {
        return Err(Error::UnsupportedArchitecture(architecture));
    }
    // The label is best effort: the file is refused either way, so a version
    // or variant that is not a string names nothing and the next source counts.
    let generation = generation_label(
        label_value(ctx, "general.version").as_deref(),
        label_value(ctx, "stt.variant").as_deref(),
    );
    Ok(generation)
}

/// The string a key holds, or `None` when it is absent. A key of another
/// type is a named error from the core's reader, which checks the type
/// before the typed read libgguf would abort on.
///
/// # Safety
///
/// `ctx` must be a live GGUF context.
unsafe fn string_value(ctx: *const sys::gguf_context, name: &'static str) -> Result<Option<String>> {
    match gguf::optional_key(ctx, name) {
        None => Ok(None),
        Some(_) => Ok(Some(gguf::string(ctx, name)?)),
    }
}

/// [`string_value`] for a label source: a key of another type names nothing
/// rather than failing.
///
/// # Safety
///
/// `ctx` must be a live GGUF context.
unsafe fn label_value(ctx: *const sys::gguf_context, name: &'static str) -> Option<String> {
    string_value(ctx, name).ok().flatten()
}

/// The label of a GigaAM file: its `general.version`, else its `stt.variant`
/// with the family prefix removed (`gigaam-v3-rnnt` reads `v3-rnnt`); a file
/// naming neither is unversioned.
fn generation_label(version: Option<&str>, variant: Option<&str>) -> String {
    if let Some(version) = version.filter(|version| !version.is_empty()) {
        return version.to_owned();
    }
    match variant.filter(|variant| !variant.is_empty()) {
        Some(variant) => variant.strip_prefix("gigaam-").unwrap_or(variant).to_owned(),
        None => "unversioned".to_owned(),
    }
}

/// The tensor called `name` in a weights context.
fn lookup_tensor(ctx: *mut sys::ggml_context, name: &str) -> Option<Tensor> {
    let name = CString::new(name).ok()?;
    // SAFETY: `ctx` is a live context and `name` a valid C string.
    let tensor = unsafe { sys::ggml_get_tensor(ctx, name.as_ptr()) };
    (!tensor.is_null()).then_some(tensor)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_version_key_wins() {
        assert_eq!(generation_label(Some("v3"), Some("gigaam-v3-rnnt")), "v3");
    }

    #[test]
    fn a_variant_names_a_file_without_a_version() {
        assert_eq!(generation_label(None, Some("gigaam-v3-ctc")), "v3-ctc");
        assert_eq!(generation_label(None, Some("v2")), "v2");
    }

    #[test]
    fn empty_and_missing_keys_are_the_same_thing() {
        assert_eq!(generation_label(Some(""), Some("gigaam-v3-rnnt")), "v3-rnnt");
        assert_eq!(generation_label(Some(""), Some("")), "unversioned");
        assert_eq!(generation_label(None, None), "unversioned");
    }
}
