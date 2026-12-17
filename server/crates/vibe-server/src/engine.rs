//! The native ASR engine host. Every family loads through its own Rust crate
//! over the prebuilt GGML libraries — no C++ engine, no cmake — and the
//! planner drives the bounded families: their audio is cut into ranges by the
//! VAD or by an external plan, and each range goes to the model whole.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Mutex, OnceLock};

use anyhow::{bail, Context as _};
use asr_core::sys;
use serde::{Deserialize, Serialize};

use crate::plan::SAMPLE_RATE;

/// Where a user whose model this engine refuses should look next.
const CATALOG_HINT: &str = "choose a supported model from the model catalog";

/// The input window every bounded family documents today; the per-model
/// windows arrive with the curated GigaAM v4 and Nemotron work.
const BOUNDED_WINDOW_SECONDS: f64 = 30.0;

/// The VAD a request names. Silero's ggml container is segmented by vad-rs; a
/// Nemotron-3-Diarization GGUF serves as the VAD through its per-frame
/// speaker probabilities, which double as voice activity.
pub enum VadModel {
    Silero {
        options: vad_rs::Options,
        vad: Box<vad_rs::Vad>,
    },
    Nemotron(Box<nemotron_diarize_rs::Diarizer>),
}

impl VadModel {
    /// Speech ranges in samples, within the family's window.
    fn segments(&mut self, samples: &[f32], bound_ms: f64) -> anyhow::Result<Vec<vad_rs::SpeechSegment>> {
        match self {
            VadModel::Silero { vad, .. } => Ok(vad.segments(samples)?),
            VadModel::Nemotron(diarizer) => {
                let probabilities = diarizer.probabilities(samples)?;
                let options = vad_options_for(bound_ms);
                Ok(nemotron_speech(&probabilities, options)
                    .into_iter()
                    .map(|(start_sample, end_sample)| vad_rs::SpeechSegment {
                        start_sample,
                        end_sample,
                    })
                    .collect())
            }
        }
    }
}

/// One VAD model per path.
pub struct VadCache {
    pub path: String,
    pub vad: VadModel,
}

impl VadCache {
    /// The Silero segmentation options; the Nemotron VAD has none of its own.
    #[cfg(test)]
    pub fn options(&self) -> Option<vad_rs::Options> {
        match &self.vad {
            VadModel::Silero { options, .. } => Some(*options),
            VadModel::Nemotron(_) => None,
        }
    }
}

impl std::fmt::Debug for VadCache {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("VadCache").field("path", &self.path).finish()
    }
}

/// One word of a segment, in centiseconds like [`Segment`]'s bounds.
#[derive(Debug, Clone, Default, Serialize, Deserialize, utoipa::ToSchema)]
pub struct Word {
    pub start: i64,
    pub end: i64,
    pub text: String,
}

/// A transcript segment with timestamps in centiseconds, matching the units
/// the formatters and the diarization overlap matcher expect.
#[derive(Debug, Clone, Default, Serialize, Deserialize, utoipa::ToSchema)]
pub struct Segment {
    pub start: i64,
    pub end: i64,
    pub text: String,
    pub no_speech_prob: f32,
    /// Empty unless the family produced word timings for this segment.
    pub words: Vec<Word>,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct TranscribeResult {
    pub segments: Vec<Segment>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
}

impl TranscribeResult {
    pub fn text(&self) -> String {
        let mut text = String::new();
        for (index, segment) in self.segments.iter().enumerate() {
            if index > 0 {
                text.push(' ');
            }
            text.push_str(segment.text.trim());
        }
        text
    }
}

/// Progress callbacks for a chunked or streaming run. `on_progress` receives
/// the completed fraction as a percentage (0–100); `on_segment` fires as soon
/// as a segment is final; `should_abort` is polled between chunks.
pub type OnProgress<'a> = Box<dyn FnMut(usize) + 'a>;
pub type OnSegment<'a> = Box<dyn FnMut(&Segment) + 'a>;
pub type ShouldAbort<'a> = Box<dyn FnMut() -> bool + 'a>;

#[derive(Default)]
pub struct StreamCallbacks<'a> {
    pub on_progress: Option<OnProgress<'a>>,
    pub on_segment: Option<OnSegment<'a>>,
    pub should_abort: Option<ShouldAbort<'a>>,
}

/// The request options the CLI and the HTTP form build. The retired whisper
/// knobs stay on the struct so an older desktop's request still parses; the
/// engine warns once and ignores them.
#[derive(Debug, Clone, Default, Serialize)]
pub struct TranscribeOptions {
    pub language: Option<String>,
    pub detect_language: bool,
    pub translate: bool,
    pub threads: i32,
    pub prompt: Option<String>,
    /// Kept for the CLI/HTTP surface; the crates' own logging is a process
    /// setting, never part of a request's identity.
    #[allow(dead_code)]
    #[serde(skip)]
    pub verbose: bool,
    pub temperature: f32,
    pub max_text_ctx: i32,
    pub word_timestamps: bool,
    pub max_segment_len: i32,
    pub sampling_greedy: bool,
    pub best_of: i32,
    pub beam_size: i32,
    pub stable_timestamps: bool,
    pub vad_model_path: Option<String>,
}

/// A request the loaded engine refuses by contract. Each variant carries its
/// own stable code, so the CLI and the HTTP layer classify a rejection by type
/// instead of matching the engine's prose.
#[derive(Debug, thiserror::Error)]
pub enum RequestError {
    #[error("{engine} supports only {only}")]
    Language { engine: String, only: String },
    #[error("{engine} does not support translation")]
    Translation { engine: String },
    #[error("{engine} does not support text prompts")]
    TextPrompt { engine: String },
}

impl RequestError {
    /// The code a client reads. A language rejection keeps its documented
    /// code; every other option rejection gets the option-level one.
    pub fn code(&self) -> &'static str {
        match self {
            Self::Language { .. } => "unsupported_language",
            Self::Translation { .. } | Self::TextPrompt { .. } => "unsupported_option",
        }
    }
}

/// The memory an inference ran out of, when that is why it failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AllocationFailure {
    /// Device memory. Reloading on the CPU is the recovery a client can offer.
    Gpu,
    /// System memory, which the CPU would run out of the same way.
    System,
}

/// Classify an engine error as an allocation failure, naming the backend where
/// the message does. The markers are the backends' own wording: "out of
/// memory" and "failed to allocate" from GGML, Vulkan's `OutOfDeviceMemoryError`.
/// This one list decides both the HTTP error code and whether a chunk is split.
pub fn allocation_failure(error: &anyhow::Error) -> Option<AllocationFailure> {
    const MARKERS: [&str; 5] = [
        "out of memory",
        "out of device memory",
        "failed to allocate",
        "outofmemory",       // std::bad_alloc / OutOfMemoryError spellings
        "outofdevicememory", // vk::OutOfDeviceMemoryError
    ];
    const GPU_MARKERS: [&str; 6] = ["cuda", "gpu", "metal", "vulkan", "vk::", "device memory"];

    let message = format!("{error:#}").to_ascii_lowercase();
    if !MARKERS.iter().any(|marker| message.contains(marker)) {
        return None;
    }
    if GPU_MARKERS.iter().any(|marker| message.contains(marker)) {
        Some(AllocationFailure::Gpu)
    } else {
        Some(AllocationFailure::System)
    }
}

#[derive(Debug, Clone, Serialize, utoipa::ToSchema)]
pub struct EngineCapabilities {
    pub engine: String,
    pub requires_vad: bool,
    pub languages: Vec<String>,
    pub language_detection: bool,
    pub streaming: bool,
    pub translation: bool,
    pub timestamps: bool,
    pub text_prompts: bool,
    /// Whether stable-timestamp correction applies. No native family does;
    /// clients gate the control on this flag, never on the engine name.
    pub stable_timestamps: bool,
    /// Whether the whisper-style decoding knobs apply. None does.
    pub decoding_options: bool,
    /// Longest audio the engine may receive, when it accepts externally
    /// chunked input. Absent means the engine owns its own long-form path.
    pub max_input_seconds: Option<f64>,
    /// Embedding width of a speaker-embedding family. Absent for ASR engines.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub embedding_dim: Option<u32>,
    /// Sample rate the engine consumes. Absent for ASR engines, which the
    /// server always hands 16 kHz audio.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sample_rate: Option<u32>,
    /// The support roles a model serves besides transcription: `vad`,
    /// `diarize`, `embedding`. Empty for an ASR model, which is the default.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub roles: Vec<String>,
}

/// Device selection for a model load: an explicit GPU index or strict CPU.
#[derive(Debug, Clone, Copy, Default)]
pub struct ContextOptions {
    pub gpu_device: i32,
    pub no_gpu: bool,
}

/// The native crates log to their own destinations; kept for the callers.
pub fn set_verbose(_verbose: bool) {}

pub struct GpuDevice {
    pub index: usize,
    pub name: String,
    pub description: String,
    pub device_type: GPUDeviceType,
}

pub enum GPUDeviceType {
    Gpu,
    IntegratedGpu,
}

/// The GPU devices this build can see, in the CLI's stable order: discrete
/// GPUs first, then integrated ones, as the backend registry lists them.
pub fn list_gpu_devices() -> Vec<GpuDevice> {
    asr_core::runtime::gpu_devices()
        .into_iter()
        .enumerate()
        .map(|(index, device)| {
            // SAFETY: the device comes from the registry, which keeps its name
            // and description alive for the process, and the strings are
            // NUL-terminated C strings owned by the device.
            let (name, description) = unsafe {
                let name = sys::ggml_backend_dev_name(device);
                let description = sys::ggml_backend_dev_description(device);
                let read = |pointer: *const std::ffi::c_char| {
                    if pointer.is_null() {
                        String::new()
                    } else {
                        std::ffi::CStr::from_ptr(pointer).to_string_lossy().into_owned()
                    }
                };
                (read(name), read(description))
            };
            // SAFETY: asking a registry device for its type reads device state
            // that never changes after registration.
            let device_type = unsafe {
                if sys::ggml_backend_dev_type(device) == sys::ggml_backend_dev_type_GGML_BACKEND_DEVICE_TYPE_IGPU {
                    GPUDeviceType::IntegratedGpu
                } else {
                    GPUDeviceType::Gpu
                }
            };
            GpuDevice {
                index,
                name,
                description,
                device_type,
            }
        })
        .collect()
}

/// What the host asks of every ASR family: one range in, its sentences out.
/// The families implement it over their crate, and the host never matches on
/// which one is loaded.
pub trait FamilyModel: Send {
    /// Transcribes one range the planner cut, with no VAD of the family's own.
    fn transcribe_range(&self, samples: &[f32], language: &str) -> anyhow::Result<asr_core::Transcription>;
    /// The sentences of a transcribed range, with the frames they span.
    fn sentences(&self, transcription: asr_core::Transcription) -> Vec<asr_core::Sentence>;
    /// Samples one decoder frame spans.
    fn frame_samples(&self) -> usize;
}

impl FamilyModel for parakeet_rs::Model {
    fn transcribe_range(&self, samples: &[f32], language: &str) -> anyhow::Result<asr_core::Transcription> {
        Ok(parakeet_rs::Model::transcribe_range(self, samples, language)?)
    }

    fn sentences(&self, transcription: asr_core::Transcription) -> Vec<asr_core::Sentence> {
        parakeet_rs::Model::sentences(self, transcription)
    }

    fn frame_samples(&self) -> usize {
        parakeet_rs::FRAME_SAMPLES
    }
}

impl FamilyModel for nemotron_rs::Model {
    fn transcribe_range(&self, samples: &[f32], language: &str) -> anyhow::Result<asr_core::Transcription> {
        Ok(nemotron_rs::Model::transcribe_range(self, samples, language)?)
    }

    fn sentences(&self, transcription: asr_core::Transcription) -> Vec<asr_core::Sentence> {
        nemotron_rs::Model::sentences(self, transcription)
    }

    fn frame_samples(&self) -> usize {
        nemotron_rs::FRAME_SAMPLES
    }
}

/// The native ASR engine: every family loads through its crate over the
/// prebuilt GGML, and the planner drives the bounded families.
pub struct Engine {
    family: Box<dyn FamilyModel>,
    vad: Option<VadCache>,
    caps: EngineCapabilities,
}

impl std::fmt::Debug for Engine {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Engine").field("capabilities", &self.caps).finish()
    }
}

impl Engine {
    pub fn requires_vad(&self) -> bool {
        self.caps.requires_vad
    }

    pub fn load(path: &str, options: ContextOptions) -> anyhow::Result<Self> {
        reject_legacy_container(path)?;
        let caps = detect_model(path)?;
        // `gpu_device` keeps the old whisper contract: 0 (and negatives) pick the
        // first GPU there is, n > 0 selects the (n-1)-th GPU of the device list.
        let load_options = if options.no_gpu {
            LoadOptions::cpu()
        } else if options.gpu_device > 0 {
            let count = list_gpu_devices().len();
            if options.gpu_device as usize > count {
                bail!("GPU device {} is not available", options.gpu_device);
            }
            LoadOptions::gpu(options.gpu_device as usize - 1)
        } else {
            LoadOptions::default()
        };
        let load = |load_options: LoadOptions| -> anyhow::Result<Box<dyn FamilyModel>> {
            match caps.engine.as_str() {
                "parakeet" => parakeet_rs::Model::load_with(path, load_options.family())
                    .map(|model| Box::new(model) as Box<dyn FamilyModel>)
                    .with_context(|| unsupported_or_failed(path)),
                "nemotron" => nemotron_rs::Model::load_with(path, load_options.family())
                    .map(|model| Box::new(model) as Box<dyn FamilyModel>)
                    .with_context(|| unsupported_or_failed(path)),
                other => bail!("unsupported ASR engine {other}; {CATALOG_HINT}"),
            }
        };
        // A GPU that cannot take the model must not take the request down
        // with it: the weights fall back to the CPU, with a warning, unless
        // the caller asked for the CPU outright. The warning names what was
        // attempted instead of asserting a GPU fault, because a corrupt file
        // or a missing tensor fails the CPU load the same way.
        let requested_cpu = load_options.force_cpu;
        let family = match load(load_options) {
            Ok(family) => family,
            Err(error) if requested_cpu => return Err(error),
            Err(error) => {
                tracing::warn!("loading the model with the requested device failed, retrying on the CPU: {error:#}");
                load(LoadOptions::cpu())?
            }
        };
        Ok(Engine { family, vad: None, caps })
    }

    pub fn transcribe(&mut self, samples: &[f32], mut options: TranscribeOptions) -> anyhow::Result<TranscribeResult> {
        self.validate_request(&mut options)?;
        if self.caps.requires_vad {
            // Bounded families run through VAD-detected speech: whole-buffer
            // input is refused by design, the window is the model's.
            let ranges = self.speech_ranges(samples, options.vad_model_path.as_deref())?;
            let flat: Vec<(usize, usize)> = ranges
                .iter()
                .map(|(start, end)| ((*start * SAMPLE_RATE) as usize, (*end * SAMPLE_RATE) as usize))
                .collect();
            let callbacks = StreamCallbacks::default();
            return self.transcribe_chunks_with(samples, &flat, options, callbacks);
        }
        let segments = self.transcribe_range(samples, 0, &options)?;
        Ok(TranscribeResult {
            segments,
            language: self.resolved_language(&options),
        })
    }

    /// Longest input the engine accepts from an external plan.
    pub fn max_input_seconds(&self) -> Option<f64> {
        self.caps.max_input_seconds
    }

    /// Speech ranges in seconds, from the engine's cached VAD. The planner uses
    /// them as the pauses it may cut in.
    pub fn speech_ranges(&mut self, samples: &[f32], vad_model_path: Option<&str>) -> anyhow::Result<Vec<(f64, f64)>> {
        if !self.caps.requires_vad {
            bail!("{} keeps its own long-form path", self.caps.engine);
        }
        let bound_ms = self.caps.max_input_seconds.unwrap_or(BOUNDED_WINDOW_SECONDS) * 1000.0;
        let vad = engine_vad(&mut self.vad, vad_model_path, vad_options_for(bound_ms), &self.caps.engine)?;
        let ranges = vad.vad.segments(samples, bound_ms).context("VAD segmentation failed")?;
        Ok(ranges
            .into_iter()
            .map(|range| (range.start_sample as f64 / SAMPLE_RATE, range.end_sample as f64 / SAMPLE_RATE))
            .collect())
    }

    /// Transcribe the plan's chunks. Every input is exactly the audio the plan
    /// chose, so a chunk that belongs to one speaker is never widened by the
    /// engine's own VAD pass.
    pub fn transcribe_chunks(
        &mut self,
        samples: &[f32],
        plan: &crate::plan::Plan,
        options: TranscribeOptions,
    ) -> anyhow::Result<TranscribeResult> {
        let ranges = chunk_ranges(plan, samples.len());
        let callbacks = StreamCallbacks::default();
        self.transcribe_chunks_with(samples, &ranges, options, callbacks)
    }

    pub(crate) fn transcribe_chunks_with(
        &mut self,
        samples: &[f32],
        ranges: &[(usize, usize)],
        mut options: TranscribeOptions,
        callbacks: StreamCallbacks<'_>,
    ) -> anyhow::Result<TranscribeResult> {
        if self.caps.max_input_seconds.is_none() {
            bail!("{} does not accept an external chunk plan", self.caps.engine);
        }
        self.validate_request(&mut options)?;
        let StreamCallbacks {
            mut on_progress,
            mut on_segment,
            mut should_abort,
        } = callbacks;
        let mut segments = Vec::new();
        let total = ranges.len();
        for (index, (start, end)) in ranges.iter().enumerate() {
            if should_abort.as_mut().is_some_and(|callback| callback()) {
                bail!("transcription aborted");
            }
            let end = (*end).min(samples.len());
            let start = (*start).min(end);
            if start >= end {
                if let Some(callback) = on_progress.as_mut() {
                    callback((index + 1) * 100 / total.max(1));
                }
                continue;
            }
            let chunk = &samples[start..end];
            tracing::debug!(index, start, end, samples = end - start, "chunk");
            let produced = self
                .transcribe_range(chunk, start, &options)
                .with_context(|| format!("inference failed on chunk {index} [{start}..{end}], {} samples", end - start))?;
            if let Some(callback) = on_progress.as_mut() {
                // The callback contract is a percentage, not a chunk number:
                // clients scale it straight into a progress bar.
                callback((index + 1) * 100 / total.max(1));
            }
            for segment in produced {
                if let Some(callback) = on_segment.as_mut() {
                    callback(&segment);
                }
                segments.push(segment);
            }
        }
        Ok(TranscribeResult {
            segments,
            language: None,
        })
    }

    /// A streaming request. The native families are batch-only until the
    /// GigaAM v4 and Nemotron streaming paths land, so a bounded model refuses
    /// an unbounded stream run rather than silently breaking its window.
    pub fn transcribe_stream(
        &mut self,
        samples: &[f32],
        mut options: TranscribeOptions,
        callbacks: StreamCallbacks<'_>,
    ) -> anyhow::Result<TranscribeResult> {
        self.validate_request(&mut options)?;
        if self.caps.max_input_seconds.is_some() {
            bail!(
                "{} requires externally chunked input; refusing an unbounded stream run",
                self.caps.engine
            );
        }
        let StreamCallbacks { mut on_segment, .. } = callbacks;
        let segments = self.transcribe_range(samples, 0, &options)?;
        for segment in &segments {
            if let Some(callback) = on_segment.as_mut() {
                callback(segment);
            }
        }
        Ok(TranscribeResult {
            segments,
            language: self.resolved_language(&options),
        })
    }

    /// Rejects options the loaded engine cannot honor before any audio is
    /// decoded, so CLI and streaming requests fail with a specific reason.
    /// A stable-timestamp request the engine cannot run is downgraded to a
    /// warning and dropped instead: it is a quality enhancement, never a
    /// semantic option, and clients send it without checking the model's
    /// capabilities.
    pub fn validate_request(&self, options: &mut TranscribeOptions) -> anyhow::Result<()> {
        let engine = self.caps.engine.as_str();
        if options.translate && !self.caps.translation {
            return Err(RequestError::Translation {
                engine: engine.to_owned(),
            }
            .into());
        }
        if options.prompt.is_some() && !self.caps.text_prompts {
            return Err(RequestError::TextPrompt {
                engine: engine.to_owned(),
            }
            .into());
        }
        if options.stable_timestamps && !self.caps.stable_timestamps {
            tracing::warn!("{engine} does not support stable timestamps; ignoring the flag");
            options.stable_timestamps = false;
        }
        if self.caps.languages.len() == 1 && !self.caps.language_detection {
            let only = &self.caps.languages[0];
            let requested = options.language.as_deref().unwrap_or("");
            if !requested.is_empty() && requested != "auto" && requested != only {
                return Err(RequestError::Language {
                    engine: engine.to_owned(),
                    only: only.clone(),
                }
                .into());
            }
        }
        Ok(())
    }

    pub fn capabilities(&self) -> EngineCapabilities {
        self.caps.clone()
    }

    /// One range through the family, as segments with their frames converted
    /// to centiseconds and shifted by `start_sample` into the recording. The
    /// engine reports times relative to the audio it was given, so without the
    /// shift every chunk would start at zero and the diarization overlap
    /// matcher would place them all in the first speaker turn.
    fn transcribe_range(
        &self,
        samples: &[f32],
        start_sample: usize,
        options: &TranscribeOptions,
    ) -> anyhow::Result<Vec<Segment>> {
        warn_ignored(options);
        if options.threads > 0 {
            asr_core::runtime::set_default_threads(options.threads as usize);
        }
        // The crates take one language per run and detect it themselves on
        // "auto"; a single-language family always runs its own.
        let language = match request_language(&self.caps, options) {
            Some(language) => language,
            None => "auto".to_owned(),
        };
        let language = language.as_str();
        let transcription = self.family.transcribe_range(samples, language)?;
        let frame_samples = self.family.frame_samples();
        let sentences: Vec<(String, usize, usize, usize)> = self
            .family
            .sentences(transcription)
            .into_iter()
            .map(|sentence| (sentence.text, sentence.start_frame, sentence.end_frame, frame_samples))
            .collect();
        let offset = (start_sample as f64 / SAMPLE_RATE * 100.0) as i64;
        let end_cs = ((start_sample + samples.len()) as f64 / SAMPLE_RATE * 100.0) as i64;
        let mut segments: Vec<Segment> = sentences
            .into_iter()
            .filter(|(text, ..)| !text.is_empty())
            .map(|(text, start_frame, end_frame, frame_samples)| {
                let frame_cs = frame_samples as f64 / SAMPLE_RATE * 100.0;
                Segment {
                    start: offset + (start_frame as f64 * frame_cs).round() as i64,
                    end: offset + (end_frame as f64 * frame_cs).round() as i64,
                    text,
                    no_speech_prob: 0.0,
                    // Token timings are the family's granularity today; word
                    // rows arrive with the models that align words.
                    words: Vec::new(),
                }
            })
            .collect();
        if segments.is_empty() {
            return Ok(segments);
        }
        // A range's sentences tile the range: the first starts where the range
        // does and the last ends where it does, so no gap is left for the
        // planner to read as unattributed.
        if let Some(first) = segments.first_mut() {
            first.start = offset;
        }
        if let Some(last) = segments.last_mut() {
            last.end = end_cs;
        }
        Ok(segments)
    }

    fn resolved_language(&self, options: &TranscribeOptions) -> Option<String> {
        if self.caps.language_detection && options.detect_language {
            return None;
        }
        request_language(&self.caps, options)
    }
}

/// The language a request resolves to for a family: an explicit one when the
/// family accepts it, else the family's single language, else none (the
/// crate's own detection).
fn request_language(caps: &EngineCapabilities, options: &TranscribeOptions) -> Option<String> {
    if caps.languages.len() == 1 && !caps.language_detection {
        return Some(caps.languages[0].clone());
    }
    match options.language.as_deref() {
        Some("auto") | None if options.detect_language => None,
        Some("auto") | None => None,
        Some(language) => Some(language.to_owned()),
    }
}

/// The load options of a family, built once from the host's context options.
#[derive(Debug, Clone, Copy, Default)]
struct LoadOptions {
    gpu_device: Option<usize>,
    force_cpu: bool,
}

impl LoadOptions {
    fn cpu() -> Self {
        Self {
            gpu_device: None,
            force_cpu: true,
        }
    }

    fn gpu(index: usize) -> Self {
        Self {
            gpu_device: Some(index),
            force_cpu: false,
        }
    }

    fn family(self) -> asr_core::devices::LoadOptions {
        asr_core::devices::LoadOptions {
            gpu_device: self.gpu_device,
            force_cpu: self.force_cpu,
            threads: 0,
        }
    }
}

fn unsupported_or_failed(path: &str) -> String {
    match gguf_architecture(path) {
        Some(architecture) => format!("unsupported ASR architecture {architecture}; {CATALOG_HINT}"),
        None => format!("model load failed for {path}"),
    }
}

/// The desktop no longer offers these knobs, but an older build still sends
/// them; log once per group so the request is accepted and the retirement is
/// visible, rather than silently dropping a value someone meant to set.
fn warn_ignored(options: &TranscribeOptions) {
    static BEAM: OnceLock<()> = OnceLock::new();
    static SEGMENT: OnceLock<()> = OnceLock::new();
    if (!options.sampling_greedy || options.beam_size != 0 || options.best_of != 0) && BEAM.set(()).is_ok() {
        tracing::warn!("beam-search decoding is not available in the native engine; decoding greedily");
    }
    if options.max_segment_len != 0 && SEGMENT.set(()).is_ok() {
        tracing::warn!("max_segment_len is not used by the native engine; sentences decide the granularity");
    }
}

/// The capability view of a family's metadata, shaped into the server's
/// contract. Both native families are bounded: the planner cuts their input
/// and the VAD finds the pauses.
fn family_capabilities(engine: &str, languages: Vec<String>, language_detection: bool) -> EngineCapabilities {
    EngineCapabilities {
        engine: engine.to_owned(),
        requires_vad: true,
        languages,
        language_detection,
        streaming: false,
        translation: false,
        timestamps: true,
        text_prompts: false,
        stable_timestamps: false,
        decoding_options: false,
        max_input_seconds: Some(BOUNDED_WINDOW_SECONDS),
        embedding_dim: None,
        sample_rate: None,
        roles: Vec::new(),
    }
}

/// How much of a GGUF the architecture walk may read. The KV section starts at
/// byte 24 and every exporter writes `general.architecture` first, so a few
/// tens of kilobytes are generous; a key past this window is reported absent
/// rather than pulling hundreds of megabytes of weights into memory.
const GGUF_HEADER_PREFIX: u64 = 64 * 1024;

/// A parsed `general.architecture`, cached with the file's identity: the
/// answer changes only when the file does, and diarization asks on every
/// request.
struct CachedArchitecture {
    len: u64,
    modified: Option<std::time::SystemTime>,
    architecture: Option<String>,
}

static GGUF_ARCHITECTURES: OnceLock<Mutex<HashMap<String, CachedArchitecture>>> = OnceLock::new();

fn architecture_cache() -> &'static Mutex<HashMap<String, CachedArchitecture>> {
    GGUF_ARCHITECTURES.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Reads `general.architecture` straight from the GGUF container, so an
/// unsupported family is rejected by name even when the crate's own error
/// only carries a status code. The read is bounded to the metadata prefix and
/// the answer is cached per path, since the path is asked on every
/// diarization request.
pub(crate) fn gguf_architecture(path: &str) -> Option<String> {
    let metadata = std::fs::metadata(path).ok()?;
    let len = metadata.len();
    let modified = metadata.modified().ok();

    let cached = architecture_cache().lock().ok().and_then(|cache| {
        cache
            .get(path)
            .filter(|entry| entry.len == len && entry.modified == modified)
            .map(|entry| entry.architecture.clone())
    });
    if cached.is_some() {
        return cached.flatten();
    }

    let architecture = read_gguf_architecture(path);
    if let Ok(mut cache) = architecture_cache().lock() {
        // Paths are few (the loaded model and its VAD); the cap only keeps a
        // long-lived process from accumulating probe paths.
        if cache.len() >= 32 {
            cache.clear();
        }
        cache.insert(
            path.to_owned(),
            CachedArchitecture {
                len,
                modified,
                architecture: architecture.clone(),
            },
        );
    }
    architecture
}

/// Parse the architecture from a bounded prefix of the file.
fn read_gguf_architecture(path: &str) -> Option<String> {
    use std::io::Read;

    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .ok()?
        .take(GGUF_HEADER_PREFIX)
        .read_to_end(&mut bytes)
        .ok()?;
    architecture_from_header(&bytes)
}

/// The GGUF architecture of the speaker-embedding family. It is not an ASR
/// engine: the server reports its metadata without loading it.
const TITANET_ARCHITECTURE: &str = "titanet";

/// Per-speaker audio budget the embedding aggregation accepts. Larger input is
/// cut into runs by the caller; the model itself is not a long-form engine.
const TITANET_MAX_SECONDS: f64 = 30.0;

struct TitanetMetadata {
    embedding_dim: u32,
    sample_rate: u32,
}

fn read_titanet_metadata(path: &str) -> Option<TitanetMetadata> {
    use std::io::Read;

    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .ok()?
        .take(GGUF_HEADER_PREFIX)
        .read_to_end(&mut bytes)
        .ok()?;
    titanet_metadata_from_header(&bytes)
}

/// Walk a GGUF v3 metadata header to the `titanet` keys, with the same bounds
/// and value-type checks as the architecture walk: a damaged file is reported
/// as unsupported, never panics.
fn titanet_metadata_from_header(bytes: &[u8]) -> Option<TitanetMetadata> {
    if bytes.get(..4)? != b"GGUF" {
        return None;
    }
    let mut cursor = 8usize;
    let _tensors = u64_at(bytes, cursor)?;
    cursor = cursor.checked_add(8)?;
    let kvs = u64_at(bytes, cursor)?;
    cursor = cursor.checked_add(8)?;

    let mut embedding_dim = None;
    let mut sample_rate = None;
    let mut architecture = None;
    for _ in 0..kvs {
        let key_len = u64_at(bytes, cursor)? as usize;
        cursor = cursor.checked_add(8)?;
        let key_end = cursor.checked_add(key_len)?;
        let key = bytes.get(cursor..key_end)?;
        cursor = key_end;
        let value_type = u32_at(bytes, cursor)?;
        cursor = cursor.checked_add(4)?;

        match key {
            b"general.architecture" => {
                if value_type != 8 {
                    return None;
                }
                let len = u64_at(bytes, cursor)? as usize;
                let start = cursor.checked_add(8)?;
                let end = start.checked_add(len)?;
                architecture = Some(String::from_utf8_lossy(bytes.get(start..end)?).into_owned());
                cursor = end;
                continue;
            }
            // u32 only: the value is read as four bytes, so an f32 or a
            // negative i32 would be reported as a corrupt number.
            b"titanet.embedding_dim" | b"titanet.sample_rate" if value_type == 4 => {
                let value = u32_at(bytes, cursor)?;
                cursor = cursor.checked_add(4)?;
                if key == b"titanet.embedding_dim" {
                    embedding_dim = Some(value);
                } else {
                    sample_rate = Some(value);
                }
                continue;
            }
            _ => {}
        }
        skip_value(bytes, &mut cursor, value_type, 0)?;
    }
    (architecture?.as_str() == TITANET_ARCHITECTURE).then_some(TitanetMetadata {
        embedding_dim: embedding_dim?,
        sample_rate: sample_rate?,
    })
}

/// The capability view of a speaker-embedding GGUF, read from its metadata
/// without loading the weights.
fn titanet_capabilities(path: &str) -> anyhow::Result<EngineCapabilities> {
    let metadata = read_titanet_metadata(path).ok_or_else(|| {
        anyhow::anyhow!(
            "the speaker-embedding model does not report general.architecture={TITANET_ARCHITECTURE} with titanet.embedding_dim and titanet.sample_rate"
        )
    })?;
    if metadata.embedding_dim == 0 || metadata.sample_rate == 0 {
        bail!("the speaker-embedding model reports a zero embedding dimension or sample rate");
    }
    Ok(EngineCapabilities {
        engine: TITANET_ARCHITECTURE.to_owned(),
        requires_vad: false,
        languages: Vec::new(),
        language_detection: false,
        streaming: false,
        translation: false,
        timestamps: false,
        text_prompts: false,
        stable_timestamps: false,
        decoding_options: false,
        max_input_seconds: Some(TITANET_MAX_SECONDS),
        embedding_dim: Some(metadata.embedding_dim),
        sample_rate: Some(metadata.sample_rate),
        roles: vec!["embedding".to_owned()],
    })
}

fn u32_at(bytes: &[u8], at: usize) -> Option<u32> {
    let end = at.checked_add(4)?;
    <[u8; 4]>::try_from(bytes.get(at..end)?).ok().map(u32::from_le_bytes)
}

fn u64_at(bytes: &[u8], at: usize) -> Option<u64> {
    let end = at.checked_add(8)?;
    <[u8; 8]>::try_from(bytes.get(at..end)?).ok().map(u64::from_le_bytes)
}

/// Walk a GGUF v3 metadata header to `general.architecture`. Every bound is
/// checked: the header comes from a file on disk and a damaged one must be
/// reported as unsupported, never panic.
fn architecture_from_header(bytes: &[u8]) -> Option<String> {
    if bytes.get(..4)? != b"GGUF" {
        return None;
    }
    // Header: magic (4) + version u32 (4), then tensor count and kv count, u64 each.
    let mut cursor = 8usize;
    let _tensors = u64_at(bytes, cursor)?;
    cursor = cursor.checked_add(8)?;
    let kvs = u64_at(bytes, cursor)?;
    cursor = cursor.checked_add(8)?;

    for _ in 0..kvs {
        let key_len = u64_at(bytes, cursor)? as usize;
        cursor = cursor.checked_add(8)?;
        let key_end = cursor.checked_add(key_len)?;
        let key = bytes.get(cursor..key_end)?;
        cursor = key_end;
        let value_type = u32_at(bytes, cursor)?;
        cursor = cursor.checked_add(4)?;

        if key == b"general.architecture" {
            if value_type != 8 {
                return None;
            }
            let len = u64_at(bytes, cursor)? as usize;
            let start = cursor.checked_add(8)?;
            let end = start.checked_add(len)?;
            return Some(String::from_utf8_lossy(bytes.get(start..end)?).into_owned());
        }
        skip_value(bytes, &mut cursor, value_type, 0)?;
    }
    None
}

/// Skip one GGUF metadata value, leaving `cursor` at its end. Widths follow
/// the v3 spec: u8/i8/bool 1, u16/i16 2, u32/i32/f32 4, u64/i64/f64 8, strings
/// a length prefix plus bytes, and arrays a repeated element type.
fn skip_value(bytes: &[u8], cursor: &mut usize, value_type: u32, depth: usize) -> Option<()> {
    const MAX_ARRAY_DEPTH: usize = 4;
    if depth > MAX_ARRAY_DEPTH {
        return None;
    }
    let advance = |cursor: &mut usize, width: usize| -> Option<()> {
        *cursor = (*cursor).checked_add(width)?;
        (bytes.len() >= *cursor).then_some(())
    };
    match value_type {
        0 | 1 | 7 => advance(cursor, 1), // u8, i8, bool
        2 | 3 => advance(cursor, 2),     // u16, i16
        4..=6 => advance(cursor, 4),     // u32, i32, f32
        10..=12 => advance(cursor, 8),   // u64, i64, f64
        8 => {
            let len = u64_at(bytes, *cursor)? as usize;
            advance(cursor, 8)?;
            advance(cursor, len)
        }
        9 => {
            // An array is a u32 element type, a u64 count, then the elements.
            let element = u32_at(bytes, *cursor)?;
            let count = u64_at(bytes, (*cursor).checked_add(4)?)? as usize;
            advance(cursor, 12)?;
            // Every element occupies at least one byte, so a count past the
            // remaining buffer is corrupt, not merely large.
            if count > bytes.len() - *cursor {
                return None;
            }
            for _ in 0..count {
                skip_value(bytes, cursor, element, depth + 1)?;
            }
            Some(())
        }
        _ => None,
    }
}

/// The engine name of the Silero VAD, as the catalog names the model.
const SILERO_ENGINE: &str = "silero";

/// Whether the file is Silero's ggml container: the `lmgg` magic word followed
/// by a version and the `silero` model name, the format whisper.cpp's
/// converter writes and `vad-rs` reads. An unreadable file reports its I/O
/// error, like the container check below.
fn is_silero_container(path: &str) -> anyhow::Result<bool> {
    use std::io::Read;

    let mut header = [0u8; 16];
    let mut file = std::fs::File::open(path).with_context(|| format!("cannot open model file {path}"))?;
    file.read_exact(&mut header)
        .with_context(|| format!("cannot read model file {path}"))?;
    Ok(&header[..4] == b"lmgg" && header[8..].starts_with(b"silero"))
}

/// Models in the legacy ggml `.bin` container are retired: the error names the
/// format and points at the catalog that publishes the GGUF files. A file that
/// cannot be opened or read reports that I/O failure instead: a typo in the
/// path or an unfinished download is not a container problem, and telling the
/// user to download the model again would be the wrong advice.
pub fn reject_legacy_container(path: &str) -> anyhow::Result<()> {
    use std::io::Read;

    let mut magic = [0u8; 4];
    let mut file = std::fs::File::open(path).with_context(|| format!("cannot open model file {path}"))?;
    file.read_exact(&mut magic)
        .with_context(|| format!("cannot read model file {path}"))?;
    if &magic == b"GGUF" {
        return Ok(());
    }
    let filename = std::path::Path::new(path)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(path);
    bail!(
        "unsupported model format: {filename} is not a GGUF file. The legacy whisper .bin container is \
         no longer supported — download the GGUF build from the model catalog"
    )
}

/// Speech segments longer than the family's input window are split by the VAD
/// itself (`max_chunk_ms`), with half a second of margin below the bound.
fn vad_options_for(bound_ms: f64) -> vad_rs::Options {
    vad_rs::Options {
        max_chunk_ms: (bound_ms - 500.0).max(0.0) as u32,
        ..vad_rs::Options::default()
    }
}

/// Loads the VAD a request names, by the kind of model file it is: a
/// Nemotron-3-Diarization GGUF is the Nemotron VAD, anything else Silero.
fn engine_vad<'a>(
    cached: &'a mut Option<VadCache>,
    path: Option<&str>,
    options: vad_rs::Options,
    engine: &str,
) -> anyhow::Result<&'a mut VadCache> {
    let path = path.with_context(|| format!("vad_model_path is required for {engine}"))?;
    let stale = cached.as_ref().is_none_or(|cached| cached.path != path);
    if stale {
        let vad = if native_diarization(path) {
            VadModel::Nemotron(Box::new(
                nemotron_diarize_rs::Diarizer::new(Path::new(path)).context("VAD model load failed")?,
            ))
        } else {
            VadModel::Silero {
                vad: Box::new(vad_rs::Vad::new(path, options).context("VAD model load failed")?),
                options,
            }
        };
        match &vad {
            VadModel::Silero { options, .. } => tracing::debug!(?options, "Silero VAD loaded"),
            VadModel::Nemotron(_) => tracing::debug!("Nemotron-3 VAD loaded"),
        }
        *cached = Some(VadCache {
            path: path.to_owned(),
            vad,
        });
    }
    cached.as_mut().ok_or_else(|| anyhow::anyhow!("VAD cache missing after load"))
}

/// Whether the file is a Nemotron-3-Diarization export, the model that serves
/// as both the diarizer and the default VAD.
fn native_diarization(path: &str) -> bool {
    gguf_architecture(path).as_deref() == Some(DIARIZATION_ARCHITECTURE)
}

/// The GGUF architecture of Nemotron-3-Diarization, which serves as the
/// diarization model and as the default VAD.
const DIARIZATION_ARCHITECTURE: &str = "nemotron3_diar";

/// Speech ranges in samples from Nemotron-3's per-frame speaker probabilities:
/// a frame is speech when any speaker's probability clears the threshold.
/// The trace then goes through the same gate Silero applies — minimum speech
/// and silence, padding, and a cap on one range — so the planner sees ranges
/// of the same shape whichever VAD it named.
fn nemotron_speech(probabilities: &nemotron_diarize_rs::Probabilities, options: vad_rs::Options) -> Vec<(usize, usize)> {
    let speech: Vec<bool> = (0..probabilities.num_valid)
        .map(|frame| {
            (0..probabilities.num_speakers)
                .map(|speaker| probabilities.data[frame * probabilities.num_speakers + speaker])
                .any(|probability| probability >= options.threshold)
        })
        .collect();
    let frame_samples = (probabilities.frame_seconds * SAMPLE_RATE).round() as usize;
    gate_trace(&speech, frame_samples, options)
}

/// Turns a per-frame speech trace into ranges under the VAD options: runs
/// shorter than the minimum speech are dropped, gaps shorter than the minimum
/// silence are bridged, every range is padded, and a range past the cap is
/// cut at the last non-speech frame before it, or hard-cut when there is none.
fn gate_trace(speech: &[bool], frame_samples: usize, options: vad_rs::Options) -> Vec<(usize, usize)> {
    let frames = |ms: i64| (ms as f64 / 1000.0 * SAMPLE_RATE / frame_samples as f64).round() as usize;
    // Durations are compared in samples so an 80 ms gap stays below a 100 ms
    // minimum even though both round to one frame.
    let samples = |ms: i32| (ms as f64 / 1000.0 * SAMPLE_RATE).round() as usize;
    let min_speech = samples(options.min_speech_ms);
    let min_silence = samples(options.min_silence_ms);
    // Padding is applied in samples so a 30 ms pad is 30 ms, not a frame.
    let pad = (options.speech_pad_ms as f64 / 1000.0 * SAMPLE_RATE).round() as usize;
    let cap = if options.max_chunk_ms > 0 {
        frames(options.max_chunk_ms as i64).max(1)
    } else {
        usize::MAX
    };

    // Raw runs of speech, merging gaps shorter than the minimum silence.
    let mut runs: Vec<(usize, usize)> = Vec::new();
    let mut start: Option<usize> = None;
    let mut silence = 0usize;
    for (index, &is_speech) in speech.iter().enumerate() {
        if is_speech {
            if start.is_none() {
                start = Some(index);
            } else if silence * frame_samples >= min_silence {
                if let Some(run) = start.take() {
                    runs.push((run, index - silence));
                }
                start = Some(index);
            }
            silence = 0;
        } else if start.is_some() {
            silence += 1;
        }
    }
    if let Some(start) = start {
        runs.push((start, speech.len().saturating_sub(silence)));
    }

    let mut ranges = Vec::new();
    // Ranges are made sequential: padding both sides of a cut would otherwise overlap the
    // next range across a pause shorter than two pads, and the resumed speech at the seam
    // would be transcribed twice. Consumers clip the tail to the audio they hold.
    let mut previous_end = 0usize;
    for (start, end) in runs {
        if (end - start) * frame_samples < min_speech {
            continue;
        }
        // Cap first, in frames: a long run is cut where the trace last dipped
        // before the cap so the cut lands in a pause, else at the cap itself.
        let mut start = start;
        while end - start > cap {
            let cut = speech[start..start + cap]
                .iter()
                .rposition(|&is_speech| !is_speech)
                .map_or(start + cap, |offset| start + offset);
            let next = speech[cut..end]
                .iter()
                .position(|&is_speech| is_speech)
                .map_or(end, |offset| cut + offset);
            let chunk_start = (start * frame_samples).saturating_sub(pad).max(previous_end);
            let chunk_end = (cut * frame_samples + pad).min((next * frame_samples).saturating_sub(pad));
            ranges.push((chunk_start, chunk_end));
            previous_end = chunk_end;
            if next >= end {
                break;
            }
            start = next;
        }
        if end > start {
            let chunk_start = (start * frame_samples).saturating_sub(pad).max(previous_end);
            let chunk_end = end * frame_samples + pad;
            ranges.push((chunk_start, chunk_end));
            previous_end = chunk_end;
        }
    }
    ranges
}

/// Sample ranges the plan sends to the model, clipped to the decoded audio.
pub fn chunk_ranges(plan: &crate::plan::Plan, sample_count: usize) -> Vec<(usize, usize)> {
    plan.chunks
        .iter()
        .filter_map(|chunk| {
            let start = (chunk.input_start * SAMPLE_RATE).round().max(0.0) as usize;
            let end = (chunk.input_end * SAMPLE_RATE).round().max(0.0) as usize;
            let start = start.min(sample_count);
            let end = end.min(sample_count);
            (end > start).then_some((start, end))
        })
        .collect()
}

/// The GGUF architecture every native ASR family is exported under; the
/// `stt.variant` key tells Parakeet from Nemotron.
const PARAKEET_ARCHITECTURE: &str = "parakeet";

/// Loads the model metadata once and reports the engine the server would run.
/// `Engine::load` and the metadata route share this function so a model cannot
/// be listed as supported and then rejected, or the other way round. The read
/// is memory-mapped, so the probe costs the metadata, not the weights.
pub fn detect_model(path: &str) -> anyhow::Result<EngineCapabilities> {
    // Silero's ggml container is the one legacy `.bin` the engine still loads,
    // as the VAD; it is recognised by its magic before the container check.
    if is_silero_container(path)? {
        return Ok(EngineCapabilities {
            engine: SILERO_ENGINE.to_owned(),
            requires_vad: false,
            languages: Vec::new(),
            language_detection: false,
            streaming: false,
            translation: false,
            timestamps: false,
            text_prompts: false,
            stable_timestamps: false,
            decoding_options: false,
            max_input_seconds: None,
            embedding_dim: None,
            sample_rate: None,
            roles: vec!["vad".to_owned()],
        });
    }
    reject_legacy_container(path)?;
    // Nemotron-3-Diarization is not an ASR engine either: it is the
    // diarization model and the default VAD, served in-process.
    if gguf_architecture(path).as_deref() == Some(DIARIZATION_ARCHITECTURE) {
        return Ok(EngineCapabilities {
            engine: DIARIZATION_ARCHITECTURE.to_owned(),
            requires_vad: false,
            languages: Vec::new(),
            language_detection: false,
            streaming: false,
            translation: false,
            timestamps: false,
            text_prompts: false,
            stable_timestamps: false,
            decoding_options: false,
            max_input_seconds: None,
            embedding_dim: None,
            sample_rate: None,
            roles: vec!["vad".to_owned(), "diarize".to_owned()],
        });
    }
    // The speaker-embedding family is not an ASR engine; its metadata is
    // complete in the GGUF header.
    if gguf_architecture(path).as_deref() == Some(TITANET_ARCHITECTURE) {
        return titanet_capabilities(path);
    }
    let architecture =
        gguf_architecture(path).with_context(|| format!("cannot read the architecture of {path}; {CATALOG_HINT}"))?;
    if architecture != PARAKEET_ARCHITECTURE {
        bail!("unsupported ASR architecture {architecture}; {CATALOG_HINT}");
    }
    // Both families share the architecture; the variant tells them apart, and
    // each family's own reader knows the keys its export carries.
    let variant =
        gguf_string(path, "stt.variant").with_context(|| format!("cannot read stt.variant of {path}; {CATALOG_HINT}"))?;
    let (engine, languages, language_detection) = if variant.starts_with("nemotron") {
        let info =
            nemotron_rs::Model::metadata(path).map_err(|error| anyhow::anyhow!("cannot read the metadata of {path}: {error}"))?;
        ("nemotron", info.languages, info.language_detection)
    } else {
        let info =
            parakeet_rs::Model::metadata(path).map_err(|error| anyhow::anyhow!("cannot read the metadata of {path}: {error}"))?;
        ("parakeet", info.languages, info.language_detection)
    };
    Ok(family_capabilities(engine, languages, language_detection))
}

/// Reads one string key from the GGUF metadata prefix. The architecture walk
/// covers the same keys; this is its general form for `stt.variant`.
fn gguf_string(path: &str, key: &str) -> Option<String> {
    use std::io::Read;

    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .ok()?
        .take(GGUF_HEADER_PREFIX)
        .read_to_end(&mut bytes)
        .ok()?;
    string_from_header(&bytes, key)
}

fn string_from_header(bytes: &[u8], wanted: &str) -> Option<String> {
    if bytes.get(..4)? != b"GGUF" {
        return None;
    }
    let mut cursor = 8usize;
    let _tensors = u64_at(bytes, cursor)?;
    cursor = cursor.checked_add(8)?;
    let kvs = u64_at(bytes, cursor)?;
    cursor = cursor.checked_add(8)?;
    for _ in 0..kvs {
        let key_len = u64_at(bytes, cursor)? as usize;
        cursor = cursor.checked_add(8)?;
        let key_end = cursor.checked_add(key_len)?;
        let key = bytes.get(cursor..key_end)?;
        cursor = key_end;
        let value_type = u32_at(bytes, cursor)?;
        cursor = cursor.checked_add(4)?;
        if key == wanted.as_bytes() {
            if value_type != 8 {
                return None;
            }
            let len = u64_at(bytes, cursor)? as usize;
            let start = cursor.checked_add(8)?;
            let end = start.checked_add(len)?;
            return Some(String::from_utf8_lossy(bytes.get(start..end)?).into_owned());
        }
        skip_value(bytes, &mut cursor, value_type, 0)?;
    }
    None
}

#[cfg(test)]
#[path = "engine_tests.rs"]
mod tests;
