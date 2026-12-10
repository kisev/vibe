# Design

## Context

See proposal.md — Why. The state that shapes the approach:

- `dev-build.yml` already compiles the server per matrix cell with `task ci:build-server`, checks it with `task ci:check-server` (version line, embedded commit) and fetches ffmpeg with `task ci:fetch-ffmpeg`; its cells carry the Vulkan prerequisites (`ci:vulkan-noble`, `ci:vulkan-jammy`, `ci:vulkan-sdk-windows`) and `ci:linux-build-deps`. `release.yml` does none of that: it calls `task setup -- <triple>`, which downloads the server from the `server-v<.server-version>` release.
- `VIBE_SERVER_VERSION` and `VIBE_SERVER_COMMIT` reach the binary through `option_env!` in `server/crates/vibe-server/src/cli.rs`; a build without them reports `dev`.
- `server-v1.1.0` on origin holds six of its eight assets (no `vibe-server-darwin-arm64*`); `server-v0.9.0` is complete. `lint.yml` never calls `task setup` (its desktop check stages placeholders through `scripts/ci/desktop-check.sh`); `lint_rust.yml` does, on `macos-latest` (arm64), so the pin alone cannot make that workflow green — only the placeholder change below can.
- `scripts/website_links.py` filters the latest release's assets by extension (`.sig`, `.json`, `.zip`, `.tar.gz`) and a name blacklist; the raw `vibe-server-windows-amd64.exe` and the extension-less Linux binaries would pass that filter and reach the download page.
- `--no-default-features` on `server-release.yml`'s Intel macOS cell dates from 2026-09-04 (`fc23e458`), when `vibe-server` had a `[features]` table. That table left on 2026-10-24 (`0bb3dddb`): the workspace pins `transcribe-cpp` with `default-features = false` and members add only platform features, so the flag has been a no-op since — every dev build ships the Intel server without it.
- The 2026-12-01 cleanup removed every `dev.*` tag and release and every `server-v1.0.0 … server-v1.2.0` tag and release; `task dev:tag` numbers the next tag from the surviving local `dev.*` tags.

## Goals / Non-Goals

**Goals:**

- One tag, one version, one release: the app release carries the server assets, built in the same cells from the same revision.
- No build depends on a release that does not exist: `task setup` falls back to the tree, Lint stages placeholders.
- The asset path is exercised on every dev build and testable against a `dev.<n>` tag before a release.
- Docs, the `release` skill, `AGENTS.md` and the four specs describe one sequence.

**Non-Goals:**

- The GGML library release line (`scripts/ggml_libs.sh`), the updater channels and manifests, and the app's own versioning.
- A separate server job in `release.yml`, or a reusable workflow shared with `dev-build.yml`.
- `transcribe-spike.yml`, which keeps its own prerequisite steps.
- Testing the ffmpeg-bundled archives end to end; `scripts/package_server_release.sh` already verifies the ffmpeg checksum and the members at packaging time.

## Decisions

### 1. The server is built inside each `release.yml` matrix cell, with the dev build's steps

Each cell gets, before the Tauri build, the same steps `dev-build.yml` runs: `ci:linux-build-deps`, the three Vulkan prerequisites, `ci:build-server`, `ci:check-server`, `ci:fetch-ffmpeg`, `ci:ggml-libs`, `ci:diarize-helper`. The `task setup` step goes.

*Why:* the Tauri bundle needs the sidecar in the same workspace, and one job per platform keeps "same revision, same toolchain, same environment" true by construction. *Alternative:* a separate `server` job or a reusable workflow — it would have to hand binaries between jobs (artifacts upload/download), and the two workflows would drift again the way `--no-default-features` did. *Cost:* each cell gains the server compile; `Swatinem/rust-cache` already covers `server -> target` in this workflow, keyed by the target triple.

### 2. The server assets are uploaded after the Tauri build, from the same cell

`gh release upload "v<version>" <eight names> --clobber` runs as the last step of the cell. The tag is read from `desktop/src-tauri/tauri.conf.json` after `release:set-version` applied the override, so a candidate (`vX.Y.Z-rc.<n>`) and a release resolve the same way; `VIBE_SERVER_VERSION` is that same version string. The three ffmpeg archives are packaged on the macOS and Windows cells with `task server:package-release`, which downloads the pinned ffmpeg itself beside the built binary.

*Why:* `tauri-action` creates the release, so the upload needs it to exist first; `--clobber` makes `gh run rerun --failed` idempotent. *Alternative:* creating the release before the matrix with `gh release create` — it would duplicate the tag and body logic that `tauri-action` and `task release:notes` own. *Trade-off:* a cell whose app build fails uploads neither its bundle nor its server assets; a re-run rebuilds both, which is the release discipline anyway (a release is never a validation vehicle).

### 3. The Intel macOS `--no-default-features` flag is dropped, not carried

The divergence between `server-release.yml` and `dev-build.yml` closes by removing the flag with the workflow that carries it. No cell in either workflow gets it.

*Why:* `vibe-server` has no `[features]` table and no `default` feature since `0bb3dddb`, so `cargo build -p vibe-server --no-default-features` selects nothing; carrying it into `release.yml` and `dev-build.yml` would add a flag whose only effect is to suggest a feature set that does not exist. *Alternative:* add it to both with a comment saying it is a no-op — rejected as misleading. The user's brief asked to carry it; this is the one place the design departs from the brief, on the evidence in Context.

### 4. `task setup` resolves the server by the release-or-tree rule

`scripts/setup_sidecars.sh` reads the app version from `desktop/src-tauri/tauri.conf.json` and names the tag `v<version>`. It downloads the raw `vibe-server-<platform>` asset from that release only when all three hold: the tag exists locally, `git rev-parse HEAD:server` equals `git rev-parse <tag>:server`, and `git status --porcelain -- server` is empty. Otherwise — and whenever the download fails because the release or the asset does not exist — it removes any staged server and builds from the tree with `scripts/server_build.sh`, saying so. ffmpeg no longer comes from a release archive: outside Linux `setup` stages it through `scripts/ci/fetch_ffmpeg.py`, whose pins the CI cells already use, so `setup` needs no token for it. `VIBE_LOCAL_SERVER=1` keeps its contract for `scripts/local_windows_build.sh`: stage ffmpeg only, remove any staged server, build nothing. Linux still builds the diarization helper when missing.

*Why:* the release download is the fast path for a checkout that ships exactly what a release shipped; anything else must compile, or a contributor on `dev` would run an app against a stale engine without being told. The `server/` tree is the unit because the server is its own Cargo workspace and the ggml libraries are keyed by the `server/libs` tree. *Alternative:* always build from the tree — correct but it turns every UI contributor's `task dev` into a C++ compile. *Alternative:* keep a pin and validate it — the mechanism this change retires. *Consequence:* a checkout whose `server/` differs from every app release compiles the server locally and needs the Vulkan build prerequisites listed in `server/docs/BUILDING.md`; a locally built server reports `dev`, as `task server:build` always has.

### 5. `lint_rust.yml` stages placeholder sidecars

A new `task ci:placeholder-sidecars` touches `vibe-server-<host>`, `vibe-diarize-native-<host>` and `ffmpeg-<host>` in `desktop/src-tauri/binaries` (`touch` keeps a real helper intact); `scripts/ci/desktop-check.sh` calls the same script. `lint_rust.yml` runs it instead of `task setup` and drops `GH_TOKEN`.

*Why:* clippy type-checks the desktop crate; it never runs the sidecars, so a real server buys nothing and a missing release costs a red run. *Alternative:* build the server there — it is what `task server:clippy` in `lint.yml` already does, from the tree.

### 6. `dev-build.yml` uploads its raw binaries; `server-test.yml` takes an app tag

After `tauri-action`, each dev cell runs `gh release upload "dev.<n>" vibe-server-<platform> --clobber`. `server-test.yml`'s input becomes `tag` (an app tag), and every cell downloads the raw binary for its platform; macOS and Windows cells get ffmpeg from `task ci:fetch-ffmpeg` instead of unpacking an archive, Linux installs the system ffmpeg as before.

*Why:* the raw binaries are what `task setup` downloads and what every dev release now carries, so one test serves `vX.Y.Z`, `vX.Y.Z-rc.<n>` and `dev.<n>`. *Trade-off:* the archives are no longer transcribed by the test; they are a convenience bundle, verified at packaging time.

### 7. The single line is guarded by the test that pinned the old one

`server/crates/vibe-server/tests/version_line.rs` is rewritten: `.server-version` and `server-release.yml` must not exist; `release.yml` and `dev-build.yml` must build and check the server and upload the binaries; `server-test.yml` must take an app tag; and no workflow, script, task, doc, skill or `AGENTS.md` may mention `server-v` or `.server-version` (archived changes and upstream's `server/README.md` are history and stay out of it). `scripts/website_links_test.py` covers the listing filter.

### 8. The two active changes that still name the server line get a pointer

`fork-update-sources` (its `update-sources` delta still says tooling downloads from `server-v*` releases named by `.server-version`) and `rust-engine-curated-models` (task 10.4 bumps the server version and moves `.server-version`) keep their text; each gets a one-line note under its tasks pointing at this change, the way `AGENTS.md` asks a hotfix to leave a note in the nearest change. Rewriting another change's delta would decide that change; a pointer leaves it to its own archive.

## Risks / Trade-offs

- \[`release.yml` cells take longer by the server compile\] → the Rust cache already covers `server -> target`; the job's 120-minute budget is far from reached today.
- \[`task setup` on a checkout with server changes now compiles the server and needs `glslc`, `glslangValidator`, the Vulkan headers and the SPIRV-Headers cmake config\] → documented in the tutorial and `server/docs/BUILDING.md`; the message names the rule that chose the tree.
- \[`gh release download` needs an authenticated `gh`; without it `task setup` falls back to the tree\] → the fallback is printed, so a slow first build is never a surprise.
- \[Between `main` carrying this change and the first new-style app release, `v1.1.0` has no server assets\] → `task setup` on `main` builds from the tree in that window; the download path starts working with the first release built by the new workflow.
- \[Deleting `server-v0.9.0` and `server-v1.1.0` breaks a checkout at `v1.0.0`, whose own `setup_sidecars.sh` still downloads the server line\] → those tags build with the tooling of their time and are not build targets; the deletion is the last task and runs only after `main` carries the new pipeline.
- \[A dev tag number restarts at `dev.1` after the 2026-12-01 removal\] → the version is `<config>-dev.1.<sha>`, ordered by the application version first, so every dev install of a lower application version is offered the update; `docs/how-to/cut-a-dev-build.md` and `AGENTS.md` say so.

## Migration Plan

1. Land the change on `dev` through a pull request; the next `dev.<n>` build uploads its raw server binaries, and `server-test.yml` is dispatched with that tag to prove the asset path before any release.
1. The release pull request `dev` → `main` carries it to the release line. Server releases stay prerelease until then, so `/releases/latest` keeps naming the app.
1. The first app release built by the new workflow carries the eight server assets; `server-test.yml` is dispatched with its tag before promotion.
1. Last task: delete the `server-v0.9.0` and `server-v1.1.0` tags and releases, in one decision, once nothing downloads them.

Rollback: revert the change on `dev`; `.server-version` returns with the commit, and the two server releases are only deleted after the new pipeline has shipped a release, so a revert before that point finds them in place.
