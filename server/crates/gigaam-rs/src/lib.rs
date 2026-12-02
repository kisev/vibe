//! Native GGML inference for GigaAM ASR over the shared ASR core: this crate
//! owns the GigaAM encoder graph and its head; the runtime, the device layer,
//! the tokenizer, the mel frontend and the sentence splitter live in
//! `asr-core`.
//!
//! GigaAM v3 — the Conformer encoder and RNN-T head the C++ engine hosted — is
//! a retired generation. Every GigaAM file is refused by name until the
//! Zapformer v4 export lands ([`Model::load`]); the Conformer graph and the
//! greedy RNN-T policy stay in the tree as the porting reference for that work.

pub use asr_core::sys;

mod decoder;
mod encoder;
mod model;

pub use asr_core::devices::LoadOptions;
pub use asr_core::{MelConfig, MelFeatures, MelFrontend, Sentence, Token, Tokenizer, Transcription};
pub use model::{Model, ModelInfo, MAX_INPUT_SECONDS};

/// The one error type this crate returns. The shared core has no notion of a
/// model generation, so the refusal of a retired one is named here; whatever
/// the core reports arrives through [`Error::Core`].
#[derive(Debug, thiserror::Error)]
pub enum Error {
    /// The GigaAM generation the file declares is not loaded. v3, the
    /// Conformer/RNN-T line, is retired on purpose and the Zapformer v4 export
    /// replaces it.
    #[error("GigaAM {generation} is a retired generation; use GigaAM v4")]
    UnsupportedGeneration { generation: String },
    #[error("unsupported model architecture {0:?}; expected gigaam")]
    UnsupportedArchitecture(String),
    #[error("unsupported GigaAM head {0:?}; expected rnnt")]
    UnsupportedHead(String),
    #[error(transparent)]
    Core(#[from] asr_core::Error),
}

pub type Result<T> = std::result::Result<T, Error>;

/// Encoder frame stride in seconds. Subsampling reduces the 10 ms mel frame
/// rate by four, so one encoder frame covers 40 ms of audio.
pub const FRAME_SECONDS: f64 = 0.04;
/// Encoder frame stride in samples at the 16 kHz frontend rate.
pub const FRAME_SAMPLES: usize = 640;

/// Confirms that the shared GGML backend registry is available.
pub fn backend_device_count() -> usize {
    asr_core::runtime::backend_device_count()
}

/// The mel geometry of the GigaAM exports: 64 bands, a 320-sample window every
/// 160 samples, no pre-emphasis and no per-feature normalisation.
///
/// The core's frontend cannot build this yet: it requires a power-of-two FFT
/// (GigaAM's is 320 points), centres its frames where GigaAM does not, and
/// takes neither the export's periodic window nor its log clamp. Until it
/// does, [`Model::transcribe_range`] is reference code only.
pub fn mel_config() -> MelConfig {
    MelConfig {
        num_mels: 64,
        n_fft: 320,
        win_length: 320,
        hop_length: 160,
        pre_emphasis: 0.0,
        extra_frame: false,
        per_feature_normalize: false,
        family: "gigaam",
        ..asr_core::MelConfig::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shares_the_ggml_runtime() {
        let _ = super::backend_device_count();
    }

    #[test]
    fn frame_stride_is_40_milliseconds() {
        assert!((FRAME_SECONDS - 0.04).abs() < f64::EPSILON);
        assert_eq!(FRAME_SAMPLES, 640);
        // The engine reports centiseconds, so one frame is four of them.
        assert_eq!((FRAME_SECONDS * 100.0).round() as usize, 4);
        assert_eq!(FRAME_SAMPLES as f64, FRAME_SECONDS * 16_000.0);
    }

    #[test]
    fn the_retired_generation_is_named() {
        let error = Error::UnsupportedGeneration { generation: "v3".into() };
        assert_eq!(error.to_string(), "GigaAM v3 is a retired generation; use GigaAM v4");
    }

    #[test]
    fn core_errors_pass_through_unchanged() {
        let error = Error::from(asr_core::Error::MissingMetadata("general.architecture"));
        assert!(matches!(
            error,
            Error::Core(asr_core::Error::MissingMetadata("general.architecture"))
        ));
        assert_eq!(error.to_string(), "missing GGUF metadata key: general.architecture");
    }
}
