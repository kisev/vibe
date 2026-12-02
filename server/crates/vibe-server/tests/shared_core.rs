//! The shared-infrastructure boundary: the ASR family crates keep only their
//! encoder, head and metadata reader, and take the rest from `asr-core`; the
//! support models (the VAD, the diarizer, the speaker embedder) do the same.
//! A private copy of the runtime, mel frontend, tokenizer, sentence splitter
//! or graph primitives is the duplication the core was created to end, and
//! so is a backend or an allocator created outside the core.

//! Test harness: a panic with context beats a silent skip.
#![allow(clippy::expect_used)]

use std::path::{Path, PathBuf};

fn crate_dir(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .join("crates")
        .join(name)
        .canonicalize()
        .unwrap_or_else(|error| panic!("resolve server/crates/{name}: {error}"))
}

const SHARED_MODULES: [&str; 5] = ["runtime.rs", "ops.rs", "mel.rs", "tokenizer.rs", "segment.rs"];
const FAMILY_CRATES: [&str; 3] = ["parakeet-rs", "nemotron-rs", "gigaam-rs"];
/// The support models keep their own graph, cache or speaker segmentation,
/// but no runtime, mel frontend or weight upload.
const SUPPORT_CRATES: [&str; 3] = ["vad-rs", "titanet-rs", "nemotron-diarize-rs"];

#[test]
fn no_family_crate_keeps_a_private_copy_of_the_shared_modules() {
    for name in FAMILY_CRATES {
        let src = crate_dir(name).join("src");
        for module in SHARED_MODULES {
            assert!(
                !src.join(module).exists(),
                "{name}/src/{module} duplicates asr-core; the family keeps only its encoder, head and metadata"
            );
        }
    }
}

#[test]
fn no_support_crate_keeps_a_private_runtime_or_frontend() {
    for name in SUPPORT_CRATES {
        let src = crate_dir(name).join("src");
        for module in ["runtime.rs", "mel.rs"] {
            assert!(
                !src.join(module).exists(),
                "{name}/src/{module} duplicates asr-core; the support model keeps only its graph and its model format"
            );
        }
    }
}

#[test]
fn every_family_and_support_crate_depends_on_the_core() {
    for name in FAMILY_CRATES.iter().copied().chain(SUPPORT_CRATES) {
        let manifest = std::fs::read_to_string(crate_dir(name).join("Cargo.toml")).expect("read the manifest");
        assert!(
            manifest.contains("asr-core = { path = \"../asr-core\" }"),
            "{name} must depend on asr-core"
        );
        assert!(
            !manifest.contains("ggml-rs-sys = {"),
            "{name} must reach ggml through asr-core, not by its own binding"
        );
    }
}

/// Creating a backend, loading the registry or allocating a graph buffer is
/// the runtime's job: a crate that does it itself has a private runtime again.
const RUNTIME_CALLS: [&str; 3] = ["ggml_backend_init_by_type(", "ggml_backend_load_all(", "ggml_gallocr_new("];

#[test]
fn only_the_core_creates_backends_and_graph_allocators() {
    for name in FAMILY_CRATES.iter().copied().chain(SUPPORT_CRATES) {
        let src = crate_dir(name).join("src");
        let entries = std::fs::read_dir(&src).unwrap_or_else(|error| panic!("read {}: {error}", src.display()));
        for entry in entries {
            let path = entry.expect("directory entry").path();
            if path.extension().is_some_and(|extension| extension == "rs") {
                let source = std::fs::read_to_string(&path).unwrap_or_else(|error| panic!("read {}: {error}", path.display()));
                for call in RUNTIME_CALLS {
                    assert!(
                        !source.contains(call),
                        "{} calls {call}; the shared runtime in asr-core owns it",
                        path.display()
                    );
                }
            }
        }
    }
}
