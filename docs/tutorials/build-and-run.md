# Build and run Vibe locally

This tutorial takes you from a fresh checkout to a local build that transcribes an audio file. It is the shortest path to a working development setup; the other pages assume you have finished it.

## What you need

- Git and a checkout of this repository
- [Rust](https://www.rust-lang.org/tools/install) through `rustup`
- [Node.js](https://nodejs.org/) 22 and [pnpm](https://pnpm.io/)
- [uv](https://docs.astral.sh/uv/) for the Python scripts
- [mise](https://mise.jdx.dev/) for the `task` runner and the pinned lint and format tools (`mise install`)
- Platform build dependencies (below)

**Linux**

```console
task linux-deps
```

That installs the packages from [Tauri's Linux prerequisites](https://v2.tauri.app/start/prerequisites/#linux) plus what Vibe adds: ALSA for audio, `xdo` for the global shortcut, and the appindicator bindings for the tray icon. The release workflow runs the same task, so CI and your machine get the same packages.

**macOS**

Install Xcode from the App Store and open it once so it downloads the platform SDKs.

**Windows**

Install the WebView2 runtime if it is not already present, and the Visual Studio Build Tools with the C++ workload.

## Build and run

Fetch the sidecars for this machine, install the frontend dependencies, and start the app:

```console
task setup
pnpm --dir desktop install
task dev
```

`task setup` stages the `vibe-server` sidecar (and `ffmpeg` on macOS and Windows) into `desktop/src-tauri/binaries/`. The server comes from the app release of the checkout's version — `v<version>`, the tag the release workflow publishes — when the checkout's `server/` tree is that tag's tree; otherwise `setup` builds it from `server/`, which takes longer the first time and needs the Vulkan build prerequisites listed in [Build the server](../how-to/build-the-server.md). `task dev` then runs `tauri dev`.

The same steps by hand:

```console
task setup
pnpm --dir desktop install
cd desktop
pnpm exec tauri dev
```

For a production bundle instead of the dev server:

```console
task app:build
```

The bundle lands under `target/release/bundle/`. On macOS, `task app:upgrade` builds the app, replaces `/Applications/vibe.app`, and relaunches it.

## Confirm the setup

The app window should open. Drop an audio file onto it, or use the record action, and start a transcription. The desktop process starts `vibe-server`, which does the transcription; the first run may download the default model.

If the window opens but transcription fails, the server or its GPU backend is the usual cause. Run the app from a terminal with logs enabled and see [Troubleshoot a crash](../how-to/troubleshoot-a-crash.md).

## Next steps

- [Check your change](../how-to/check-your-change.md) before opening a pull request.
- [Build the server](../how-to/build-the-server.md) if you are changing the engine rather than the UI.
- [Repository layout](../reference/repository-layout.md) and [tooling](../reference/tooling.md) explain where things live.

## Build a Windows installer from WSL

When Vibe runs on Windows but the repository lives in WSL, the Windows host builds the installer itself — the same toolchain the release uses, without a GitHub run:

```console
task app:build:windows
```

The target syncs the tree to `VIBE_WIN_CHECKOUT` (default: your Windows profile's `vibe-build`, so nothing depends on a user name), fetches the Windows ggml libraries and diarization helper, and runs `pnpm tauri build --bundles nsis` there. The installer lands in that checkout under `target/release/bundle/nsis/` (the workspace root owns the target directory); the output of the task prints the path.

The build carries `1.0.0-local.<date>.<sha>` and publishes nothing: no tag, no release, no signature. The updater ignores a version containing `-local`, so a local build is never moved onto a release or dev line. `task app:build:windows:verified` runs `task verify` first.

When the change touches `server/`, the released sidecar is stale. Build the server from the same checkout instead:

```console
task app:build:windows:local-server
```

This stages only the ffmpeg sidecar from the release and then compiles `vibe-server` on the Windows host, with the version and commit of this checkout, before Tauri bundles it. The generated script finds CMake and Ninja inside Visual Studio Build Tools and uses the LunarG Vulkan SDK from `C:\VulkanSDK` when it is installed; without the SDK it builds the server CPU-only and warns, so the installer still works for testing. The first local-server build compiles transcribe.cpp and takes longer than a normal local build; later ones reuse the checkout's `server/target`.

Requirements on the Windows host: rustup with the MSVC toolchain, Visual Studio Build Tools with the C++ workload, pnpm, Git Bash (used for the sidecar scripts) and the WebView2 runtime. The local-server mode also needs the Windows SDK (part of the C++ workload) and, for a GPU-enabled server, the Vulkan SDK 1.4.357.0. The path may name any drive directory; a `\\wsl.localhost\…` path is refused, because cargo and pnpm cannot run there.
