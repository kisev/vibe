//! WKWebView: strict enforcement through a `WKContentRuleList` compiled from the same JSON the
//! WebKitGTK engine uses.
//!
//! The rule list is compiled by the shared `WKContentRuleListStore` and added to the page's
//! `WKUserContentController`; `removeAllContentRuleLists` takes it off again when the policy
//! leaves `strict`. Compilation is asynchronous, and WebKit calls the completion handler on the
//! main thread — the same thread `with_webview` dispatches to.
//!
//! Not verified here: this segment is `cfg(target_os = "macos")` and no Apple SDK exists on the
//! Linux development host, so it waits for macOS CI. The public WebKit API reports blocked
//! resource loads to nobody, so the blocked-host registry fills from refused navigations (the
//! shared `on_navigation` gate) rather than per-resource reporting on this engine.

use crate::browser_policy;
use objc2::rc::Retained;
use objc2::MainThreadMarker;
use objc2_foundation::NSString;
use objc2_web_kit::{WKContentRuleList, WKContentRuleListStore, WKUserContentController};

/// The store identifier of the strict resource filter. Saving with the same identifier
/// replaces the stored rules, so an allowlist change is one compile away.
const FILTER_IDENTIFIER: &str = "vibe-strict-resource-filter";

/// Compile the strict filter from the current allowlist and add it to the page's content
/// controller. The compile is asynchronous: the engine blocks from the moment the compiled
/// rule list is added, in the completion handler.
pub(super) fn install_compiled_filter(page: &tauri::Webview, _app: tauri::AppHandle, session: u64) {
    if let Err(error) = page.with_webview(move |platform| {
        // SAFETY: `with_webview` runs on the main thread, and the controller pointer is the
        // webview's own retained `WKUserContentController`; `Retained::retain` takes a
        // reference of ours so the completion handler cannot outlive the webview's.
        let Some(controller) = (unsafe { Retained::retain(platform.controller() as *mut WKUserContentController) }) else {
            super::report_filter_unavailable(session, "the webview has no content controller".to_string());
            return;
        };
        if let Err(error) = install_on(controller, session) {
            super::report_filter_unavailable(session, error);
        }
    }) {
        super::report_dispatch_failure(session, error);
    }
}

/// Remove the rule lists from the page's content controller, so a policy change to
/// `trusted-site` unblocks resources on the next request.
pub(super) fn remove_compiled_filter(page: &tauri::Webview) {
    if let Err(error) = page.with_webview(|platform| {
        // SAFETY: same as in `install_compiled_filter` — the main thread, the webview's own
        // controller, an extra reference for the duration of the call.
        let Some(controller) = (unsafe { Retained::retain(platform.controller() as *mut WKUserContentController) }) else {
            return;
        };
        // SAFETY: `removeAllContentRuleLists` only touches the rule lists this module adds;
        // wry itself installs none, and user scripts are a different collection.
        unsafe { controller.removeAllContentRuleLists() };
    }) {
        // The page would stay filtered, which is more restrictive than the mode asked for;
        // no request reaches a refused origin, so this is a warning, not a withdrawn mode.
        tracing::warn!("could not remove the WKContentRuleList: {error}");
    }
}

fn install_on(controller: Retained<WKUserContentController>, session: u64) -> Result<(), String> {
    let Some(mtm) = MainThreadMarker::new() else {
        return Err("the filter must be installed on the main thread".to_string());
    };
    // SAFETY: `defaultStore` is a main-thread-only class method returning the shared store.
    let Some(store) = (unsafe { WKContentRuleListStore::defaultStore(mtm) }) else {
        return Err("no WKContentRuleListStore is available".to_string());
    };
    let identifier = NSString::from_str(FILTER_IDENTIFIER);
    let json = NSString::from_str(&browser_policy::strict_filter_json(&browser_policy::allowed()));
    // The completion handler owns its own reference to the controller, so the webview closing
    // before the compile finishes cannot dangle it.
    let completion_controller = controller.clone();
    let completion = block2::RcBlock::new(
        move |rule_list: *mut WKContentRuleList, error: *mut objc2_foundation::NSError| {
            if !error.is_null() {
                // SAFETY: WebKit hands the error to the handler and releases it afterwards;
                // reading the description here keeps the borrow inside the handler.
                let reason = unsafe { error_description(error) };
                super::report_filter_unavailable(session, reason);
                return;
            }
            if rule_list.is_null() {
                // Neither a rule list nor an error: staying quiet here would be exactly the
                // silent gap the design forbids.
                super::report_filter_unavailable(session, "the rule list did not compile".to_string());
                return;
            }
            // SAFETY: the rule list is borrowed for the handler's duration (WebKit releases
            // it once the handler returns), and `addContentRuleList` keeps the reference
            // the controller needs inside its own collection.
            unsafe { completion_controller.addContentRuleList(&*rule_list) };
        },
    );
    // SAFETY: the store, identifier and JSON live across the call; the completion handler is
    // called on the main thread exactly once, with either a rule list or an error.
    unsafe {
        store.compileContentRuleListForIdentifier_encodedContentRuleList_completionHandler(
            Some(&identifier),
            Some(&json),
            Some(&completion),
        );
    }
    Ok(())
}

/// A readable message for the compile failure.
///
/// # Safety
///
/// `error` must be a live `NSError` reference, borrowed only for the duration of the call.
unsafe fn error_description(error: *mut objc2_foundation::NSError) -> String {
    // SAFETY: the pointer is non-null, and the description is a retained string that stays
    // alive for the handler's duration; converting it copies the text out.
    unsafe { (*error).localizedDescription() }.to_string()
}
