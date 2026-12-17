# Tasks

## 1. Gate rewrite

- [x] 1.1 Replace `scripts/ocr_gate.py` with one native `ocr review --from --to` call per local ref with unpushed commits, shared per-ref verdict state in the common git directory, fail-closed handling with native session resume for failed files only, and medium-effort defaults.
- [x] 1.2 Replace `scripts/ocr_gate_test.py` with tests for range invocation, cached clean and blocked verdicts, incremental fix range, rewritten history, failure modes, and shared worktree state; remove `scripts/ocr_gate_edge_test.py` and `scripts/ocr_waivers.json`.
- [x] 1.3 Update `docs/how-to/check-your-change.md`, `lefthook.yml`, `taskfile.yml`, `AGENTS.md`, and `openspec/specs/dev-tooling/spec.md` to describe the native range gate.

## 2. Verification

- [x] 2.1 Run `uv run scripts/ocr_gate_test.py`, `task scripts:test`, formatting/lint checks for touched files, and `openspec validate native-review-gate --strict`.
- [ ] 2.2 Run `task verify` and `task review:push` on the changed history; fix every blocking finding with new commits and record the outcome.
