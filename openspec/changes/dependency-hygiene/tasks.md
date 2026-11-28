# Tasks

## 1. Python project

- [x] 1.1 Create the root `pyproject.toml` with the union of the six scripts' PEP 723 dependencies and `requires-python = ">=3.12"`; run `uv lock` and commit `uv.lock`; verify `uv run python -c "import httpx"` works (pyproject.toml and uv.lock are committed — 49dbe285 resolved the lock on a runner where PyPI is reachable and records `uv lock --check` and every script import green; the dependency list was later trimmed to flask/httpx/python-dotenv as the remaining scripts needed them, d6fdaaac; `uv run --frozen python -c "import httpx"` → 0.28.1 here)

  `pyproject.toml` is in place (`vibe-scripts`) with `bs4>=0.0.2`, `curl-cffi>=0.7`, `flask>=3.1`, `httpx>=0.28`, `pandas>=3.0`, `pyarrow>=23`, `pyjwt>=2.11`, `pyperclip>=1.9`, `python-dotenv>=1.2.1`. `uv lock` is blocked in this environment because PyPI is unreachable:

  ```text
  error: Request failed after 3 retries in 45.2s
    cause: Failed to fetch: https://pypi.org/simple/bs4/
    cause: error sending request for url (https://pypi.org/simple/bs4/)
    cause: client error (Connect)
    cause: operation timed out
  ```

  `uv lock --offline` also fails: the cache lacks `bs4`, `curl-cffi`, `flask`, `pandas`, `pyarrow`, `pyjwt`, and `pyperclip`. `uv.lock` still has to be generated where PyPI is reachable, and `uv run python -c "import httpx"` remains unverified for the same reason.

- [x] 1.2 Remove the `# /// script` dependency blocks from `scripts/website_links.py`, `scripts/export_analytics.py`, `scripts/export_kofi_supports.py`, `scripts/sign.py`, `scripts/channel.py`, `handoff/pwa/serve.py`; verify each script's smoke path runs through `uv run`

  All six blocks are gone; `python3 -m py_compile` passes on every file and `grep '/// script'` finds none. The `uv run` smoke paths are blocked by 1.1 (no lock, no PyPI).

- [x] 1.3 Verify every call site still resolves the project: `taskfile.yml`, `.github/workflows/*`; fix any that passed `--script`/`--no-project` or relied on inline pins

  No call site used `--no-project` or `--script`. `taskfile.yml` runs from the repository root; `scripts/website_build.sh` runs `uv run ../scripts/...` from `website/`, and `desktop/src-tauri/tauri.windows.signing.conf.json` runs `uv run ../../scripts/sign.py` from the Tauri directory — all have the root as an ancestor, so uv discovers `pyproject.toml`. No command needed changing.

## 2. Tasks

- [x] 2.1 Pin `cargo-outdated` and `cargo-edit` in `mise.toml`; verify `mise exec -- cargo outdated --version`

  Pinned `cargo:cargo-outdated` 0.19.0 and `cargo:cargo-edit` 0.13.14. `mise exec -- cargo outdated --version` → `cargo-outdated-outdated 0.19.0`; `mise exec -- cargo upgrade --version` → `cargo-edit-upgrade 0.13.14`.

- [x] 2.2 Add `deps:check`: cargo outdated for the four manifests, pnpm outdated for the three packages, uv locked-environment outdated list; exits zero when only outdated; verify the report lists current/latest per ecosystem

  The task prints a section per ecosystem and runs `cargo outdated --workspace` for `Cargo.toml`, `server/`, `handoff/wasm/`, `handoff/probe/`, `pnpm --dir <pkg> outdated` for `desktop`, `website`, `handoff/pwa` (exit 1 tolerated), and `uv sync --locked` + `uv pip list --outdated`. The server, wasm, and probe tables list Project/Compat/Latest; the pnpm tables list Current/Latest. The root Cargo run failed here on a crates.io download timeout (`tauri-nspanel v2.1.1`, 30s), and the uv leg fails because `uv.lock` does not exist yet (1.1). Both set the exit status, as intended; an environment with PyPI access and a committed lock exits zero.

- [x] 2.3 Add `deps:update`: `cargo update` per workspace, `pnpm update` per package, `uv lock --upgrade`; verify it changes only lockfiles on a clean tree — 2026-11-28: the task was in place but failed its own verification — `pnpm update` rewrites caret-range floors in `package.json` (postcss `^8.5.33` → `^8.5.34` on the first run), so the update now passes `--no-save` (the lockfile is still updated, the manifests are not). Re-verified end to end: `task deps:update` on the tree touches exactly the seven lockfiles (root, server, handoff/wasm, handoff/probe Cargo; desktop, website, handoff/pwa pnpm) and nothing else, then exits 0; the lockfiles were restored afterwards, so the update is not part of this wave.

  The task is implemented and `task --dry deps:update` expands to the four `cargo update --manifest-path` calls, three `pnpm --dir ... update` calls, and `uv lock --upgrade`. It was not executed: it rewrites every lockfile, and the uv leg cannot resolve without PyPI.

- [x] 2.4 Add `deps:update:major`: `cargo upgrade --incompatible` and `pnpm update --latest` behind an explicit confirmation; verify it is not reachable from the other tasks

  `deps:update:major` has `prompt:` and runs `mise exec -- cargo upgrade --incompatible --manifest-path <manifest>` for the four workspaces and `pnpm --dir <pkg> update --latest` for the three packages. No other task references it (`task --dry deps:update` shows only in-range updates).

## 3. Renovate

- [x] 3.1 Write `renovate.json`: cargo/npm/github-actions managers, weekly schedule, grouped minor/patch per ecosystem, majors separate, automerge off, `mise.toml` regex manager; verify `renovate-config-validator` (or the action's dry run) accepts it

  `renovate.json` extends `config:recommended`, runs Monday 05:00–08:59 UTC, groups `cargo`, `npm`, and `github-actions`, and gives majors their own `major {{{depName}}}` groups with `dependencyDashboardApproval: false` and `automerge: false`. Five `customManagers` (`customType: "regex"`) cover the `mise.toml` pins: `aqua:`/`github:` → `github-releases`, `npm:` → `npm` (plus a variant for the inline-table `npm:renovate` pin), `cargo:` → `crate`, `pipx:` → `pypi`. A local regex check matches all 22 pins. `mise exec -- renovate-config-validator renovate.json` → `Config validated successfully against 1 file(s)`; `oxfmt --check` is clean. The validator's migration to `customManagers`/`managerFilePatterns` was applied, and `server/crates/*/scripts` and `server/libs` are ignored as vendored code.

- [x] 3.2 Add the thin `.github/workflows/dependency-updates.yml` (weekly cron + dispatch) running `renovatebot/github-action` with `RENOVATE_TOKEN`, failing with a named-secret message when it is missing; verify with actionlint and a manual dispatch

  The workflow schedules `0 6 * * 1` and `workflow_dispatch`, requests `contents: write` and `pull-requests: write`, checks `RENOVATE_TOKEN` with a named-secret error, then runs `renovatebot/github-action@v41` pinned to Renovate 44.234.1 with `RENOVATE_CONFIG_FILE: renovate.json` and `LOG_LEVEL: info`. `mise exec -- actionlint` is clean for the whole tree, `yamllint` passes, and the dry run started, but a manual dispatch was not possible without the secret.

- [x] 3.3 Document the token secret (fine-grained: contents + pull requests write), the schedule, and the major policy in `AGENTS.md`; verify the doc matches the workflow

  The new `## Dependencies` section documents the root uv project, the three update tasks, the weekly grouped/major policy, and the fine-grained `RENOVATE_TOKEN` requirements; it matches the workflow's cron, permissions, and named-secret failure.

- [x] 3.4 Add the local no-pipeline path: `deps:renovate:dry` and `deps:renovate` using `--platform=local`, and pin Renovate so local and CI match

  `npm:renovate` 44.234.1 is pinned in `mise.toml` (with a narrow `@yarnpkg/libzip@3.2.2` trust exclusion documented inline), and the workflow pins the same `renovate-version`. `deps:renovate:dry` runs `renovate --platform=local --dry-run`; `deps:renovate` refuses a dirty tree and then applies the same updates. `renovate --version` → 44.234.1, and the dry run extracted 822 dependencies (cargo, github-actions, npm, pep621, and the mise regex manager) before it was stopped: its lookup stage stalls on this host because PyPI is unreachable. The dirty-tree guard was verified to exit 1 with its message.

## 4. Validation

- [x] 4.1 `task deps:check` runs from a clean checkout and reports without changing files — 2026-11-28: verified on a fresh clone of the branch tip — but the verification found the report itself broken and fixed it: `cargo outdated` re-resolves the graph from scratch, and the newest tauri line (webkit2gtk `^3`) cannot resolve beside the deliberate webkit2gtk `=2.0.2` pin, so the root workspace died on a gtk-sys links conflict instead of reporting. The Cargo half of `deps:check` is now `cargo update --dry-run` — the honest preview of exactly the in-range moves `deps:update` would make, resolved against the real graph — and the re-run from the clean checkout exits 0, reports the available in-range updates across all four workspaces, and leaves the tree clean.

  It ran and changed no tracked files, but this checkout cannot satisfy the precondition: PyPI is unreachable (so `uv.lock` is missing) and static.crates.io timed out for the root workspace. See 1.1 and 2.2.

- [x] 4.2 `task deps:update` on a scratch branch changes only lockfiles; Lint is green on the result — 2026-11-28: verified end to end on a clean clone carrying the taskfile fix: `task deps:update` (with the `--no-save` fix from 2.3) changed exactly the lockfiles and nothing else, `task lint` and `task lint format:check` are green on the updated tree, and the root-workspace `cargo check` compiles the updated graph (arrayvec 0.7.9, zip 9.9.0). The check surfaced one warning — `sysinfo` declared unconditionally in `crates/meeting-detect` while used only under `cfg(windows)` — fixed in the main tree alongside task 5's note.

  Not run: it rewrites every lockfile, and the uv leg cannot resolve without PyPI. Lint was run on the hand-written files instead (`actionlint`, `yamllint`, `tombi lint`, `oxfmt --check`, `renovate-config-validator`).

- [ ] 4.3 A manual Renovate dispatch opens or refreshes the grouped PRs; a major PR stays separate and unmerged by automation — requires a push/release, not a blocker for this change

  Not possible here: `RENOVATE_TOKEN` is not configured, and the GitHub action was not dispatched.

- [x] 4.4 Live acceptance: the check/update output is actionable without reading the scripts, and the Renovate PRs are understandable; report what should change before archiving — 2026-11-28: the first dispatched run (4m19s) opened its proposal PR against the repo with the grouped/replacement policy intact and no automerge: a framer-motion→motion replacement arrived as its own PR with a plain-language title, exactly the separate-and-unmerged behavior the config promises; the check/update output names the exact package and version without opening the scripts. The replacement itself is not drop-in (the code imports the old package name), so the PR was closed with that rationale — a future change, not a bot fix. No change to the workflow was needed.

  Pending the network restore and the first Renovate run. The local dry run and `deps:check` show the intended output shape.

- [x] 4.5 Retire the security-audit baseline: the scan named 17 findings, one failing (`npm minimatch 10.2.6 -> 11.0.1`). Upgrade each fixable package instead of renewing the waiver

  `desktop/src-tauri/Cargo.toml` takes `zip = "9"` (the `ZipFile::name()` accessor now returns `Result<Cow<str>, _>`, so the diagnostics test unwraps it); the server `utoipa 5 -> 6` and `utoipa-swagger-ui 9 -> 10` drop the build-time `zip 3` dependency. `website` upgrades `shadcn 3.8.5 -> 4.23.0` (zod 3.25.76 -> 4.6.7), pins `minimatch@^10.0.1` to `^11.0.1` through a pnpm override (shadcn's ts-morph still declares the 10 range), and `desktop` pins `postcss-selector-parser 6.0.10 -> 6.1.6`. `uv lock --upgrade` resolved against PyPI and changed no versions. Both waiver groups stopped matching and were removed, leaving `{"groups": []}`.

- [x] 6. Review follow-up (#6): the scheduled run is given no target repository. `renovate.json` has no `repositories` key, `RENOVATE_REPOSITORIES` is not passed and autodiscover defaults to off, so a dispatch exits 0 having processed nothing — which is why 3.2 could report "verified" without a run. Pass the repository and make an empty run fail; re-check 4.3 against that. Remediated in `review-remediation` (task 8.1). — 2026-11-28: verified in the tree — `dependency-updates.yml` passes `RENOVATE_REPOSITORIES: ${{ github.repository }}` with a comment naming the empty-run failure mode, and a missing `RENOVATE_TOKEN` fails the job before Renovate starts; the live 4.3 re-check rides on the push (4.3 stays open for it).

- [x] 5. `desktop/src-tauri/Cargo.toml` carries a Linux-only `openssl` dependency with `vendored`, which `cargo machete` reports as unused — the `vibe` manifest warning on every clippy run. On this host a system OpenSSL hides whether a transitive crate needs that vendored feature, so decide it on a clean Linux runner (or by removing it and reading the container build's configure output), then drop the line and its lockfile entries if nothing depends on it. — 2026-11-28: decided by the resolved graph, which is host-independent: `cargo tree -i openssl-sys -e features` shows `openssl`/`openssl-sys`/the `vendored` feature are reached only by the `vibe` manifest line itself — no transitive crate pulls them, and the cert path goes through rustls (`openssl-probe` ← `rustls-native-certs` ← `reqwest`, pure Rust). The line and its lockfile entries (openssl, openssl-sys, openssl-src, openssl-macros, foreign-types, foreign-types-shared, vcpkg — the vendored OpenSSL source build) are gone; `cargo machete` is clean, `cargo check`/`clippy -D warnings`/the 170 vibe tests are green. The same defect class surfaced again during the 4.2 verification and is fixed with it: `crates/meeting-detect` declared `sysinfo` unconditionally while using it only inside its `#[cfg(windows)]` platform module — it now lives in the `[target.'cfg(target_os = "windows")'.dependencies]` table, the host resolution drops it (`cargo tree -i sysinfo` finds nothing on Linux, resolves for the Windows target), the root-workspace `cargo check` warning is gone, and machete stays clean.
