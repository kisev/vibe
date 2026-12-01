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
}
