//! The shared-infrastructure boundary: the ASR family crates keep only their
//! encoder, head and metadata reader, and take the rest from `asr-core`. A
//! private copy of the runtime, mel frontend, tokenizer, sentence splitter or
//! graph primitives is the duplication the core was created to end.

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
const FAMILY_CRATES: [&str; 2] = ["parakeet-rs", "nemotron-rs"];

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
fn every_family_crate_depends_on_the_core() {
    for name in FAMILY_CRATES {
        let manifest = std::fs::read_to_string(crate_dir(name).join("Cargo.toml")).expect("read the manifest");
        assert!(
            manifest.contains("asr-core = { path = \"../asr-core\" }"),
            "{name} must depend on asr-core"
        );
    }
}
