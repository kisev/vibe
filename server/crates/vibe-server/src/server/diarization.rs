//! Speaker diarization in the server process: Nemotron-3-Diarization runs on
//! the same prebuilt GGML runtime as the ASR families, with no sidecar.

use std::path::Path;

/// The Nemotron-3-Diarization GGUF architecture, the one diarization model.
const DIARIZATION_ARCHITECTURE: &str = "nemotron3_diar";

#[derive(Debug, Clone)]
pub struct Segment {
    pub start: f64,
    pub end: f64,
    pub speaker_id: usize,
}

/// Diarizes a Nemotron-3-Diarization export in-process. Any other
/// diarization architecture is retired with the C++ engine that hosted it and
/// yields no speakers, with a warning that names it.
///
/// The server's speaker ids are one-based along the whole path: the
/// diarization engine's ids below, the planner's chunk speaker sets, and the
/// transcript's `speaker` fields all use 1 for the first speaker, and 0 means
/// "unattributed". `format::speaker_label` prints the id unchanged.
pub fn diarize(model_path: &str, samples: &[f32]) -> Vec<Segment> {
    let result = run(model_path, samples);
    match result {
        Ok(segments) => segments,
        Err(err) => {
            tracing::warn!("diarization failed, skipping speakers: {err:#}");
            Vec::new()
        }
    }
}

fn run(model_path: &str, samples: &[f32]) -> anyhow::Result<Vec<Segment>> {
    let architecture = crate::engine::gguf_architecture(model_path);
    if architecture.as_deref() != Some(DIARIZATION_ARCHITECTURE) {
        anyhow::bail!(
            "unsupported diarization architecture {}; the catalog publishes Nemotron-3-Diarization",
            architecture.as_deref().unwrap_or("unknown")
        );
    }
    let mut diarizer = nemotron_diarize_rs::Diarizer::new(Path::new(model_path))?;
    let expected_rate = diarizer.sample_rate();
    if expected_rate != 16_000 {
        anyhow::bail!("the diarization model expects {expected_rate} Hz audio; the server decodes 16 kHz");
    }
    // The engine numbers its turns from zero; the server's contract is
    // one-based, so the first speaker is "Speaker 1" everywhere.
    Ok(diarizer
        .diarize_samples(samples)?
        .into_iter()
        .map(|segment| Segment {
            start: segment.start,
            end: segment.end,
            speaker_id: one_based(segment.speaker_id),
        })
        .collect())
}

/// The one-based id the rest of the server uses, from an engine that numbers
/// its turns from zero.
fn one_based(engine_id: usize) -> usize {
    engine_id + 1
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_retired_diarization_architecture_yields_no_speakers() {
        // Sortformer left with the C++ engine: a selection that still names it
        // warns and continues without speakers instead of failing the request.
        let dir = tempfile::tempdir().expect("tempdir");
        let sortformer = dir.path().join("sortformer.gguf");
        std::fs::write(&sortformer, gguf_header("sortformer")).expect("write");
        assert!(diarize(sortformer.to_str().expect("utf-8 path"), &[]).is_empty());

        let whisper = dir.path().join("whisper.gguf");
        std::fs::write(&whisper, gguf_header("whisper")).expect("write");
        assert!(diarize(whisper.to_str().expect("utf-8 path"), &[]).is_empty());
    }

    #[test]
    fn a_missing_model_skips_speakers_without_panicking() {
        let dir = tempfile::tempdir().expect("tempdir");
        let nemotron = dir.path().join("nemotron.gguf");
        std::fs::write(&nemotron, gguf_header("nemotron3_diar")).expect("write");
        assert!(diarize(nemotron.to_str().expect("utf-8 path"), &[]).is_empty());
    }

    #[test]
    fn two_native_speakers_keep_two_distinct_labels() {
        // The diarizer numbers its turns from 0. The planner sees ids 1 and 2
        // and the markdown labels print them unchanged, so speakers 0 and 1 are
        // never collapsed into one label.
        let speaker_ids = [0usize, 1].map(one_based);
        let labels: Vec<String> = speaker_ids
            .iter()
            .map(|id| crate::server::format::speaker_label(*id))
            .collect();
        assert_eq!(labels, ["Speaker 1", "Speaker 2"]);
    }

    /// Gated on a Nemotron-3-Diarization GGUF and a 16 kHz mono recording:
    /// the turns come back one-based and in order, in-process, with no helper.
    #[test]
    fn a_real_recording_diarizes_in_process() {
        let (Ok(model), Ok(audio_path)) = (
            std::env::var("NEMOTRON_DIARIZATION_MODEL"),
            std::env::var("DIARIZATION_AUDIO"),
        ) else {
            return;
        };
        let samples = read_wav(&audio_path);
        let segments = diarize(&model, &samples);
        assert!(!segments.is_empty(), "expected speaker turns");
        let speakers: std::collections::BTreeSet<usize> = segments.iter().map(|segment| segment.speaker_id).collect();
        assert!(speakers.len() >= 2, "a conversation has at least two speakers: {speakers:?}");
        assert_eq!(speakers.iter().copied().min(), Some(1), "ids are one-based");
        for pair in segments.windows(2) {
            assert!(pair[0].start <= pair[1].start, "turns are ordered by start");
        }
        for segment in &segments {
            assert!(segment.end > segment.start && segment.start >= 0.0, "{segment:?}");
        }
        eprintln!("diarized {} turns over {} speakers", segments.len(), speakers.len());
    }

    fn read_wav(path: &str) -> Vec<f32> {
        let mut reader = hound::WavReader::open(path).expect("open the recording");
        reader
            .samples::<i16>()
            .map(|sample| sample.expect("sample") as f32 / 32768.0)
            .collect()
    }

    /// A minimal GGUF container whose only metadata key is the architecture.
    fn gguf_header(architecture: &str) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(b"GGUF");
        out.extend_from_slice(&3u32.to_le_bytes()); // version
        out.extend_from_slice(&0u64.to_le_bytes()); // tensor count
        out.extend_from_slice(&1u64.to_le_bytes()); // kv count
        let key = b"general.architecture";
        out.extend_from_slice(&(key.len() as u64).to_le_bytes());
        out.extend_from_slice(key);
        out.extend_from_slice(&8u32.to_le_bytes()); // string
        out.extend_from_slice(&(architecture.len() as u64).to_le_bytes());
        out.extend_from_slice(architecture.as_bytes());
        out
    }
}
