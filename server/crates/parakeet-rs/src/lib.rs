//! Native GGML inference for NVIDIA Parakeet ASR over the shared ASR core:
//! this crate owns the FastConformer-TDT encoder, its heads and the export's
//! metadata; the loader, runtime, tokenizer, mel frontend and decoders'
//! scaffolding live in `asr-core`.

pub use asr_core::sys;
pub use asr_core::{Error, Result};

mod decoder;
mod encoder;
mod load;
mod model;

pub use asr_core::devices::LoadOptions;
pub use asr_core::ops::ConvStyle;
pub use asr_core::runtime::set_default_threads as set_threads;
pub use asr_core::{MelConfig, MelFeatures, MelFrontend, Sentence, Token, Tokenizer, Transcription, FRAME_SAMPLES};
pub use load::gpu_devices;
pub use model::{LongFormTranscription, Model, ModelInfo};

/// Confirms that the shared GGML backend registry is available.
pub fn backend_device_count() -> usize {
    asr_core::runtime::backend_device_count()
}

#[cfg(test)]
mod tests {
    #[test]
    fn shares_the_ggml_runtime() {
        let _ = super::backend_device_count();
    }
}
