//! The RNN-T predictor both NeMo heads decode through: an embedding lookup
//! and an LSTM step graph whose outputs feed the joint. The greedy loop's
//! policy — TDT durations or plain RNN-T — stays with the family; this module
//! owns the graphs the policy drives.

use crate::ops::Tensor;
use crate::runtime::{CpuRuntime, Graph};
use crate::sys;
use crate::{Error, Result};

/// What a family's model exposes to the predictor graphs: its CPU tensors by
/// name and the head's dimensions.
pub trait PredictorModel {
    /// A tensor of the model's weights, by the export's name.
    fn tensor(&self, name: &str) -> Option<Tensor>;
    fn predictor_hidden(&self) -> usize;
    fn predictor_layers(&self) -> usize;
    fn encoder_dimension(&self) -> usize;
    /// Extra outputs of the joint beyond the vocabulary: the TDT durations,
    /// zero for plain RNN-T.
    fn joint_extra_outputs(&self) -> usize;
}

struct EmbeddingGraph {
    graph: Graph,
    id: Tensor,
    output: Tensor,
}

impl EmbeddingGraph {
    /// # Safety
    ///
    /// The model's tensor catalog must be validated by its loader.
    unsafe fn new(model: &dyn PredictorModel) -> Result<Self> {
        let mut graph = Graph::new()?;
        let id = sys::ggml_new_tensor_1d(graph.ctx, sys::ggml_type_GGML_TYPE_F32, 1);
        let id_i32 = sys::ggml_cast(graph.ctx, id, sys::ggml_type_GGML_TYPE_I32);
        let embed = model
            .tensor("pred.embed.weight")
            .ok_or(Error::MissingTensor("pred.embed.weight".into()))?;
        let output = sys::ggml_get_rows(graph.ctx, embed, id_i32);
        graph.output(output);
        Ok(Self { graph, id, output })
    }

    fn lookup(&mut self, runtime: &CpuRuntime, token: u32, hidden: usize) -> Result<Vec<f32>> {
        // SAFETY: the graph was built by `new` and `runtime` is live.
        unsafe {
            runtime.execute(&mut self.graph, &[(self.id, &[token as f32])])?;
            let mut result = vec![0.0f32; hidden];
            let width = tensor_width(self.output)?;
            if width != result.len() {
                return Err(Error::Ggml("embedding output width mismatch"));
            }
            sys::ggml_backend_tensor_get(self.output, result.as_mut_ptr().cast(), 0, width * std::mem::size_of::<f32>());
            Ok(result)
        }
    }
}

struct StepGraph {
    graph: Graph,
    embedding: Tensor,
    encoder: Tensor,
    prev_h: Vec<Tensor>,
    prev_c: Vec<Tensor>,
    next_h: Vec<Tensor>,
    next_c: Vec<Tensor>,
    logits: Tensor,
}

impl StepGraph {
    /// # Safety
    ///
    /// The model's tensor catalog must be validated by its loader.
    unsafe fn new(model: &dyn PredictorModel) -> Result<Self> {
        let mut graph = Graph::new()?;
        let hidden = model.predictor_hidden() as i64;
        let layers = model.predictor_layers();
        let embedding = sys::ggml_new_tensor_1d(graph.ctx, sys::ggml_type_GGML_TYPE_F32, hidden);
        let encoder = sys::ggml_new_tensor_1d(graph.ctx, sys::ggml_type_GGML_TYPE_F32, model.encoder_dimension() as i64);
        let mut prev_h = Vec::new();
        let mut prev_c = Vec::new();
        let mut next_h = Vec::new();
        let mut next_c = Vec::new();
        let mut input = embedding;
        for layer in 0..layers {
            let h = sys::ggml_new_tensor_1d(graph.ctx, sys::ggml_type_GGML_TYPE_F32, hidden);
            let c = sys::ggml_new_tensor_1d(graph.ctx, sys::ggml_type_GGML_TYPE_F32, hidden);
            prev_h.push(h);
            prev_c.push(c);
            let wx = model
                .tensor(&format!("pred.lstm.{layer}.Wx"))
                .ok_or(Error::MissingTensor(format!("pred.lstm.{layer}.Wx")))?;
            let wh = model
                .tensor(&format!("pred.lstm.{layer}.Wh"))
                .ok_or(Error::MissingTensor(format!("pred.lstm.{layer}.Wh")))?;
            let mut gates = sys::ggml_add(
                graph.ctx,
                sys::ggml_mul_mat(graph.ctx, wx, input),
                sys::ggml_mul_mat(graph.ctx, wh, h),
            );
            // Exports differ in where the LSTM bias lives: one fused bias, or
            // the input and recurrent halves under the decoder's names.
            if let Some(bias) = model.tensor(&format!("pred.lstm.{layer}.bias")) {
                gates = sys::ggml_add(graph.ctx, gates, bias);
            } else {
                let b_ih = model
                    .tensor(&format!("decoder.lstm.{layer}.b_ih"))
                    .ok_or(Error::MissingTensor(format!("decoder.lstm.{layer}.b_ih")))?;
                let b_hh = model
                    .tensor(&format!("decoder.lstm.{layer}.b_hh"))
                    .ok_or(Error::MissingTensor(format!("decoder.lstm.{layer}.b_hh")))?;
                gates = sys::ggml_add(graph.ctx, gates, sys::ggml_add(graph.ctx, b_ih, b_hh));
            }
            let part = |index: usize| {
                sys::ggml_view_1d(
                    graph.ctx,
                    gates,
                    hidden,
                    (index * hidden as usize) * sys::ggml_element_size(gates),
                )
            };
            let i = sys::ggml_sigmoid(graph.ctx, part(0));
            let f = sys::ggml_sigmoid(graph.ctx, part(1));
            let g = sys::ggml_tanh(graph.ctx, part(2));
            let o = sys::ggml_sigmoid(graph.ctx, part(3));
            let nc = sys::ggml_add(graph.ctx, sys::ggml_mul(graph.ctx, f, c), sys::ggml_mul(graph.ctx, i, g));
            let nh = sys::ggml_mul(graph.ctx, o, sys::ggml_tanh(graph.ctx, nc));
            graph.output(nh);
            graph.output(nc);
            next_h.push(nh);
            next_c.push(nc);
            input = nh;
        }
        let joint = |name: &str, x: Tensor| -> Result<Tensor> {
            let weight = model
                .tensor(&format!("joint.{name}.weight"))
                .ok_or(Error::MissingTensor(format!("joint.{name}.weight")))?;
            let bias = model
                .tensor(&format!("joint.{name}.bias"))
                .ok_or(Error::MissingTensor(format!("joint.{name}.bias")))?;
            Ok(sys::ggml_add(graph.ctx, sys::ggml_mul_mat(graph.ctx, weight, x), bias))
        };
        let enc = joint("enc", encoder)?;
        let pred = joint("pred", input)?;
        let joined = sys::ggml_relu(graph.ctx, sys::ggml_add(graph.ctx, enc, pred));
        let logits = joint("out", joined)?;
        graph.output(logits);
        Ok(Self {
            graph,
            embedding,
            encoder,
            prev_h,
            prev_c,
            next_h,
            next_c,
            logits,
        })
    }
}

/// The element count of one graph tensor: the size a caller's buffer must
/// match. Reading it from the tensor keeps the byte count of every transfer
/// tied to what the graph actually allocated, not to metadata that can drift.
///
/// # Safety
///
/// `tensor` must be a live tensor of a built graph.
unsafe fn tensor_width(tensor: Tensor) -> Result<usize> {
    if (*tensor).type_ != sys::ggml_type_GGML_TYPE_F32 {
        return Err(Error::Ggml("predictor output tensor is not F32"));
    }
    Ok(sys::ggml_nelements(tensor) as usize)
}

/// The predictor graphs of one loaded model: lookup and step, shared by every
/// greedy policy.
pub struct Predictor {
    embedding: EmbeddingGraph,
    step: StepGraph,
    hidden: usize,
    layers: usize,
    extra: usize,
}

impl Predictor {
    /// # Safety
    ///
    /// The model's tensor catalog must be validated by its loader.
    pub unsafe fn new(model: &dyn PredictorModel) -> Result<Self> {
        Ok(Self {
            embedding: EmbeddingGraph::new(model)?,
            step: StepGraph::new(model)?,
            hidden: model.predictor_hidden(),
            layers: model.predictor_layers(),
            extra: model.joint_extra_outputs(),
        })
    }

    /// The predictor's start-of-sequence input: TDT heads begin from the
    /// blank embedding, plain RNN-T from zeros.
    pub fn start(&mut self, runtime: &CpuRuntime, blank_id: u32, from_blank: bool) -> Result<Vec<f32>> {
        if from_blank {
            self.embedding.lookup(runtime, blank_id, self.hidden)
        } else {
            Ok(vec![0.0f32; self.hidden])
        }
    }

    pub fn hidden(&self) -> usize {
        self.hidden
    }

    pub fn layers(&self) -> usize {
        self.layers
    }

    /// The joint's output width: the vocabulary plus the extra outputs.
    pub fn logits_len(&self, vocabulary: usize) -> usize {
        vocabulary + self.extra
    }

    /// One decoder step: runs the LSTM stack over the current embedding and
    /// encoder frame and returns the joint's logits. The recurrent states in
    /// `h` and `c` are only read; the step's new states wait in the graph
    /// until the policy commits a token and calls [`Self::commit_state`].
    pub fn step(
        &mut self,
        runtime: &CpuRuntime,
        embedding: &[f32],
        encoder: &[f32],
        h: &[Vec<f32>],
        c: &[Vec<f32>],
        logits: &mut [f32],
    ) -> Result<()> {
        let mut inputs = vec![(self.step.embedding, embedding), (self.step.encoder, encoder)];
        for layer in 0..self.layers {
            inputs.push((self.step.prev_h[layer], h[layer].as_slice()));
            inputs.push((self.step.prev_c[layer], c[layer].as_slice()));
        }
        // SAFETY: the graphs were built by `new` from the validated catalog,
        // and every buffer matches its tensor's width.
        unsafe {
            runtime.execute(&mut self.step.graph, &inputs)?;
            let width = tensor_width(self.step.logits)?;
            if width != logits.len() {
                return Err(Error::Ggml("logits buffer width mismatch"));
            }
            sys::ggml_backend_tensor_get(
                self.step.logits,
                logits.as_mut_ptr().cast(),
                0,
                width * std::mem::size_of::<f32>(),
            );
        }
        Ok(())
    }

    /// Takes the recurrent states the last step produced: the policy calls
    /// this once per emitted token, never for a blank.
    pub fn commit_state(&self, h: &mut [Vec<f32>], c: &mut [Vec<f32>]) -> Result<()> {
        // SAFETY: the state tensors were computed by the last `step` and the
        // buffers are checked against their graph width before any transfer.
        unsafe {
            for layer in 0..self.layers {
                let width = tensor_width(self.step.next_h[layer])?;
                if width != h[layer].len() {
                    return Err(Error::Ggml("hidden-state buffer width mismatch"));
                }
                sys::ggml_backend_tensor_get(
                    self.step.next_h[layer],
                    h[layer].as_mut_ptr().cast(),
                    0,
                    width * std::mem::size_of::<f32>(),
                );
                let width = tensor_width(self.step.next_c[layer])?;
                if width != c[layer].len() {
                    return Err(Error::Ggml("cell-state buffer width mismatch"));
                }
                sys::ggml_backend_tensor_get(
                    self.step.next_c[layer],
                    c[layer].as_mut_ptr().cast(),
                    0,
                    width * std::mem::size_of::<f32>(),
                );
            }
        }
        Ok(())
    }

    /// The embedding of a token, for the step after an emission.
    pub fn embed(&mut self, runtime: &CpuRuntime, token: u32) -> Result<Vec<f32>> {
        self.embedding.lookup(runtime, token, self.hidden)
    }
}
