#!/usr/bin/env -S uv run
"""Tests for `scripts/ci/server_source.sh`.

    uv run scripts/server_source_test.py

The rule is pure git, so each case is a scratch repository and a real `git`;
nothing touches the checkout, the network or a build.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
SCRIPT = REPO / "scripts" / "ci" / "server_source.sh"

# A hook exports these for the host repository; every scratch git here starts
# from a clean slate, and the script under test must do the same for itself.
GIT_ENVIRONMENT = (
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_COMMON_DIR",
)


def clean_environment() -> dict[str, str]:
    environment = dict(os.environ)
    for variable in GIT_ENVIRONMENT:
        environment.pop(variable, None)
    return environment

# The suites drive bash scripts; resolve the interpreter instead of
# assuming /bin/bash, which a native Windows shell has no reason to provide.
BASH = shutil.which("bash")


@unittest.skipUnless(BASH, "the contract suites drive bash scripts")
class ServerSourceTest(unittest.TestCase):
    def setUp(self) -> None:
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.repo = self.root / "checkout"
        self.scratch(self.repo, "released server")

    def scratch(self, path: Path, server: str) -> None:
        (path / "server").mkdir(parents=True)
        (path / "docs").mkdir()
        (path / "server/engine.rs").write_text(f"// {server}\n", encoding="utf-8")
        (path / "docs/readme.md").write_text("docs\n", encoding="utf-8")
        self.git(path, "init", "-q")
        self.git(path, "config", "user.name", "server-source-test")
        self.git(path, "config", "user.email", "server-source-test@example.com")
        # The host signs every commit and tag through an SSH key that needs the
        # agent; a scratch repository needs no signatures and has no agent.
        self.git(path, "config", "commit.gpgsign", "false")
        self.git(path, "config", "tag.gpgsign", "false")
        self.git(path, "add", "-A")
        self.git(path, "commit", "-qm", "initial")

    def git(self, cwd: Path, *args: str) -> str:
        completed = subprocess.run(
            ["git", *args], cwd=cwd, env=clean_environment(), capture_output=True, text=True, check=True
        )
        return completed.stdout.strip()

    def source(
        self, tag: str = "v1.1.0", env: dict[str, str] | None = None, cwd: Path | None = None
    ) -> str:
        environment = clean_environment()
        if env:
            environment.update(env)
        completed = subprocess.run(
            [BASH, str(SCRIPT), tag],
            cwd=cwd or self.repo,
            env=environment,
            capture_output=True,
            text=True,
            check=True,
        )
        return completed.stdout.strip()

    def test_an_identical_tree_takes_the_release(self) -> None:
        self.git(self.repo, "tag", "v1.1.0")

        self.assertEqual(self.source(), "release")

    def test_a_change_outside_server_keeps_the_release(self) -> None:
        self.git(self.repo, "tag", "v1.1.0")
        (self.repo / "docs/readme.md").write_text("more docs\n", encoding="utf-8")
        self.git(self.repo, "commit", "-qam", "docs only")

        self.assertEqual(self.source(), "release")

    def test_a_changed_server_tree_builds_from_the_tree(self) -> None:
        self.git(self.repo, "tag", "v1.1.0")
        (self.repo / "server/engine.rs").write_text("// changed\n", encoding="utf-8")
        self.git(self.repo, "commit", "-qam", "engine fix")

        self.assertEqual(self.source(), "tree: server/ differs from v1.1.0")

    def test_an_uncommitted_change_under_server_builds_from_the_tree(self) -> None:
        self.git(self.repo, "tag", "v1.1.0")
        (self.repo / "server/engine.rs").write_text("// in progress\n", encoding="utf-8")

        self.assertEqual(self.source(), "tree: uncommitted changes under server/")

    def test_an_untracked_file_under_server_counts_as_a_change(self) -> None:
        self.git(self.repo, "tag", "v1.1.0")
        (self.repo / "server/notes.txt").write_text("scratch\n", encoding="utf-8")

        self.assertEqual(self.source(), "tree: uncommitted changes under server/")

    def test_an_unfetched_tag_builds_from_the_tree(self) -> None:
        self.git(self.repo, "tag", "v1.1.0")

        self.assertEqual(self.source("v9.9.9"), "tree: tag v9.9.9 is not fetched")

    def test_operational_rev_parse_failures_do_not_become_tree_fallbacks(self) -> None:
        self.git(self.repo, "tag", "v1.1.0")
        real_git = shutil.which("git")
        self.assertIsNotNone(real_git)
        fake_bin = self.root / "fake-bin"
        fake_bin.mkdir()
        shim = fake_bin / "git"

        for status in (124, 127, 128):
            with self.subTest(status=status):
                shim.write_text(
                    "#!/bin/sh\n"
                    f'if [ "$1" = rev-parse ] && [ "$2" = -q ]; then exit {status}; fi\n'
                    f'exec "{real_git}" "$@"\n',
                    encoding="utf-8",
                )
                shim.chmod(0o755)
                result = subprocess.run(
                    [BASH, str(SCRIPT), "v1.1.0"],
                    cwd=self.repo,
                    env={**clean_environment(), "PATH": f"{fake_bin}:/usr/bin:/bin"},
                    capture_output=True,
                    text=True,
                    check=False,
                )
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(f"git rev-parse failed operationally (status {status})", result.stderr)
                self.assertNotIn("tag v1.1.0 is not fetched", result.stdout)

    def test_a_failed_status_check_chooses_tree_instead_of_release(self) -> None:
        self.git(self.repo, "tag", "v1.1.0")
        real_git = shutil.which("git")
        self.assertIsNotNone(real_git)
        fake_bin = self.root / "fake-bin"
        fake_bin.mkdir()
        shim = fake_bin / "git"
        shim.write_text(
            "#!/bin/sh\n"
            'if [ "$1" = status ]; then exit 1; fi\n'
            f'exec "{real_git}" "$@"\n',
            encoding="utf-8",
        )
        shim.chmod(0o755)
        result = subprocess.run(
            [BASH, str(SCRIPT), "v1.1.0"],
            cwd=self.repo,
            env={**clean_environment(), "PATH": f"{fake_bin}:/usr/bin:/bin"},
            capture_output=True,
            text=True,
            check=True,
        )

        self.assertEqual(result.stdout.strip(), "tree: could not inspect git status under server/")

    def test_a_tag_without_a_server_tree_builds_from_the_tree(self) -> None:
        empty_tree = self.git(self.repo, "hash-object", "-t", "tree", "/dev/null")
        no_server = self.git(self.repo, "commit-tree", empty_tree, "-m", "no server tree")
        self.git(self.repo, "tag", "v1.2.0", no_server)

        self.assertEqual(self.source("v1.2.0"), "tree: tag v1.2.0 has no server tree")

    def test_a_head_without_a_server_tree_builds_from_the_tree(self) -> None:
        self.git(self.repo, "tag", "v1.1.0")
        empty_tree = self.git(self.repo, "hash-object", "-t", "tree", "/dev/null")
        no_server = self.git(self.repo, "commit-tree", empty_tree, "-p", self.git(self.repo, "rev-parse", "HEAD"), "-m", "remove server")
        self.git(self.repo, "reset", "--hard", no_server)

        self.assertEqual(self.source(), "tree: HEAD has no server tree")

    def test_untracked_files_are_seen_even_when_git_config_hides_them(self) -> None:
        self.git(self.repo, "tag", "v1.1.0")
        (self.repo / "server/notes.txt").write_text("scratch\n", encoding="utf-8")
        self.git(self.repo, "config", "status.showUntrackedFiles", "no")

        self.assertEqual(self.source(), "tree: uncommitted changes under server/")

    def test_a_subdirectory_invocation_still_sees_server_changes(self) -> None:
        self.git(self.repo, "tag", "v1.1.0")
        (self.repo / "server/engine.rs").write_text("// in progress\n", encoding="utf-8")

        self.assertEqual(
            self.source(cwd=self.repo / "docs"),
            "tree: uncommitted changes under server/",
        )

    def test_a_foreign_git_dir_does_not_decide(self) -> None:
        self.git(self.repo, "tag", "v1.1.0")
        other = self.root / "other"
        self.scratch(other, "some other server")

        self.assertEqual(self.source(env={"GIT_DIR": str(other / ".git")}), "release")


if __name__ == "__main__":
    unittest.main()
