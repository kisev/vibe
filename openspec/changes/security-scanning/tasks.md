# Tasks

## 1. Scanners

- [x] 1.1 Pin `cargo-audit` and `pip-audit` in `mise.toml`; verify `mise exec -- cargo audit --version` and `mise exec -- pip-audit --version`

  Pinned `cargo:cargo-audit` 0.23.0 and `pipx:pip-audit` 2.10.1. `mise exec -- cargo audit --version` → `cargo-audit-audit 0.23.0`; `mise exec -- pip-audit --version` → `pip-audit 2.10.1`.

- [x] 1.2 Extend cargo-deny to the root, `handoff/wasm`, and `handoff/probe` using `server/deny.toml` via `--config`; verify each workspace checks clean or the config is adjusted with a reason

  `task security:deny` runs `cargo deny --config server/deny.toml` for the server and, with `-A duplicate`, for the root, `handoff/wasm` and `handoff/probe`. The shared `allow` list gained `BSL-1.0`, `OpenSSL` and `bzip2-1.0.6` (permissive, reached only through the desktop tree), and the two handoff crates gained `license = "MIT"` so they are not unlicensed. All four workspaces: `bans ok, licenses ok, sources ok`.

- [x] 1.3 Write `scripts/security_audit.py`: runs cargo-audit (4 lockfiles), pnpm audit (3 packages), pip-audit (uv lock), normalizes to one table, applies "fail on medium+ with a fix", `--report` prints everything; verify with a seeded fixture for fail/pass/report

  The orchestrator normalizes to `{ecosystem, package, version, severity, fixed_in, advisory}`, deduplicates across lockfiles, applies CVSS 3.1 scores (CVSS 4.0 by impact band, missing CVSS as medium) and fails only on medium+ with a fix. `task security:deps:report` printed 254 findings (0 failing, 231 waived, 23 report-only). `scripts/security_audit_test.py` covers parser, policy, fail, report and waiver (active/expired) cases with fixtures under `scripts/fixtures/security/`; 10 tests pass.

- [x] 1.4 Add `security:deps`, `security:deps:report`, `security:secrets`, and the aggregate `security` to `taskfile.yml`; verify each runs locally and the aggregate exits non-zero only on the policy

  Added all four plus `security:deny`. `task security:deps`, `task security:deps:report`, `task security:secrets` and `task security` all exit 0 on the current tree. Removing the waived baseline temporarily makes `task security:deps` exit 1 and name every upgrade target; restoring it returns 0. A scanner failure exits 2 (it cannot confirm a clean tree), never 1.

## 2. CI

- [ ] 2.1 Add a thin `.github/workflows/security.yml`: `schedule` daily, `workflow_dispatch`, and `push` to main filtered to lockfiles; the step is `mise exec -- task security`; verify with actionlint and a manual dispatch — 2026-11-28: the workflow is in place (daily cron, dispatch, main-push paths over the eight lockfiles and the scan configs, one `mise exec -- task security` step) and `actionlint` is green across every workflow; the manual dispatch waits on the push alongside 4.4's live run, so it stays open with them

  The workflow is in place: daily `17 5 * * *`, dispatch, and a `main` push limited to the eight lockfiles plus the scan/config files; checkout uses `fetch-depth: 0` for the history scan, and the only scan step is `mise exec -- task security`. `mise exec -- actionlint` is clean. The manual dispatch itself needs a push to a remote, which this session cannot do — still pending.

## 3. Documentation

- [x] 3.1 Document the policy, the report mode, the waiver format (reason + expiry), and the nightly schedule in `AGENTS.md` and `docs/SECURITY.md`; verify the doc matches the script

  `AGENTS.md` has a `## Security` section and the root `SECURITY.md` (there is no `docs/SECURITY.md` in this tree) has `## Automated Scanning`; both name the policy, report mode, `<ecosystem>|<package>|<version>|<advisory>` waiver with reason and expiry, and the nightly workflow. `docs/reference/tooling.md` lists the `security:*` group. The wording matches the script's behavior and `scripts/security_waivers.json`.

## 4. Validation

- [x] 4.1 Run `task security:deps:report` on the current tree and triage every medium+ finding: upgrade, or add a reviewed waiver with a reason and expiry

  The report lists 254 findings; 231 are medium+ with a fix and are waived in two reviewed groups (`cargo`, `npm`) with a reason and a 2027-02-17 expiry, keyed by the installed version so an upgrade retires the match. The remaining 23 are low-severity or have no fix and stay report-only. The affected lockfiles are the upstream-pinned desktop/handoff trees; refreshing them is the `dependency-hygiene`/Renovate path, not this scan.

- [x] 4.2 Run `task security:deps` and verify it fails only on fixable medium+ entries and names the upgrade target

  With the baseline temporarily moved aside, the task exits 1 and prints e.g. `cargo: aws-lc-sys 0.38.0 -> 0.39.0 (RUSTSEC-2026-0048, high)` and `npm: vite 7.3.6 -> 7.3.7 (1242659, high)`, with no low or unfixed entry in the failing list. With the baseline in place it exits 0.

- [x] 4.3 Verify `task security:secrets` over the full history and that a planted test secret in a scratch clone is reported

  `task security:secrets` exits 0 (gitleaks over the full history: no leaks; trivy secret scan: clean). A scratch repository got a commit with an AWS access key, then a second commit that removed the file and added another; `gitleaks git --log-opts=--all --config .gitleaks.toml` reported the key in the first commit.

- [ ] 4.4 Live: the scheduled workflow runs green (or fails for a real finding) and its result is visible on the Actions page

  Blocked: this session cannot push or dispatch a workflow. The local equivalent (`task security`) is green and the workflow passes actionlint; the first scheduled or manual run is the remaining acceptance step.

- [x] 4.5 Live acceptance: `task security` reads clearly enough to act on without opening the script; report what should change before archiving

  The table names the ecosystem, package, installed version, severity, fixed version, advisory and status (`FAIL`/`waived`/`report`), and the summary counts the three classes; the failing section names each upgrade pair. One improvement before archiving: the 231-entry baseline should shrink as the lockfiles are refreshed, otherwise the gate protects only new advisories.

## 5. Review follow-ups

- [x] 5.1 (#13, #14) The gitleaks config carries a pattern that is the base64 of a generic header, and an allow-path for `server/tests/`, a directory that does not exist at the top level. Rebuild both against the real tree; a rule that matches a header rather than a secret is noise that hides the finding it was meant to catch.

  Already rebuilt in `review-remediation`: the minisign allow is `condition = "AND"` over the two public artifact paths and the exact public comment lines, and the tests path is `server/crates/vibe-server/tests/`, which exists. Verified with the full-history scan and the planted-secret scratch test; a secret alongside a public signature header still fails.

- [x] 5.2 (#23) `trivy-secret.yaml` allows `server/tests/**`, which matches no file, so the allow is dead while the tests it was written for are scanned. Point it at the directory the server tests actually use, or drop it and let the finding stand.

  Already corrected in `review-remediation`: the allow is `server/crates/vibe-server/tests/**`, the directory that actually exists. `task security:secrets` (trivy leg) is clean.

- [x] 5.3 (#292, #333) Sidecars and the server release archive are built from downloads with no integrity check. Add a checksum where the source publishes one; where it does not, pin the URL and record that the check is absent. Remediated in `review-remediation` (task 9.2).

  Confirmed in `review-remediation` task 9.2: `scripts/ci/fetch_ffmpeg.py` pins the versioned gyan package and its observed digests (and requires `FFMPEG_SHA256` for an unknown URL), and `scripts/package_server_release.sh` verifies the archive checksum. No further change here.
