# Security Policy

## Reporting Security Issues

If you find a security issue in Vibe, please report it responsibly.\
We take security reports seriously and will do my best to review and address valid issues.

The preferred way to report a vulnerability is via GitHub’s **Security Advisory – “Report a Vulnerability”** feature.

- Please do NOT open a public GitHub issue for security-related reports.
- Include as much detail as possible so I can understand and reproduce the issue.

If you can’t use GitHub Security Advisories, open a private report through the repository's Security tab, which reaches the maintainer directly.\
Please use this channel only for security-related matters.

After the initial report, I’ll reply with next steps and may ask for more details if needed.

## Supported Versions

Security fixes are provided only for the latest released version of Vibe.

## Third-Party Dependencies

If the issue is in a third-party dependency, it’s usually best to report it directly to the maintainers of that project as well.

## Automated Scanning

`task security` runs locally and in `.github/workflows/security.yml` daily, on manual dispatch, and on a `main` push that changes a lockfile:

- **Dependencies**: every Cargo lockfile (root, `server/`, `handoff/wasm`, `handoff/probe`), the three pnpm lockfiles (`desktop`, `website`, `handoff/pwa`), and the uv project. The scan fails on a **medium, high or critical** advisory that has a fixed version and prints the upgrade target. Unfixed and low-severity advisories are reported but do not fail; `task security:deps:report` prints all of them without failing.
- **Secrets**: `gitleaks` over the full git history and `trivy` over the working tree. Pre-commit only sees staged changes; the scheduled scan sees every commit.
- **Licenses, bans and sources**: `task security:deny` runs cargo-deny over every Cargo workspace as part of `task verify`.

Known findings that predate the policy are waived in `scripts/security_waivers.json`, one group per reason with an expiry date. An expired waiver stops applying and the finding fails again; the waiver never hides a new advisory, because a match names the installed version and the advisory id.

Thanks for helping keep Vibe secure.
