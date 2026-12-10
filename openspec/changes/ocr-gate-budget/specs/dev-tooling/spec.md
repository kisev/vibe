# Spec Delta

## MODIFIED Requirements

### Requirement: The review budget grows with the range

The time budget of one review round SHALL be thirty minutes for ranges up to five commits and two more minutes per commit past the first five, capped at sixty minutes. A range over the cap SHALL be refused before OCR with actionable split guidance. A review that does not complete within its budget SHALL refuse the push as a timeout.

#### Scenario: A long unpushed range

- **WHEN** a range holds twenty commits
- **THEN** each review round is budgeted sixty minutes, and the range is reviewed within that budget

#### Scenario: A short range

- **WHEN** a range holds up to five commits
- **THEN** each review round is budgeted thirty minutes

#### Scenario: A review that outgrows its budget

- **WHEN** the review does not complete within the budget calculated for its range
- **THEN** the push is refused with `review NOT run` naming the timeout

#### Scenario: A range exceeds the per-round cap

- **WHEN** a range holds more than twenty commits
- **THEN** the push is refused before OCR and the output instructs the contributor to split the push into smaller stages

### Requirement: The review gate runs before a push

After `task verify`, the pre-push hook SHALL review every commit on local branches, tags or `HEAD` not present on remote-tracking refs, one range per ref against the closest remote. It SHALL block critical/medium/high findings, print and allow lows, and cache only complete verdicts by range and settings. With no unpushed commits it SHALL pass before OCR; without a merge-base it SHALL review local roots and descendants or refuse.

#### Scenario: Everything that was not pushed

- **WHEN** `HEAD` holds three commits no remote ref contains
- **THEN** the review sees exactly those three commits' changes as one range, and nothing from a commit already on a remote branch

#### Scenario: Another branch holds unpushed commits

- **WHEN** a local branch other than the current one holds commits no remote ref contains
- **THEN** those commits are reviewed too, as their own range, and a finding in them refuses the push

#### Scenario: Two branches share their commits

- **WHEN** two local branches share unpushed commits and one adds its own
- **THEN** the shared commits are reviewed once, and the second branch's range covers only its own commits

#### Scenario: Review ranges are announced

- **WHEN** a push contains one or more review ranges
- **THEN** the gate prints the planned range count and each range with its commit count and timeout before starting OCR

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

- **WHEN** a push is retried after `task verify` failed on the same commits
- **THEN** the cached verdicts are used and no second review runs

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
