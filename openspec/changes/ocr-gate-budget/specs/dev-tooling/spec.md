# Spec Delta

## MODIFIED Requirements

### Requirement: Every commit gets one fixed review round, and a push is bounded

The time budget of one review round SHALL be thirty minutes per commit, whatever the range holds, because a commit is what a review covers. A push that leaves more than twenty commits without a cached verdict, counted across every range it carries, SHALL be refused before OCR with actionable split guidance: cached commits cost nothing, so the bound is on the work the push buys, and the remedy is to push a first stage explicitly and the rest afterwards. A review that does not complete within its budget SHALL refuse the push as a timeout.

#### Scenario: A long unpushed range

- **WHEN** a range holds twenty commits
- **THEN** each commit's review is budgeted thirty minutes, the report names the worst-case allowance for the range, and only the commits without a verdict count against the stage cap

#### Scenario: A short range

- **WHEN** a range holds up to five commits
- **THEN** each commit's review is budgeted thirty minutes

#### Scenario: A review that outgrows its budget

- **WHEN** a commit's review does not complete within its budget
- **THEN** the push is refused with `review NOT run` naming the timeout

#### Scenario: A push exceeds the stage cap

- **WHEN** a push leaves more than twenty commits that have no cached verdict, over all its ranges
- **THEN** the push is refused before OCR and the output instructs the contributor to push a first stage of at most twenty commits explicitly and the rest afterwards

### Requirement: The review gate runs before a push

After `task verify`, the pre-push hook SHALL review every commit on local branches, tags or `HEAD` not present on remote-tracking refs, one range per ref against the closest remote, and each commit of a range individually. A complete verdict SHALL be cached by the patch-id of the commit's own diff plus the review settings, so a rebase, amend or fix of one commit never re-reviews its neighbours; a covered commit is never reviewed twice, and a cached blocking finding refuses the push exactly like a fresh one. A review that does not complete SHALL refuse without caching. A merge commit has no diff of its own and SHALL be skipped with a report line. With no unpushed commits the gate SHALL pass before OCR; without a merge-base it SHALL review local roots and descendants or refuse. A blocking finding SHALL NOT refuse the push when a later commit of the same range changes the place it points at — the same file with overlapping line ranges; a finding whose place cannot be established SHALL stay blocking.

#### Scenario: Everything that was not pushed

- **WHEN** `HEAD` holds three commits no remote ref contains
- **THEN** each of those three commits is reviewed on its own, and nothing from a commit already on a remote branch

#### Scenario: Another branch holds unpushed commits

- **WHEN** a local branch other than the current one holds commits no remote ref contains
- **THEN** those commits are reviewed too, as their own range, and a finding in them refuses the push

#### Scenario: Two branches share their commits

- **WHEN** two local branches share unpushed commits and one adds its own
- **THEN** the shared commits are reviewed once, and the second branch's range covers only its own commits

#### Scenario: Review ranges are announced

- **WHEN** a push contains one or more review ranges
- **THEN** the gate prints the planned range count and each range with its commit count before starting OCR

#### Scenario: The per-range coverage report

- **WHEN** a range is walked
- **THEN** the gate prints how many of its commits came from the cache, how many are reviewed fresh, how many merge commits were skipped, and after the reviews the total minutes spent

#### Scenario: A medium finding

- **WHEN** the review reports a `medium` finding in any unpushed range
- **THEN** the push is refused, and the finding's path, line, severity and message are printed

#### Scenario: Only low findings

- **WHEN** the review reports only `low` findings
- **THEN** each is printed, the push proceeds, and the verdict line says how many were low

#### Scenario: Nothing new to review

- **WHEN** every local commit is already on a remote branch
- **THEN** the push proceeds with `nothing to review` even if OCR is unavailable

#### Scenario: No remote-tracking refs are available

- **WHEN** a local root commit has no remote-tracking ref to compare against
- **THEN** the gate reviews that root commit and its descendants; if it cannot construct that review, it refuses with an actionable reason

#### Scenario: A local ref has no merge-base with a remote

- **WHEN** an unpushed local ref has unrelated history from every remote-tracking ref
- **THEN** the gate reviews the local root commit(s) and descendant range, or refuses if that coverage cannot be formed

#### Scenario: A retried push

- **WHEN** a push is retried on commits whose verdicts are cached
- **THEN** the cached verdicts are used and no second review runs

#### Scenario: A fix re-reviews only its own commit

- **WHEN** one commit of a reviewed range is amended or replaced while its neighbours keep their diffs
- **THEN** only that commit is reviewed again; the neighbours are answered from the cache

#### Scenario: A rebase keeps every verdict

- **WHEN** reviewed commits are replayed onto a new base without their diffs changing
- **THEN** all their verdicts come from the cache and no review runs

#### Scenario: A cached blocking verdict

- **WHEN** a cached verdict holds a blocking finding
- **THEN** the push is refused with that finding printed, without running a new review

#### Scenario: A merge commit in the range

- **WHEN** the range contains a merge commit
- **THEN** the merge itself is not reviewed, and the report says how many merge commits were skipped

#### Scenario: A later commit fixes the same place

- **WHEN** a blocking finding points at lines a later commit of the same range changes
- **THEN** the finding is printed as suppressed by that commit and does not refuse the push

#### Scenario: A later commit touches a different file

- **WHEN** a blocking finding's file is untouched by every later commit of the range
- **THEN** the finding still refuses the push

#### Scenario: A later commit touches the same file elsewhere

- **WHEN** a later commit changes the same file but not the finding's lines
- **THEN** the finding still refuses the push

#### Scenario: A waiver names a finding a later commit closed elsewhere

- **WHEN** a blocking finding matches a committed waiver's path and normalised text prefix
- **THEN** the finding is printed with the commit that closed it, counts as waived in the report, and does not refuse the push

#### Scenario: A waiver that does not describe the finding

- **WHEN** a blocking finding differs from every waiver in path or in text
- **THEN** the finding still refuses the push

#### Scenario: An expired waiver

- **WHEN** a waiver's `expires` date has passed
- **THEN** the waiver is ignored and the finding refuses the push again

#### Scenario: A waiver file that cannot be used

- **WHEN** `scripts/ocr_waivers.json` is not valid JSON or a record lacks a field
- **THEN** the push is refused rather than waiving anything

#### Scenario: Several commits need a review

- **WHEN** more than one commit of the push has no cached verdict
- **THEN** three reviews run at once, each in its own temporary directory and OCR session, the report names how many run in parallel and how many came from cache, and a commit that must be reviewed again holds no other review back

#### Scenario: A finding with no established place

- **WHEN** a blocking finding carries no usable line range
- **THEN** it is never suppressed and still refuses the push

#### Scenario: The fixing commit's own finding

- **WHEN** the later commit that changes the place is itself reported a blocking finding
- **THEN** that finding refuses the push: suppression covers earlier work, not the new commit's own verdict

### Requirement: Every member declares its lints table

Every server workspace member SHALL declare a `[lints]` table. Fork-owned crates in the strict clippy target SHALL inherit `[workspace.lints]`; an upstream-owned member intentionally outside that target SHALL declare an explicit empty opt-out listed in the lint test. The workspace SHALL deny `missing_lints_inheritance`, and `task scripts:test` SHALL reject an unlisted or missing table; CI SHALL run that test.

#### Scenario: A member forgets its lints table

- **WHEN** a crate joins a workspace that defines lints without declaring a `[lints]` table
- **THEN** `task scripts:test` fails naming the crate and the two-line fix, instead of cargo printing a warning into a green build

#### Scenario: A vendored member explicitly opts out

- **WHEN** an upstream-owned crate is intentionally excluded from the fork's strict clippy target
- **THEN** its manifest has an empty `[lints]` table, the opt-out is listed in the lint test, and upstream-sync guidance says to preserve that fork delta

#### Scenario: A build of a dormant member

- **WHEN** a crate that is not in the clippy selection is built on its own
- **THEN** cargo prints no `missing_lints_inheritance` warning for any member of the workspace
