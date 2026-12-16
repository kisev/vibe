//! The TDT greedy policy over the shared predictor: each step picks a token
//! and a duration, advances the frame by that duration, and bounds the
//! symbols spent on one frame.

use asr_core::runtime::CpuRuntime;
use asr_core::{Error, Predictor, PredictorModel, Result, Token};

use crate::{sys, Model};

impl PredictorModel for Model {
    fn tensor(&self, name: &str) -> Option<*mut sys::ggml_tensor> {
        self.cpu_tensor(name)
    }

    fn predictor_hidden(&self) -> usize {
        self.info().predictor_hidden as usize
    }

    fn predictor_layers(&self) -> usize {
        self.info().predictor_layers as usize
    }

    fn encoder_dimension(&self) -> usize {
        self.info().encoder_dimension as usize
    }

    fn joint_extra_outputs(&self) -> usize {
        self.info().joint_extra_outputs as usize
    }
}

impl Model {
    pub fn decode(&self, encoded: &[f32], frames: usize) -> Result<Vec<Token>> {
        let dimension = self.info().encoder_dimension as usize;
        if encoded.len() != frames * dimension {
            return Err(Error::Ggml("encoder output shape"));
        }
        // SAFETY: the predictor graphs are built from the validated catalog
        // and read only buffers sized to match their tensors.
        unsafe {
            let runtime = CpuRuntime::new()?;
            let mut predictor = Predictor::new(self)?;
            let hidden = predictor.hidden();
            let layers = predictor.layers();
            let mut h = vec![vec![0.0f32; hidden]; layers];
            let mut c = vec![vec![0.0f32; hidden]; layers];
            // NeMo TDT uses the blank embedding as the start-of-sequence
            // predictor input (not an all-zero pseudo-token).
            let blank = self.tokenizer().blank_id();
            let mut embedding = predictor.start(&runtime, blank, true)?;
            let token_classes = self.info().vocabulary_size as usize;
            let mut logits = vec![0.0f32; predictor.logits_len(token_classes)];
            let mut output = Vec::new();
            let mut frame = 0;
            let mut symbols = 0;
            let mut iterations = 0;
            while frame < frames && iterations < frames * 16 + 1024 {
                iterations += 1;
                let enc = &encoded[frame * dimension..(frame + 1) * dimension];
                predictor.step(&runtime, &embedding, enc, &h, &c, &mut logits)?;
                let token = logits[..token_classes]
                    .iter()
                    .enumerate()
                    .max_by(|a, b| a.1.total_cmp(b.1))
                    .map(|x| x.0)
                    .ok_or(Error::Ggml("empty logits"))?;
                let duration_index = logits[token_classes..]
                    .iter()
                    .enumerate()
                    .max_by(|a, b| a.1.total_cmp(b.1))
                    .map(|x| x.0)
                    .unwrap_or(0);
                let duration = self.info().tdt_durations[duration_index].max(0) as usize;
                let is_blank = token as u32 == blank;
                if !is_blank {
                    predictor.commit_state(&mut h, &mut c)?;
                    output.push(Token {
                        id: token as u32,
                        frame,
                        duration_frames: duration,
                    });
                    embedding = predictor.embed(&runtime, token as u32)?;
                }
                frame += duration;
                symbols += 1;
                if duration != 0 {
                    symbols = 0;
                } else if self.info().tdt_max_symbols > 0 && symbols >= self.info().tdt_max_symbols as usize {
                    frame += 1;
                    symbols = 0;
                } else if is_blank && self.info().tdt_max_symbols > 0 {
                    iterations += self.info().tdt_max_symbols as usize - symbols;
                    frame += 1;
                    symbols = 0;
                }
            }
            if iterations >= frames * 16 + 1024 {
                return Err(Error::Ggml("RNN-T iteration limit"));
            }
            Ok(output)
        }
    }
}
