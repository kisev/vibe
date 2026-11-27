# Spec Delta

## Purpose

Keeps every self-update, download, and documentation entry point of the fork build inside the fork's own infrastructure, while stating what intentionally still points at the upstream project.

## ADDED Requirements

### Requirement: Updates come from the fork

The application SHALL check for updates only at the fork's channel manifests, and SHALL verify update signatures only against the fork's updater public key, so an upstream release is never offered to a fork build.

#### Scenario: Update check

- **WHEN** a fork build checks for updates
- **THEN** the request goes to the fork's channel manifest — `updater/stable.json`, `updater/beta.json` or `updater/dev.json`, whichever channel the build follows — and no upstream release is offered

#### Scenario: Signature trust

- **WHEN** the fork publishes a release with minisign-signed updater artifacts and the build offers it
- **THEN** the signature verifies against the fork's public key bundled in the build

### Requirement: Fork releases are signed

The fork's release workflow SHALL produce updater artifacts signed with the fork's private updater key, so every published release can be installed and updated by fork builds. Platform binaries themselves MAY be unsigned: code signing (Authenticode, Apple notarization) is out of scope permanently, and updater authenticity rests on the minisign signature of `latest.json`.

#### Scenario: Release run

- **WHEN** the release workflow completes for a new version
- **THEN** it publishes `latest.json` with signatures made by the fork's key

#### Scenario: Fork build updates itself

- **WHEN** a fork build older than the newest fork release checks for updates
- **THEN** the update installs successfully and keeps the application identifier

### Requirement: Functional links point at the fork

The application's About and repository link, issue tracker, bug report (with diagnostics attached), changelog and "What's new" target, models documentation, and phone-pairing page SHALL all use the fork's origins.

#### Scenario: About and repository

- **WHEN** the user opens the About or repository entry point
- **THEN** the fork's repository and website open

#### Scenario: Bug report

- **WHEN** the user sends a bug report from the application
- **THEN** it opens an issue on the fork with the diagnostics included

#### Scenario: What's new

- **WHEN** the user opens "What's new" from settings
- **THEN** the fork's changelog page opens, at the current version when it exists

#### Scenario: Phone pairing

- **WHEN** the user opens phone pairing
- **THEN** the QR code and deep link point at the fork-hosted phone page

### Requirement: Dev sidecar comes from the fork

Development tooling SHALL download published `vibe-server` sidecars from the fork's `server-v*` releases only, and MUST NOT fall back to the upstream repository.

#### Scenario: Dev build fetches the sidecar

- **WHEN** a development workflow or task runner downloads the pinned `vibe-server` build
- **THEN** the asset is fetched from the fork's `server-v*` release named by `.server-version`

#### Scenario: Missing server release

- **WHEN** `.server-version` names a release that does not exist in the fork
- **THEN** the fetch fails with a clear error instead of fetching upstream

### Requirement: The application identifier is preserved

The application identifier and reverse domain SHALL remain the upstream ones, so existing installations keep their settings, stored data, deep links, and OS-level identity across an update to a fork build.

#### Scenario: Fresh fork build

- **WHEN** a fork build is packaged for any platform
- **THEN** its identifier equals the upstream identifier

#### Scenario: Existing installation keeps its data

- **WHEN** an existing installation is replaced by a fork build of the same version line
- **THEN** settings, transcripts, and model files remain in place and are picked up unchanged

### Requirement: Package managers cannot swap a fork install for upstream

A fork build's installer identity in the OS package database SHALL differ from the upstream package's identity, so a package-manager upgrade neither offers nor installs an upstream build over a fork installation; the application identifier, install location, and stored data SHALL be unaffected by the identity change. The fork SHALL NOT publish its own package-manager entry.

#### Scenario: winget upgrade with only the upstream package in the catalog

- **WHEN** a fork build is installed and `winget upgrade` runs while only the upstream `Thewh1teagle.vibe` package exists in the catalog
- **THEN** the fork installation does not match it and is left untouched

#### Scenario: The identity split keeps data in place

- **WHEN** a fork build with the fork installer identity replaces an earlier fork build
- **THEN** settings, transcripts, and models stay in place under the unchanged application identifier

### Requirement: Upstream credit links stay upstream

The application's donation entry point SHALL continue to point at the upstream project, so support for the original author is not diverted by the fork. The community-chat entry point is gone: the Discord link was removed from the site and the app, and no fork surface SHALL carry a community chat.

#### Scenario: The donation entry point

- **WHEN** the user opens the donation entry point
- **THEN** the upstream project's support page opens

#### Scenario: No community chat

- **WHEN** the user browses the app's settings or any page of the site
- **THEN** no community-chat entry point is offered
