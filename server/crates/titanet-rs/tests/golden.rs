//! Golden-vector check against the independent numpy reference in
//! `scripts/make_fixture.py`.
//!
//! The fixture is a tiny TitaNet-shaped model with random weights and
//! pre-normalized features; the expected vector comes from the same forward
//! `scripts/verify.py` uses for the real checkpoint. Comparing the cosine keeps
//! the check independent of the GGML backend's accumulation order.

use std::path::PathBuf;

use serde::Deserialize;
use titanet_rs::Embedder;

#[derive(Deserialize)]
struct Fixture {
    features: Vec<f32>,
    frames: usize,
    expected: Vec<f32>,
}

fn cosine(a: &[f32], b: &[f32]) -> f32 {
    let dot: f32 = a.iter().zip(b).map(|(x, y)| x * y).sum();
    let norm_a: f32 = a.iter().map(|x| x * x).sum::<f32>().sqrt();
    let norm_b: f32 = b.iter().map(|y| y * y).sum::<f32>().sqrt();
    dot / (norm_a * norm_b)
}

#[test]
fn tiny_model_matches_the_numpy_reference() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let fixture: Fixture = serde_json::from_str(&std::fs::read_to_string(root.join("tiny-titanet.json")).expect("fixture json"))
        .expect("fixture parses");

    let mut embedder = Embedder::new(root.join("tiny-titanet.gguf")).expect("load fixture model");
    let actual = embedder
        .embed_features(&fixture.features, fixture.frames)
        .expect("embed fixture features");

    assert_eq!(actual.len(), fixture.expected.len());
    assert_eq!(actual.len(), embedder.embedding_dim());
    let cos = cosine(&actual, &fixture.expected);
    assert!(cos > 0.9999, "cosine to the reference vector is {cos}");
    let norm: f32 = actual.iter().map(|value| value * value).sum::<f32>().sqrt();
    assert!((norm - 1.0).abs() < 1e-5, "output is not L2-normalized: {norm}");
}

/// The real checkpoint, when pointed at: `TITANET_GGUF=/path/to/titanet.gguf cargo test -p titanet-rs -- --ignored`.
#[test]
#[ignore]
fn real_model_embeds_speech() {
    let path = std::env::var_os("TITANET_GGUF").expect("set TITANET_GGUF to the exported model");
    let embedder = Embedder::new(&path).expect("load model");
    assert_eq!(embedder.embedding_dim(), 192);
    assert_eq!(embedder.sample_rate(), 16_000);
}
