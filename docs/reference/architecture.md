# Architecture

Vibe is a desktop transcription app built with Tauri (Rust plus a TypeScript/React frontend). Transcription runs in a local server process; nothing leaves the machine.

## Components

### Desktop app (`desktop/`)

- **Frontend**: TypeScript and React. UI, settings, transcript views, and the meeting browser.
- **Backend**: Rust in `desktop/src-tauri/`. Owns the window, file management, settings, model downloads, recording, and the updater.
- Spawns `vibe-server` and talks to it over local HTTP.

### Server (`server/`)

- **Language**: Rust on ggml, through the `transcribe-cpp` dependency (`=0.4.2`, exact-pinned).
- **Workspace**: its own Cargo workspace; the crate and binary are `vibe-server`.
- **Purpose**: one local process for audio transcription, model loading, streaming, and diarization, behind an OpenAI-compatible HTTP API.
- Every ASR family (whisper, gigaam, parakeet, nemotron, canary, qwen3, voxtral) plus Silero VAD and Sortformer diarization runs through the one ggml — exactly one `ggml_*` symbol set links into the binary.
- **Native diarization helper**: `vibe-diarize-native` runs Nemotron-3 diarization beside the server, because the native stack's prebuilt ggml cannot share a binary with transcribe.cpp's ggml.
- **Build**: cmake compiles the transcribe.cpp C++ sources during `cargo build`; there are no prebuilt engine libraries. `release.yml` builds `vibe-server` in the same cell as the app and uploads it to the app's release; `server-test.yml` runs a release's binaries across platforms.
- **Distribution**: the app release `vX.Y.Z` carries the server as assets. `task setup` downloads them when the checkout's `server/` tree is that tag's tree, and builds the server from the tree otherwise; `task server:build` stages an in-tree build directly. See [Build the server](../how-to/build-the-server.md).

### Other crates

- `crates/meeting-detect/`: meeting detection shared with the desktop app.
- `handoff/`: phone-to-desktop audio handoff over iroh — the PWA (`pwa/`), the wasm client (`wasm/`), and a probe CLI (`probe/`). The desktop half lives in `desktop/src-tauri`.

### FFmpeg

- macOS and Windows bundles ship `ffmpeg` from the pinned vendor archives `scripts/ci/fetch_ffmpeg.py` downloads.
- Linux uses the system `ffmpeg` (the `.deb` declares the dependency).
- Vibe passes the bundled path to the server with `VIBE_SERVER_FFMPEG_PATH`.

## Build flow

1. The release workflow builds `vibe-server` from the tagged revision in each platform's cell, checks it, and bundles it beside the app; the binary is also uploaded to the `vX.Y.Z` release as `vibe-server-<platform>`.
1. `setup` takes the server from that release — `v<version>` for the checkout's version — when the checkout's `server/` tree is the tag's tree, and builds it from the tree when it is not.
1. The binaries land in `desktop/src-tauri/binaries/` with the target triple in the name.
1. Tauri bundles the sidecars named by `externalBin` into the final app.

## Key point for agents

Native runtime compatibility problems in transcription usually come from the server or its linked ggml libraries, not the Vibe UI.

To fix one, change `server/` (a ggml fix goes in `server/libs/patches/` with a revision bump); the next app release builds and ships it, and a checkout with that change builds the server from the tree. See `server/docs/BUILDING.md` for the engine workspace.
