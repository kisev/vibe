# Spec Delta

## ADDED Requirements

### Requirement: The download page lists the app's bundles only

The release listing the site builds from the latest stable release SHALL include the desktop bundles and SHALL leave out the `vibe-server-*` binaries, the ffmpeg-bundled server archives and the updater artifacts that travel in the same release.

#### Scenario: A release carries server assets

- **WHEN** the site build reads a stable release whose assets include `vibe-server-linux-amd64`, `vibe-server-windows-amd64.exe` and `vibe-server-darwin-arm64-with-ffmpeg.tar.gz`
- **THEN** none of them appears in the release listing the download page renders

#### Scenario: The bundles are still listed

- **WHEN** the same release carries the `.dmg`, `.exe` installer, `.deb` and `.app` bundles
- **THEN** each of them appears in the listing under its platform and architecture, as before the server assets joined the release
