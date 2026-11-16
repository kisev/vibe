//! Speaker embeddings and excerpts for the diarized turns of one recording.
//!
//! One embedding per speaker: the longest speech runs are visited in
//! descending duration until the audio budget is spent, each cropped to a
//! window, embedded by TitaNet, and the window vectors averaged and
//! re-normalized. The longest run (capped at the window) is also written as a
//! PCM16 excerpt so the user can identify the voice by ear.

use std::collections::BTreeMap;
use std::path::Path;

use serde::{Deserialize, Serialize};
use titanet_rs::Embedder;

use crate::wav;

const SAMPLE_RATE: usize = 16_000;
/// Runs below this are too short to carry a stable voice print.
const MIN_RUN_SECONDS: f64 = 0.5;
/// Longest contiguous window embedded or played back for one speaker.
const MAX_WINDOW_SECONDS: f64 = 15.0;
/// Total audio per speaker across windows.
const BUDGET_SECONDS: f64 = 30.0;

#[derive(Debug, Deserialize)]
struct Turn {
    start: f64,
    end: f64,
    speaker: u16,
}

#[derive(Debug, Serialize)]
struct SpeakerEmbedding {
    speaker: u16,
    embedding: Vec<f32>,
    excerpt: Option<String>,
}

pub fn run(
    model_path: &std::ffi::OsStr,
    wav_path: &std::ffi::OsStr,
    segments_path: &std::ffi::OsStr,
    excerpt_dir: &std::ffi::OsStr,
) -> anyhow::Result<()> {
    let samples = wav::read_wav(Path::new(wav_path))?;
    let turns: Vec<Turn> = serde_json::from_slice(&std::fs::read(Path::new(segments_path))?)?;
    let excerpt_dir = Path::new(excerpt_dir);
    std::fs::create_dir_all(excerpt_dir)?;

    let mut by_speaker: BTreeMap<u16, Vec<Turn>> = BTreeMap::new();
    for turn in turns {
        by_speaker.entry(turn.speaker).or_default().push(turn);
    }

    // One model load serves every speaker in the recording.
    let mut embedder = Embedder::new(Path::new(model_path))?;
    anyhow::ensure!(
        embedder.sample_rate() as usize == SAMPLE_RATE,
        "the embedding model expects {} Hz audio, the server decodes 16 kHz",
        embedder.sample_rate()
    );

    let mut results = Vec::new();
    for (speaker, speaker_turns) in by_speaker {
        let mut vectors = Vec::new();
        let mut excerpt: Option<String> = None;
        for (start, end) in windows(&speaker_turns) {
            let start = (start.max(0.0) * SAMPLE_RATE as f64) as usize;
            let end = ((end * SAMPLE_RATE as f64) as usize).min(samples.len());
            if end <= start {
                continue;
            }
            vectors.push(embedder.embed_samples(&samples[start..end])?);
            if excerpt.is_none() {
                let path = excerpt_dir.join(format!("excerpt-{speaker}.wav"));
                wav::write_wav(&path, &samples[start..end])?;
                excerpt = Some(path.to_string_lossy().into_owned());
            }
        }

        let Some(mut embedding) = average(&vectors) else {
            continue;
        };
        let norm = embedding.iter().map(|value| value * value).sum::<f32>().sqrt();
        if norm > 1e-12 {
            for value in &mut embedding {
                *value /= norm;
            }
        }
        results.push(SpeakerEmbedding {
            speaker,
            embedding,
            excerpt,
        });
    }

    println!("{}", serde_json::to_string(&results)?);
    Ok(())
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

#[cfg(test)]
mod tests {
    use super::*;

    fn turn(start: f64, end: f64) -> Turn {
        Turn { start, end, speaker: 1 }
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
}
