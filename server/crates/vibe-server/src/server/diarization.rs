/// The Nemotron-3-Diarization GGUF architecture, served by the native GGML
/// stack in the vibe-diarize-native helper until the diarizer moves in-process.
const NATIVE_ARCHITECTURE: &str = "nemotron3_diar";

#[derive(Debug, Clone)]
pub struct Segment {
    pub start: f64,
    pub end: f64,
    pub speaker_id: usize,
}

/// The helper binary beside the server, shared with the embedding mode.
pub(crate) fn helper_path() -> anyhow::Result<std::path::PathBuf> {
    native::helper_path()
}

/// Waits for a helper, killing it once `timeout` passes.
pub(crate) fn wait_with_deadline(
    child: &mut std::process::Child,
    timeout: std::time::Duration,
) -> anyhow::Result<std::process::ExitStatus> {
    native::wait_with_deadline(child, timeout)
}

/// Diarizes a Nemotron-3-Diarization export. Every other diarization
/// architecture is retired with the C++ engine that hosted it and yields no
/// speakers, with a warning that names it.
///
/// The server's speaker ids are one-based along the whole path: the
/// diarization engine's ids below, the planner's chunk speaker sets, and the
/// transcript's `speaker` fields all use 1 for the first speaker, and 0 means
/// "unattributed". `format::speaker_label` prints the id unchanged.
pub fn diarize(model_path: &str, samples: &[f32]) -> Vec<Segment> {
    if !native_diarization(model_path) {
        let architecture = crate::engine::gguf_architecture(model_path).unwrap_or_else(|| "unknown".to_owned());
        tracing::warn!("unsupported diarization architecture {architecture}; skipping speakers");
        return Vec::new();
    }
    diarize_native(model_path, samples)
}

/// Whether the GGUF at `model_path` is a Nemotron-3-Diarization export, read
/// from the container header alone.
pub(crate) fn native_diarization(model_path: &str) -> bool {
    crate::engine::gguf_architecture(model_path).as_deref() == Some(NATIVE_ARCHITECTURE)
}

/// Nemotron-3-Diarization GGUFs on the native GGML stack, in the
/// vibe-diarize-native helper beside the executable. The helper numbers
/// speakers from 0; [`one_based`] shifts them to the server's contract.
fn diarize_native(model_path: &str, samples: &[f32]) -> Vec<Segment> {
    let result = native::run(model_path, samples);
    match result {
        Ok(mut segments) => {
            for segment in &mut segments {
                segment.speaker_id = one_based(segment.speaker_id);
            }
            segments
        }
        Err(err) => {
            tracing::warn!("diarization failed, skipping speakers: {err:#}");
            Vec::new()
        }
    }
}

/// The one-based id the rest of the server uses, from an engine that numbers
/// its turns from zero. transcribe.cpp already reports `[1, max_speakers]` and
/// must not pass through here.
fn one_based(engine_id: usize) -> usize {
    engine_id + 1
}

/// The process boundary to vibe-diarize-native: samples go over as a mono
/// 16 kHz float WAV, segments come back as JSON. Kept in one place so the
/// helper's contract has exactly one description.
mod native {
    use std::io::Read;
    use std::process::{Child, Command, ExitStatus, Stdio};
    use std::time::{Duration, Instant};

    use anyhow::Context as _;

    use super::Segment;

    #[cfg(target_os = "windows")]
    const HELPER: &str = "vibe-diarize-native.exe";
    #[cfg(not(target_os = "windows"))]
    const HELPER: &str = "vibe-diarize-native";

    /// A whole recording is diarized in one helper call, so the deadline has to
    /// leave room for a long meeting on a CPU. It exists to break a hung helper
    /// — a stuck GPU driver would otherwise block the request forever while it
    /// holds the model lease — not to bound normal work.
    const HELPER_TIMEOUT: Duration = Duration::from_secs(1800);
    const HELPER_POLL: Duration = Duration::from_millis(200);

    #[derive(serde::Deserialize)]
    struct NativeSegment {
        start: f64,
        end: f64,
        speaker: usize,
    }

    pub fn run(model_path: &str, samples: &[f32]) -> anyhow::Result<Vec<Segment>> {
        let helper = helper_path()?;
        let wav = tempfile::NamedTempFile::new()?;
        write_wav(wav.path(), samples)?;
        let mut child = Command::new(&helper)
            .arg(model_path)
            .arg(wav.path())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .with_context(|| format!("running {} failed", helper.display()))?;
        // Drain both pipes on their own threads: a helper that writes more
        // than a pipe buffer must not look hung to the deadline below.
        let stdout = drain(child.stdout.take().context("helper stdout is unavailable")?);
        let stderr = drain(child.stderr.take().context("helper stderr is unavailable")?);
        let status =
            wait_with_deadline(&mut child, HELPER_TIMEOUT).with_context(|| format!("running {} failed", helper.display()))?;
        let stdout = stdout.join().unwrap_or_default();
        let stderr = stderr.join().unwrap_or_default();
        if !status.success() {
            anyhow::bail!(
                "vibe-diarize-native exited {}: {}",
                status,
                String::from_utf8_lossy(&stderr).trim()
            );
        }
        let native: Vec<NativeSegment> = serde_json::from_slice(&stdout)?;
        Ok(native
            .into_iter()
            .map(|segment| Segment {
                start: segment.start,
                end: segment.end,
                speaker_id: segment.speaker,
            })
            .collect())
    }

    /// Read one of the helper's pipes to the end on a thread of its own.
    fn drain(mut reader: impl Read + Send + 'static) -> std::thread::JoinHandle<Vec<u8>> {
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            let _ = reader.read_to_end(&mut bytes);
            bytes
        })
    }

    /// Wait for `child`, killing it once `timeout` passes. Returns the exit
    /// status so the caller can report a helper that failed on its own.
    pub(super) fn wait_with_deadline(child: &mut Child, timeout: Duration) -> anyhow::Result<ExitStatus> {
        let deadline = Instant::now() + timeout;
        loop {
            if let Some(status) = child.try_wait()? {
                return Ok(status);
            }
            if Instant::now() >= deadline {
                let _ = child.kill();
                let _ = child.wait();
                anyhow::bail!("helper did not finish within {timeout:?} and was killed");
            }
            std::thread::sleep(HELPER_POLL);
        }
    }

    pub(super) fn helper_path() -> anyhow::Result<std::path::PathBuf> {
        let dir = std::env::current_exe()
            .ok()
            .and_then(|exe| exe.parent().map(|dir| dir.to_owned()))
            .ok_or_else(|| anyhow::anyhow!("cannot resolve the executable directory"))?;
        Ok(dir.join(HELPER))
    }

    fn write_wav(path: &std::path::Path, samples: &[f32]) -> anyhow::Result<()> {
        let spec = hound::WavSpec {
            channels: 1,
            sample_rate: 16_000,
            bits_per_sample: 32,
            sample_format: hound::SampleFormat::Float,
        };
        let mut writer = hound::WavWriter::create(path, spec)?;
        for sample in samples {
            writer.write_sample(*sample)?;
        }
        writer.finalize()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_architecture_picks_the_engine() {
        let dir = tempfile::tempdir().expect("tempdir");
        let nemotron = dir.path().join("nemotron.gguf");
        let sortformer = dir.path().join("sortformer.gguf");
        std::fs::write(&nemotron, gguf_header("nemotron3_diar")).expect("write");
        std::fs::write(&sortformer, gguf_header("sortformer")).expect("write");

        assert!(native_diarization(nemotron.to_str().expect("utf-8 path")));
        assert!(!native_diarization(sortformer.to_str().expect("utf-8 path")));
    }

    #[test]
    fn a_missing_helper_skips_speakers_without_panicking() {
        // A Nemotron file with no helper beside the test binary is the
        // packaging-failure path; it must warn and continue, not abort.
        let dir = tempfile::tempdir().expect("tempdir");
        let nemotron = dir.path().join("nemotron.gguf");
        std::fs::write(&nemotron, gguf_header("nemotron3_diar")).expect("write");
        assert!(diarize(nemotron.to_str().expect("utf-8 path"), &[]).is_empty());
    }

    #[test]
    fn two_native_speakers_keep_two_distinct_labels() {
        // The native helper numbers its turns from 0. The planner sees ids 1
        // and 2 and the markdown labels print them unchanged, so speakers 0
        // and 1 are never collapsed into one label.
        let speaker_ids = [0usize, 1].map(one_based);
        let labels: Vec<String> = speaker_ids
            .iter()
            .map(|id| crate::server::format::speaker_label(*id))
            .collect();
        assert_eq!(labels, ["Speaker 1", "Speaker 2"]);
    }

    #[test]
    fn a_retired_diarization_architecture_yields_no_speakers() {
        // Sortformer left with the C++ engine: a selection that still names it
        // warns and continues without speakers instead of failing the request.
        let dir = tempfile::tempdir().expect("tempdir");
        let sortformer = dir.path().join("sortformer.gguf");
        std::fs::write(&sortformer, gguf_header("sortformer")).expect("write");
        assert!(diarize(sortformer.to_str().expect("utf-8 path"), &[]).is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn a_hung_helper_is_killed_at_the_deadline() {
        let mut child = std::process::Command::new("sleep")
            .arg("60")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .expect("spawn a hanging child");
        let started = std::time::Instant::now();
        let error = native::wait_with_deadline(&mut child, std::time::Duration::from_millis(100)).expect_err("the child hangs");
        assert!(error.to_string().contains("killed"), "{error}");
        assert!(
            started.elapsed() < std::time::Duration::from_secs(10),
            "the wait returned at its deadline"
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_finished_helper_reports_its_status() {
        let mut child = std::process::Command::new("true")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .expect("spawn");
        let status = native::wait_with_deadline(&mut child, std::time::Duration::from_secs(10)).expect("finishes");
        assert!(status.success());
    }

    /// A minimal GGUF container whose only metadata key is the architecture.
    fn gguf_header(architecture: &str) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(b"GGUF");
        out.extend_from_slice(&3u32.to_le_bytes()); // version
        out.extend_from_slice(&0u64.to_le_bytes()); // tensor count
        out.extend_from_slice(&1u64.to_le_bytes()); // kv count
        let key = b"general.architecture";
        out.extend_from_slice(&(key.len() as u64).to_le_bytes());
        out.extend_from_slice(key);
        out.extend_from_slice(&8u32.to_le_bytes()); // string
        out.extend_from_slice(&(architecture.len() as u64).to_le_bytes());
        out.extend_from_slice(architecture.as_bytes());
        out
    }
}
