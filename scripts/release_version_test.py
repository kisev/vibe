#!/usr/bin/env python3
"""Tests for validating the Tauri version before emitting a workflow output."""

from __future__ import annotations

import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
SCRIPT = REPO / "scripts/release_version.py"


class ReleaseVersionTest(unittest.TestCase):
    def run_version(self, raw_config: str) -> tuple[subprocess.CompletedProcess[str], str]:
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        config = root / "desktop/src-tauri/tauri.conf.json"
        config.parent.mkdir(parents=True)
        config.write_text(raw_config, encoding="utf-8")
        output = root / "github-output"
        output.write_text("", encoding="utf-8")
        environment = dict(os.environ, GITHUB_OUTPUT=str(output))
        result = subprocess.run(
            ["python3", str(SCRIPT)],
            cwd=root,
            env=environment,
            capture_output=True,
            text=True,
            check=False,
        )
        return result, output.read_text(encoding="utf-8")

    def test_malformed_json_fails_without_emitting_output(self) -> None:
        result, output = self.run_version('{"version":')

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("could not read a version", result.stderr)
        self.assertEqual(output, "")

    def test_non_string_version_fails_without_emitting_output(self) -> None:
        for value in (None, 42, [], {}):
            with self.subTest(value=value):
                result, output = self.run_version(json.dumps({"version": value}))
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("nonempty single-line string", result.stderr)
                self.assertEqual(output, "")

    def test_empty_and_multiline_versions_fail_without_emitting_output(self) -> None:
        for version in ("", " \t ", "1.2.3\n1.2.4", "1.2.3\r\n"):
            with self.subTest(version=version):
                result, output = self.run_version(json.dumps({"version": version}))
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("nonempty single-line string", result.stderr)
                self.assertEqual(output, "")

    def test_valid_version_is_printed_and_written_to_output(self) -> None:
        result, output = self.run_version(json.dumps({"version": "1.2.3-rc.4"}))

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "1.2.3-rc.4\n")
        self.assertEqual(output, "version=1.2.3-rc.4\n")

    def test_padded_version_is_normalised_before_it_is_emitted(self) -> None:
        result, output = self.run_version(json.dumps({"version": " 1.2.3 "}))

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "1.2.3\n")
        self.assertEqual(output, "version=1.2.3\n")


if __name__ == "__main__":
    unittest.main()
