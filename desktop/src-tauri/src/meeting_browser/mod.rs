//! The embedded meeting browser: one window holding the app's chrome above a remote page.
//!
//! Split along the platform seam:
//! - [`lifecycle`]: the session runtime, window creation and geometry, and the navigation gate
//!   every engine backend shares.
//! - [`commands`]: the Tauri commands the chrome, the settings surface and the deep links call.
//! - [`resource_filter`]: the strict-mode per-request resource filter — WebView2 interception on
//!   Windows, a WebKitGTK content filter on Linux, a `WKContentRuleList` on macOS.

mod commands;
mod lifecycle;
mod resource_filter;

// The command macros that `generate_handler!` resolves through `meeting_browser::<name>` paths
// travel with the functions, so a glob keeps main.rs's registration unchanged.
pub(crate) use commands::schemes_enabled;
pub use commands::*;
pub(crate) use lifecycle::window_label;
