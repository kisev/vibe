//! The generation gate on metadata-only GGUF fixtures: what a GigaAM file
//! declares, and what it is refused by. `GIGAAM_V3_MODEL` names a published v3
//! file for the same check against the real export.

use std::path::Path;

use gigaam_rs::{Error, LoadOptions, Model};

use fixture::Value;

/// Minimal GGUF v3 writer for metadata-only fixtures (no tensors).
mod fixture {
    use std::path::PathBuf;

    pub enum Value {
        U32(u32),
        Str(&'static str),
    }

    fn push_string(out: &mut Vec<u8>, value: &str) {
        out.extend_from_slice(&(value.len() as u64).to_le_bytes());
        out.extend_from_slice(value.as_bytes());
    }

    pub fn path(name: &str) -> std::io::Result<PathBuf> {
        let directory = std::env::temp_dir().join("gigaam-rs-fixtures");
        std::fs::create_dir_all(&directory)?;
        Ok(directory.join(name))
    }

    pub fn write(name: &str, entries: &[(&str, Value)]) -> std::io::Result<PathBuf> {
        let path = path(name)?;
        let mut out = Vec::new();
        out.extend_from_slice(b"GGUF\x03\x00\x00\x00");
        out.extend_from_slice(&0u64.to_le_bytes()); // tensor count
        out.extend_from_slice(&(entries.len() as u64).to_le_bytes());
        for (key, value) in entries {
            push_string(&mut out, key);
            match value {
                Value::U32(value) => {
                    out.extend_from_slice(&4u32.to_le_bytes());
                    out.extend_from_slice(&value.to_le_bytes());
                }
                Value::Str(value) => {
                    out.extend_from_slice(&8u32.to_le_bytes());
                    push_string(&mut out, value);
                }
            }
        }
        std::fs::write(&path, out)?;
        Ok(path)
    }

    /// What the published v3 export declares itself by.
    pub fn v3() -> Vec<(&'static str, Value)> {
        vec![
            ("general.architecture", Value::Str("gigaam")),
            ("general.version", Value::Str("v3")),
            ("stt.variant", Value::Str("gigaam-v3-rnnt")),
        ]
    }
}

/// The error `result` must carry: a load that succeeds is a test failure.
fn refused<T>(result: gigaam_rs::Result<T>) -> Error {
    match result {
        Ok(_) => panic!("the file must not load"),
        Err(error) => error,
    }
}

fn assert_v3(error: &Error) {
    assert!(
        matches!(error, Error::UnsupportedGeneration { generation } if generation == "v3"),
        "{error:?}"
    );
    assert_eq!(error.to_string(), "GigaAM v3 is a retired generation; use GigaAM v4");
}

#[test]
fn a_v3_file_is_refused_by_name_through_every_entry_point() {
    let path = fixture::write("v3.gguf", &fixture::v3()).expect("write the fixture");
    let errors = [
        refused(Model::load(&path)),
        refused(Model::load_with(&path, LoadOptions::cpu())),
        refused(Model::metadata(&path)),
    ];
    for error in &errors {
        assert_v3(error);
    }
    std::fs::remove_file(&path).ok();
}

/// A published v3 export, when `GIGAAM_V3_MODEL` names one: the real file is
/// refused exactly like the fixture, by the generation it declares.
#[test]
fn a_published_v3_file_is_refused_by_name() {
    let Some(path) = std::env::var_os("GIGAAM_V3_MODEL") else {
        eprintln!("skipping: GIGAAM_V3_MODEL is not set");
        return;
    };
    let shown = Path::new(&path).display().to_string();
    let error = refused(Model::load(&path));
    eprintln!("{shown}: {error}");
    assert_v3(&error);
    assert_v3(&refused(Model::metadata(&path)));
}

#[test]
fn a_file_without_a_version_names_its_variant() {
    let path = fixture::write(
        "variant-only.gguf",
        &[
            ("general.architecture", Value::Str("gigaam")),
            ("stt.variant", Value::Str("gigaam-v3-ctc")),
        ],
    )
    .expect("write the fixture");
    assert!(matches!(
        refused(Model::load(&path)),
        Error::UnsupportedGeneration { generation } if generation == "v3-ctc"
    ));
    std::fs::remove_file(&path).ok();
}

/// The version key is read as a string, as the exports write it. libgguf
/// aborts the process when a typed getter meets another type, so a numeric
/// version must name nothing here, not crash: the file is still refused, by
/// its variant.
#[test]
fn a_numeric_version_key_names_nothing() {
    let path = fixture::write(
        "numeric-version.gguf",
        &[
            ("general.architecture", Value::Str("gigaam")),
            ("general.version", Value::U32(3)),
            ("stt.variant", Value::Str("gigaam-v3-rnnt")),
        ],
    )
    .expect("write the fixture");
    assert!(matches!(
        refused(Model::load(&path)),
        Error::UnsupportedGeneration { generation } if generation == "v3-rnnt"
    ));
    std::fs::remove_file(&path).ok();
}

/// The same abort, on the one key that must be a string: an architecture of
/// another type is the core's named metadata error.
#[test]
fn an_architecture_that_is_not_a_string_is_the_core_s_error() {
    let path =
        fixture::write("numeric-architecture.gguf", &[("general.architecture", Value::U32(8))]).expect("write the fixture");
    for error in [refused(Model::load(&path)), refused(Model::metadata(&path))] {
        assert!(matches!(error, Error::Core(_)), "{error:?}");
        assert!(error.to_string().contains("general.architecture"), "{error}");
    }
    std::fs::remove_file(&path).ok();
}

#[test]
fn an_unversioned_file_is_still_refused() {
    let path =
        fixture::write("architecture-only.gguf", &[("general.architecture", Value::Str("gigaam"))]).expect("write the fixture");
    assert!(matches!(
        refused(Model::load(&path)),
        Error::UnsupportedGeneration { generation } if generation == "unversioned"
    ));
    std::fs::remove_file(&path).ok();
}

#[test]
fn another_architecture_is_refused_by_name() {
    let path = fixture::write("whisper.gguf", &[("general.architecture", Value::Str("whisper"))]).expect("write the fixture");
    for error in [refused(Model::load(&path)), refused(Model::metadata(&path))] {
        assert!(
            matches!(&error, Error::UnsupportedArchitecture(architecture) if architecture == "whisper"),
            "{error:?}"
        );
    }
    std::fs::remove_file(&path).ok();
}

#[test]
fn a_file_without_an_architecture_is_the_core_s_error() {
    let path = fixture::write("no-architecture.gguf", &[("general.name", Value::Str("nothing"))]).expect("write the fixture");
    for error in [refused(Model::load(&path)), refused(Model::metadata(&path))] {
        assert!(matches!(error, Error::Core(_)), "{error:?}");
        assert!(error.to_string().contains("general.architecture"), "{error}");
    }
    std::fs::remove_file(&path).ok();
}

#[test]
fn a_truncated_file_fails_without_aborting() {
    let path = fixture::path("truncated.gguf").expect("the fixture path");
    std::fs::write(&path, b"GGUF\x03\x00\x00\x00not-a-real-tensor-table").expect("write the fixture");
    for error in [refused(Model::load(&path)), refused(Model::metadata(&path))] {
        assert!(matches!(error, Error::Core(_)), "{error:?}");
    }
    std::fs::remove_file(&path).ok();
}

#[test]
fn a_missing_file_is_the_core_s_load_error() {
    let error = refused(Model::load(fixture::path("missing.gguf").expect("the fixture path")));
    assert!(matches!(error, Error::Core(_)), "{error:?}");
}
