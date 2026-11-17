#!/usr/bin/env -S uv run
"""Tests for `scripts/security_audit.py`.

    uv run scripts/security_audit_test.py
"""

from __future__ import annotations

import contextlib
import io
import json
import tempfile
import unittest
from datetime import date, timedelta
from pathlib import Path

import security_audit


FIXTURES = Path(__file__).resolve().parent / "fixtures/security"


def fixture(name: str) -> dict:
    return json.loads((FIXTURES / name).read_text())


class ParserTest(unittest.TestCase):
    def test_cargo_findings_carry_severity_and_upgrade_target(self) -> None:
        findings = security_audit.cargo_findings(fixture("cargo.json"))

        by_package = {finding.package: finding for finding in findings}
        self.assertEqual(by_package["example"].severity, "medium")
        self.assertEqual(by_package["example"].fixed_in, "2.0.0")
        self.assertEqual(by_package["unfixed"].severity, "high")
        self.assertIsNone(by_package["unfixed"].fixed_in)
        self.assertEqual(by_package["low"].severity, "low")
        self.assertEqual(by_package["low"].fixed_in, "1.0.1")

    def test_pnpm_findings_map_moderate_to_medium(self) -> None:
        findings = security_audit.pnpm_findings(fixture("pnpm.json"))

        by_package = {finding.package: finding for finding in findings}
        self.assertEqual(by_package["example"].severity, "medium")
        self.assertEqual(by_package["example"].fixed_in, "2.0.0")
        self.assertEqual(by_package["unfixed"].severity, "high")
        self.assertIsNone(by_package["unfixed"].fixed_in)
        self.assertEqual(by_package["low"].severity, "low")

    def test_pip_findings_are_conservatively_medium(self) -> None:
        findings = security_audit.pip_findings(fixture("pip-audit.json"))

        by_package = {finding.package: finding for finding in findings}
        self.assertEqual(by_package["example"].severity, "medium")
        self.assertEqual(by_package["example"].fixed_in, "2.0.0")
        self.assertIsNone(by_package["unfixed"].fixed_in)

    def test_missing_cvss_is_not_silently_safe(self) -> None:
        self.assertEqual(security_audit.cargo_severity(None), "medium")

    def test_cvss4_band_follows_impact(self) -> None:
        medium = "CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:A/VC:L/VI:L/VA:N/SC:N/SI:N/SA:N"
        high = "CVSS:4.0/AV:N/AC:L/AT:N/PR:N/UI:N/VC:N/VI:N/VA:H/SC:N/SI:N/SA:N"

        self.assertEqual(security_audit.cargo_severity(medium), "medium")
        self.assertEqual(security_audit.cargo_severity(high), "high")


class PolicyTest(unittest.TestCase):
    def setUp(self) -> None:
        self.findings = security_audit.dedupe(
            security_audit.cargo_findings(fixture("cargo.json"))
            + security_audit.pnpm_findings(fixture("pnpm.json"))
            + security_audit.pip_findings(fixture("pip-audit.json"))
        )

    def test_only_fixable_medium_and_higher_fail(self) -> None:
        failing, waived, report_only = security_audit.classify(self.findings, {})

        self.assertEqual({finding.fingerprint for finding in failing}, {"cargo|example|1.2.3|RUSTSEC-FIXTURE-0001", "npm|example|1.2.3|1001", "python|example|1.2.3|GHSA-fixture-0001"})
        self.assertEqual(waived, [])
        self.assertEqual({finding.package for finding in report_only}, {"unfixed", "low"})


class MainTest(unittest.TestCase):
    """The CLI with the scanners replaced by the seeded fixtures."""

    def setUp(self) -> None:
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.saved = (security_audit.WAIVERS, security_audit.scan_cargo, security_audit.scan_pnpm, security_audit.scan_python)
        self.addCleanup(self.restore)
        security_audit.WAIVERS = self.root / "security_waivers.json"
        security_audit.scan_cargo = lambda: security_audit.cargo_findings(fixture("cargo.json"))
        security_audit.scan_pnpm = lambda: security_audit.pnpm_findings(fixture("pnpm.json"))
        security_audit.scan_python = lambda: security_audit.pip_findings(fixture("pip-audit.json"))

    def restore(self) -> None:
        security_audit.WAIVERS, security_audit.scan_cargo, security_audit.scan_pnpm, security_audit.scan_python = self.saved

    def run_main(self, arguments: list[str]) -> tuple[int, str]:
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            code = security_audit.main(arguments)
        return code, output.getvalue()

    def waive(self, matches: list[str], expires: date) -> None:
        security_audit.WAIVERS.write_text(
            json.dumps({"groups": [{"reason": "fixture", "expires": expires.isoformat(), "matches": matches}]})
        )

    def test_default_mode_fails_and_names_the_upgrade(self) -> None:
        code, output = self.run_main([])

        self.assertEqual(code, 1)
        self.assertIn("npm: example 1.2.3 -> 2.0.0 (1001, medium)", output)
        self.assertIn("FAIL", output)

    def test_report_mode_prints_everything_and_exits_zero(self) -> None:
        code, output = self.run_main(["--report"])

        self.assertEqual(code, 0)
        self.assertIn("report mode: nothing fails", output)
        self.assertIn("unfixed", output)
        self.assertIn("low", output)

    def test_a_reviewed_waiver_passes(self) -> None:
        self.waive(
            [
                "cargo|example|1.2.3|RUSTSEC-FIXTURE-0001",
                "npm|example|1.2.3|1001",
                "python|example|1.2.3|GHSA-fixture-0001",
            ],
            date.today() + timedelta(days=30),
        )

        code, output = self.run_main([])

        self.assertEqual(code, 0)
        self.assertIn("waived", output)

    def test_an_expired_waiver_is_ignored(self) -> None:
        self.waive(
            [
                "cargo|example|1.2.3|RUSTSEC-FIXTURE-0001",
                "npm|example|1.2.3|1001",
                "python|example|1.2.3|GHSA-fixture-0001",
            ],
            date.today() - timedelta(days=1),
        )

        code, output = self.run_main([])

        self.assertEqual(code, 1)
        self.assertIn("waiver expired", output)


if __name__ == "__main__":
    unittest.main()
