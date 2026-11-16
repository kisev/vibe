use std::collections::BTreeMap;

use crate::engine::{Segment, TranscribeResult};
use serde::Serialize;

use crate::server::diarization;
use crate::server::embedding::SpeakerAudio;

pub fn cs_to_seconds(cs: i64) -> f64 {
    cs as f64 / 100.0
}

fn cs_to_srt_time(cs: i64) -> String {
    let mut ms = cs * 10;
    let mut s = ms / 1000;
    ms %= 1000;
    let mut m = s / 60;
    s %= 60;
    let h = m / 60;
    m %= 60;
    format!("{h:02}:{m:02}:{s:02},{ms:03}")
}

pub(crate) fn cs_to_vtt_time(cs: i64) -> String {
    cs_to_srt_time(cs).replace(',', ".")
}

pub fn format_srt(segments: &[Segment]) -> String {
    let mut out = String::new();
    for (index, segment) in segments.iter().enumerate() {
        if index > 0 {
            out.push('\n');
        }
        out.push_str(&format!(
            "{}\n{} --> {}\n{}\n",
            index + 1,
            cs_to_srt_time(segment.start),
            cs_to_srt_time(segment.end),
            segment.text.trim()
        ));
    }
    out
}

pub fn format_vtt(segments: &[Segment]) -> String {
    let mut out = String::from("WEBVTT\n\n");
    for (index, segment) in segments.iter().enumerate() {
        if index > 0 {
            out.push('\n');
        }
        out.push_str(&format!(
            "{} --> {}\n{}\n",
            cs_to_vtt_time(segment.start),
            cs_to_vtt_time(segment.end),
            segment.text.trim()
        ));
    }
    out
}

/// The markdown label for a speaker. Ids are one-based along the whole path
/// (see `diarization::diarize`), so the id is printed unchanged; 0 names an
/// unattributed stretch and never reaches this function.
pub(crate) fn speaker_label(speaker_id: usize) -> String {
    format!("Speaker {speaker_id}")
}

/// Markdown transcript with one timestamped block per segment run. Speaker
/// labels are included only when diarization produced one; a segment with word
/// timings is first split wherever the speaker changes (see `speakers`).
pub fn format_markdown(segments: &[Segment], diar_segments: &[diarization::Segment]) -> String {
    let mut out = String::from("# Transcript\n\n");
    for segment in segments {
        for run in crate::server::speakers::attribute(segment, diar_segments) {
            out.push_str("**[");
            out.push_str(&cs_to_vtt_time(run.start));
            out.push_str(" --> ");
            out.push_str(&cs_to_vtt_time(run.end));
            out.push(']');
            if let Some(speaker) = run.speaker {
                out.push(' ');
                out.push_str(&speaker_label(speaker));
            }
            out.push_str("**\n\n");
            out.push_str(run.text.trim());
            out.push_str("\n\n");
        }
    }
    out
}

/// The JSON document, carrying the chunk speaker sets when a plan produced them.
pub fn format_json(
    result: &TranscribeResult,
    diar_segments: &[diarization::Segment],
    plan: Option<&crate::plan::Plan>,
) -> String {
    serde_json::to_string_pretty(&build_verbose_json(result, diar_segments, plan)).unwrap_or_else(|_| "{}".into())
}

#[derive(Debug, Serialize, utoipa::ToSchema)]
pub struct VerboseJson {
    pub text: String,
    pub segments: Vec<VerboseSegment>,
    /// One L2-normalized embedding per one-based speaker id; present only when
    /// the request asked for voice memory and the model produced speakers.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speaker_embeddings: Option<BTreeMap<u16, Vec<f32>>>,
    /// Temporary PCM16 excerpt per one-based speaker id, for the speaker list's
    /// play button. The client owns their cleanup.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speaker_excerpts: Option<BTreeMap<u16, String>>,
}

#[derive(Debug, Serialize, utoipa::ToSchema)]
pub struct VerboseSegment {
    pub start: f64,
    pub end: f64,
    pub text: String,
    /// One-based speaker id, matching the planner's chunk speaker sets.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speaker: Option<usize>,
    /// Present only when the chunk plan supplied the speakers; a boundary chunk
    /// carries more than one id.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speakers: Option<Vec<u16>>,
    pub no_speech_prob: f32,
}

pub fn build_verbose_json(
    result: &TranscribeResult,
    diar_segments: &[diarization::Segment],
    plan: Option<&crate::plan::Plan>,
) -> VerboseJson {
    let mut segments = Vec::new();
    for segment in &result.segments {
        let planned = plan
            .and_then(|plan| planned_chunk(plan, cs_to_seconds(segment.start), cs_to_seconds(segment.end)))
            .filter(|chunk| !chunk.speakers.is_empty());
        // A segment with word timings splits into one row per speaker run;
        // the word-matched speaker is finer than the chunk's dominant id, so
        // it wins when both exist. Everything else keeps the chunk/overlap
        // attribution unchanged.
        let runs = crate::server::speakers::attribute(segment, diar_segments);
        let split = runs.len() > 1 || (!segment.words.is_empty() && !diar_segments.is_empty());
        for run in runs {
            let speaker = if split {
                run.speaker.or_else(|| {
                    planned
                        .and_then(|chunk| dominant_speaker(chunk, diar_segments))
                        .map(usize::from)
                })
            } else {
                planned.map_or_else(
                    || match_speaker(cs_to_seconds(run.start), cs_to_seconds(run.end), diar_segments),
                    |chunk| dominant_speaker(chunk, diar_segments).map(usize::from),
                )
            };
            segments.push(VerboseSegment {
                start: cs_to_seconds(run.start),
                end: cs_to_seconds(run.end),
                text: run.text,
                speaker,
                speakers: planned.map(|chunk| chunk.speakers.clone()),
                no_speech_prob: segment.no_speech_prob,
            });
        }
    }
    VerboseJson {
        text: result.text(),
        segments,
        speaker_embeddings: None,
        speaker_excerpts: None,
    }
}

/// The verbose document with the optional speaker embeddings and excerpts the
/// diarized pass produced. Absent when the request did not ask for voice memory.
pub fn build_verbose_json_with(
    result: &TranscribeResult,
    diar_segments: &[diarization::Segment],
    plan: Option<&crate::plan::Plan>,
    speaker_audio: &SpeakerAudio,
) -> VerboseJson {
    let mut json = build_verbose_json(result, diar_segments, plan);
    if !speaker_audio.embeddings.is_empty() {
        json.speaker_embeddings = Some(speaker_audio.embeddings.clone());
    }
    if !speaker_audio.excerpts.is_empty() {
        json.speaker_excerpts = Some(speaker_audio.excerpts.clone());
    }
    json
}

/// The planned chunk a segment belongs to: the one whose core holds its middle,
/// else the nearest one, so a segment that overhangs a boundary still reports
/// the speakers of the input it came from.
pub fn planned_chunk(plan: &crate::plan::Plan, start: f64, end: f64) -> Option<&crate::plan::Chunk> {
    let middle = (start + end) / 2.0;
    plan.chunks
        .iter()
        .find(|chunk| middle >= chunk.core_start && middle <= chunk.core_end)
        .or_else(|| {
            plan.chunks
                .iter()
                .min_by(|a, b| distance(a, middle).total_cmp(&distance(b, middle)))
        })
}

/// The chunk's most likely speaker: the id whose diarization turns cover the
/// most of its core. Ties and chunks with nothing to measure fall back to the
/// lowest id, so the singular field is always one of the reported set.
pub fn dominant_speaker(chunk: &crate::plan::Chunk, diarization: &[diarization::Segment]) -> Option<u16> {
    let mut covered: Vec<(u16, f64)> = Vec::new();
    for segment in diarization {
        let Ok(speaker) = u16::try_from(segment.speaker_id) else {
            continue;
        };
        if !chunk.speakers.contains(&speaker) {
            continue;
        }
        let overlap = segment.end.min(chunk.core_end) - segment.start.max(chunk.core_start);
        if overlap <= 0.0 {
            continue;
        }
        match covered.iter_mut().find(|(id, _)| *id == speaker) {
            Some((_, total)) => *total += overlap,
            None => covered.push((speaker, overlap)),
        }
    }
    let best = covered
        .into_iter()
        .max_by(|(left_id, left), (right_id, right)| left.total_cmp(right).then(right_id.cmp(left_id)));
    best.map_or_else(|| chunk.speakers.iter().copied().min(), |(id, _)| Some(id))
}

fn distance(chunk: &crate::plan::Chunk, point: f64) -> f64 {
    if point < chunk.core_start {
        chunk.core_start - point
    } else if point > chunk.core_end {
        point - chunk.core_end
    } else {
        0.0
    }
}

/// How far (seconds) a transcript segment may sit from the nearest speaker turn and
/// still be attributed to it. Diarization drops short, quiet utterances ("you know,")
/// that the recognizer kept, and a line with no speaker cannot be exported, renamed
/// or filtered like the others.
const NEAREST_TURN_TOLERANCE_SECS: f64 = 1.5;

pub fn match_speaker(start: f64, end: f64, diar_segments: &[diarization::Segment]) -> Option<usize> {
    let mut best_id = None;
    let mut best_overlap = 0.0;
    let mut nearest = None;
    let mut nearest_gap = f64::INFINITY;
    for segment in diar_segments {
        let overlap = segment.end.min(end) - segment.start.max(start);
        if overlap > best_overlap {
            best_overlap = overlap;
            best_id = Some(segment.speaker_id);
        }
        let gap = (segment.start - end).max(start - segment.end);
        if gap < nearest_gap {
            nearest_gap = gap;
            nearest = Some(segment.speaker_id);
        }
    }
    if best_id.is_some() {
        return best_id;
    }
    (nearest_gap <= NEAREST_TURN_TOLERANCE_SECS).then_some(nearest).flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn turn(start: f64, end: f64, speaker_id: usize) -> diarization::Segment {
        diarization::Segment { start, end, speaker_id }
    }

    #[test]
    fn markdown_labels_speakers_and_times() {
        let segments = [Segment {
            start: 100,
            end: 250,
            text: "привет".into(),
            no_speech_prob: 0.0,
            words: Vec::new(),
        }];
        let turns = [turn(0.5, 3.0, 1)];
        let markdown = format_markdown(&segments, &turns);
        assert!(markdown.contains("**[00:00:01.000 --> 00:00:02.500] Speaker 1**"));
        assert!(markdown.contains("привет"));
    }

    fn segment(start: i64, end: i64, text: &str) -> Segment {
        Segment {
            start,
            end,
            text: text.into(),
            no_speech_prob: 0.25,
            words: Vec::new(),
        }
    }

    fn result(segments: Vec<Segment>) -> TranscribeResult {
        TranscribeResult {
            segments,
            language: None,
        }
    }

    #[test]
    fn markdown_has_text_and_timestamps_without_diarization() {
        let markdown = format_markdown(&[segment(100, 250, "привет")], &[]);
        assert!(markdown.starts_with("# Transcript\n\n"));
        assert!(markdown.contains("**[00:00:01.000 --> 00:00:02.500]**"));
        assert!(markdown.contains("привет"));
        assert!(!markdown.contains("Speaker"));
    }

    #[test]
    fn markdown_with_empty_segments_is_just_the_heading() {
        assert_eq!(format_markdown(&[], &[]), "# Transcript\n\n");
    }

    #[test]
    fn markdown_carries_synthetic_speaker_labels() {
        let segments = [segment(100, 250, "привет"), segment(300, 400, "пока")];
        let turns = [turn(1.0, 2.5, 1), turn(3.0, 4.0, 2)];
        let markdown = format_markdown(&segments, &turns);
        assert!(markdown.contains("**[00:00:01.000 --> 00:00:02.500] Speaker 1**"));
        assert!(markdown.contains("**[00:00:03.000 --> 00:00:04.000] Speaker 2**"));
    }

    #[test]
    fn json_has_text_segments_and_timestamps_without_diarization() {
        let json = format_json(&result(vec![segment(100, 250, "привет")]), &[], None);
        let value: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(value["text"], "привет");
        let segments = value["segments"].as_array().unwrap();
        assert_eq!(segments.len(), 1);
        assert_eq!(segments[0]["start"], 1.0);
        assert_eq!(segments[0]["end"], 2.5);
        assert_eq!(segments[0]["text"], "привет");
        assert_eq!(segments[0]["no_speech_prob"], 0.25);
        assert!(segments[0].get("speaker").is_none());
    }

    #[test]
    fn json_carries_synthetic_speaker_labels() {
        let segments = [segment(100, 250, "привет"), segment(300, 400, "пока")];
        let turns = [turn(1.0, 2.5, 1), turn(3.0, 4.0, 2)];
        let json = format_json(&result(segments.to_vec()), &turns, None);
        let value: serde_json::Value = serde_json::from_str(&json).unwrap();
        let segments = value["segments"].as_array().unwrap();
        assert_eq!(segments[0]["speaker"], 1);
        assert_eq!(segments[1]["speaker"], 2);
    }

    #[test]
    fn json_with_empty_segments_is_an_empty_document() {
        let json = format_json(&result(vec![]), &[], None);
        let value: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(value["text"], "");
        assert_eq!(value["segments"].as_array().unwrap().len(), 0);
    }

    #[test]
    fn overlap_wins_over_proximity() {
        let turns = [turn(0.0, 10.0, 1), turn(10.0, 20.0, 2)];
        assert_eq!(match_speaker(9.0, 12.5, &turns), Some(2));
        assert_eq!(match_speaker(2.0, 4.0, &turns), Some(1));
    }

    #[test]
    fn a_line_in_a_gap_takes_the_nearest_turn() {
        let turns = [turn(0.0, 10.0, 1), turn(12.0, 20.0, 2)];
        assert_eq!(match_speaker(10.2, 10.8, &turns), Some(1));
        assert_eq!(match_speaker(11.4, 11.9, &turns), Some(2));
    }

    #[test]
    fn a_line_far_from_any_turn_stays_unassigned() {
        let turns = [turn(0.0, 10.0, 1)];
        assert_eq!(match_speaker(12.0, 13.0, &turns), None);
        assert_eq!(match_speaker(1.0, 2.0, &[]), None);
    }

    fn word(start: i64, end: i64, text: &str) -> crate::engine::Word {
        crate::engine::Word {
            start,
            end,
            text: text.to_owned(),
        }
    }

    #[test]
    fn markdown_splits_a_segment_where_the_speaker_changes() {
        let segments = [Segment {
            start: 0,
            end: 300,
            text: "привет пока".into(),
            no_speech_prob: 0.0,
            words: vec![word(0, 100, "привет "), word(100, 300, "пока ")],
        }];
        let turns = [turn(0.0, 1.0, 1), turn(1.0, 3.0, 2)];
        let markdown = format_markdown(&segments, &turns);
        assert!(markdown.contains("**[00:00:00.000 --> 00:00:01.000] Speaker 1**\n\nпривет"));
        assert!(markdown.contains("**[00:00:01.000 --> 00:00:03.000] Speaker 2**\n\nпока"));
    }

    #[test]
    fn verbose_json_splits_on_word_timings_too() {
        let segments = [Segment {
            start: 0,
            end: 300,
            text: "привет пока".into(),
            no_speech_prob: 0.1,
            words: vec![word(0, 100, "привет "), word(100, 300, "пока ")],
        }];
        let turns = [turn(0.0, 1.0, 1), turn(1.0, 3.0, 2)];
        let json = build_verbose_json(
            &TranscribeResult {
                segments: segments.to_vec(),
                language: None,
            },
            &turns,
            None,
        );
        assert_eq!(json.segments.len(), 2);
        assert_eq!(json.segments[0].text, "привет");
        assert_eq!(json.segments[0].speaker, Some(1));
        assert_eq!(json.segments[1].text, "пока");
        assert_eq!(json.segments[1].speaker, Some(2));
    }

    #[test]
    fn word_rows_without_diarization_change_nothing() {
        let segments = [Segment {
            start: 0,
            end: 200,
            text: "привет пока".into(),
            no_speech_prob: 0.0,
            words: vec![word(0, 100, "привет "), word(100, 200, "пока ")],
        }];
        let markdown = format_markdown(&segments, &[]);
        assert!(markdown.contains("**[00:00:00.000 --> 00:00:02.000]**"));
        assert!(!markdown.contains("Speaker"));
        let json = build_verbose_json(
            &TranscribeResult {
                segments: segments.to_vec(),
                language: None,
            },
            &[],
            None,
        );
        assert_eq!(json.segments.len(), 1);
        assert_eq!(json.segments[0].text, "привет пока");
        assert!(json.segments[0].speaker.is_none());
    }

    #[test]
    fn srt_writes_one_indexed_cue_per_segment() {
        let segments = [segment(100, 250, "привет"), segment(300, 400, "пока")];
        assert_eq!(
            format_srt(&segments),
            "1\n00:00:01,000 --> 00:00:02,500\nпривет\n\n2\n00:00:03,000 --> 00:00:04,000\nпока\n"
        );
    }

    #[test]
    fn vtt_writes_a_header_and_a_blank_line_between_cues() {
        let segments = [segment(100, 250, "привет"), segment(300, 400, "пока")];
        assert_eq!(
            format_vtt(&segments),
            "WEBVTT\n\n00:00:01.000 --> 00:00:02.500\nпривет\n\n00:00:03.000 --> 00:00:04.000\nпока\n"
        );
    }

    #[test]
    fn srt_uses_a_comma_and_vtt_a_dot_in_timestamps() {
        let segments = [segment(110, 370, "привет")];
        assert!(format_srt(&segments).contains("00:00:01,100 --> 00:00:03,700"));
        assert!(format_vtt(&segments).contains("00:00:01.100 --> 00:00:03.700"));
    }

    #[test]
    fn srt_with_empty_segments_is_an_empty_string() {
        assert_eq!(format_srt(&[]), "");
    }

    #[test]
    fn vtt_with_empty_segments_is_just_the_header() {
        assert_eq!(format_vtt(&[]), "WEBVTT\n\n");
    }
}

#[cfg(test)]
mod planner_tests {
    use super::*;
    use crate::plan::{Chunk, Plan};

    fn segment(start: i64, end: i64) -> Segment {
        Segment {
            start,
            end,
            text: "hello".to_string(),
            no_speech_prob: 0.0,
            words: Vec::new(),
        }
    }

    fn turn(start: f64, end: f64, speaker_id: usize) -> diarization::Segment {
        diarization::Segment { start, end, speaker_id }
    }

    fn plan() -> Plan {
        Plan {
            chunks: vec![
                Chunk {
                    input_start: 0.0,
                    input_end: 10.0,
                    core_start: 0.0,
                    core_end: 10.0,
                    speakers: vec![1],
                },
                Chunk {
                    input_start: 10.0,
                    input_end: 20.0,
                    core_start: 10.0,
                    core_end: 20.0,
                    speakers: vec![1, 2],
                },
            ],
            max_input_seconds: 25.0,
        }
    }

    fn result() -> TranscribeResult {
        TranscribeResult {
            segments: vec![segment(100, 200), segment(1500, 1900)],
            language: None,
        }
    }

    #[test]
    fn each_segment_carries_its_chunk_speakers() {
        let plan = plan();
        let result = result();
        let sets: Vec<_> = result
            .segments
            .iter()
            .map(|segment| {
                planned_chunk(&plan, cs_to_seconds(segment.start), cs_to_seconds(segment.end))
                    .map_or_else(Vec::new, |chunk| chunk.speakers.clone())
            })
            .collect();
        assert_eq!(sets, vec![vec![1], vec![1, 2]]);
    }

    #[test]
    fn verbose_json_reports_the_union_for_a_boundary_chunk() {
        let result = result();
        let json = build_verbose_json(&result, &[], Some(&plan()));
        assert_eq!(json.segments[0].speaker, Some(1));
        assert_eq!(json.segments[0].speakers, Some(vec![1]));
        assert_eq!(json.segments[1].speaker, Some(1));
        assert_eq!(json.segments[1].speakers, Some(vec![1, 2]));
    }

    #[test]
    fn a_boundary_chunk_names_the_speaker_who_covers_most_of_it() {
        let result = result();
        // Inside the 10-20 s chunk speaker 2 talks for four seconds, speaker 1 for one.
        let diar = [turn(10.0, 11.0, 1), turn(14.0, 19.0, 2)];
        let json = build_verbose_json(&result, &diar, Some(&plan()));
        assert_eq!(json.segments[1].speaker, Some(2));
        assert_eq!(json.segments[1].speakers, Some(vec![1, 2]));
        // The single-speaker chunk is unaffected.
        assert_eq!(json.segments[0].speaker, Some(1));
    }

    #[test]
    fn equal_coverage_reports_the_lower_id() {
        let result = result();
        let diar = [turn(10.0, 12.0, 2), turn(12.0, 14.0, 1)];
        let json = build_verbose_json(&result, &diar, Some(&plan()));
        assert_eq!(json.segments[1].speaker, Some(1));
        assert_eq!(json.segments[1].speakers, Some(vec![1, 2]));
    }

    #[test]
    fn a_chunk_without_ranking_data_keeps_the_lowest_id() {
        let result = result();
        // Diarization reports a speaker outside the chunk, so nothing covers it.
        let diar = [turn(0.0, 1.0, 2)];
        let json = build_verbose_json(&result, &diar, Some(&plan()));
        assert_eq!(json.segments[1].speaker, Some(1));
        assert_eq!(json.segments[1].speakers, Some(vec![1, 2]));
    }

    #[test]
    fn an_unattributed_chunk_falls_back_to_overlap() {
        let mut plan = plan();
        plan.chunks[1].speakers = Vec::new();
        let result = result();
        let diar = [turn(15.0, 19.0, 3)];
        let json = build_verbose_json(&result, &diar, Some(&plan));
        assert_eq!(json.segments[1].speakers, None);
        assert_eq!(json.segments[1].speaker, Some(3));
    }

    #[test]
    fn the_cli_json_carries_the_same_speaker_sets_as_the_api() {
        let result = result();
        let json = format_json(&result, &[], Some(&plan()));
        let value: serde_json::Value = serde_json::from_str(&json).unwrap();
        let segments = value["segments"].as_array().unwrap();
        assert_eq!(segments[0]["speakers"], serde_json::json!([1]));
        assert_eq!(segments[0]["speaker"], 1);
        assert_eq!(segments[1]["speakers"], serde_json::json!([1, 2]));
        assert_eq!(segments[1]["speaker"], 1);
    }

    #[test]
    fn the_cli_json_names_the_dominant_speaker_on_a_boundary_chunk() {
        let result = result();
        let diar = [turn(10.0, 11.0, 1), turn(14.0, 19.0, 2)];
        let json = format_json(&result, &diar, Some(&plan()));
        let value: serde_json::Value = serde_json::from_str(&json).unwrap();
        let segments = value["segments"].as_array().unwrap();
        assert_eq!(segments[0]["speaker"], 1);
        assert_eq!(segments[1]["speaker"], 2);
        assert_eq!(segments[1]["speakers"], serde_json::json!([1, 2]));
    }

    #[test]
    fn without_a_plan_the_overlap_speaker_is_used() {
        let result = TranscribeResult {
            segments: vec![segment(0, 100)],
            language: None,
        };
        let diar = [diarization::Segment {
            start: 0.0,
            end: 1.0,
            speaker_id: 3,
        }];
        let json = build_verbose_json(&result, &diar, None);
        assert_eq!(json.segments[0].speaker, Some(3));
        assert!(json.segments[0].speakers.is_none());
    }

    #[test]
    fn voice_memory_fields_appear_only_when_the_request_produced_them() {
        let result = TranscribeResult {
            segments: vec![segment(0, 100)],
            language: None,
        };
        let diar = [diarization::Segment {
            start: 0.0,
            end: 1.0,
            speaker_id: 2,
        }];
        let without = build_verbose_json_with(&result, &diar, None, &SpeakerAudio::default());
        assert!(without.speaker_embeddings.is_none());
        assert!(without.speaker_excerpts.is_none());

        let mut audio = SpeakerAudio::default();
        audio.embeddings.insert(2, vec![0.25, 0.75]);
        audio.excerpts.insert(2, "/tmp/excerpt-2.wav".into());
        let with = build_verbose_json_with(&result, &diar, None, &audio);
        assert_eq!(with.speaker_embeddings.as_ref().expect("embeddings")[&2], vec![0.25, 0.75]);
        assert_eq!(with.speaker_excerpts.as_ref().expect("excerpts")[&2], "/tmp/excerpt-2.wav");
        // The transcript itself is unchanged by the additive fields.
        assert_eq!(with.text, without.text);
        assert_eq!(with.segments.len(), without.segments.len());
    }
}
