//! The clean-install enumeration engine: what a clean install or clean
//! uninstall may delete, and the two locations it must never touch.
//!
//! The app's data lives in three roots the runtime resolves: the config
//! directory (the settings store, voice profiles, logs), the local-data
//! directory (the default models folder, the server cache, the yt-dlp
//! fallback) and the OS temp folder (`vibe_temp_*` excerpt folders and
//! `vibe*-updater*` leftovers). The saved meetings and transcripts live in
//! the configured projects folder, which the cleanup resolves from the
//! settings **before** anything is deleted and excludes explicitly — by
//! resolved path, so a projects folder nested inside an app-owned root is
//! still protected. A models folder the user pointed somewhere else is user
//! data, not app data, and is excluded the same way.
//!
//! The NSIS pages, the deb/rpm maintainer scripts and the macOS docs all call
//! or mirror this enumeration, so the deletion list follows the directories
//! the app actually uses instead of a hardcoded copy. The command surface
//! that turns it into `vibe clean-data <list|delete>` lives in
//! [`crate::data_roots_cmd`].

use std::path::{Path, PathBuf};

use eyre::{Context, Result};
use tauri::Manager;

use crate::config::{DOCUMENTS_SUBFOLDER, STORE_FILENAME};

/// The CLI subcommand the Windows installer and uninstaller invoke to run
/// the enumeration. `cli.rs` routes it and the NSIS hook's
/// `VIBE_CLEAN_DELETE_DATA` names it as the binary's argument, so it is the
/// one identifier every side of the clean-install change shares.
pub const CLEAN_DATA_COMMAND: &str = "clean-data";

/// Config key holding the projects folder (the meetings and transcripts).
/// Must match `CONFIG_KEYS.projectsPath` in `lib/config-keys.ts`.
pub const PROJECTS_PATH_KEY: &str = "transcription.projectsPath";

/// Config key holding a custom models folder. Must match the key
/// [`crate::cmd::app::get_models_folder`] reads.
pub const MODELS_FOLDER_KEY: &str = "models_folder";

/// Voice profiles file inside the config directory. Mirrors
/// `SPEAKER_PROFILES_FILENAME` in `lib/speaker-profiles.ts`; the deletion is
/// root-level, so only the tests name the file.
#[cfg(test)]
pub const SPEAKER_PROFILES_FILENAME: &str = "speaker-profiles.json";

/// Prefix of the app's temp entries (excerpt folders, downloads, crash file).
/// Matches the pattern [`crate::cleaner::clean_old_files`] cleans at startup.
pub const TEMP_PREFIX: &str = "vibe_temp";

/// Marker of an updater leftover in the temp folder. Together with the
/// `vibe` prefix this mirrors the pattern [`crate::cleaner::clean_updater_files`]
/// cleans at startup: `vibe*-updater*`.
const UPDATER_TEMP_MARKER: &str = "-updater";

/// Categories the config-root deletion covers, as the uninstaller page and
/// the docs name them.
pub const CONFIG_ROOT_CATEGORIES: &str = "settings store, voice profiles, logs";

/// Categories the local-data-root deletion covers.
pub const LOCAL_DATA_CATEGORIES: &str = "default models folder, server cache, yt-dlp fallback";

/// Category of the temp deletions.
pub const TEMP_CATEGORIES: &str = "app temp files (excerpt folders and updater leftovers)";

/// Label of the projects-folder exclusion: the thing that must never go.
pub const PROJECTS_LABEL: &str = "meetings and transcripts (projects folder)";

/// Label of the custom models-folder exclusion.
pub const MODELS_LABEL: &str = "models folder (custom location)";

/// The three data roots the app owns. Everything the running app writes
/// outside the projects folder and a custom models folder lives under one of
/// these.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DataRoots {
    /// Settings store, voice profiles and diagnostic logs.
    pub config_dir: PathBuf,
    /// The default models folder, the server cache and the yt-dlp fallback.
    pub local_data_dir: PathBuf,
    /// The OS temp folder holding `vibe_temp_*` and `vibe*-updater*` entries.
    pub temp_dir: PathBuf,
}

/// The two settings the cleanup must resolve before anything is deleted.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Settings {
    /// The configured projects folder, when the user moved it.
    pub projects_path: Option<PathBuf>,
    /// A custom models folder, when the user pointed it elsewhere.
    pub models_folder: Option<PathBuf>,
}

/// Everything the command needs to build a [`CleanPlan`]: the roots plus the
/// resolved exclusions' sources.
#[derive(Debug, Clone)]
pub struct CleanSpec {
    pub roots: DataRoots,
    pub settings: Settings,
    /// The documents folder, for the default projects location.
    pub documents_dir: PathBuf,
}

/// One entry the cleanup may delete.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Deletion {
    /// The categories the entry deletes, as the page and docs name them.
    pub categories: &'static str,
    pub path: PathBuf,
}

/// One entry the cleanup must never touch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Exclusion {
    pub label: &'static str,
    pub path: PathBuf,
}

/// The deletion list and the exclusion list: what a clean install or clean
/// uninstall does, resolved once, before anything is deleted.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CleanPlan {
    pub deletions: Vec<Deletion>,
    pub exclusions: Vec<Exclusion>,
}

impl CleanSpec {
    /// Build the plan: the three app-owned roots (minus nothing — exclusions
    /// apply at deletion time by resolved path) plus the per-entry temp list.
    ///
    /// The projects folder is excluded wherever it lives. A models folder is
    /// excluded only when it differs from the local-data root, because the
    /// default models folder *is* app data.
    pub fn plan(&self) -> CleanPlan {
        let projects_folder = self
            .settings
            .projects_path
            .clone()
            .unwrap_or_else(|| self.documents_dir.join(DOCUMENTS_SUBFOLDER));
        let mut exclusions = vec![Exclusion {
            label: PROJECTS_LABEL,
            path: projects_folder,
        }];
        if let Some(models_folder) = self.settings.models_folder.as_ref() {
            if comparable(models_folder) != comparable(&self.roots.local_data_dir) {
                exclusions.push(Exclusion {
                    label: MODELS_LABEL,
                    path: models_folder.clone(),
                });
            }
        }
        let mut deletions = vec![
            Deletion {
                categories: CONFIG_ROOT_CATEGORIES,
                path: self.roots.config_dir.clone(),
            },
            Deletion {
                categories: LOCAL_DATA_CATEGORIES,
                path: self.roots.local_data_dir.clone(),
            },
        ];
        deletions.extend(temp_entries(&self.roots.temp_dir).into_iter().map(|path| Deletion {
            categories: TEMP_CATEGORIES,
            path,
        }));
        CleanPlan { deletions, exclusions }
    }
}

/// The `vibe_temp_*` and `vibe*-updater*` entries in the temp folder.
fn temp_entries(temp_dir: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(temp_dir) else {
        return Vec::new();
    };
    let mut matched = Vec::new();
    for entry in entries.flatten() {
        let Some(name) = entry.file_name().into_string().ok() else {
            continue;
        };
        if name.starts_with(TEMP_PREFIX) || (name.starts_with("vibe") && name.contains(UPDATER_TEMP_MARKER)) {
            matched.push(entry.path());
        }
    }
    matched.sort();
    matched
}

/// What actually happened, reported by the delete mode.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct DeletionReport {
    pub deleted: Vec<PathBuf>,
    /// Deletion entries skipped because they sit at or under an exclusion.
    pub kept: Vec<PathBuf>,
    pub failed: Vec<(PathBuf, String)>,
}

/// The canonical form used to compare a deletion against an exclusion: the
/// real path when it exists, the literal one when it does not (yet).
fn comparable(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| path.to_path_buf())
}

/// Does `subject` sit at or under `exclusion`?
fn is_at_or_under(subject: &Path, exclusion: &Path) -> bool {
    subject == exclusion || subject.strip_prefix(exclusion).is_ok()
}

/// Remove `path`, descending into directories, but never touching anything at
/// or under an exclusion. A directory that still holds an exclusion after its
/// other children are gone is left in place — that is the protection working,
/// not a failure.
fn remove_excluding(path: &Path, exclusions: &[PathBuf], report: &mut DeletionReport) {
    let subject = comparable(path);
    if exclusions.iter().any(|exclusion| is_at_or_under(&subject, exclusion)) {
        report.kept.push(path.to_path_buf());
        return;
    }
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        // Never written, or already gone: nothing to do.
        return;
    };
    let file_type = meta.file_type();
    if file_type.is_dir() {
        // Symlinked directories are removed as links, never descended into:
        // a link must not let the cleanup escape the app's own roots.
        if file_type.is_symlink() {
            match std::fs::remove_file(path) {
                Ok(()) => report.deleted.push(path.to_path_buf()),
                Err(e) => report.failed.push((path.to_path_buf(), e.to_string())),
            }
            return;
        }
        if let Ok(entries) = std::fs::read_dir(path) {
            for entry in entries.flatten() {
                remove_excluding(&entry.path(), exclusions, report);
            }
        }
        match std::fs::remove_dir(path) {
            Ok(()) => report.deleted.push(path.to_path_buf()),
            Err(e) => {
                let holds_exclusion = exclusions
                    .iter()
                    .any(|exclusion| comparable(path) != *exclusion && exclusion.starts_with(path));
                if !holds_exclusion {
                    report.failed.push((path.to_path_buf(), e.to_string()));
                }
            }
        }
    } else {
        match std::fs::remove_file(path) {
            Ok(()) => report.deleted.push(path.to_path_buf()),
            Err(e) => report.failed.push((path.to_path_buf(), e.to_string())),
        }
    }
}

/// Run the plan: every deletion entry is removed with the exclusions honored.
pub fn delete_plan(plan: &CleanPlan) -> DeletionReport {
    let exclusions: Vec<PathBuf> = plan.exclusions.iter().map(|e| comparable(&e.path)).collect();
    let mut report = DeletionReport::default();
    for deletion in &plan.deletions {
        remove_excluding(&deletion.path, &exclusions, &mut report);
    }
    report
}

/// Resolve the spec from the running app: the roots from the runtime path
/// resolver, the two settings from the store **file** — read directly, so a
/// corrupt settings file is an error rather than the store plugin's silent
/// empty fallback. An unresolvable spec means unknown custom locations, so
/// the caller refuses to delete.
pub fn resolve_spec(app: &tauri::AppHandle) -> Result<CleanSpec> {
    let paths = app.path();
    let roots = DataRoots {
        config_dir: paths.app_config_dir()?,
        local_data_dir: paths.app_local_data_dir()?,
        temp_dir: std::env::temp_dir(),
    };
    let settings = read_settings(&roots.config_dir)?;
    let documents_dir = paths.document_dir().wrap_err("the documents folder could not be resolved")?;
    Ok(CleanSpec {
        roots,
        settings,
        documents_dir,
    })
}

/// Read the two locations from the settings file. A missing file is a fresh
/// install — the defaults are honest. A file that exists but cannot be read
/// or parsed leaves the custom locations unknown, which the caller treats as
/// a refusal to delete.
fn read_settings(config_dir: &Path) -> Result<Settings> {
    let path = config_dir.join(STORE_FILENAME);
    if !path.exists() {
        return Ok(Settings::default());
    }
    let text = std::fs::read_to_string(&path).wrap_err_with(|| format!("could not read {}", path.display()))?;
    let json: serde_json::Value =
        serde_json::from_str(&text).wrap_err_with(|| format!("{} is not valid JSON", path.display()))?;
    Ok(Settings {
        projects_path: setting_string(&json, &format!("/{}", PROJECTS_PATH_KEY.replace('.', "/"))),
        models_folder: setting_string(&json, &format!("/{MODELS_FOLDER_KEY}")),
    })
}

/// One non-empty string setting, looked up by JSON pointer.
fn setting_string(json: &serde_json::Value, pointer: &str) -> Option<PathBuf> {
    json.pointer(pointer)
        .and_then(serde_json::Value::as_str)
        .filter(|value| !value.trim().is_empty())
        .map(PathBuf::from)
}

// The command surface lives in `data_roots_cmd`; it is re-exported here so
// the one call site (`cli.rs`'s interception of the subcommand) keeps
// addressing it where it always has.
pub use crate::data_roots_cmd::run_clean_data_command;

#[cfg(test)]
#[path = "data_roots_tests.rs"]
mod tests;
