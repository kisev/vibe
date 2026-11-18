//! Capture plumbing shared by every recording stream.
//!
//! One stream is opened per selected device; this module knows how to turn a cpal device into a
//! typed input stream that writes native-format samples to a WAV file, how to stop that stream
//! again, and how to probe a device for the preflight. The recorder owns the files, the mix and
//! the device set; keeping the generic sample-format dispatch here leaves `audio.rs` to
//! orchestrate.

use super::audio_levels::LevelMeter;
use crate::cmd::audio::CaptureStream;
use crate::error::LogError;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{Device, FromSample, Sample, SizedSample, Stream, SupportedStreamConfig};
use eyre::{eyre, Context, Result};
use serde_json::json;
use std::fs::File;
use std::io::BufWriter;
use std::ops::Mul;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};

pub(super) type WavWriterHandle = Arc<Mutex<Option<hound::WavWriter<BufWriter<File>>>>>;

pub(super) struct StreamHandle(pub Stream);
unsafe impl Send for StreamHandle {}
unsafe impl Sync for StreamHandle {}

/// Peak is taken from every Nth sample — plenty for a meter, and keeps the callback cheap.
pub(super) const LEVEL_SAMPLE_STRIDE: usize = 4;

/// Peak magnitude of a buffer, normalized to 0..1.
pub(super) fn buffer_peak<T>(input: &[T]) -> f32
where
    T: Sample,
    f32: FromSample<T>,
{
    let mut peak = 0.0f32;
    for &sample in input.iter().step_by(LEVEL_SAMPLE_STRIDE) {
        let value = f32::from_sample(sample).abs();
        if value > peak {
            peak = value;
        }
    }
    peak.min(1.0)
}

/// Open a typed input stream at the device's native format.
///
/// `samples` counts everything the callback receives, so a track's length is known even when the
/// stream ends early and its writer was finalized outside the stop path. `on_error` is the
/// caller's chance to end just this track (a disconnected device) instead of the whole recording.
pub(super) fn build_input_stream<E>(
    device: &Device,
    config: SupportedStreamConfig,
    writer: WavWriterHandle,
    meter: Arc<LevelMeter>,
    samples: Arc<AtomicU64>,
    on_error: E,
) -> Result<Stream>
where
    E: FnMut(cpal::Error) + Send + 'static,
{
    match config.sample_format() {
        cpal::SampleFormat::I8 => build_input_stream_typed::<i8, E>(device, config, writer, meter, samples, on_error),
        cpal::SampleFormat::I16 => build_input_stream_typed::<i16, E>(device, config, writer, meter, samples, on_error),
        cpal::SampleFormat::I32 => build_input_stream_typed::<i32, E>(device, config, writer, meter, samples, on_error),
        cpal::SampleFormat::F32 => build_input_stream_typed::<f32, E>(device, config, writer, meter, samples, on_error),
        sample_format => Err(eyre!("Unsupported sample format '{}'", sample_format)),
    }
}

fn build_input_stream_typed<T, E>(
    device: &Device,
    config: SupportedStreamConfig,
    writer: WavWriterHandle,
    meter: Arc<LevelMeter>,
    samples: Arc<AtomicU64>,
    on_error: E,
) -> Result<Stream>
where
    T: SizedSample + hound::Sample + FromSample<T> + Mul<Output = T> + Copy,
    f32: FromSample<T>,
    E: FnMut(cpal::Error) + Send + 'static,
{
    let stream = device.build_input_stream(
        config.into(),
        move |data: &[T], _: &_| {
            meter.push(buffer_peak(data));
            samples.fetch_add(data.len() as u64, Ordering::Relaxed);
            write_input_data::<T, T>(data, &writer)
        },
        on_error,
        None,
    )?;
    Ok(stream)
}

pub(super) fn sample_format(format: cpal::SampleFormat) -> hound::SampleFormat {
    if format.is_float() {
        hound::SampleFormat::Float
    } else {
        hound::SampleFormat::Int
    }
}

pub(super) fn wav_spec_from_config(config: &SupportedStreamConfig) -> hound::WavSpec {
    hound::WavSpec {
        channels: config.channels() as _,
        sample_rate: config.sample_rate(),
        bits_per_sample: (config.sample_format().sample_size() * 8) as _,
        sample_format: sample_format(config.sample_format()),
    }
}

fn write_input_data<T, U>(input: &[T], writer: &WavWriterHandle)
where
    T: Sample,
    U: Sample + hound::Sample + FromSample<T> + Mul<Output = U> + Copy,
{
    if let Ok(mut guard) = writer.try_lock() {
        if let Some(writer) = guard.as_mut() {
            for &sample in input.iter() {
                let sample: U = U::from_sample(sample);
                writer.write_sample(sample).ok();
            }
        }
    }
}

/// Build a stream that only counts samples. The preflight uses it to find a microphone that
/// opens but never delivers audio; no writer, no meter, no track.
pub(super) fn build_probe_stream(device: &Device, config: SupportedStreamConfig, samples: Arc<AtomicU64>) -> Result<Stream> {
    match config.sample_format() {
        cpal::SampleFormat::I8 => build_probe_stream_typed::<i8>(device, config, samples),
        cpal::SampleFormat::I16 => build_probe_stream_typed::<i16>(device, config, samples),
        cpal::SampleFormat::I32 => build_probe_stream_typed::<i32>(device, config, samples),
        cpal::SampleFormat::F32 => build_probe_stream_typed::<f32>(device, config, samples),
        sample_format => Err(eyre!("Unsupported sample format '{}'", sample_format)),
    }
}

fn build_probe_stream_typed<T>(device: &Device, config: SupportedStreamConfig, samples: Arc<AtomicU64>) -> Result<Stream>
where
    T: SizedSample + 'static,
{
    let stream = device.build_input_stream(
        config.into(),
        move |data: &[T], _: &_| {
            samples.fetch_add(data.len() as u64, Ordering::Relaxed);
        },
        |error| tracing::warn!("Audio preflight stream reported an error: {error}"),
        None,
    )?;
    Ok(stream)
}

/// Open the cpal stream for one track and create its file.
#[allow(clippy::too_many_arguments)]
pub(super) fn start_cpal_track(
    device: &Device,
    config: SupportedStreamConfig,
    path: &Path,
    name: &str,
    app_handle: &AppHandle,
    samples: Arc<AtomicU64>,
    truncated: Arc<AtomicBool>,
    stopped: Arc<AtomicBool>,
    meter: Arc<LevelMeter>,
) -> Result<(WavWriterHandle, CaptureStream)> {
    let writer: WavWriterHandle = Arc::new(Mutex::new(Some(
        hound::WavWriter::create(path, wav_spec_from_config(&config)).context("Could not create the track file")?,
    )));
    let stream = build_track_stream(
        device,
        config,
        writer.clone(),
        meter,
        samples,
        truncated,
        stopped,
        name.to_string(),
        app_handle.clone(),
    )?;
    stream.play().context("Could not start the capture stream")?;
    Ok((writer, CaptureStream::Cpal(StreamHandle(stream))))
}

/// Start capture for a render endpoint. Windows uses WASAPI loopback, which cpal's own loopback
/// input path fails to deliver packets from on some endpoints.
#[cfg(windows)]
#[allow(clippy::too_many_arguments)]
pub(super) fn start_output_track(
    _device: &Device,
    _config: SupportedStreamConfig,
    path: &Path,
    name: &str,
    is_default_output: bool,
    app_handle: &AppHandle,
    samples: Arc<AtomicU64>,
    truncated: Arc<AtomicBool>,
    stopped: Arc<AtomicBool>,
    meter: Arc<LevelMeter>,
) -> Result<(WavWriterHandle, CaptureStream)> {
    let (stream, writer) = crate::cmd::audio_loopback::LoopbackStream::start(
        path.to_path_buf(),
        name.to_string(),
        is_default_output,
        meter,
        samples,
        truncated,
        stopped,
        app_handle.clone(),
    )?;
    Ok((writer, CaptureStream::Loopback(stream)))
}

/// Every other platform captures an output through cpal's own loopback input stream.
#[cfg(not(windows))]
#[allow(clippy::too_many_arguments)]
pub(super) fn start_output_track(
    device: &Device,
    config: SupportedStreamConfig,
    path: &Path,
    name: &str,
    _is_default_output: bool,
    app_handle: &AppHandle,
    samples: Arc<AtomicU64>,
    truncated: Arc<AtomicBool>,
    stopped: Arc<AtomicBool>,
    meter: Arc<LevelMeter>,
) -> Result<(WavWriterHandle, CaptureStream)> {
    start_cpal_track(device, config, path, name, app_handle, samples, truncated, stopped, meter)
}

/// The lost-device probe's exit handshake: release the token, then re-take it when an error arrived
/// during the last window. Returns true when this thread owns the token again and must keep probing.
fn reprobe_needed(checking: &AtomicBool, pending: &AtomicBool) -> bool {
    checking.store(false, Ordering::Release);
    pending.swap(false, Ordering::AcqRel) && !checking.swap(true, Ordering::AcqRel)
}

/// Build the cpal stream for one track, including the lost-device probe.
///
/// A cpal error only arms the probe: the probe ends the track when the sample counter stopped and
/// the device left the enumeration. Everything else keeps the track alive.
#[allow(clippy::too_many_arguments)]
fn build_track_stream(
    device: &Device,
    config: SupportedStreamConfig,
    writer: WavWriterHandle,
    meter: Arc<LevelMeter>,
    samples: Arc<AtomicU64>,
    truncated: Arc<AtomicBool>,
    stopped: Arc<AtomicBool>,
    name: String,
    app_handle: AppHandle,
) -> Result<Stream> {
    // A lost device ends only its own track. The error callback sets the truncated flag,
    // finalizes the writer (the stop path then finds None) and names the device for the UI;
    // every other stream keeps running.
    let lost_writer = writer.clone();
    let lost_truncated = truncated.clone();
    let lost_samples = samples.clone();
    let lost_name = name;
    let lost_app = app_handle;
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
    build_input_stream(device, config, writer, meter, samples, move |error| {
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
        let stopped = stopped.clone();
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
    })
}

#[cfg(test)]
mod tests {
    use super::buffer_peak;

    #[test]
    fn silence_yields_a_zero_peak_and_loudness_is_clamped() {
        assert_eq!(buffer_peak::<f32>(&[0.0; 8]), 0.0);
        assert_eq!(buffer_peak::<f32>(&[2.0, -1.0]), 1.0);
    }
}
