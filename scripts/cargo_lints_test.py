#!/usr/bin/env python3
"""Every member of a workspace that defines lints declares a lints table.

Cargo warns about a member without `[lints]` while the workspace has
`[workspace.lints]` (`cargo::missing_lints_inheritance`), and that warning
cannot be made an error for the member that forgot the table: a virtual
manifest may not carry `[lints]`, and a member with no table inherits nothing,
so the deny level set in the workspace never reaches it. The warning prints
into a green log and `-D warnings` does not touch it, because it is cargo's
own lint, not rustc's. This test is the gate cargo cannot provide; the
workspace lint is defense-in-depth for members that inherit workspace lints.

    uv run scripts/cargo_lints_test.py
"""

from __future__ import annotations

import json
import shutil
import subprocess
import tomllib
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
# Vendored trees keep their own manifests; they are not this repository's.
VENDORED = ("server/libs", "node_modules", "target")
# These crates are restored wholesale from upstream and are deliberately not
# in the fork-owned `task server:clippy` target. Keep the opt-out list mirrored
# by empty `[lints]` tables in their manifests and the sync-upstream guidance.
UPSTREAM_LINT_OPTOUTS = {
    "server/crates/nemotron-rs/Cargo.toml",
    "server/crates/parakeet-rs/Cargo.toml",
    "server/crates/vad-rs/Cargo.toml",
    "server/crates/whisper-rs/Cargo.toml",
}


def manifests() -> list[Path]:
    return sorted(
        path
        for path in REPO.glob("**/Cargo.toml")
        if not any(part in VENDORED for part in path.relative_to(REPO).parts)
    )


def workspace_roots() -> list[Path]:
    """Every manifest that defines workspace lints."""
    roots = []
    for path in manifests():
        data = tomllib.loads(path.read_text(encoding="utf-8"))
        if isinstance(data.get("workspace", {}).get("lints"), dict):
            roots.append(path)
    return roots


def members(root: Path) -> list[Path]:
    """The workspace's members, as cargo resolves them (glob members included)."""
    cargo = shutil.which("cargo")
    if cargo is None:
        raise AssertionError("cargo is not installed; this test reads workspace membership through it")
    completed = subprocess.run(
        [cargo, "metadata", "--no-deps", "--format-version", "1", "--offline", "--manifest-path", str(root)],
        capture_output=True,
        text=True,
        check=False,
    )
    if completed.returncode != 0:
        raise AssertionError(f"cargo metadata failed for {root}:\n{completed.stderr.strip()}")
    metadata = json.loads(completed.stdout)
    paths = {package["manifest_path"] for package in metadata["packages"]}
    return sorted(Path(path) for path in paths if Path(path).is_relative_to(root.parent))


class CargoLintsTest(unittest.TestCase):
    def test_every_workspace_with_lints_is_covered(self) -> None:
        # The point of the test is the server workspace; an empty list means
        # the glob or the manifest shape changed, not that all is well.
        self.assertTrue(workspace_roots(), "no manifest defines [workspace.lints]; did the shape change?")

    def test_every_member_declares_a_lints_table(self) -> None:
        for root in workspace_roots():
            for manifest in members(root):
                with self.subTest(manifest=str(manifest.relative_to(REPO))):
                    data = tomllib.loads(manifest.read_text(encoding="utf-8"))
                    relative = manifest.relative_to(REPO).as_posix()
                    self.assertIn(
                        "lints",
                        data,
                        f"{manifest.relative_to(REPO)} is a member of the workspace at "
                        f"{root.relative_to(REPO)} and declares no [lints] table: it inherits nothing, "
                        "and cargo only warns. Add `[lints]\\nworkspace = true`, or an empty `[lints]` "
                        "to say it stays out on purpose.",
                    )
                    if relative in UPSTREAM_LINT_OPTOUTS:
                        self.assertEqual(
                            data["lints"],
                            {},
                            f"{relative} is an intentional upstream-owned opt-out; "
                            "keep its [lints] table empty",
                        )
                    else:
                        self.assertIs(
                            data["lints"].get("workspace"),
                            True,
                            f"{relative} must inherit workspace lints or be explicitly allowlisted",
                        )

    def test_upstream_opt_outs_are_known_workspace_members(self) -> None:
        found = {
            manifest.relative_to(REPO).as_posix()
            for root in workspace_roots()
            for manifest in members(root)
        }
        self.assertTrue(UPSTREAM_LINT_OPTOUTS <= found, "a listed opt-out is no longer a workspace member")

    def test_the_workspace_denies_the_lint_itself(self) -> None:
        for root in workspace_roots():
            with self.subTest(root=str(root.relative_to(REPO))):
                data = tomllib.loads(root.read_text(encoding="utf-8"))
                level = data.get("workspace", {}).get("lints", {}).get("cargo", {}).get("missing_lints_inheritance")
                self.assertEqual(
                    level,
                    "deny",
                    f"{root.relative_to(REPO)} must deny missing_lints_inheritance under [workspace.lints.cargo], "
                    f"found {level!r}",
                )


if __name__ == "__main__":
    unittest.main()
