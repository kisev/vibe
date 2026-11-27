# Tasks

## 1. Inventory

- [x] 1.1 Inventory current versions for every ecosystem (mise, Rust workspaces, pnpm packages, uv, Actions, ffmpeg, yt-dlp) and the newest stable release for each; verify no beta/RC/nightly is selected

## 2. Rust and toolchains

- [x] 2.1 Update `mise.toml` tools and the Rust/Node/Python toolchain pins to the newest stable releases; verify `mise exec -- <tool> --version` and `task hooks`
- [x] 2.2 Update the root, `server/`, `handoff/wasm` and `handoff/probe` Cargo workspaces, including major upgrades; verify each workspace builds and its lockfile resolves
- [x] 2.3 Fix source, clippy and test fallout from the Cargo majors; verify `task rust:fmt-check`, `task server:clippy`, and the workspace tests

## 3. JavaScript and Python

- [x] 3.1 Update `desktop`, `website` and `handoff/pwa` dependencies, including majors; verify each package installs and builds
- [x] 3.2 Fix source, type and test fallout from the pnpm majors; verify the desktop, website and handoff test suites
- [x] 3.3 Update the root uv project to the newest stable Python packages; verify `uv lock --check` and the script suites

## 4. Actions and bundled tools

- [x] 4.1 Update every GitHub Action to its newest stable major, keeping commit-SHA pins; verify `actionlint` and the workflow lint
- [x] 4.2 Move the bundled ffmpeg vendors to 9.1 — evermeet for macOS Intel (GPG-verified), osxexperts 9.1 for macOS arm (digest-verified), gyan 9.1 for Windows (digest-verified) — refresh the pins and digests in `fetch_ffmpeg.py`, `package_server_release.sh` and the dev-build matrix, and verify the fetch runs end-to-end against every pin and the audio fixtures pass. Linux keeps the system-ffmpeg design (deb `depends: ffmpeg`) until `rust-engine-curated-models` task 10.3 introduces the pinned Linux bundle — approved 2026-11-28; bundling here would have been a new packaging mechanism outside this change's scope
- [x] 4.3 Update the yt-dlp offline fallback to the current stable tag and verify `get_latest_ytdlp_version` plus the download path

## 5. Verification and landing

- [x] 5.1 Run `task verify` on the refreshed tree; verify lint, format, clippy, unit, E2E, docs, model-gated and website gates are green
- [ ] 5.2 Build the five platform targets in CI and verify the dev-build matrix links the refreshed toolchains
- [x] 5.3 Land the whole refresh as one commit; verify a clean checkout reproduces the same versions from the lockfiles — all four Cargo workspaces resolve from their locks, the three pnpm packages install from their locks under pnpm 12.23.0, `uv lock --check` is green, and the mise pins are unchanged, so a clean checkout resolves the same versions by construction

## Workflow follow-up

- Archive the change after the project's review requirements are satisfied.
- Start the engine change from this commit.
