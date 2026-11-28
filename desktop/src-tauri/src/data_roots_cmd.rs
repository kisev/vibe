//! The `clean-data` command surface: the CLI subcommand the Windows
//! installer and uninstaller invoke, built on the enumeration engine in
//! [`crate::data_roots`].
//!
//! ```console
//! vibe clean-data list    # enumerate only
//! vibe clean-data delete  # delete the app-owned data, honoring the exclusions
//! ```
//!
//! `cli.rs` intercepts the subcommand before the arguments are forwarded to
//! the server binary. The output carries the exclusion list the installer
//! pages promise, and delete refuses to run when the spec — and with it the
//! exclusions — could not be resolved, so unknown custom locations never
//! turn into a blind deletion.

use eyre::Result;

use crate::data_roots::{delete_plan, resolve_spec, CleanPlan, CleanSpec, DeletionReport};

/// The command's mode: enumerate only, or delete.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CleanDataMode {
    List,
    Delete,
}

impl CleanDataMode {
    pub fn parse(arg: Option<&str>) -> std::result::Result<Self, String> {
        match arg {
            Some("list") => Ok(Self::List),
            Some("delete") => Ok(Self::Delete),
            Some(other) => Err(format!("clean-data: unknown mode '{other}'")),
            None => Err("clean-data: a mode is required".to_string()),
        }
    }
}

/// Print the plan: one `delete:` line per deletion, one `keep:` line per
/// exclusion, so the output carries the exclusion list the pages promise.
fn print_plan(plan: &CleanPlan) {
    for deletion in &plan.deletions {
        println!("clean-data delete: {} — {}", deletion.categories, deletion.path.display());
    }
    for exclusion in &plan.exclusions {
        println!("clean-data keep: {} — {}", exclusion.label, exclusion.path.display());
    }
}

fn print_report(report: &DeletionReport) {
    for path in &report.deleted {
        println!("clean-data removed: {}", path.display());
    }
    for path in &report.kept {
        println!("clean-data kept: {}", path.display());
    }
    for (path, reason) in &report.failed {
        eprintln!("clean-data could not remove {}: {reason}", path.display());
    }
}

/// Run one mode against a resolved (or failed) spec. Returns the process exit
/// code. Delete refuses to run when the spec — and with it the exclusions —
/// could not be resolved, so unknown custom locations never turn into a
/// blind deletion.
fn execute(mode: CleanDataMode, spec: Result<CleanSpec>) -> i32 {
    let spec = match spec {
        Ok(spec) => spec,
        Err(error) => {
            eprintln!("clean-data: {error:#}");
            if mode == CleanDataMode::Delete {
                eprintln!("clean-data: refusing to delete — the projects folder's location could not be resolved");
            }
            return 1;
        }
    };
    let plan = spec.plan();
    match mode {
        CleanDataMode::List => {
            print_plan(&plan);
            0
        }
        CleanDataMode::Delete => {
            print_plan(&plan);
            let report = delete_plan(&plan);
            print_report(&report);
            if report.failed.is_empty() {
                0
            } else {
                1
            }
        }
    }
}

/// The command body: resolve, then enumerate or delete. Returns the process
/// exit code.
pub fn run_clean_data_command(app: &tauri::AppHandle, mode_arg: Option<&str>) -> i32 {
    let mode = match CleanDataMode::parse(mode_arg) {
        Ok(mode) => mode,
        Err(message) => {
            eprintln!("{message}");
            eprintln!("usage: vibe clean-data <list|delete>");
            return 2;
        }
    };
    execute(mode, resolve_spec(app))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::data_roots::{DataRoots, Settings, PROJECTS_LABEL};
    use eyre::eyre;
    use std::fs;

    /// A minimal fixture: roots plus the two files the mode assertions read.
    /// The engine's own tests (`data_roots_tests.rs`) cover the full layout.
    fn spec_with_app_files(tag: &str) -> CleanSpec {
        let base = std::env::temp_dir().join(format!("vibe-clean-cmd-{}-{tag}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let roots = DataRoots {
            config_dir: base.join("config").join("github.com.thewh1teagle.vibe"),
            local_data_dir: base.join("local").join("github.com.thewh1teagle.vibe"),
            temp_dir: base.join("tmp"),
        };
        fs::create_dir_all(&roots.config_dir).unwrap();
        fs::create_dir_all(&roots.local_data_dir).unwrap();
        fs::write(roots.config_dir.join(crate::config::STORE_FILENAME), "{}").unwrap();
        fs::write(roots.local_data_dir.join("model.bin"), "model").unwrap();
        CleanSpec {
            roots: roots.clone(),
            settings: Settings::default(),
            documents_dir: base.join("Documents"),
        }
    }

    #[test]
    fn the_modes_parse_and_an_unknown_mode_is_a_usage_error() {
        assert_eq!(CleanDataMode::parse(Some("list")), Ok(CleanDataMode::List));
        assert_eq!(CleanDataMode::parse(Some("delete")), Ok(CleanDataMode::Delete));
        assert!(CleanDataMode::parse(None).is_err());
        assert!(CleanDataMode::parse(Some("nuke")).is_err());
    }

    #[test]
    fn list_reports_the_plan_and_touches_nothing() {
        let spec = spec_with_app_files("list-mode");
        let code = execute(CleanDataMode::List, Ok(spec.clone()));
        assert_eq!(code, 0);
        assert!(spec.roots.config_dir.join(crate::config::STORE_FILENAME).exists());
        assert!(spec.roots.local_data_dir.join("model.bin").exists());
        // The plan the listing prints carries the exclusion list.
        assert_eq!(spec.plan().exclusions[0].label, PROJECTS_LABEL);
    }

    #[test]
    fn delete_reports_and_removes() {
        let spec = spec_with_app_files("delete-mode");
        let code = execute(CleanDataMode::Delete, Ok(spec.clone()));
        assert_eq!(code, 0);
        assert!(!spec.roots.config_dir.join(crate::config::STORE_FILENAME).exists());
        assert!(!spec.roots.local_data_dir.join("model.bin").exists());
    }

    #[test]
    fn both_modes_refuse_to_run_when_the_exclusions_could_not_be_resolved() {
        let spec = spec_with_app_files("refuse");
        let unresolved = || Err::<CleanSpec, _>(eyre!("{} is not valid JSON", crate::config::STORE_FILENAME));
        assert_eq!(execute(CleanDataMode::List, unresolved()), 1);
        assert_eq!(execute(CleanDataMode::Delete, unresolved()), 1);
        // Nothing was deleted by either refusal.
        assert!(spec.roots.config_dir.join(crate::config::STORE_FILENAME).exists());
        assert!(spec.roots.local_data_dir.join("model.bin").exists());
    }
}
