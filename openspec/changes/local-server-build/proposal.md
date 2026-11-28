# Proposal

## Why

`task app:build:windows` builds the app on the Windows host but downloads the
released `vibe-server.exe` sidecar. Server changes therefore cannot be tested
in an installer through the normal task flow: the only way today is to build the
server by hand inside the synced checkout, overwrite the staged sidecar, and run
Tauri again. That is a hack, not a workflow, and it was exactly what testing the
voice-memory server changes required.

## What Changes

- `scripts/local_windows_build.sh` gains `--local-server`: the generated Windows
  build script compiles `vibe-server` from the synced checkout and stages it as
  the sidecar before the Tauri bundle.
- The Windows build discovers the CMake/Ninja bundled with Visual Studio Build
  Tools and the LunarG Vulkan SDK when present. With the SDK the server is built
  with the Vulkan backend; without it the build falls back to CPU-only with a
  warning instead of failing, because the app already degrades to CPU.
- `scripts/setup_sidecars.sh` accepts `VIBE_LOCAL_SERVER=1` and then stages only
  the ffmpeg sidecar, so the released server is never downloaded in this mode.
- A new task `app:build:windows:local-server` exposes the flow; the default
  `app:build:windows` keeps downloading the released server.
- The build prints only the newest installer, with its Windows path, instead of
  every historical install.

## Capabilities

### New Capabilities

- `local-builds`: the local Windows build compiles the server from the checkout instead of staging the released sidecar.

### Modified Capabilities

- None.

## Impact

- `scripts/local_windows_build.sh`, `scripts/setup_sidecars.sh`, `taskfile.yml`,
  and the local build documentation. No product code, no workflow files, no
  release path changes.
