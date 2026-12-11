//! The SentencePiece tokenizer every NeMo export ships: tokens, the blank
//! and unknown ids, and the byte-fallback decode.

use crate::gguf;
use crate::{sys, Error, Result};

#[derive(Debug, Clone)]
pub struct Tokenizer {
    tokens: Vec<String>,
    blank_id: u32,
    unknown_id: u32,
}

impl Tokenizer {
    /// # Safety
    ///
    /// `ctx` must be a live GGUF context.
    pub unsafe fn load(ctx: *const sys::gguf_context) -> Result<Self> {
        let model = gguf::optional_string(ctx, "tokenizer.ggml.model").unwrap_or_else(|| "bpe".into());
        if model != "bpe" && model != "unigram" {
            return Err(Error::InvalidMetadata {
                key: "tokenizer.ggml.model",
                message: format!("unsupported tokenizer {model:?}"),
            });
        }
        Ok(Self {
            tokens: gguf::strings(ctx, "tokenizer.ggml.tokens")?,
            blank_id: gguf::optional_u32(ctx, "tokenizer.ggml.blank_token_id")
                .or_else(|| gguf::optional_u32(ctx, "parakeet.blank_id"))
                .ok_or(Error::MissingMetadata("tokenizer.ggml.blank_token_id"))?,
            // A model without the key is one of the exports that predates it; id 0 is the
            // unknown piece they all carry, so decoding drops the same pieces there.
            unknown_id: gguf::optional_u32(ctx, "tokenizer.ggml.unknown_token_id").unwrap_or(0),
        })
    }

    pub fn len(&self) -> usize {
        self.tokens.len()
    }
    pub fn is_empty(&self) -> bool {
        self.tokens.is_empty()
    }
    pub fn blank_id(&self) -> u32 {
        self.blank_id
    }
    pub fn unknown_id(&self) -> u32 {
        self.unknown_id
    }
    pub fn piece(&self, id: u32) -> Option<&str> {
        self.tokens.get(id as usize).map(String::as_str)
    }

    pub fn decode(&self, ids: &[u32]) -> String {
        let mut bytes = Vec::with_capacity(ids.len() * 4);
        for &id in ids {
            let Some(piece) = self.piece(id) else { continue };
            if let Some(byte) = byte_fallback(piece) {
                bytes.push(byte);
                continue;
            }
            let mut rest = piece.as_bytes();
            while let Some(position) = rest.windows(3).position(|window| window == "▁".as_bytes()) {
                bytes.extend_from_slice(&rest[..position]);
                bytes.push(b' ');
                rest = &rest[position + 3..];
            }
            bytes.extend_from_slice(rest);
        }
        String::from_utf8_lossy(&bytes).into_owned()
    }

    pub fn decode_clean(&self, ids: &[u32]) -> String {
        let filtered = ids
            .iter()
            .copied()
            .filter(|&id| {
                self.piece(id)
                    .is_none_or(|piece| !(piece.starts_with('<') && piece.ends_with('>') && piece.contains('-')))
            })
            .collect::<Vec<_>>();
        self.decode(&filtered).trim().to_owned()
    }
}

fn byte_fallback(piece: &str) -> Option<u8> {
    let hex = piece.strip_prefix("<0x")?.strip_suffix('>')?;
    (hex.len() == 2).then(|| u8::from_str_radix(hex, 16).ok()).flatten()
}
