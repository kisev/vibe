# Tasks

## 1. Inventory

- [ ] 1.1 Inventory current versions for every ecosystem (mise, Rust workspaces, pnpm packages, uv, Actions, ffmpeg, yt-dlp) and the newest stable release for each; verify no beta/RC/nightly is selected

## 2. Rust and toolchains

- [ ] 2.1 Update `mise.toml` tools and the Rust/Node/Python toolchain pins to the newest stable releases; verify `mise exec -- <tool> --version` and `task hooks`
- [ ] 2.2 Update the root, `server/`, `handoff/wasm` and `handoff/probe` Cargo workspaces, including major upgrades; verify each workspace builds and its lockfile resolves
- [ ] 2.3 Fix source, clippy and test fallout from the Cargo majors; verify `task rust:fmt-check`, `task server:clippy`, and the workspace tests

## 3. JavaScript and Python

- [ ] 3.1 Update `desktop`, `website` and `handoff/pwa` dependencies, including majors; verify each package installs and builds
- [ ] 3.2 Fix source, type and test fallout from the pnpm majors; verify the desktop, website and handoff test suites
- [ ] 3.3 Update the root uv project to the newest stable Python packages; verify `uv lock --check` and the script suites

## 4. Actions and bundled tools

- [ ] 4.1 Update every GitHub Action to its newest stable major, keeping commit-SHA pins; verify `actionlint` and the workflow lint
- [ ] 4.2 Move ffmpeg to 9.1 on all platforms (evermeet Intel, osxexperts arm, gyan Windows, bundled Linux), refresh the archive digests, and verify the packaged binary runs the audio fixtures
- [ ] 4.3 Update the yt-dlp offline fallback to the current stable tag and verify `get_latest_ytdlp_version` plus the download path

## 5. Verification and landing

- [ ] 5.1 Run `task verify` on the refreshed tree; verify lint, format, clippy, unit, E2E, docs, model-gated and website gates are green
- [ ] 5.2 Build the five platform targets in CI and verify the dev-build matrix links the refreshed toolchains
- [ ] 5.3 Land the whole refresh as one commit; verify a clean checkout reproduces the same versions from the lockfiles

## Workflow follow-up

- Archive the change after the project's review requirements are satisfied.
- Start the engine change from this commit.
