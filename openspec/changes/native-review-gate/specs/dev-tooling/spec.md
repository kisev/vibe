# Spec Delta

## MODIFIED Requirements

### Requirement: The review gate runs before a push

After `task verify`, the pre-push hook SHALL review every local branch, tag or `HEAD` with commits no remote ref contains, each as one native OCR range review (`ocr review --from <start> --to <tip>`), never one review per commit. The range start SHALL be the closest remote-tracking base unless the ref has a recorded reviewed tip that is an ancestor of that tip and a descendant of that base, in which case the start SHALL be that tip. A completed verdict SHALL be recorded per ref in the shared git directory (`<git-common-dir>/ocr-gate/state.json`), so the same range is not reviewed twice, linked worktrees share the record, a new commit after a clean verdict reviews only the range after the recorded tip, and rewritten history is reviewed from the remote base again. A blocked range SHALL remain the review subject until a clean verdict covers it: new fix commits are reviewed together with the blocked range. The recorded verdict SHALL NOT be invalidated by a provider or model change. Reviewed commits are immutable: findings are closed with new commits on top, never by amending or rebasing. There SHALL be no waiver file, no later-commit suppression, and no per-commit patch-id cache. A blocking finding refuses the push and is stored with the verdict; a repeated push of the same blocked head refuses from the record without a second review. With no unpushed commits the gate SHALL pass before OCR.

#### Scenario: Two unpushed commits

- **WHEN** `HEAD` holds two commits no remote ref contains
- **THEN** OCR is invoked once with the remote base as `--from` and `HEAD` as `--to`, with no `--commit` argument

#### Scenario: Another local branch holds unpushed commits

- **WHEN** a local branch other than the checked-out one holds commits no remote ref contains
- **THEN** those commits are reviewed too, as their own range, and a finding in them refuses the push

#### Scenario: Retried push of a reviewed range

- **WHEN** the same head with a recorded clean verdict is pushed again
- **THEN** the gate reports the cached clean verdict and does not invoke OCR

#### Scenario: Fix commit after a blocked verdict

- **WHEN** a blocked verdict is followed by a new fix commit on top
- **THEN** the next review runs from the blocked range's recorded start to the new head, so the blocking finding cannot disappear unseen

#### Scenario: Blocked head pushed again without a fix

- **WHEN** a head with a recorded blocking verdict is pushed again
- **THEN** the gate refuses from the record with the blocking findings printed and does not invoke OCR

#### Scenario: Rewritten history

- **WHEN** the recorded reviewed tip is not an ancestor of `HEAD`
- **THEN** the gate reviews the full range from the remote base

#### Scenario: Linked worktree

- **WHEN** the gate runs from a linked worktree
- **THEN** the verdict is recorded in the shared git directory, not under the worktree's private directory

#### Scenario: Nothing to review

- **WHEN** every local commit is already on a remote branch
- **THEN** the gate passes with `nothing to review` before requiring OCR

#### Scenario: No remote base for a first push

- **WHEN** no remote-tracking branch shares history with `HEAD`
- **THEN** the gate falls back to the single root commit and reviews it without refusing the first push

#### Scenario: Only low findings

- **WHEN** the review reports only `low` findings
- **THEN** each is printed, the push proceeds, and the verdict line says how many were low

#### Scenario: A blocking finding

- **WHEN** the review reports a `medium`, `high` or `critical` finding
- **THEN** the push is refused, the finding's path, line, severity and message are printed, and no new fix can be waived by a waiver file

### Requirement: A review that did not run blocks the push

Any failure to complete the review SHALL refuse the push — OCR missing, provider unreachable, timeout, non-zero exit, failed status, no comment list, every tool call failed, a review with failed files or a failed terminal state — and the output SHALL say the review did not run and why, never a clean verdict. An isolated failed tool call in a review OCR marks complete with no failed files SHALL be printed as a warning and SHALL NOT force a fresh run. On an incomplete review it SHALL resume the same OCR session up to twice, which retries only failed files and reuses completed ones; a review that still does not complete SHALL refuse without recording a verdict. No environment variable or hook option SHALL skip the review.

#### Scenario: The provider is unreachable

- **WHEN** the review cannot run because the provider fails or times out
- **THEN** the push is refused and the output carries `review NOT run` with the reason

#### Scenario: OCR is not installed

- **WHEN** the `ocr` command is missing
- **THEN** the push is refused with a message naming `mise install`

#### Scenario: A non-zero exit

- **WHEN** `ocr review` exits non-zero
- **THEN** the push is refused with the exit status and the provider's last line, and no verdict is recorded

#### Scenario: A partly failed review

- **WHEN** some of the review's subtasks fail and OCR reports failed files or a failed terminal state
- **THEN** the gate resumes the same session up to twice, and refuses with the failure counts and no verdict if it still does not complete

#### Scenario: No bypass

- **WHEN** `OCR_SKIP` is set in the environment
- **THEN** it has no effect and the review runs

## ADDED Requirements

### Requirement: Reviewed ranges have bounded default budgets

The gate SHALL review with OCR effort `medium` and a 45-minute per-round timeout by default, deriving the outer deadline from `timeout * effort rounds + 1` minutes. `OCR_GATE_EFFORT` and `OCR_GATE_TIMEOUT` SHALL override those values, and `OCR_GATE_MAX_TOKENS_BUDGET` SHALL pass a token budget when set.

#### Scenario: Default run

- **WHEN** no gate environment variable is set
- **THEN** OCR is invoked with `--effort medium` and `--timeout 45`

## REMOVED Requirements

### Requirement: Every commit gets one fixed review round

**Reason**: Commits are reviewed as one unpushed range, so a per-commit round and per-commit timeout no longer exist.

**Migration**: Use the single range review budget in the modified push-gate requirement; a timeout refuses the push and leaves the verdict unrecorded.
