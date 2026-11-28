//! The meeting browser's Tauri commands: opening and driving the window, the allowlist and
//! policy surfaces Settings and the chrome call, and the system scheme registration.

use super::lifecycle::{
    browser_label, build_session_window, close_session, emit_session, finalize_session, lock_runtime, page_label, redact_query,
    refuse_if_blocked, reload_browser_pages, sync_meeting_suppression, BrowserSession, BrowserSessionInfo, NEXT_SESSION, RUNTIME,
};
// The chrome/page layout only exists in the multi-webview window, which is Windows and Linux.
#[cfg(not(target_os = "macos"))]
use super::lifecycle::{resize_children, resize_to_window};
use super::resource_filter;
use crate::browser_policy;
use crate::config::STORE_FILENAME;
use std::sync::atomic::Ordering;
use tauri::{AppHandle, Emitter, Manager, Url, WindowEvent};
use tauri_plugin_store::StoreExt;

/// Opt-in registration as the system handler for other applications' meeting schemes.
const SCHEMES_KEY: &str = "meeting.schemesEnabled";
const CLOSE_REQUESTED_EVENT: &str = "meeting-browser-close-requested";
/// Emitted to the main window when a page never finished loading: a blank webview with no
/// explanation is the worst outcome, so the user gets a retry/close question instead.
const LOAD_FAILED_EVENT: &str = "meeting-browser-load-failed";
/// How long a page may stay unloaded before the window offers a retry instead of white.
const LOAD_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(20);

// Async on purpose: WebView2 creates its environment by pumping the message loop, and a
// synchronous command runs on the main thread — pumping there from inside the event loop is
// what froze the app, leaving a white window and no way out. An async command runs on the
// async runtime, and Tauri marshals the window creation to the main loop itself.
#[tauri::command]
pub async fn open_meeting_browser(app: AppHandle, url: String) -> Result<BrowserSessionInfo, String> {
    let parsed = Url::parse(&url).map_err(|error| format!("Invalid URL {url:?}: {error}"))?;
    if parsed.scheme() != "https" {
        return Err(format!(
            "Only https URLs can be opened; {url:?} uses the {} scheme",
            parsed.scheme()
        ));
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| format!("URL {url:?} has no host"))?
        .trim_end_matches('.')
        .to_ascii_lowercase();
    let normalized = parsed.as_str().to_string();

    let allowed = browser_policy::load_allowed(&app);
    if !browser_policy::is_allowed_url(&normalized, &allowed) {
        browser_policy::record_blocked_host(&app, &host);
        return Err(format!("{host} is not in the allowlist"));
    }

    // Look up and insert under one lock: two calls for the same link (a double click on the
    // meeting page, a repeated invoke from `open_meeting_link`) must not both miss and open a
    // second window.
    let (existing, created) = {
        let mut runtime = lock_runtime()?;
        let existing = runtime
            .sessions
            .values()
            .find(|state| state.info.url == normalized)
            .map(|state| state.info.clone());
        if existing.is_some() {
            (existing, None)
        } else {
            let session = NEXT_SESSION.fetch_add(1, Ordering::Relaxed);
            let info = BrowserSessionInfo {
                session,
                url: normalized.clone(),
                host,
                can_back: false,
                can_forward: false,
            };
            runtime.sessions.insert(
                session,
                BrowserSession {
                    info: info.clone(),
                    history: vec![normalized.clone()],
                    index: 0,
                    force_close: false,
                    loaded: false,
                    expanded: false,
                    blocked_requests: false,
                    // Nothing has loaded yet: the initial URL is what a refusal rolls back to.
                    loaded_url: normalized,
                    loaded_index: 0,
                },
            );
            (None, Some(info))
        }
    };
    if let Some(info) = existing {
        if let Some(window) = app.get_window(&browser_label(info.session)) {
            let _ = window.show();
            let _ = window.set_focus();
        }
        return Ok(info);
    }
    let Some(info) = created else {
        return Err("the meeting browser session was neither found nor created".to_string());
    };
    let session = info.session;
    tracing::info!(session, url = %redact_query(&info.url), host = %info.host, "opening meeting browser");
    tracing::info!(session, "creating the browser window");
    // Suppress external detection as soon as the browser session exists, before the webview
    // has loaded enough to fire its first page event.
    let initial_count = lock_runtime()?.session_count();
    sync_meeting_suppression(initial_count);
    tracing::info!(session, "meeting suppression updated");

    if let Err(error) = build_session_window(&app, session, &info, parsed) {
        let count = if let Ok(mut runtime) = RUNTIME.lock() {
            runtime.sessions.remove(&session);
            Some(runtime.session_count())
        } else {
            None
        };
        if let Some(count) = count {
            sync_meeting_suppression(count);
        }
        // A window may exist even if one of its webviews failed to attach.
        if let Some(window) = app.get_window(&browser_label(session)) {
            let _ = window.close();
        }
        return Err(error);
    }
    tracing::info!(session, "browser window is up");

    let Some(window) = app.get_window(&browser_label(session)) else {
        // The window went away between `build` and here; without the handler below its
        // `Destroyed` event would never finalize the session, which would keep suppressing the
        // external meeting prompt for the rest of the run.
        finalize_session(&app, session);
        return Err(format!("Browser window for session {session} is not open"));
    };
    let handler_app = app.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { api, .. } => {
            let force_close = RUNTIME
                .lock()
                .map(|runtime| runtime.sessions.get(&session).is_none_or(|state| state.force_close))
                .unwrap_or(true);
            // A recording somewhere in Vibe may cover this call: let the main window decide.
            if force_close || !crate::cmd::audio::recording_active() {
                return;
            }
            api.prevent_close();
            if let Err(error) = handler_app.emit_to("main", CLOSE_REQUESTED_EVENT, serde_json::json!({ "session": session })) {
                tracing::warn!("could not emit meeting browser close request: {error}");
            }
        }
        WindowEvent::Destroyed => finalize_session(&handler_app, session),
        #[cfg(not(target_os = "macos"))]
        WindowEvent::Resized(size) => resize_children(&handler_app, session, *size),
        // A display change reports the new physical inner size; the helper re-reads the
        // scale factor, so the children follow the new factor instead of the old one.
        #[cfg(not(target_os = "macos"))]
        WindowEvent::ScaleFactorChanged { new_inner_size, .. } => resize_children(&handler_app, session, *new_inner_size),
        _ => {}
    });

    // Tauri 2.10 has no builder-time window-event hook, so the handler is attached only after
    // `build`: a window destroyed in that gap reports nothing and would leak the session (and its
    // meeting-prompt suppression), so check that it is still there.
    if app.get_window(&browser_label(session)).is_none() {
        finalize_session(&app, session);
        return Err(format!("Browser window for session {session} closed while it was opening"));
    }

    // A webview that never finishes loading shows a blank surface with no explanation. Ask the
    // main window instead, so the user gets retry and close rather than a silent white window.
    {
        let watchdog_app = app.clone();
        let watchdog_url = info.url.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(LOAD_TIMEOUT).await;
            let unloaded = RUNTIME
                .lock()
                .ok()
                .and_then(|runtime| runtime.sessions.get(&session).map(|state| !state.loaded))
                .unwrap_or(false);
            if !unloaded {
                return;
            }
            tracing::warn!(session, url = %redact_query(&watchdog_url), "meeting browser page did not finish loading");
            if let Err(error) = watchdog_app.emit_to("main", LOAD_FAILED_EVENT, serde_json::json!({ "session": session })) {
                tracing::warn!("could not emit meeting browser load failure: {error}");
            }
        });
    }

    let (info, count) = {
        let runtime = lock_runtime()?;
        let info = runtime.sessions.get(&session).map(|state| state.info.clone()).unwrap_or(info);
        (info, runtime.session_count())
    };
    emit_session(&app, &info);
    sync_meeting_suppression(count);
    Ok(info)
}

#[tauri::command]
pub fn meeting_browser_session(session: u64) -> Result<Option<BrowserSessionInfo>, String> {
    let runtime = lock_runtime()?;
    Ok(runtime.sessions.get(&session).map(|state| state.info.clone()))
}

#[tauri::command]
pub fn meeting_browser_navigate(app: AppHandle, session: u64, action: String) -> Result<(), String> {
    let (target, new_index) = {
        let runtime = lock_runtime()?;
        let state = runtime
            .sessions
            .get(&session)
            .ok_or_else(|| format!("Unknown browser session {session}"))?;
        match action.as_str() {
            "back" => {
                if state.index == 0 {
                    return Ok(());
                }
                (state.history[state.index - 1].clone(), Some(state.index - 1))
            }
            "forward" => {
                if state.index + 1 >= state.history.len() {
                    return Ok(());
                }
                (state.history[state.index + 1].clone(), Some(state.index + 1))
            }
            "reload" => (
                state
                    .history
                    .get(state.index)
                    .cloned()
                    .ok_or_else(|| format!("Browser session {session} has no current page"))?,
                None,
            ),
            other => return Err(format!("Unsupported navigation action {other:?}")),
        }
    };

    // A reload of a host the user removed is a navigation too, so it is refused and reported.
    if refuse_if_blocked(&app, session, &target) {
        return Err(format!("{} is not in the allowlist", browser_policy::host_of(&target)));
    }
    let page = app
        .get_webview(&page_label(session))
        .ok_or_else(|| format!("Browser page for session {session} is not open"))?;
    let parsed = Url::parse(&target).map_err(|error| format!("Invalid tracked URL {target:?}: {error}"))?;
    page.navigate(parsed)
        .map_err(|error| format!("Could not navigate the browser page: {error}"))?;

    if let Some(index) = new_index {
        let (changed, count) = {
            let mut runtime = lock_runtime()?;
            let changed = {
                let Some(state) = runtime.sessions.get_mut(&session) else {
                    return Ok(());
                };
                let previous = state.info.clone();
                state.index = index;
                state.info.url = target;
                state.info.host = browser_policy::host_of(&state.info.url);
                state.info.can_back = state.index > 0;
                state.info.can_forward = state.index + 1 < state.history.len();
                (state.info != previous).then(|| state.info.clone())
            };
            (changed, runtime.session_count())
        };
        if let Some(info) = changed {
            emit_session(&app, &info);
        }
        sync_meeting_suppression(count);
    }
    Ok(())
}

/// Load a URL typed into the chrome: a fresh entry in the same session's history.
#[tauri::command]
pub fn meeting_browser_load(app: AppHandle, session: u64, url: String) -> Result<BrowserSessionInfo, String> {
    let parsed = Url::parse(&url).map_err(|error| format!("Invalid URL {url:?}: {error}"))?;
    if parsed.scheme() != "https" {
        return Err(format!(
            "Only https URLs can be opened; {url:?} uses the {} scheme",
            parsed.scheme()
        ));
    }
    if refuse_if_blocked(&app, session, parsed.as_str()) {
        return Err(format!(
            "{} is not in the allowlist",
            browser_policy::host_of(parsed.as_str())
        ));
    }
    let page = app
        .get_webview(&page_label(session))
        .ok_or_else(|| format!("Browser page for session {session} is not open"))?;
    // Navigate first: if the engine refuses, the session's history, address bar and back/forward
    // state must stay on the page that is still shown. `meeting_browser_navigate` has the same
    // order.
    let target = parsed.as_str().to_string();
    page.navigate(parsed)
        .map_err(|error| format!("Could not navigate the browser page: {error}"))?;
    let (info, count) = {
        let mut runtime = lock_runtime()?;
        let state = runtime
            .sessions
            .get_mut(&session)
            .ok_or_else(|| format!("Unknown browser session {session}"))?;
        state.history.truncate(state.index + 1);
        state.history.push(target.clone());
        state.index = state.history.len() - 1;
        state.info.url = target;
        state.info.host = browser_policy::host_of(&state.info.url);
        state.info.can_back = state.index > 0;
        state.info.can_forward = false;
        (state.info.clone(), runtime.session_count())
    };
    emit_session(&app, &info);
    sync_meeting_suppression(count);
    Ok(info)
}

#[tauri::command]
pub fn meeting_browser_open_external(session: u64) -> Result<(), String> {
    let url = {
        let runtime = lock_runtime()?;
        runtime
            .sessions
            .get(&session)
            .map(|state| state.info.url.clone())
            .ok_or_else(|| format!("Unknown browser session {session}"))?
    };
    tauri_plugin_opener::open_url(url, None::<&str>)
        .map_err(|error| format!("Could not open the URL in the system browser: {error}"))
}

#[tauri::command]
pub fn meeting_browser_close(app: AppHandle, session: u64) -> Result<(), String> {
    close_session(&app, session)
}

/// Grow or restore the chrome so the blocked-hosts region fits inside it; the page takes the
/// remaining height. Both webviews are repositioned through the same bounds helper as a resize.
#[tauri::command]
pub fn browser_set_chrome_expanded(app: AppHandle, session: u64, expanded: bool) -> Result<(), String> {
    {
        let mut runtime = lock_runtime()?;
        let state = runtime
            .sessions
            .get_mut(&session)
            .ok_or_else(|| format!("Unknown browser session {session}"))?;
        state.expanded = expanded;
    }
    // macOS has a single page window and no chrome webview to grow.
    #[cfg(not(target_os = "macos"))]
    resize_to_window(&app, session)?;
    #[cfg(target_os = "macos")]
    let _ = &app;
    Ok(())
}

#[tauri::command]
pub fn meeting_browser_confirm_close(app: AppHandle, session: u64, stop_recording: bool) -> Result<(), String> {
    if stop_recording {
        // The recorder listens for this event itself; the browser closes right after.
        if let Err(error) = app.emit("stop_record", serde_json::json!({})) {
            tracing::warn!("could not stop the recording before closing the browser: {error}");
        }
    }
    close_session(&app, session)
}

#[tauri::command]
pub fn meeting_schemes_supported() -> bool {
    crate::custom_protocol::MEETING_SCHEMES_SUPPORTED
}

#[tauri::command]
pub fn meeting_schemes_enabled(app: AppHandle) -> bool {
    schemes_enabled(&app)
}

pub(crate) fn schemes_enabled(app: &AppHandle) -> bool {
    app.store(STORE_FILENAME)
        .ok()
        .and_then(|store| store.get(SCHEMES_KEY))
        .and_then(|value| value.as_bool())
        .unwrap_or(false)
}

#[tauri::command]
pub fn set_meeting_schemes_enabled(app: AppHandle, enabled: bool) -> Result<(), String> {
    if enabled && !crate::custom_protocol::MEETING_SCHEMES_SUPPORTED {
        return Err("registering meeting schemes is not supported on this platform".to_string());
    }
    // Save the intent before touching the system: if the registration then fails, the flag is
    // rolled back, so a failure can never leave the setting on while nothing was registered.
    let store = app.store(STORE_FILENAME).map_err(|error| error.to_string())?;
    store.set(SCHEMES_KEY, serde_json::json!(enabled));
    store.save().map_err(|error| error.to_string())?;
    let registered = if enabled {
        crate::custom_protocol::register_meeting_schemes()
    } else {
        crate::custom_protocol::unregister_meeting_schemes()
    };
    if let Err(error) = registered {
        // Registration is idempotent, so toggling again retries whatever did not apply.
        store.set(SCHEMES_KEY, serde_json::json!(!enabled));
        if let Err(rollback) = store.save() {
            tracing::error!("could not roll back the meeting schemes setting: {rollback}");
        }
        return Err(format!("Could not update the system link handlers: {error}"));
    }
    Ok(())
}

/// A scheme or web link from the system: mapped to https, then either the meeting window
/// (configured host) or the system browser, so the handler never traps an ordinary link.
#[tauri::command]
pub async fn open_meeting_link(app: AppHandle, raw: String) -> Result<Option<BrowserSessionInfo>, String> {
    let url = if raw.starts_with("https://") {
        raw
    } else {
        crate::meeting_schemes::meeting_url(&raw)
            .ok_or_else(|| format!("This link is not a meeting link Vibe can open: {raw:?}"))?
    };
    let allowed = browser_policy::load_allowed(&app);
    if browser_policy::is_allowed_url(&url, &allowed) {
        open_meeting_browser(app, url).await.map(Some)
    } else {
        tauri_plugin_opener::open_url(url, None::<&str>)
            .map_err(|error| format!("Could not open the URL in the system browser: {error}"))?;
        Ok(None)
    }
}

#[tauri::command]
pub fn meeting_browser_retry(app: AppHandle, session: u64) -> Result<(), String> {
    meeting_browser_navigate(app, session, "reload".to_string())
}

#[tauri::command]
pub fn browser_allowed_hosts(app: AppHandle) -> Result<Vec<String>, String> {
    Ok(browser_policy::load_allowed(&app))
}

#[tauri::command]
pub fn browser_blocked_hosts() -> Vec<String> {
    browser_policy::blocked_hosts()
}

/// Add a host to the allowlist and reload the pages whose resources were refused, so they retry.
#[tauri::command]
pub fn browser_allow_host(app: AppHandle, host: String) -> Result<Vec<String>, String> {
    let allowed = browser_policy::allow_host(&app, &host)?;
    // The compiled filters embed the allowlist, so open strict pages get the new rules before
    // the reload below retries their refused resources.
    resource_filter::refresh_strict_filters(&app);
    reload_browser_pages(&app);
    Ok(allowed)
}

#[tauri::command]
pub fn browser_remove_allowed_host(app: AppHandle, host: String) -> Result<Vec<String>, String> {
    let allowed = browser_policy::remove_allowed_host(&app, &host)?;
    // A removed host must stop loading on open pages too: the compiled filters embed the
    // allowlist, so they are recompiled from the list without it.
    resource_filter::refresh_strict_filters(&app);
    Ok(allowed)
}

/// The stored strictness mode (`strict` or `trusted-site`); missing means `strict`.
#[tauri::command]
pub fn get_browser_policy(app: AppHandle) -> String {
    browser_policy::load_policy(&app).as_str().to_string()
}

/// Whether `strict` mode really filters resources on this platform. Where it cannot, Settings
/// must offer the modes as the same navigation gate instead of a privacy difference that is not
/// there (`trusted-site` behaves identically).
#[tauri::command]
pub fn browser_resource_filter_supported() -> bool {
    browser_policy::resource_filter_supported()
}

/// Persist the strictness mode; anything but the two known values is refused.
#[tauri::command]
pub fn set_browser_policy(app: AppHandle, policy: String) -> Result<String, String> {
    let saved = browser_policy::save_policy(&app, &policy)?;
    // The compiled engines swap the rule list on the open pages; the Windows handler asks the
    // cached policy per request, so the next request follows the new mode either way.
    resource_filter::apply_policy(&app, saved);
    Ok(saved.as_str().to_string())
}
