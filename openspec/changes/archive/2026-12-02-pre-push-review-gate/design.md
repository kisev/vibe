# Design

## Context

See proposal.md — Why. The state that shapes the approach:

- `scripts/ocr_gate.py` builds an unreferenced commit from the staged tree and runs `ocr review --commit <sha>`; every failure path calls `skip()`, which prints `review NOT run — <reason>` and exits 0. `OCR_SKIP=1` exits 0 before anything runs. The cache is keyed by (parent, tree, provider settings) and stores the comment list of a completed review.
- `ocr review --from <ref> --to <ref>` reviews a range in merge-base mode and takes `--preview`, `--format json`, `--output`, `--audience agent`, `--effort`, `--timeout` like the commit mode.
- lefthook 2.2.4 does not forward the hook's stdin to commands, with or without `piped: true`; `{push_files}` is computed from `HEAD` and the default remote branch and is unchanged by a branch deletion, so neither can tell the script what the push carries.
- `task verify` is the other pre-push command and runs first; on a host that lacks a build prerequisite it fails before the review, which is a refused push, not a skipped review.

## Goals / Non-Goals

**Goals:**

- Commits are fast: only the file-scoped checks run at commit time.
- No push carries unreviewed commits, on any branch, or a review that did not complete.
- The gate says what it reviewed and why it refused.

**Non-Goals:**

- Knowing which ref is being pushed (lefthook withholds it); the gate reviews every unpushed commit instead of guessing.
- Preventing `git push --no-verify` or `LEFTHOOK_EXCLUDE`; those are git and lefthook switches, and CI's Lint is the backstop.

## Decisions

### 1. The review unit is every unpushed commit on every ref

Local branches, tags and `HEAD` are the tips; `git rev-list <tip> --not --remotes` says whether a tip holds commits no remote ref contains. Each such tip is reviewed as `ocr review --from <base> --to <tip>`, where the base is the merge-base with the closest remote branch — or with a tip this run already reviewed, so a branch that shares reviewed commits adds only its own, and nothing is reviewed twice. Every range is reviewed even after one refuses, so one push shows all its findings.

*Why:* the hook cannot see the pushed ref, and assuming `HEAD` would let a push of another branch through unreviewed — the hole this design closed after a first draft left it as a "known limit". Reviewing everything unpushed needs no knowledge of the push and cannot miss a commit the push could carry. *Alternative:* reviewing each pushed commit separately — N ten-minute reviews per push, for findings the range review already sees. *Trade-off:* a stale local branch with unpushed commits is reviewed on every push until it is fixed, pushed or deleted; that is the rule — nothing unreviewed reaches the remote, whatever branch it sits on.

### 2. Every failure to run is a refusal

`skip()` becomes `fail()`: exit 1 with `review NOT run — <reason>; the push is refused`. The review's exit
code and `status` are read before its JSON is trusted: a non-zero exit or `status: failed` refuses even when
the result file parses, because ocr writes findings before it exits non-zero on an operational failure. A run
whose tool calls all failed refuses whatever came back, and a partly failed run is reviewed again, up to twice,
before the push is refused — its findings may be incomplete, and "only a successful pass" means the review
completed. The findings obtained are printed before any refusal.

*Why:* the user's rule. The retries exist because a model now and then submits a malformed final tool call,
which ocr counts as a failed subtask and does not retry (`--resume` only continues an interrupted run): over a
hundred-odd subtasks that alone would make a clean first run rare, and a manual retry is the same thing done
slower. *Trade-off:* each retry is a full review of the range; a provider that keeps failing costs three runs
before the push is refused, and nothing is cached on the way.

### 3. "Nothing to review" is a pass, and says so

No unpushed commits, or a range whose files OCR excludes (a docs-only push), passes with `nothing to review`. This is the review having nothing to do, not a review that did not run.

*Why:* refusing a markdown-only push would make the gate unusable; the line is worded so it never reads as a verdict.

### 4. Only complete verdicts are cached, per range

The cache key is (base, head, provider settings); a refused, non-zero-exit or partial run writes nothing.

*Why:* a push retried after `task verify` failed on the same commits should not pay twice, and a failed review
must never be replayed as a verdict. `OCR_GATE_NO_CACHE=1` stays: it forces a fresh review, which is stricter,
not a skip.

### 5. `OCR_SKIP` is removed, and `task review:staged` becomes `task review:push`

The variable is not read. The facade task runs the same range review by hand, for a contributor who wants the report before pushing.

## Risks / Trade-offs

- [A stale local branch with unpushed findings blocks every push until it is fixed, pushed or deleted] → that is the rule: nothing unreviewed reaches the remote, whatever branch it sits on; the output names the range that refused.
- [The review of a large range exceeds the 15-minute budget] → refused with the timeout reason; the fix is smaller pushes, which the cache makes cheap.
- [The first commit of this change is committed without a review, because lefthook reads the new config from the working tree] → the push that carries it runs the push gate over it.

## Migration Plan

Land on `dev`; every checkout runs `task hooks` once so lefthook rewrites its hook scripts. Rollback is a revert; the commit-time gate returns with `lefthook.yml`.
