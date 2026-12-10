# Proposal

## Why

The push gate gives `ocr review` a fixed 15-minute budget per round, which ocr multiplies by the effort's rounds. The `dev` branch carries twenty unpushed commits, and the real run over `8b141e8f..a2c46dec` was refused after 46 minutes as a timeout — no finding, no verdict. The archived `pre-push-review-gate` design expected a large range to be split into smaller pushes, but a range cannot be split while no push is allowed, and a release line is routinely cut from a long unpushed range. A gate that refuses every long range as a timeout, without reviewing it, is a gate that gets bypassed.

## What Changes

- The per-round review budget grows with the range: 15 minutes for up to five commits, two more minutes per commit past the first five. The gate's own deadline stays one minute past ocr's total budget, as before.
- A timeout still refuses the push; nothing else about the fail-closed contract changes.
- The how-to doc names the growing budget.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `dev-tooling`: a new requirement — the review budget grows with the size of an unpushed range, so a long range is reviewed rather than refused as a timeout; a timeout still refuses.

## Impact

- `scripts/ocr_gate.py`, `scripts/ocr_gate_test.py`, `docs/how-to/check-your-change.md`, `openspec/specs/dev-tooling/spec.md`.
- Out of scope: the cache, the retry rule and the set of refs reviewed.
