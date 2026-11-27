# Spec Delta

## MODIFIED Requirements

### Requirement: The build toolchain is discovered or reported

The local-server mode SHALL build the server from the checkout with the Rust toolchain and the prebuilt GGML supply chain only; the build SHALL NOT require CMake, Ninja, a C++ compiler or a Vulkan SDK. A missing build input SHALL be reported, never failing silently into a stale or missing sidecar.

#### Scenario: Vulkan SDK missing

- **WHEN** no Vulkan SDK is installed on the Windows host
- **THEN** the build succeeds without it — the prebuilt Vulkan backend needs no SDK — and the installer contains a working server

#### Scenario: A missing build input

- **WHEN** the Rust toolchain or the prebuilt archive fetch is unavailable
- **THEN** the build fails with the named input and no installer is produced
