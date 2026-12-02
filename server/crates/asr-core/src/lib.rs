//! The shared infrastructure of the native ASR families: the GGUF loader and
//! its metadata readers, the GGML runtime and device layer, tensor and graph
//! helpers, the mel frontend, the SentencePiece tokenizer, the decoded-token
//! and sentence types, and the one error type. A family crate keeps only its
//! encoder, head, config and language conditioning, and depends on this crate
//! for everything both families do the same way.

pub mod decoder;
pub mod devices;
pub mod error;
pub mod gguf;
pub mod mel;
pub mod ops;
pub mod runtime;
pub mod segment;
pub mod tokenizer;

pub use decoder::{Predictor, PredictorModel};
pub use error::{Error, Result};
pub use mel::{MelConfig, MelFeatures, MelFrontend, Style};
pub use ops::ConvStyle;
pub use runtime::{accelerated_runtime, CpuRuntime, Graph, Input};
pub use segment::{Sentence, Token, Transcription, FRAME_SAMPLES};
pub use tokenizer::Tokenizer;

/// The raw GGML bindings, re-exported so a family crate never names the
/// `ggml-rs-sys` crate itself.
pub use ggml_rs_sys as sys;
