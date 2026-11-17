#!/usr/bin/env -S uv run
"""One dependency-advisory policy over every lockfile in the repository.

    uv run scripts/security_audit.py            # fail on medium+ with a fix
    uv run scripts/security_audit.py --report   # print everything, exit 0

The scans and the policy live here, not in the task or the workflow, so a local
run and CI cannot disagree.

Policy
------
- Severity bands: low 0.0-3.9, medium 4.0-6.9, high 7.0-8.9, critical 9.0-10.0.
- An advisory fails the scan when it is medium or higher *and* a fixed version
  exists. A finding without a fix, or below medium, is printed and does not
  fail; `--report` prints those too and never fails.
- RustSec advisories without a CVSS vector are treated as medium: RustSec does
  not carry a severity otherwise, and silently passing a fixable vulnerability
  would be the worse default. CVSS 4.0 vectors are mapped by their impact
  metrics (any High impact -> high, any Low -> medium), because only the band
  matters to the policy and a full CVSS 4.0 score is a lookup-table port.
- pnpm and pip-audit outputs are mapped to the same bands. pip-audit's JSON has
  no severity, so a PyPI advisory is treated as medium for the same reason.

Waivers
-------
`scripts/security_waivers.json` carries reviewed exceptions:

    {
      "groups": [
        {
          "reason": "why the pinned version stays",
          "expires": "2027-02-17",
          "matches": ["cargo|zip|3.0.0|RUSTSEC-2026-0367", ...]
        }
      ]
    }

A match is `<ecosystem>|<package>|<installed version>|<advisory id>`. Listing
the installed version means upgrading the package retires the waiver by itself;
new advisories still fail. An expired group is ignored and reported, so the
exception cannot outlive its review.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from datetime import date
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
WAIVERS = ROOT / "scripts/security_waivers.json"
CARGO_LOCKS = (
    "Cargo.lock",
    "server/Cargo.lock",
    "handoff/wasm/Cargo.lock",
    "handoff/probe/Cargo.lock",
)
PNPM_PACKAGES = ("desktop", "website", "handoff/pwa")
SEVERITY_RANK = {"low": 1, "medium": 2, "high": 3, "critical": 4}
VERSION_RE = re.compile(r"\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?")


class ScanError(RuntimeError):
    """A scanner did not run or did not return the format this script reads."""


@dataclass(frozen=True)
class Finding:
    ecosystem: str
    package: str
    version: str
    severity: str
    fixed_in: str | None
    advisory: str

    @property
    def fingerprint(self) -> str:
        return f"{self.ecosystem}|{self.package}|{self.version}|{self.advisory}"


def run(command: list[str], stdin: str | None = None) -> subprocess.CompletedProcess[str]:
    return subprocess.run(command, cwd=ROOT, input=stdin, capture_output=True, text=True)


def parse_json(proc: subprocess.CompletedProcess[str], what: str) -> dict:
    """A scanner exits 1 when it finds something; that is a result, not a failure."""
    if not proc.stdout.strip():
        detail = proc.stderr.strip() or f"exit {proc.returncode}"
        raise ScanError(f"{what} produced no result: {detail}")
    for text in (proc.stdout, proc.stdout[proc.stdout.find("{") :]):
        try:
            return json.loads(text)
        except json.JSONDecodeError:
            continue
    detail = proc.stderr.strip() or proc.stdout.strip()[:200]
    raise ScanError(f"{what} did not return JSON: {detail}")


def version_key(version: str) -> tuple[int, ...]:
    """Enough semver ordering for choosing the nearest published fix."""
    return tuple(int(part) for part in re.findall(r"\d+", version)[:3])


def nearest_fix(versions: list[str], installed: str) -> str | None:
    parsed = [version for version in versions if VERSION_RE.fullmatch(version)]
    if not parsed:
        return None
    current = version_key(installed)
    above = [version for version in parsed if version_key(version) > current]
    return min(above, key=version_key) if above else parsed[0]


def cargo_severity(vector: str | None) -> str:
    if not vector:
        # RustSec only attaches CVSS to some advisories. Unknown is not "safe".
        return "medium"
    if vector.startswith("CVSS:4.0/"):
        impacts = dict(metric.split(":", 1) for metric in vector.split("/")[1:] if ":" in metric)
        values = {impacts.get(name) for name in ("VC", "VI", "VA", "SC", "SI", "SA")}
        if "H" in values:
            return "high"
        if "L" in values:
            return "medium"
        return "low"
    return cvss3_severity(vector)


def cvss3_score(vector: str) -> float | None:
    """CVSS v3.0/3.1 base score; the vector is what RustSec publishes."""
    metrics = dict(part.split(":", 1) for part in vector.split("/")[1:] if ":" in part)

    def weight(name: str, table: dict[str, float]) -> float:
        value = metrics.get(name)
        if value is None or value not in table:
            raise ValueError(f"unsupported {name} in {vector}")
        return table[value]

    scope_changed = metrics.get("S") == "C"
    exploitability = 8.22 * weight("AV", {"N": 0.85, "A": 0.62, "L": 0.55, "P": 0.2}) * weight("AC", {"L": 0.77, "H": 0.44})
    exploitability *= weight("PR", {"N": 0.85, "L": 0.68, "H": 0.5} if scope_changed else {"N": 0.85, "L": 0.62, "H": 0.27})
    exploitability *= weight("UI", {"N": 0.85, "R": 0.62})
    confidentiality = weight("C", {"H": 0.56, "L": 0.22, "N": 0.0})
    integrity = weight("I", {"H": 0.56, "L": 0.22, "N": 0.0})
    availability = weight("A", {"H": 0.56, "L": 0.22, "N": 0.0})
    iss = 1 - (1 - confidentiality) * (1 - integrity) * (1 - availability)
    if scope_changed:
        impact = 7.52 * (iss - 0.029) - 3.25 * (iss - 0.02) ** 15
    else:
        impact = 6.42 * iss
    if impact <= 0:
        return 0.0
    combined = impact + exploitability
    if scope_changed:
        combined *= 1.08
    return math.ceil(min(combined, 10.0) * 10) / 10


def cvss3_severity(vector: str) -> str:
    try:
        score = cvss3_score(vector)
    except (ValueError, KeyError) as error:
        raise ScanError(f"cannot read CVSS vector {vector}: {error}") from error
    if score is None or score < 4.0:
        return "low"
    if score < 7.0:
        return "medium"
    if score < 9.0:
        return "high"
    return "critical"


def cargo_findings(payload: dict) -> list[Finding]:
    findings: list[Finding] = []
    for item in payload.get("vulnerabilities", {}).get("list", []):
        advisory = item.get("advisory", {})
        package = item.get("package", {})
        installed = package.get("version", "")
        fixed = nearest_fix([match.group(0) for spec in item.get("versions", {}).get("patched", []) for match in VERSION_RE.finditer(spec)], installed)
        findings.append(
            Finding(
                ecosystem="cargo",
                package=package.get("name", ""),
                version=installed,
                severity=cargo_severity(advisory.get("cvss")),
                fixed_in=fixed,
                advisory=advisory.get("id", ""),
            )
        )
    return findings


def pnpm_fixed_in(patched: str | None) -> str | None:
    if not patched:
        return None
    versions = [match.group(0) for match in VERSION_RE.finditer(patched)]
    # `<0.0.0` is pnpm's spelling for "no patched release".
    return versions[0] if versions and not patched.strip().startswith("<") else None


def pnpm_findings(payload: dict) -> list[Finding]:
    findings: list[Finding] = []
    advisories = payload.get("advisories", payload)
    for advisory_id, advisory in advisories.items():
        if not isinstance(advisory, dict) or "module_name" not in advisory:
            continue
        raw_severity = advisory.get("severity") or "medium"
        severity = {"moderate": "medium"}.get(raw_severity, raw_severity)
        fixed = pnpm_fixed_in(advisory.get("patched_versions"))
        for finding in advisory.get("findings") or [{}]:
            findings.append(
                Finding(
                    ecosystem="npm",
                    package=advisory.get("module_name", ""),
                    version=finding.get("version", ""),
                    severity=severity,
                    fixed_in=fixed,
                    advisory=str(advisory_id),
                )
            )
    return findings


def pip_findings(payload: dict) -> list[Finding]:
    findings: list[Finding] = []
    for dependency in payload.get("dependencies", []):
        for vulnerability in dependency.get("vulns", []):
            fixed = (vulnerability.get("fix_versions") or [None])[0]
            findings.append(
                Finding(
                    ecosystem="python",
                    package=dependency.get("name", ""),
                    version=dependency.get("version", ""),
                    # pip-audit's JSON carries no severity; PyPI advisories are
                    # conservatively placed at the failing threshold.
                    severity="medium",
                    fixed_in=fixed,
                    advisory=vulnerability.get("id", ""),
                )
            )
    return findings


def scan_cargo() -> list[Finding]:
    findings: list[Finding] = []
    for lockfile in CARGO_LOCKS:
        if not (ROOT / lockfile).exists():
            raise ScanError(f"missing Cargo lockfile: {lockfile}")
        proc = run(["mise", "exec", "--", "cargo", "audit", "--json", "--file", lockfile])
        findings.extend(cargo_findings(parse_json(proc, f"cargo audit {lockfile}")))
    return findings


def scan_pnpm() -> list[Finding]:
    findings: list[Finding] = []
    for package_dir in PNPM_PACKAGES:
        if not (ROOT / package_dir / "pnpm-lock.yaml").exists():
            raise ScanError(f"missing pnpm lockfile: {package_dir}/pnpm-lock.yaml")
        proc = run(["pnpm", "--dir", package_dir, "audit", "--json"])
        findings.extend(pnpm_findings(parse_json(proc, f"pnpm audit {package_dir}")))
    return findings


def scan_python() -> list[Finding]:
    export = run(["uv", "export", "--format", "requirements-txt", "--no-hashes", "--quiet"])
    if export.returncode != 0:
        raise ScanError(f"uv export failed: {export.stderr.strip()}")
    # pip-audit 2.10 refuses `-r -`; a temporary file is the documented way to
    # audit exactly what the uv lock resolves to without a second requirements file.
    with tempfile.TemporaryDirectory() as temporary:
        requirements = Path(temporary) / "requirements.txt"
        requirements.write_text(export.stdout)
        proc = run(["mise", "exec", "--", "pip-audit", "-r", str(requirements), "--format", "json", "--progress-spinner", "off"])
    return pip_findings(parse_json(proc, "pip-audit"))


def load_waivers(today: date | None = None) -> tuple[dict[str, dict], list[str]]:
    if not WAIVERS.exists():
        return {}, []
    payload = json.loads(WAIVERS.read_text())
    today = today or date.today()
    active: dict[str, dict] = {}
    warnings: list[str] = []
    for group in payload.get("groups", []):
        missing = [field for field in ("reason", "expires", "matches") if not group.get(field)]
        if missing:
            raise ScanError(f"{WAIVERS.relative_to(ROOT)}: waiver group missing {', '.join(missing)}")
        expires = date.fromisoformat(group["expires"])
        if expires < today:
            warnings.append(f"waiver expired on {expires}: {group['reason']}")
            continue
        for match in group["matches"]:
            active[match] = group
    return active, warnings


def dedupe(findings: list[Finding]) -> list[Finding]:
    """The same advisory in several lockfiles is one reviewed exception."""
    unique: dict[str, Finding] = {}
    for finding in findings:
        unique.setdefault(finding.fingerprint, finding)
    return list(unique.values())


def classify(findings: list[Finding], waivers: dict[str, dict]) -> tuple[list[Finding], list[Finding], list[Finding]]:
    """Returns (failing, waived, report-only) in display order."""
    failing: list[Finding] = []
    waived: list[Finding] = []
    report_only: list[Finding] = []
    for finding in findings:
        if finding.fingerprint in waivers:
            waived.append(finding)
        elif SEVERITY_RANK.get(finding.severity, 2) >= SEVERITY_RANK["medium"] and finding.fixed_in:
            failing.append(finding)
        else:
            report_only.append(finding)
    return failing, waived, report_only


def render(findings: list[Finding], failing: set[str], waivers: dict[str, dict]) -> str:
    headers = ("ECOSYSTEM", "PACKAGE", "VERSION", "SEVERITY", "FIXED IN", "ADVISORY", "STATUS")
    rows = []
    for finding in sorted(findings, key=lambda item: (item.ecosystem, item.package, item.version, item.advisory)):
        if finding.fingerprint in failing:
            status = "FAIL"
        elif finding.fingerprint in waivers:
            status = "waived"
        else:
            status = "report"
        rows.append(
            (
                finding.ecosystem,
                finding.package,
                finding.version or "-",
                finding.severity,
                finding.fixed_in or "-",
                finding.advisory,
                status,
            )
        )
    widths = [max(len(header), *(len(row[index]) for row in rows)) if rows else len(header) for index, header in enumerate(headers)]
    lines = ["  ".join(header.ljust(widths[index]) for index, header in enumerate(headers))]
    lines.append("  ".join("-" * width for width in widths))
    for row in rows:
        lines.append("  ".join(value.ljust(widths[index]) for index, value in enumerate(row)))
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", action="store_true", help="print every finding, including unfixed and low-severity ones, and exit 0")
    parser.add_argument(
        "--skip-python",
        action="store_true",
        help="skip the Python lock audit; use only when PyPI is unreachable, CI always runs the full audit",
    )
    args = parser.parse_args(argv)

    try:
        scanned = scan_cargo() + scan_pnpm()
        if not args.skip_python:
            scanned += scan_python()
        findings = dedupe(scanned)
        waivers, waiver_warnings = load_waivers()
    except (ScanError, OSError, ValueError) as error:
        print(f"security audit could not run: {error}", file=sys.stderr)
        return 2

    failing, waived, report_only = classify(findings, waivers)
    if findings:
        print(render(findings, {finding.fingerprint for finding in failing}, waivers))
        print()
    if waiver_warnings:
        print("\n".join(f"warning: {warning}" for warning in waiver_warnings))
        print()

    print(
        f"{len(findings)} advisory finding(s): {len(failing)} failing, "
        f"{len(waived)} waived, {len(report_only)} report-only"
    )
    if args.report:
        print("report mode: nothing fails")
        return 0
    if not failing:
        return 0

    print("\nFailing: medium or higher with a fixed version (upgrade it or add a reviewed waiver):")
    for finding in failing:
        print(f"  {finding.ecosystem}: {finding.package} {finding.version} -> {finding.fixed_in} ({finding.advisory}, {finding.severity})")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
