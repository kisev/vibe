use super::resource_filter;
use crate::browser_policy;
use once_cell::sync::Lazy;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::AtomicU64;
use std::sync::{Mutex, MutexGuard};
use tauri::webview::PageLoadEvent;
#[cfg(not(target_os = "macos"))]
use tauri::webview::WebviewBuilder;
use tauri::{AppHandle, Emitter, Manager, Url, WebviewUrl};
#[cfg(not(target_os = "macos"))]
use tauri::{PhysicalPosition, PhysicalSize, Window};

const SESSION_EVENT: &str = "meeting-browser-session";
const CLOSED_EVENT: &str = "meeting-browser-closed";
/// Emitted with `{ session, host }` when a top-level navigation is refused, so the chrome can
/// offer to allow the host in place.
const NAVIGATION_BLOCKED_EVENT: &str = "meeting-browser-navigation-blocked";
const CONTENT_WIDTH: f64 = 1100.0;
const CONTENT_HEIGHT: f64 = 760.0;
/// Height of the app-owned toolbar above the page, in logical pixels.
///
/// The two webviews share one window, so this must match the toolbar height in the chrome
/// component (`TOOLBAR_HEIGHT` in `desktop/src/windows/browser-window.tsx`).
// Wide enough for two rows (address and recording) without the page clipping the button.
// The multi-webview window exists on Windows and Linux only, so these three heights are
// compiled where that window is; on macOS they would be dead code under `-D warnings`.
#[cfg(not(target_os = "macos"))]
const TOOLBAR_H: f64 = 104.0;
/// Height of the blocked-hosts region that grows out of the toolbar, in logical pixels.
///
/// The list is part of the chrome webview rather than a portal, so the chrome grows by this
/// much while it is open and the page moves down; the region can never be clipped by the page.
/// Wide enough for a handful of hosts; the region scrolls past that.
/// This must match `BLOCKED_LIST_HEIGHT` in `desktop/src/windows/browser-window.tsx`.
#[cfg(not(target_os = "macos"))]
const BLOCKED_LIST_H: f64 = 200.0;
#[cfg(not(target_os = "macos"))]
const WINDOW_HEIGHT: f64 = CONTENT_HEIGHT + TOOLBAR_H;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserSessionInfo {
    pub session: u64,
    pub url: String,
    pub host: String,
    pub can_back: bool,
    pub can_forward: bool,
}

pub(super) struct BrowserSession {
    pub(super) info: BrowserSessionInfo,
    /// URLs in visit order. `index` points at the entry the page webview currently shows.
    pub(super) history: Vec<String>,
    pub(super) index: usize,
    /// Set before a programmatic close so `CloseRequested` does not prompt a second time.
    pub(super) force_close: bool,
    /// A page load finished in this window at least once.
    pub(super) loaded: bool,
    /// The chrome is showing the blocked-hosts region, so the page sits lower.
    pub(super) expanded: bool,
    /// A resource of this page was refused under the strict policy. Only such a page has
    /// anything to retry after a host is allowed, so only such a page is reloaded.
    pub(super) blocked_requests: bool,
    /// The URL and history position of the last load that finished. A navigation updates the
    /// history before it lands; this is what the webview is actually showing, so a navigation
    /// the engine refuses can put the chrome back on it.
    pub(super) loaded_url: String,
    pub(super) loaded_index: usize,
}

#[derive(Default)]
pub(super) struct BrowserRuntime {
    pub(super) sessions: HashMap<u64, BrowserSession>,
}

impl BrowserRuntime {
    /// Every open browser window suppresses the external meeting prompt, whatever its host.
    pub(super) fn session_count(&self) -> usize {
        self.sessions.len()
    }
}

pub(super) static RUNTIME: Lazy<Mutex<BrowserRuntime>> = Lazy::new(|| Mutex::new(BrowserRuntime::default()));
pub(super) static NEXT_SESSION: AtomicU64 = AtomicU64::new(1);

pub(super) fn lock_runtime() -> Result<MutexGuard<'static, BrowserRuntime>, String> {
    RUNTIME.lock().map_err(|_| "meeting browser state is unavailable".to_string())
}

/// The one window both webviews live in.
pub(super) fn browser_label(session: u64) -> String {
    format!("browser-{session}")
}

/// The browser window's label, for modules that capture or inspect the window (the video
/// recorder takes the window title and bounds from it).
pub(crate) fn window_label(session: u64) -> String {
    browser_label(session)
}

/// The app-owned chrome webview (address bar, controls); the only one with capabilities.
#[cfg(not(target_os = "macos"))]
fn chrome_label(session: u64) -> String {
    format!("browser-chrome-{session}")
}

/// The remote page webview. On macOS the page is a plain `WebviewWindow`, whose webview label
/// equals its window label, so the shared browser label addresses the page there.
#[cfg(not(target_os = "macos"))]
pub(super) fn page_label(session: u64) -> String {
    format!("browser-page-{session}")
}

#[cfg(target_os = "macos")]
pub(super) fn page_label(session: u64) -> String {
    browser_label(session)
}

pub(super) fn emit_session(app: &AppHandle, info: &BrowserSessionInfo) {
    if let Err(error) = app.emit(SESSION_EVENT, info) {
        tracing::warn!("could not emit meeting browser session: {error}");
    }
}

pub(super) fn sync_meeting_suppression(count: usize) {
    crate::meeting_prompt::set_in_app_session(count > 0);
}

/// A URL for logs: the query and fragment are dropped, because meeting links carry the meeting
/// password in `?pwd=…` and logs are routinely attached to bug reports.
pub(super) fn redact_query(raw: &str) -> String {
    match Url::parse(raw) {
        Ok(mut url) => {
            url.set_query(None);
            url.set_fragment(None);
            url.to_string()
        }
        Err(_) => raw.split(['?', '#']).next().unwrap_or_default().to_string(),
    }
}

/// Fold a finished page load into the session's history and publish the new state.
fn handle_page_load(app: &AppHandle, session: u64, url: &Url) {
    // Only web pages belong in the browser history; about:/data: are webview internals.
    if !matches!(url.scheme(), "http" | "https") {
        return;
    }
    let normalized = url.as_str().to_string();
    let (changed, count) = {
        let Ok(mut runtime) = RUNTIME.lock() else {
            return;
        };
        let changed = {
            let Some(state) = runtime.sessions.get_mut(&session) else {
                return;
            };
            let previous = state.info.clone();
            if state.history.get(state.index).map(String::as_str) != Some(normalized.as_str()) {
                if state.history.get(state.index + 1).map(String::as_str) == Some(normalized.as_str()) {
                    // The page moved onto the entry our forward control would have used.
                    state.index += 1;
                } else {
                    state.history.truncate(state.index + 1);
                    state.history.push(normalized.clone());
                    state.index = state.history.len() - 1;
                }
            }
            state.info.url = normalized.clone();
            state.loaded_url = normalized;
            state.loaded_index = state.index;
            state.loaded = true;
            state.info.host = browser_policy::host_of(&state.info.url);
            state.info.can_back = state.index > 0;
            state.info.can_forward = state.index + 1 < state.history.len();
            (state.info != previous).then(|| state.info.clone())
        };
        (changed, runtime.session_count())
    };
    if let Some(info) = changed {
        emit_session(app, &info);
    }
    sync_meeting_suppression(count);
}

/// Remove a session after its browser window is gone and notify listeners.
pub(super) fn finalize_session(app: &AppHandle, session: u64) {
    // A video capture belongs to this window: finalize it before the session disappears, so a
    // closed window can never leave an ffmpeg process writing into a file nobody will stop. The
    // window event runs on the main thread, so the wait for ffmpeg happens off it.
    crate::video_recorder::stop_session_detached(app, session);
    let (removed, count) = {
        let Ok(mut runtime) = RUNTIME.lock() else {
            return;
        };
        let removed = runtime.sessions.remove(&session).is_some();
        (removed, runtime.session_count())
    };
    if !removed {
        return;
    }
    sync_meeting_suppression(count);
    if let Err(error) = app.emit(CLOSED_EVENT, serde_json::json!({ "session": session })) {
        tracing::warn!("could not emit meeting browser closed: {error}");
    }
}

/// Close without asking. `CloseRequested` sees `force_close` and lets the window go.
pub(super) fn close_session(app: &AppHandle, session: u64) -> Result<(), String> {
    {
        let mut runtime = lock_runtime()?;
        let state = runtime
            .sessions
            .get_mut(&session)
            .ok_or_else(|| format!("Unknown browser session {session}"))?;
        state.force_close = true;
    }
    if let Some(window) = app.get_window(&browser_label(session)) {
        if let Err(error) = window.close() {
            // The close failed, so the session lives on: clear the bypass, otherwise the next
            // manual close would skip the recording prompt without the user asking for that.
            if let Ok(mut runtime) = lock_runtime() {
                if let Some(state) = runtime.sessions.get_mut(&session) {
                    state.force_close = false;
                }
            }
            return Err(format!("Could not close the browser window: {error}"));
        }
    } else {
        finalize_session(app, session);
    }
    Ok(())
}

/// The child webview bounds for a window of `size`, in physical pixels.
///
/// One function decides both webviews' geometry so the window resize handler, a scale-factor
/// change and the blocked-list expansion can never drift apart.
#[cfg(not(target_os = "macos"))]
#[derive(Debug, PartialEq, Eq)]
struct ChildBounds {
    width: u32,
    /// Chrome spans the full width at the top and holds the toolbar, plus the list when open.
    chrome_height: u32,
    /// The page starts exactly where the chrome ends.
    page_y: u32,
    page_height: u32,
}

/// Compute the shared bounds. `scale` turns the logical heights into physical pixels, which is
/// what the window reports for both its size and its events.
#[cfg(not(target_os = "macos"))]
fn child_bounds(size: PhysicalSize<u32>, scale: f64, expanded: bool) -> ChildBounds {
    let chrome_logical = TOOLBAR_H + if expanded { BLOCKED_LIST_H } else { 0.0 };
    let chrome_height = ((chrome_logical * scale).round() as u32).min(size.height);
    ChildBounds {
        width: size.width,
        chrome_height,
        page_y: chrome_height,
        page_height: size.height.saturating_sub(chrome_height),
    }
}

/// Keep the chrome and the page filling the window: the chrome spans the whole surface, and the
/// page starts below the toolbar (or below the open blocked list), so its top edge never covers
/// the controls.
#[cfg(not(target_os = "macos"))]
pub(super) fn resize_children(app: &AppHandle, session: u64, size: PhysicalSize<u32>) {
    let scale = app
        .get_window(&browser_label(session))
        .and_then(|window| window.scale_factor().ok())
        .unwrap_or(1.0);
    let expanded = RUNTIME
        .lock()
        .ok()
        .and_then(|runtime| runtime.sessions.get(&session).map(|state| state.expanded))
        .unwrap_or(false);
    let bounds = child_bounds(size, scale, expanded);
    if let Some(chrome) = app.get_webview(&chrome_label(session)) {
        if let Err(error) = chrome.set_size(PhysicalSize::new(bounds.width, bounds.chrome_height)) {
            tracing::warn!(session, "could not resize the browser chrome: {error}");
        }
        if let Err(error) = chrome.set_position(PhysicalPosition::new(0, 0)) {
            tracing::warn!(session, "could not place the browser chrome: {error}");
        }
    }
    if let Some(page) = app.get_webview(&page_label(session)) {
        if let Err(error) = page.set_size(PhysicalSize::new(bounds.width, bounds.page_height)) {
            tracing::warn!(session, "could not resize the browser page: {error}");
        }
        if let Err(error) = page.set_position(PhysicalPosition::new(0, bounds.page_y)) {
            tracing::warn!(session, "could not place the browser page: {error}");
        }
    }
}

/// Re-apply the shared bounds to an open window, reading its current physical size. Used when
/// the chrome expands or collapses, so no math is repeated outside [`child_bounds`].
#[cfg(not(target_os = "macos"))]
pub(super) fn resize_to_window(app: &AppHandle, session: u64) -> Result<(), String> {
    let window = app
        .get_window(&browser_label(session))
        .ok_or_else(|| format!("Browser window for session {session} is not open"))?;
    let size = window
        .inner_size()
        .map_err(|error| format!("Could not read the browser window size: {error}"))?;
    resize_children(app, session, size);
    Ok(())
}

/// Build the single browser window: our chrome webview on top, the remote page below it.
///
/// Multi-webview (a window with several child webviews) is supported on Windows and Linux only.
#[cfg(not(target_os = "macos"))]
pub(super) fn build_session_window(app: &AppHandle, session: u64, info: &BrowserSessionInfo, parsed: Url) -> Result<(), String> {
    let window = Window::builder(app, browser_label(session))
        .title(info.host.clone())
        .inner_size(CONTENT_WIDTH, WINDOW_HEIGHT)
        .focused(true)
        .build()
        .map_err(|error| format!("Could not open the browser window: {error}"))?;
    tracing::info!(session, "browser window created");

    // The chrome cannot import Rust constants, so the two heights it mirrors travel in the URL.
    // This keeps its toolbar/list region from drifting from the webview geometry computed here.
    let chrome_url = format!("index.html?window=browser&session={session}&toolbar={TOOLBAR_H}&blocked={BLOCKED_LIST_H}");
    tracing::info!(session, "creating the browser chrome webview");
    window
        .add_child(
            WebviewBuilder::new(chrome_label(session), WebviewUrl::App(chrome_url.into())).focused(true),
            tauri::LogicalPosition::new(0.0, 0.0),
            tauri::LogicalSize::new(CONTENT_WIDTH, WINDOW_HEIGHT),
        )
        .map_err(|error| format!("Could not open the browser chrome: {error}"))?;

    tracing::info!(session, "creating the browser page webview");
    let navigation_app = app.clone();
    let page = window
        .add_child(
            WebviewBuilder::new(page_label(session), WebviewUrl::External(parsed))
                .on_navigation(move |url| allow_navigation(&navigation_app, session, url))
                .on_page_load(move |webview, payload| {
                    tracing::info!(
                        session,
                        url = %redact_query(payload.url().as_str()),
                        event = ?payload.event(),
                        "meeting browser page load"
                    );
                    if payload.event() == PageLoadEvent::Finished {
                        handle_page_load(webview.app_handle(), session, payload.url());
                    }
                }),
            tauri::LogicalPosition::new(0.0, TOOLBAR_H),
            tauri::LogicalSize::new(CONTENT_WIDTH, CONTENT_HEIGHT),
        )
        .map_err(|error| format!("Could not open the browser page: {error}"))?;

    // The children were built from logical sizes, but events carry physical ones: apply the
    // shared bounds once here so a page opened on a scaled display never paints oversized.
    if let Ok(size) = window.inner_size() {
        resize_children(app, session, size);
    }

    // The per-platform strict-mode resource filter: Windows intercepts every resource request,
    // the other engines install a compiled content filter. The filter is installed in every
    // mode: its handler asks the cached policy, so switching to trusted-site applies to this
    // page on the next request instead of a new window.
    resource_filter::install(&page, app.clone(), session);

    Ok(())
}

/// The top-level navigation gate shared by the engine backends. A refused host is recorded and
/// published to the chrome, which can offer to allow it.
fn allow_navigation(app: &AppHandle, session: u64, url: &Url) -> bool {
    !refuse_if_blocked(app, session, url.as_str())
}

/// Record and report a top-level navigation that the allowlist refuses. Returns whether the
/// navigation must be stopped.
pub(super) fn refuse_if_blocked(app: &AppHandle, session: u64, url: &str) -> bool {
    let allowed = browser_policy::allowed();
    // Navigation is gated the same way in every policy mode; trusted-site only skips resources.
    // The cached mode keeps the store off the navigation path and follows a Settings change.
    let policy = browser_policy::cached_policy();
    if !policy.blocks_navigation(url, &allowed) {
        return false;
    }
    let host = browser_policy::host_of(url);
    if !host.is_empty() {
        browser_policy::record_blocked_host(app, &host);
    }
    // A refused redirect arrives after the chrome already recorded the URL it was started for:
    // put the session back on the page the webview is still showing.
    restore_displayed(app, session);
    if let Err(error) = app.emit(
        NAVIGATION_BLOCKED_EVENT,
        serde_json::json!({ "session": session, "host": host }),
    ) {
        tracing::warn!("could not emit the blocked navigation: {error}");
    }
    true
}

/// Put the session back on the page the webview still shows after a navigation was refused.
///
/// History is updated when a navigation is issued, before it lands; a redirect the gate refuses
/// would otherwise leave the address bar on a URL that never loaded. When nothing was issued
/// since the last finished load this is a no-op.
fn restore_displayed(app: &AppHandle, session: u64) {
    let changed = {
        let Ok(mut runtime) = RUNTIME.lock() else {
            return;
        };
        let Some(state) = runtime.sessions.get_mut(&session) else {
            return;
        };
        if state.info.url == state.loaded_url {
            return;
        }
        let previous = state.info.clone();
        state.index = state.loaded_index;
        // Everything after the displayed entry was reached through the refused navigation.
        state.history.truncate(state.loaded_index + 1);
        state.info.url = state.loaded_url.clone();
        state.info.host = browser_policy::host_of(&state.info.url);
        state.info.can_back = state.index > 0;
        state.info.can_forward = state.index + 1 < state.history.len();
        (state.info != previous).then(|| state.info.clone())
    };
    if let Some(info) = changed {
        emit_session(app, &info);
    }
}

/// macOS fallback: keep the page embedded but with no chrome bar. WKWebView in this Tauri
/// version has no reliable multi-webview embedding, so the page gets an ordinary
/// `WebviewWindow`; recording stays reachable from the main window, and the system browser
/// remains the escape hatch. This deliberately has no panic path.
#[cfg(target_os = "macos")]
pub(super) fn build_session_window(app: &AppHandle, session: u64, info: &BrowserSessionInfo, parsed: Url) -> Result<(), String> {
    let navigation_app = app.clone();
    let window = tauri::WebviewWindowBuilder::new(app, page_label(session), WebviewUrl::External(parsed))
        .title(info.host.clone())
        .inner_size(CONTENT_WIDTH, CONTENT_HEIGHT)
        .focused(true)
        .on_navigation(move |url| allow_navigation(&navigation_app, session, url))
        .on_page_load(move |window, payload| {
            tracing::info!(
                session,
                url = %redact_query(payload.url().as_str()),
                event = ?payload.event(),
                "meeting browser page load"
            );
            if payload.event() == PageLoadEvent::Finished {
                handle_page_load(window.app_handle(), session, payload.url());
            }
        })
        .build()
        .map_err(|error| format!("Could not open the browser window: {error}"))?;
    // The WKContentRuleList rides the page's own content controller, like the other engines.
    resource_filter::install(window.as_ref(), app.clone(), session);
    Ok(())
}

/// Reload the page webviews that had a resource refused, so a host the user just allowed retries.
///
/// Only `strict` refuses resources and only a refused page has anything to retry; trusting-site
/// pages are reloaded never, so allowing a host there cannot tear down a live call for nothing.
pub(super) fn reload_browser_pages(app: &AppHandle) {
    if browser_policy::cached_policy() != browser_policy::Policy::Strict {
        return;
    }
    let sessions: Vec<u64> = match RUNTIME.lock() {
        Ok(mut runtime) => {
            let mut sessions = Vec::new();
            for (session, state) in runtime.sessions.iter_mut() {
                if std::mem::take(&mut state.blocked_requests) {
                    sessions.push(*session);
                }
            }
            sessions
        }
        Err(_) => return,
    };
    for session in sessions {
        if let Some(page) = app.get_webview(&page_label(session)) {
            if let Err(error) = page.reload() {
                tracing::warn!(session, "could not reload the browser page: {error}");
            }
        }
    }
}

#[cfg(all(test, not(target_os = "macos")))]
mod tests {
    use super::*;

    #[test]
    fn initial_and_expanded_bounds_are_physical() {
        // A fresh window: the page starts under the toolbar at both scale factors.
        let size = PhysicalSize::new(1100, 864);
        assert_eq!(
            child_bounds(size, 1.0, false),
            ChildBounds {
                width: 1100,
                chrome_height: 104,
                page_y: 104,
                page_height: 760,
            }
        );
        // At 1.5 the events are physical, so the logical heights are scaled and rounded.
        assert_eq!(
            child_bounds(PhysicalSize::new(1650, 1296), 1.5, false),
            ChildBounds {
                width: 1650,
                chrome_height: 156,
                page_y: 156,
                page_height: 1140,
            }
        );
    }

    #[test]
    fn expansion_adds_the_blocked_list_height_and_shrinks_the_page() {
        let size = PhysicalSize::new(1100, 864);
        let collapsed = child_bounds(size, 1.0, false);
        let expanded = child_bounds(size, 1.0, true);

        assert_eq!(expanded.chrome_height, collapsed.chrome_height + BLOCKED_LIST_H as u32);
        assert_eq!(expanded.page_y, expanded.chrome_height);
        assert_eq!(expanded.page_height, collapsed.page_height - BLOCKED_LIST_H as u32);
        assert_eq!(expanded.width, collapsed.width);

        // 1.5 scale: the growth is scaled too, and the two heights still tile the window.
        let scaled = child_bounds(PhysicalSize::new(1650, 1296), 1.5, true);
        assert_eq!(scaled.chrome_height, 456);
        assert_eq!(scaled.page_y, 456);
        assert_eq!(scaled.page_height, 840);
        assert_eq!(scaled.chrome_height + scaled.page_height, 1296);
    }

    #[test]
    fn logged_urls_drop_the_query_that_carries_the_password() {
        assert_eq!(redact_query("https://zoom.us/j/1?pwd=s3cret#x"), "https://zoom.us/j/1");
        assert_eq!(redact_query("not a url?pwd=x"), "not a url");
    }

    #[test]
    fn bounds_never_overflow_a_window_shorter_than_the_chrome() {
        let bounds = child_bounds(PhysicalSize::new(800, 100), 1.0, true);
        assert_eq!(bounds.chrome_height, 100);
        assert_eq!(bounds.page_y, 100);
        assert_eq!(bounds.page_height, 0);
    }
}
