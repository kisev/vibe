# Tasks

## 1. The deletion enumeration

- [ ] 1.1 Implement the clean-up helper that resolves the app's three data roots (config, local data, temp) and reads the settings for the projects folder and models folder before anything is deleted; verify unit tests for the default roots, a custom projects folder, a custom models folder, and a projects folder nested inside an app-owned root
- [ ] 1.2 Expose the helper as a command the installer and uninstaller can invoke (enumerate-only and delete modes, with the exclusion list in the output); verify the command's tests cover both modes and refuse to run without the exclusions resolved
- [ ] 1.3 Verify the deletion list matches what the running app actually uses: settings store, voice profiles, logs, the default models folder, the server cache, the yt-dlp fallback and the temp excerpt folders — no more, no less

## 2. Windows installer and uninstaller

- [ ] 2.1 Add the clean-uninstall page to the fork's NSIS hooks: an unchecked-by-default checkbox, the category list, and the statement that meetings and transcripts are kept; verify the built uninstaller shows the page and respects both choices on Windows
- [ ] 2.2 Run the data deletion after the program files are removed, through the installed binary's command when it is present and the enumerated default roots otherwise; verify a clean uninstall removes the listed categories and leaves the projects folder intact
- [ ] 2.3 Add the installer's clean-install option, shown only when previous data exists, applying the same deletion before the first run; verify an install over an old installation starts with fresh defaults and a first install shows no option
- [ ] 2.4 Verify a custom models folder survives both paths and that the page names it as kept

## 3. Linux and macOS

- [ ] 3.1 Add purge semantics to the deb and rpm maintainer scripts: remove keeps the data, purge deletes the app-owned roots with the same exclusions; verify both paths in a container
- [ ] 3.2 Write the macOS manual-cleanup documentation from the same enumeration (folders to delete, projects folder to keep); verify the documented paths match the helper's output

## 4. Verification and docs

- [ ] 4.1 Add the user-facing installer strings in every locale and verify the i18n audit
- [ ] 4.2 Add the docs page for clean install/uninstall covering all three platforms; verify every documented command and path runs as written
- [ ] 4.3 Run `task verify` and the five-platform packaging builds; verify the NSIS installer compiles with the new pages and the packages build with the new scripts
- [ ] 4.4 Verify by hand on Windows: uninstall with the box checked and unchecked, install over old data with and without the option, each time confirming the meetings and transcripts survive

## Workflow follow-up

- Archive the change after review requirements are satisfied.
- Verify the archived specs match the implemented behavior.
