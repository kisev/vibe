//! Windows diagnostic: prove that system-audio loopback and the microphone record together.
//!
//! Run on the Windows host with `cargo run --release --example loopback_probe`. It plays a quiet
//! 440 Hz tone to the default output for two seconds while capturing the same endpoint through
//! the loopback path the recorder uses, and captures the default microphone at the same time.
//! Non-zero frames on both sides mean a call's two sides can be recorded on this machine;
//! zero loopback frames point at the endpoint, the driver or the audio service, not the app.

#[cfg(not(windows))]
fn main() {
    eprintln!("loopback_probe runs on Windows only");
}

#[cfg(windows)]
fn main() -> Result<(), Box<dyn std::error::Error>> {
    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
    use std::io::Write;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Arc;
    use std::time::{Duration, Instant};
    use wasapi::{initialize_mta, DeviceEnumerator, Direction, SampleType, StreamMode, WaveFormat};

    /// 0..1 amplitude of the test tone; quiet enough not to startle, loud enough to be captured.
    const AMPLITUDE: f32 = 0.05;
    const TONE_SECONDS: f32 = 2.0;
    const SAMPLE_RATE: u32 = 48_000;

    initialize_mta().ok()?;
    let enumerator = DeviceEnumerator::new()?;
    // An endpoint name (or a part of it) as the first argument picks that output; otherwise the
    // default one is used. This makes the probe check the exact device from a failed recording.
    let wanted = std::env::args().nth(1).map(|value| value.to_lowercase());
    let device = match wanted {
        Some(needle) => {
            let collection = enumerator.get_device_collection(Direction::Render)?;
            let count = collection.get_nbr_devices()?;
            let mut found = None;
            for index in 0..count {
                let candidate = collection.get_device_at_index(index)?;
                if let Ok(friendly) = candidate.get_friendlyname() {
                    if friendly.to_lowercase().contains(&needle) {
                        found = Some(candidate);
                        break;
                    }
                }
            }
            found.ok_or_else(|| format!("no render endpoint matched '{needle}'"))?
        }
        None => enumerator.get_default_device(Direction::Render)?,
    };
    eprintln!("Render endpoint: {}", device.get_friendlyname().unwrap_or_default());

    let mut client = device.get_iaudioclient()?;
    let format: WaveFormat = client.get_mixformat()?;
    let (period, _) = client.get_device_period()?;
    client.initialize_client(
        &format,
        Direction::Capture,
        StreamMode::EventsShared {
            autoconvert: false,
            buffer_duration_hns: period,
        },
        None,
    )?;
    let event = client.set_get_eventhandle()?;
    let capture = client.get_audiocaptureclient()?;
    client.start_stream()?;

    // A second device at the same time: the recorder captures microphones and the endpoint
    // together, so the probe proves that pairing, not just the loopback in isolation.
    let host = cpal::default_host();
    let mic_bytes = Arc::new(AtomicU64::new(0));
    let mut mic_stream = None;
    let mut mic_name = None;
    if let Some(mic) = host.default_input_device() {
        if let Ok(config) = mic.default_input_config() {
            let format = config.sample_format();
            let counter = mic_bytes.clone();
            let stream = mic.build_input_stream_raw(
                config.into(),
                format,
                move |data, _: &_| {
                    counter.fetch_add(data.len() as u64, Ordering::Relaxed);
                },
                |error| eprintln!("microphone stream error: {error}"),
                None,
            )?;
            stream.play()?;
            mic_name = mic.description().ok().map(|description| description.to_string());
            mic_stream = Some(stream);
        }
    }

    // Write a mono tone and play it on the default endpoint while the loopback capture runs.
    let tone_path = std::env::temp_dir().join(format!("vibe-loopback-probe-{}.wav", std::process::id()));
    {
        let spec = hound::WavSpec {
            channels: 1,
            sample_rate: SAMPLE_RATE,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let mut writer = hound::WavWriter::create(&tone_path, spec)?;
        let frames = (SAMPLE_RATE as f32 * TONE_SECONDS) as u32;
        for frame in 0..frames {
            let phase = 2.0 * std::f32::consts::PI * 440.0 * frame as f32 / SAMPLE_RATE as f32;
            writer.write_sample((phase.sin() * AMPLITUDE * i16::MAX as f32) as i16)?;
        }
        writer.finalize()?;
    }
    let tone_for_player = tone_path.clone();
    let player = std::thread::spawn(move || {
        let script = format!("(New-Object Media.SoundPlayer '{}').PlaySync()", tone_for_player.display());
        let _ = std::process::Command::new("powershell.exe")
            .args(["-NoProfile", "-Command", &script])
            .status();
    });

    let channels = format.get_nchannels() as usize;
    let blockalign = format.get_blockalign() as usize;
    let buffer_frames = client.get_buffer_size()? as usize;
    let mut buffer = vec![0u8; blockalign.max(1) * buffer_frames.max(1)];
    let is_float = matches!(format.get_subformat()?, SampleType::Float);
    let started = Instant::now();
    let mut counted = 0u64;
    let mut peak = 0.0f32;

    while started.elapsed() < Duration::from_secs(TONE_SECONDS as u64 + 1) {
        let _ = event.wait_for_event(200);
        loop {
            match capture.get_next_packet_size()? {
                Some(available) if available > 0 => {}
                _ => break,
            }
            let (read, _) = capture.read_from_device(&mut buffer)?;
            if read == 0 {
                break;
            }
            counted += read as u64;
            if is_float {
                let bytes = &buffer[..read as usize * blockalign];
                for chunk in bytes.chunks_exact(4) {
                    let sample = f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
                    peak = peak.max(sample.abs());
                }
            }
        }
    }
    client.stop_stream()?;
    if let Some(stream) = &mic_stream {
        stream.pause().ok();
    }
    let _ = player.join();
    std::fs::remove_file(&tone_path).ok();

    let mic_count = mic_bytes.load(Ordering::Relaxed);
    println!(
        "channels={channels} frames={counted} peak={peak:.4} microphone={} mic_bytes={mic_count}",
        mic_name.as_deref().unwrap_or("(none)")
    );
    let mut stderr = std::io::stderr();
    writeln!(stderr, "{counted} frames, peak {peak:.4}, mic {mic_count} bytes")?;
    if mic_stream.is_some() && mic_count == 0 {
        return Err("the microphone delivered no samples".into());
    }
    if counted == 0 {
        return Err("loopback delivered no frames".into());
    }
    if peak < AMPLITUDE / 4.0 {
        // Frames prove the stream; a zero peak can also mean the endpoint is muted (the capture
        // buffer is taken after the session mix, and some drivers apply mute before loopback).
        eprintln!("warning: loopback frames carried no tone (peak {peak:.4}); check endpoint mute/volume");
    }
    println!("loopback probe passed");
    Ok(())
}
