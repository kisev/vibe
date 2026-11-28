# Tasks

## 1. The deletion enumeration

- [x] 1.1 Implement the clean-up helper that resolves the app's three data roots (config, local data, temp) and reads the settings for the projects folder and models folder before anything is deleted; verify unit tests for the default roots, a custom projects folder, a custom models folder, and a projects folder nested inside an app-owned root
  — `desktop/src-tauri/src/data_roots.rs` (resolve → plan → delete, settings read directly from `app_config.json` so a corrupt file is an error, not the store plugin's silent empty fallback); 17 tests in `cargo test -p vibe data_roots` cover all four named cases plus the equal-to-root and default-models-path edges.
- [x] 1.2 Expose the helper as a command the installer and uninstaller can invoke (enumerate-only and delete modes, with the exclusion list in the output); verify the command's tests cover both modes and refuse to run without the exclusions resolved
  — `vibe clean-data <list|delete>` intercepted in `cli.rs` before the server forwarding; both modes and the refusal are unit-tested (`list_reports_the_plan_and_touches_nothing`, `delete_reports_and_removes`, `both_modes_refuse_to_run_when_the_exclusions_could_not_be_resolved`) and ran end-to-end: the debug binary in a sandboxed HOME listed and deleted with exclusions intact, refused (exit 1) on corrupt settings, usage errors exit 2.
- [x] 1.3 Verify the deletion list matches what the running app actually uses: settings store, voice profiles, logs, the default models folder, the server cache, the yt-dlp fallback and the temp excerpt folders — no more, no less
  — `default_roots_delete_every_category_the_app_uses` places every category with the app's own builders (`STORE_FILENAME`, `SPEAKER_PROFILES_FILENAME`, `logging::log_filename`, `cmd::server_cmd::cache_dir_under`, `cmd::ytdlp::get_binary_name`, `ffmpeg::get_vibe_temp_folder`) and asserts the deletion set is exactly the two roots plus the `vibe_temp_*`/`vibe*-updater*` temp entries; the end-to-end `clean-data list` run printed exactly those roots and the exclusions.

## 2. Windows installer and uninstaller

- [ ] 2.1 Add the clean-uninstall page to the fork's NSIS hooks: an unchecked-by-default checkbox, the category list, and the statement that meetings and transcripts are kept; verify the built uninstaller shows the page and respects both choices on Windows
  — implemented in `nsis-hooks.nsh` (`UninstPage custom un.CleanUninstallCreate/Leave`, unchecked checkbox, category and kept labels, skipped in passive/update/no-data runs; the template's own delete-data checkbox is folded into the safe path via `NSIS_HOOK_PREUNINSTALL`); compile-verified against a local replica of tauri's installer.nsi structure with makensis 3.10 (4 installer pages, 3 uninstaller pages registered) — the built-uninstaller run-through on Windows remains.
- [ ] 2.2 Run the data deletion after the program files are removed, through the installed binary's command when it is present and the enumerated default roots otherwise; verify a clean uninstall removes the listed categories and leaves the projects folder intact
  — implemented: `VIBE_CLEAN_DELETE_DATA` in `NSIS_HOOK_POSTUNINSTALL` (after the section removed the program files) runs `$INSTDIR\vibe.exe clean-data delete` when the binary survived and otherwise deletes `$APPDATA\$LOCALAPPDATA\{id}` plus the temp patterns, with a non-zero exit from the binary (its refusal) suppressing the fallback; the binary path was verified end-to-end on Linux and the fallback mirrors the same enumeration — the Windows uninstaller run remains.
- [ ] 2.3 Add the installer's clean-install option, shown only when previous data exists, applying the same deletion before the first run; verify an install over an old installation starts with fresh defaults and a first install shows no option
  — implemented: `Page custom CleanInstallCreate/Leave` aborts unless previous data exists (env-read `APPDATA`/`LOCALAPPDATA`/temp check) and in passive/update runs; `VIBE_CLEAN_DELETE_DATA $VibeCleanInstall` runs in `NSIS_HOOK_POSTINSTALL`, before the Finish page can launch the app — the Windows install-over-old-data run remains.
- [ ] 2.4 Verify a custom models folder survives both paths and that the page names it as kept
  — both pages carry the kept-statement naming a custom models folder, and the custom-models survival is unit-tested on the binary path (`a_custom_models_folder_is_excluded_and_survives`, `a_custom_models_folder_at_the_default_location_is_still_app_data`); the fallback path deletes only the default roots, which cannot contain a custom folder that differs from them — the Windows run-through remains.

## 3. Linux and macOS

- [ ] 3.1 Add purge semantics to the deb and rpm maintainer scripts: remove keeps the data, purge deletes the app-owned roots with the same exclusions; verify both paths in a container
  — implemented: `desktop/src-tauri/deb-postrm.sh` (dpkg `purge` only) and `desktop/src-tauri/rpm-postun.sh` (full erase plus `VIBE_PURGE=1` opt-in, since rpm has no purge), wired through `tauri.linux.conf.json`; both paths run for real in the `script_harness` tests (fake `getent`, fixture home and TMPDIR: remove keeps, purge deletes with the nested projects folder and custom models folder intact) and the postrm was packed into a control archive with `dpkg-deb` — a container install is not available here (no root), so the in-container verification remains.
- [x] 3.2 Write the macOS manual-cleanup documentation from the same enumeration (folders to delete, projects folder to keep); verify the documented paths match the helper's output
  — the macOS section of `i18n/docs/en-US/how-to/clean-install.md` deletes exactly the helper's macOS roots (`~/Library/Application Support/github.com.thewh1teagle.vibe` and the temp patterns) with the projects-folder lookup first; `the_maintainer_scripts_mirror_the_same_enumeration` pins the page, the NSIS hook and both scripts to the same identifier, temp prefixes and documents subfolder, and every documented macOS command ran as written in a sandboxed HOME.

## 4. Verification and docs

- [ ] 4.1 Add the user-facing installer strings in every locale and verify the i18n audit
  — installer strings deferred to the coordinator — the i18n catalogs are owned by a parallel agent's pass. Mechanism found: the strings live in NSIS itself, not `i18n/desktop/*.json` (that catalog is Paraglide frontend-only and never reaches the installer); the English page text is in `nsis-hooks.nsh` as `!define`s in this change, and localization would use `bundle.windows.nsis.customLanguageFiles` (`LangString` overrides included after `MUI_LANGUAGE`), which the repo does not use yet.
- [x] 4.2 Add the docs page for clean install/uninstall covering all three platforms; verify every documented command and path runs as written
  — `i18n/docs/en-US/how-to/clean-install.md` (registered in `website/src/lib/docs.ts` and `scripts/content_i18n.py`, 20 pages agree, audit and mdformat pass) covers Windows, deb/rpm and macOS; the documented `vibe clean-data` commands ran end-to-end (list, delete, refusal, usage), the macOS sh commands ran as written, and the apt/dnf entries invoke the very scripts the harness ran with `remove`/`purge`.
- [ ] 4.3 Run `task verify` and the five-platform packaging builds; verify the NSIS installer compiles with the new pages and the packages build with the new scripts
  — targeted local checks green: `cargo test -p vibe` 163+ passing (3 failures are another agent's in-flight `browser_policy` edits and one prefix-ffmpeg environment quirk that passes with the pulseaudio loader path), clippy `-D warnings` clean, rustfmt clean, `check_docs_pages.py` and the i18n audit pass, the NSIS hook compiles against a makensis 3.10 template replica, `dpkg-deb` packs the postrm; makensis is not in mise and the five-platform builds need their CI hosts.
- [ ] 4.4 Verify by hand on Windows: uninstall with the box checked and unchecked, install over old data with and without the option, each time confirming the meetings and transcripts survive
  — human acceptance on a Windows machine remains; the Linux-side analog of the checked case ran end-to-end (nested projects folder, custom models folder and bystander temp entries survived the deletion).

## Workflow follow-up

- Archive the change after review requirements are satisfied.
- Verify the archived specs match the implemented behavior.
