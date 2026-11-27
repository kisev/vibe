use chrono::Local;
use eyre::{bail, ContextCompat, Result};
use rand::distr::Alphanumeric;
use rand::RngExt;
use std::io::Read;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use which::which;

/// The error a cancelled pass ends with, so the caller can tell it apart from a failed one.
pub const NORMALIZE_CANCELLED: &str = "the audio pass was cancelled";

/// How often a cancellable pass asks whether the user cancelled it.
const CANCEL_POLL: std::time::Duration = std::time::Duration::from_millis(100);

pub fn get_local_time() -> String {
    let now = Local::now();
    now.format("%Y-%m-%d %H-%M-%S").to_string()
}

pub fn random_string(length: usize) -> String {
    rand::rng().sample_iter(&Alphanumeric).take(length).map(char::from).collect()
}

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(not(windows))]
const EXECUTABLE_NAME: &str = "ffmpeg";

#[cfg(windows)]
const EXECUTABLE_NAME: &str = "ffmpeg.exe";

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

pub fn get_vibe_temp_folder() -> PathBuf {
    use chrono::Local;
    let current_datetime = Local::now();
    let formatted_datetime = current_datetime.format("%Y-%m-%d").to_string();
    let dir = std::env::temp_dir().join(format!("vibe_temp_{}", formatted_datetime));
    if std::fs::create_dir_all(&dir).is_ok() {
        return dir;
    }
    std::env::temp_dir()
}

pub fn find_ffmpeg_path() -> Option<PathBuf> {
    if let Ok(path) = which(EXECUTABLE_NAME) {
        return Some(path);
    }

    let cwd = std::env::current_dir().ok()?;
    let ffmpeg_in_cwd = cwd.join(EXECUTABLE_NAME);
    if ffmpeg_in_cwd.is_file() && ffmpeg_in_cwd.exists() {
        return Some(ffmpeg_in_cwd);
    }

    if let Ok(exe_path) = std::env::current_exe() {
        let exe_folder = exe_path.parent()?;
        let ffmpeg_in_exe_folder = exe_folder.join(EXECUTABLE_NAME);
        if ffmpeg_in_exe_folder.exists() {
            return Some(ffmpeg_in_exe_folder);
        }
        #[cfg(target_os = "macos")]
        {
            let resources_folder = exe_folder.join("../Resources");
            let ffmpeg_in_resources = resources_folder.join(EXECUTABLE_NAME);
            if ffmpeg_in_resources.exists() {
                return Some(ffmpeg_in_resources);
            }
        }
    }

    None
}

pub fn normalize(input: PathBuf, output: PathBuf, additional_ffmpeg_args: Option<Vec<String>>) -> Result<()> {
    normalize_cancellable(input, output, additional_ffmpeg_args, &AtomicBool::new(false))
}

/// [`normalize`] that stops ffmpeg as soon as `cancel` is set, instead of holding the caller for
/// the length of the recording. The pass ends with [`NORMALIZE_CANCELLED`], which the caller can
/// report as a cancellation rather than a failed conversion.
pub fn normalize_cancellable(
    input: PathBuf,
    output: PathBuf,
    additional_ffmpeg_args: Option<Vec<String>>,
    cancel: &AtomicBool,
) -> Result<()> {
    let ffmpeg_path = find_ffmpeg_path().context("ffmpeg not found")?;
    tracing::debug!("ffmpeg path is {}", ffmpeg_path.display());

    let mut cmd = Command::new(ffmpeg_path);
    let cmd = cmd.stderr(Stdio::piped()).args([
        "-i",
        input.to_str().context("tostr")?,
        "-ar",
        "16000",
        "-ac",
        "1",
        "-c:a",
        "pcm_s16le",
    ]);

    cmd.args(additional_ffmpeg_args.unwrap_or_default());

    cmd.args([output.to_str().context("tostr")?, "-hide_banner", "-y", "-loglevel", "error"]);

    tracing::debug!("cmd: {:?}", cmd);

    let cmd = cmd.stdin(Stdio::null());

    #[cfg(windows)]
    let cmd = cmd.creation_flags(CREATE_NO_WINDOW);

    let mut pid = cmd.spawn()?;
    // Wait in short steps rather than blocking in `wait`: a pass over a long recording must be
    // interruptible, and a killed child leaves no output to keep.
    let status = loop {
        if let Some(status) = pid.try_wait()? {
            break status;
        }
        if cancel.load(Ordering::Relaxed) {
            let _ = pid.kill();
            let _ = pid.wait();
            bail!(NORMALIZE_CANCELLED);
        }
        std::thread::sleep(CANCEL_POLL);
    };
    if !status.success() {
        let mut stderr_output = String::new();
        if let Some(ref mut stderr) = pid.stderr {
            stderr.take(1000).read_to_string(&mut stderr_output)?;
        }
        bail!("unable to convert file: {:?} args: {:?}", stderr_output, cmd.get_args());
    }

    if !output.exists() {
        bail!("seems like ffmpeg failed for some reason. output not exists");
    }
    Ok(())
}

/// The filter graph that sums `inputs` tracks into one.
///
/// Track 0 is the master clock and is left untouched; every other track is resampled in periodic
/// blocks against it (`aresample` async), which is what keeps independently clocked devices from
/// drifting apart over a long meeting. `normalize=0` turns off amix's averaging, so a quiet
/// microphone keeps its level instead of being halved by a second source; the limiter supplies
/// the headroom that summing would otherwise spend on clipping.
fn mix_filter(inputs: usize) -> String {
    let mut filter = String::new();
    for input in 1..inputs {
        filter.push_str(&format!("[{input}:a]aresample=async=1:first_pts=0[t{input}];"));
    }
    filter.push_str("[0:a]");
    for input in 1..inputs {
        filter.push_str(&format!("[t{input}]"));
    }
    filter.push_str(&format!(
        "amix=inputs={inputs}:duration=longest:dropout_transition=0:normalize=0,alimiter=limit=0.97[mix]"
    ));
    filter
}

/// Sum every per-device track into `dst`. The tracks mix at their native rate/channel layout;
/// ffmpeg negotiates a common format for the graph, and `normalize()` still downmixes the result
/// to the 16 kHz mono project audio afterwards.
pub fn mix_wav_files(inputs: &[PathBuf], dst: PathBuf) -> Result<()> {
    if inputs.len() < 2 {
        bail!("a mix needs at least two tracks");
    }
    let ffmpeg_path = find_ffmpeg_path().context("ffmpeg not found")?;
    let mut cmd = Command::new(ffmpeg_path);
    for input in inputs {
        cmd.arg("-i").arg(input.to_str().context("tostr")?);
    }
    cmd.args([
        "-filter_complex",
        &mix_filter(inputs.len()),
        "-map",
        "[mix]",
        dst.to_str().context("tostr")?,
        "-hide_banner",
        "-y",
        "-loglevel",
        "error",
    ])
    .stdin(Stdio::null());

    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let mut pid = cmd.spawn()?;
    if !pid.wait()?.success() {
        bail!("unable to mix tracks");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::mix_filter;

    #[test]
    fn every_track_after_the_master_is_resampled_before_the_sum() {
        let filter = mix_filter(3);
        assert!(filter.starts_with("[1:a]aresample=async=1:first_pts=0[t1];[2:a]aresample=async=1:first_pts=0[t2];"));
        // The master is untouched: its first use is the bare input label.
        assert!(filter.contains("[0:a][t1][t2]amix=inputs=3"));
        assert!(filter.contains("normalize=0,alimiter=limit=0.97[mix]"));
    }

    #[test]
    fn two_tracks_need_one_resampler() {
        let filter = mix_filter(2);
        assert_eq!(filter, "[1:a]aresample=async=1:first_pts=0[t1];[0:a][t1]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0,alimiter=limit=0.97[mix]");
    }
}
