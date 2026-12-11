# dev-tooling Specification

## Purpose

One development-tooling contract for the fork: a single task facade over three toolchains, local git-hook gates, a pinned lint/format matrix shared with the user's other projects, and Rust lint gates beyond rustfmt defaults.

## Requirements

### Requirement: One task facade

The repository SHALL expose every developer command through the root Taskfile, so `task --list` is the complete entry surface, each target delegating to the underlying pnpm/uv/cargo/script invocation rather than duplicating logic.

No second task runner SHALL exist in the repository: a `chorefile`, a `*.chore` file, or a workflow step that installs another task runner is a defect.

#### Scenario: Discovering commands

- **WHEN** a contributor runs `task --list`
- **THEN** every script a contributor needs is listed with its group, and no project script is reachable only by remembering the underlying pnpm/uv/cargo incantation

#### Scenario: Delegation, not duplication

- **WHEN** a task wraps an existing package script or a helper under `scripts/`
- **THEN** the task invokes that script, so a change to the script needs no task edit

#### Scenario: One runner

- **WHEN** a workflow or a document tells someone how to build, test or release
- **THEN** it names a `task` target, and no `chore` command, `chorefile`, `*.chore` file or `getchore/setup-chore` step remains in the tree

#### Scenario: Local package manager

- **WHEN** the Linux build dependencies are installed on a host that is not Debian-based
- **THEN** the task uses that host's package manager instead of failing on `apt-get`

### Requirement: Local gates via git hooks

The repository SHALL install lefthook hooks once per checkout (`task hooks`) with three gates: pre-commit runs file-scoped checks in parallel over the staged set; pre-push runs `task verify`, the local mirror of the CI gate set, and then the review gate over every unpushed commit; commit-msg enforces the commit message convention.

#### Scenario: Fast pre-commit

- **WHEN** a commit stages a handful of files
- **THEN** the lint and format commands run in parallel over only the matching staged files and complete in seconds, independently of the review stage

#### Scenario: Broken formatting blocked

- **WHEN** a staged file fails its format check, including a style sheet or an HTML page
- **THEN** the commit is rejected with the tool's own diff or message

#### Scenario: Pre-push tests

- **WHEN** a push happens
- **THEN** `task verify` runs first and a failure blocks the push

#### Scenario: Conventional messages

- **WHEN** a commit message violates the configured convention
- **THEN** the commit is rejected and the rule that failed is named

### Requirement: Pinned toolchain

Every lint/format tool SHALL be pinned by exact version in `mise.toml` and resolved through `mise exec`, so local checks and CI run identical tool versions without global installs.

#### Scenario: Fresh checkout

- **WHEN** a contributor runs `mise install && task hooks`
- **THEN** every gate runs with the pinned versions and no tool is required globally

### Requirement: Lint and format matrix

Each file type SHALL have exactly one linter and at most one formatter, following the user's shared stack: yaml → yamllint; toml → tombi; markdown → markdownlint-cli2 (rules) + mdformat (format); json/jsonc → oxfmt; js/ts → oxlint; md/json/css → prettier; shell → shellcheck + shfmt; editorconfig → editorconfig-checker; secrets → gitleaks (staged and full-tree) + trivy; GitHub workflows → actionlint. Generated trees are excluded explicitly.

#### Scenario: Whole-tree check

- **WHEN** `task lint` runs on a clean tree
- **THEN** it passes, and introducing a violation in any covered file type fails the matching check

#### Scenario: Generated files exempt

- **WHEN** a check runs over generated output (paraglide, catalogs, generated docs)
- **THEN** those paths are excluded rather than reformatted

### Requirement: Elevated Rust gates

The server Rust workspace SHALL carry lint gates beyond rustfmt defaults: a curated `[workspace.lints.clippy]` set (including `unwrap_used`, `expect_used`, `undocumented_unsafe_blocks`) enforced with `-D warnings`, a `cargo-deny` configuration covering licenses, advisories, and duplicate versions, and `cargo-machete` for unused dependencies. The desktop workspace keeps its existing CI gate until its unwrap/expect cleanup lands; elevating it is a separate follow-up change.

#### Scenario: Workspace lints apply everywhere

- **WHEN** clippy runs on any crate in the server workspace
- **THEN** the curated set applies through the workspace inheritance and warnings fail the run

#### Scenario: License gate

- **WHEN** a new dependency introduces a license outside the allowlist
- **THEN** `cargo-deny check` fails and names the crate and license

#### Scenario: Advisories and duplicates

- **WHEN** a dependency has a published advisory or pulls a banned duplicate
- **THEN** `cargo-deny check` fails with the advisory or duplicate listed

#### Scenario: Dead dependency

- **WHEN** a crate lists a dependency nothing references
- **THEN** `cargo-machete` names it

### Requirement: CI runs the same gates

CI SHALL run the same lint and format tasks the hooks run, so a gate that passes locally passes in CI and vice versa, without a second definition of the checks.

#### Scenario: One definition

- **WHEN** the lint matrix changes
- **THEN** CI behavior changes with it, because CI invokes the tasks rather than re-stating the commands

### Requirement: One command mirrors the CI gate set

`task verify` SHALL run every deterministic, locally-runnable gate a push or pull request triggers: the lint matrix, formatting and both clippy gates, the server dependency gates, the unit suites, the site build, and the browser E2E suite. A green run SHALL mean every local-capable CI job is expected to pass on that revision. The transcribe spike stays CI-only: it downloads a model, runs an inference, and needs the Vulkan SDK on two platforms.

#### Scenario: A warning in the desktop workspace

- **WHEN** the desktop Rust code has a clippy warning that CI treats as an error
- **THEN** `task verify` fails locally, before any push

#### Scenario: An unformatted page

- **WHEN** an HTML or CSS file does not match the formatter
- **THEN** `task verify` fails locally at the same step CI runs

#### Scenario: A broken E2E start

- **WHEN** the browser suite cannot start its web server
- **THEN** `task verify` reports it locally with the server's own output

#### Scenario: Tagging

- **WHEN** a `dev.<n>` or release tag is about to be created
- **THEN** the tag is only created on a revision where `task verify` was green

### Requirement: Sidecars come from the task facade

The desktop app's sidecars — `vibe-server` and `ffmpeg` for the target triple — SHALL be fetched by `task setup [triple]`, and a locally built server SHALL be staged by `task server:build [triple]`. Both SHALL be callable from CI and from a workstation with the same arguments.

#### Scenario: A release build needs its sidecars

- **WHEN** the release workflow builds a target
- **THEN** it runs `task setup <triple>` and gets `vibe-server-<triple>` and, outside Linux, `ffmpeg-<triple>` in `desktop/src-tauri/binaries`

#### Scenario: Iterating on the engine

- **WHEN** a contributor runs `task server:build <triple>`
- **THEN** the server is built from `server/` and staged under the same sidecar name `task setup` would have produced

#### Scenario: Sidecars already in place

- **WHEN** the sidecar files for the requested triple exist
- **THEN** `task setup` leaves them alone and reports that they are in place

### Requirement: A Windows installer is built locally from the WSL checkout

`task app:build:windows` SHALL sync the working tree to the Windows checkout named by `VIBE_WIN_CHECKOUT` (default: `<Windows home>\vibe-build`, derived from the Windows profile's `%USERPROFILE%`, never a hardcoded user name) and run `pnpm exec tauri build --config local-build.json --bundles nsis` on the Windows host through `powershell.exe`. It SHALL stamp the build `1.0.0-local.<YYYYMMDD>.<sha>` and SHALL publish nothing: no tag, no release, no artifact upload, no signature.

#### Scenario: A fresh local build

- **WHEN** `task app:build:windows` runs on the WSL workstation
- **THEN** the tree is synced to the checkout, dependencies are installed there, and an NSIS `.exe` appears under the checkout's `target/release/bundle/nsis/`

#### Scenario: A configured checkout path

- **WHEN** `VIBE_WIN_CHECKOUT` names a different Windows directory
- **THEN** the build uses that directory and leaves the default one alone

#### Scenario: Verified before building

- **WHEN** `task app:build:windows:verified` runs
- **THEN** `task verify` runs first and a failure stops the build

#### Scenario: Nothing is published

- **WHEN** a local build finishes
- **THEN** no git tag, release or uploaded asset exists for it

### Requirement: A local build never joins an update channel

The updater SHALL report no available update when the running version contains `-local`, so a locally built app cannot be replaced by a release or dev build.

#### Scenario: Checking from a local build

- **WHEN** `update_check` runs inside a `1.0.0-local.…` build
- **THEN** it returns no update and contacts no channel manifest

### Requirement: The local gate and CI call the same targets

Every CI step that corresponds to a task target SHALL call that target, and `task verify` SHALL run every deterministic, locally-runnable job a push or pull request triggers. The transcribe spike stays CI-only: it downloads a model, runs a real inference, and installs the Vulkan SDK on a two-platform matrix, so it is not a deterministic local gate.

#### Scenario: Rust formatting in CI

- **WHEN** the lint workflows check formatting or clippy
- **THEN** they run `task rust:fmt-check` / `task rust:clippy`, not a raw cargo command

#### Scenario: A site change breaks the build

- **WHEN** the website build or the site tests would fail
- **THEN** `task verify` fails locally before the push

#### Scenario: The E2E suite's inputs change

- **WHEN** a translation catalog, `scripts/ci/e2e.sh` or `taskfile.yml` changes
- **THEN** the E2E workflow runs

### Requirement: The review gate runs before a push

After `task verify`, the pre-push hook SHALL review every commit on local branches, tags or `HEAD` not present on remote-tracking refs, one range per ref against the closest remote, and each commit of a range individually. A complete verdict SHALL be cached by the patch-id of the commit's own diff plus the review settings, so a rebase, amend or fix of one commit never re-reviews its neighbours; a covered commit is never reviewed twice, and a cached blocking finding refuses the push exactly like a fresh one. A review that does not complete SHALL refuse without caching. A merge commit has no diff of its own and SHALL be skipped with a report line. With no unpushed commits the gate SHALL pass before OCR; without a merge-base it SHALL review local roots and descendants or refuse. A blocking finding SHALL NOT refuse the push when a later commit of the same range changes the place it points at — the same file with overlapping line ranges; a finding whose place cannot be established SHALL stay blocking.

#### Scenario: A medium finding

- **WHEN** the review reports a `medium` finding in any unpushed range
- **THEN** the push is refused, and the finding's path, line, severity and message are printed

#### Scenario: Only low findings

- **WHEN** the review reports only `low` findings
- **THEN** each is printed, the push proceeds, and the verdict line says how many were low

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

#### Scenario: Nothing new to review

- **WHEN** every local commit is already on a remote branch, or a range holds no file OCR reviews
- **THEN** the push proceeds before requiring OCR and the output says there was nothing to review, which is not a skip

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

### Requirement: A review that did not run blocks the push

Any failure to complete the review SHALL refuse the push — OCR missing, provider unreachable, timeout, non-zero exit, failed status, no comment list, every tool call failed, a partly failed run — and the output SHALL say the review did not run and why, never a clean verdict. A partly failed run SHALL be reviewed again before the push is refused; only a run that completes counts. No environment variable or hook option SHALL skip the review.

#### Scenario: The provider is unreachable

- **WHEN** the review cannot run because the provider fails or times out
- **THEN** the push is refused
- **AND** the output carries `review NOT run` with the reason

#### Scenario: OCR is not installed

- **WHEN** the `ocr` command is missing
- **THEN** the push is refused with a message naming `mise install`

#### Scenario: A non-zero exit with a written result

- **WHEN** `ocr review` exits non-zero yet wrote a parsable result
- **THEN** the push is refused with the exit status and the provider's last line, and nothing is cached

#### Scenario: A partly failed review

- **WHEN** some of the review's subtasks fail
- **THEN** the range is reviewed again, up to twice, and the push is still refused when a run does not complete, with the findings obtained printed

#### Scenario: No bypass

- **WHEN** `OCR_SKIP` is set in the environment
- **THEN** it has no effect and the review runs

### Requirement: Every member declares its lints table

In a workspace that defines lints, every member SHALL declare a `[lints]` table. Fork-owned crates in the strict clippy target SHALL inherit `[workspace.lints]`; an upstream-owned member intentionally outside that target SHALL declare an explicit empty opt-out listed in the lint test. The workspace SHALL deny `missing_lints_inheritance`, and `task scripts:test` SHALL reject an unlisted or missing table; CI SHALL run that test.

#### Scenario: A member forgets its lints table

- **WHEN** a crate joins a workspace that defines lints without declaring a `[lints]` table
- **THEN** `task scripts:test` fails naming the crate and the two-line fix, instead of cargo printing a warning into a green build

#### Scenario: A build of a dormant member

- **WHEN** a crate that is not in the clippy selection is built on its own
- **THEN** cargo prints no `missing_lints_inheritance` warning for any member of the workspace

#### Scenario: A vendored member explicitly opts out

- **WHEN** an upstream-owned crate is intentionally excluded from the fork's strict clippy target
- **THEN** its manifest has an empty `[lints]` table, the opt-out is listed in the lint test, and upstream-sync guidance says to preserve that fork delta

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
