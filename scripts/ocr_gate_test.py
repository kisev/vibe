#!/usr/bin/env python3
"""Tests for the native range OCR push gate."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent / "ocr_gate.py"

# A git hook runner exports its host repository's variables; scratch repos must
# not inherit them or their commits land in the host's index.
for _name in (
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_COMMON_DIR",
    "GIT_PREFIX",
):
    os.environ.pop(_name, None)


STUB = """#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
args = sys.argv[1:]
log = os.environ.get("STUB_LOG")
if log:
    Path(log).open("a", encoding="utf-8").write(json.dumps(args) + "\\n")
mode = os.environ.get("STUB_MODE", "clean")
out = Path(args[args.index("--output") + 1]) if "--output" in args else None
base = {"session_id": "stub-session", "summary": {"comments": 0}, "tool_calls": {"total": 1, "failure": 0}}
if mode == "clean":
    payload = {**base, "status": "complete", "comments": []}
elif mode == "low":
    payload = {**base, "status": "complete", "comments": [{"path": "a.txt", "start_line": 1, "severity": "low", "content": "nit"}]}
elif mode == "medium":
    payload = {**base, "status": "complete", "comments": [{"path": "a.txt", "start_line": 1, "severity": "medium", "content": "fix the thing"}]}
elif mode == "failed":
    payload = {**base, "status": "failed", "message": "Review failed: provider error", "comments": None}
elif mode == "partial":
    payload = {**base, "status": "complete", "session_id": None, "comments": [], "summary": {"comments": 0, "failed_files": 1}, "tool_calls": {"total": 4, "failure": 1}}
elif mode == "resumable":
    if "--resume" in args:
        payload = {**base, "status": "complete", "comments": []}
    else:
        payload = {**base, "status": "partial", "session_id": "stub-resume", "comments": [], "summary": {"comments": 0, "failed_files": 1}, "tool_calls": {"total": 4, "failure": 0}, "manifest": {"terminal_state": "partial"}}
        if out:
            out.write_text(json.dumps(payload), encoding="utf-8")
        sys.exit(1)
elif mode == "toolfail":
    payload = {**base, "status": "complete", "comments": [], "summary": {"comments": 0, "failed_files": 0}, "tool_calls": {"total": 4, "failure": 1}}
elif mode == "allfail":
    payload = {**base, "status": "complete", "comments": [], "tool_calls": {"total": 3, "failure": 3}}
elif mode == "exit1":
    if out:
        out.write_text(json.dumps({**base, "status": "complete", "comments": []}), encoding="utf-8")
    sys.stderr.write("provider exploded\\n")
    sys.exit(1)
elif mode == "nojson":
    sys.exit(0)
else:
    raise SystemExit(f"unknown STUB_MODE {mode}")
if out:
    out.write_text(json.dumps(payload), encoding="utf-8")
"""


def git(cwd: Path, *args: str) -> str:
    result = subprocess.run(
        ["git", *args], cwd=cwd, capture_output=True, text=True, check=True
    )
    return result.stdout.strip()


class GateTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        base = Path(self.tmp.name)
        self.remote = base / "remote.git"
        self.repo = base / "repo"
        subprocess.run(["git", "init", "--bare", str(self.remote)], check=True, capture_output=True)
        subprocess.run(["git", "init", "-b", "main", str(self.repo)], check=True, capture_output=True)
        git(self.repo, "config", "user.email", "test@example.com")
        git(self.repo, "config", "user.name", "Test")
        self.write("a.txt", "one\n")
        git(self.repo, "add", "a.txt")
        git(self.repo, "commit", "-m", "Initial")
        self.base_sha = git(self.repo, "rev-parse", "HEAD")
        git(self.repo, "remote", "add", "origin", str(self.remote))
        git(self.repo, "push", "-u", "origin", "main")
        self.log = base / "ocr.log"
        self.stub = base / "ocr-stub"
        self.stub.write_text(STUB, encoding="utf-8")
        self.stub.chmod(0o755)

    def write(self, name: str, content: str) -> None:
        (self.repo / name).write_text(content, encoding="utf-8")

    def commit(self, name: str, content: str, message: str = "Change") -> str:
        self.write(name, content)
        git(self.repo, "add", name)
        git(self.repo, "commit", "-m", message)
        return git(self.repo, "rev-parse", "HEAD")

    def run_gate(self, mode: str = "clean", extra: dict | None = None) -> subprocess.CompletedProcess[str]:
        env = {
            **os.environ,
            "OCR_GATE_OCR": str(self.stub),
            "STUB_MODE": mode,
            "STUB_LOG": str(self.log),
        }
        if extra:
            env.update(extra)
        return subprocess.run(
            [sys.executable, str(SCRIPT)],
            cwd=self.repo,
            env=env,
            capture_output=True,
            text=True,
            check=False,
        )

    def calls(self) -> list[list[str]]:
        if not self.log.exists():
            return []
        return [json.loads(line) for line in self.log.read_text(encoding="utf-8").splitlines()]

    def test_nothing_to_review_passes_without_ocr(self) -> None:
        result = self.run_gate(extra={"OCR_GATE_OCR": "/nonexistent/ocr"})
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("nothing to review", result.stdout)
        self.assertEqual(self.calls(), [])

    def test_reviews_unpushed_range_once_not_per_commit(self) -> None:
        self.commit("a.txt", "two\n", "First")
        head = self.commit("b.txt", "three\n", "Second")
        result = self.run_gate("clean")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        calls = self.calls()
        self.assertEqual(len(calls), 1)
        args = calls[0]
        self.assertIn("--from", args)
        self.assertIn("--to", args)
        self.assertEqual(args[args.index("--from") + 1], self.base_sha)
        self.assertEqual(args[args.index("--to") + 1], head)
        self.assertNotIn("--commit", args)
        self.assertIn("--effort", args)
        self.assertIn("medium", args)
        state = json.loads(
            (self.repo / ".git" / "ocr-gate" / "state.json").read_text(encoding="utf-8")
        )
        self.assertEqual(state["branches"]["refs/heads/main"]["reviewed_tip"], head)
        self.assertEqual(state["branches"]["refs/heads/main"]["verdict"], "clean")

    def test_cached_clean_verdict_skips_second_review(self) -> None:
        head = self.commit("a.txt", "two\n")
        self.assertEqual(self.run_gate("clean").returncode, 0)
        result = self.run_gate("medium")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("cached clean", result.stdout)
        self.assertIn(f"{self.base_sha[:8]}..{head[:8]}", result.stdout)
        self.assertEqual(len(self.calls()), 1)

    def test_medium_finding_refuses_and_is_cached_for_same_head(self) -> None:
        head = self.commit("a.txt", "two\n")
        result = self.run_gate("medium")
        self.assertEqual(result.returncode, 1)
        self.assertIn("a.txt:1 [medium] fix the thing", result.stdout)
        self.assertIn("refused", result.stdout)
        calls = len(self.calls())
        again = self.run_gate("clean")
        self.assertEqual(again.returncode, 1)
        self.assertIn("cached verdict", again.stdout)
        self.assertIn(f"{self.base_sha[:8]}..{head[:8]}", again.stdout)
        self.assertEqual(len(self.calls()), calls)

    def test_blocked_range_stays_the_review_subject_until_clean(self) -> None:
        self.commit("a.txt", "two\n")
        self.assertEqual(self.run_gate("medium").returncode, 1)
        second = self.commit("a.txt", "three\n", "Fix")
        result = self.run_gate("clean")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        args = self.calls()[-1]
        # A blocked verdict does not advance the reviewed tip: an unrelated new
        # commit must not make the old blocking finding disappear unseen.
        self.assertEqual(args[args.index("--from") + 1], self.base_sha)
        self.assertEqual(args[args.index("--to") + 1], second)
        self.assertIn("cached clean verdict", self.run_gate("medium").stdout)

    def test_clean_verdict_advances_the_tip_so_a_new_commit_reviews_only_its_delta(self) -> None:
        first = self.commit("a.txt", "two\n")
        self.assertEqual(self.run_gate("clean").returncode, 0)
        second = self.commit("b.txt", "three\n", "Next")
        result = self.run_gate("clean")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        args = self.calls()[-1]
        self.assertEqual(args[args.index("--from") + 1], first)
        self.assertEqual(args[args.index("--to") + 1], second)

    def test_low_findings_print_and_pass(self) -> None:
        self.commit("a.txt", "two\n")
        result = self.run_gate("low")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("a.txt:1 [low] nit", result.stdout)
        self.assertIn("clean (1 low)", result.stdout)

    def test_failures_refuse_and_do_not_record_a_verdict(self) -> None:
        self.commit("a.txt", "two\n")
        for mode, needle in (
            ("failed", "Review failed"),
            ("partial", "incomplete review"),
            ("allfail", "every tool call failed"),
            ("exit1", "exited with status 1"),
            ("nojson", "no JSON output"),
        ):
            with self.subTest(mode=mode):
                first = self.run_gate(mode)
                self.assertEqual(first.returncode, 1, first.stdout)
                self.assertIn("review NOT run", first.stdout)
                self.assertIn(needle, first.stdout)
                self.assertFalse((self.repo / ".git" / "ocr-gate" / "state.json").exists())
                before = len(self.calls())
                second = self.run_gate(mode)
                self.assertEqual(second.returncode, 1)
                self.assertEqual(len(self.calls()), before + 1)

    def test_incomplete_review_resumes_only_the_failed_files(self) -> None:
        self.commit("a.txt", "two\n")
        result = self.run_gate("resumable")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        calls = self.calls()
        self.assertEqual(len(calls), 2)
        self.assertIn("--resume", calls[1])
        self.assertEqual(calls[1][calls[1].index("--resume") + 1], "stub-resume")
        self.assertIn("resuming only the failed files", result.stdout)

    def test_isolated_tool_failure_on_a_complete_review_warns_and_passes(self) -> None:
        self.commit("a.txt", "two\n")
        result = self.run_gate("toolfail")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("tool calls failed", result.stdout)
        self.assertIn("clean", result.stdout)

    def test_first_push_without_a_remote_base_reviews_the_root_commit(self) -> None:
        repo = Path(self.tmp.name) / "fresh"
        subprocess.run(["git", "init", "-b", "main", str(repo)], check=True, capture_output=True)
        git(repo, "config", "user.email", "test@example.com")
        git(repo, "config", "user.name", "Test")
        (repo / "a.txt").write_text("one\n", encoding="utf-8")
        git(repo, "add", "a.txt")
        git(repo, "commit", "-m", "Initial")
        head = git(repo, "rev-parse", "HEAD")
        log = Path(self.tmp.name) / "fresh.log"
        result = subprocess.run(
            [sys.executable, str(SCRIPT)],
            cwd=repo,
            env={**os.environ, "OCR_GATE_OCR": str(self.stub), "STUB_MODE": "clean", "STUB_LOG": str(log)},
            capture_output=True,
            text=True,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(json.loads(log.read_text(encoding="utf-8").splitlines()[0])[1:3], ["--commit", head])

    def test_missing_ocr_refuses(self) -> None:
        self.commit("a.txt", "two\n")
        result = self.run_gate(extra={"OCR_GATE_OCR": "/nonexistent/ocr"})
        self.assertEqual(result.returncode, 1)
        self.assertIn("review NOT run", result.stdout)

    def test_rewritten_history_reviews_full_range_again(self) -> None:
        self.commit("a.txt", "two\n")
        self.assertEqual(self.run_gate("clean").returncode, 0)
        git(self.repo, "reset", "--hard", "HEAD~1")
        new_head = self.commit("a.txt", "rewritten\n")
        result = self.run_gate("clean")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        args = self.calls()[-1]
        self.assertEqual(args[args.index("--from") + 1], self.base_sha)
        self.assertEqual(args[args.index("--to") + 1], new_head)

    def test_state_lives_in_the_common_git_dir(self) -> None:
        worktree = Path(self.tmp.name) / "worktree"
        git(self.repo, "worktree", "add", "-b", "side", str(worktree))
        (worktree / "a.txt").write_text("side\n", encoding="utf-8")
        git(worktree, "add", "a.txt")
        git(worktree, "commit", "-m", "Side")
        env = {**os.environ, "OCR_GATE_OCR": str(self.stub), "STUB_MODE": "clean", "STUB_LOG": str(self.log)}
        result = subprocess.run(
            [sys.executable, str(SCRIPT)], cwd=worktree, env=env, capture_output=True, text=True
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertTrue((self.repo / ".git" / "ocr-gate" / "state.json").exists())
        self.assertFalse((self.repo / ".git" / "worktrees" / worktree.name / "ocr-gate").exists())


if __name__ == "__main__":
    unittest.main()
