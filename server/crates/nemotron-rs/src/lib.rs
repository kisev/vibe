//! Native GGML inference for NVIDIA Nemotron ASR over the shared ASR core:
//! this crate owns the FastConformer RNN-T encoder, its head and the export's
//! metadata; the loader, runtime, tokenizer, mel frontend and decoders'
//! scaffolding live in `asr-core`.

pub use asr_core::sys;
pub use asr_core::{Error, Result};

mod decoder;
mod encoder;
mod model;

pub use asr_core::devices::LoadOptions;
pub use asr_core::ops::ConvStyle;
pub use asr_core::runtime::set_default_threads as set_threads;
pub use asr_core::{MelConfig, MelFeatures, MelFrontend, Sentence, Token, Tokenizer, Transcription, FRAME_SAMPLES};
pub use model::{LongFormTranscription, Model, ModelInfo};

/// Confirms that the shared GGML backend registry is available.
pub fn backend_device_count() -> usize {
    asr_core::runtime::backend_device_count()
}

/// The mel frontend of the Nemotron exports: the RNN-T frame count and no
/// per-feature normalisation.
pub fn mel_config() -> MelConfig {
    MelConfig {
        extra_frame: true,
        per_feature_normalize: false,
        family: "nemotron",
        ..MelConfig::default()
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn shares_the_ggml_runtime() {
        let _ = super::backend_device_count();
    }

    /// The two settings that exist only for this family: the RNN-T exports
    /// count the extra centered frame and skip per-feature normalization. The
    /// test that guarded them left with `src/mel.rs`, and a lost flag would
    /// shift every timestamp by a frame while every transcript still looked
    /// right.
    #[test]
    fn mel_config_is_the_rnt_geometry() {
        let config = super::mel_config();
        assert!(config.extra_frame, "the RNN-T exports count the centered frame");
        assert!(!config.per_feature_normalize, "per-feature normalization belongs to TDT");
        assert_eq!(config.family, "nemotron");
        let frontend = super::MelFrontend::new(config).expect("frontend");
        let features = frontend.compute(&vec![0.0; 16_000]).expect("features");
        assert_eq!((features.num_mels, features.num_frames), (128, 101));
        assert!(features.data.iter().all(|value| value.is_finite()));
    }
}
