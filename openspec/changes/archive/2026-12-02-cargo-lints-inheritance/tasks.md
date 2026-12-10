# Tasks

## 1. Declare the inheritance

- [x] 1.1 Add `[lints] workspace = true` to `ggml-rs-sys`, `nemotron-rs`, `parakeet-rs`, `vad-rs` and `whisper-rs`, and deny `missing_lints_inheritance` under `[workspace.lints.cargo]` in `server/Cargo.toml` with a comment on why the test below exists. Verify `cargo check -p vad-rs --offline` in `server/` prints no `missing_lints_inheritance` warning and exits 0.

## 2. The gate cargo cannot provide

- [x] 2.1 Add `scripts/cargo_lints_test.py`: every manifest under the repository that defines `[workspace.lints]` is a root; its members come from `cargo metadata --no-deps --offline`; each member manifest must declare a `[lints]` table, and each root must deny the lint; register it in `task scripts:test`. Verify the test passes on the fixed tree and fails naming `server/crates/vad-rs/Cargo.toml` once that crate's table is removed.

## Workflow follow-up

- Archive the change after `openspec verify`; it has no runtime footprint beyond the server workspace's manifests.
