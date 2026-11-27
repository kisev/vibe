//! System audio capture for Windows render endpoints.
//!
//! cpal's WASAPI loopback path (`build_input_stream` on a render device) starts its stream but
//! then delivers no packets on some endpoints: the render endpoint plays the call while the track
//! stays a bare WAV header. This module drives the same loopback through the `wasapi` crate
//! directly — shared mode, event-driven, one thread per stream — and writes the endpoint's native
//! mix format into the track file the recorder already owns.
//!
//! The matching and silence helpers stay platform-independent so they can be unit tested on
//! Linux; everything that touches COM is gated to Windows.

#[cfg(any(windows, test))]
use crate::cmd::audio_capture::WavWriterHandle;
#[cfg(any(windows, test))]
use std::time::Duration;

/// How long a loopback track may deliver nothing before the UI is told once. The stream stays
/// open: an endpoint that has not rendered yet may still deliver the rest of the call.
#[cfg(any(windows, test))]
const SILENT_AFTER: Duration = Duration::from_secs(20);

/// The reason a preflight gives for a microphone that opened but delivered nothing.
const NO_SAMPLES_REASON: &str = "no audio samples arrived";

/// A source that delivered no samples in the preflight window is not a usable track.
pub(crate) fn missing_samples_reason(samples: u64) -> Option<&'static str> {
    (samples == 0).then_some(NO_SAMPLES_REASON)
}

/// cpal's display form appends the endpoint type to the Windows friendly name
/// (` [Headphones]`, ` [Speaker]`, ` [Microphone]`); WASAPI's `get_friendlyname()` is the bare
/// name. Normalize both sides to the part they agree on: trim, then drop one trailing bracketed
/// suffix.
#[cfg(any(windows, test))]
pub(crate) fn normalize_device_name(name: &str) -> String {
    let trimmed = name.trim();
    let without_suffix = match (trimmed.ends_with(']'), trimmed.rfind('[')) {
        (true, Some(start)) => trimmed[..start].trim_end(),
        _ => trimmed,
    };
    without_suffix.to_string()
}

/// Whether a cpal device name refers to the same endpoint as a WASAPI friendly name.
///
/// cpal's name is usually the friendly name plus a type suffix, so the normalized forms match
/// exactly. When they do not, a prefix or containment match is accepted: cpal may add an
/// interface (` via Bluetooth`) that the friendly name does not carry. A containment below a few
/// characters is too weak to identify an endpoint reliably.
#[cfg(any(windows, test))]
pub(crate) fn device_names_match(cpal_name: &str, wasapi_name: &str) -> bool {
    let cpal = normalize_device_name(cpal_name).to_lowercase();
    let wasapi = normalize_device_name(wasapi_name).to_lowercase();
    if cpal.is_empty() || wasapi.is_empty() {
        return false;
    }
    if cpal == wasapi {
        return true;
    }
    let (shorter, longer) = if cpal.len() <= wasapi.len() {
        (&cpal, &wasapi)
    } else {
        (&wasapi, &cpal)
    };
    shorter.len() >= MIN_CONTAINMENT_LEN && longer.contains(shorter.as_str())
}

/// Shortest normalized name allowed to match by containment.
#[cfg(any(windows, test))]
const MIN_CONTAINMENT_LEN: usize = 4;

/// What the loopback watchdog should do about a track that has not delivered samples.
#[cfg(any(windows, test))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum SilenceVerdict {
    KeepWaiting,
    ReportSilent,
}

/// Report a loopback track once when it has delivered nothing for [`SILENT_AFTER`]. Samples may
/// arrive later, so the verdict never asks for the stream to be closed.
#[cfg(any(windows, test))]
pub(crate) fn silence_verdict(elapsed: Duration, samples: u64, reported: bool) -> SilenceVerdict {
    if !reported && samples == 0 && elapsed >= SILENT_AFTER {
        SilenceVerdict::ReportSilent
    } else {
        SilenceVerdict::KeepWaiting
    }
}

/// The sample encoding of the endpoint's mix format, as far as the WAV writer supports it.
#[cfg(any(windows, test))]
#[derive(Clone, Copy, Debug)]
pub(crate) enum SampleEncoding {
    Float32,
    Int16,
    Int32,
    Int8,
}

/// Append one packet to the track and return its peak for the level meter.
///
/// Platform-independent on purpose: the packet-to-WAV path is the part of loopback capture that
/// can be tested without an audio endpoint.
#[cfg(any(windows, test))]
pub(crate) fn write_packet(bytes: &[u8], encoding: SampleEncoding, writer: &WavWriterHandle) -> f32 {
    let Ok(mut guard) = writer.try_lock() else {
        return 0.0;
    };
    let Some(writer) = guard.as_mut() else {
        return 0.0;
    };
    let mut peak = 0.0f32;
    match encoding {
        SampleEncoding::Float32 => {
            for chunk in bytes.as_chunks::<4>().0 {
                let sample = f32::from_le_bytes(*chunk);
                peak = peak.max(sample.abs());
                writer.write_sample(sample).ok();
            }
        }
        SampleEncoding::Int16 => {
            for chunk in bytes.as_chunks::<2>().0 {
                let sample = i16::from_le_bytes(*chunk);
                peak = peak.max(sample.unsigned_abs() as f32 / i16::MAX as f32);
                writer.write_sample(sample).ok();
            }
        }
        SampleEncoding::Int32 => {
            for chunk in bytes.as_chunks::<4>().0 {
                let sample = i32::from_le_bytes(*chunk);
                peak = peak.max(sample.unsigned_abs() as f32 / i32::MAX as f32);
                writer.write_sample(sample).ok();
            }
        }
        SampleEncoding::Int8 => {
            for &byte in bytes {
                let sample = i8::from_le_bytes([byte]);
                peak = peak.max(sample.unsigned_abs() as f32 / i8::MAX as f32);
                writer.write_sample(sample).ok();
            }
        }
    }
    peak.min(1.0)
}

#[cfg(windows)]
pub(crate) use platform::LoopbackStream;

#[cfg(windows)]
mod platform {
    use super::{device_names_match, normalize_device_name, silence_verdict, write_packet, SampleEncoding, SilenceVerdict};
    use crate::cmd::audio_capture::WavWriterHandle;
    use crate::cmd::audio_levels::LevelMeter;
    use crate::error::LogError;
    use eyre::{eyre, Context, Result};
    use serde_json::json;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::mpsc::SyncSender;
    use std::sync::{Arc, Mutex};
    use std::time::Instant;
    use tauri::{AppHandle, Emitter};
    use wasapi::{
        AudioCaptureClient, AudioClient, Device, DeviceEnumerator, Direction, SampleType, StreamMode, WasapiError, WaveFormat,
    };

    /// Wait slice for the event handle: short enough to notice a stop request quickly, long
    /// enough that an idle endpoint is not polled hard.
    const EVENT_TIMEOUT_MS: u32 = 100;

    /// The capture thread reports its track file back once the stream is started, or the reason
    /// it could not start.
    type ReadySender = SyncSender<Result<WavWriterHandle, String>>;

    /// One loopback capture thread. COM objects never leave the thread that created them, so this
    /// handle only owns the stop flag and the join handle.
    pub(crate) struct LoopbackStream {
        stopped: Arc<AtomicBool>,
        thread: Option<std::thread::JoinHandle<()>>,
    }

    impl LoopbackStream {
        /// Open the endpoint, start capturing, and return once the first packet can arrive.
        ///
        /// The WAV file is created on the capture thread because its mix format is only known
        /// there; the writer handle comes back through the ready channel.
        #[allow(clippy::too_many_arguments)]
        pub(crate) fn start(
            path: PathBuf,
            name: String,
            is_default_output: bool,
            meter: Arc<LevelMeter>,
            samples: Arc<AtomicU64>,
            truncated: Arc<AtomicBool>,
            stopped: Arc<AtomicBool>,
            app_handle: AppHandle,
        ) -> Result<(Self, WavWriterHandle)> {
            let (ready_tx, ready_rx) = std::sync::mpsc::sync_channel(1);
            let thread_stopped = stopped.clone();
            let thread_name = name.clone();
            let thread = std::thread::Builder::new()
                .name(format!("loopback-{thread_name}"))
                .spawn(move || {
                    let mut ready = Some(ready_tx);
                    let outcome = run(
                        path,
                        thread_name,
                        is_default_output,
                        meter,
                        samples,
                        truncated,
                        thread_stopped,
                        app_handle,
                        &mut ready,
                    );
                    if let Err(error) = outcome {
                        // If the thread failed before the ready handshake, the constructor is
                        // still waiting; tell it why instead of leaving it blocked.
                        if let Some(ready) = ready {
                            ready.send(Err(format!("{error:#}"))).ok();
                        }
                        tracing::error!("Loopback capture failed: {error:#}");
                    }
                })
                .context("Could not spawn the loopback capture thread")?;

            match ready_rx.recv() {
                Ok(Ok(writer)) => Ok((
                    Self {
                        stopped,
                        thread: Some(thread),
                    },
                    writer,
                )),
                Ok(Err(message)) => {
                    thread.join().ok();
                    Err(eyre!(message))
                }
                Err(_) => {
                    thread.join().ok();
                    Err(eyre!("The loopback capture thread exited before it started"))
                }
            }
        }

        /// Ask the capture thread to stop and wait for it to finalize the track.
        pub(crate) fn stop(&mut self) {
            self.stopped.store(true, Ordering::Release);
            if let Some(thread) = self.thread.take() {
                if thread.join().is_err() {
                    tracing::error!("The loopback capture thread panicked");
                }
            }
        }
    }

    impl Drop for LoopbackStream {
        fn drop(&mut self) {
            self.stop();
        }
    }

    /// The capture thread's entry point. Returns only when the stream stopped.
    #[allow(clippy::too_many_arguments)]
    fn run(
        path: PathBuf,
        name: String,
        is_default_output: bool,
        meter: Arc<LevelMeter>,
        samples: Arc<AtomicU64>,
        truncated: Arc<AtomicBool>,
        stopped: Arc<AtomicBool>,
        app_handle: AppHandle,
        ready: &mut Option<ReadySender>,
    ) -> Result<()> {
        // COM lives on this thread; nothing created here is moved to another one.
        wasapi::initialize_mta()
            .ok()
            .context("Could not initialize COM for the loopback capture thread")?;
        let enumerator = DeviceEnumerator::new().context("Could not create the WASAPI device enumerator")?;
        let device = resolve_render_device(&enumerator, &name, is_default_output)?;
        let mut client = device
            .get_iaudioclient()
            .context("Could not open the audio client of the render endpoint")?;
        let format = client
            .get_mixformat()
            .context("Could not read the mix format of the render endpoint")?;
        let encoding = SampleEncoding::for_format(&format)?;

        let writer: WavWriterHandle = Arc::new(Mutex::new(Some(
            hound::WavWriter::create(&path, wav_spec(&format)).context("Could not create the loopback track file")?,
        )));
        // Every exit after this point finalizes the track, including an initialization failure.
        let finalizer = WriterFinalizer(writer.clone());

        let (event, capture) = prepare_stream(&mut client, &format)?;

        if let Some(ready) = ready.take() {
            ready.send(Ok(writer.clone())).ok();
        }

        let outcome = capture_packets(
            &client,
            &capture,
            &event,
            &format,
            encoding,
            &writer,
            &name,
            &samples,
            &truncated,
            &stopped,
            &meter,
            &app_handle,
        );
        client
            .stop_stream()
            .map_err(|error| eyre!("Could not stop the loopback stream: {error}"))
            .log_error();
        drop(finalizer);
        outcome
    }

    /// Initialize the shared-mode, event-driven loopback stream and start it.
    fn prepare_stream(client: &mut AudioClient, format: &WaveFormat) -> Result<(wasapi::Handle, AudioCaptureClient)> {
        let (default_period, _) = client
            .get_device_period()
            .context("Could not read the render endpoint period")?;
        // The endpoint is a render device; asking for Direction::Capture is what turns the
        // stream into the shared-mode loopback capture.
        let mode = StreamMode::EventsShared {
            autoconvert: false,
            buffer_duration_hns: default_period,
        };
        client
            .initialize_client(format, Direction::Capture, mode, None)
            .context("Could not initialize the loopback capture client")?;
        let event = client
            .set_get_eventhandle()
            .context("Could not create the loopback event handle")?;
        let capture = client
            .get_audiocaptureclient()
            .context("Could not get the loopback capture client")?;
        client.start_stream().context("Could not start the loopback capture stream")?;
        Ok((event, capture))
    }

    /// Read packets until a stop is requested. Event timeouts are normal for an idle endpoint and
    /// never end the stream; only a real read error does.
    #[allow(clippy::too_many_arguments)]
    fn capture_packets(
        client: &AudioClient,
        capture: &AudioCaptureClient,
        event: &wasapi::Handle,
        format: &WaveFormat,
        encoding: SampleEncoding,
        writer: &WavWriterHandle,
        name: &str,
        samples: &AtomicU64,
        truncated: &AtomicBool,
        stopped: &AtomicBool,
        meter: &LevelMeter,
        app_handle: &AppHandle,
    ) -> Result<()> {
        let buffer_frames = client.get_buffer_size().context("Could not read the loopback buffer size")? as usize;
        let bytes_per_frame = format.get_blockalign() as usize;
        let channels = format.get_nchannels() as usize;
        let mut buffer = vec![0u8; bytes_per_frame.max(1) * buffer_frames.max(1)];
        let started = Instant::now();
        let mut silent_reported = false;

        while !stopped.load(Ordering::Acquire) {
            match event.wait_for_event(EVENT_TIMEOUT_MS) {
                Ok(()) | Err(WasapiError::EventTimeout) => {}
                Err(error) => {
                    truncated.store(true, Ordering::Release);
                    return Err(eyre!("The loopback event wait failed: {error}"));
                }
            }

            loop {
                let frames = match capture.get_next_packet_size() {
                    Ok(Some(frames)) => frames,
                    Ok(None) => 0,
                    Err(error) => {
                        truncated.store(true, Ordering::Release);
                        return Err(eyre!("Could not read the loopback packet size: {error}"));
                    }
                };
                if frames == 0 {
                    break;
                }
                match capture.read_from_device(&mut buffer) {
                    Ok((frames, info)) => {
                        if frames == 0 {
                            break;
                        }
                        if info.flags.data_discontinuity {
                            tracing::debug!("Loopback track '{name}' reported a discontinuity");
                        }
                        let len = frames as usize * bytes_per_frame;
                        meter.push(write_packet(&buffer[..len], encoding, writer));
                        samples.fetch_add((frames as usize * channels) as u64, Ordering::Relaxed);
                    }
                    Err(error) => {
                        truncated.store(true, Ordering::Release);
                        return Err(eyre!("Could not read loopback samples: {error}"));
                    }
                }
            }

            let elapsed = started.elapsed();
            if silence_verdict(elapsed, samples.load(Ordering::Acquire), silent_reported) == SilenceVerdict::ReportSilent {
                silent_reported = true;
                tracing::warn!("Loopback track '{name}' received no audio after {elapsed:?}");
                app_handle
                    .emit("record_device_silent", json!({ "name": name }))
                    .map_err(|error| eyre!("{error:?}"))
                    .log_error();
            }
        }
        Ok(())
    }

    impl SampleEncoding {
        /// Map the endpoint's mix format to a WAV encoding the recorder can write.
        fn for_format(format: &WaveFormat) -> Result<Self> {
            let sample_type = format.get_subformat().context("Could not read the loopback sample type")?;
            match (sample_type, format.get_bitspersample()) {
                (SampleType::Float, 32) => Ok(Self::Float32),
                (SampleType::Int, 16) => Ok(Self::Int16),
                (SampleType::Int, 32) => Ok(Self::Int32),
                (SampleType::Int, 8) => Ok(Self::Int8),
                (sample_type, bits) => Err(eyre!(
                    "Unsupported loopback mix format: {sample_type} with {bits} bits per sample"
                )),
            }
        }
    }

    /// The track's WAV format mirrors the endpoint's native mix format.
    fn wav_spec(format: &WaveFormat) -> hound::WavSpec {
        hound::WavSpec {
            channels: format.get_nchannels(),
            sample_rate: format.get_samplespersec(),
            bits_per_sample: format.get_bitspersample(),
            sample_format: if matches!(format.get_subformat(), Ok(SampleType::Float)) {
                hound::SampleFormat::Float
            } else {
                hound::SampleFormat::Int
            },
        }
    }

    /// Pick the render endpoint behind a cpal device name.
    ///
    /// cpal appends the endpoint type to the Windows friendly name, so names are normalized and
    /// then matched with a prefix/containment fallback. When nothing matches, the WASAPI default
    /// render endpoint is used only for the selected default output; a non-default selection
    /// fails instead of silently capturing the wrong speakers.
    fn resolve_render_device(enumerator: &DeviceEnumerator, cpal_name: &str, is_default_output: bool) -> Result<Device> {
        let collection = enumerator
            .get_device_collection(Direction::Render)
            .context("Could not enumerate the render endpoints")?;
        let count = collection.get_nbr_devices().context("Could not count the render endpoints")?;

        let mut named = Vec::new();
        for index in 0..count {
            let device = collection
                .get_device_at_index(index)
                .context("Could not read a render endpoint")?;
            match device.get_friendlyname() {
                Ok(friendly) => named.push((index, friendly)),
                Err(error) => tracing::debug!("Skipping an unnamed render endpoint: {error}"),
            }
        }

        let wanted = normalize_device_name(cpal_name);
        // Exact names first, so a generic containment hit cannot shadow the real endpoint.
        let found = named
            .iter()
            .find(|(_, friendly)| normalize_device_name(friendly) == wanted)
            .or_else(|| named.iter().find(|(_, friendly)| device_names_match(cpal_name, friendly)));
        if let Some((index, friendly)) = found {
            tracing::info!("Capture device '{cpal_name}' matched render endpoint '{friendly}'");
            return collection
                .get_device_at_index(*index)
                .context("Could not open the matched render endpoint");
        }

        if is_default_output {
            let device = enumerator
                .get_default_device(Direction::Render)
                .context("Could not open the default render endpoint")?;
            let friendly = device.get_friendlyname().unwrap_or_else(|_| "(unnamed)".to_string());
            tracing::warn!("Capture device '{cpal_name}' did not match a render endpoint; using the default output '{friendly}'");
            return Ok(device);
        }

        Err(eyre!("No render endpoint matched '{cpal_name}'"))
    }

    /// Finalize the track when the capture thread exits, however it exits.
    struct WriterFinalizer(WavWriterHandle);

    impl Drop for WriterFinalizer {
        fn drop(&mut self) {
            if let Ok(mut guard) = self.0.lock() {
                if let Some(writer) = guard.take() {
                    if let Err(error) = writer.finalize() {
                        tracing::error!("Could not finalize the loopback track: {error}");
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{
        device_names_match, missing_samples_reason, normalize_device_name, silence_verdict, write_packet, SampleEncoding,
        SilenceVerdict,
    };
    use crate::cmd::audio_capture::WavWriterHandle;
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    #[test]
    fn the_cpal_endpoint_suffix_is_stripped_and_names_are_trimmed() {
        assert_eq!(
            normalize_device_name("Headphones (soundcore Sport X20) [Headphones]"),
            "Headphones (soundcore Sport X20)"
        );
        assert_eq!(
            normalize_device_name("  Speakers (Realtek(R) Audio) [Speaker]  "),
            "Speakers (Realtek(R) Audio)"
        );
        assert_eq!(
            normalize_device_name("Microphone (Logitech BRIO)"),
            "Microphone (Logitech BRIO)"
        );
        assert_eq!(normalize_device_name(""), "");
    }

    #[test]
    fn cpal_names_match_the_wasapi_friendly_name() {
        assert!(device_names_match(
            "Headphones (soundcore Sport X20) [Headphones]",
            "Headphones (soundcore Sport X20)"
        ));
        assert!(device_names_match(
            "Microphone Array (Realtek(R) Audio) [Microphone]",
            "Microphone Array (Realtek(R) Audio)"
        ));
        // Prefix/containment: cpal may carry an interface the friendly name does not.
        assert!(device_names_match(
            "Speakers (Realtek(R) Audio) [Speaker] via Bluetooth",
            "Speakers (Realtek(R) Audio)"
        ));
        assert!(device_names_match(
            "Speakers (Realtek(R) Audio)",
            "Speakers (Realtek(R) Audio)"
        ));
    }

    #[test]
    fn unrelated_or_empty_names_do_not_match() {
        assert!(!device_names_match(
            "Microphone (Logitech BRIO) [Microphone]",
            "Headphones (soundcore Sport X20)"
        ));
        assert!(!device_names_match("", "Speakers"));
        assert!(!device_names_match("Speakers", ""));
        // A one-letter containment is not a name match.
        assert!(!device_names_match("A", "AB"));
    }

    #[test]
    fn a_loopback_track_is_reported_silent_once_after_twenty_seconds() {
        assert_eq!(
            silence_verdict(Duration::from_secs(19), 0, false),
            SilenceVerdict::KeepWaiting
        );
        assert_eq!(
            silence_verdict(Duration::from_secs(20), 0, false),
            SilenceVerdict::ReportSilent
        );
        assert_eq!(silence_verdict(Duration::from_secs(40), 0, true), SilenceVerdict::KeepWaiting);
        assert_eq!(
            silence_verdict(Duration::from_secs(40), 1024, false),
            SilenceVerdict::KeepWaiting
        );
    }

    #[test]
    fn the_preflight_reason_names_the_missing_samples() {
        assert_eq!(missing_samples_reason(0), Some("no audio samples arrived"));
        assert_eq!(missing_samples_reason(1), None);
    }

    fn track_writer(name: &str, spec: hound::WavSpec) -> (WavWriterHandle, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!("vibe-loopback-{}-{name}.wav", std::process::id()));
        let writer: WavWriterHandle = Arc::new(Mutex::new(Some(hound::WavWriter::create(&path, spec).unwrap())));
        (writer, path)
    }

    fn finalize(writer: &WavWriterHandle) {
        let mut guard = writer.lock().unwrap();
        guard.take().unwrap().finalize().unwrap();
    }

    /// Removes the temp track on drop, so a failing assertion cannot leak it.
    struct TempTrack(std::path::PathBuf);

    impl Drop for TempTrack {
        fn drop(&mut self) {
            std::fs::remove_file(&self.0).ok();
        }
    }

    /// The sample type picks the spec, the encoding and the byte layout, so
    /// every width shares one roundtrip scaffolding.
    trait PacketSample: hound::Sample {
        fn flat_le(values: &[Self]) -> Vec<u8>;
        fn encoding() -> SampleEncoding;
        fn wav_spec() -> hound::WavSpec;
    }

    impl PacketSample for f32 {
        fn flat_le(values: &[Self]) -> Vec<u8> {
            values.iter().flat_map(|sample| sample.to_le_bytes()).collect()
        }
        fn encoding() -> SampleEncoding {
            SampleEncoding::Float32
        }
        fn wav_spec() -> hound::WavSpec {
            hound::WavSpec {
                channels: 1,
                sample_rate: 48_000,
                bits_per_sample: 32,
                sample_format: hound::SampleFormat::Float,
            }
        }
    }

    impl PacketSample for i16 {
        fn flat_le(values: &[Self]) -> Vec<u8> {
            values.iter().flat_map(|sample| sample.to_le_bytes()).collect()
        }
        fn encoding() -> SampleEncoding {
            SampleEncoding::Int16
        }
        fn wav_spec() -> hound::WavSpec {
            hound::WavSpec {
                channels: 1,
                sample_rate: 48_000,
                bits_per_sample: 16,
                sample_format: hound::SampleFormat::Int,
            }
        }
    }

    impl PacketSample for i32 {
        fn flat_le(values: &[Self]) -> Vec<u8> {
            values.iter().flat_map(|sample| sample.to_le_bytes()).collect()
        }
        fn encoding() -> SampleEncoding {
            SampleEncoding::Int32
        }
        fn wav_spec() -> hound::WavSpec {
            hound::WavSpec {
                channels: 1,
                sample_rate: 48_000,
                bits_per_sample: 32,
                sample_format: hound::SampleFormat::Int,
            }
        }
    }

    impl PacketSample for i8 {
        fn flat_le(values: &[Self]) -> Vec<u8> {
            values.iter().flat_map(|sample| sample.to_le_bytes()).collect()
        }
        fn encoding() -> SampleEncoding {
            SampleEncoding::Int8
        }
        fn wav_spec() -> hound::WavSpec {
            hound::WavSpec {
                channels: 1,
                sample_rate: 48_000,
                bits_per_sample: 8,
                sample_format: hound::SampleFormat::Int,
            }
        }
    }

    fn assert_packet_roundtrip<S>(name: &str, values: &[S], expected_peak: f32, tolerance: f32)
    where
        S: PacketSample + PartialEq + std::fmt::Debug,
    {
        let (writer, path) = track_writer(name, S::wav_spec());
        let _temp = TempTrack(path.clone());
        let bytes = S::flat_le(values);
        let peak = write_packet(&bytes, S::encoding(), &writer);
        assert!((peak - expected_peak).abs() < tolerance, "peak was {peak}");
        finalize(&writer);
        let mut reader = hound::WavReader::open(&path).unwrap();
        let read: Vec<S> = reader.samples::<S>().map(Result::unwrap).collect();
        assert_eq!(read, values);
    }

    #[test]
    fn a_float_packet_is_written_as_float_samples_with_its_peak() {
        assert_packet_roundtrip("float", &[0.5f32, -0.25, 0.125], 0.5, 1e-6);
    }

    #[test]
    fn an_int16_packet_is_written_as_int_samples_with_a_normalized_peak() {
        assert_packet_roundtrip("int16", &[i16::MAX, -i16::MAX / 2, 0], 1.0, 1e-4);
    }

    #[test]
    fn an_int32_packet_is_written_as_int_samples_with_a_normalized_peak() {
        assert_packet_roundtrip("int32", &[i32::MAX, -i32::MAX / 2, 0], 1.0, 1e-4);
    }

    #[test]
    fn an_int8_packet_is_written_as_int_samples_with_a_normalized_peak() {
        assert_packet_roundtrip("int8", &[i8::MAX, -i8::MAX / 2, 0], 1.0, 1e-4);
    }
}
