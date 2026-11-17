//! Capture plumbing shared by every recording stream.
//!
//! One stream is opened per selected device; this module only knows how to turn a cpal device
//! into a typed input stream that writes native-format samples to a WAV file. The recorder owns
//! the files, the mix and the device set; keeping the generic sample-format dispatch here leaves
//! `audio.rs` to orchestrate.

use super::audio_levels::LevelMeter;
use cpal::traits::DeviceTrait;
use cpal::{Device, FromSample, Sample, SizedSample, Stream, SupportedStreamConfig};
use eyre::{eyre, Result};
use std::fs::File;
use std::io::BufWriter;
use std::ops::Mul;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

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

#[cfg(test)]
mod tests {
    use super::buffer_peak;

    #[test]
    fn silence_yields_a_zero_peak_and_loudness_is_clamped() {
        assert_eq!(buffer_peak::<f32>(&[0.0; 8]), 0.0);
        assert_eq!(buffer_peak::<f32>(&[2.0, -1.0]), 1.0);
    }
}
