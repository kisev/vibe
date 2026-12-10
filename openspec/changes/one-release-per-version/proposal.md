# Proposal

## Why

The server is published on a second release line — a `server-v*` tag cut by hand before every app release — and that line is what keeps breaking: the tag has no guard and was cut on `dev` from unsigned commits, it must stay a prerelease so GitHub's "Latest" remains the app's, `.server-version` dangles whenever a server release is removed (which is what locked the dev builds after the 2026-12-01 cleanup), and the two version lines are aligned by hand. The dev build has compiled the server in the same run as the app since it started, so the separate line buys nothing the release workflow cannot do itself.

## What Changes

- **BREAKING** The `server-v*` line is retired. `release.yml` builds `vibe-server` for every release target in the same run as the app, from the same revision, verifies it, and uploads the five raw binaries and the three ffmpeg-bundled archives as assets of the `v<version>` release. One tag, one version, one release. The Intel macOS cell builds with `--no-default-features`, the flag `server-release.yml` carried and `dev-build.yml` lost; both workflows now share it.
- **BREAKING** `.server-version` and `server-release.yml` are removed. `task setup` stages the server from the app release of the checkout's version when the checkout's `server/` tree is identical to the tagged release's, and otherwise builds it from the tree — the rule the dev build already follows — so no build ever depends on a release that does not exist. `VIBE_LOCAL_SERVER=1` keeps its meaning for the local Windows build: stage ffmpeg only, the caller compiles the server.
- `server-test.yml` takes an app tag and tests that release's server assets on the five platforms; the dev build uploads its raw server binaries too, so the asset path is exercised on every dev build and can be tested against a `dev.<n>` tag before a release.
- `lint_rust.yml` stages placeholder sidecars for clippy instead of `task setup`: Lint neither downloads nor compiles a server.
- A release binary reports the app version it ships with and the tagged commit; dev builds keep `dev.<n>`. The test that pinned the `server-v*` shape is rewritten around the single line.
- The site's download page leaves the server and ffmpeg assets out of the app's release list.
- Docs, the `release` skill and `AGENTS.md` describe the single sequence, and the "tags are never deleted" wording and the retention rule are corrected to match the practiced cleanup: a maintainer's decision may delete dev tags, releases and server releases together, and the dev tag counter then restarts from the surviving tags.
- The last task removes the two remaining `server-v*` tags and releases once `main` carries the change and nothing downloads them.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `server-release`: the server's own version line is removed; the server ships inside the app release, and consumers take it from that release or from the tree.
- `dev-build`: the sidecar rule no longer speaks of a server pin, the dev build publishes its raw server binaries, and the app release joins the workflows that carry the server build prerequisites.
- `dev-tooling`: `task setup` resolves the server by the release-or-tree rule instead of a pinned tag.
- `website`: the release listing excludes the server and ffmpeg assets that now travel with an app release.

## Impact

- `.github/workflows/release.yml` (Vulkan prerequisites, server build and check, ffmpeg, archive packaging, asset upload, version stamp), `.github/workflows/dev-build.yml` (raw server upload, the Intel macOS flag), `.github/workflows/server-test.yml` (app tag input), `.github/workflows/lint_rust.yml` (placeholder sidecars); `.github/workflows/server-release.yml` deleted.
- `scripts/setup_sidecars.sh`, `scripts/ci/build-server.sh` (cargo flags from the environment), `scripts/website_links.py`, `.server-version` deleted, `server/crates/vibe-server/tests/version_line.rs` rewritten.
- `docs/how-to/publish-a-release.md`, `docs/how-to/build-the-server.md`, `docs/how-to/cut-a-dev-build.md`, `docs/reference/architecture.md`, `docs/reference/update-channels.md`, `docs/tutorials/build-and-run.md`, `server/docs/BUILDING.md`, `.claude/skills/release/SKILL.md`, `AGENTS.md`.
- `openspec/specs/server-release/spec.md`, `openspec/specs/dev-build/spec.md`, `openspec/specs/dev-tooling/spec.md`, `openspec/specs/website/spec.md`. The archived changes that cite `.server-version` stay as history; the two active changes that still name the server line (`fork-update-sources`, `rust-engine-curated-models`) get a pointer to this change, not a rewrite.
- Out of scope: the GGML library release line (`scripts/ggml_libs.sh`), the updater channels and their manifests, and the app's own versioning.
