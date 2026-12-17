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
- **THEN** the push is refused
- **AND** the output carries `review NOT run` with the reason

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

### Requirement: Reviewed ranges have bounded default budgets

The gate SHALL review with OCR effort `medium` and a 45-minute per-round timeout by default, deriving the outer deadline from `timeout * effort rounds + 1` minutes. `OCR_GATE_EFFORT` and `OCR_GATE_TIMEOUT` SHALL override those values, and `OCR_GATE_MAX_TOKENS_BUDGET` SHALL pass a token budget when set.

#### Scenario: Default run

- **WHEN** no gate environment variable is set
- **THEN** OCR is invoked with `--effort medium` and `--timeout 45`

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
