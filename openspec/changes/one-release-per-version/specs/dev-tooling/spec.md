# Spec Delta

## MODIFIED Requirements

### Requirement: Sidecars come from the task facade

The desktop app's sidecars — `vibe-server` and `ffmpeg` for the target triple — SHALL be staged by `task setup [triple]`, and a locally built server SHALL be staged by `task server:build [triple]`. Both SHALL be callable from CI and from a workstation with the same arguments.

#### Scenario: A release build needs its sidecars

- **WHEN** the release workflow builds a target
- **THEN** it compiles `vibe-server` from the checked-out revision and fetches ffmpeg with the same tasks the dev build runs, and no app release depends on a previously published server

#### Scenario: Iterating on the engine

- **WHEN** a contributor runs `task server:build <triple>`
- **THEN** the server is built from `server/` and staged under the same sidecar name `task setup` would have produced

#### Scenario: Sidecars already in place

- **WHEN** the sidecar files for the requested triple exist and the checkout's server comes from a release
- **THEN** `task setup` leaves them alone and reports that they are in place

## ADDED Requirements

### Requirement: The server comes from the release or from the tree

`task setup` SHALL download `vibe-server` from the app release named by the checkout's version (`v<version>`) only when the checkout's `server/` tree is byte-for-byte the tree of that tag; otherwise it SHALL build the server from the tree. No staged server SHALL come from a release that does not exist.

#### Scenario: The tree matches the release

- **WHEN** `task setup` runs on a checkout whose version is `1.1.0` and whose `server/` tree equals the tree of tag `v1.1.0`
- **THEN** it downloads `vibe-server`, and outside Linux the ffmpeg-bundled archive, from the `v1.1.0` release and stages them

#### Scenario: The tree differs from every release

- **WHEN** `task setup` runs on a checkout whose `server/` tree differs from the tree of the tag its version names, or that has uncommitted changes under `server/`
- **THEN** it compiles `vibe-server` from the checkout, stages that binary, and says the server was built from the tree

#### Scenario: No release exists for the version

- **WHEN** the checkout's version names a tag or a release that does not exist, or the release lacks the platform's server asset
- **THEN** `task setup` builds the server from the tree instead of failing

#### Scenario: A caller builds the server itself

- **WHEN** `VIBE_LOCAL_SERVER=1` is set for `task setup`
- **THEN** only ffmpeg is staged, any staged server is removed first, and the caller's own build supplies the sidecar

### Requirement: Lint stages placeholders, not a server

The clippy workflow SHALL type-check the desktop crate with placeholder sidecars and MUST NOT download or compile a server. The only server compile in Lint SHALL be the engine clippy that builds from the tree.

#### Scenario: A server release was removed

- **WHEN** the clippy workflow runs on a revision whose app release has no server assets, or that has no release at all
- **THEN** it still passes, because nothing in it downloads a server

#### Scenario: The desktop crate's sidecar contract

- **WHEN** the desktop crate is type-checked in Lint
- **THEN** every sidecar name the Tauri build script requires exists as an empty placeholder for the host triple
