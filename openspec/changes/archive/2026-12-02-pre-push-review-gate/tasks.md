# Tasks

## 1. The push-time gate

- [x] 1.1 Rewrite `scripts/ocr_gate.py` for the push: the tips are every local branch, tag and `HEAD`; `git rev-list <tip> --not --remotes` decides whether a tip holds commits no remote ref contains, the base is the closest remote branch or a head already reviewed in this run, and each range is reviewed as `ocr review --from <base> --to <tip>`; every failure path exits 1 with `review NOT run — <reason>; the push is refused`, a non-zero exit or `status: failed` refuses before the JSON is trusted, a partly failed run is reviewed again up to twice and then refused with its findings printed, and `OCR_SKIP` is no longer read. Verify with `uv run scripts/ocr_gate_test.py`: a scratch repository with a bare remote sees three unpushed commits reviewed as one range, an unpushed commit on another branch or a tag reviewed as its own, a stale branch's finding refuse the push, a clean checkout pass with `nothing to review`, and each failure mode (OCR missing, provider failed, no JSON, every tool call failed, non-zero exit, partial after its retries) exit 1.
- [x] 1.2 Move the review in `lefthook.yml`: drop the `review` command from pre-commit, add `review: task review:push` to pre-push after `verify`, and update the file's header comment. Verify `mise exec -- yamllint lefthook.yml` passes and `grep -c review lefthook.yml` finds it only under `pre-push`.
- [x] 1.3 Rename `review:staged` to `review:push` in `taskfile.yml` with a description that names the range and the refusal; drop `OCR_SKIP` from it. Verify `task --list | grep review` shows the new name only.

## 2. Docs and spec

- [x] 2.1 Rewrite the "Review at commit time" section of `docs/how-to/check-your-change.md` as "Review before a push": what is reviewed, the refusal on any failure, no bypass variable, the cache, and that `git push --no-verify` / `LEFTHOOK_EXCLUDE` are git and lefthook switches outside the gate. Verify `task lint:md format:check` passes on the file.
- [x] 2.2 Point the "Local gates via git hooks" wording in `AGENTS.md` at the push-time gate in one sentence. Verify `grep -n 'pre-push' AGENTS.md` names the review.

## 3. Verification

- [x] 3.1 Run `uv run scripts/ocr_gate_test.py` and `task scripts:test` and keep them green. Verify both exit 0.
- [x] 3.2 Run `task review:push` by hand on this checkout once the change is committed and record the outcome in this task. Verify the command exits 0 with a verdict line or a refusal that names a finding.
  - 2026-12-01: the real run over `8b141e8f..6b7e4969` (8 files, 123 subtasks) refused the push on two partial runs and then, on the hardened gate, named three findings — an unchecked exit code in this very script, an unasserted pnpm pin, and the `.server-version` repoint — all since fixed (`9e568934`, `ad26b36a`). The first run also showed the provider's `502 upstream_connect` shape refusing with `8 of 8 review subtasks failed`, and the retry rule turning a `2 of 123` model flake into a second run instead of a verdict.

## Workflow follow-up

- `openspec verify`, then archive once every task above is checked.
