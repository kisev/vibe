//! Local video capture of the meeting browser's content window.
//!
//! The recorder is deliberately a thin ffmpeg driver: the platform compositor grabs the window,
//! ffmpeg encodes it, and the file lands in the projects folder beside the meeting's audio. No
//! page code, WebRTC permission or upload is involved.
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
    /// The platform grabber (`gdigrab`, `x11grab`, `avfoundation`), when one is available.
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
    /// Windows: ffmpeg's gdigrab follows the window by title.
    WindowsWindow { title: String },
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

/// Sanitize the window title for gdigrab's `title=` option: control characters and the option
/// separator would end the value early.
fn gdigrab_title(title: &str) -> String {
    title
        .chars()
        .filter(|character| !character.is_control())
        .map(|character| if character == ':' { '_' } else { character })
        .collect()
}

/// The complete ffmpeg argument list for one capture. Kept pure so the per-platform shapes are
/// pinned by tests rather than discovered on a call.
pub(crate) fn capture_args(source: &CaptureSource, output: &Path) -> Vec<String> {
    let mut args: Vec<String> = vec!["-hide_banner".into(), "-loglevel".into(), "error".into(), "-y".into()];
    match source {
        CaptureSource::WindowsWindow { title } => {
            args.extend([
                "-f".into(),
                "gdigrab".into(),
                "-framerate".into(),
                FRAME_RATE.to_string(),
                "-i".into(),
                format!("title={}", gdigrab_title(title)),
            ]);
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
    if !args.iter().any(|argument| argument == "-vf") {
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
        VideoCaptureStatus {
            supported: true,
            backend: Some("gdigrab".into()),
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
    let title = window
        .title()
        .map_err(|error| format!("Could not read the browser window title: {error}"))?;
    Ok(CaptureSource::WindowsWindow { title })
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
    fn gdigrab_captures_the_window_by_title() {
        let args = capture_args(
            &CaptureSource::WindowsWindow {
                title: "meet.google.com".into(),
            },
            Path::new(r"C:\Users\me\Vibe\Video.mp4"),
        );
        assert!(args.windows(2).any(|pair| pair[0] == "-f" && pair[1] == "gdigrab"));
        assert!(args.contains(&"title=meet.google.com".to_string()));
        assert_eq!(args.last().map(String::as_str), Some(r"C:\Users\me\Vibe\Video.mp4"));
        assert!(args.windows(2).any(|pair| pair[0] == "-c:v" && pair[1] == "libx264"));
        // gdigrab follows the window size, which can be odd; libx264 rejects that.
        assert!(args
            .windows(2)
            .any(|pair| pair[0] == "-vf" && pair[1] == "scale=trunc(iw/2)*2:trunc(ih/2)*2"));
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
                (CaptureSource::WindowsWindow { title: "call".into() }, "gdigrab"),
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
            let child = spawn_capture(&ffmpeg, &CaptureSource::WindowsWindow { title: "call".into() }, &output).unwrap();
            let error = stop_child(child, &output).unwrap_err();
            assert!(error.contains("ffmpeg exited"), "{error}");
            assert!(!output.exists());
            std::fs::remove_dir_all(&dir).ok();
        }
    }
}
