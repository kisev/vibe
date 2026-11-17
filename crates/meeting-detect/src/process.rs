use crate::{ProcessInfo, ProcessKind};

/// One supported calling service and the identities its client (and its helpers) can appear
/// under. The list is data: a new client or a helper process is added here and nowhere else.
///
/// Names are matched exactly against the process name or the executable's file name, never as a
/// substring: `Zoom Helper` and `chromedriver` must stay out. Helpers whose microphone session is
/// what the audio stack reports are listed explicitly.
pub(crate) struct Service {
    pub(crate) kind: ProcessKind,
    pub(crate) bundle_ids: &'static [&'static str],
    /// `(prefix, suffix)` pairs for vendor packagers that mint an identity per install, such as
    /// the MSIX family `MSTeams_8wekyb3d8bbwe`.
    pub(crate) bundle_id_patterns: &'static [(&'static str, &'static str)],
    pub(crate) process_names: &'static [&'static str],
}

pub(crate) const SERVICES: &[Service] = &[
    Service {
        kind: ProcessKind::Zoom,
        bundle_ids: &["us.zoom.xos"],
        bundle_id_patterns: &[],
        // `CptHost` is the process Zoom's own capture stack runs in on Windows.
        process_names: &[
            "zoom",
            "zoom.exe",
            "zoom.us",
            "zoom meetings",
            "cpt host",
            "cpthost",
            "cpthost.exe",
        ],
    },
    Service {
        kind: ProcessKind::Teams,
        bundle_ids: &["com.microsoft.teams2", "com.microsoft.teams"],
        // New Teams is an MSIX app. ConsentStore reports its package family rather than
        // `ms-teams.exe`, for example `MSTeams_8wekyb3d8bbwe`.
        bundle_id_patterns: &[("msteams_", "_8wekyb3d8bbwe")],
        process_names: &[
            "teams",
            "teams.exe",
            "ms-teams",
            "ms-teams.exe",
            "msteams",
            "msteams.exe",
            "microsoft teams",
            "microsoft teams classic",
        ],
    },
    Service {
        kind: ProcessKind::Telegram,
        bundle_ids: &["org.telegram.desktop"],
        bundle_id_patterns: &[],
        // Telegram Desktop's calls run inside the client on every platform we ship.
        process_names: &[
            "telegram",
            "telegram.exe",
            "telegramdesktop",
            "telegram desktop",
            "telegram-desktop",
        ],
    },
    Service {
        kind: ProcessKind::Telemost,
        bundle_ids: &["ru.yandex.telemost", "ru.yandex.telemost.desktop"],
        bundle_id_patterns: &[],
        process_names: &[
            "telemost",
            "telemost.exe",
            "yandex telemost",
            "yandex-telemost",
            "telemost desktop",
        ],
    },
    Service {
        kind: ProcessKind::Stream,
        bundle_ids: &["com.microsoft.stream", "com.microsoft.stream.desktop"],
        bundle_id_patterns: &[],
        process_names: &[
            "stream",
            "stream.exe",
            "microsoft stream",
            "ms-stream",
            "ms-stream.exe",
            "stream desktop",
        ],
    },
    Service {
        kind: ProcessKind::Browser,
        bundle_ids: &[
            "com.google.chrome",
            "com.google.chrome.beta",
            "com.google.chrome.dev",
            "com.google.chrome.canary",
            "com.microsoft.edgemac",
            "com.microsoft.edgemac.beta",
            "com.microsoft.edgemac.dev",
            "com.microsoft.edgemac.canary",
            "org.mozilla.firefox",
            "org.mozilla.firefoxdeveloperedition",
            "com.brave.browser",
            "com.brave.browser.beta",
            "com.brave.browser.dev",
            "com.brave.browser.nightly",
            "company.thebrowser.browser",
        ],
        bundle_id_patterns: &[],
        process_names: &[
            "chrome",
            "chrome.exe",
            "google chrome",
            "google-chrome",
            "google-chrome-stable",
            "msedge",
            "msedge.exe",
            "microsoft edge",
            "microsoft-edge",
            "microsoft-edge-stable",
            "firefox",
            "firefox.exe",
            "mozilla firefox",
            "brave",
            "brave.exe",
            "brave browser",
            "brave-browser",
            "brave-browser-stable",
            "arc",
            "arc.exe",
        ],
    },
];

pub(crate) fn source(process: &ProcessInfo) -> Option<ProcessKind> {
    let bundle_id = process.bundle_id.as_deref().map(normalize);
    let name = normalize(&process.name);
    let executable = process.executable.as_deref().map(executable_name);

    // A bundle identity is stronger than a display name or an executable path, so it is resolved
    // across the whole table first: a browser published as `us.zoom.xos` is Zoom, whatever its
    // localized name says.
    if let Some(kind) = bundle_id.as_deref().and_then(|id| {
        SERVICES.iter().find_map(|service| {
            let matches = service.bundle_ids.contains(&id)
                || service
                    .bundle_id_patterns
                    .iter()
                    .any(|(prefix, suffix)| id.starts_with(prefix) && id.ends_with(suffix));
            matches.then_some(service.kind)
        })
    }) {
        return Some(kind);
    }

    SERVICES
        .iter()
        .find_map(|service| exact_identity(&name, executable.as_deref(), service.process_names).then_some(service.kind))
}

fn normalize(value: &str) -> String {
    value.trim().to_ascii_lowercase()
}

/// The file name of an executable path, normalised, without its directory.
///
/// macOS and Linux report `/Applications/zoom.us.app/Contents/MacOS/zoom.us`; matching the whole
/// install path would make the map depend on where the vendor keeps it.
fn executable_name(path: &str) -> String {
    normalize(path.rsplit(['/', '\\']).next().unwrap_or(path))
}

fn exact_identity(name: &str, executable: Option<&str>, candidates: &[&str]) -> bool {
    candidates.contains(&name) || executable.is_some_and(|value| candidates.contains(&value))
}

/// The application the person is looking at, used only where the OS cannot name the process that
/// holds the microphone (macOS before 14.4). The signal is then approximate and the settings say
/// so instead of presenting a guess as a fact.
pub(crate) fn frontmost_application() -> Option<ProcessInfo> {
    platform::frontmost_application()
}

#[cfg(target_os = "macos")]
mod platform {
    use crate::ProcessInfo;
    use objc2::rc::autoreleasepool;
    use objc2_app_kit::NSWorkspace;

    /// `frontmostApplication` is main-thread AppKit, but the detector polls from its own worker.
    /// Reading the application object and its scalar properties is safe off the main thread with
    /// an autorelease pool; the alternative is no attribution at all on older macOS.
    pub(super) fn frontmost_application() -> Option<ProcessInfo> {
        autoreleasepool(|_| {
            let workspace = NSWorkspace::sharedWorkspace();
            let application = workspace.frontmostApplication()?;
            let executable = application
                .executableURL()
                .and_then(|url| url.path())
                .map(|path| path.to_string());
            let bundle_id = application.bundleIdentifier().map(|id| id.to_string());
            let name = application
                .localizedName()
                .map(|name| name.to_string())
                .or_else(|| {
                    executable.as_deref().and_then(|path| {
                        std::path::Path::new(path)
                            .file_name()
                            .and_then(|name| name.to_str())
                            .map(str::to_owned)
                    })
                })
                .or_else(|| bundle_id.clone())
                .unwrap_or_default();
            // The generated method is feature-gated on AppKit's optional `libc` feature; the
            // Objective-C ABI is still a plain signed process identifier.
            let raw_pid: i32 = unsafe { objc2::msg_send![&*application, processIdentifier] };
            Some(ProcessInfo {
                pid: u32::try_from(raw_pid).ok().filter(|pid| *pid > 0),
                name,
                executable,
                bundle_id,
            })
        })
    }
}

#[cfg(not(target_os = "macos"))]
mod platform {
    use crate::ProcessInfo;

    pub(super) fn frontmost_application() -> Option<ProcessInfo> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn process(name: &str, executable: Option<&str>, bundle_id: Option<&str>) -> ProcessInfo {
        ProcessInfo {
            pid: Some(42),
            name: name.into(),
            executable: executable.map(str::to_owned),
            bundle_id: bundle_id.map(str::to_owned),
        }
    }

    #[test]
    fn classifies_zoom_names_executables_and_bundle_id() {
        for (name, executable) in [
            ("zoom.exe", None),
            ("Zoom Meetings", None),
            ("ignored", Some(r"C:\Users\me\AppData\Roaming\Zoom\bin\Zoom.exe")),
            ("ignored", Some("/opt/zoom/zoom")),
            ("ignored", Some("/Applications/zoom.us.app/Contents/MacOS/zoom.us")),
            ("CptHost.exe", None),
        ] {
            assert_eq!(source(&process(name, executable, None)), Some(ProcessKind::Zoom));
        }
        assert_eq!(
            source(&process("Localized Zoom", None, Some("us.zoom.xos"))),
            Some(ProcessKind::Zoom)
        );
    }

    #[test]
    fn classifies_new_and_classic_teams_variants() {
        for (name, executable) in [
            ("Teams.exe", None),
            ("ms-teams", None),
            ("MSTeams.exe", None),
            ("Microsoft Teams", None),
            ("Microsoft Teams classic", None),
            ("ignored", Some(r"C:\Program Files\WindowsApps\MSTeams_1\ms-teams.exe")),
            ("ignored", Some("/usr/bin/teams")),
        ] {
            assert_eq!(source(&process(name, executable, None)), Some(ProcessKind::Teams));
        }
        for bundle_id in ["com.microsoft.teams2", "com.microsoft.teams", "MSTeams_8wekyb3d8bbwe"] {
            assert_eq!(
                source(&process("Localized Teams", None, Some(bundle_id))),
                Some(ProcessKind::Teams)
            );
        }
    }

    #[test]
    fn classifies_telegram_desktop_and_its_bundle() {
        for (name, executable) in [
            ("Telegram.exe", None),
            ("Telegram Desktop", None),
            ("telegram-desktop", None),
            ("ignored", Some("/usr/bin/telegram-desktop")),
            ("ignored", Some(r"C:\Users\me\AppData\Roaming\Telegram Desktop\Telegram.exe")),
        ] {
            assert_eq!(source(&process(name, executable, None)), Some(ProcessKind::Telegram));
        }
        assert_eq!(
            source(&process("Telegram", None, Some("org.telegram.desktop"))),
            Some(ProcessKind::Telegram)
        );
    }

    #[test]
    fn classifies_telemost_desktop_and_bundle() {
        for (name, executable) in [
            ("Telemost.exe", None),
            ("Yandex Telemost", None),
            ("ignored", Some("/opt/yandex/telemost/telemost")),
        ] {
            assert_eq!(source(&process(name, executable, None)), Some(ProcessKind::Telemost));
        }
        assert_eq!(
            source(&process("Telemost", None, Some("ru.yandex.telemost"))),
            Some(ProcessKind::Telemost)
        );
    }

    #[test]
    fn classifies_stream_desktop_and_bundle() {
        for (name, executable) in [
            ("Stream.exe", None),
            ("Microsoft Stream", None),
            ("ms-stream.exe", None),
            ("ignored", Some(r"C:\Program Files\Microsoft Stream\Stream.exe")),
        ] {
            assert_eq!(source(&process(name, executable, None)), Some(ProcessKind::Stream));
        }
        assert_eq!(
            source(&process("Stream", None, Some("com.microsoft.stream"))),
            Some(ProcessKind::Stream)
        );
    }

    #[test]
    fn classifies_supported_browser_names_and_executables() {
        for (name, executable) in [
            ("Google Chrome", None),
            ("chrome.exe", None),
            ("ignored", Some("/usr/bin/google-chrome-stable")),
            ("Microsoft Edge", None),
            ("ignored", Some(r"C:\Program Files\Microsoft\Edge\Application\msedge.exe")),
            ("Firefox", None),
            ("ignored", Some("/usr/lib/firefox/firefox")),
            ("Brave Browser", None),
            ("ignored", Some("/usr/bin/brave-browser")),
            ("Arc", None),
            ("ignored", Some(r"C:\Program Files\WindowsApps\TheBrowserCompany.Arc\Arc.exe")),
        ] {
            assert_eq!(source(&process(name, executable, None)), Some(ProcessKind::Browser));
        }
    }

    #[test]
    fn classifies_stable_and_channel_browser_bundle_ids_exactly() {
        let browser = SERVICES.iter().find(|service| service.kind == ProcessKind::Browser).unwrap();
        for bundle_id in browser.bundle_ids {
            assert_eq!(
                source(&process("Localized Browser", None, Some(bundle_id))),
                Some(ProcessKind::Browser),
                "{bundle_id}"
            );
        }
    }

    #[test]
    fn bundle_identity_takes_priority_over_a_misleading_display_name() {
        assert_eq!(
            source(&process("Google Chrome", Some("chrome"), Some("us.zoom.xos"))),
            Some(ProcessKind::Zoom)
        );
        assert_eq!(
            source(&process("Zoom", Some("zoom"), Some("com.microsoft.teams2"))),
            Some(ProcessKind::Teams)
        );
    }

    #[test]
    fn rejects_helpers_substrings_and_paths_whose_directory_only_matches() {
        for candidate in [
            process("zoom-helperish", None, None),
            process("Zoom Helper", None, None),
            process("Teams Helper", None, None),
            process("chromedriver", None, None),
            process("Google Chrome Helper", None, None),
            process("Brave Browser Helper", None, None),
            process("arc-helper", None, None),
            process("notes about zoom.exe", None, None),
            process("Update", Some(r"C:\Users\me\AppData\Local\Microsoft\Teams\Update.exe"), None),
            process(
                "Google Chrome Helper",
                Some("/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Helper"),
                Some("com.google.Chrome.helper"),
            ),
        ] {
            assert_eq!(source(&candidate), None, "{candidate:?}");
        }
    }

    #[test]
    fn matching_is_ascii_case_insensitive_but_still_exact() {
        assert_eq!(source(&process("  GOOGLE CHROME  ", None, None)), Some(ProcessKind::Browser));
        assert_eq!(source(&process("Zoom.US", None, None)), Some(ProcessKind::Zoom));
        assert_eq!(source(&process("Teams.exe.old", None, None)), None);
        assert_eq!(source(&process("browser.company.thebrowser.browser", None, None)), None);
    }
}
