//! Speaker embeddings with NVIDIA TitaNet-Large, in-process on GGML.
//!
//! The GGUF comes from `scripts/export.py`. The pipeline mirrors the NeMo
//! forward: log-mel fbank in the kaldi-native-fbank/librosa configuration
//! (`mel`), five Jasper blocks with squeeze-excite and residuals (`graph`), then
//! attentive statistics pooling and a 192-dimensional embedding. The result is
//! L2-normalized, so a plain dot product is the cosine similarity.
//!
//! Set `RUST_LOG=titanet_rs=debug` (or `trace`) to see per-stage timings.

mod graph;
mod model;

use std::path::{Path, PathBuf};
use std::time::Instant;

pub use asr_core::sys;
pub use model::{BlockHParams, HParams};

use asr_core::runtime::CpuRuntime;
use asr_core::{MelConfig, MelFrontend, Style};
use graph::EmbedGraph;
use model::Model;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("path contains an interior NUL")]
    InvalidPath,
    #[error("failed to load GGUF model {0}")]
    Load(String),
    #[error("unsupported model architecture {0:?}; expected {arch:?}", arch = model::ARCHITECTURE)]
    UnsupportedArchitecture(String),
    #[error("missing GGUF metadata key {0}")]
    MissingMetadata(String),
    #[error("invalid GGUF metadata {key}: {message}")]
    InvalidMetadata { key: &'static str, message: String },
    #[error("model is missing tensor {0}")]
    MissingTensor(String),
    #[error("GGML operation failed: {0}")]
    Ggml(&'static str),
    #[error("audio shorter than one analysis frame")]
    TooShort,
    #[error("features hold {actual} values, expected {expected}")]
    FeatureLength { actual: usize, expected: usize },
    #[error("failed to read audio {path}: {message}")]
    Audio { path: PathBuf, message: String },
}

impl From<asr_core::Error> for Error {
    fn from(error: asr_core::Error) -> Self {
        match error {
            asr_core::Error::InvalidPath => Self::InvalidPath,
            asr_core::Error::Load(path) => Self::Load(path),
            asr_core::Error::MissingMetadata(key) => Self::MissingMetadata(key.to_owned()),
            asr_core::Error::InvalidMetadata { key, message } => Self::InvalidMetadata { key, message },
            asr_core::Error::MissingTensor(name) => Self::MissingTensor(name),
            asr_core::Error::Ggml(reason) => Self::Ggml(reason),
            other => Self::Load(other.to_string()),
        }
    }
}

pub type Result<T> = std::result::Result<T, Error>;

pub struct Embedder {
    // Field order is drop order: the graph, then the runtime, then the weights it references.
    graph: Option<EmbedGraph>,
    runtime: CpuRuntime,
    mel: MelFrontend,
    model: Model,
}

impl Embedder {
    /// Loads a GGUF exported by `scripts/export.py`.
    pub fn new(model_path: impl AsRef<Path>) -> Result<Self> {
        let model = Model::load(model_path.as_ref())?;
        let runtime = asr_core::runtime::accelerated_runtime(model.device_backend())?;
        let h = &model.hparams;
        // kaldi-native-fbank in sherpa-onnx's configuration for NeMo speaker
        // models: the shared mel frontend in its kaldi style.
        let mel = MelFrontend::new(MelConfig {
            sample_rate: h.sample_rate,
            num_mels: h.feat_dim,
            n_fft: h.n_fft,
            win_length: h.frame_length,
            hop_length: h.frame_shift,
            pre_emphasis: h.preemphasis,
            f_min: h.mel_low_freq,
            f_max: h.mel_high_freq,
            style: Style::Kaldi,
            log_floor: h.log_eps as f64,
            family: "titanet",
            ..MelConfig::default()
        })?;
        tracing::info!(backend = runtime.name(), "embedder ready");
        Ok(Self {
            graph: None,
            runtime,
            mel,
            model,
        })
    }

    pub fn hparams(&self) -> &HParams {
        &self.model.hparams
    }

    pub fn sample_rate(&self) -> u32 {
        self.model.hparams.sample_rate as u32
    }

    pub fn embedding_dim(&self) -> usize {
        self.model.hparams.embedding_dim
    }

    /// Embeds a WAV file at the model's sample rate; multichannel audio is averaged to mono.
    pub fn embed(&mut self, wav_path: impl AsRef<Path>) -> Result<Vec<f32>> {
        let samples = read_wav(wav_path.as_ref(), self.sample_rate())?;
        self.embed_samples(&samples)
    }

    /// Embeds mono samples at the model's sample rate.
    pub fn embed_samples(&mut self, samples: &[f32]) -> Result<Vec<f32>> {
        let (mel, num_frames) = self.features(samples)?;
        self.embed_features(&mel, num_frames)
    }

    /// The log-mel features the model reads, time-major `[num_frames, feat_dim]`
    /// and normalized as the graph expects, with the frame count.
    pub fn features(&mut self, samples: &[f32]) -> Result<(Vec<f32>, usize)> {
        let features = self.mel.compute(samples)?;
        let num_frames = features.num_frames;
        Ok((features.time_major(), num_frames))
    }

    /// Embeds time-major `[num_frames, feat_dim]` features already normalized by
    /// the frontend. The returned vector is L2-normalized.
    pub fn embed_features(&mut self, features: &[f32], num_frames: usize) -> Result<Vec<f32>> {
        if num_frames == 0 {
            return Err(Error::TooShort);
        }
        let expected = num_frames * self.model.hparams.feat_dim;
        if features.len() != expected {
            return Err(Error::FeatureLength {
                actual: features.len(),
                expected,
            });
        }
        let _span = tracing::info_span!("embed", frames = num_frames).entered();
        let started = Instant::now();
        let reused = self.graph.as_ref().is_some_and(|graph| graph.frames == num_frames);
        if !reused {
            self.graph = None;
            self.graph = Some(EmbedGraph::build(&self.model, num_frames)?);
        }
        let graph = self.graph.as_mut().ok_or(Error::Ggml("embedding graph"))?;
        let mut embedding = graph.run(&self.runtime, features)?;
        let norm = embedding.iter().map(|value| value * value).sum::<f32>().sqrt();
        if norm > 1e-12 {
            for value in &mut embedding {
                *value /= norm;
            }
        }
        tracing::info!(
            backend = self.runtime.name(),
            frames = num_frames,
            graph_reused = reused,
            total_ms = started.elapsed().as_secs_f64() * 1e3,
            "embedding done"
        );
        Ok(embedding)
    }
}

/// Mono audio at `sample_rate`, integer samples scaled by their own bit depth.
fn read_wav(path: &Path, sample_rate: u32) -> Result<Vec<f32>> {
    let error = |message: String| Error::Audio {
        path: path.to_path_buf(),
        message,
    };
    let mut reader = hound::WavReader::open(path).map_err(|e| error(e.to_string()))?;
    let spec = reader.spec();
    if spec.sample_rate != sample_rate {
        return Err(error(format!(
            "sample rate {} Hz, expected {sample_rate} Hz",
            spec.sample_rate
        )));
    }
    let interleaved = match spec.sample_format {
        hound::SampleFormat::Float => reader.samples::<f32>().collect::<std::result::Result<Vec<_>, _>>(),
        hound::SampleFormat::Int => {
            // hound sign-extends into `i32` without scaling, so the divisor is the
            // file's own bit depth; only these widths are decodable.
            if !matches!(spec.bits_per_sample, 8 | 16 | 24 | 32) {
                return Err(error(format!("unsupported bit depth {}", spec.bits_per_sample)));
            }
            let scale = 1.0 / (1i64 << (spec.bits_per_sample - 1)) as f32;
            reader
                .samples::<i32>()
                .map(|sample| sample.map(|value| value as f32 * scale))
                .collect()
        }
    }
    .map_err(|e| error(e.to_string()))?;
    let channels = spec.channels.max(1) as usize;
    if channels == 1 {
        Ok(interleaved)
    } else {
        Ok(interleaved
            .chunks_exact(channels)
            .map(|frame| frame.iter().sum::<f32>() / channels as f32)
            .collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// hound sign-extends integer samples into `i32` without rescaling, so the
    /// divisor follows the file's own bit depth, and stereo is averaged to mono.
    #[test]
    fn wav_int_scaling_and_downmix() -> std::io::Result<()> {
        let path = std::env::temp_dir().join(format!("titanet-read-wav-{}.wav", std::process::id()));
        let spec = hound::WavSpec {
            channels: 2,
            sample_rate: 16_000,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let mut writer = hound::WavWriter::create(&path, spec).map_err(|error| std::io::Error::other(error.to_string()))?;
        for sample in [32_767i16, -32_768, 16_384, 16_384] {
            writer
                .write_sample(sample)
                .map_err(|error| std::io::Error::other(error.to_string()))?;
        }
        writer.finalize().map_err(|error| std::io::Error::other(error.to_string()))?;

        let samples = read_wav(&path, 16_000).map_err(|error| std::io::Error::other(error.to_string()))?;
        let _ = std::fs::remove_file(&path);
        assert_eq!(samples.len(), 2);
        assert!((samples[0] - (32_767.0 / 32_768.0 + -1.0) / 2.0).abs() < 1e-5);
        assert!((samples[1] - 0.5).abs() < 1e-5);
        Ok(())
    }
}
