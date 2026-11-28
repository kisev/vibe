//! The strict-mode resource filter, one mechanism per engine.
//!
//! `crate::browser_policy` owns the allowlist and the blocked-host registry; each platform
//! segment only translates an engine's event into a decision and records what it refused.
//! Windows intercepts every resource request through WebView2's `WebResourceRequested`; the
//! handler is installed in every mode and asks the cached policy, so a Settings change applies
//! to an already-open page on its next request. WebKitGTK and WKWebView have no per-request
//! hook an app can answer, so they compile [`crate::browser_policy::strict_filter_json`] into a
//! content filter that the engine enforces: the rule list is installed only under `strict` and
//! swapped when the allowlist it embeds changes, and WebKitGTK reports refused resources
//! through its `resource-load-started` signal (emitted when the page schedules a load, before
//! the network-side filter decides). A platform whose filter cannot be installed withdraws
//! `strict` for the run through [`crate::browser_policy::note_resource_filter_unavailable`]
//! and logs the gap — never a silent degrade to navigation-only blocking that still calls
//! itself strict.

use tauri::AppHandle;
#[cfg(not(windows))]
use tauri::Manager;

#[cfg(target_os = "linux")]
mod webkit;
#[cfg(target_os = "macos")]
mod wkwebview;

/// Install this platform's strict-mode resource filter on one page webview, at creation time.
pub(super) fn install(page: &tauri::Webview, app: AppHandle, session: u64) {
    #[cfg(windows)]
    install_resource_interceptor(page, app, session);
    // The compiled engines cannot ask the cached policy per request: the rule list itself is
    // the enforcement, so it is installed only under strict and swapped when the embedded
    // allowlist changes. The reporting hook runs in every mode, like the Windows handler.
    #[cfg(not(windows))]
    {
        attach_refused_resource_reporter(page, app.clone(), session);
        if strict_filter_wanted() {
            install_compiled_filter(page, app, session);
        }
    }
}

/// Apply a policy change to every open page: `strict` installs the compiled filter, the other
/// mode removes it, so the next request follows the new mode without reopening the window.
pub(super) fn apply_policy(app: &AppHandle, policy: crate::browser_policy::Policy) {
    // The Windows handler asks the cached policy per request; a mode change applies to open
    // pages on their next request with nothing to swap.
    #[cfg(windows)]
    let _ = (app, policy);
    #[cfg(not(windows))]
    for_each_page(app, |page, session| match policy {
        crate::browser_policy::Policy::Strict => install_compiled_filter(page, app.clone(), session),
        crate::browser_policy::Policy::TrustedSite => remove_compiled_filter(page),
    });
}

/// Refresh the compiled filters after the allowlist changed: the JSON embeds the list, so every
/// open strict page gets the new rules (Windows reads the list per request; nothing to swap).
pub(super) fn refresh_strict_filters(app: &AppHandle) {
    #[cfg(windows)]
    let _ = app;
    #[cfg(not(windows))]
    if strict_filter_wanted() {
        for_each_page(app, |page, session| {
            remove_compiled_filter(page);
            install_compiled_filter(page, app.clone(), session);
        });
    }
}

/// Whether the cached policy wants the compiled filter installed on the open pages.
#[cfg(not(windows))]
fn strict_filter_wanted() -> bool {
    crate::browser_policy::cached_policy() == crate::browser_policy::Policy::Strict
}

/// Run `action` on the page webview of every open session.
#[cfg(not(windows))]
fn for_each_page(app: &AppHandle, mut action: impl FnMut(&tauri::Webview, u64)) {
    let sessions: Vec<u64> = match super::lifecycle::RUNTIME.lock() {
        Ok(runtime) => runtime.sessions.keys().copied().collect(),
        Err(_) => return,
    };
    for session in sessions {
        if let Some(page) = app.get_webview(&super::lifecycle::page_label(session)) {
            action(&page, session);
        }
    }
}

#[cfg(not(windows))]
fn install_compiled_filter(page: &tauri::Webview, app: AppHandle, session: u64) {
    #[cfg(target_os = "linux")]
    webkit::install_compiled_filter(page, app, session);
    #[cfg(target_os = "macos")]
    wkwebview::install_compiled_filter(page, app, session);
    // A platform with no filter implementation must not keep offering `strict` as if it
    // filtered resources: the gap is reported and the mode withdrawn for the run.
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    {
        let _ = (page, app, session);
        crate::browser_policy::note_resource_filter_unavailable("no resource filter exists for this platform");
    }
}

#[cfg(not(windows))]
fn remove_compiled_filter(page: &tauri::Webview) {
    #[cfg(target_os = "linux")]
    webkit::remove_compiled_filter(page);
    #[cfg(target_os = "macos")]
    wkwebview::remove_compiled_filter(page);
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    let _ = page;
}

/// Watch the page's resource loads and record the ones strict mode refuses, so the blocked list
/// — the remedy for a broken page — fills on engines whose filter blocks silently.
#[cfg(not(windows))]
fn attach_refused_resource_reporter(page: &tauri::Webview, app: AppHandle, session: u64) {
    #[cfg(target_os = "linux")]
    webkit::attach_refused_resource_reporter(page, app, session);
    // macOS exposes no public per-resource callback; refused navigations are still recorded by
    // the shared navigation gate, and the filter itself enforces the policy.
    #[cfg(not(target_os = "linux"))]
    let _ = (page, app, session);
}

/// Record a refused resource request: the host joins the blocked registry (so the chrome and
/// Settings can offer Allow) and the session is marked, so allowing a host reloads this page.
#[cfg_attr(target_os = "macos", allow(dead_code))]
fn record_refused_resource(app: &AppHandle, session: u64, uri: &str) {
    let host = crate::browser_policy::host_of(uri);
    if host.is_empty() {
        return;
    }
    crate::browser_policy::record_blocked_host(app, &host);
    // Mark the page so allowing a host reloads this session and retries, and only this one.
    if let Ok(mut runtime) = super::lifecycle::RUNTIME.lock() {
        if let Some(state) = runtime.sessions.get_mut(&session) {
            state.blocked_requests = true;
        }
    }
}

/// Report that this window's strict resource filter could not be installed: `strict` is
/// withdrawn for the run and the reason logged, so the gap is visible instead of a silent
/// fallback to navigation-only blocking.
fn report_filter_unavailable(session: u64, reason: String) {
    tracing::warn!(
        session,
        "could not install the strict resource filter ({reason}); \
         strict mode is not enforced for this window — navigation blocking stays on"
    );
    crate::browser_policy::note_resource_filter_unavailable(&reason);
}

/// `with_webview` could not reach the platform handle. A session that is already gone took its
/// webview with it, so only a live session means a real enforcement gap.
fn report_dispatch_failure(session: u64, error: tauri::Error) {
    let live = super::lifecycle::RUNTIME
        .lock()
        .map(|runtime| runtime.sessions.contains_key(&session))
        .unwrap_or(false);
    if live {
        report_filter_unavailable(session, format!("could not reach the webview handle: {error}"));
    }
}

#[cfg(windows)]
fn install_resource_interceptor(page: &tauri::Webview, app: AppHandle, session: u64) {
    // `with_webview` runs the closure on the UI thread, where WebView2 expects its COM calls.
    // Any failure must leave the window usable: navigation blocking is already installed, and
    // the gap is reported so `strict` stops being offered for this run.
    if let Err(error) = page.with_webview(move |platform| {
        // SAFETY: the closure runs on the main thread; every COM result is checked below.
        if let Err(error) = unsafe { attach_resource_filter(&platform, &app, session) } {
            report_filter_unavailable(session, error);
        }
    }) {
        report_dispatch_failure(session, error);
    }
}

/// # Safety
///
/// Must run on the UI/main thread with the handle of the webview the filter belongs to: WebView2
/// COM objects are apartment-bound. The handler registered here captures clones of `app` and of
/// the webview's environment and lives at least as long as the webview, so both stay valid for
/// the handler's lifetime.
#[cfg(windows)]
unsafe fn attach_resource_filter(
    platform: &tauri::webview::PlatformWebview,
    app: &AppHandle,
    session: u64,
) -> Result<(), String> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2, ICoreWebView2WebResourceRequestedEventArgs, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
    };
    use webview2_com::WebResourceRequestedEventHandler;
    use windows::core::HSTRING;

    let controller = platform.controller();
    let core = controller.CoreWebView2().map_err(|error| error.to_string())?;
    let environment = platform.environment();
    core.AddWebResourceRequestedFilter(&HSTRING::from("*"), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL)
        .map_err(|error| error.to_string())?;

    let handler_app = app.clone();
    let handler_environment = environment.clone();
    let handler = WebResourceRequestedEventHandler::create(Box::new(
        move |_sender: Option<ICoreWebView2>, args: Option<ICoreWebView2WebResourceRequestedEventArgs>| {
            let Some(args) = args else { return Ok(()) };
            if let Err(error) = block_resource_request(&handler_app, &handler_environment, &args, session) {
                tracing::warn!("could not block a WebView2 resource request: {error}");
            }
            Ok(())
        },
    ));
    core.add_WebResourceRequested(&handler, std::ptr::null_mut())
        .map_err(|error| error.to_string())?;
    Ok(())
}

/// Answer a refused resource request with an error response, so the engine does not retry and
/// the page sees the origin as unavailable. Allowed requests are left to the engine.
///
/// # Safety
///
/// Called only from the resource handler of one live webview, on the UI thread: `environment`
/// and `args` belong to that webview and are valid only for the duration of the event. The
/// request's `PWSTR` is owned by the request and taken with `take_pwstr`; the response built from
/// `environment` is handed to `args`, which takes ownership.
#[cfg(windows)]
unsafe fn block_resource_request(
    app: &AppHandle,
    environment: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Environment,
    args: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2WebResourceRequestedEventArgs,
    session: u64,
) -> Result<(), String> {
    use windows::core::{HSTRING, PWSTR};
    use windows::Win32::System::Com::IStream;

    let request = args.Request().map_err(|error| error.to_string())?;
    let mut uri = PWSTR::null();
    request.Uri(&mut uri).map_err(|error| error.to_string())?;
    let uri = webview2_com::take_pwstr(uri);
    // The filter is installed in every mode; the cached policy decides whether this request is
    // refused, so a Settings change applies without reopening the page and no store is read here.
    let allowed = crate::browser_policy::allowed();
    if !crate::browser_policy::blocks_resource(&uri, allowed.as_slice()) {
        return Ok(());
    }
    record_refused_resource(app, session, &uri);
    let reason = HSTRING::from("Blocked by Vibe");
    let headers = HSTRING::from("");
    let response = environment
        .CreateWebResourceResponse(None::<&IStream>, 403, &reason, &headers)
        .map_err(|error| error.to_string())?;
    args.SetResponse(&response).map_err(|error| error.to_string())?;
    Ok(())
}
