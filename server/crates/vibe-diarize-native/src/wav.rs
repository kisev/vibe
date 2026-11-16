//! Mono 16 kHz WAV I/O shared by the diarization and embedding modes.

use std::path::Path;

/// Mono 16 kHz audio scaled to [-1, 1). Integer samples are divided by their
/// own bit depth: hound sign-extends into `i32` without rescaling.
pub fn read_wav(path: &Path) -> anyhow::Result<Vec<f32>> {
    let mut reader = hound::WavReader::open(path)?;
    let spec = reader.spec();
    anyhow::ensure!(
        spec.sample_rate == 16_000 && spec.channels == 1,
        "expected mono 16 kHz audio, found {} ch {} Hz",
        spec.channels,
        spec.sample_rate
    );
    match spec.sample_format {
        hound::SampleFormat::Float => reader
            .samples::<f32>()
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| anyhow::anyhow!("wav decode: {error}")),
        hound::SampleFormat::Int => {
            anyhow::ensure!(
                matches!(spec.bits_per_sample, 8 | 16 | 24 | 32),
                "unsupported bit depth {}",
                spec.bits_per_sample
            );
            let scale = 1.0 / (1i64 << (spec.bits_per_sample - 1)) as f32;
            Ok(reader
                .samples::<i32>()
                .map(|sample| sample.map(|value| value as f32 * scale))
                .collect::<Result<Vec<_>, _>>()
                .map_err(|error| anyhow::anyhow!("wav decode: {error}"))?)
        }
    }
}

/// Writes mono 16 kHz PCM16, the format every browser audio element decodes.
pub fn write_wav(path: &Path, samples: &[f32]) -> anyhow::Result<()> {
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
