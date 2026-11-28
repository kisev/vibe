//! WebKitGTK: strict enforcement through a compiled user content filter, and refused-resource
//! reporting through the `resource-load-started` signal.
//!
//! The safe `webkit2gtk` crate leaves `WebKitUserContentFilter` unbound, so the store and
//! manager calls go through its `ffi` re-export (the same `webkit2gtk-sys` crate the bindings
//! use). Every call runs on the main thread: `with_webview` dispatches its closure there, and
//! the save callback arrives on the main context, in the same thread.

use crate::browser_policy;
use tauri::{AppHandle, Manager};
use webkit2gtk::{UserContentManagerExt, WebViewExt};

/// The store identifier of the strict resource filter. Saving with the same identifier
/// replaces the stored rules, so an allowlist change is one save away.
const FILTER_IDENTIFIER: &str = "vibe-strict-resource-filter";

/// Compile the strict filter from the current allowlist and add it to the page's user content
/// manager. The save is asynchronous: the engine blocks from the moment the compiled filter is
/// added, in the completion callback.
pub(super) fn install_compiled_filter(page: &tauri::Webview, app: AppHandle, session: u64) {
    if let Err(error) = page.with_webview(move |platform| {
        let webview = platform.inner();
        if let Err(error) = install_on(&webview, &app, session) {
            super::report_filter_unavailable(session, error);
        }
    }) {
        super::report_dispatch_failure(session, error);
    }
}

/// Remove the compiled filters from the page's user content manager, so a policy change to
/// `trusted-site` unblocks resources on the next request.
pub(super) fn remove_compiled_filter(page: &tauri::Webview) {
    if let Err(error) = page.with_webview(|platform| {
        let webview = platform.inner();
        if let Some(manager) = webview.user_content_manager() {
            manager.remove_all_filters();
        }
    }) {
        // The page would stay filtered, which is more restrictive than the mode asked for;
        // no request reaches a refused origin, so this is a warning, not a withdrawn mode.
        tracing::warn!("could not remove the WebKitGTK content filter: {error}");
    }
}

/// Report refused resources: the content filter blocks inside the engine with no callback, but
/// the page scheduling a load is visible before the network side decides, so the same decision
/// function names the host the filter is about to refuse.
pub(super) fn attach_refused_resource_reporter(page: &tauri::Webview, app: AppHandle, session: u64) {
    if let Err(error) = page.with_webview(move |platform| {
        let webview = platform.inner();
        webview.connect_resource_load_started(move |_view, _resource, request| {
            // `WebViewExt::uri` is in scope too, so the request's method is named through its
            // own trait to keep the two `uri`s apart.
            let Some(uri) = webkit2gtk::URIRequestExt::uri(request) else {
                return;
            };
            // The same check the Windows handler makes per request, in every mode:
            // `trusted-site` answers false here and nothing is recorded.
            let allowed = browser_policy::allowed();
            if browser_policy::blocks_resource(uri.as_str(), allowed.as_slice()) {
                super::record_refused_resource(&app, session, uri.as_str());
            }
        });
    }) {
        tracing::warn!("could not watch the page's resource loads: {error}");
    }
}

/// Everything the asynchronous save completion needs: the manager that will receive the
/// compiled filter (held by its own reference, so a webview closing mid-save cannot dangle
/// it), the store to finish the save on, and the session for reporting a failure.
struct SaveContext {
    manager: webkit2gtk::UserContentManager,
    store: *mut webkit2gtk::ffi::WebKitUserContentFilterStore,
    session: u64,
}

fn install_on(webview: &webkit2gtk::WebView, app: &AppHandle, session: u64) -> Result<(), String> {
    let manager = webview
        .user_content_manager()
        .ok_or_else(|| "the page webview has no user content manager".to_string())?;
    let store_dir = filter_store_dir(app)?;
    let json = browser_policy::strict_filter_json(&browser_policy::allowed());
    // SAFETY: the strings are valid for the duration of the calls they are passed to; the store
    // is a new full-ownership object; the GBytes is released by us after `save` (it takes its
    // own reference); the context is freed by the completion callback, which GLib always
    // invokes because the task completes even on the error paths.
    unsafe {
        use std::os::unix::ffi::OsStrExt;
        let path = std::ffi::CString::new(store_dir.as_os_str().as_bytes())
            .map_err(|error| format!("the filter store path is not a C string: {error}"))?;
        let identifier = std::ffi::CString::new(FILTER_IDENTIFIER).expect("the identifier is a fixed string without NUL bytes");
        let store = webkit2gtk::ffi::webkit_user_content_filter_store_new(path.as_ptr());
        if store.is_null() {
            return Err("could not create the WebKitGTK filter store".to_string());
        }
        let bytes = webkit2gtk::glib::ffi::g_bytes_new(json.as_ptr().cast(), json.len());
        let context = Box::into_raw(Box::new(SaveContext {
            manager: manager.clone(),
            store,
            session,
        }));
        webkit2gtk::ffi::webkit_user_content_filter_store_save(
            store,
            identifier.as_ptr(),
            bytes,
            std::ptr::null_mut(),
            Some(save_completed),
            context.cast(),
        );
        webkit2gtk::glib::ffi::g_bytes_unref(bytes);
    }
    Ok(())
}

/// The completion of `webkit_user_content_filter_store_save`: takes the compiled filter (or the
/// error), adds it to the waiting manager, and frees the context.
///
/// # Safety
///
/// Runs on the main context (the same thread the save was started on) with the `GAsyncResult`
/// of that save and the exact context pointer passed as its user data. The store is the
/// context's own full reference; the filter returned by `save_finish` is full ownership, and
/// the manager keeps its own reference once `add_filter` is called, so the handle is released
/// right after.
unsafe extern "C" fn save_completed(
    _source: *mut webkit2gtk::glib::gobject_ffi::GObject,
    result: *mut webkit2gtk::gio::ffi::GAsyncResult,
    user_data: *mut std::ffi::c_void,
) {
    let context = Box::from_raw(user_data.cast::<SaveContext>());
    let mut error: *mut webkit2gtk::glib::ffi::GError = std::ptr::null_mut();
    let filter = webkit2gtk::ffi::webkit_user_content_filter_store_save_finish(context.store, result, &mut error);
    if !error.is_null() {
        let reason = glib_error_message(error);
        webkit2gtk::glib::ffi::g_error_free(error);
        super::report_filter_unavailable(context.session, reason);
    } else if filter.is_null() {
        // Neither a filter nor an error: WebKit did not compile anything, and staying quiet
        // here would be exactly the silent gap the design forbids.
        super::report_filter_unavailable(context.session, "the WebKitGTK filter store saved no filter".to_string());
    } else {
        use webkit2gtk::glib::translate::ToGlibPtr;
        webkit2gtk::ffi::webkit_user_content_manager_add_filter(context.manager.to_glib_none().0, filter);
        webkit2gtk::ffi::webkit_user_content_filter_unref(filter);
    }
    webkit2gtk::glib::gobject_ffi::g_object_unref(context.store.cast());
}

/// A readable message from a `GError`, freed by the caller.
///
/// # Safety
///
/// `error` must be a live, full-ownership `GError` owned by the caller.
unsafe fn glib_error_message(error: *mut webkit2gtk::glib::ffi::GError) -> String {
    if error.is_null() {
        return "unknown WebKitGTK error".to_string();
    }
    let message = (*error).message;
    if message.is_null() {
        return "WebKitGTK reported no message".to_string();
    }
    std::ffi::CStr::from_ptr(message).to_string_lossy().into_owned()
}

/// Where the compiled filter persists between runs: the app cache, in a directory of its own.
/// The store directory must exist before the store is created.
fn filter_store_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|error| format!("could not resolve the app cache directory: {error}"))?
        .join("browser-content-filter");
    std::fs::create_dir_all(&dir).map_err(|error| format!("could not create {}: {error}", dir.display()))?;
    Ok(dir)
}
