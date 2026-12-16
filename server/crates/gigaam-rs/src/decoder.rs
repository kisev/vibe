//! The RNN-T greedy policy over the shared predictor: a blank advances the
//! frame; a token is emitted, the recurrent state is committed and the frame
//! is forced forward after ten symbols so one frame never absorbs the stream.
//! The v3 head starts from an all-zero pseudo-embedding, like the NeMo RNN-T
//! exports. The embedding lookup and the LSTM step graph are `asr-core`'s.

use asr_core::ops::Tensor;
use asr_core::runtime::CpuRuntime;
use asr_core::{Predictor, PredictorModel, Token};

use crate::{Error, Model, Result};

/// The most symbols one encoder frame may emit.
const MAX_SYMBOLS: usize = 10;

impl PredictorModel for Model {
    fn tensor(&self, name: &str) -> Option<Tensor> {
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
    /// Greedy RNN-T over an encoder output laid out `[frames][d_model]`.
    pub fn decode(&self, encoded: &[f32], frames: usize) -> Result<Vec<Token>> {
        let dimension = self.info().encoder_dimension as usize;
        if encoded.len() != frames * dimension {
            return Err(Error::Core(asr_core::Error::Ggml("encoder output shape")));
        }
        // SAFETY: the predictor graphs are built from the model's tensor
        // catalog and read only buffers sized to match their tensors.
        unsafe {
            let runtime = CpuRuntime::new()?;
            let mut predictor = Predictor::new(self)?;
            Greedy {
                blank: self.tokenizer().blank_id(),
                classes: self.info().classes as usize,
                max_symbols: MAX_SYMBOLS,
            }
            .decode(&mut predictor, &runtime, encoded, frames, dimension)
        }
    }
}

/// What the greedy loop needs besides the predictor: the blank, the
/// vocabulary width, and how many symbols one frame may spend.
struct Greedy {
    blank: u32,
    classes: usize,
    max_symbols: usize,
}

impl Greedy {
    fn decode(
        &self,
        predictor: &mut Predictor,
        runtime: &CpuRuntime,
        encoded: &[f32],
        frames: usize,
        dimension: usize,
    ) -> Result<Vec<Token>> {
        let hidden = predictor.hidden();
        let layers = predictor.layers();
        let mut h = vec![vec![0.0f32; hidden]; layers];
        let mut c = vec![vec![0.0f32; hidden]; layers];
        // Plain RNN-T starts from an all-zero pseudo-embedding.
        let mut embedding = predictor.start(runtime, 0, false)?;
        let mut logits = vec![0.0f32; predictor.logits_len(self.classes)];
        let mut output = Vec::new();
        let mut frame = 0;
        let mut symbols = 0;
        let mut iterations = 0;
        while frame < frames && iterations < frames * 16 + 1024 {
            iterations += 1;
            let enc = &encoded[frame * dimension..(frame + 1) * dimension];
            predictor.step(runtime, &embedding, enc, &h, &c, &mut logits)?;
            // The first maximum, as NumPy's argmax picks it.
            let token = argmax(&logits).ok_or(Error::Core(asr_core::Error::Ggml("empty logits")))?;
            if token as u32 == self.blank {
                frame += 1;
                symbols = 0;
            } else {
                predictor.commit_state(&mut h, &mut c)?;
                output.push(Token {
                    id: token as u32,
                    frame,
                    duration_frames: 1,
                });
                embedding = predictor.embed(runtime, token as u32)?;
                symbols += 1;
                if symbols >= self.max_symbols {
                    frame += 1;
                    symbols = 0;
                }
            }
        }
        if iterations >= frames * 16 + 1024 {
            return Err(Error::Core(asr_core::Error::Ggml("RNN-T iteration limit")));
        }
        Ok(output)
    }
}

/// The index of the largest value, the first among equals; `None` when empty.
fn argmax(values: &[f32]) -> Option<usize> {
    let mut best = 0;
    for (index, value) in values.iter().enumerate() {
        if value.total_cmp(&values[best]) == std::cmp::Ordering::Greater {
            best = index;
        }
    }
    (!values.is_empty()).then_some(best)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    use crate::sys;

    /// A head made of in-memory tensors carrying the predictor's names: what
    /// a loaded model hands the predictor, without a model file.
    struct TestHead {
        ctx: *mut sys::ggml_context,
        tensors: HashMap<&'static str, Tensor>,
    }

    impl TestHead {
        /// Hidden width 2, encoder width 2: the sizes the fixtures below use.
        fn new() -> Self {
            // SAFETY: the parameter block is fully initialised and asks ggml to
            // allocate its own buffer; the call only reads the block.
            let ctx = unsafe {
                sys::ggml_init(sys::ggml_init_params {
                    mem_size: 1 << 20,
                    mem_buffer: std::ptr::null_mut(),
                    no_alloc: false,
                })
            };
            assert!(!ctx.is_null(), "ggml_init");
            Self {
                ctx,
                tensors: HashMap::new(),
            }
        }

        /// Adds an F32 matrix `[ne0, ne1]` under `name`, filled in ggml's
        /// memory order.
        fn fill(&mut self, name: &'static str, ne0: i64, ne1: i64, values: &[f32]) {
            assert_eq!(values.len(), (ne0 * ne1) as usize, "{name}");
            // SAFETY: the tensor is created in the live context and its
            // buffer, allocated by ggml, takes exactly `values.len()` elements.
            unsafe {
                let tensor = sys::ggml_new_tensor_2d(self.ctx, sys::ggml_type_GGML_TYPE_F32, ne0, ne1);
                std::ptr::copy_nonoverlapping(values.as_ptr(), (*tensor).data.cast::<f32>(), values.len());
                self.tensors.insert(name, tensor);
            }
        }
    }

    impl Drop for TestHead {
        fn drop(&mut self) {
            // SAFETY: the context was created by `new` for this value alone.
            unsafe { sys::ggml_free(self.ctx) };
        }
    }

    impl PredictorModel for TestHead {
        fn tensor(&self, name: &str) -> Option<Tensor> {
            self.tensors.get(name).copied()
        }

        fn predictor_hidden(&self) -> usize {
            2
        }

        fn predictor_layers(&self) -> usize {
            1
        }

        fn encoder_dimension(&self) -> usize {
            2
        }

        fn joint_extra_outputs(&self) -> usize {
            0
        }
    }

    /// Every tensor the predictor reads, with the LSTM and the prediction at
    /// zero and the encoder projection the identity: the joint sees the
    /// encoder frame itself, and `out` maps a frame onto the three classes
    /// (two tokens and the blank).
    fn head(out: &[f32]) -> TestHead {
        let mut head = TestHead::new();
        head.fill("pred.embed.weight", 2, 3, &[0.0, 0.0, 1.0, 0.0, 0.0, 0.0]);
        head.fill("pred.lstm.0.Wx", 2, 8, &[0.0; 16]);
        head.fill("pred.lstm.0.Wh", 2, 8, &[0.0; 16]);
        head.fill("pred.lstm.0.bias", 8, 1, &[0.0; 8]);
        head.fill("joint.enc.weight", 2, 2, &[1.0, 0.0, 0.0, 1.0]);
        head.fill("joint.enc.bias", 2, 1, &[0.0; 2]);
        head.fill("joint.pred.weight", 2, 2, &[0.0; 4]);
        head.fill("joint.pred.bias", 2, 1, &[0.0; 2]);
        head.fill("joint.out.weight", 2, 3, out);
        head.fill("joint.out.bias", 3, 1, &[0.0; 3]);
        head
    }

    fn decode(head: &TestHead, max_symbols: usize, encoded: &[f32], frames: usize) -> Vec<Token> {
        let runtime = CpuRuntime::new().unwrap();
        // SAFETY: every tensor of `head` has the shape its name promises, the
        // one the predictor's graphs are built for.
        let mut predictor = unsafe { Predictor::new(head).unwrap() };
        Greedy {
            blank: 2,
            classes: 3,
            max_symbols,
        }
        .decode(&mut predictor, &runtime, encoded, frames, 2)
        .unwrap()
    }

    fn ids(tokens: &[Token]) -> Vec<(u32, usize)> {
        tokens.iter().map(|token| (token.id, token.frame)).collect()
    }

    #[test]
    fn emits_until_the_symbol_cap_then_advances() {
        // Class 1 scores the first coordinate of a frame and class 0 the
        // second; the blank scores nothing. Each frame spends both its
        // symbols on its own class before the cap moves the loop on.
        let head = head(&[0.0, 1.0, 1.0, 0.0, 0.0, 0.0]);
        let tokens = decode(&head, 2, &[1.0, 0.0, 0.0, 1.0], 2);
        assert_eq!(ids(&tokens), [(1, 0), (1, 0), (0, 1), (0, 1)]);
        assert!(tokens.iter().all(|token| token.duration_frames == 1));
    }

    #[test]
    fn a_blank_advances_the_frame() {
        // Here the blank scores both coordinates and wins every frame.
        let head = head(&[0.0, 1.0, 1.0, 0.0, 2.0, 2.0]);
        assert!(decode(&head, 2, &[1.0, 0.0, 0.0, 1.0], 2).is_empty());
    }

    #[test]
    fn a_tie_goes_to_the_lowest_class() {
        // Class 1 ties the blank on the first frame and class 0 ties it on the
        // second; the lower id wins both, one symbol per frame.
        let head = head(&[0.0, 1.0, 1.0, 0.0, 1.0, 1.0]);
        assert_eq!(ids(&decode(&head, 1, &[1.0, 0.0, 0.0, 1.0], 2)), [(1, 0), (0, 1)]);
    }

    #[test]
    fn argmax_picks_the_first_maximum() {
        assert_eq!(argmax(&[0.0, 2.0, 2.0, 1.0]), Some(1));
        assert_eq!(argmax(&[]), None);
    }
}
