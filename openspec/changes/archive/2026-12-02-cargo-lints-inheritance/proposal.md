# Proposal

## Why

Cargo 1.100 warns that five server crates declare no `[lints]` table while the workspace defines `[workspace.lints]` (`cargo::missing_lints_inheritance`): `ggml-rs-sys`, `nemotron-rs`, `parakeet-rs`, `vad-rs` and `whisper-rs` inherit nothing, against the spec's "workspace lints apply everywhere". No gate saw it: `tombi` skips `Cargo.toml`, `-D warnings` reaches rustc and clippy but not cargo's own lints, and a green log with warnings is read as green. Cargo cannot make it an error for the crate that forgot the table — a virtual manifest may not carry `[lints]`, and a member without one inherits the workspace's deny level not at all.

## What Changes

- Every member of a workspace that defines lints declares `[lints] workspace = true`; the server workspace denies `missing_lints_inheritance` under `[workspace.lints.cargo]` so a slip is loud where cargo lets it be.
- A deterministic test reads workspace membership through `cargo metadata` and fails on a member without a `[lints]`, naming the fix; it runs in `task scripts:test`, so the pre-push gate runs it.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `dev-tooling`: the elevated Rust gates cover lint inheritance — every member declares its lints table, the workspace denies the cargo lint, and a test catches what cargo only warns about.

## Impact

- `server/Cargo.toml`, the five member manifests, `scripts/cargo_lints_test.py`, `taskfile.yml` (`scripts:test`).
- Out of scope: the other workspaces (root, `handoff/*`), which define no `workspace.lints`; running `scripts:test` in CI, which is a workflow change of its own.
