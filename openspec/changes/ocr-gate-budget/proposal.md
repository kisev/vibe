# Proposal

## Why

A five-commit pre-push review on `ccr / qwen3.8-flash` was refused at the gate's 15-minute limit (960.76 seconds), while a manual review of the same range took 23m04s. The current base timeout is below the measured runtime, so ordinary pushes can be refused before OCR can return a verdict.

The manual result reported 22 findings and one failed `code_comment` tool call; it is not a clean gate verdict. The timing is useful for sizing the budget, while the gate must continue to reject partial reviews and blocking findings.

## What Changes

- Raise the per-round base timeout from 15 to 30 minutes, add two minutes per commit past five, and cap a stage at 60 minutes per round (20 commits).
- Pass one calculated budget to OCR and the outer process deadline; refuse larger ranges with clear instructions to split the push.
- Keep fail-closed behavior: timeout, partial review, and blocking findings still refuse the push; only a complete verdict may be cached.
- Review only the active push stage and resolve its blockers with regression coverage or concrete false-positive evidence; defer findings for later stages. Preserve empty-range success and cover missing/unrelated base cases without implicit passes.
- Continue in history order with 15–20-commit stages after the 10-commit bootstrap stage, and stop before acceptance-automation.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `dev-tooling`: revise the review-budget requirement to use a 30-minute base for ranges up to five commits, retaining the per-commit increase and refusal on timeout.

## Impact

- `scripts/ocr_gate.py`, `scripts/ocr_gate_test.py`, server source/setup scripts and their tests
- `server-test.yml`, release workflow contract tests, server build lint files, and `docs/how-to/check-your-change.md`
- Relevant `dev-tooling` and upstream-sync contracts
- Acceptance-automation findings are outside this rollout and remain open
- No API or dependency changes are planned.
- The measurement had one failed tool call and included blocking findings; a larger budget does not waive them.
