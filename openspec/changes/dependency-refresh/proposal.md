# Proposal

## Why

The pinned toolchains and runtime dependencies lag behind the current stable
releases: ffmpeg is 9.0.2 on Windows and macOS arm and 8.0 on macOS Intel while
9.1 is stable, the yt-dlp fallback is 2026.08.19 while 2026.11.23 is current,
and Cargo, pnpm and uv carry dozens of minor and major updates. The engine pivot
must start on the current stable stack, not inherit that debt.

## What Changes

- One dependency-refresh pass across the repository, to the newest **stable**
  releases only. No beta, release candidate, nightly or prerelease versions.
- Rust: the root, `server/`, `handoff/wasm` and `handoff/probe` workspaces,
  including major upgrades and lockfile refreshes.
- JavaScript: `desktop`, `website` and `handoff/pwa`, including major upgrades.
- Python/uv, the mise tool pins and the Rust/Node/Python toolchains.
- GitHub Actions to the newest stable major.
- ffmpeg 9.1 on every platform: evermeet for macOS Intel, osxexperts for macOS
  arm, gyan for Windows, and a bundled Linux build. All archives stay
  digest-pinned.
- yt-dlp to the current stable release; the runtime continues to fetch the
  latest release, and the offline fallback stops being stale.
- This lands as one step before any engine work; majors are not split into
  separate follow-up changes.

## Capabilities

### New Capabilities

None. This is a tooling and dependency refresh with no spec-level behavior
change.

### Modified Capabilities

None.

## Impact

- `mise.toml`, toolchain pins, `Cargo.toml`/`Cargo.lock` across four
  workspaces, `package.json`/`pnpm-lock.yaml` across three packages,
  `pyproject.toml`/`uv.lock`, `.github/workflows/*`, and the ffmpeg/yt-dlp
  download and packaging scripts.
- Major upgrades can require source changes; those changes stay inside this
  refresh, and the gate is `task verify` plus the five-platform CI build.
