# Spec Delta

## ADDED Requirements

### Requirement: The server ships inside the app release

Every app release (`vX.Y.Z` and `vX.Y.Z-rc.<n>`) SHALL be built together with `vibe-server` for the five release platforms, from the same revision in the same workflow run. The release SHALL carry as assets the five raw `vibe-server-*` binaries and the three `vibe-server-*-with-ffmpeg` archives. No separate server tag, version line or pin SHALL exist.

#### Scenario: A release is cut

- **WHEN** the release workflow runs for `vX.Y.Z`
- **THEN** each platform job compiles `vibe-server` from the tagged revision, checks that it reports the release version and embeds the commit, and uploads its raw binary to the `vX.Y.Z` release
- **AND** the macOS and Windows jobs also package ffmpeg beside the server and upload the bundle

#### Scenario: A server cell fails

- **WHEN** a platform's server build or check fails
- **THEN** that platform's job fails, so a release never carries an app bundle without its matching server asset, and a re-run of the failed jobs rebuilds and uploads both

#### Scenario: A server tag is pushed

- **WHEN** a tag starting with `server-v` is pushed
- **THEN** no workflow starts and no release is created

### Requirement: A release binary reports the app version

A release `vibe-server` binary SHALL report the version of the app release it ships with and embed the release commit. A dev build's server SHALL report the dev version of its build.

#### Scenario: Asking a released server for its version

- **WHEN** `vibe-server --version` is run on a binary from the `vX.Y.Z` release
- **THEN** it prints `X.Y.Z`, the version of the app release, never a crate or server-line version

#### Scenario: Asking a candidate's server

- **WHEN** `vibe-server --version` is run on a binary from the `vX.Y.Z-rc.<n>` release
- **THEN** it prints `X.Y.Z-rc.<n>`

#### Scenario: Asking a dev build's server

- **WHEN** `vibe-server --version` is run on a binary from a `dev.<n>` release
- **THEN** it prints the build's `<config>-dev.<n>.<sha>` version, the same one the application reports

### Requirement: Server assets are tested by app tag

The server release test SHALL accept an app tag (`vX.Y.Z`, `vX.Y.Z-rc.<n>` or `dev.<n>`). On each of the five platforms it SHALL download that release's server asset for the platform and SHALL fail unless the binary transcribes the pinned sample with the pinned model.

#### Scenario: Testing a stable release

- **WHEN** the test is dispatched with tag `v1.1.0`
- **THEN** each platform downloads its server asset from the `v1.1.0` release and runs a transcription; a missing asset or a failed transcription fails that platform

#### Scenario: Testing a dev build before a release

- **WHEN** the test is dispatched with tag `dev.<n>`
- **THEN** it runs the same checks against the raw binaries that dev build published, so the asset path is exercised before a release is cut

## REMOVED Requirements

### Requirement: The server has its own version line

**Reason**: The hand-cut `server-v*` line drifted from the app line, had no tag guard, had to stay a prerelease so Latest remained the app's, and its pin (`.server-version`) broke every download whenever a server release was removed — which locked the dev builds after the 2026-12-01 cleanup. The dev build has compiled the server in the same run as the app since it started.

**Migration**: App releases carry the server assets; `task setup` resolves the server by the release-or-tree rule (dev-tooling), and the server release test takes an app tag. The two remaining server tags and releases (`server-v0.9.0`, `server-v1.1.0`) are deleted by this change's last task, once `main` carries the new pipeline and nothing downloads them.
