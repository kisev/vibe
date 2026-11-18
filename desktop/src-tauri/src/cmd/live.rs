//! Live transcription of a running recording.
//!
//! The recorder writes one WAV per device while it runs. This module knows how to take the
//! newest speech window out of those files, gate it cheaply on loudness, and send it through the
//! same server request the file transcriber uses. Nothing here is saved as a transcript: the
//! committed mixed transcript still comes from the post-recording run.

use crate::cmd::transcribe::TranscribeOptions;
use crate::error::CommandResult;
use crate::ffmpeg::{get_vibe_temp_folder, random_string};
use crate::server::{ServerEvent, ServerProcess};
use crate::setup::ServerState;
use eyre::{eyre, Result};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::State;

/// A window long enough for a sentence and short enough to stay responsive.
const DEFAULT_WINDOW_SECONDS: f64 = 20.0;
const MIN_WINDOW_SECONDS: f64 = 3.0;
const MAX_WINDOW_SECONDS: f64 = 30.0;
/// Peak amplitude below which a window is treated as silence instead of spending a request.
const SILENCE_PEAK: f32 = 0.004;

/// Which side of the call a captured track belongs to.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum LiveTrackRole {
    Microphone,
    System,
}

/// A track the recorder is currently writing.
#[derive(Clone, Debug)]
pub struct LiveTrackRef {
    pub path: PathBuf,
    pub role: LiveTrackRole,
}

static LIVE_TRACKS: Mutex<Vec<LiveTrackRef>> = Mutex::new(Vec::new());
/// A window transcribes both tracks sequentially; a second invocation must not stack on top.
static LIVE_REQUEST_IN_FLIGHT: AtomicBool = AtomicBool::new(false);
/// A local model that stops answering must not hold the live loop forever.
const LIVE_REQUEST_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(60);

/// Publish the tracks of the recording that just started. Only one recording runs at a time.
pub fn register_live_tracks(tracks: Vec<LiveTrackRef>) {
    if let Ok(mut guard) = LIVE_TRACKS.lock() {
        *guard = tracks;
    }
}

/// Forget the tracks once the recording stopped; a stale path must never be read later.
pub fn clear_live_tracks() {
    if let Ok(mut guard) = LIVE_TRACKS.lock() {
        guard.clear();
    }
}

fn snapshot_tracks() -> Vec<LiveTrackRef> {
    LIVE_TRACKS.lock().map(|guard| guard.clone()).unwrap_or_default()
}

/// One transcribed segment, with its time on the recording's own clock.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveSegment {
    pub start: f64,
    pub stop: f64,
    pub text: String,
    pub source: LiveTrackRole,
}

/// What one poll of the running recording heard.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveWindowResult {
    /// How far into the recording the capture has reached.
    pub recording_ms: u64,
    pub utterances: Vec<LiveSegment>,
    /// True when at least one track had a speech window worth transcribing.
    pub heard: bool,
    /// A second poll arrived while the previous one was still reading.
    pub busy: bool,
}

impl LiveWindowResult {
    fn idle(recording_ms: u64) -> Self {
        Self {
            recording_ms,
            utterances: Vec::new(),
            heard: false,
            busy: false,
        }
    }
}

/// Releases the single-flight token however the command returns.
struct InFlightGuard;

impl InFlightGuard {
    fn acquire() -> Option<Self> {
        LIVE_REQUEST_IN_FLIGHT
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .ok()
            .map(|_| Self)
    }
}

impl Drop for InFlightGuard {
    fn drop(&mut self) {
        LIVE_REQUEST_IN_FLIGHT.store(false, Ordering::Release);
    }
}

/// Delete every temporary window however the command ends.
struct TempWindows(Vec<PathBuf>);

impl Drop for TempWindows {
    fn drop(&mut self) {
        for path in self.0.drain(..) {
            std::fs::remove_file(path).ok();
        }
    }
}

/// Where the PCM sits in a WAV file, and how to read its samples.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct WavLayout {
    format_tag: u16,
    sample_rate: u32,
    block_align: u16,
    bits_per_sample: u16,
    /// First byte of the data chunk's body.
    data_start: usize,
    /// Offset of the data chunk's 32-bit length field.
    data_size_pos: usize,
}

/// Parse the RIFF chunks the recorder writes. The data length is deliberately ignored: a file
/// still open for writing carries a placeholder until it is finalized, so the file size is the
/// truth while a recording runs.
fn parse_wav(bytes: &[u8]) -> Option<WavLayout> {
    if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return None;
    }
    let mut fmt: Option<(u16, u32, u16, u16)> = None;
    let mut pos = 12usize;
    while pos.checked_add(8)? <= bytes.len() {
        let id = &bytes[pos..pos + 4];
        let size = u32::from_le_bytes(bytes[pos + 4..pos + 8].try_into().ok()?) as usize;
        let body = pos + 8;
        if id == b"fmt " {
            if body.checked_add(16)? > bytes.len() {
                return None;
            }
            let format_tag = u16::from_le_bytes(bytes[body..body + 2].try_into().ok()?);
            let sample_rate = u32::from_le_bytes(bytes[body + 4..body + 8].try_into().ok()?);
            let block_align = u16::from_le_bytes(bytes[body + 12..body + 14].try_into().ok()?);
            let bits_per_sample = u16::from_le_bytes(bytes[body + 14..body + 16].try_into().ok()?);
            fmt = Some((format_tag, sample_rate, block_align, bits_per_sample));
        } else if id == b"data" {
            let (format_tag, sample_rate, block_align, bits_per_sample) = fmt?;
            return Some(WavLayout {
                format_tag,
                sample_rate,
                block_align,
                bits_per_sample,
                data_start: body,
                data_size_pos: pos + 4,
            });
        }
        let next = body.checked_add(size)?;
        // RIFF chunks are word-aligned.
        pos = next.checked_add(size & 1)?;
    }
    None
}

/// A loudness peak normalized to 0..1. Unknown formats pass the gate rather than hiding speech.
fn peak_amplitude(data: &[u8], layout: &WavLayout) -> f32 {
    let peak = match (layout.format_tag, layout.bits_per_sample) {
        (1, 8) => data
            .iter()
            .map(|byte| (*byte as i16 - 128).unsigned_abs() as f32 / 128.0)
            .fold(0.0f32, f32::max),
        (1, 16) => data
            .as_chunks::<2>()
            .0
            .iter()
            .map(|chunk| {
                let sample = i16::from_le_bytes(*chunk);
                sample.unsigned_abs() as f32 / 32_768.0
            })
            .fold(0.0f32, f32::max),
        (1, 32) => data
            .as_chunks::<4>()
            .0
            .iter()
            .map(|chunk| {
                let sample = i32::from_le_bytes(*chunk);
                sample.unsigned_abs() as f32 / 2_147_483_648.0
            })
            .fold(0.0f32, f32::max),
        (3, 32) => data
            .as_chunks::<4>()
            .0
            .iter()
            .map(|chunk| f32::from_le_bytes(*chunk).abs())
            .fold(0.0f32, f32::max),
        (3, 64) => data
            .as_chunks::<8>()
            .0
            .iter()
            .map(|chunk| f64::from_le_bytes(*chunk).abs() as f32)
            .fold(0.0f32, f32::max),
        _ => 1.0,
    };
    peak.min(1.0)
}

/// Enough for any WAV header the recorder writes; the audio itself is read by seek.
const HEADER_SCAN_LIMIT: u64 = 64 * 1024;

/// The newest `window_seconds` of a growing WAV, re-packaged as a small finished WAV.
#[derive(Debug)]
struct WindowAudio {
    bytes: Vec<u8>,
    start_seconds: f64,
    end_seconds: f64,
    peak: f32,
}

/// Assemble a finished WAV from the original header and the selected tail of its data.
fn pack_window(header: &[u8], data: &[u8], layout: &WavLayout, start_frame: u64, end_frame: u64, peak: f32) -> WindowAudio {
    let mut bytes = header[..layout.data_start].to_vec();
    bytes.extend_from_slice(data);
    let riff_size = u32::try_from(bytes.len().saturating_sub(8)).unwrap_or(u32::MAX);
    bytes[4..8].copy_from_slice(&riff_size.to_le_bytes());
    let data_len = u32::try_from(data.len()).unwrap_or(u32::MAX);
    bytes[layout.data_size_pos..layout.data_size_pos + 4].copy_from_slice(&data_len.to_le_bytes());
    WindowAudio {
        bytes,
        peak,
        start_seconds: start_frame as f64 / layout.sample_rate as f64,
        end_seconds: end_frame as f64 / layout.sample_rate as f64,
    }
}

#[cfg(test)]
fn extract_window(file: &[u8], window_seconds: f64) -> Option<WindowAudio> {
    let layout = parse_wav(file)?;
    if layout.sample_rate == 0 || layout.block_align == 0 {
        return None;
    }
    let block = layout.block_align as usize;
    let available = file.len().saturating_sub(layout.data_start);
    // A live writer can be in the middle of a frame; only whole frames are readable audio.
    let end = (available / block) * block;
    if end < block {
        return None;
    }
    let wanted_frames = (window_seconds.max(0.0) * layout.sample_rate as f64) as usize;
    let wanted = wanted_frames.saturating_mul(block);
    let start = (end.saturating_sub(wanted) / block) * block;
    let data = &file[layout.data_start + start..layout.data_start + end];
    let peak = peak_amplitude(data, &layout);
    Some(pack_window(
        file,
        data,
        &layout,
        (start / block) as u64,
        (end / block) as u64,
        peak,
    ))
}

/// Read only a running file's header and its newest window: a meeting can write gigabytes, and
/// the live poll runs every few seconds.
fn read_tail_window(path: &Path, window_seconds: f64) -> Option<WindowAudio> {
    use std::io::{Read, Seek, SeekFrom};

    let mut file = std::fs::File::open(path).ok()?;
    let file_len = file.metadata().ok()?.len();
    let head_len = file_len.min(HEADER_SCAN_LIMIT) as usize;
    let mut head = vec![0u8; head_len];
    file.read_exact(&mut head).ok()?;
    let layout = parse_wav(&head)?;
    if layout.sample_rate == 0 || layout.block_align == 0 {
        return None;
    }
    let block = layout.block_align as u64;
    let data_len = file_len.saturating_sub(layout.data_start as u64);
    // A live writer can be in the middle of a frame; only whole frames are readable audio.
    let end = (data_len / block) * block;
    if end < block {
        return None;
    }
    let wanted = (window_seconds.max(0.0) * layout.sample_rate as f64) as u64;
    let wanted = wanted.saturating_mul(block);
    let start = (end.saturating_sub(wanted) / block) * block;
    let tail_len = end - start;
    file.seek(SeekFrom::Start(layout.data_start as u64 + start)).ok()?;
    let mut data = vec![0u8; tail_len as usize];
    file.read_exact(&mut data).ok()?;
    let peak = peak_amplitude(&data, &layout);
    Some(pack_window(&head, &data, &layout, start / block, end / block, peak))
}

/// One track as the poll found it.
struct TrackWindow {
    role: LiveTrackRole,
    window: Option<WindowAudio>,
}

/// Read the running files and cut each track's newest window, off the async worker.
fn read_windows(tracks: Vec<LiveTrackRef>, window_seconds: f64) -> Vec<TrackWindow> {
    tracks
        .into_iter()
        .map(|track| {
            let window = read_tail_window(&track.path, window_seconds).filter(|window| window.end_seconds > window.start_seconds);
            TrackWindow {
                role: track.role,
                window,
            }
        })
        .collect()
}

fn recording_ms(windows: &[TrackWindow]) -> u64 {
    let end = windows
        .iter()
        .filter_map(|track| track.window.as_ref().map(|window| window.end_seconds))
        .fold(0.0f64, f64::max);
    (end * 1000.0).round() as u64
}

fn options_for(path: &Path, language: Option<&str>) -> TranscribeOptions {
    TranscribeOptions {
        path: path.to_string_lossy().into_owned(),
        lang: language
            .map(str::trim)
            .filter(|language| !language.is_empty())
            .map(str::to_string),
        verbose: None,
        n_threads: None,
        init_prompt: None,
        temperature: None,
        translate: None,
        max_text_ctx: None,
        word_timestamps: None,
        diarize_model: None,
        embedding_model: None,
        excerpt_dir: None,
        stable_timestamps: None,
        vad_model: None,
        chunk_seconds: None,
        ffmpeg_options: None,
    }
}

/// Ask the server for one window. The streamed segments are collected here instead of being
/// emitted as `new_segment`: live text is not the transcript of record.
async fn transcribe_window(
    client: &reqwest::Client,
    base_url: &str,
    path: &Path,
    language: Option<&str>,
    offset_seconds: f64,
    source: LiveTrackRole,
) -> Result<Vec<LiveSegment>> {
    let options = options_for(path, language);
    let stream = ServerProcess::transcribe_stream(client, base_url, &options).await?;
    tokio::pin!(stream);
    let mut segments = Vec::new();
    while let Some(event) = stream.next().await {
        match event? {
            ServerEvent::Segment { start, end, text, .. } => {
                let text = text.trim().to_string();
                if text.is_empty() {
                    continue;
                }
                segments.push(LiveSegment {
                    start: start + offset_seconds,
                    stop: end + offset_seconds,
                    text,
                    source,
                });
            }
            ServerEvent::Result { .. } => break,
            ServerEvent::Error { code, message } => {
                return Err(eyre!(
                    "live transcription failed{}: {message}",
                    code.map(|code| format!(" ({code})")).unwrap_or_default()
                ))
            }
            ServerEvent::Progress { .. } => {}
        }
    }
    Ok(segments)
}

/// Everything one poll needs; the command's own state and app handle come from Tauri.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveWindowRequest {
    /// The streaming model the poll must run on; the sidecar is switched if another one is loaded.
    pub model_path: Option<String>,
    pub window_seconds: Option<f64>,
    pub language: Option<String>,
    pub gpu_device: Option<i32>,
    pub no_gpu: Option<bool>,
    pub unload_timeout_minutes: Option<u32>,
}

/// Transcribe the newest speech window of the running recording.
///
/// The microphone track is read first, the system track second; the frontend deduplicates the
/// overlap between them and between consecutive windows. At most one invocation does work at a
/// time, and silence costs no request.
#[tauri::command]
pub async fn transcribe_live_window(
    app_handle: tauri::AppHandle,
    server_state: State<'_, tokio::sync::Mutex<ServerState>>,
    request: LiveWindowRequest,
) -> CommandResult<LiveWindowResult> {
    let tracks = snapshot_tracks();
    if tracks.is_empty() {
        return Ok(LiveWindowResult::idle(0));
    }
    let Some(_in_flight) = InFlightGuard::acquire() else {
        return Ok(LiveWindowResult {
            recording_ms: 0,
            utterances: Vec::new(),
            heard: false,
            busy: true,
        });
    };

    let seconds = request
        .window_seconds
        .unwrap_or(DEFAULT_WINDOW_SECONDS)
        .clamp(MIN_WINDOW_SECONDS, MAX_WINDOW_SECONDS);
    let windows = tauri::async_runtime::spawn_blocking(move || read_windows(tracks, seconds))
        .await
        .map_err(|error| eyre!("live window reader failed: {error}"))?;
    let recording_ms = recording_ms(&windows);

    // The recorder and the track window deal in microphone-first order.
    let mut windows: Vec<TrackWindow> = windows
        .into_iter()
        .filter(|track| track.window.as_ref().is_some_and(|window| window.peak >= SILENCE_PEAK))
        .collect();
    windows.sort_by_key(|track| match track.role {
        LiveTrackRole::Microphone => 0,
        LiveTrackRole::System => 1,
    });
    if windows.is_empty() {
        return Ok(LiveWindowResult::idle(recording_ms));
    }
    let heard = true;

    if let Some(model_path) = request.model_path.as_deref().filter(|path| !path.trim().is_empty()) {
        crate::cmd::server_cmd::ensure_model_loaded(
            &app_handle,
            model_path,
            request.unload_timeout_minutes.unwrap_or(0),
            request.gpu_device,
            request.no_gpu.unwrap_or(false),
        )
        .await?;
    }

    let (client, base_url) = {
        let state = server_state.lock().await;
        let process = state
            .process
            .as_ref()
            .ok_or_else(|| eyre!("Please load a model before turning on live hints"))?;
        (process.client(), process.base_url())
    };

    let mut utterances = Vec::new();
    let mut temp = TempWindows(Vec::new());
    let mut first_error: Option<eyre::Report> = None;
    for track in windows {
        let Some(window) = track.window else { continue };
        let path = get_vibe_temp_folder().join(format!("live-{}.wav", random_string(10)));
        if let Err(error) = std::fs::write(&path, &window.bytes) {
            tracing::warn!("live: could not write a window file: {error}");
            first_error.get_or_insert_with(|| eyre!("could not write a live window: {error}"));
            continue;
        }
        temp.0.push(path.clone());
        match tokio::time::timeout(
            LIVE_REQUEST_TIMEOUT,
            transcribe_window(
                &client,
                &base_url,
                &path,
                request.language.as_deref(),
                window.start_seconds,
                track.role,
            ),
        )
        .await
        {
            Ok(Ok(mut segments)) => utterances.append(&mut segments),
            Ok(Err(error)) => {
                tracing::warn!(
                    "live: {} window failed: {error:#}",
                    match track.role {
                        LiveTrackRole::Microphone => "microphone",
                        LiveTrackRole::System => "system",
                    }
                );
                first_error.get_or_insert(error);
            }
            Err(_) => {
                tracing::warn!(
                    "live: {} window timed out after {}s",
                    match track.role {
                        LiveTrackRole::Microphone => "microphone",
                        LiveTrackRole::System => "system",
                    },
                    LIVE_REQUEST_TIMEOUT.as_secs()
                );
                first_error.get_or_insert_with(|| eyre!("live transcription timed out"));
            }
        }
    }
    drop(temp);

    // Silence or a fully failed request is not a reason to spend a retry this second; only a
    // failure that left no text at all is reported.
    let failure = first_error.filter(|_| utterances.is_empty());
    if let Some(error) = failure {
        return Err(error.into());
    }
    // Keep the window order stable for the deduplicator: microphone, then system, each in time.
    utterances.sort_by(|a, b| {
        let side = |role: LiveTrackRole| match role {
            LiveTrackRole::Microphone => 0,
            LiveTrackRole::System => 1,
        };
        side(a.source).cmp(&side(b.source)).then(a.start.total_cmp(&b.start))
    });

    Ok(LiveWindowResult {
        recording_ms,
        utterances,
        heard,
        busy: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Minimal 16 kHz mono 16-bit PCM WAV header, matching what the recorder writes.
    fn wav_with_placeholder_size(data: &[i16]) -> Vec<u8> {
        let data_len = (data.len() * 2) as u32;
        let mut bytes = Vec::with_capacity(44 + data_len as usize);
        bytes.extend_from_slice(b"RIFF");
        // A live file keeps its final sizes for the close; zero here is the placeholder case.
        bytes.extend_from_slice(&0u32.to_le_bytes());
        bytes.extend_from_slice(b"WAVEfmt ");
        bytes.extend_from_slice(&16u32.to_le_bytes());
        bytes.extend_from_slice(&1u16.to_le_bytes());
        bytes.extend_from_slice(&1u16.to_le_bytes());
        bytes.extend_from_slice(&16_000u32.to_le_bytes());
        bytes.extend_from_slice(&32_000u32.to_le_bytes());
        bytes.extend_from_slice(&2u16.to_le_bytes());
        bytes.extend_from_slice(&16u16.to_le_bytes());
        bytes.extend_from_slice(b"data");
        bytes.extend_from_slice(&0u32.to_le_bytes());
        for sample in data {
            bytes.extend_from_slice(&sample.to_le_bytes());
        }
        bytes
    }

    fn tone(samples: usize, amplitude: i16) -> Vec<i16> {
        (0..samples)
            .map(|index| ((index as f32 / 16_000.0 * 440.0 * std::f32::consts::TAU).sin() * amplitude as f32) as i16)
            .collect()
    }

    #[test]
    fn a_live_window_is_cut_by_file_size_not_the_placeholder_header() {
        let samples = tone(16_000 * 30, 8_000);
        let file = wav_with_placeholder_size(&samples);
        let window = extract_window(&file, 20.0).expect("a window");

        assert_eq!(window.start_seconds, 10.0);
        assert_eq!(window.end_seconds, 30.0);
        assert_eq!(window.bytes.len(), 44 + 20 * 16_000 * 2);
        // The refreshed copy carries real lengths in both places.
        let riff = u32::from_le_bytes(window.bytes[4..8].try_into().unwrap()) as usize;
        assert_eq!(riff, window.bytes.len() - 8);
        let data = u32::from_le_bytes(window.bytes[40..44].try_into().unwrap()) as usize;
        assert_eq!(data, 20 * 16_000 * 2);
        assert!(window.peak > 0.2);
    }

    #[test]
    fn the_window_is_shortened_to_what_was_recorded() {
        let samples = tone(16_000 * 5, 8_000);
        let file = wav_with_placeholder_size(&samples);
        let window = extract_window(&file, 20.0).expect("a window");
        assert_eq!(window.start_seconds, 0.0);
        assert_eq!(window.end_seconds, 5.0);
        assert_eq!(window.bytes.len(), 44 + 5 * 16_000 * 2);
    }

    #[test]
    fn the_tail_reader_reads_a_growing_file_by_seeking() {
        let dir = std::env::temp_dir().join(format!("vibe-live-test-{}", random_string(8)));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("track.wav");
        std::fs::write(&path, wav_with_placeholder_size(&tone(16_000 * 30, 8_000))).unwrap();

        let window = read_tail_window(&path, 20.0).expect("a window");
        assert_eq!(window.start_seconds, 10.0);
        assert_eq!(window.end_seconds, 30.0);
        assert_eq!(window.bytes.len(), 44 + 20 * 16_000 * 2);

        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn silence_stays_below_the_gate() {
        let samples = vec![0i16; 16_000 * 5];
        let file = wav_with_placeholder_size(&samples);
        let window = extract_window(&file, 20.0).expect("a window");
        assert!(window.peak < SILENCE_PEAK);
    }

    #[test]
    fn a_truncated_file_has_no_window() {
        let file = wav_with_placeholder_size(&tone(160, 4_000));
        assert!(extract_window(&file[..20], 20.0).is_none());
        assert!(extract_window(b"not a wav", 20.0).is_none());
    }

    #[test]
    fn the_peak_reader_handles_float_wavs() {
        let data = [0.5f32, -0.75, 0.1];
        let mut bytes = Vec::new();
        for sample in data {
            bytes.extend_from_slice(&sample.to_le_bytes());
        }
        let layout = WavLayout {
            format_tag: 3,
            sample_rate: 16_000,
            block_align: 4,
            bits_per_sample: 32,
            data_start: 0,
            data_size_pos: 0,
        };
        assert_eq!(peak_amplitude(&bytes, &layout), 0.75);
    }
}
