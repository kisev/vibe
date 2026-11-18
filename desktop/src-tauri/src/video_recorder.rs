//! Local video capture of the meeting browser's content window.
//!
//! The recorder is deliberately a thin ffmpeg driver: the platform compositor grabs a rectangle
//! of the live desktop around the browser window, ffmpeg encodes it, and the meeting's mixed
//! audio is muxed in afterwards. No page code, WebRTC permission or upload is involved.
//!
//! A window-title grab is not enough: browser content is GPU-composited, and gdigrab's window
//! mode then keeps returning the same still frame. Windows therefore captures the desktop through
//! D3D11 desktop duplication (`ddagrab`) and crops it to the window rectangle, with a
//! desktop-region `gdigrab` grab when the bundled ffmpeg has no `ddagrab`.
//!
//! One capture runs per browser session. Starting is explicit, and stopping is owned here so a
//! closed window or a stopped audio recording cannot leave the child process behind.

use crate::config::{DOCUMENTS_SUBFOLDER, STORE_FILENAME};
use once_cell::sync::Lazy;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Listener, Manager};
use tauri_plugin_store::StoreExt;

/// Emitted with a [`VideoRecordingState`] on every start, stop and failure. The chrome filters by
/// `session`, because every window listener sees the same event.
pub const STATE_EVENT: &str = "video-recording-state";
/// The projects folder key (same string as the frontend's `CONFIG_KEYS.projectsPath`).
const PROJECTS_KEY: &str = "transcription.projectsPath";
const FRAME_RATE: u32 = 15;
/// How long ffmpeg gets to write the MP4 trailer after the quit command before it is killed.
const STOP_GRACE: Duration = Duration::from_secs(5);

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoCaptureStatus {
    pub supported: bool,
    /// The platform grabber (`ddagrab`, `gdigrab`, `x11grab`, `avfoundation`), when one is available.
    pub backend: Option<String>,
    /// Why capture is unavailable; the bar shows this instead of recording an empty file.
    pub reason: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoRecordingState {
    pub session: u64,
    pub recording: bool,
    /// Epoch milliseconds, or null when idle.
    pub started_at: Option<u64>,
    /// Where the MP4 is being written; present while recording and after a successful stop.
    pub path: Option<String>,
    /// A failure the bar can show in place of the recording state.
    pub error: Option<String>,
}

impl VideoRecordingState {
    fn idle(session: u64) -> Self {
        Self {
            session,
            recording: false,
            started_at: None,
            path: None,
            error: None,
        }
    }
}

/// A platform capture source, described independently of how it is produced so the ffmpeg
/// argument builder can be tested for every platform on any host.
#[derive(Clone, Debug, PartialEq, Eq)]
// Each variant is constructed by the platform-specific `capture_source`; on any one host the
// other variants exist only for the argument tests.
#[allow(dead_code)]
pub(crate) enum CaptureSource {
    /// Windows: live desktop frames, cropped to the browser window rectangle. `ddagrab` uses
    /// D3D11 desktop duplication; `gdigrab` grabs the desktop region as a fallback.
    WindowsDesktop {
        x: i32,
        y: i32,
        width: u32,
        height: u32,
        backend: WindowsCaptureBackend,
    },
    /// Linux X11: x11grab captures a rectangle at the window's screen position.
    X11 {
        display: String,
        x: i32,
        y: i32,
        width: u32,
        height: u32,
    },
    /// macOS: avfoundation captures the screen, then crops it to the window rectangle.
    MacScreen {
        device: String,
        x: i32,
        y: i32,
        width: u32,
        height: u32,
    },
}

/// Which Windows desktop grabber ffmpeg will run.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
// Constructed only by the Windows capture source; the other hosts keep the argument tests.
#[allow(dead_code)]
pub(crate) enum WindowsCaptureBackend {
    /// D3D11 desktop duplication through ffmpeg's `ddagrab` filter source.
    Ddagrab,
    /// `gdigrab` over the whole desktop, limited to the window rectangle by input offsets.
    Gdigrab,
}

/// The crop/rectangle dimensions must be even for yuv420p, and a zero dimension would make
/// ffmpeg refuse the graph. Clamp to the smallest encodable rectangle.
fn even_dimension(value: u32) -> u32 {
    (value & !1).max(2)
}

fn non_negative(value: i32) -> i32 {
    value.max(0)
}

/// x11grab addresses the first screen of a display as `:0.0`; accept either spelling.
fn x11_input(display: &str, x: i32, y: i32) -> String {
    let screen = if display.contains('.') {
        display.to_string()
    } else {
        format!("{display}.0")
    };
    format!("{screen}+{x},{y}")
}

/// Sanitize the window rectangle for a crop/grab: even dimensions for yuv420p and a non-negative
/// origin (a window partially off the screen cannot be addressed by a negative offset).
fn capture_rectangle(x: i32, y: i32, width: u32, height: u32) -> (u32, u32, i32, i32) {
    (
        even_dimension(width),
        even_dimension(height),
        non_negative(x),
        non_negative(y),
    )
}

/// The complete ffmpeg argument list for one capture. Kept pure so the per-platform shapes are
/// pinned by tests rather than discovered on a call.
pub(crate) fn capture_args(source: &CaptureSource, output: &Path) -> Vec<String> {
    let mut args: Vec<String> = vec!["-hide_banner".into(), "-loglevel".into(), "error".into(), "-y".into()];
    match source {
        CaptureSource::WindowsDesktop {
            x,
            y,
            width,
            height,
            backend,
        } => {
            let (width, height, x, y) = capture_rectangle(*x, *y, *width, *height);
            match backend {
                WindowsCaptureBackend::Ddagrab => {
                    // `ddagrab` is a filter source: D3D11 desktop duplication gives live frames
                    // (a window-title grab returns one frame of GPU-composited content), then the
                    // rectangle is cropped in software before libx264 sees it.
                    args.extend([
                        "-filter_complex".into(),
                        format!(
                            "ddagrab=output_idx=0:framerate={FRAME_RATE},hwdownload,format=bgra,crop={width}:{height}:{x}:{y},scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p[v]"
                        ),
                        "-map".into(),
                        "[v]".into(),
                    ]);
                }
                WindowsCaptureBackend::Gdigrab => {
                    // The bundled ffmpeg may predate `ddagrab`; a desktop grab with an input
                    // offset still takes live composited frames, unlike `title=`.
                    args.extend([
                        "-f".into(),
                        "gdigrab".into(),
                        "-framerate".into(),
                        FRAME_RATE.to_string(),
                        "-offset_x".into(),
                        x.to_string(),
                        "-offset_y".into(),
                        y.to_string(),
                        "-video_size".into(),
                        format!("{width}x{height}"),
                        "-i".into(),
                        "desktop".into(),
                    ]);
                }
            }
        }
        CaptureSource::X11 {
            display,
            x,
            y,
            width,
            height,
        } => {
            let width = even_dimension(*width);
            let height = even_dimension(*height);
            args.extend([
                "-f".into(),
                "x11grab".into(),
                "-framerate".into(),
                FRAME_RATE.to_string(),
                "-video_size".into(),
                format!("{width}x{height}"),
                "-i".into(),
                x11_input(display, non_negative(*x), non_negative(*y)),
            ]);
        }
        CaptureSource::MacScreen {
            device,
            x,
            y,
            width,
            height,
        } => {
            let width = even_dimension(*width);
            let height = even_dimension(*height);
            args.extend([
                "-f".into(),
                "avfoundation".into(),
                "-framerate".into(),
                FRAME_RATE.to_string(),
                "-i".into(),
                format!("{device}:none"),
                "-vf".into(),
                format!(
                    "crop={width}:{height}:{}:{},scale=trunc(iw/2)*2:trunc(ih/2)*2",
                    non_negative(*x),
                    non_negative(*y)
                ),
            ]);
        }
    }
    // libx264 with yuv420p rejects odd dimensions; a window can be any size, so round down.
    if !args.iter().any(|argument| argument == "-vf" || argument == "-filter_complex") {
        args.extend(["-vf".into(), "scale=trunc(iw/2)*2:trunc(ih/2)*2".into()]);
    }
    args.extend([
        "-c:v".into(),
        "libx264".into(),
        "-preset".into(),
        "ultrafast".into(),
        "-crf".into(),
        "28".into(),
        "-pix_fmt".into(),
        "yuv420p".into(),
        "-movflags".into(),
        "+faststart".into(),
        output.to_string_lossy().into_owned(),
    ]);
    args
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0)
}

fn wayland_session() -> bool {
    let session_type = std::env::var("XDG_SESSION_TYPE").unwrap_or_default();
    if session_type.eq_ignore_ascii_case("wayland") {
        return true;
    }
    let wayland = std::env::var_os("WAYLAND_DISPLAY").is_some_and(|value| !value.is_empty());
    let x11 = std::env::var_os("DISPLAY").is_some_and(|value| !value.is_empty());
    wayland && !x11
}

/// The platform's capture backend and whether it can run right now.
pub fn capture_status() -> VideoCaptureStatus {
    let unsupported = |reason: &str| VideoCaptureStatus {
        supported: false,
        backend: None,
        reason: Some(reason.to_string()),
    };
    if crate::ffmpeg::find_ffmpeg_path().is_none() {
        return unsupported("ffmpeg was not found, so video cannot be captured.");
    }
    #[cfg(target_os = "windows")]
    {
        let backend = match crate::ffmpeg::find_ffmpeg_path() {
            Some(ffmpeg) if windows_ddagrab_available(&ffmpeg) => "ddagrab",
            _ => "gdigrab",
        };
        VideoCaptureStatus {
            supported: true,
            backend: Some(backend.into()),
            reason: None,
        }
    }
    #[cfg(target_os = "linux")]
    {
        if wayland_session() {
            return unsupported(
                "This Wayland session does not expose window capture to ffmpeg. Sign in to an X11 session to record video.",
            );
        }
        if std::env::var_os("DISPLAY").is_none_or(|value| value.is_empty()) {
            return unsupported("No X11 display is available, so the window cannot be captured.");
        }
        VideoCaptureStatus {
            supported: true,
            backend: Some("x11grab".into()),
            reason: None,
        }
    }
    #[cfg(target_os = "macos")]
    {
        VideoCaptureStatus {
            supported: true,
            backend: Some("avfoundation".into()),
            reason: None,
        }
    }
    #[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
    {
        unsupported("Video capture is not implemented on this platform.")
    }
}

#[cfg(target_os = "windows")]
fn capture_source(app: &AppHandle, session: u64) -> Result<CaptureSource, String> {
    let window = app
        .get_window(&crate::meeting_browser::window_label(session))
        .ok_or_else(|| format!("Browser window for session {session} is not open"))?;
    let position = window
        .inner_position()
        .map_err(|error| format!("Could not read the browser window position: {error}"))?;
    let size = window
        .inner_size()
        .map_err(|error| format!("Could not read the browser window size: {error}"))?;
    let backend = match crate::ffmpeg::find_ffmpeg_path() {
        Some(ffmpeg) if windows_ddagrab_available(&ffmpeg) => WindowsCaptureBackend::Ddagrab,
        _ => WindowsCaptureBackend::Gdigrab,
    };
    Ok(CaptureSource::WindowsDesktop {
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
        backend,
    })
}

/// Whether the bundled ffmpeg exposes the D3D11 desktop-duplication filter. Probed once: the
/// sidecar does not change while the app runs.
#[cfg(target_os = "windows")]
fn windows_ddagrab_available(ffmpeg: &Path) -> bool {
    static AVAILABLE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *AVAILABLE.get_or_init(|| {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        Command::new(ffmpeg)
            .args(["-hide_banner", "-filters"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map(|output| String::from_utf8_lossy(&output.stdout).contains("ddagrab"))
            .unwrap_or(false)
    })
}

#[cfg(target_os = "linux")]
fn capture_source(app: &AppHandle, session: u64) -> Result<CaptureSource, String> {
    if wayland_session() {
        return Err("A Wayland session does not expose window capture to ffmpeg.".to_string());
    }
    let window = app
        .get_window(&crate::meeting_browser::window_label(session))
        .ok_or_else(|| format!("Browser window for session {session} is not open"))?;
    let position = window
        .inner_position()
        .map_err(|error| format!("Could not read the browser window position: {error}"))?;
    let size = window
        .inner_size()
        .map_err(|error| format!("Could not read the browser window size: {error}"))?;
    let display = std::env::var("DISPLAY").unwrap_or_else(|_| ":0".to_string());
    Ok(CaptureSource::X11 {
        display,
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
    })
}

#[cfg(target_os = "macos")]
fn capture_source(app: &AppHandle, session: u64) -> Result<CaptureSource, String> {
    let window = app
        .get_window(&crate::meeting_browser::window_label(session))
        .ok_or_else(|| format!("Browser window for session {session} is not open"))?;
    let position = window
        .inner_position()
        .map_err(|error| format!("Could not read the browser window position: {error}"))?;
    let size = window
        .inner_size()
        .map_err(|error| format!("Could not read the browser window size: {error}"))?;
    Ok(CaptureSource::MacScreen {
        // avfoundation names the display rather than a window; the crop narrows it to the call.
        device: "Capture screen 0".to_string(),
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
    })
}

#[cfg(not(any(target_os = "windows", target_os = "linux", target_os = "macos")))]
fn capture_source(_app: &AppHandle, _session: u64) -> Result<CaptureSource, String> {
    Err("Video capture is not implemented on this platform.".to_string())
}

/// The folder the MP4 lands in: the configured projects folder, then the documents default. It is
/// created on demand; a failure to create it is reported instead of silently writing to `/`.
fn output_folder(app: &AppHandle, projects_path: Option<String>) -> Result<PathBuf, String> {
    let configured = projects_path
        .map(PathBuf::from)
        .filter(|path| !path.as_os_str().is_empty())
        .or_else(|| {
            app.store(STORE_FILENAME)
                .ok()
                .and_then(|store| store.get(PROJECTS_KEY))
                .and_then(|value| value.as_str().map(PathBuf::from))
        })
        .or_else(|| {
            app.path()
                .document_dir()
                .ok()
                .map(|documents| documents.join(DOCUMENTS_SUBFOLDER))
        })
        .unwrap_or_else(std::env::temp_dir);
    std::fs::create_dir_all(&configured)
        .map_err(|error| format!("Could not create the projects folder {}: {error}", configured.display()))?;
    Ok(configured)
}

fn video_stem(recording_name: Option<&str>) -> String {
    let cleaned = recording_name
        .map(crate::cmd::files::sanitize_filename_stem)
        .filter(|name| !name.is_empty());
    cleaned.unwrap_or_else(|| format!("Video {}", crate::ffmpeg::get_local_time()))
}

struct Recorder {
    child: Child,
    output: PathBuf,
    started_at: u64,
}

static RECORDERS: Lazy<Mutex<HashMap<u64, Recorder>>> = Lazy::new(|| Mutex::new(HashMap::new()));

/// Sessions between the first click and the entry appearing in `RECORDERS`: two quick clicks must
/// not spawn two ffmpeg processes for one window.
static STARTING: Lazy<Mutex<HashSet<u64>>> = Lazy::new(|| Mutex::new(HashSet::new()));

struct StartingGuard(u64);

impl Drop for StartingGuard {
    fn drop(&mut self) {
        if let Ok(mut starting) = STARTING.lock() {
            starting.remove(&self.0);
        }
    }
}

fn emit_state(app: &AppHandle, state: &VideoRecordingState) {
    if let Err(error) = app.emit(STATE_EVENT, state) {
        tracing::warn!("could not emit the video recording state: {error}");
    }
}

fn spawn_capture(ffmpeg: &Path, source: &CaptureSource, output: &Path) -> Result<Child, String> {
    let args = capture_args(source, output);
    tracing::debug!(ffmpeg = %ffmpeg.display(), ?args, "starting video capture");
    let mut command = Command::new(ffmpeg);
    command
        .args(&args)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
        .spawn()
        .map_err(|error| format!("Could not start ffmpeg for video capture: {error}"))
}

/// Ask ffmpeg to quit so the MP4 trailer is written, wait for it, and only then kill it. Returns
/// the file path when the output survived the stop.
fn stop_child(mut child: Child, output: &Path) -> Result<(), String> {
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(b"q\n");
        let _ = stdin.flush();
    }
    let deadline = std::time::Instant::now() + STOP_GRACE;
    let mut status = None;
    while std::time::Instant::now() < deadline {
        match child.try_wait() {
            Ok(Some(finished)) => {
                status = Some(finished);
                break;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            Err(error) => return Err(format!("Could not wait for ffmpeg: {error}")),
        }
    }
    if status.is_none() {
        // A window closed during capture may not read stdin in time. Killing still keeps what was
        // written; the bar reports the abnormal stop rather than pretending it was clean.
        let _ = child.kill();
        let _ = child.wait();
        if output.is_file() && output.metadata().map(|meta| meta.len() > 0).unwrap_or(false) {
            tracing::warn!(path = %output.display(), "video capture was stopped abruptly; the MP4 may lack its index");
            return Ok(());
        }
        return Err("ffmpeg did not stop and produced no video file.".to_string());
    }
    let finished = status.expect("status is set");
    if !finished.success() {
        let mut detail = String::new();
        if let Some(stderr) = child.stderr.take() {
            let _ = stderr.take(2000).read_to_string(&mut detail);
        }
        // A failed capture must not leave an empty file that looks like a recording.
        if output.metadata().map(|meta| meta.len() == 0).unwrap_or(false) {
            let _ = std::fs::remove_file(output);
        }
        return Err(format!(
            "ffmpeg exited with {finished}{}",
            if detail.trim().is_empty() {
                String::new()
            } else {
                format!(": {}", detail.trim())
            }
        ));
    }
    if !output.is_file() {
        return Err("ffmpeg finished but wrote no video file.".to_string());
    }
    Ok(())
}

fn state_for(session: u64, recorder: &Recorder) -> VideoRecordingState {
    VideoRecordingState {
        session,
        recording: true,
        started_at: Some(recorder.started_at),
        path: Some(recorder.output.to_string_lossy().into_owned()),
        error: None,
    }
}

/// The outcome of adding the meeting's audio to a finished recording.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoMuxResult {
    /// The MP4 that now carries both streams.
    pub path: String,
    /// True when this call replaced the silent file with the muxed one.
    pub muxed: bool,
}

/// The second ffmpeg pass: copy the picture untouched and encode the meeting's mixed audio. The
/// picture and audio come from the same take, so `-shortest` trims whichever ends first instead
/// of leaving silence or a frozen tail.
pub(crate) fn mux_args(video: &Path, audio: &Path, output: &Path) -> Vec<String> {
    vec![
        "-hide_banner".into(),
        "-loglevel".into(),
        "error".into(),
        "-y".into(),
        "-i".into(),
        video.to_string_lossy().into_owned(),
        "-i".into(),
        audio.to_string_lossy().into_owned(),
        "-c:v".into(),
        "copy".into(),
        "-c:a".into(),
        "aac".into(),
        "-shortest".into(),
        "-movflags".into(),
        "+faststart".into(),
        output.to_string_lossy().into_owned(),
    ]
}

/// Replace `target` with `replacement` so no reader ever sees a half-written MP4. Windows does
/// not replace an existing file with `rename`, so the old file is parked as a rollback copy.
fn replace_file(replacement: &Path, target: &Path) -> Result<(), String> {
    match std::fs::rename(replacement, target) {
        Ok(()) => return Ok(()),
        Err(error) if !target.exists() => {
            return Err(format!("Could not replace {}: {error}", target.display()));
        }
        Err(_) => {}
    }
    let backup = target.with_file_name(format!(
        "{}.bak-{}",
        target.file_name().and_then(|name| name.to_str()).unwrap_or("video"),
        now_ms()
    ));
    std::fs::rename(target, &backup).map_err(|error| format!("Could not park the silent video {}: {error}", target.display()))?;
    match std::fs::rename(replacement, target) {
        Ok(()) => {
            let _ = std::fs::remove_file(&backup);
            Ok(())
        }
        Err(error) => {
            let _ = std::fs::rename(&backup, target);
            let _ = std::fs::remove_file(replacement);
            Err(format!("Could not replace {}: {error}", target.display()))
        }
    }
}

fn mux_with_ffmpeg(ffmpeg: &Path, video: &Path, audio: &Path) -> Result<VideoMuxResult, String> {
    if !video.is_file() {
        return Err(format!("The video {} does not exist.", video.display()));
    }
    if !audio.is_file() {
        return Err(format!("There is no audio recording to add to {}.", video.display()));
    }
    let stem = video.file_stem().and_then(|name| name.to_str()).unwrap_or("video");
    let temporary = video.with_file_name(format!("{stem}.mux-{}.mp4", now_ms()));
    let args = mux_args(video, audio, &temporary);
    tracing::debug!(ffmpeg = %ffmpeg.display(), ?args, "muxing meeting audio into the video");
    let mut command = Command::new(ffmpeg);
    command
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let child = command
        .spawn()
        .map_err(|error| format!("Could not start ffmpeg to mux the audio: {error}"))?;
    let output = child
        .wait_with_output()
        .map_err(|error| format!("Could not wait for the audio mux: {error}"))?;
    if !output.status.success() {
        let _ = std::fs::remove_file(&temporary);
        let detail = String::from_utf8_lossy(&output.stderr);
        let detail = detail.trim();
        return Err(if detail.is_empty() {
            format!("ffmpeg could not add the audio ({})", output.status)
        } else {
            format!("ffmpeg could not add the audio ({}): {detail}", output.status)
        });
    }
    if !temporary.is_file() || temporary.metadata().map(|meta| meta.len() == 0).unwrap_or(true) {
        let _ = std::fs::remove_file(&temporary);
        return Err("ffmpeg produced no muxed video.".to_string());
    }
    replace_file(&temporary, video)?;
    Ok(VideoMuxResult {
        path: video.to_string_lossy().into_owned(),
        muxed: true,
    })
}

/// Add the meeting's mixed audio to a stopped recording, replacing the silent MP4 atomically.
/// The caller passes the project copy of the audio once the meeting has been saved, so the file
/// is already durable and in its final folder.
#[tauri::command]
pub async fn mux_video_audio(video_path: String, audio_path: String) -> Result<VideoMuxResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let ffmpeg = crate::ffmpeg::find_ffmpeg_path().ok_or_else(|| "ffmpeg was not found".to_string())?;
        mux_with_ffmpeg(&ffmpeg, Path::new(&video_path), Path::new(&audio_path))
    })
    .await
    .map_err(|error| format!("Could not mux the meeting audio: {error}"))?
}

#[tauri::command]
pub fn video_capture_status() -> VideoCaptureStatus {
    capture_status()
}

#[tauri::command]
pub fn video_recording_state(session: u64) -> VideoRecordingState {
    RECORDERS
        .lock()
        .ok()
        .and_then(|recorders| recorders.get(&session).map(|recorder| state_for(session, recorder)))
        .unwrap_or_else(|| VideoRecordingState::idle(session))
}

/// Start capturing the session's content window. Idempotent: a second call while running returns
/// the live state instead of spawning a second ffmpeg.
#[tauri::command]
pub fn start_video_recording(
    app: AppHandle,
    session: u64,
    projects_path: Option<String>,
    recording_name: Option<String>,
) -> Result<VideoRecordingState, String> {
    if let Some(state) = RECORDERS
        .lock()
        .map_err(|_| "video recorder state is unavailable".to_string())?
        .get(&session)
        .map(|recorder| state_for(session, recorder))
    {
        return Ok(state);
    }
    {
        let mut starting = STARTING
            .lock()
            .map_err(|_| "video recorder state is unavailable".to_string())?;
        if !starting.insert(session) {
            return Err("A video capture is already starting for this window.".to_string());
        }
    }
    let _starting = StartingGuard(session);

    let status = capture_status();
    if !status.supported {
        return Err(status.reason.unwrap_or_else(|| "Video capture is unavailable.".to_string()));
    }
    let source = capture_source(&app, session)?;
    let ffmpeg = crate::ffmpeg::find_ffmpeg_path().ok_or_else(|| "ffmpeg was not found".to_string())?;
    let folder = output_folder(&app, projects_path)?;
    let stem = video_stem(recording_name.as_deref());
    let output = crate::cmd::files::available_path(&folder, &stem, "mp4");
    let child = spawn_capture(&ffmpeg, &source, &output)?;
    let recorder = Recorder {
        child,
        output,
        started_at: now_ms(),
    };
    let state = state_for(session, &recorder);
    RECORDERS
        .lock()
        .map_err(|_| "video recorder state is unavailable".to_string())?
        .insert(session, recorder);
    tracing::info!(session, path = %state.path.as_deref().unwrap_or_default(), "video capture started");
    emit_state(&app, &state);
    Ok(state)
}

/// Stop the session's capture, finalize the MP4, and report the outcome. Stopping an idle session
/// is a successful no-op, so the close and audio-stop paths can call it unconditionally.
pub fn stop_session(app: &AppHandle, session: u64) -> VideoRecordingState {
    let recorder = RECORDERS.lock().ok().and_then(|mut recorders| recorders.remove(&session));
    let Some(recorder) = recorder else {
        return VideoRecordingState::idle(session);
    };
    let path = recorder.output.clone();
    let started_at = recorder.started_at;
    let result = stop_child(recorder.child, &path);
    let state = match result {
        Ok(()) => {
            tracing::info!(session, path = %path.display(), "video capture finalized");
            VideoRecordingState {
                session,
                recording: false,
                started_at: Some(started_at),
                path: Some(path.to_string_lossy().into_owned()),
                error: None,
            }
        }
        Err(error) => {
            tracing::error!(session, %error, "video capture failed");
            VideoRecordingState {
                session,
                recording: false,
                started_at: Some(started_at),
                path: path.exists().then(|| path.to_string_lossy().into_owned()),
                error: Some(error),
            }
        }
    };
    emit_state(app, &state);
    state
}

/// Finalize on a helper thread. Window-close and audio-stop handlers run on the main thread, and
/// waiting up to [STOP_GRACE] there would freeze the app while ffmpeg writes its trailer.
pub fn stop_session_detached(app: &AppHandle, session: u64) {
    let app = app.clone();
    std::thread::spawn(move || {
        stop_session(&app, session);
    });
}

#[tauri::command]
pub async fn stop_video_recording(app: AppHandle, session: u64) -> VideoRecordingState {
    match tauri::async_runtime::spawn_blocking(move || stop_session(&app, session)).await {
        Ok(state) => state,
        Err(error) => VideoRecordingState {
            session,
            recording: false,
            started_at: None,
            path: None,
            error: Some(format!("Could not stop the video capture: {error}")),
        },
    }
}

/// Stop every capture (the audio recorder stopped or the app is shutting down). Each removal is
/// reported to its own chrome, and none of them holds up the caller.
fn stop_all(app: &AppHandle) {
    let sessions: Vec<u64> = RECORDERS
        .lock()
        .map(|recorders| recorders.keys().copied().collect())
        .unwrap_or_default();
    for session in sessions {
        stop_session_detached(app, session);
    }
}

/// Wire the lifecycle listeners once, at startup.
pub fn initialize(app: &AppHandle) {
    // The audio recorder broadcasts `stop_record` for every surface; video shares its lifetime.
    let stop_app = app.clone();
    app.listen("stop_record", move |_| stop_all(&stop_app));
    // A recording that ends on its own path (an error, or the recorder finalizing) must take the
    // video with it; a video-only capture never emits these, so it keeps running.
    let finish_app = app.clone();
    app.listen("record_finish", move |_| stop_all(&finish_app));
    let error_app = app.clone();
    app.listen("record_error", move |_| stop_all(&error_app));

    // A browser session that finalizes without its window (a failed build, a forced close) still
    // gets its capture stopped; the destroyed-window path stops it directly.
    let closed_app = app.clone();
    app.listen("meeting-browser-closed", move |event| {
        let session = serde_json::from_str::<serde_json::Value>(event.payload())
            .ok()
            .and_then(|payload| payload.get("session").and_then(serde_json::Value::as_u64));
        if let Some(session) = session {
            stop_session_detached(&closed_app, session);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ddagrab_captures_live_desktop_frames_cropped_to_the_window() {
        let args = capture_args(
            &CaptureSource::WindowsDesktop {
                x: 100,
                y: 50,
                width: 1101,
                height: 761,
                backend: WindowsCaptureBackend::Ddagrab,
            },
            Path::new(r"C:\Users\me\Vibe\Video.mp4"),
        );
        // Desktop duplication is a filter source, not a window-title grab: the graph produces
        // fresh frames and the crop narrows them to the browser window rectangle.
        let graph = args
            .windows(2)
            .find(|pair| pair[0] == "-filter_complex")
            .map(|pair| pair[1].as_str())
            .expect("a ddagrab filter graph");
        assert!(graph.starts_with("ddagrab=output_idx=0:framerate=15,"), "{graph}");
        assert!(graph.contains("hwdownload"), "{graph}");
        assert!(graph.contains("crop=1100:760:100:50"), "{graph}");
        assert!(graph.contains("format=yuv420p"), "{graph}");
        assert!(!graph.contains("title="), "{graph}");
        assert!(args.windows(2).any(|pair| pair[0] == "-map" && pair[1] == "[v]"));
        assert!(!args.iter().any(|argument| argument == "gdigrab"));
        assert!(args.windows(2).any(|pair| pair[0] == "-c:v" && pair[1] == "libx264"));
        assert_eq!(args.last().map(String::as_str), Some(r"C:\Users\me\Vibe\Video.mp4"));
    }

    #[test]
    fn gdigrab_fallback_grabs_the_desktop_region_not_the_window_title() {
        let args = capture_args(
            &CaptureSource::WindowsDesktop {
                x: -20,
                y: 30,
                width: 1201,
                height: 800,
                backend: WindowsCaptureBackend::Gdigrab,
            },
            Path::new(r"C:\Users\me\Vibe\Video.mp4"),
        );
        assert!(args.windows(2).any(|pair| pair[0] == "-f" && pair[1] == "gdigrab"));
        assert!(args.windows(2).any(|pair| pair[0] == "-i" && pair[1] == "desktop"));
        // A negative origin cannot be addressed; both dimensions are rounded to an even number.
        assert!(args.windows(2).any(|pair| pair[0] == "-offset_x" && pair[1] == "0"));
        assert!(args.windows(2).any(|pair| pair[0] == "-offset_y" && pair[1] == "30"));
        assert!(args.windows(2).any(|pair| pair[0] == "-video_size" && pair[1] == "1200x800"));
        assert!(!args.iter().any(|argument| argument.starts_with("title=")));
        // gdigrab's region can still be odd on a HiDPI screen; libx264 rejects that.
        assert!(args
            .windows(2)
            .any(|pair| pair[0] == "-vf" && pair[1] == "scale=trunc(iw/2)*2:trunc(ih/2)*2"));
    }

    #[test]
    fn muxing_copies_the_video_and_encodes_the_meeting_audio() {
        let args = mux_args(
            Path::new("/home/me/Vibe/Video.mp4"),
            Path::new("/home/me/Vibe/Meeting/audio.wav"),
            Path::new("/home/me/Vibe/Video.mux-1.mp4"),
        );
        assert_eq!(
            args,
            vec![
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-i",
                "/home/me/Vibe/Video.mp4",
                "-i",
                "/home/me/Vibe/Meeting/audio.wav",
                "-c:v",
                "copy",
                "-c:a",
                "aac",
                "-shortest",
                "-movflags",
                "+faststart",
                "/home/me/Vibe/Video.mux-1.mp4",
            ]
        );
    }

    #[test]
    fn x11grab_captures_the_window_rectangle() {
        let args = capture_args(
            &CaptureSource::X11 {
                display: ":0".into(),
                x: 100,
                y: 50,
                width: 1100,
                height: 761,
            },
            Path::new("/home/me/Vibe/Video.mp4"),
        );
        assert!(args.windows(2).any(|pair| pair[0] == "-f" && pair[1] == "x11grab"));
        assert!(args.windows(2).any(|pair| pair[0] == "-video_size" && pair[1] == "1100x760"));
        assert!(args.contains(&":0.0+100,50".to_string()));
    }

    #[test]
    fn avfoundation_captures_the_screen_and_crops_to_the_window() {
        let args = capture_args(
            &CaptureSource::MacScreen {
                device: "Capture screen 0".into(),
                x: -20,
                y: 30,
                width: 1201,
                height: 800,
            },
            Path::new("/Users/me/Vibe/Video.mp4"),
        );
        assert!(args.windows(2).any(|pair| pair[0] == "-f" && pair[1] == "avfoundation"));
        assert!(args.contains(&"Capture screen 0:none".to_string()));
        // Negative origins cannot be cropped; the rectangle starts at the screen edge and both
        // dimensions are rounded to an even number.
        assert!(args.contains(&"crop=1200:800:0:30,scale=trunc(iw/2)*2:trunc(ih/2)*2".to_string()));
    }

    #[test]
    fn the_output_name_is_derived_from_a_meeting_name_or_the_clock() {
        assert_eq!(video_stem(Some("Weekly sync")), "Weekly sync");
        assert_eq!(video_stem(Some("  ")), format!("Video {}", crate::ffmpeg::get_local_time()));
    }

    #[cfg(unix)]
    mod fake_ffmpeg {
        use super::*;
        use std::os::unix::fs::PermissionsExt;

        /// A stand-in that records its arguments, waits for ffmpeg's `q` on stdin, and then writes
        /// the output file. `exit_early` models a backend that refuses the source.
        fn fake_ffmpeg(dir: &Path, exit_early: Option<i32>) -> PathBuf {
            let args_file = dir.join("args.txt");
            let script = dir.join("ffmpeg");
            let body = match exit_early {
                Some(code) => format!("#!/bin/sh\nexit {code}\n"),
                None => format!(
                    "#!/bin/sh\nprintf '%s\\n' \"$@\" > '{}'\nfor last; do :; done\nwhile IFS= read -r line; do [ \"$line\" = q ] && break; done\nprintf 'mp4' > \"$last\"\n",
                    args_file.display()
                ),
            };
            std::fs::write(&script, body).unwrap();
            let mut permissions = std::fs::metadata(&script).unwrap().permissions();
            permissions.set_mode(0o755);
            std::fs::set_permissions(&script, permissions).unwrap();
            script
        }

        fn scratch(name: &str) -> PathBuf {
            let dir = std::env::temp_dir().join(format!("vibe-video-{name}-{}-{}", std::process::id(), now_ms()));
            std::fs::create_dir_all(&dir).unwrap();
            dir
        }

        #[test]
        fn a_clean_stop_writes_and_finalizes_the_file_for_each_platform_source() {
            let sources = [
                (
                    CaptureSource::WindowsDesktop {
                        x: 0,
                        y: 0,
                        width: 640,
                        height: 480,
                        backend: WindowsCaptureBackend::Ddagrab,
                    },
                    "ddagrab",
                ),
                (
                    CaptureSource::WindowsDesktop {
                        x: 0,
                        y: 0,
                        width: 640,
                        height: 480,
                        backend: WindowsCaptureBackend::Gdigrab,
                    },
                    "gdigrab",
                ),
                (
                    CaptureSource::X11 {
                        display: ":0".into(),
                        x: 0,
                        y: 0,
                        width: 640,
                        height: 480,
                    },
                    "x11grab",
                ),
                (
                    CaptureSource::MacScreen {
                        device: "Capture screen 0".into(),
                        x: 0,
                        y: 0,
                        width: 640,
                        height: 480,
                    },
                    "avfoundation",
                ),
            ];
            for (index, (source, backend)) in sources.into_iter().enumerate() {
                let dir = scratch(&format!("clean-{index}"));
                let ffmpeg = fake_ffmpeg(&dir, None);
                let args_log = dir.join("args.txt");
                let output = dir.join("Video.mp4");
                let child = spawn_capture(&ffmpeg, &source, &output).unwrap();
                stop_child(child, &output).unwrap();
                assert!(output.is_file(), "{backend}");
                let logged = std::fs::read_to_string(&args_log).unwrap();
                assert!(logged.contains(backend), "{backend}: {logged}");
                std::fs::remove_dir_all(&dir).ok();
            }
        }

        #[test]
        fn a_failing_backend_is_reported_and_leaves_no_empty_file() {
            let dir = scratch("fail");
            let ffmpeg = fake_ffmpeg(&dir, Some(3));
            let output = dir.join("Video.mp4");
            let child = spawn_capture(
                &ffmpeg,
                &CaptureSource::WindowsDesktop {
                    x: 0,
                    y: 0,
                    width: 640,
                    height: 480,
                    backend: WindowsCaptureBackend::Gdigrab,
                },
                &output,
            )
            .unwrap();
            let error = stop_child(child, &output).unwrap_err();
            assert!(error.contains("ffmpeg exited"), "{error}");
            assert!(!output.exists());
            std::fs::remove_dir_all(&dir).ok();
        }

        #[test]
        fn muxing_replaces_the_silent_video_atomically() {
            let dir = scratch("mux");
            let ffmpeg = fake_ffmpeg(&dir, None);
            let video = dir.join("Video.mp4");
            let audio = dir.join("audio.wav");
            std::fs::write(&video, b"silent").unwrap();
            std::fs::write(&audio, b"wav").unwrap();

            let result = mux_with_ffmpeg(&ffmpeg, &video, &audio).unwrap();
            assert!(result.muxed);
            assert_eq!(result.path, video.to_string_lossy());
            // The fake writes the output file: the silent MP4 was replaced, not appended to.
            assert_eq!(std::fs::read_to_string(&video).unwrap(), "mp4");
            let logged = std::fs::read_to_string(dir.join("args.txt")).unwrap();
            assert!(logged.contains("-c:a\naac"), "{logged}");
            assert!(logged.contains("-shortest"), "{logged}");
            assert!(!std::fs::read_dir(&dir)
                .unwrap()
                .filter_map(Result::ok)
                .any(|entry| entry.file_name().to_string_lossy().contains(".mux-")));
            std::fs::remove_dir_all(&dir).ok();
        }

        #[test]
        fn a_failed_mux_keeps_the_silent_video() {
            let dir = scratch("mux-fail");
            let video = dir.join("Video.mp4");
            let audio = dir.join("audio.wav");
            std::fs::write(&video, b"silent").unwrap();
            std::fs::write(&audio, b"wav").unwrap();
            let ffmpeg = fake_ffmpeg(&dir, Some(1));

            let error = mux_with_ffmpeg(&ffmpeg, &video, &audio).unwrap_err();
            assert!(error.contains("could not add the audio"), "{error}");
            assert_eq!(std::fs::read_to_string(&video).unwrap(), "silent");
            std::fs::remove_dir_all(&dir).ok();
        }

        #[test]
        fn a_mux_without_an_audio_take_is_refused_without_touching_the_video() {
            let dir = scratch("mux-no-audio");
            let ffmpeg = fake_ffmpeg(&dir, None);
            let video = dir.join("Video.mp4");
            std::fs::write(&video, b"silent").unwrap();

            let error = mux_with_ffmpeg(&ffmpeg, &video, &dir.join("missing.wav")).unwrap_err();
            assert!(error.contains("no audio recording"), "{error}");
            assert_eq!(std::fs::read_to_string(&video).unwrap(), "silent");
            std::fs::remove_dir_all(&dir).ok();
        }
    }
}
