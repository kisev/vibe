# Tasks

## 1. Budget and fail-closed tests

- [x] 1.1 Raise the base review allowance to 30 minutes, retain two extra minutes per commit past five, cap at 60 minutes per round, and refuse larger ranges with split guidance; keep the OCR `--timeout` and outer deadline derived from one value. Verify 5/20/21-commit boundaries and propagation in `uv run scripts/ocr_gate_test.py`.
- [x] 1.2 Keep timeout, over-cap, and partial-review refusals fail-closed and uncached; cover empty ranges without OCR and no-remote/unrelated-history root fallback. Verify with `uv run scripts/ocr_gate_test.py` (51 tests pass).

## 2. Documentation and contract

- [x] 2.1 Update `docs/how-to/check-your-change.md` to state 30 minutes for up to five commits and two extra minutes per later commit; verify with `mdformat --check` and `markdownlint-cli2`.
- [x] 2.2 Validate the delta and the full change with `openspec validate ocr-gate-budget` and `openspec validate ocr-gate-budget --strict`.

## 3. Integration verification

- [x] 3.1 Run `task scripts:test` and `task verify`; verify both exit 0.
  - After rebase, `uv run scripts/ocr_gate_test.py` passed 41/41 and `task verify` passed in 274s with cached Chromium.
  - After the stage-1 blocker fixes, `task scripts:test` and `task verify` passed again; the E2E suite passed 31/31 with `PLAYWRIGHT_CHROMIUM_PATH`.
- [x] 3.2 Review only the active push stage with the normal pre-push gate; record exact boundaries, duration, findings and tool-call failures. Verify partial output/timeouts never appear as a clean verdict.
  - Stage 1 (`8b141e8f..1571ccd7`, 10 commits): OCR completed in 3043.04s and refused on 16 blockers (4 high, 12 medium; 24 low). The hook's `task verify` failed after 51.16s in `ggml-rs-sys/build.rs` (`unwrap`/`expect` under `-D warnings`); remote did not move.
- [x] 3.3 Fix every stage-1 blocker from the active review with regression coverage or evidence: gate fail-closed/base selection and bounded ranges; sidecar placeholder/provenance handling and all-platform staging; release/server-test asset, version and concurrency contracts; `server_source.sh`; CI-enforced Cargo lint inheritance and explicit vendor opt-outs; and `ggml-rs-sys` lints. Confirm `.server-version` remains absent. Defer acceptance findings.
  - The latest range (`8b141e8f..0bd0ec4a`, 11 commits) ran 4826.17s but remained incomplete after retries (2/800 subtasks failed); it exposed 4 high and 22 medium findings. Hook `task verify` stopped at E2E because `PLAYWRIGHT_CHROMIUM_PATH` was not passed. Neither condition produced a clean verdict or push.
  - Those blockers now have regression coverage; `task scripts:test`, `task server:clippy`, workflow/shell checks, and full `task verify` pass with the Chromium path set.
  - The next range (`8b141e8f..a60f784e`, 12 commits) also remained incomplete (11/951 then 4/662 review subtasks failed); it exposed 1 high and 16 medium findings. No clean verdict or push.
  - All findings from that report are covered with code/tests; the final targeted suites and full `task verify` pass with `PLAYWRIGHT_CHROMIUM_PATH`.
  - Triage of the interrupted session `0bbb7f79` (13-commit range, 26 unique findings): 8 REAL fixed in one minimal commit; 2 FALSE left with evidence (`server-test.yml` Unix exit status is caught by `bash -e` assignment semantics; `desktop-check.sh` never chmod'ed — `git show cc4bc95d` shows inline `touch` only); 13 NIT untouched; 2 DEFER below.
  - DEFER (ggml-rs-sys/src/lib.rs:5): the five generated-code lints are still crate-wide and also cover handwritten `cpu_variant.rs`; scoping them into `#[allow] mod bindings` requires a clippy verification pass on the handwritten extern block. Deferred until that pass is run.
  - DEFER (ggml-rs-sys/src/cpu_variant.rs): the module compiles for any `x86_64` target while `build.rs` links the CPU variants only on linux/windows/macos; the invariant is masked today because `link_platform()` panics for other OSes. A build.rs-emitted cfg refactor is deferred.
- [ ] 3.4 Run the targeted tests and `task verify` at the stage-1 boundary, then re-review only that stage after amend/fixups until it is complete and non-blocking; record duration and keep timeout refusal tests green.
- [ ] 3.5 After stage 1 passes, push 15–20-commit stages in order through parent `d7d7d951`; record each range, duration, findings and conclusion, and stop before acceptance-automation commit `2125253d`. Do not run another full-range review.

## Workflow follow-up

- Run the OpenSpec verify workflow and fix every finding before archive.
- After implementation and review are complete, resume the staged `dev` push from the protected backup tip; only continue to Windows CI, PR matrix, and acceptance-automation archive after the gate allows each push.

## 4. Per-commit verdict cache

- [x] 4.1 Key each cached verdict by the patch-id of the commit's own diff plus `review_settings_fingerprint()` and `GATE_VERSION`, stored under `.git/ocr-gate/`; a covered commit is never reviewed twice, and a rebase, amend or fix of one commit re-reviews only that commit. Verify with `uv run scripts/ocr_gate_test.py` (amend, rebase, model-change, cached-blocker and merge-skip tests).
- [x] 4.2 Keep fail-closed: a review that does not complete is not cached and refuses the push; merge commits are skipped with a report line; the gate prints cached/reviewed/skipped counts and the total review minutes. Verify with `uv run scripts/ocr_gate_test.py`.
- [ ] 4.3 Measure one manual `ocr review --commit <sha> --effort high` run and record its duration; decide per-commit versus batches of at most five commits from that number.
  - Measured on `a60f784` (24 files, the stage's largest diff): 2448s / 40.8 minutes, completed. Provider load varies widely (a 37-file range once ran 972s), so batching stays open until stage-2 numbers exist.

## 5. Findings closed by later commits

- [x] 5.1 Suppression: a blocking finding does not refuse the push when a later commit of the same range changes the place it points at (the same file with overlapping line ranges); a finding with no established place, or hunks that cannot be computed, stays blocking — fail closed. Applied at verdict reading (cached and fresh) without invalidating cache entries. Verify with `uv run scripts/ocr_gate_test.py` (same-place, other-file, same-file-elsewhere, no-place, fix-commit-own-finding and cached-suppression tests).
- [x] 5.2 Fix discipline: reviewed commits are immutable — findings are closed by new small commits on top, never by amending or rebasing reviewed commits. Recorded in AGENTS.md ("Push review discipline") and this change's spec delta.
