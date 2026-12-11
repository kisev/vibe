//! Speaker embeddings and excerpts for a diarized recording, in the server
//! process on the same prebuilt GGML runtime as the ASR families.
//!
//! One embedding per speaker: the longest speech runs are visited in
//! descending duration until the audio budget is spent, each cropped to a
//! window, embedded by TitaNet, and the window vectors averaged and
//! re-normalized. The longest run (capped at the window) is also written as a
//! PCM16 excerpt so the user can identify the voice by ear. Any failure — an
//! absent or corrupt model, a wrong sample rate — logs and yields nothing,
//! never fails the transcript.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use anyhow::Context as _;
use serde::Serialize;

use crate::server::diarization;

const SAMPLE_RATE: usize = 16_000;
/// Runs below this are too short to carry a stable voice print.
const MIN_RUN_SECONDS: f64 = 0.5;
/// Longest contiguous window embedded or played back for one speaker.
const MAX_WINDOW_SECONDS: f64 = 15.0;
/// Total audio per speaker across windows.
const BUDGET_SECONDS: f64 = 30.0;

/// What the diarized pass produces: one vector and one excerpt path per
/// one-based speaker id. Empty when voice memory is not requested or unavailable.
#[derive(Debug, Default, Clone, Serialize)]
pub struct SpeakerAudio {
    pub embeddings: BTreeMap<u16, Vec<f32>>,
    pub excerpts: BTreeMap<u16, String>,
}

#[derive(Debug, Clone, Copy)]
struct Turn {
    start: f64,
    end: f64,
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
    let mut by_speaker: BTreeMap<u16, Vec<Turn>> = BTreeMap::new();
    for turn in turns {
        // Speaker 0 is the server's "unattributed" marker, not a person.
        let Some(speaker) = u16::try_from(turn.speaker_id).ok().filter(|id| *id > 0) else {
            continue;
        };
        by_speaker.entry(speaker).or_default().push(Turn {
            start: turn.start,
            end: turn.end,
        });
    }
    let mut audio = SpeakerAudio::default();
    if by_speaker.is_empty() {
        return Ok(audio);
    }

    // One model load serves every speaker in the recording.
    let mut embedder = titanet_rs::Embedder::new(Path::new(model_path)).context("embedding model load failed")?;
    anyhow::ensure!(
        embedder.sample_rate() as usize == SAMPLE_RATE,
        "the embedding model expects {} Hz audio, the server decodes 16 kHz",
        embedder.sample_rate()
    );
    std::fs::create_dir_all(excerpt_dir)?;

    for (speaker, speaker_turns) in by_speaker {
        let mut vectors = Vec::new();
        for (start, end) in windows(&speaker_turns) {
            let start = (start.max(0.0) * SAMPLE_RATE as f64) as usize;
            let end = ((end * SAMPLE_RATE as f64) as usize).min(samples.len());
            if end <= start {
                continue;
            }
            // One unembeddable window (a clipped tail leaves too few mel
            // frames) must not discard the speakers already embedded, and the
            // excerpt of a speaker with no embedding would contradict its
            // missing entry in `embeddings`.
            let vector = match embedder.embed_samples(&samples[start..end]) {
                Ok(vector) => vector,
                Err(error) => {
                    tracing::warn!(speaker, "skipping an unembeddable window: {error:#}");
                    continue;
                }
            };
            vectors.push(vector);
            // The first window is the longest run: it is the excerpt.
            if let std::collections::btree_map::Entry::Vacant(entry) = audio.excerpts.entry(speaker) {
                let path = excerpt_dir.join(format!("excerpt-{speaker}.wav"));
                write_excerpt(&path, &samples[start..end])?;
                entry.insert(path.to_string_lossy().into_owned());
            }
        }
        let Some(mut embedding) = average(&vectors) else {
            if audio.excerpts.remove(&speaker).is_some() {
                tracing::warn!(speaker, "no usable embedding for a speaker; dropping its excerpt");
            }
            continue;
        };
        let norm = embedding.iter().map(|value| value * value).sum::<f32>().sqrt();
        if norm > 1e-12 {
            for value in &mut embedding {
                *value /= norm;
            }
        }
        audio.embeddings.insert(speaker, embedding);
    }
    Ok(audio)
}

/// The windows to embed, longest run first: runs shorter than the minimum are
/// skipped, each window is capped, and the total is bounded by the budget. The
/// first window is also the excerpt.
fn windows(turns: &[Turn]) -> Vec<(f64, f64)> {
    let mut turns = turns.iter().collect::<Vec<_>>();
    turns.retain(|turn| turn.end - turn.start >= MIN_RUN_SECONDS);
    turns.sort_by(|a, b| (b.end - b.start).total_cmp(&(a.end - a.start)));
    let mut budget = BUDGET_SECONDS;
    let mut windows = Vec::new();
    for turn in turns {
        if budget <= 0.0 {
            break;
        }
        let window = (turn.end - turn.start).min(MAX_WINDOW_SECONDS).min(budget);
        if window < MIN_RUN_SECONDS {
            continue;
        }
        let start = turn.start.max(0.0);
        windows.push((start, start + window));
        budget -= window;
    }
    windows
}

fn average(vectors: &[Vec<f32>]) -> Option<Vec<f32>> {
    let first = vectors.first()?;
    let mut sum = vec![0.0f32; first.len()];
    for vector in vectors {
        if vector.len() != sum.len() {
            return None;
        }
        for (total, value) in sum.iter_mut().zip(vector) {
            *total += value;
        }
    }
    let count = vectors.len() as f32;
    for value in &mut sum {
        *value /= count;
    }
    Some(sum)
}

/// Mono 16 kHz PCM16, the format every browser audio element decodes.
fn write_excerpt(path: &Path, samples: &[f32]) -> anyhow::Result<()> {
    let spec = hound::WavSpec {
        channels: 1,
        sample_rate: 16_000,
        bits_per_sample: 16,
        sample_format: hound::SampleFormat::Int,
    };
    let mut writer = hound::WavWriter::create(path, spec)?;
    for &sample in samples {
        let scaled = (sample.clamp(-1.0, 1.0) * 32_767.0).round() as i16;
        writer.write_sample(scaled)?;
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

    use std::collections::HashMap;

    fn turn(start: f64, end: f64) -> Turn {
        Turn { start, end }
    }

    #[test]
    fn a_missing_model_skips_embeddings_without_failing() {
        let dir = tempfile::tempdir().expect("tempdir");
        let audio = embed_speakers(
            "/nonexistent/embedding.gguf",
            &[0.0; 1600],
            &[diarization::Segment {
                start: 0.0,
                end: 1.0,
                speaker_id: 1,
            }],
            dir.path(),
        );
        assert!(audio.embeddings.is_empty() && audio.excerpts.is_empty());
    }

    #[test]
    fn unattributed_turns_are_not_embedded() {
        let dir = tempfile::tempdir().expect("tempdir");
        let audio = embed_speakers(
            "/nonexistent/embedding.gguf",
            &[0.0; 1600],
            &[diarization::Segment {
                start: 0.0,
                end: 1.0,
                speaker_id: 0,
            }],
            dir.path(),
        );
        assert!(audio.embeddings.is_empty() && audio.excerpts.is_empty());
    }

    /// Gated on a TitaNet GGUF, a Nemotron-3-Diarization GGUF and a 16 kHz mono
    /// recording: every diarized speaker gets a unit-length embedding and an
    /// excerpt, in-process, with no helper.
    #[test]
    fn a_real_recording_embeds_every_speaker_in_process() {
        let (Ok(embedding), Ok(diarization_model), Ok(audio_path)) = (
            std::env::var("TITANET_MODEL"),
            std::env::var("NEMOTRON_DIARIZATION_MODEL"),
            std::env::var("DIARIZATION_AUDIO"),
        ) else {
            return;
        };
        let samples = read_wav(&audio_path);
        let turns = diarization::diarize(&diarization_model, &samples);
        assert!(!turns.is_empty(), "the recording must diarize first");
        let dir = tempfile::tempdir().expect("tempdir");
        let audio = embed_speakers(&embedding, &samples, &turns, dir.path());
        assert!(!audio.embeddings.is_empty(), "expected speaker embeddings");
        for (speaker, vector) in &audio.embeddings {
            let norm = vector.iter().map(|value| value * value).sum::<f32>().sqrt();
            assert!(
                (norm - 1.0).abs() < 1e-3,
                "speaker {speaker} embedding is not unit length: {norm}"
            );
            let excerpt = audio.excerpts.get(speaker).expect("every embedded speaker has an excerpt");
            let reader = hound::WavReader::open(excerpt).expect("open the excerpt");
            assert_eq!(reader.spec().sample_rate, 16_000);
            assert_eq!(reader.spec().channels, 1);
            assert_eq!(reader.spec().bits_per_sample, 16);
        }
        eprintln!(
            "embedded {} speakers of dim {}",
            audio.embeddings.len(),
            audio.embeddings.values().next().map(Vec::len).unwrap_or(0)
        );
    }

    /// Gated like the test above: the embeddings tell the recording's speakers
    /// apart. Every diarized turn of at least a second is embedded on its own;
    /// two turns of one speaker are closer to each other than any turn is to
    /// another speaker's — the property voice profiles and auto-naming rely on.
    #[test]
    fn the_embeddings_of_one_speaker_are_closer_to_each_other() {
        let (Ok(embedding), Ok(diarization_model), Ok(audio_path)) = (
            std::env::var("TITANET_MODEL"),
            std::env::var("NEMOTRON_DIARIZATION_MODEL"),
            std::env::var("DIARIZATION_AUDIO"),
        ) else {
            return;
        };
        let samples = read_wav(&audio_path);
        let turns = diarization::diarize(&diarization_model, &samples);
        let mut embedder = titanet_rs::Embedder::new(&embedding).expect("load the embedding model");
        let mut per_speaker: HashMap<usize, Vec<Vec<f32>>> = HashMap::new();
        for turn in turns.iter().filter(|turn| turn.end - turn.start >= 1.0) {
            let start = (turn.start * 16_000.0) as usize;
            let end = (turn.end * 16_000.0) as usize;
            let vector = embedder.embed_samples(&samples[start..end]).expect("embed the turn");
            per_speaker.entry(turn.speaker_id).or_default().push(vector);
        }
        // Both vectors are unit length, so the dot product is the cosine.
        let cosine = |a: &[f32], b: &[f32]| a.iter().zip(b).map(|(x, y)| x * y).sum::<f32>();
        let speakers: Vec<&Vec<Vec<f32>>> = per_speaker.values().collect();
        let (mut within, mut between) = (Vec::new(), Vec::new());
        for (index, turns) in speakers.iter().enumerate() {
            for a in 0..turns.len() {
                for b in a + 1..turns.len() {
                    within.push(cosine(&turns[a], &turns[b]));
                }
            }
            for other in &speakers[index + 1..] {
                for mine in turns.iter() {
                    for theirs in other.iter() {
                        between.push(cosine(mine, theirs));
                    }
                }
            }
        }
        assert!(
            within.len() >= 2 && !between.is_empty(),
            "the recording needs speakers with several turns"
        );
        let mean = |values: &[f32]| values.iter().sum::<f32>() / values.len() as f32;
        let min_within = within.iter().copied().fold(f32::INFINITY, f32::min);
        let max_between = between.iter().copied().fold(f32::NEG_INFINITY, f32::max);
        eprintln!(
            "speaker check over {} speakers: within-speaker cosine min {min_within:.3} mean {:.3}, between-speaker max {max_between:.3} mean {:.3}",
            speakers.len(),
            mean(&within),
            mean(&between)
        );
        assert!(min_within > max_between, "two turns of one speaker score {min_within:.3} at the least, two turns of different speakers {max_between:.3} at the most");
    }

    fn read_wav(path: &str) -> Vec<f32> {
        let mut reader = hound::WavReader::open(path).expect("open the recording");
        reader
            .samples::<i16>()
            .map(|sample| sample.expect("sample") as f32 / 32768.0)
            .collect()
    }

    #[test]
    fn a_run_below_the_minimum_yields_no_window() {
        assert!(windows(&[turn(0.0, 0.4)]).is_empty());
    }

    #[test]
    fn a_long_run_is_capped_at_the_window() {
        let selected = windows(&[turn(2.0, 42.0)]);
        assert_eq!(selected.len(), 1);
        assert_eq!(selected[0], (2.0, 2.0 + MAX_WINDOW_SECONDS));
    }

    #[test]
    fn the_budget_bounds_the_total_audio() {
        let selected = windows(&[turn(0.0, 20.0), turn(30.0, 50.0)]);
        assert_eq!(selected.len(), 2);
        let total: f64 = selected.iter().map(|(start, end)| end - start).sum();
        assert!((total - BUDGET_SECONDS).abs() < 1e-9, "total {total}");
    }

    #[test]
    fn the_longest_run_is_selected_first() {
        let selected = windows(&[turn(0.0, 1.0), turn(5.0, 12.0)]);
        assert_eq!(selected[0], (5.0, 12.0));
    }

    #[test]
    fn averaged_vectors_are_unit_length() {
        let vectors = vec![vec![1.0, 0.0], vec![0.0, 1.0]];
        let mean = average(&vectors).expect("two vectors");
        let norm = mean.iter().map(|value| value * value).sum::<f32>().sqrt();
        assert!((norm - (0.5f32).sqrt()).abs() < 1e-6);
        assert!(average(&[]).is_none());
        assert!(average(&[vec![1.0], vec![1.0, 2.0]]).is_none());
    }
}
