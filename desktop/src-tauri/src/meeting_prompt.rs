use crate::config::STORE_FILENAME;
use meeting_detect::{MeetingState, Source};
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, TryRecvError};
use std::sync::Mutex;
use std::thread::JoinHandle;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::webview::PageLoadEvent;
use tauri::{Emitter, LogicalSize, Manager, PhysicalPosition, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_store::StoreExt;

#[cfg(target_os = "macos")]
use tauri_nspanel::{CollectionBehavior, ManagerExt, PanelLevel, StyleMask, WebviewWindowExt};

#[cfg(target_os = "macos")]
tauri_nspanel::tauri_panel! {
    panel!(MeetingPromptPanel {
        config: {
            // WebKit needs a key-capable host to route clicks to form controls. The
            // NonactivatingPanel style still prevents this from activating Vibe.
            can_become_key_window: true,
            can_become_main_window: false,
            is_floating_panel: true,
            becomes_key_only_if_needed: true,
            hides_on_deactivate: false
        }
    })
}

const WINDOW_LABEL: &str = "meeting-prompt";
const ENABLED_KEY: &str = "recording.meetingDetectionEnabled";
const DELAY_KEY: &str = "recording.meetingPromptDelaySeconds";
const EVENT_NAME: &str = "meeting-prompt-state";
const WIDTH: f64 = 304.0;
const HEIGHT: f64 = 152.0;
const MARGIN: f64 = 20.0;
/// A call that starts with a sound check must not pull a window forward. The prompt appears only
/// after this many seconds of the same service holding the microphone; the person can tune it.
const DEFAULT_PROMPT_DELAY_SECS: u64 = 10;
const MAX_PROMPT_DELAY_SECS: u64 = 120;
#[cfg(target_os = "macos")]
const TOP_MARGIN: f64 = 48.0;
#[cfg(not(target_os = "macos"))]
const TOP_MARGIN: f64 = MARGIN;
/// Idle cadence only. The detector polls itself faster while the microphone signal is changing,
/// so a meeting surfaces within roughly a second of the call opening the microphone.
const POLL_INTERVAL: Duration = Duration::from_millis(500);

/// True while at least one in-app meeting window is open on a configured meeting host.
/// Reading it here keeps the external prompt from duplicating a call Vibe already hosts.
static IN_APP_SESSION: AtomicBool = AtomicBool::new(false);

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct MeetingPromptPayload {
    pub source: Source,
}

/// What the detector last observed, for the settings diagnostics.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MeetingObservation {
    pub recording: bool,
    pub source: Option<Source>,
    pub approximate: bool,
    /// Epoch milliseconds, so the renderer formats it in the person's own locale.
    pub at_ms: u64,
}

/// Everything the settings need to answer "is detection running, and what did it last see?".
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MeetingDetectionStatus {
    pub enabled: bool,
    pub running: bool,
    /// True where the OS cannot name the process that holds the microphone.
    pub approximate: bool,
    pub platform: String,
    pub last_observation: Option<MeetingObservation>,
    pub prompt_delay_seconds: u64,
}

#[derive(Default)]
struct PromptLogic {
    detected: Option<Source>,
    current: Option<MeetingPromptPayload>,
    dismissed: bool,
    own_recordings: u32,
    /// Last observation, replayed when the in-app session state changes.
    last_state: Option<MeetingState>,
    last_observation: Option<MeetingObservation>,
    /// When the current onset was first seen and for which service. The pause is part of the
    /// state machine, not a UI timer, so a re-detected call does not restart it and a false start
    /// cancels it outright.
    pending_since: Option<Instant>,
    pending_source: Option<Source>,
    /// The last computed suppression verdict, so a tick does not promote a prompt while Vibe is
    /// recording or already hosts the call.
    suppressed: bool,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0)
}

impl PromptLogic {
    #[cfg(test)]
    fn detection(&mut self, state: MeetingState) -> bool {
        self.detection_with(state, IN_APP_SESSION.load(Ordering::SeqCst))
    }

    /// [`Self::detection`] with the in-app flag passed in, so the suppression rule is testable
    /// without writing the process-wide state other tests in this module run against. A zero pause
    /// keeps the historical immediate behaviour for tests.
    #[cfg(test)]
    fn detection_with(&mut self, state: MeetingState, in_app: bool) -> bool {
        self.detection_at(&state, in_app, Instant::now(), Duration::ZERO)
    }

    /// Fold one detector observation in, applying the configurable pause before the prompt is
    /// allowed to show. Returns whether the visible prompt changed.
    fn detection_at(&mut self, state: &MeetingState, in_app: bool, now: Instant, delay: Duration) -> bool {
        let before = self.current.clone();
        self.last_state = Some(state.clone());
        // Keep the last *meeting* observation rather than the last poll: after the call ends, the
        // useful diagnostic is "saw Zoom at 14:03", not "at 14:40 nothing was using the mic".
        if state.recording {
            self.last_observation = Some(MeetingObservation {
                recording: state.recording,
                source: state.source,
                approximate: state.approximate,
                at_ms: now_ms(),
            });
        }
        if !state.recording {
            self.detected = None;
            self.current = None;
            self.dismissed = false;
            self.pending_since = None;
            self.pending_source = None;
            self.suppressed = false;
            return before != self.current;
        }

        self.detected = state.source;
        if self.own_recordings > 0 {
            self.dismissed = true;
        }
        self.suppressed = self.dismissed || self.own_recordings > 0 || in_app;
        if self.suppressed {
            // Hiding the offer is immediate. A dismissal or Vibe's own recording also cancels the
            // pause; an in-app browser window does not — when it closes, a call that has already
            // outlived the pause can show its offer again without waiting another full pause.
            self.current = None;
            if self.dismissed || self.own_recordings > 0 {
                self.pending_since = None;
                self.pending_source = None;
            }
            return before != self.current;
        }

        let Some(source) = state.source else {
            self.current = None;
            self.pending_since = None;
            self.pending_source = None;
            return before != self.current;
        };
        // Already offering this service: re-detection must not stack a second offer.
        if self.current.as_ref().is_some_and(|payload| payload.source == source) {
            return false;
        }
        // The same onset keeps its original clock; a different service restarts the pause.
        if self.pending_source != Some(source) {
            self.pending_source = Some(source);
            self.pending_since = Some(now);
        }
        let Some(since) = self.pending_since else {
            return before != self.current;
        };
        if now.saturating_duration_since(since) >= delay {
            self.current = Some(MeetingPromptPayload { source });
            self.pending_since = None;
            self.pending_source = None;
        }
        before != self.current
    }

    /// Promote a pending offer whose pause has elapsed without a new detector observation.
    fn tick(&mut self, now: Instant, delay: Duration) -> bool {
        if self.current.is_some() || self.suppressed {
            return false;
        }
        let (Some(source), Some(since)) = (self.detected, self.pending_since) else {
            return false;
        };
        if self.pending_source != Some(source) || now.saturating_duration_since(since) < delay {
            return false;
        }
        self.current = Some(MeetingPromptPayload { source });
        self.pending_since = None;
        self.pending_source = None;
        true
    }

    fn dismiss(&mut self) -> bool {
        if self.detected.is_some() {
            self.dismissed = true;
        }
        self.pending_since = None;
        self.pending_source = None;
        self.current.take().is_some()
    }

    fn recording_started(&mut self) -> bool {
        self.own_recordings = self.own_recordings.saturating_add(1);
        if self.detected.is_some() {
            self.dismissed = true;
        }
        self.suppressed = true;
        self.pending_since = None;
        self.pending_source = None;
        self.current.take().is_some()
    }

    fn recording_stopped(&mut self) {
        self.own_recordings = self.own_recordings.saturating_sub(1);
        // Deliberately do not re-show: starting Vibe dismissed this mic session. A detector
        // observation of inactivity is the only event that clears dismissal.
    }

    fn reset_detection(&mut self) {
        self.detected = None;
        self.current = None;
        self.dismissed = false;
        self.pending_since = None;
        self.pending_source = None;
        self.suppressed = false;
    }
}

struct Worker {
    stop: mpsc::Sender<()>,
    handle: Option<JoinHandle<()>>,
}

impl Worker {
    fn stop(mut self) {
        self.stop_inner();
    }

    fn stop_inner(&mut self) {
        let _ = self.stop.send(());
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        self.stop_inner();
    }
}

#[derive(Default)]
struct RuntimeInner {
    logic: PromptLogic,
    worker: Option<Worker>,
}

#[derive(Default)]
pub struct MeetingPromptRuntime {
    inner: Mutex<RuntimeInner>,
}

fn is_enabled(app: &tauri::AppHandle) -> bool {
    app.store(STORE_FILENAME)
        .ok()
        .and_then(|store| store.get(ENABLED_KEY))
        .and_then(|value| value.as_bool())
        .unwrap_or(false)
}

/// The configured pause, clamped to the range Settings offers. A missing or malformed value falls
/// back to ten seconds instead of failing detection.
fn prompt_delay_seconds(app: &tauri::AppHandle) -> u64 {
    app.store(STORE_FILENAME)
        .ok()
        .and_then(|store| store.get(DELAY_KEY))
        .and_then(|value| value.as_u64())
        .unwrap_or(DEFAULT_PROMPT_DELAY_SECS)
        .min(MAX_PROMPT_DELAY_SECS)
}

fn prompt_delay(app: &tauri::AppHandle) -> Duration {
    Duration::from_secs(prompt_delay_seconds(app))
}

fn create_window(app: &tauri::AppHandle) -> Result<WebviewWindow, String> {
    let window = WebviewWindowBuilder::new(app, WINDOW_LABEL, WebviewUrl::App("index.html?window=meeting-prompt".into()))
        .inner_size(WIDTH, HEIGHT)
        .decorations(false)
        .resizable(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .focused(false)
        .focusable(false)
        // The prompt intentionally does not activate Vibe. On macOS, WebKit otherwise
        // discards the first click made while another app (the meeting) is active.
        .accept_first_mouse(true)
        .skip_taskbar(true)
        .transparent(true)
        .shadow(false)
        .visible(false)
        .on_page_load(|window, payload| {
            if payload.event() == PageLoadEvent::Finished {
                let has_state = window
                    .app_handle()
                    .try_state::<MeetingPromptRuntime>()
                    .and_then(|runtime| runtime.inner.lock().ok().map(|inner| inner.logic.current.is_some()))
                    .unwrap_or(false);
                if !has_state {
                    let _ = window.hide();
                }
            }
        })
        .build()
        .map_err(|error| error.to_string())?;

    window
        .set_size(LogicalSize::new(WIDTH, HEIGHT))
        .map_err(|error| error.to_string())?;

    #[cfg(target_os = "macos")]
    {
        let panel = window.to_panel::<MeetingPromptPanel>().map_err(|error| error.to_string())?;
        panel.set_level(PanelLevel::Floating.value());
        panel
            .set_style_mask(StyleMask::empty().nonactivating_panel().into())
            .map_err(|error| format!("{error:?}"))?;
        panel.set_collection_behavior(CollectionBehavior::new().can_join_all_spaces().full_screen_auxiliary().into());
        panel.set_hides_on_deactivate(false);
        panel.set_works_when_modal(true);
        panel.set_transparent(true);
    }

    Ok(window)
}

fn ensure_window(app: &tauri::AppHandle) -> Result<(), String> {
    if app.get_webview_window(WINDOW_LABEL).is_none() {
        create_window(app)?;
    }
    Ok(())
}

fn position_window(app: &tauri::AppHandle, window: &WebviewWindow) -> Result<(), String> {
    let cursor = window.cursor_position().map_err(|error| error.to_string())?;
    let monitor = window
        .monitor_from_point(cursor.x, cursor.y)
        .map_err(|error| error.to_string())?
        .or_else(|| window.primary_monitor().ok().flatten());
    if let Some(monitor) = monitor {
        let scale = monitor.scale_factor();
        let position = monitor.position();
        let size = monitor.size();
        let x = position.x as f64 + size.width as f64 - (WIDTH + MARGIN) * scale;
        let y = position.y as f64 + TOP_MARGIN * scale;
        window
            .set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32))
            .map_err(|error| error.to_string())?;
    } else if let Some(main) = app.get_webview_window("main") {
        let position = main.outer_position().map_err(|error| error.to_string())?;
        window
            .set_position(PhysicalPosition::new(position.x + MARGIN as i32, position.y + MARGIN as i32))
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn show_window_without_focus(app: &tauri::AppHandle, window: &WebviewWindow) -> Result<(), String> {
    let _ = window;
    let panel = app
        .get_webview_panel(WINDOW_LABEL)
        .map_err(|_| "meeting prompt panel is not initialized".to_string())?;
    app.run_on_main_thread(move || panel.order_front_regardless())
        .map_err(|error| error.to_string())
}

#[cfg(not(target_os = "macos"))]
fn show_window_without_focus(_app: &tauri::AppHandle, window: &WebviewWindow) -> Result<(), String> {
    window.show().map_err(|error| error.to_string())
}

fn hide_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window(WINDOW_LABEL) {
        let _ = window.hide();
    }
}

fn show_state(app: &tauri::AppHandle, state: MeetingPromptPayload) -> Result<(), String> {
    if !is_enabled(app) {
        return Ok(());
    }
    tracing::debug!(source = ?state.source, "showing meeting prompt");
    let window = match app.get_webview_window(WINDOW_LABEL) {
        Some(window) => window,
        None => create_window(app)?,
    };
    position_window(app, &window)?;
    show_window_without_focus(app, &window)?;
    window.emit(EVENT_NAME, state).map_err(|error| error.to_string())
}

fn apply_detection(app: &tauri::AppHandle, state: MeetingState, delay: Duration) {
    tracing::debug!(
        recording = state.recording,
        source = ?state.source,
        approximate = state.approximate,
        "meeting detector state changed"
    );
    let Some(runtime) = app.try_state::<MeetingPromptRuntime>() else {
        return;
    };
    let in_app = IN_APP_SESSION.load(Ordering::SeqCst);
    let next = {
        let Ok(mut inner) = runtime.inner.lock() else {
            return;
        };
        if !inner.logic.detection_at(&state, in_app, Instant::now(), delay) {
            return;
        }
        inner.logic.current.clone()
    };
    present_prompt(app, next);
}

/// Promote a pending offer once its pause has elapsed, even if the detector has no new state to
/// report (a call that simply keeps the microphone).
fn apply_tick(app: &tauri::AppHandle, delay: Duration) {
    let Some(runtime) = app.try_state::<MeetingPromptRuntime>() else {
        return;
    };
    let next = {
        let Ok(mut inner) = runtime.inner.lock() else {
            return;
        };
        if !inner.logic.tick(Instant::now(), delay) {
            return;
        }
        inner.logic.current.clone()
    };
    tracing::debug!("meeting prompt pause elapsed");
    present_prompt(app, next);
}

fn present_prompt(app: &tauri::AppHandle, next: Option<MeetingPromptPayload>) {
    match next {
        Some(state) => {
            if let Err(error) = show_state(app, state) {
                tracing::error!("could not show meeting prompt: {error}");
            }
        }
        None => hide_window(app),
    }
}

/// Replay the last detector observation after the in-app session state changes, so the
/// prompt hides immediately when a meeting opens in Vibe and can return when it closes.
fn reevaluate(app: &tauri::AppHandle) {
    let Some(runtime) = app.try_state::<MeetingPromptRuntime>() else {
        return;
    };
    let delay = prompt_delay(app);
    let next = {
        let Ok(mut inner) = runtime.inner.lock() else {
            return;
        };
        let Some(state) = inner.logic.last_state.clone() else {
            return;
        };
        let in_app = IN_APP_SESSION.load(Ordering::SeqCst);
        let changed = inner.logic.detection_at(&state, in_app, Instant::now(), delay) || inner.logic.tick(Instant::now(), delay);
        if !changed {
            return;
        }
        inner.logic.current.clone()
    };
    present_prompt(app, next);
}

/// Suppress the external meeting prompt while Vibe itself hosts a meeting session.
pub fn set_in_app_session(active: bool) {
    if IN_APP_SESSION.swap(active, Ordering::SeqCst) == active {
        return;
    }
    let app = crate::setup::STATIC_APP.lock().ok().and_then(|app| app.clone());
    if let Some(app) = app {
        reevaluate(&app);
    }
}

fn start_worker(app: &tauri::AppHandle) -> Result<(), String> {
    let runtime = app
        .try_state::<MeetingPromptRuntime>()
        .ok_or_else(|| "meeting prompt runtime is not initialized".to_string())?;
    let mut inner = runtime.inner.lock().map_err(|error| error.to_string())?;
    if inner.worker.is_some() {
        return Ok(());
    }
    tracing::debug!("starting meeting detector");
    tracing::info!(
        platform = std::env::consts::OS,
        approximate = meeting_detect::signal_is_approximate(),
        pause_seconds = prompt_delay_seconds(app),
        "meeting detection is running"
    );
    let (stop, stop_receiver) = mpsc::channel();
    let worker_app = app.clone();
    let handle = std::thread::Builder::new()
        .name("meeting-prompt".into())
        .spawn(move || {
            let detector = meeting_detect::watch(POLL_INTERVAL);
            loop {
                match stop_receiver.try_recv() {
                    Ok(()) | Err(TryRecvError::Disconnected) => break,
                    Err(TryRecvError::Empty) => {}
                }
                let delay = prompt_delay(&worker_app);
                match detector.recv_timeout(Duration::from_millis(200)) {
                    Ok(state) => apply_detection(&worker_app, state, delay),
                    Err(RecvTimeoutError::Timeout) => {}
                    Err(RecvTimeoutError::Disconnected) => break,
                }
                // The pause must elapse even when the detector has nothing new to report: a call
                // that simply keeps the microphone emits no further state changes.
                apply_tick(&worker_app, delay);
            }
            drop(detector);
        })
        .map_err(|error| error.to_string())?;
    inner.worker = Some(Worker {
        stop,
        handle: Some(handle),
    });
    Ok(())
}

fn stop_worker(app: &tauri::AppHandle) -> Result<(), String> {
    let Some(runtime) = app.try_state::<MeetingPromptRuntime>() else {
        return Ok(());
    };
    let worker = {
        let mut inner = runtime.inner.lock().map_err(|error| error.to_string())?;
        // Keep Vibe's own recording count across a disable/re-enable cycle. Otherwise enabling
        // detection during an existing recording could prompt for Vibe's microphone session.
        inner.logic.reset_detection();
        inner.worker.take()
    };
    if let Some(worker) = worker {
        worker.stop();
    }
    hide_window(app);
    Ok(())
}

/// Install runtime state and start polling only when the persisted opt-in is enabled.
pub fn initialize(app: &tauri::AppHandle) -> Result<(), String> {
    if app.try_state::<MeetingPromptRuntime>().is_none() {
        app.manage(MeetingPromptRuntime::default());
    }
    // Build the interactive panel while Vibe is launching. It stays hidden and costs no detector
    // polling while the feature is disabled; retaining it is what lets macOS deliver clicks later
    // without activating the app or bringing the main window over the meeting.
    ensure_window(app)?;
    if is_enabled(app) {
        start_worker(app)?;
    }
    Ok(())
}

#[tauri::command]
pub fn get_meeting_detection_enabled(app: tauri::AppHandle) -> bool {
    is_enabled(&app)
}

#[tauri::command]
pub fn set_meeting_detection_enabled(app: tauri::AppHandle, enabled: bool) -> Result<(), String> {
    let store = app.store(STORE_FILENAME).map_err(|error| error.to_string())?;
    store.set(ENABLED_KEY, serde_json::Value::Bool(enabled));
    store.save().map_err(|error| error.to_string())?;
    if enabled {
        ensure_window(&app)?;
        start_worker(&app)
    } else {
        stop_worker(&app)?;
        Ok(())
    }
}

#[tauri::command]
pub fn get_meeting_prompt_state(app: tauri::AppHandle) -> Result<Option<MeetingPromptPayload>, String> {
    let runtime = app
        .try_state::<MeetingPromptRuntime>()
        .ok_or_else(|| "meeting prompt runtime is not initialized".to_string())?;
    runtime
        .inner
        .lock()
        .map(|inner| inner.logic.current.clone())
        .map_err(|error| error.to_string())
}

/// Whether detection runs, what it last observed, and whether this platform can name the process.
/// The settings section reads this; logs stay local.
#[tauri::command]
pub fn meeting_detection_status(app: tauri::AppHandle) -> MeetingDetectionStatus {
    let (running, last_observation) = app
        .try_state::<MeetingPromptRuntime>()
        .and_then(|runtime| {
            runtime
                .inner
                .lock()
                .ok()
                .map(|inner| (inner.worker.is_some(), inner.logic.last_observation.clone()))
        })
        .unwrap_or((false, None));
    MeetingDetectionStatus {
        enabled: is_enabled(&app),
        running,
        approximate: meeting_detect::signal_is_approximate(),
        platform: std::env::consts::OS.to_string(),
        last_observation,
        prompt_delay_seconds: prompt_delay_seconds(&app),
    }
}

#[tauri::command]
pub fn dismiss_meeting_prompt(app: tauri::AppHandle) -> Result<(), String> {
    let runtime = app
        .try_state::<MeetingPromptRuntime>()
        .ok_or_else(|| "meeting prompt runtime is not initialized".to_string())?;
    if runtime.inner.lock().map_err(|error| error.to_string())?.logic.dismiss() {
        hide_window(&app);
    }
    Ok(())
}

#[tauri::command]
pub fn meeting_prompt_ready(window: tauri::WebviewWindow) -> Result<(), String> {
    let app = window.app_handle();
    let state = get_meeting_prompt_state(app.clone())?;
    if let Some(state) = state {
        position_window(app, &window)?;
        show_window_without_focus(app, &window)?;
        window.emit(EVENT_NAME, state).map_err(|error| error.to_string())?;
    } else {
        window.hide().map_err(|error| error.to_string())?;
    }
    Ok(())
}

pub fn recording_started(app: &tauri::AppHandle) {
    let Some(runtime) = app.try_state::<MeetingPromptRuntime>() else {
        return;
    };
    let hide = runtime
        .inner
        .lock()
        .map(|mut inner| inner.logic.recording_started())
        .unwrap_or(false);
    if hide {
        hide_window(app);
    }
}

pub fn recording_stopped(app: &tauri::AppHandle) {
    let Some(runtime) = app.try_state::<MeetingPromptRuntime>() else {
        return;
    };
    if let Ok(mut inner) = runtime.inner.lock() {
        inner.logic.recording_stopped();
    };
}

#[cfg(test)]
mod tests {
    use super::*;

    fn zoom(active: bool) -> MeetingState {
        MeetingState {
            recording: active,
            source: active.then_some(Source::Zoom),
            approximate: false,
        }
    }

    #[test]
    fn dismissal_lasts_until_the_detected_session_ends() {
        let mut state = PromptLogic::default();
        state.detection(zoom(true));
        assert!(state.current.is_some());
        state.dismiss();
        state.detection(zoom(true));
        assert!(state.current.is_none());
        state.detection(zoom(false));
        state.detection(zoom(true));
        assert!(state.current.is_some());
    }

    #[test]
    fn vibe_recording_dismisses_the_whole_current_mic_session() {
        let mut state = PromptLogic::default();
        state.detection(zoom(true));
        assert!(state.recording_started());
        state.recording_stopped();
        state.detection(zoom(true));
        assert!(state.current.is_none());
        state.detection(zoom(false));
        state.detection(zoom(true));
        assert!(state.current.is_some());
    }

    #[test]
    fn meeting_detected_during_vibe_recording_is_also_suppressed_until_mic_release() {
        let mut state = PromptLogic::default();
        state.recording_started();
        state.detection(zoom(true));
        state.recording_stopped();
        assert!(state.current.is_none());
        state.detection(zoom(false));
        state.detection(zoom(true));
        assert!(state.current.is_some());
    }

    #[test]
    fn an_open_in_app_window_suppresses_the_external_prompt() {
        let mut state = PromptLogic::default();
        // The same external call stays silent while Vibe hosts a browser window.
        assert!(!state.detection_with(zoom(true), true));
        assert!(state.current.is_none());
        // Once the last window closes, detection resumes unchanged.
        assert!(state.detection_with(zoom(true), false));
        assert!(state.current.is_some());
    }

    #[test]
    fn the_offer_waits_for_the_configured_pause() {
        let mut state = PromptLogic::default();
        let now = Instant::now();
        let ten = Duration::from_secs(10);
        assert!(!state.detection_at(&zoom(true), false, now, ten));
        assert!(state.current.is_none());

        assert!(!state.tick(now + Duration::from_secs(5), ten));
        assert!(state.current.is_none());

        assert!(state.tick(now + ten, ten));
        assert_eq!(state.current, Some(MeetingPromptPayload { source: Source::Zoom }));
    }

    #[test]
    fn a_false_start_cancels_the_pending_offer() {
        let mut state = PromptLogic::default();
        let now = Instant::now();
        let ten = Duration::from_secs(10);
        state.detection_at(&zoom(true), false, now, ten);
        state.detection_at(&zoom(false), false, now + Duration::from_secs(2), ten);
        assert!(!state.tick(now + Duration::from_secs(30), ten));
        assert!(state.current.is_none());
    }

    #[test]
    fn re_detection_does_not_stack_offers_or_restart_the_pause() {
        let mut state = PromptLogic::default();
        let now = Instant::now();
        let ten = Duration::from_secs(10);
        state.detection_at(&zoom(true), false, now, ten);
        // A duplicate observation five seconds later keeps the original onset.
        assert!(!state.detection_at(&zoom(true), false, now + Duration::from_secs(5), ten));
        assert!(state.tick(now + ten, ten));
        assert_eq!(state.current, Some(MeetingPromptPayload { source: Source::Zoom }));
        // Once offered, the same call never produces a second visible change.
        assert!(!state.detection_at(&zoom(true), false, now + Duration::from_secs(30), ten));
    }

    #[test]
    fn starting_vibes_own_recording_cancels_a_pending_offer() {
        let mut state = PromptLogic::default();
        let now = Instant::now();
        let ten = Duration::from_secs(10);
        state.detection_at(&zoom(true), false, now, ten);
        state.recording_started();
        assert!(!state.tick(now + Duration::from_secs(30), ten));
        assert!(state.current.is_none());
    }
}
