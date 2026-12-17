# Design

## Context

OCR accepts `ocr review --from <base> --to <head>` and reviews the range in one pass with its own file selection, grouping, rules and persisted sessions. The fork needs a small gate that finds the range, invokes OCR once, decides exit status from the JSON result, and remembers completed verdicts. Reviewing each commit separately loses cross-commit fixes and made every fix amend a new review subject.

## Decisions

### One native range call per push

The gate resolves the closest remote-tracking base for `HEAD`, then subtracts the branch's recorded `reviewed_tip` when that tip is an ancestor of `HEAD` and a descendant of the remote base. The remaining `start..HEAD` is passed to OCR as `--from start --to HEAD`. No `--commit`, no per-commit workers and no post-processing of findings beyond severity classification.

### A small shared state file, not a content cache

The state file lives in `git rev-parse --git-common-dir` so all linked worktrees share it. It records one entry per branch: base, range start, reviewed tip, verdict, blocking findings, low count and OCR session id. The key is the branch and reviewed tip, not the provider model: a verdict is a historical fact and switching models must not force the whole range to be reviewed again. Rewritten history whose recorded tip is not an ancestor is reviewed from the remote base. No waivers or suppression: findings are fixed with new commits on top, so the next review covers only those commits.

### Fail closed, resuming only failed files

A complete result is required: exit 0, `status` not `failed`, a comment list, and no failed files (`failed_files`/terminal state). An incomplete run is resumed natively up to twice with `--resume <session-id>`, which retries only failed files and reuses the completed ones; a still-incomplete review refuses and leaves the state untouched. A malformed tool call in a review OCR marks complete with no failed files is a warning. There is no skip variable.

### Budgets

Default effort is `medium` (two OCR rounds) and the per-round timeout is 45 minutes, so the outer deadline is `timeout * rounds + 1` minutes. `OCR_GATE_EFFORT`, `OCR_GATE_TIMEOUT` and optional `OCR_GATE_MAX_TOKENS_BUDGET` tune it without code changes.

## Migration

The old per-commit cache directories and waivers are removed; the first run after the change reviews the current unpushed range under the new state file.
