# Proposal

## Why

The OCR review runs at commit time, costs about ten minutes for any commit with code, and fails open: an unreachable provider, a timeout or a missing configuration lets the commit through with a warning, and `OCR_SKIP=1` bypasses it altogether. Commits queue behind the gate, so it gets bypassed to keep moving, and a bypass prints where a clean verdict would. A gate that is expensive at every commit and easy to skip is a gate that gets skipped.

## What Changes

- The review moves from pre-commit to pre-push. Commits keep the fast file-scoped checks; a push runs `task verify` and then the review.
- The review covers everything that was not pushed: every commit reachable from a local branch, a tag or `HEAD` that no remote-tracking ref contains, one range per such ref against the closest remote branch — never only the current branch.
- **BREAKING** The gate fails closed. A review that did not run — OCR missing, provider unreachable, timeout, no usable output, a partly failed review — refuses the push and says so. `OCR_SKIP` is removed; there is no variable that skips the review.
- A clean verdict is cached per range, so a push retried after `task verify` failed does not pay for the same review twice; only complete reviews are cached.
- Docs and the `dev-tooling` spec describe the push-time gate.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `dev-tooling`: the review gate runs before a push over the commits the push carries, fails closed, and has no bypass; the commit-time gate and its fail-open wording are removed.

## Impact

- `lefthook.yml` (review moves to pre-push), `scripts/ocr_gate.py` (range mode over every unpushed ref, fail-closed, no skip), `scripts/ocr_gate_test.py`, `taskfile.yml` (`review:staged` becomes `review:push`), `docs/how-to/check-your-change.md`, `openspec/specs/dev-tooling/spec.md`.
- lefthook does not pass the hook's stdin to commands, so the gate cannot see which ref is being pushed; that is why it reviews every unpushed commit on every ref instead of guessing the pushed one.
- Out of scope: `git push --no-verify` and lefthook's own `LEFTHOOK_EXCLUDE`, which are git and lefthook switches outside the repository's configuration; CI's Lint remains the backstop for them.
