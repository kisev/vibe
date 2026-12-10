# Build the server

The engine lives in `server/` and ships as the `vibe-server` sidecar. To run the app against a build from the tree instead of the one `task setup` stages:

```console
task setup            # stage the sidecars once (ffmpeg on macOS and Windows, the helper on Linux)
task server:build     # build server/ and stage it as the sidecar
task dev
```

`task server:build` builds `vibe-server` in release mode and copies it to `desktop/src-tauri/binaries/vibe-server-<triple>`, where `tauri dev` and `tauri build` look for it. An explicit target triple works the same way for a cross-compile:

```console
task server:build -- x86_64-pc-windows-msvc
```

The sidecar name and location come from Tauri's `externalBin` configuration, so no app-side change is needed when the server build changes.

## Where the server comes from

One tag, one version, one release: the app release `vX.Y.Z` carries `vibe-server` as assets, built in the same run as the app. `task setup` downloads the server from the release of the checkout's version — `v<version>` read from `desktop/src-tauri/tauri.conf.json` — only when the checkout's `server/` tree is that tag's tree. Otherwise it builds the server from the tree, as the dev build does, so a checkout with engine changes never runs a stale server and no build depends on a release that does not exist. A tree-built server reports `dev` as its version.

A tree build needs the Vulkan build prerequisites below and takes longer the first time; the message says which path `setup` took. See [Publish a release](publish-a-release.md#the-release-carries-the-server) for the release side.

## Engine on its own

`server/docs/BUILDING.md` covers fetching the prebuilt ggml libraries, building the server crate alone, bumping the ggml tag, and packaging release archives. See also [Architecture](../reference/architecture.md) for how the sidecar fits into the app.
