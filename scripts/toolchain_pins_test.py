#!/usr/bin/env python3
"""The toolchain pins that live in more than one file agree.

`mise.toml` pins pnpm for `task verify`, and every package.json names the same
pnpm in its `packageManager` field, which pnpm itself honours and Renovate
moves. Renovate groups the two, but a hand bump of either side goes unnoticed
until a frozen-lockfile install fails somewhere else. This is the cheap check.

    uv run scripts/toolchain_pins_test.py
"""

from __future__ import annotations

import json
import tomllib
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
MISE = tomllib.loads((REPO / "mise.toml").read_text(encoding="utf-8"))


def packages() -> list[Path]:
    return sorted(
        path
        for path in REPO.glob("**/package.json")
        if "node_modules" not in path.parts and "server" not in path.relative_to(REPO).parts[:1]
    )


class ToolchainPinsTest(unittest.TestCase):
    def test_mise_pins_a_plain_pnpm_version(self) -> None:
        pin = MISE["tools"]["npm:pnpm"]
        self.assertRegex(pin, r"^\d+\.\d+\.\d+$", "mise.toml must pin npm:pnpm to an exact version")

    def test_every_package_json_names_the_pnpm_mise_pins(self) -> None:
        expected = f"pnpm@{MISE['tools']['npm:pnpm']}"
        found = packages()
        self.assertTrue(found, "no package.json in the repository")
        for package in found:
            with self.subTest(package=str(package.relative_to(REPO))):
                field = json.loads(package.read_text(encoding="utf-8")).get("packageManager")
                self.assertEqual(
                    field,
                    expected,
                    f"{package.relative_to(REPO)} names {field!r} as its package manager; "
                    f"mise.toml pins pnpm {MISE['tools']['npm:pnpm']}. Move both together.",
                )


if __name__ == "__main__":
    unittest.main()
