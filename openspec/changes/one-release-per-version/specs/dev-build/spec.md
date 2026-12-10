# Spec Delta

## MODIFIED Requirements

### Requirement: Sidecars built from the tree

The dev build SHALL build the `vibe-server` sidecar from the checked-out revision and MUST NOT download a previously published server release.

#### Scenario: Engine changes present

- **WHEN** the built revision contains a server engine change
- **THEN** the published build's bundled server includes that change

#### Scenario: Unpublished server pin

- **WHEN** the revision's version names no published release, or every earlier server release was deleted
- **THEN** the dev build still succeeds, because it downloads no server and pins no server version

### Requirement: Build prerequisites travel with every server-compiling workflow

Every workflow that compiles the server from the tree — dev build, app release, transcribe spike, and lint — SHALL install the Vulkan build toolchain (headers, loader, glslc) on its Linux runners before building, and the Vulkan SDK on Windows runners where the server links the loader.

#### Scenario: Lint compiles the engine

- **WHEN** the lint workflow runs `server:clippy`, which compiles the engine with `GGML_VULKAN=ON`
- **THEN** the Vulkan packages are already installed and clippy configures cleanly

#### Scenario: The app release compiles the engine

- **WHEN** the release workflow builds a target
- **THEN** its runner carries the same Vulkan prerequisites as the dev build's cell for that platform before `vibe-server` compiles there

#### Scenario: A new workflow builds the server

- **WHEN** a future workflow compiles the server from the tree
- **THEN** it carries the same prerequisite steps, or it fails visibly at configure time rather than passing locally and failing only in CI

## ADDED Requirements

### Requirement: The dev build publishes its raw server binaries

Every platform job SHALL upload its raw `vibe-server-*` binary to the `dev.<n>` prerelease beside the app bundles, under the same asset names an app release uses.

#### Scenario: A dev release's assets

- **WHEN** a dev build completes on all five platforms
- **THEN** its release lists the five raw `vibe-server-*` binaries next to the app bundles and the updater artifacts

#### Scenario: The server asset path is exercised

- **WHEN** the server release test is dispatched with a `dev.<n>` tag
- **THEN** it finds every platform's server asset in that dev release and tests them before any app release is cut

### Requirement: Dev tags may be removed by a maintainer's decision

The automated sweep SHALL never delete a tag. A maintainer MAY remove dev tags together with their releases in one decision; numbering SHALL then continue from the surviving tags, and the dev channel SHALL still move forward because a dev version is ordered by the application version before its tag number.

#### Scenario: Every dev tag was removed

- **WHEN** a maintainer deletes every `dev.<n>` tag and release and the next dev build is cut
- **THEN** the tag is `dev.1`, its version is `<config>-dev.1.<sha>`, and an install on a dev build of a lower application version is offered the update

#### Scenario: The sweep runs after the removal

- **WHEN** the cleanup of that build runs
- **THEN** it considers only the releases that exist now and touches no tag
