# Design

## Context

`app:build:windows` exists so a fork checkout can produce an installer in
minutes on the Windows host: the released server and ffmpeg sidecars are
downloaded, the helper is built from source on Windows, and Tauri bundles the
app. When the server itself changes, the released sidecar is stale and there is
no task-level way to replace it.

## Decisions

- **One flag, not a second script.** `--local-server` threads through the
  existing `local_windows_build.sh`; the generated `local-build.ps1` grows the
  server step only when the flag is set. The sync, ggml-libs fetch, helper build
  and Tauri invocation stay shared.
- **The released server is not downloaded in this mode.** `VIBE_LOCAL_SERVER=1`
  tells `setup_sidecars.sh` to stage ffmpeg only. The early "already in place"
  check then looks for ffmpeg alone, so repeated local-server builds stay fast.
- **Tool discovery lives on the Windows side.** The generated script asks
  `vswhere` for the VS installation, prepends its bundled CMake/Ninja to `PATH`,
  and exports `VULKAN_SDK`, `Bin` and `Lib` from `C:\VulkanSDK\<newest>` when
  present. The WSL side has no reliable view of those paths.
- **A directory is not an SDK.** The LunarG installer creates `C:\VulkanSDK\<version>`
  before it finishes, so discovery requires `Bin\glslc.exe`,
  `Include\vulkan\vulkan.h` and `Lib\vulkan-1.lib`; an interrupted install
  falls back to the CPU build with a warning instead of failing CMake.
- **Missing Vulkan falls back to CPU.** `TRANSCRIBE_CMAKE_ARGS=-DTRANSCRIBE_VULKAN=OFF`
  is passed intentionally (it overrides the cargo feature's `TRANSCRIBE_VULKAN=ON`),
  with a warning that the resulting server has no GPU backend. Failing the build
  would block testing a server-side feature on a host without the SDK, while the
  app already degrades to CPU.
- **Version and commit are stamped from the checkout.** The WSL side stamps the
  app as `1.0.0-local.<YYYYMMDD>T<HHMM>.<sha>` — the date and time keep two
  builds of the same commit apart in the app's version label — and reads the
  server's own version from its `Cargo.toml`; the synced tree has no `.git`.
- **Only the newest installer is printed.** The previous listing dumped every
  historical installer from the reused checkout.

## Risks / Trade-offs

- [A CPU-only server is slower than the release build] → the warning names the
  Vulkan SDK; installing it and re-running the same task produces the GPU build.
- [The server build on Windows needs CMake] → it is bundled with Build Tools and
  discovered via `vswhere`; a host without Build Tools fails with a clear error.
- [Two server builds diverge from the release CMake flags] → the local build is a
  development artifact and is never published; the release workflow keeps its
  pinned portable flags.
