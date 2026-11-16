//! Speaker embeddings and excerpts for a diarized recording.
//!
//! The native engine lives in the `vibe-diarize-native` helper (the two GGML
//! builds cannot share a binary): the server hands it the decoded audio and the
//! diarized turns, and gets back one L2-normalized embedding per speaker plus
//! the path of a short excerpt. Any failure — an absent or corrupt model, a
//! helper that dies — logs and yields nothing, never fails the transcript.

use std::collections::BTreeMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

use anyhow::Context as _;
use serde::{Deserialize, Serialize};

use crate::server::diarization;

/// A long CPU meeting can spend a while embedding every speaker; the deadline
/// only breaks a hung helper, not normal work.
const HELPER_TIMEOUT: Duration = Duration::from_secs(600);

/// What the diarized pass produces: one vector and one excerpt path per
/// one-based speaker id. Empty when voice memory is not requested or unavailable.
#[derive(Debug, Default, Clone, Serialize)]
pub struct SpeakerAudio {
    pub embeddings: BTreeMap<u16, Vec<f32>>,
    pub excerpts: BTreeMap<u16, String>,
}

#[derive(Debug, Deserialize)]
struct HelperSpeaker {
    speaker: u16,
    embedding: Vec<f32>,
    #[serde(default)]
    excerpt: Option<String>,
}

/// Embeds every usable speaker, writing excerpts into `excerpt_dir`.
pub fn embed_speakers(model_path: &str, samples: &[f32], turns: &[diarization::Segment], excerpt_dir: &Path) -> SpeakerAudio {
    match run(model_path, samples, turns, excerpt_dir) {
        Ok(audio) => {
            tracing::info!(
                speakers = audio.embeddings.len(),
                excerpts = audio.excerpts.len(),
                "speaker embeddings done"
            );
            audio
        }
        Err(err) => {
            tracing::warn!("speaker embeddings skipped: {err:#}");
            SpeakerAudio::default()
        }
    }
}

fn run(model_path: &str, samples: &[f32], turns: &[diarization::Segment], excerpt_dir: &Path) -> anyhow::Result<SpeakerAudio> {
    let segments = turns
        .iter()
        .filter_map(|turn| {
            let speaker = u16::try_from(turn.speaker_id).ok().filter(|id| *id > 0)?;
            Some(serde_json::json!({
                "start": turn.start,
                "end": turn.end,
                "speaker": speaker,
            }))
        })
        .collect::<Vec<_>>();
    if segments.is_empty() {
        return Ok(SpeakerAudio::default());
    }

    let helper = diarization::helper_path()?;
    let wav = tempfile::NamedTempFile::new()?;
    write_wav(wav.path(), samples)?;
    let segments_file = tempfile::NamedTempFile::new()?;
    std::fs::write(segments_file.path(), serde_json::to_vec(&segments)?)?;
    std::fs::create_dir_all(excerpt_dir)?;

    let mut child = Command::new(&helper)
        .arg("--embed")
        .arg(model_path)
        .arg(wav.path())
        .arg(segments_file.path())
        .arg(excerpt_dir)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .with_context(|| format!("running {} failed", helper.display()))?;
    let stdout = drain(child.stdout.take().context("helper stdout is unavailable")?);
    let stderr = drain(child.stderr.take().context("helper stderr is unavailable")?);
    let status = diarization::wait_with_deadline(&mut child, HELPER_TIMEOUT)
        .with_context(|| format!("running {} failed", helper.display()))?;
    let stdout = stdout.join().unwrap_or_default();
    let stderr = stderr.join().unwrap_or_default();
    if !status.success() {
        anyhow::bail!(
            "vibe-diarize-native --embed exited {}: {}",
            status,
            String::from_utf8_lossy(&stderr).trim()
        );
    }

    let speakers: Vec<HelperSpeaker> = serde_json::from_slice(&stdout).context("helper output")?;
    let mut audio = SpeakerAudio::default();
    for speaker in speakers {
        if speaker.embedding.is_empty() {
            continue;
        }
        audio.embeddings.insert(speaker.speaker, speaker.embedding);
        if let Some(excerpt) = speaker.excerpt {
            audio.excerpts.insert(speaker.speaker, excerpt);
        }
    }
    Ok(audio)
}

/// Read one of the helper's pipes to the end on a thread of its own.
fn drain(mut reader: impl Read + Send + 'static) -> std::thread::JoinHandle<Vec<u8>> {
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = reader.read_to_end(&mut bytes);
        bytes
    })
}

fn write_wav(path: &Path, samples: &[f32]) -> anyhow::Result<()> {
    let spec = hound::WavSpec {
        channels: 1,
        sample_rate: 16_000,
        bits_per_sample: 32,
        sample_format: hound::SampleFormat::Float,
    };
    let mut writer = hound::WavWriter::create(path, spec)?;
    for sample in samples {
        writer.write_sample(*sample)?;
    }
    writer.finalize()?;
    Ok(())
}

/// The excerpt paths are absolute; a client that wants them cleaned passes the
/// directory it manages (the desktop's temp folder).
pub fn default_excerpt_dir() -> PathBuf {
    std::env::temp_dir().join("vibe-excerpts")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn turn(start: f64, end: f64, speaker_id: usize) -> diarization::Segment {
        diarization::Segment { start, end, speaker_id }
    }

    #[test]
    fn a_missing_helper_or_model_skips_embeddings_without_failing() {
        // The helper does not sit beside the test binary, which is the
        // packaging-failure path; it must return nothing, never panic.
        let dir = tempfile::tempdir().expect("tempdir");
        let audio = embed_speakers("/nonexistent/embedding.gguf", &[0.0; 1600], &[turn(0.0, 1.0, 1)], dir.path());
        assert!(audio.embeddings.is_empty() && audio.excerpts.is_empty());
    }

    #[test]
    fn unattributed_turns_are_not_sent_to_the_helper() {
        let dir = tempfile::tempdir().expect("tempdir");
        let audio = embed_speakers("/nonexistent/embedding.gguf", &[0.0; 1600], &[turn(0.0, 1.0, 0)], dir.path());
        assert!(audio.embeddings.is_empty() && audio.excerpts.is_empty());
    }
}
