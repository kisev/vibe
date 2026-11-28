# local-builds Specification

## Purpose

A local Windows installer can be built from a checkout with the server sidecar compiled from that same checkout, so server changes are testable without publishing a tag or a release.

## Requirements

### Requirement: The local Windows build compiles the server from the checkout

The Windows local build SHALL offer a mode that compiles `vibe-server` from the synced checkout and stages it as the sidecar before the Tauri bundle, and SHALL NOT stage the released server binary in that mode (the Windows release archive may still be fetched for its ffmpeg sidecar; the server it contains is never staged).

#### Scenario: Server changes reach the installer

- **WHEN** the local Windows build runs in local-server mode from a checkout with server changes
- **THEN** the installer bundles the server built from that checkout, not the released binary

#### Scenario: The release path is untouched

- **WHEN** the local Windows build runs without local-server mode
- **THEN** it stages the released server sidecar exactly as before

### Requirement: The build toolchain is discovered or reported

The local-server mode SHALL discover the CMake and Ninja bundled with Visual Studio Build Tools and the LunarG Vulkan SDK when installed. Without the Vulkan SDK it SHALL build a CPU-only server and warn, never fail silently into a stale or missing sidecar.

#### Scenario: Vulkan SDK missing

- **WHEN** no Vulkan SDK is installed on the Windows host
- **THEN** the server builds with the Vulkan backend disabled, the build warns about the CPU-only result, and the installer still contains a working server
