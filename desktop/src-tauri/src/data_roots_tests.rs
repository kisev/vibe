//! Tests for the clean-install enumeration engine: the plan, the
//! exclusion-honoring deletion, and the mirrors (maintainer scripts, NSIS
//! hook, docs page) that must not drift from it. The command surface's tests
//! live in `data_roots_cmd.rs`.

use super::*;
use std::fs;

fn fixture(tag: &str) -> DataRoots {
    let base = std::env::temp_dir().join(format!("vibe-clean-data-{}-{tag}", std::process::id()));
    let _ = fs::remove_dir_all(&base);
    let roots = DataRoots {
        config_dir: base.join("config").join("github.com.thewh1teagle.vibe"),
        local_data_dir: base.join("local").join("github.com.thewh1teagle.vibe"),
        temp_dir: base.join("tmp"),
    };
    for dir in [&roots.config_dir, &roots.local_data_dir, &roots.temp_dir] {
        fs::create_dir_all(dir).unwrap();
    }
    roots
}

fn write_app_files(roots: &DataRoots) {
    fs::write(roots.config_dir.join(STORE_FILENAME), "{}").unwrap();
    fs::write(roots.config_dir.join(SPEAKER_PROFILES_FILENAME), "{}").unwrap();
    fs::write(roots.config_dir.join(crate::logging::log_filename("2026-11-28")), "log").unwrap();
    fs::create_dir_all(crate::cmd::server_cmd::cache_dir_under(roots.local_data_dir.clone())).unwrap();
    fs::write(
        crate::cmd::server_cmd::cache_dir_under(roots.local_data_dir.clone()).join("entry"),
        "cache",
    )
    .unwrap();
    fs::write(roots.local_data_dir.join(crate::cmd::ytdlp::get_binary_name()), "ytdlp").unwrap();
    fs::write(roots.local_data_dir.join("model.bin"), "model").unwrap();
}

fn spec_for(roots: &DataRoots, settings: Settings) -> CleanSpec {
    CleanSpec {
        roots: roots.clone(),
        settings,
        documents_dir: roots.temp_dir.parent().unwrap().join("Documents"),
    }
}

#[test]
fn default_roots_delete_every_category_the_app_uses() {
    let roots = fixture("default");
    write_app_files(&roots);
    let plan = spec_for(&roots, Settings::default()).plan();

    // The deletion list is exactly the app-owned shapes — no more: the
    // two roots plus whatever temp entries exist.
    assert_eq!(plan.deletions.len(), 2);
    assert_eq!(plan.deletions[0].path, roots.config_dir);
    assert_eq!(plan.deletions[1].path, roots.local_data_dir);
    assert_eq!(plan.exclusions.len(), 1);

    // ...and no less: every category the running app writes is covered,
    // each placed with the app's own name builders, and gone after the
    // deletion. write_app_files used the same constants.
    let report = delete_plan(&plan);
    assert!(report.failed.is_empty());
    assert!(!roots.config_dir.join(STORE_FILENAME).exists()); // the settings store
    assert!(!roots.config_dir.join(SPEAKER_PROFILES_FILENAME).exists()); // voice profiles
    assert!(!roots.config_dir.join(crate::logging::log_filename("2026-11-28")).exists()); // logs
    assert!(!crate::cmd::server_cmd::cache_dir_under(roots.local_data_dir.clone()).exists()); // server cache
    assert!(!roots.local_data_dir.join(crate::cmd::ytdlp::get_binary_name()).exists()); // yt-dlp fallback
    assert!(!roots.local_data_dir.join("model.bin").exists()); // the default models folder
                                                               // The default projects folder is excluded wherever it lives — it is
                                                               // the one thing this plan never touches.
    assert_eq!(
        plan.exclusions[0].path,
        spec_for(&roots, Settings::default()).documents_dir.join(DOCUMENTS_SUBFOLDER)
    );
}

#[test]
fn the_temp_deletions_match_the_running_apps_own_temp_folders() {
    let roots = fixture("temp");
    // The app's real temp folder (ffmpeg::get_vibe_temp_folder) and an
    // updater leftover are in; an unrelated entry is out.
    let excerpt = roots
        .temp_dir
        .join(crate::ffmpeg::get_vibe_temp_folder().file_name().unwrap());
    fs::create_dir_all(&excerpt).unwrap();
    fs::write(roots.temp_dir.join("vibe_1.2.3-updater.exe"), "leftover").unwrap();
    fs::write(roots.temp_dir.join("unrelated.txt"), "not ours").unwrap();

    let plan = spec_for(&roots, Settings::default()).plan();
    let temp_paths: Vec<&PathBuf> = plan.deletions.iter().map(|d| &d.path).collect();
    assert!(temp_paths.contains(&&excerpt));
    assert!(temp_paths.contains(&&roots.temp_dir.join("vibe_1.2.3-updater.exe")));
    assert!(!temp_paths.contains(&&roots.temp_dir.join("unrelated.txt")));
    assert_eq!(plan.deletions.len(), 4);
}

#[test]
fn a_custom_projects_folder_is_excluded_and_survives() {
    let roots = fixture("custom-projects");
    write_app_files(&roots);
    let projects = roots.temp_dir.parent().unwrap().join("elsewhere").join("Vibe");
    fs::create_dir_all(&projects).unwrap();
    fs::write(projects.join("meeting.json"), "transcript").unwrap();

    let plan = spec_for(
        &roots,
        Settings {
            projects_path: Some(projects.clone()),
            models_folder: None,
        },
    )
    .plan();
    assert!(plan
        .exclusions
        .iter()
        .any(|e| e.path == projects && e.label == PROJECTS_LABEL));

    let report = delete_plan(&plan);
    assert!(report.failed.is_empty());
    assert!(projects.join("meeting.json").exists());
    assert!(!roots.config_dir.join(STORE_FILENAME).exists());
    assert!(!roots.local_data_dir.join("model.bin").exists());
}

#[test]
fn a_custom_models_folder_is_excluded_and_survives() {
    let roots = fixture("custom-models");
    write_app_files(&roots);
    let models = roots.temp_dir.parent().unwrap().join("big-disk").join("models");
    fs::create_dir_all(&models).unwrap();
    fs::write(models.join("model.bin"), "user model").unwrap();

    let plan = spec_for(
        &roots,
        Settings {
            projects_path: None,
            models_folder: Some(models.clone()),
        },
    )
    .plan();
    assert!(plan.exclusions.iter().any(|e| e.path == models && e.label == MODELS_LABEL));

    let report = delete_plan(&plan);
    assert!(report.failed.is_empty());
    assert!(models.join("model.bin").exists());
    assert!(!roots.local_data_dir.join("model.bin").exists());
    // The default models location (the local-data root) still goes.
    assert!(!crate::cmd::server_cmd::cache_dir_under(roots.local_data_dir.clone()).exists());
}

#[test]
fn a_projects_folder_nested_in_an_app_owned_root_survives_by_prefix() {
    let roots = fixture("nested");
    write_app_files(&roots);
    let projects = roots.config_dir.join("Vibe");
    fs::create_dir_all(&projects).unwrap();
    fs::write(projects.join("meeting.json"), "transcript").unwrap();

    let plan = spec_for(
        &roots,
        Settings {
            projects_path: Some(projects.clone()),
            models_folder: None,
        },
    )
    .plan();
    let report = delete_plan(&plan);
    assert!(report.failed.is_empty());

    // The catalog survives, everything around it in the root goes, and
    // the root itself stays because it still holds the catalog.
    assert!(projects.join("meeting.json").exists());
    assert!(!roots.config_dir.join(STORE_FILENAME).exists());
    assert!(!roots.config_dir.join(SPEAKER_PROFILES_FILENAME).exists());
    assert!(roots.config_dir.is_dir());
    assert!(!roots.local_data_dir.join("model.bin").exists());
}

#[test]
fn a_projects_folder_equal_to_a_root_keeps_that_root_whole() {
    let roots = fixture("equal");
    write_app_files(&roots);
    let plan = spec_for(
        &roots,
        Settings {
            projects_path: Some(roots.config_dir.clone()),
            models_folder: None,
        },
    )
    .plan();
    let report = delete_plan(&plan);
    assert!(report.failed.is_empty());
    assert!(report.kept.contains(&roots.config_dir));
    assert!(roots.config_dir.join(STORE_FILENAME).exists());
    // The other root still goes.
    assert!(!roots.local_data_dir.join("model.bin").exists());
}

#[test]
fn a_custom_models_folder_at_the_default_location_is_still_app_data() {
    let roots = fixture("models-default-path");
    write_app_files(&roots);
    let plan = spec_for(
        &roots,
        Settings {
            projects_path: None,
            models_folder: Some(roots.local_data_dir.clone()),
        },
    )
    .plan();
    assert!(!plan.exclusions.iter().any(|e| e.label == MODELS_LABEL));
    let report = delete_plan(&plan);
    assert!(report.failed.is_empty());
    assert!(!roots.local_data_dir.join("model.bin").exists());
}

#[test]
fn delete_is_a_noop_when_nothing_was_ever_written() {
    let roots = fixture("pristine");
    // A machine the app never ran on has no roots at all (fixture() had
    // to create them to have somewhere to point; take them back off).
    fs::remove_dir_all(&roots.config_dir).unwrap();
    fs::remove_dir_all(&roots.local_data_dir).unwrap();
    fs::remove_dir_all(&roots.temp_dir).unwrap();
    let plan = spec_for(&roots, Settings::default()).plan();
    let report = delete_plan(&plan);
    assert_eq!(report, DeletionReport::default());
}

#[test]
fn a_symlinked_directory_is_removed_as_a_link_not_descended_into() {
    let roots = fixture("symlink");
    write_app_files(&roots);
    let outside = roots.temp_dir.parent().unwrap().join("outside");
    fs::create_dir_all(&outside).unwrap();
    fs::write(outside.join("precious.txt"), "user data").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&outside, roots.config_dir.join("escape")).unwrap();

    let plan = spec_for(&roots, Settings::default()).plan();
    let report = delete_plan(&plan);
    assert!(report.failed.is_empty());
    // The link is gone, the target is untouched.
    assert!(!roots.config_dir.join("escape").exists());
    assert!(outside.join("precious.txt").exists());
}

#[test]
fn settings_are_read_from_the_file_and_a_corrupt_file_is_an_error() {
    let roots = fixture("settings");
    fs::write(
        roots.config_dir.join(STORE_FILENAME),
        r#"{"transcription":{"projectsPath":"/somewhere/Vibe"},"models_folder":"/big-disk/models"}"#,
    )
    .unwrap();
    let settings = super::read_settings(&roots.config_dir).unwrap();
    assert_eq!(settings.projects_path, Some(PathBuf::from("/somewhere/Vibe")));
    assert_eq!(settings.models_folder, Some(PathBuf::from("/big-disk/models")));

    // A missing file is a fresh install: defaults, no error.
    fs::remove_file(roots.config_dir.join(STORE_FILENAME)).unwrap();
    assert_eq!(super::read_settings(&roots.config_dir).unwrap(), Settings::default());

    // A corrupt file leaves the custom locations unknown: the caller
    // refuses to delete rather than guess.
    fs::write(roots.config_dir.join(STORE_FILENAME), "{not json").unwrap();
    assert!(super::read_settings(&roots.config_dir).is_err());
}

#[test]
fn the_maintainer_scripts_mirror_the_same_enumeration() {
    // The deb and rpm scripts cannot call the app binary (postrm and
    // %postun run after the files are gone), so they carry the default
    // enumeration. This is the drift check: the identifier and the
    // patterns they hardcode must match what the app resolves.
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR")).join("tauri.conf.json");
    let config: serde_json::Value = serde_json::from_str(&fs::read_to_string(manifest).unwrap()).unwrap();
    let identifier = config["identifier"].as_str().unwrap();
    for script in ["deb-postrm.sh", "rpm-postun.sh"] {
        let text = fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join(script)).unwrap();
        assert!(
            text.contains(&format!("VIBE_IDENTIFIER=\"{identifier}\"")),
            "{script} does not name the app identifier"
        );
        assert!(text.contains(TEMP_PREFIX), "{script} does not clean the temp prefix");
        assert!(text.contains("-updater"), "{script} does not clean updater leftovers");
        assert!(
            text.contains(DOCUMENTS_SUBFOLDER),
            "{script} does not exclude the default projects folder"
        );
        assert!(
            text.contains(PROJECTS_PATH_KEY),
            "{script} does not resolve the projects folder from the settings"
        );
        assert!(
            text.contains(MODELS_FOLDER_KEY),
            "{script} does not resolve the models folder from the settings"
        );
    }
    // The NSIS hook and the macOS docs page carry the same enumeration;
    // they are checked against the same identifier and patterns so a
    // rename cannot leave one of them behind.
    for relative in ["nsis-hooks.nsh", "../../i18n/docs/en-US/how-to/clean-install.md"] {
        let text = fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join(relative)).unwrap();
        assert!(text.contains(identifier), "{relative} does not name the app identifier");
        assert!(text.contains(TEMP_PREFIX), "{relative} does not clean the temp prefix");
        assert!(text.contains("-updater"), "{relative} does not clean updater leftovers");
        assert!(
            text.contains(DOCUMENTS_SUBFOLDER),
            "{relative} does not name the default projects folder"
        );
    }
}

/// The functional harness for the deb/rpm scripts: a fake home with a
/// fake `getent` on PATH, a fixture TMPDIR, and the same app files the
/// Rust fixtures write. A container install is not available here, so
/// this is the closest local run of both package paths.
#[cfg(target_os = "linux")]
mod script_harness {
    use super::*;
    use std::process::Command;

    struct Fixtures {
        base: PathBuf,
        home: PathBuf,
        config_root: PathBuf,
        data_root: PathBuf,
        projects_nested: PathBuf,
        custom_models: PathBuf,
        temp_dir: PathBuf,
    }

    impl Fixtures {
        fn new(tag: &str) -> Self {
            let base = std::env::temp_dir().join(format!("vibe-script-test-{}-{tag}", std::process::id()));
            let _ = fs::remove_dir_all(&base);
            let identifier = "github.com.thewh1teagle.vibe";
            let home = base.join("home");
            let config_root = home.join(".config").join(identifier);
            let data_root = home.join(".local").join("share").join(identifier);
            let projects_nested = config_root.join(DOCUMENTS_SUBFOLDER);
            let custom_models = base.join("big-disk").join("models");
            let temp_dir = base.join("tmp");
            for dir in [&config_root, &projects_nested, &custom_models, &temp_dir] {
                fs::create_dir_all(dir).unwrap();
            }
            // The app's own files: settings (naming the exclusions), voice
            // profiles, a log, the cache, the yt-dlp fallback, a model,
            // and a meeting in the nested projects folder.
            let settings = format!(
                "{{\"transcription\":{{\"projectsPath\":\"{}\"}},\"models_folder\":\"{}\"}}",
                projects_nested.display(),
                custom_models.display()
            );
            fs::write(config_root.join(STORE_FILENAME), settings).unwrap();
            fs::write(config_root.join(SPEAKER_PROFILES_FILENAME), "{}").unwrap();
            fs::write(config_root.join(crate::logging::log_filename("2026-11-28")), "log").unwrap();
            fs::create_dir_all(crate::cmd::server_cmd::cache_dir_under(data_root.clone())).unwrap();
            fs::write(
                crate::cmd::server_cmd::cache_dir_under(data_root.clone()).join("entry"),
                "cache",
            )
            .unwrap();
            fs::write(data_root.join(crate::cmd::ytdlp::get_binary_name()), "ytdlp").unwrap();
            fs::write(data_root.join("model.bin"), "model").unwrap();
            fs::write(projects_nested.join("meeting.json"), "transcript").unwrap();
            fs::write(custom_models.join("model.bin"), "user model").unwrap();
            // The temp folder: the app's entries plus one bystander.
            fs::create_dir_all(temp_dir.join("vibe_temp_2026-11-28")).unwrap();
            fs::write(temp_dir.join("vibe_1.2.3-updater.exe"), "leftover").unwrap();
            fs::write(temp_dir.join("unrelated.txt"), "not ours").unwrap();
            // A fake getent naming the fake home, so the script's user
            // walk reaches exactly this fixture.
            let bin = base.join("bin");
            fs::create_dir_all(&bin).unwrap();
            fs::write(
                bin.join("getent"),
                format!("#!/bin/sh\nprintf 'tester:x:1000:1000::{}:/bin/sh\\n'\n", home.display()),
            )
            .unwrap();
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(bin.join("getent"), fs::Permissions::from_mode(0o755)).unwrap();
            Self {
                base,
                home,
                config_root,
                data_root,
                projects_nested,
                custom_models,
                temp_dir,
            }
        }

        /// Run one maintainer script with the harness environment.
        fn run(&self, script: &str, args: &[&str], purge: bool) -> std::process::Output {
            let path_env = format!(
                "{}:{}",
                self.base.join("bin").display(),
                std::env::var("PATH").unwrap_or_default()
            );
            let mut command = Command::new("sh");
            command
                .arg(Path::new(env!("CARGO_MANIFEST_DIR")).join(script))
                .args(args)
                .env("PATH", path_env)
                .env("TMPDIR", &self.temp_dir)
                .env("HOME", &self.home);
            if purge {
                command.env("VIBE_PURGE", "1");
            }
            command.output().unwrap()
        }

        /// Everything the purge paths must keep, wherever it lives.
        fn assert_catalog_survives(&self) {
            assert!(
                self.projects_nested.join("meeting.json").exists(),
                "the nested projects folder was deleted"
            );
            assert!(
                self.custom_models.join("model.bin").exists(),
                "the custom models folder was deleted"
            );
            assert!(
                self.temp_dir.join("unrelated.txt").exists(),
                "a bystander temp entry was deleted"
            );
        }

        fn assert_app_data_is_gone(&self) {
            assert!(!self.config_root.join(STORE_FILENAME).exists());
            assert!(!self.config_root.join(SPEAKER_PROFILES_FILENAME).exists());
            assert!(!self.data_root.join("model.bin").exists());
            assert!(!crate::cmd::server_cmd::cache_dir_under(self.data_root.clone()).exists());
            assert!(!self.data_root.join(crate::cmd::ytdlp::get_binary_name()).exists());
            assert!(!self.temp_dir.join("vibe_temp_2026-11-28").exists());
            assert!(!self.temp_dir.join("vibe_1.2.3-updater.exe").exists());
        }

        fn assert_app_data_stays(&self) {
            assert!(self.config_root.join(STORE_FILENAME).exists());
            assert!(self.data_root.join("model.bin").exists());
            assert!(self.temp_dir.join("vibe_temp_2026-11-28").exists());
        }
    }

    impl Drop for Fixtures {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.base);
        }
    }

    #[test]
    fn deb_remove_keeps_everything_and_purge_deletes_with_the_exclusions() {
        let keep = Fixtures::new("deb-remove");
        let output = keep.run("deb-postrm.sh", &["remove"], false);
        assert!(output.status.success());
        keep.assert_app_data_stays();
        keep.assert_catalog_survives();

        let purge = Fixtures::new("deb-purge");
        let output = purge.run("deb-postrm.sh", &["purge"], false);
        assert!(output.status.success());
        purge.assert_app_data_is_gone();
        purge.assert_catalog_survives();
    }

    #[test]
    fn rpm_erase_keeps_everything_unless_the_purge_opt_in_is_set() {
        // Plain removal: the opt-in is absent.
        let plain = Fixtures::new("rpm-plain");
        let output = plain.run("rpm-postun.sh", &["0"], false);
        assert!(output.status.success());
        plain.assert_app_data_stays();
        plain.assert_catalog_survives();

        // An upgrade (instances remain) never purges, opt-in or not.
        let upgrade = Fixtures::new("rpm-upgrade");
        let output = upgrade.run("rpm-postun.sh", &["1"], true);
        assert!(output.status.success());
        upgrade.assert_app_data_stays();

        // The purge equivalent: a full removal with the opt-in.
        let purged = Fixtures::new("rpm-purge");
        let output = purged.run("rpm-postun.sh", &["0"], true);
        assert!(output.status.success());
        purged.assert_app_data_is_gone();
        purged.assert_catalog_survives();
    }
}
