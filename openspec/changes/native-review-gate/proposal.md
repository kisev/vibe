# Proposal

## Why

The pre-push OCR gate had grown into a 1,279-line reimplementation of OCR: per-commit `--commit` reviews, a patch-id verdict cache, later-commit suppression, a 50-entry waiver file and partial-review retries. A per-commit review cannot see fixes in later commits, so the extra machinery existed to compensate for the wrong unit of review and could loop for hours or invalidate every verdict on a model change or worktree switch. OCR already reviews a whole `--from/--to` range natively and persists its sessions.

## What Changes

- Review every local ref with unpushed commits once as one native `ocr review --from <start> --to <tip>` call, never per commit.
- Record each completed verdict per branch in the shared git directory (`<git-common-dir>/ocr-gate/state.json`). The same range is not reviewed twice; new fix commits review only the range after the recorded tip; rewritten history reviews from the remote base again.
- Remove the patch-id cache, per-commit parallelism, later-commit suppression and `scripts/ocr_waivers.json`.
- Keep fail-closed behaviour with no automatic retry loop: missing OCR, timeout, non-zero exit, failed or partial review, or a missing comment list refuses and leaves the recorded verdict untouched.
- Use `--effort medium` and a 45-minute per-round timeout by default, overridable by `OCR_GATE_EFFORT`/`OCR_GATE_TIMEOUT`; pass `OCR_GATE_MAX_TOKENS_BUDGET` when set.

## Capabilities

### Modified Capabilities

- `dev-tooling`: the review gate reviews the unpushed range once, records the verdict per branch in the shared git directory, and treats reviewed commits as immutable.

## Impact

- `scripts/ocr_gate.py`, `scripts/ocr_gate_test.py`, removal of `scripts/ocr_gate_edge_test.py` and `scripts/ocr_waivers.json`
- `docs/how-to/check-your-change.md`, `lefthook.yml`, `taskfile.yml`, `AGENTS.md`
- `openspec/specs/dev-tooling/spec.md` and this delta
