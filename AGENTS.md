# Claude Development Notes

## Tooling

- Tasks: `task` — see `task --list`; toolchain pins in `mise.toml`, git gates via `task hooks`
- Upstream: `task upstream:fetch` (branches only); tags under `refs/upstream-tags/*` via `task upstream:tags` — see `docs/how-to/sync-upstream.md`
- JS: `pnpm` only; Python: `uv` standalone scripts (`uv run`)

## Dependencies

Python dependencies live in the root uv project (`pyproject.toml` + `uv.lock`), not in per-script PEP 723 blocks; `uv run` resolves them from anywhere in the tree.

pnpm 12 reads every package's settings from its own `pnpm-workspace.yaml`, and writes that file itself: it appends `minimumReleaseAgeExclude` entries for versions younger than its built-in release-age floor and rewrites them in its two-space style — leave those lines and the formatting to pnpm. The `packageManager` pin travels in every `package.json` and moves in one piece when pnpm is bumped.

- `task deps:check` — report outdated Cargo, pnpm and Python packages (read-only)
- `task deps:update` — update within declared ranges; majors stay put
- `task deps:update:major` — explicit, prompted major upgrades; review the diff

Two Renovate paths share `renovate.json`: `task deps:renovate:dry` previews what Renovate would change, and `task deps:renovate` applies it to a clean working tree (no token, no PRs) — review and commit the diff like any other change. CI runs the weekly `.github/workflows/dependency-updates.yml`: one grouped PR per ecosystem, majors separate, no automerge. The workflow needs a fine-grained `RENOVATE_TOKEN` repository secret with contents and pull requests write access; it fails with a named-secret message when it is missing.

## Security

`task security` is the nightly gate. `security:deps` audits every lockfile — the root, `server/`, `handoff/wasm` and `handoff/probe` Cargo locks; the `desktop`, `website` and `handoff/pwa` pnpm locks; and the uv project — and fails on any medium-or-higher advisory that has a fixed version, naming the upgrade target. `security:deps:report` prints every finding, including the unfixed and low-severity ones, and never fails. `security:secrets` scans the full git history with gitleaks and the tree with trivy, using the same configs as pre-commit. `task security:deny` runs cargo-deny (licenses, bans, sources) over every Cargo workspace and is part of `task verify`; advisories belong to cargo-audit only, so the two tools cannot disagree.

Findings that predate the policy are reviewed in `scripts/security_waivers.json` as `<ecosystem>|<package>|<installed version>|<advisory>` matches. Every group carries a reason and an `expires` date; an expired group is ignored and the finding fails again. Upgrading the package retires the match by itself, because the installed version is part of it. Never add a match without a reason and an expiry.

`.github/workflows/security.yml` runs `mise exec -- task security` daily, on `workflow_dispatch`, and on a `main` push that touches a lockfile or the scan itself.

## Validation

`task verify` is the gate: the lint matrix, `format:check`, rustfmt over the root workspace, clippy over the desktop/CLI workspace and the server, the dependency gates, the unit suites and the browser E2E suite — everything a push or pull request triggers that can run locally. Nothing is pushed, and no `dev.<n>` or release tag is created, before it is green on that revision; the pre-push hook runs the same command. CI is the backstop, never the first check.

Push review discipline: OCR reviews unpushed ranges once as a whole in the pre-push hook (`task review:push`), never per commit; the pre-push hook runs `task verify` first. Reviewed commits are immutable — close findings with new commits on top, never by amending or rebasing. Verdicts are recorded per branch in the shared git directory; do not add per-finding waiver or suppression tables.

Plan validation scripts: `plans/<name>/<name>_001.py` (+ `.md`), standalone `uv` scripts.

## Skills

Custom skills live in `.claude/skills/<name>/SKILL.md`.

## Execution Mindset

Agent mode: parallel moves, instant iteration, speed by default. Split heavy work until obvious. Estimate by output size — 300 lines = minutes. Correct over easy: rework is slower than doing it right once. Plan resolved → execute, don't re-analyze.

## OpenSpec first

Practically everything goes through an OpenSpec change: if a request does not map to an existing `openspec/changes/<name>/`, create or update one before touching code. Proposal, spec delta, design, and tasks come first; implementation follows the tasks. The only exceptions are a production hotfix, a typo, or a pure translation refresh — and even those leave a note in the nearest change or a new one the same day. Never build a feature, a refactor of behavior, or a CI/process change "outside openspec".

Complete is not done. A change with every task checked goes through `openspec verify` (the verify-change skill) next, and **every finding and recommendation is fixed — not deferred, not argued away**; a clean re-verify gates `openspec archive`. A task left unchecked as "left over" or "follow-up" keeps the change in progress — it is not debt that becomes acceptable at archive time.

A delta that introduces a new capability carries a `## Purpose` section. `openspec archive` seeds the new main spec from it and otherwise writes `TBD … Update Purpose after archive`, which is how three archived changes left a placeholder behind; `openspec validate` does not catch it, so the delta is the only place to get it right.

## Thin workflows, thick tasks

GitHub workflows are thin: checkout, toolchain setup, and a call to a `task` target. All logic — version computation, release bodies, cleanup rules, manifest generation, guards, retries — lives in `taskfile.yml` tasks or standalone scripts under `scripts/`. A YAML file holds `run: task <name>` and env/inputs, nothing else. If a step grows past a couple of lines of shell or jq, it becomes a task before it lands.

## Release discipline

A tag publishes a release — it is never a validation vehicle, for the app and for the server alike. The gate is the same sentence in both cases: **the whole pipeline must already have finished green on that exact commit before the tag exists.** Concretely: dispatch every workflow that can run without the tag (`lint.yml` for a dev revision, `server-test.yml` and the local packaging task for a server revision), wait for success, and only then create and push the tag. Never tag "to see if it builds", never tag a commit whose CI is still running, and never treat a tag push as the first place a packaging step gets exercised.

A dev revision is validated in place with `gh workflow run lint.yml --ref dev` (server clippy + desktop cargo check + tests), so no throwaway commit on `main` is needed; a `main` push still triggers Lint for what must live on the release line.

Dev builds live on the `dev` branch: `main` carries the release line and advances only through a release pull request from `dev` (version bump and notes included) — never `git push origin dev:main`, however tempting a "sync" looks; and every `dev.<n>` tag is cut on `dev` only — `task dev:tag` refuses off `dev`, and the Dev Build workflow fails a tag whose commit is not contained in `dev`.

Dev builds are tag-only: a push to `dev` builds nothing, and a `dev.<n>` tag (or an explicit dispatch on `dev`) is the only trigger. Never rerun a whole dev matrix to "check" something — that is five platform builds and a website deploy.

Cleanup is bounded retention, not a one-release sweep: the newest **5** dev releases always stay, anything created in the last **24 hours** stays, and only releases created before the running build started are considered at all. So a late-healed older run can never delete a release a newer build is filling. Tags are never deleted — they are the history.

## Working in parallel

Split large work across ~4–5 subagents, one disjoint module-group each — no shared files; only the coordinator touches shared/root config. Fix contracts (interfaces, design docs) up front. Throughput is per-agent (~100 tok/s, no global limit), so N agents ≈ N× speed — delegate bulk implementation to strong subagents (e.g. Opus 5 for correctness-sensitive code); keep the main loop for planning, contracts, and integration.

One checkout belongs to one session. A second session working in the same working tree moves branches and the index under the first one's feet — a merge was undone and a commit landed on the wrong base that way. Give the second session its own `git worktree`; parallel agents that only edit disjoint files can stay in one tree, but the coordinator alone stages and commits.

## ETA rule

Quote minutes, never days: single tasks 1–10 min, multi-agent work tens of minutes.

```
minutes ≈ (LOC × 40) / (6000 × N_agents) + ~2 min per stage
```

## File size

700 lines max. On hitting it, ask before splitting.

Split by responsibility into halves — find where the file does two jobs and move one out whole. Not a line-count cut, not a `utils` skim. Keep the public API where callers expect it; move tests with their code.
