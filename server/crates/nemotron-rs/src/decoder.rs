//! The RNN-T greedy policy over the shared predictor: a blank advances the
//! frame, a token is emitted and the frame is forced forward after ten
//! symbols so one frame never absorbs the whole stream.

use asr_core::runtime::CpuRuntime;
use asr_core::{Error, Predictor, PredictorModel, Result, Token};

use crate::Model;

impl PredictorModel for Model {
    fn tensor(&self, name: &str) -> Option<*mut asr_core::sys::ggml_tensor> {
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
        0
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
            // Plain RNN-T starts from an all-zero pseudo-embedding.
            let mut embedding = predictor.start(&runtime, 0, false)?;
            let blank = self.tokenizer().blank_id();
            let mut logits = vec![0.0f32; predictor.logits_len(self.info().vocabulary_size as usize)];
            let mut output = Vec::new();
            let mut frame = 0;
            let mut symbols = 0;
            let mut iterations = 0;
            while frame < frames && iterations < frames * 16 + 1024 {
                iterations += 1;
                let enc = &encoded[frame * dimension..(frame + 1) * dimension];
                predictor.step(&runtime, &embedding, enc, &h, &c, &mut logits)?;
                let token = logits
                    .iter()
                    .enumerate()
                    .max_by(|a, b| a.1.total_cmp(b.1))
                    .map(|x| x.0)
                    .ok_or(Error::Ggml("empty logits"))?;
                if token as u32 == blank {
                    frame += 1;
                    symbols = 0;
                } else {
                    predictor.commit_state(&mut h, &mut c)?;
                    output.push(Token {
                        id: token as u32,
                        frame,
                        duration_frames: 1,
                    });
                    embedding = predictor.embed(&runtime, token as u32)?;
                    symbols += 1;
                    if symbols >= 10 {
                        frame += 1;
                        symbols = 0;
                    }
                }
            }
            if iterations >= frames * 16 + 1024 {
                return Err(Error::Ggml("RNN-T iteration limit"));
            }
            Ok(output)
        }
    }
}
