# Spec Delta

## ADDED Requirements

### Requirement: Server engine changes are fork-owned

Upstream changes under `server/` SHALL NOT be merged automatically after the native engine pivot; the fork's server engine is maintained here, while desktop, UI and shared app changes continue to sync.

#### Scenario: Upstream engine commit

- **WHEN** upstream main contains a change to `server/`
- **THEN** the sync skips or adapts it and keeps the fork's native engine

#### Scenario: Upstream desktop change

- **WHEN** upstream main contains a desktop or shared UI change
- **THEN** the sync integrates it through the normal validation

#### Scenario: Conflict in the engine

- **WHEN** an upstream change conflicts with the native engine
- **THEN** the fork's engine wins and the conflict is recorded in the sync notes

## MODIFIED Requirements

### Requirement: Upstream integrations preserve fork identity

Integrating upstream main SHALL leave every fork-owned behavior intact afterward: update endpoints point at the fork's releases, the installer registers the fork's Add/Remove-Programs identity, the single-dev-release scheme and its tags remain the release history, the CI janitor still heals red runs, and the server engine remains the fork's native Rust implementation. Upstream equivalents of these mechanisms SHALL be adapted to the fork's targets, not adopted verbatim.

#### Scenario: Post-sync fork surface

- **WHEN** a merge of upstream main lands in the fork's main
- **THEN** the updater names a fork endpoint, `winget upgrade` stays quiet about the fork install, a pushed dev tag publishes under the one-dev-release scheme, and the janitor workflow exists unchanged in triggers

#### Scenario: Post-sync engine

- **WHEN** a merge of upstream main lands in the fork's main
- **THEN** `server/` still builds the native Rust engine and does not restore transcribe.cpp
