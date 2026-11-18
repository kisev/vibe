use crate::cmd::audio_capture::{build_input_stream, wav_spec_from_config, StreamHandle, WavWriterHandle};
use crate::cmd::audio_levels::{level_device_for, LevelMeter};
use crate::cmd::live::{clear_live_tracks, register_live_tracks, LiveTrackRef, LiveTrackRole};
use crate::ffmpeg::get_vibe_temp_folder;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{Device, SupportedStreamConfig};
use eyre::{eyre, Context, ContextCompat, Result};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Listener};

use crate::error::{CommandResult, LogError};
use crate::ffmpeg::{get_local_time, random_string};

/// How many recordings are active. A count, not a flag: `start_record` reserves a slot and its
/// stop closure releases it, and an older closure cannot clear the count of a newer recording.
static RECORDING_SESSIONS: AtomicUsize = AtomicUsize::new(0);

/// Owns one reserved recording slot. Dropped on every early return from `start_record`, and
/// moved into its stop closure so the slot lives exactly as long as the recording does.
struct RecordingSlot;

impl Drop for RecordingSlot {
    fn drop(&mut self) {
        RECORDING_SESSIONS.fetch_sub(1, Ordering::AcqRel);
    }
}

#[tauri::command]
pub fn recording_active() -> bool {
    RECORDING_SESSIONS.load(Ordering::Acquire) > 0
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioDevice {
    pub is_default: bool,
    pub is_input: bool,
    /// Whether this device can be captured. Inputs always can; an output only through a
    /// monitor/loopback source, which some platforms and some outputs do not expose.
    pub supports_loopback: bool,
    pub id: String,
    pub name: String,
}

#[cfg(windows)]
fn outputs_support_loopback(_device: &Device, _is_default_output: bool) -> bool {
    // WASAPI opens a render device as an input stream with AUDCLNT_STREAMFLAGS_LOOPBACK.
    true
}

#[cfg(target_os = "macos")]
fn outputs_support_loopback(_device: &Device, is_default_output: bool) -> bool {
    // cpal's CoreAudio loopback path builds its aggregate around the default output device only.
    is_default_output
}

#[cfg(not(any(windows, target_os = "macos")))]
fn outputs_support_loopback(device: &Device, _is_default_output: bool) -> bool {
    // ALSA/PulseAudio expose a monitor source only when the sink provides one. Probing the input
    // side keeps the promise in the picker honest instead of recording silence.
    device
        .supported_input_configs()
        .map(|mut configs| configs.next().is_some())
        .unwrap_or(false)
}

#[tauri::command]
pub fn get_audio_devices() -> CommandResult<Vec<AudioDevice>> {
    let host = cpal::default_host();
    let mut audio_devices = Vec::new();

    let default_in = host
        .default_input_device()
        .map(|e| e.description().map(|d| d.to_string()))
        .context("name")?;
    let default_out = host
        .default_output_device()
        .map(|e| e.description().map(|d| d.to_string()))
        .context("name")?;
    tracing::debug!("Default Input Device:\n{:?}", default_in);
    tracing::debug!("Default Output Device:\n{:?}", default_out);

    let devices = host.devices()?;
    tracing::debug!("Devices: ");
    for (device_index, device) in devices.enumerate() {
        let name = device.description()?.to_string();
        let is_default_in = default_in.as_ref().is_ok_and(|d| d == &name);
        let is_default_out = default_out.as_ref().is_ok_and(|d| d == &name);
        let is_input = device.supports_input();

        let audio_device = AudioDevice {
            is_default: is_default_in || is_default_out,
            is_input,
            supports_loopback: is_input || outputs_support_loopback(&device, is_default_out),
            id: device_index.to_string(),
            name,
        };
        audio_devices.push(audio_device);
    }

    Ok(audio_devices)
}

/// One selected device that could not be opened, reported before the recording starts.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingDeviceFailure {
    pub id: String,
    pub name: String,
    pub reason: String,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidateRecordingDevicesResponse {
    pub failed: Vec<RecordingDeviceFailure>,
}

/// Open every selected device and report the ones that fail, so the recording screen can name
/// and exclude them instead of starting a run that silently misses a voice.
#[tauri::command]
pub fn validate_recording_devices(devices: Vec<AudioDevice>) -> CommandResult<ValidateRecordingDevicesResponse> {
    let host = cpal::default_host();
    let mut failed = Vec::new();
    for device in devices {
        if let Err(error) = open_device(&host, &device) {
            failed.push(RecordingDeviceFailure {
                id: device.id,
                name: device.name,
                reason: format!("{error:#}"),
            });
        }
    }
    Ok(ValidateRecordingDevicesResponse { failed })
}

/// Bytes a recording of `seconds` would occupy: every track at its native format plus one mix of
/// the largest track's size. The estimate is shown before the run, so a full disk is noticed early.
#[tauri::command]
pub fn estimate_recording_disk_use(devices: Vec<AudioDevice>, seconds: u64) -> CommandResult<u64> {
    let host = cpal::default_host();
    let mut tracks_bytes = 0u64;
    let mut largest_track = 0u64;
    for device in devices.iter() {
        let Ok((_, config)) = open_device(&host, device) else {
            continue;
        };
        let bytes = seconds
            .saturating_mul(config.sample_rate() as u64)
            .saturating_mul(config.channels() as u64)
            .saturating_mul(config.sample_format().sample_size() as u64);
        tracks_bytes = tracks_bytes.saturating_add(bytes);
        largest_track = largest_track.max(bytes);
    }
    Ok(tracks_bytes.saturating_add(largest_track))
}

/// Resolve a selected device to cpal's device by its stable name, falling back to the enumeration
/// index the frontend captured. Names survive a replug that renumbers every id.
fn find_device(host: &cpal::Host, audio_device: &AudioDevice) -> Result<Device> {
    if let Ok(devices) = host.devices() {
        for device in devices {
            let matches = device
                .description()
                .map(|description| description.to_string() == audio_device.name)
                .unwrap_or(false);
            if matches {
                return Ok(device);
            }
        }
    }
    let device_id: usize = audio_device.id.parse().context("Failed to parse device ID")?;
    host.devices()?.nth(device_id).context("Failed to get device by ID")
}

/// Resolve a selected device to cpal's device and its native stream config.
fn open_device(host: &cpal::Host, audio_device: &AudioDevice) -> Result<(Device, SupportedStreamConfig)> {
    let device = find_device(host, audio_device)?;
    if audio_device.is_input {
        let config = device.default_input_config().context("Failed to get default input config")?;
        Ok((device, config))
    } else {
        get_output_device_and_config(host, audio_device, device)
    }
}

/// A track that is still being written. The writer is shared with the stream callback and is
/// finalized either by the stop path or, for a lost device, by the stream's error callback.
/// The lost-device probe's exit handshake: release the token, then re-take it when an error arrived
/// during the last window. Returns true when this thread owns the token again and must keep probing.
fn reprobe_needed(checking: &AtomicBool, pending: &AtomicBool) -> bool {
    checking.store(false, Ordering::Release);
    pending.swap(false, Ordering::AcqRel) && !checking.swap(true, Ordering::AcqRel)
}

struct LiveTrack {
    name: String,
    path: PathBuf,
    /// Which side of the call this track captures, for live transcription.
    role: LiveTrackRole,
    writer: WavWriterHandle,
    samples: Arc<AtomicU64>,
    truncated: Arc<AtomicBool>,
    stopped: Arc<AtomicBool>,
    stream: Option<StreamHandle>,
}

/// A finalized per-device track, ready to be mixed and published.
struct CapturedTrack {
    name: String,
    path: PathBuf,
    samples: u64,
    truncated: bool,
}

/// The capture with the most samples, used as the mix fallback when ffmpeg fails.
fn best_captured_index(tracks: &[CapturedTrack]) -> Option<usize> {
    tracks
        .iter()
        .enumerate()
        .max_by_key(|(_, track)| track.samples)
        .map(|(index, _)| index)
}

#[tauri::command]
/// Record audio from the given devices, store to wav, merge with ffmpeg, and return path
pub async fn start_record(app_handle: AppHandle, devices: Vec<AudioDevice>, recording_name: Option<String>) -> CommandResult<()> {
    // One recording at a time, reserved atomically: the record gate and the browser close gate
    // read `recording_active`, and a plain check-then-set would let two invokes start together.
    if RECORDING_SESSIONS
        .compare_exchange(0, 1, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return Err(eyre!("A recording is already in progress").into());
    }
    let recording_slot = RecordingSlot;
    if devices.is_empty() {
        return Err(eyre!("At least one audio device is required").into());
    }
    let host = cpal::default_host();

    let mut live_tracks: Vec<LiveTrack> = Vec::new();
    let mut failed_devices: Vec<String> = Vec::new();

    for (index, audio_device) in devices.iter().enumerate() {
        tracing::debug!("Recording from device: {} (id {})", audio_device.name, audio_device.id);

        let (device, config) = match open_device(&host, audio_device) {
            Ok(opened) => opened,
            Err(error) => {
                tracing::error!("Could not open '{}': {error:#}", audio_device.name);
                failed_devices.push(audio_device.name.clone());
                continue;
            }
        };
        let spec = wav_spec_from_config(&config);

        // One file per device, at its native rate and channel count. The prefix keeps two devices
        // with the same friendly name apart; the folder move happens in the project save.
        let stem = crate::cmd::files::sanitize_filename_stem(&audio_device.name);
        let stem = if stem.is_empty() {
            format!("device-{}", index + 1)
        } else {
            format!("{}-{stem}", index + 1)
        };
        let path = crate::cmd::files::available_path(&get_vibe_temp_folder(), &stem, "wav");
        tracing::debug!("Track file path: {:?}", path);

        let writer = match hound::WavWriter::create(path.clone(), spec) {
            Ok(writer) => Arc::new(Mutex::new(Some(writer))),
            Err(error) => {
                tracing::error!("Could not create a track for '{}': {error:#}", audio_device.name);
                failed_devices.push(audio_device.name.clone());
                continue;
            }
        };
        let samples = Arc::new(AtomicU64::new(0));
        let truncated = Arc::new(AtomicBool::new(false));

        // One meter per stream: each source emits its own peak under its own throttle clock.
        let meter = Arc::new(LevelMeter::new(
            app_handle.clone(),
            level_device_for(audio_device.is_input),
            audio_device.name.clone(),
        ));

        // A lost device ends only its own track. The error callback sets the truncated flag,
        // finalizes the writer (the stop path then finds None) and names the device for the UI;
        // every other stream keeps running.
        let lost_writer = writer.clone();
        let lost_truncated = truncated.clone();
        let lost_samples = samples.clone();
        let lost_name = audio_device.name.clone();
        let lost_app = app_handle.clone();
        let stopped = Arc::new(AtomicBool::new(false));
        // Duplicate friendly names are real (two identical USB microphones): the lost test compares
        // how many devices carry this name now against how many did when the stream opened.
        let initial_name_count = cpal::default_host()
            .devices()
            .map(|devices| {
                devices
                    .filter(|candidate| {
                        candidate
                            .description()
                            .map(|description| description.to_string() == lost_name)
                            .unwrap_or(false)
                    })
                    .count()
            })
            .unwrap_or(1)
            .max(1);
        // cpal reports transient stream errors while the device stays plugged in. A probe waits and
        // ends the track only when the sample counter stopped and the device left the enumeration;
        // a reversible pause keeps probing instead of killing the track.
        let checking = Arc::new(AtomicBool::new(false));
        let pending = Arc::new(AtomicBool::new(false));
        let lost_stopped = stopped.clone();
        let stream = build_input_stream(&device, config, writer.clone(), meter, samples.clone(), move |error| {
            tracing::warn!("Device '{}' reported a stream error: {error}", lost_name);
            pending.store(true, Ordering::Release);
            if checking.swap(true, Ordering::AcqRel) {
                return;
            }
            let writer = lost_writer.clone();
            let truncated = lost_truncated.clone();
            let samples = lost_samples.clone();
            let app = lost_app.clone();
            let checking = checking.clone();
            let pending = pending.clone();
            let stopped = lost_stopped.clone();
            let name = lost_name.clone();
            std::thread::spawn(move || loop {
                'probe: loop {
                    pending.store(false, Ordering::Release);
                    let before = samples.load(Ordering::Acquire);
                    std::thread::sleep(std::time::Duration::from_millis(3_000));
                    if stopped.load(Ordering::Acquire) {
                        break;
                    }
                    let after = samples.load(Ordering::Acquire);
                    if after > before {
                        if pending.load(Ordering::Acquire) {
                            continue 'probe;
                        }
                        break;
                    }
                    let current = cpal::default_host().devices().map(|devices| {
                        devices
                            .filter(|candidate| {
                                candidate
                                    .description()
                                    .map(|description| description.to_string() == name)
                                    .unwrap_or(false)
                            })
                            .count()
                    });
                    match current {
                        Ok(count) if count >= initial_name_count => {
                            tracing::warn!("Device '{}' stalled but is still present", name);
                            continue 'probe;
                        }
                        Ok(_) => {
                            if truncated.swap(true, Ordering::AcqRel) {
                                break;
                            }
                            tracing::error!("Device '{}' stopped delivering audio", name);
                            if let Ok(mut guard) = writer.try_lock() {
                                if let Some(writer) = guard.take() {
                                    if let Err(error) = writer.finalize() {
                                        tracing::error!("Could not finalize the track of '{}': {error}", name);
                                    }
                                }
                            }
                            app.emit("record_device_lost", json!({ "name": name }))
                                .map_err(|error| eyre!("{error:?}"))
                                .log_error();
                            break;
                        }
                        Err(error) => {
                            tracing::warn!("Could not enumerate devices while probing '{}': {error}", name);
                            continue 'probe;
                        }
                    }
                }
                if !reprobe_needed(&checking, &pending) {
                    return;
                }
            });
        });

        let stream = match stream {
            Ok(stream) => stream,
            Err(error) => {
                tracing::error!("Could not build a stream for '{}': {error:#}", audio_device.name);
                if let Ok(mut guard) = writer.lock() {
                    if let Some(writer) = guard.take() {
                        writer.finalize().ok();
                    }
                }
                std::fs::remove_file(&path).ok();
                failed_devices.push(audio_device.name.clone());
                continue;
            }
        };
        if let Err(error) = stream.play() {
            tracing::error!("Could not start the stream for '{}': {error:#}", audio_device.name);
            if let Ok(mut guard) = writer.lock() {
                if let Some(writer) = guard.take() {
                    writer.finalize().ok();
                }
            }
            std::fs::remove_file(&path).ok();
            failed_devices.push(audio_device.name.clone());
            continue;
        }
        tracing::debug!("Stream started playing");

        live_tracks.push(LiveTrack {
            name: audio_device.name.clone(),
            path,
            role: if audio_device.is_input {
                LiveTrackRole::Microphone
            } else {
                LiveTrackRole::System
            },
            writer,
            samples,
            truncated,
            stopped,
            stream: Some(StreamHandle(stream)),
        });
    }

    if live_tracks.is_empty() {
        return Err(eyre!("No selected audio device could be opened").into());
    }
    // The live loop reads these very files while they grow; the same list is forgotten as soon
    // as the recording stops, so a later poll can never read a closed or reused track.
    register_live_tracks(
        live_tracks
            .iter()
            .map(|track| LiveTrackRef {
                path: track.path.clone(),
                role: track.role,
            })
            .collect(),
    );
    let app_handle_clone = app_handle.clone();
    let stop = std::sync::Mutex::new(Some(move || {
        clear_live_tracks();
        // The reserved slot is released only when the stop closure finishes (or unwinds).
        let _recording_slot = recording_slot;

        let mut captured: Vec<CapturedTrack> = Vec::new();
        let mut warnings: Vec<String> = Vec::new();
        for live in live_tracks {
            live.stopped.store(true, Ordering::Release);
            if let Some(stream) = live.stream {
                tracing::debug!("Pausing stream for '{}'", live.name);
                stream.0.pause().map_err(|error| eyre!("{error:?}")).log_error();
                drop(stream);
            }
            tracing::debug!("Finalizing writer for '{}'", live.name);
            if let Ok(mut guard) = live.writer.lock() {
                if let Some(writer) = guard.take() {
                    if let Err(error) = writer.finalize() {
                        tracing::error!("Could not finalize the track of '{}': {error}", live.name);
                    }
                }
            }
            let samples = live.samples.load(Ordering::Acquire);
            let truncated = live.truncated.load(Ordering::Acquire);
            if samples == 0 {
                // A stream that delivered nothing is not a track; an empty WAV is not worth keeping.
                std::fs::remove_file(&live.path).ok();
                continue;
            }
            if truncated {
                warnings.push(format!("'{}' disconnected; its track ends early", live.name));
            }
            captured.push(CapturedTrack {
                name: live.name,
                path: live.path,
                samples,
                truncated,
            });
        }
        for failed in failed_devices {
            warnings.push(format!("'{failed}' could not be opened and was left out"));
        }

        let Some(best_index) = best_captured_index(&captured) else {
            tracing::error!("Recording stopped without any captured audio");
            app_handle_clone
                .emit(
                    "record_error",
                    json!({"message": "Recording stopped without any captured audio"}),
                )
                .map_err(|error| eyre!("{error:?}"))
                .log_error();
            crate::meeting_prompt::recording_stopped(&app_handle_clone);
            return;
        };
        let best_raw = captured[best_index].path.clone();

        // The captured order is the selected order, and the frontend sends inputs before outputs,
        // so the first track is the first successfully opened input: the master clock. Every other
        // track is resampled against it by ffmpeg (aresample async) before the sum.
        let (dst, mut mix_warning) = if captured.len() > 1 {
            let paths: Vec<PathBuf> = captured.iter().map(|track| track.path.clone()).collect();
            let dst = get_vibe_temp_folder().join(format!("{}.wav", random_string(10)));
            tracing::debug!("Mixing {} tracks", paths.len());
            match crate::ffmpeg::mix_wav_files(&paths, dst.clone()) {
                Ok(()) if dst.is_file() => (dst, None),
                Ok(()) => {
                    std::fs::remove_file(&dst).ok();
                    let message = "Audio mix produced no output; preserving the first track".to_string();
                    tracing::error!("{message}");
                    (best_raw.clone(), Some(message))
                }
                Err(error) => {
                    std::fs::remove_file(&dst).ok();
                    let message = format!("Audio mix failed; preserving the first track: {error:#}");
                    tracing::error!("{message}");
                    (best_raw.clone(), Some(message))
                }
            }
        } else {
            (best_raw.clone(), None)
        };

        tracing::debug!("Emitting record_finish event");
        let recording_stem = recording_name
            .as_deref()
            .map(crate::cmd::files::sanitize_filename_stem)
            .filter(|name| !name.is_empty())
            .unwrap_or_else(get_local_time);
        let temp_dir = get_vibe_temp_folder();
        let normalized = crate::cmd::files::available_path(&temp_dir, &recording_stem, "wav");
        let output = match crate::ffmpeg::normalize(dst.clone(), normalized.clone(), None) {
            Ok(()) if normalized.is_file() => normalized,
            result => {
                std::fs::remove_file(&normalized).ok();
                let detail = match result {
                    Ok(()) => "normalization produced no output".to_string(),
                    Err(error) => format!("{error:#}"),
                };
                let message = format!("Audio normalization failed; preserving the unnormalized capture: {detail}");
                tracing::error!("{message}");
                mix_warning = Some(match mix_warning {
                    Some(previous) => format!("{previous}; {message}"),
                    None => message,
                });

                let recovery = crate::cmd::files::available_path(&temp_dir, &recording_stem, "wav");
                // With one device `dst` is the per-device track itself: copy it, never move it, or
                // the track list would point at a file the recovery pass took away.
                if dst != recovery {
                    let dst_is_track = captured.iter().any(|track| track.path == dst);
                    if dst_is_track {
                        if std::fs::copy(&dst, &recovery).is_ok() {
                            recovery
                        } else {
                            dst.clone()
                        }
                    } else if std::fs::rename(&dst, &recovery).is_ok() {
                        recovery
                    } else {
                        dst.clone()
                    }
                } else {
                    dst.clone()
                }
            }
        };

        // The per-device tracks stay: they are the lossless evidence the mix was built from. Only
        // the mix intermediate is removed once the final audio exists.
        if captured.len() > 1 && dst != output && dst != best_raw {
            std::fs::remove_file(&dst).map_err(|error| eyre!("{error:?}")).log_error();
        }
        if let Some(message) = mix_warning {
            warnings.push(message);
        }
        let warning = if warnings.is_empty() {
            None
        } else {
            Some(warnings.join("; "))
        };
        let tracks: Vec<_> = captured
            .iter()
            .map(|track| {
                json!({
                    "path": track.path.to_string_lossy(),
                    "name": track.name,
                    "truncated": track.truncated,
                })
            })
            .collect();

        app_handle_clone
            .emit(
                "record_finish",
                json!({
                    "path": output.to_string_lossy(),
                    "name": output.file_name().map(|n| n.to_str().unwrap_or_default()).unwrap_or_default(),
                    "warning": warning,
                    "tracks": tracks,
                }),
            )
            .map_err(|error| eyre!("{error:?}"))
            .log_error();
        crate::meeting_prompt::recording_stopped(&app_handle_clone);
    }));
    // Not `once`: its handler panics if `stop_record` arrives again while the first stop is still
    // merging (a double click, or the button and the shortcut together), and a release build
    // aborts on that panic. A repeat stop is simply ignored here.
    let listener_handle = app_handle.clone();
    app_handle.listen("stop_record", move |event| {
        let Some(stop) = stop.lock().ok().and_then(|mut stop| stop.take()) else {
            tracing::debug!("Ignoring a repeated stop_record (event {})", event.id());
            return;
        };
        tracing::debug!("stop_record received (event {})", event.id());
        listener_handle.unlisten(event.id());
        stop();
    });

    crate::meeting_prompt::recording_started(&app_handle);
    Ok(())
}

#[allow(unused_variables)]
fn get_output_device_and_config(
    host: &cpal::Host,
    audio_device: &AudioDevice,
    device: Device,
) -> Result<(Device, SupportedStreamConfig)> {
    // On macOS, use the default output device directly — cpal's loopback support
    // requires this path to build an input stream from an output device.
    #[cfg(target_os = "macos")]
    {
        // Without the permission CoreAudio still opens the stream and records silence, so fail
        // clearly instead of handing back an empty recording.
        if !crate::system_audio::is_granted() {
            eyre::bail!("System audio recording permission is required to record system audio; grant it in System Settings → Privacy & Security → Screen & System Audio Recording");
        }
        let device = host.default_output_device().context("Failed to get default output device")?;
        let default_name = device.description().map(|description| description.to_string()).ok();
        if default_name.as_deref() != Some(audio_device.name.as_str()) {
            eyre::bail!("Only the default output device can be captured on macOS");
        }
        let config = device
            .default_output_config()
            .context("Failed to get default output config")?;
        Ok((device, config))
    }

    #[cfg(not(target_os = "macos"))]
    {
        let config = device
            .default_output_config()
            .context("Failed to get default output config")?;
        Ok((device, config))
    }
}

#[cfg(test)]
mod tests {
    use super::{best_captured_index, CapturedTrack};
    use std::path::PathBuf;

    fn track(name: &str, samples: u64) -> CapturedTrack {
        CapturedTrack {
            name: name.to_string(),
            path: PathBuf::from(format!("{name}.wav")),
            samples,
            truncated: false,
        }
    }

    #[test]
    fn the_mix_fallback_prefers_the_track_with_the_most_samples() {
        let tracks = vec![track("short", 12), track("long", 42)];
        assert_eq!(best_captured_index(&tracks), Some(1));
        assert_eq!(best_captured_index(&[]), None);
    }
}
