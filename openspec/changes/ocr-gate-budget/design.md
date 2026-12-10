# Design

## Context

See proposal.md — Why. On the current development tip, `scripts/ocr_gate.py` has a range-based `review_minutes()` helper and passes its result to OCR; the five-commit base is still 15 minutes. The test module already covers range scaling and fail-closed timeout behavior, but it contains expectations and a module-level timeout constant that must stay consistent with the calculated budget.

The Qwen measurement was one manual high-effort invocation: 23m04s, 250 tool calls across eight selected items, one failed `code_comment` call, and 22 findings (4 high, 10 medium, 8 low). The JSON reports `status: complete` but does not expose the number of internal rounds. The push gate's earlier five-commit attempt stopped at 960.76s without a verdict. The partial tool-call failure means the manual result is not a clean gate pass.

The approved rollout is stage-local, not full-range. Stage 1 is `8b141e8f..1571ccd7` (10 commits). It returned 16 blockers (4 high, 12 medium) and the hook's verify failed in `ggml-rs-sys/build.rs`; those findings belong to this stage. The earlier full-range scan was stopped and its partial findings are only a deferred worklist for later stages. Acceptance-automation first appears at `2125253d`, so the early rollout stops at its parent `d7d7d951`.

`.server-version` is absent at the stage-1 tip because `one-release-per-version` removes it in `ad26b36a`; retain that final state and verify it after rebase.

## Goals / Non-Goals

**Goals:**

- Give the measured five-commit range a bounded timeout larger than its observed runtime.
- Keep the formula and the OCR CLI timeout and outer process deadline derived from one source of truth.
- Preserve refusal on timeouts, partial results, and blocking findings.
- Fix all blocking findings in the active early stage with regression coverage or evidence of an already-resolved/false finding.
- Keep each review limited to the active stage and defer findings from later commits, especially acceptance-automation.

**Non-Goals:**

- Changing OCR effort, provider/model configuration, the number of partial retries, or cache policy.
- Fixing acceptance-automation findings during the early-stage rollout.
- Claiming that one measurement guarantees all future provider runs complete within the allowance.

## Decisions

### Set the base to 30 minutes and retain range scaling

Use 30 minutes per OCR round for up to five commits, then add two minutes per further commit, capped at 60 minutes per round (20 commits). The measured five-commit invocation took 23m04s; rounding to 30 minutes leaves 6m56s above that observation. With the high-effort multiplier of three, the outer deadline is at most 181 minutes per attempt, including the existing one-minute allowance.

**Alternative considered:** set the base to the manual command's 60-minute `--timeout`. Rejected because the review completed in 23m04s; 30 minutes is a measured, rounded-up base with margin, while the effort multiplier still allows additional time. Ranges over 20 commits are refused with a stage-size instruction rather than assigned an unbounded deadline.

The measurement does not expose internal round counts, so the 23m04s is treated as the duration of one OCR invocation, not as a verified duration for each internal round.

### Keep one budget calculation and the existing refusal path

Pass the calculated per-range minutes to OCR's `--timeout` and derive the subprocess deadline from that same value and the configured effort multiplier. Remove or derive any stale fixed-base timeout constant so tests cannot validate a deadline different from the one used at runtime. A timeout continues through the existing refusal path; it must not write a verdict to cache or print a clean result.

**Alternative considered:** retry automatically after a timeout. Rejected because the existing contract retries only partial results and refuses a timed-out run; changing retry behavior would multiply latency and expand this change beyond budget sizing.

### Keep the server test's ffmpeg path mandatory

The macOS and Windows server-test cells declare and fetch an ffmpeg sidecar. A check task SHALL fail if that staged file is missing, export its absolute path for the server process, and the sample invocation SHALL force the audio-conversion path so the binary is actually used. Linux continues to use its installed ffmpeg.

### Keep lint opt-outs explicit for vendored crates

`ggml-rs-sys` remains a fork-owned strict-clippy target and its build script/unsafe FFI wrapper must satisfy inherited lints. Dormant upstream-owned crates use empty `[lints]` tables, are named in the test allowlist, and are documented as fork deltas to preserve during upstream sync.

### Review only the active stage

Before each push, move `dev` to the intended stage boundary; keep the full-tip backup outside `refs/heads` so it does not expand the range. Review that stage with the normal hook, fix its blockers with tests or record evidence for obsolete/false findings, and rerun only that stage. Never clear the cache or bypass the hook.

For gate edge cases, an empty unpushed set may pass before OCR availability is checked. A non-empty set with missing remote refs or no merge-base must fall back to reviewing the local root commit and its descendant range; if that coverage cannot be formed, refuse with an actionable reason. Never turn a missing base into an implicit clean verdict.

### Stage the early history and stop before acceptance

Stage 1 is the 10-commit bootstrap range. Subsequent early stages use 15–20 commits, within the 60-minute per-round cap, and proceed in history order. Stop before `2125253d`; do not review or push acceptance-automation in this rollout.

## Risks / Trade-offs

- [OCR latency varies; 30 minutes cannot guarantee every provider run completes] → derive a generous deadline from the measured runtime and retain fail-closed refusal if it is exceeded.
- [A partial tool failure may require the existing retries] → leave retry semantics unchanged, test timeout/refusal and cache behavior, and report each stage's elapsed time.
- [Later acceptance commits have many partial-review findings] → defer them; the early rollout stops at the documented boundary and does not pay for repeated full-range reviews.

## Migration Plan

No persisted data or configuration migration is needed. The new allowance takes effect with the gate code; revert the change to restore the previous budget if operational behavior regresses. Push each early stage through the ordinary hook, recording its boundary, review duration, findings and conclusion; stop at `d7d7d951` before acceptance-automation.
