# Tasks

## 1. Task-level local-server build

- [x] 1.1 Add `--local-server` to `scripts/local_windows_build.sh`: set `VIBE_LOCAL_SERVER=1` for the sidecar staging, stamp the server version/commit, and extend the generated `local-build.ps1` with the server build step
- [x] 1.2 Teach the generated Windows script to discover VS Build Tools' CMake/Ninja and the Vulkan SDK; export `VULKAN_SDK`, `Bin`, `Lib`; pass `-DTRANSCRIBE_VULKAN=OFF` with a warning when the SDK is absent
- [x] 1.3 Add `VIBE_LOCAL_SERVER=1` handling to `scripts/setup_sidecars.sh` so only ffmpeg is staged, and expose `task app:build:windows:local-server`
- [x] 1.4 Print only the newest installer with its Windows path; verify with one full local-server build that the bundled `vibe-server.exe` comes from the checkout
