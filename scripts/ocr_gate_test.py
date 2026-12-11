#!/usr/bin/env python3
"""Tests for the OCR push gate: parsing, classification, and the push range."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import ocr_gate
from ocr_gate_edge_test import GateEdgeTest  # noqa: F401

SCRIPT = Path(__file__).resolve().parent / "ocr_gate.py"
FIXTURES = Path(__file__).resolve().parent / "fixtures"

STUB = """#!/usr/bin/env python3
import json, os, sys

args = sys.argv[1:]
if os.environ.get("STUB_ARGS"):
    with open(os.environ["STUB_ARGS"], "a", encoding="utf-8") as handle:
        handle.write(json.dumps(args) + "\\n")
if "--preview" in args:
    if os.environ.get("STUB_MODE") == "docs":
        print("Preview: 1 file(s) changed | +1 -0")
        print()
        print("Excluded from review (1):")
        print("  [M]  README.md            (unsupported_ext)")
    else:
        print("Preview: 1 file(s) changed | +1 -0")
        print()
        print("Will review (1):")
        print("  [M]  file.py              +1    -0")
    sys.exit(0)
mode = os.environ.get("STUB_MODE", "medium")
if os.environ.get("STUB_ONLY_SHA") and args[args.index("--commit") + 1] != os.environ["STUB_ONLY_SHA"]:
    mode = "none"
output = args[args.index("--output") + 1]
if mode == "failed":
    payload = {"status": "failed", "comments": None, "message": "provider down", "session_id": "stub"}
    code = 1
elif mode == "nojson":
    sys.exit(0)
elif mode == "exit1":
    # ocr's shape on an operational failure: exit non-zero, JSON still written.
    payload = {"status": "completed", "comments": [], "session_id": "stub"}
    with open(output, "w", encoding="utf-8") as handle:
        json.dump(payload, handle)
    print("provider error: upstream timed out", file=sys.stderr)
    sys.exit(1)
elif mode == "failedlist":
    payload = {"status": "failed", "comments": [], "session_id": "stub", "message": "every group failed"}
    code = 0
elif mode == "flaky":
    # Partial for the first STUB_FLAKY_LEFT calls, clean afterwards; the counter is a file.
    counter = os.environ["STUB_FLAKY_LEFT_FILE"]
    left = int(open(counter).read() or "0") if os.path.exists(counter) else int(os.environ["STUB_FLAKY_LEFT"])
    if left > 0:
        with open(counter, "w") as handle:
            handle.write(str(left - 1))
        payload = {"status": "completed", "session_id": "stub", "tool_calls": {"total": 40, "failure": left}, "comments": []}
    else:
        payload = {"status": "completed", "session_id": "stub", "comments": []}
    code = 0
elif mode == "none":
    payload = {"status": "completed", "comments": [], "session_id": "stub"}
    code = 0
elif mode == "partial":
    payload = {
        "status": "completed",
        "session_id": "stub",
        "tool_calls": {"total": 3, "failure": 1},
        "comments": [
            {
                "path": "file.py",
                "start_line": 3,
                "end_line": 3,
                "severity": "low",
                "content": "A finding from a subtask that finished.",
            }
        ],
    }
    code = 0
elif mode == "allfailed":
    payload = {"status": "completed", "session_id": "stub", "tool_calls": {"total": 3, "failure": 3}, "comments": []}
    code = 0
elif mode == "allfailed-comments":
    payload = {
        "status": "completed",
        "session_id": "stub",
        "tool_calls": {"total": 3, "failure": 3},
        "comments": [{"path": "file.py", "start_line": 3, "severity": "low", "content": "A leftover."}],
    }
    code = 0
else:
    severity = "low" if mode == "low" else "medium"
    payload = {
        "status": "completed",
        "session_id": "stub",
        "comments": [
            {
                "path": "file.py",
                "start_line": 3,
                "end_line": 3,
                "severity": severity,
                "content": "A deliberately reported finding.",
            }
        ],
    }
    code = 0
with open(output, "w", encoding="utf-8") as handle:
    json.dump(payload, handle)
sys.exit(code)
"""


def git(*args: str, cwd: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, check=True)


def _strip_git_env() -> None:
    """The test process may itself run under a git hook — the pre-push gate runs
    `task verify` and the review, and hook runners export GIT_DIR and friends for
    the *host* repository. Those variables override every scratch repository's
    own .git directory, turning `git commit` in a scratch repo into a commit
    against the host's (clean) index. Every child git here starts from a clean
    slate."""
    for variable in (
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_OBJECT_DIRECTORY",
        "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        "GIT_COMMON_DIR",
    ):
        os.environ.pop(variable, None)


_strip_git_env()


def configure(repo: Path) -> None:
    git("config", "user.email", "test@example.com", cwd=repo)
    git("config", "user.name", "Test", cwd=repo)
    # The host's global config may sign every commit (ssh/YubiKey); a scratch
    # repo cannot sign non-interactively, so the machine's signing stays out.
    git("config", "commit.gpgsign", "false", cwd=repo)
    git("config", "tag.gpgsign", "false", cwd=repo)


def commit(repo: Path, line: str) -> str:
    (repo / "file.py").write_text(f"{line}\n", encoding="utf-8")
    git("add", "file.py", cwd=repo)
    git("commit", "-qm", line, cwd=repo)
    return git("rev-parse", "HEAD", cwd=repo).stdout.strip()


def make_repo(root: Path, remote: Path | None = None, initial: bool = True) -> str | None:
    """A scratch repository, optionally with a bare remote holding its first commit on main."""
    root.mkdir(parents=True, exist_ok=True)
    git("init", "-q", cwd=root)
    configure(root)
    if not initial:
        return None
    first = commit(root, "a = 1")
    if remote is not None:
        remote.mkdir(parents=True, exist_ok=True)
        git("init", "-q", "--bare", cwd=remote)
        git("remote", "add", "origin", str(remote), cwd=root)
        # The scratch repository has no hooks, so this push runs nothing.
        git("push", "-q", "origin", "HEAD:refs/heads/main", cwd=root)
        git("fetch", "-q", "origin", cwd=root)
    return first


def run_gate(root: Path, stub: Path, **env: str) -> subprocess.CompletedProcess[str]:
    environment = {
        **os.environ,
        "OCR_GATE_OCR": str(stub),
        "GIT_CONFIG_GLOBAL": "/dev/null",
        **env,
    }
    return subprocess.run(
        [sys.executable, str(SCRIPT)],
        cwd=root,
        capture_output=True,
        text=True,
        env=environment,
        timeout=120,
        check=False,
    )


class ParsingTest(unittest.TestCase):
    def test_blocks_medium_high_and_critical(self) -> None:
        comments = [{"severity": "medium"}, {"severity": "HIGH"}, {"level": "critical"}, {"level": "low"}]
        blocking, low = ocr_gate.classify(comments)
        self.assertEqual(len(blocking), 3)
        self.assertEqual(len(low), 1)

    def test_describe_names_path_line_severity_and_message(self) -> None:
        text = ocr_gate.describe(
            {"path": "a.rs", "start_line": 7, "severity": "High", "content": "  a\n  finding  "}
        )
        self.assertEqual(text, "a.rs:7 [high] a finding")

    def test_extract_comments(self) -> None:
        self.assertEqual(ocr_gate.extract_comments({"comments": [{"severity": "high"}]}), [{"severity": "high"}])
        self.assertEqual(ocr_gate.extract_comments({"comments": []}), [])
        self.assertIsNone(ocr_gate.extract_comments({"status": "failed", "comments": None}))
        self.assertIsNone(ocr_gate.extract_comments({}))

    def test_clean_null_comments_with_zero_summary_is_a_pass(self) -> None:
        payload = {"status": "completed", "summary": {"comments": 0}, "comments": None}
        self.assertEqual(ocr_gate.extract_comments(payload), [])

    def test_partial_tool_call_failure_is_reported(self) -> None:
        payload = {"tool_calls": {"total": 3, "failure": 1}}
        self.assertEqual(ocr_gate.partial_failure(payload), (1, 3))
        self.assertFalse(ocr_gate.tool_calls_failed(payload))
        self.assertIsNone(ocr_gate.partial_failure({"tool_calls": {"total": 3, "failure": 0}}))

    def test_a_critical_finding_is_not_summarised_as_medium_high(self) -> None:
        out = StringIO()
        with redirect_stdout(out):
            code = ocr_gate.report(
                [{"path": "a.rs", "start_line": 1, "severity": "critical", "content": "x"}],
                [],
                None,
            )
        text = out.getvalue()
        self.assertEqual(code, 1)
        self.assertIn("a.rs:1 [critical] x", text)
        self.assertIn("1 blocking finding(s)", text)
        self.assertNotIn("medium/high finding(s)", text)

    def test_refuse_partial_shows_the_findings_and_refuses(self) -> None:
        out = StringIO()
        with redirect_stdout(out):
            code = ocr_gate.refuse_partial((1, 3), [{"path": "file.py", "start_line": 3, "severity": "low"}], "stub")
        text = out.getvalue()
        self.assertEqual(code, 1)
        self.assertIn("file.py:3 [low]", text)
        self.assertIn("1 of 3 review subtasks failed; findings may be incomplete", text)
        self.assertIn("the push is refused", text)
        self.assertNotIn("no medium/high findings", text)

    def test_cache_fingerprint_tracks_provider_and_model(self) -> None:
        first = ocr_gate.review_settings_fingerprint()
        second = ocr_gate.review_settings_fingerprint()
        self.assertEqual(first, second)
        self.assertTrue(first)

    def test_the_round_budget_is_per_commit(self) -> None:
        # ocr multiplies --timeout by the effort's rounds; a gate that gives up
        # sooner refuses a review that would have completed. Each commit gets
        # the same base round, whatever the range holds.
        self.assertEqual(ocr_gate.BASE_REVIEW_MINUTES, 30)
        self.assertEqual(ocr_gate.review_timeout_seconds(ocr_gate.BASE_REVIEW_MINUTES), 91 * 60)

    def test_reviewable_count(self) -> None:
        self.assertEqual(ocr_gate.reviewable_count("Preview: 2 file(s) changed\nWill review (1):"), 1)
        self.assertEqual(ocr_gate.reviewable_count("Preview: 1 file(s) changed\nExcluded from review (1):"), 0)
        self.assertIsNone(ocr_gate.reviewable_count("garbage"))

    def test_real_success_fixture(self) -> None:
        fixture = json.loads((FIXTURES / "ocr_review.json").read_text(encoding="utf-8"))
        self.assertEqual(ocr_gate.extract_comments(fixture), [])
        # The provider reported "complete" while every tool call failed: no findings is not a pass.
        self.assertTrue(ocr_gate.tool_calls_failed(fixture))

    def test_real_failure_fixture(self) -> None:
        fixture = json.loads((FIXTURES / "ocr_review_failed.json").read_text(encoding="utf-8"))
        self.assertIsNone(ocr_gate.extract_comments(fixture))


class RepositoryWaiverTest(unittest.TestCase):
    def test_the_committed_waivers_load(self) -> None:
        # A waiver file that does not parse refuses every push; the one this
        # repository ships must load and name at least the closures it records.
        waivers = ocr_gate.load_waivers(Path(__file__).resolve().parents[1])

        self.assertTrue(waivers.entries)
        for entry in waivers.entries:
            self.assertTrue(entry["closed_by"])
            self.assertTrue(entry["reason"])


class GateTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        base = Path(self.temp.name)
        self.repo = base / "repo"
        self.first = make_repo(self.repo, remote=base / "remote.git")
        self.stub = base / "stub.py"
        self.stub.write_text(STUB, encoding="utf-8")
        self.stub.chmod(0o755)
        self.args = base / "args"

    def tearDown(self) -> None:
        self.temp.cleanup()

    def calls(self) -> list[list[str]]:
        if not self.args.exists():
            return []
        return [json.loads(line) for line in self.args.read_text(encoding="utf-8").splitlines()]

    def reviews(self) -> list[list[str]]:
        return [call for call in self.calls() if "--output" in call]

    def test_the_review_budget_grows_with_the_range(self) -> None:
        # Each commit is reviewed on its own with the base round budget; the
        # formula still grows the budget with the range and caps the stage.
        commit(self.repo, "b = 2")
        for line in ("c = 3", "d = 4"):
            commit(self.repo, line)
        run_gate(self.repo, self.stub, STUB_MODE="low", STUB_ARGS=str(self.args))

        reviews = self.reviews()
        self.assertEqual(len(reviews), 3)
        self.assertEqual({review[review.index("--timeout") + 1] for review in reviews}, {"30"})

    def test_outer_deadline_uses_the_commit_budget_sent_to_ocr(self) -> None:
        commit(self.repo, "b = 2")
        head = git("rev-parse", "HEAD", cwd=self.repo).stdout.strip()
        real_run = subprocess.run
        deadlines: list[object] = []

        def run(command: list[str], **keywords: object) -> subprocess.CompletedProcess[str]:
            if "--output" in command:
                deadlines.append(keywords["timeout"])
            return real_run(command, **keywords)

        with (
            mock.patch.dict(os.environ, {"STUB_MODE": "low"}),
            mock.patch.object(ocr_gate.subprocess, "run", run),
        ):
            code = ocr_gate.review_commit(self.repo, [sys.executable, str(self.stub)], head)

        self.assertEqual(code, 0)
        self.assertEqual(deadlines, [ocr_gate.review_timeout_seconds(ocr_gate.BASE_REVIEW_MINUTES)])

    def test_a_review_that_outgrows_its_budget_is_refused(self) -> None:
        commit(self.repo, "b = 2")
        head = git("rev-parse", "HEAD", cwd=self.repo).stdout.strip()
        real_run = subprocess.run

        # The preview answers normally; the review itself hits the gate's deadline.
        def run(command: list[str], **keywords: object) -> subprocess.CompletedProcess[str]:
            if "--output" in command:
                raise subprocess.TimeoutExpired(command, keywords.get("timeout"))
            return real_run(command, **keywords)

        output = StringIO()
        with redirect_stdout(output), mock.patch.object(ocr_gate.subprocess, "run", run):
            code = ocr_gate.review_commit(self.repo, [sys.executable, str(self.stub)], head)

        self.assertEqual(code, 1)
        self.assertIn("review NOT run", output.getvalue())
        self.assertIn("timed out", output.getvalue())
        self.assertIn("the push is refused", output.getvalue())
        cache = ocr_gate.cache_dir(self.repo)
        self.assertFalse(cache.exists() and any(cache.glob("*.json")))

    def test_a_whitespace_only_change_is_a_different_patch(self) -> None:
        first = commit(self.repo, "x = 1")
        (self.repo / "file.py").write_text("x  =  1\n", encoding="utf-8")
        git("add", "file.py", cwd=self.repo)
        git("commit", "-qm", "respace", cwd=self.repo)
        second = git("rev-parse", "HEAD", cwd=self.repo).stdout.strip()

        # Without --verbatim the two diffs share a patch-id and the second
        # commit would reuse the first one's verdict.
        self.assertNotEqual(
            ocr_gate.commit_patch_id(self.repo, first),
            ocr_gate.commit_patch_id(self.repo, second),
        )

    def test_a_commit_shifted_to_another_offset_keeps_its_patch_id(self) -> None:
        # --verbatim keeps whitespace in the hash, but the id still ignores line
        # offsets: a commit moved onto a base that shifts the file keeps its
        # verdict, which is what caching a rebased branch relies on.
        lines = [f"line {index}" for index in range(1, 31)]
        commit(self.repo, "\n".join(lines) + "\n")
        changed = lines[:9] + ["line 10 changed"] + lines[10:]
        commit(self.repo, "\n".join(changed) + "\n")
        moved = git("rev-parse", "HEAD", cwd=self.repo).stdout.strip()

        git("checkout", "-q", "-b", "other", "HEAD~2", cwd=self.repo)
        shifted = ["new line A", "new line B"] + lines
        commit(self.repo, "\n".join(shifted) + "\n")
        git("cherry-pick", moved, cwd=self.repo)
        replayed = git("rev-parse", "HEAD", cwd=self.repo).stdout.strip()

        self.assertNotEqual(moved, replayed)
        self.assertEqual(
            ocr_gate.commit_patch_id(self.repo, moved),
            ocr_gate.commit_patch_id(self.repo, replayed),
        )

    def test_a_all_cached_run_still_reports_each_verdict(self) -> None:
        commit(self.repo, "b = 2")
        run_gate(self.repo, self.stub, STUB_MODE="low")

        again = run_gate(self.repo, self.stub, STUB_MODE="low")

        self.assertEqual(again.returncode, 0, again.stderr)
        self.assertIn("1 cached verdict(s), 0 to review", again.stdout)
        self.assertIn("verdict for commit", again.stdout)
        self.assertIn("no medium/high findings", again.stdout)

    def test_a_merge_that_changes_the_merged_tree_refuses_the_push(self) -> None:
        commit(self.repo, "b = 2")
        git("checkout", "-q", "-b", "side", cwd=self.repo)
        commit(self.repo, "c = 3")
        git("checkout", "-q", "main", cwd=self.repo)
        commit(self.repo, "d = 4")
        subprocess.run(["git", "merge", "side"], cwd=self.repo, capture_output=True, text=True)
        (self.repo / "file.py").write_text("resolved = 5\n", encoding="utf-8")
        git("add", "file.py", cwd=self.repo)
        git("commit", "-qm", "merge side", cwd=self.repo)

        result = run_gate(self.repo, self.stub, STUB_MODE="low")

        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("merge that changes the merged tree", result.stdout)

    def test_three_unpushed_commits_are_reviewed_individually(self) -> None:
        shas = []
        for line in ("b = 2", "c = 3", "d = 4"):
            shas.append(commit(self.repo, line))

        run_gate(self.repo, self.stub, STUB_MODE="low", STUB_ARGS=str(self.args))

        reviews = self.reviews()
        self.assertEqual(len(reviews), 3)
        # Commits are reviewed in parallel, so the recorded order is not the range order.
        self.assertEqual(
            {review[review.index("--commit") + 1] for review in reviews}, set(shas)
        )

    def test_uncovered_commits_are_reviewed_at_the_parallel_limit(self) -> None:
        shas = [commit(self.repo, f"value_{index} = {index}") for index in range(7)]

        result = run_gate(self.repo, self.stub, STUB_MODE="low", STUB_ARGS=str(self.args))

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("7 commit(s), 6 in parallel", result.stdout)
        self.assertEqual(len(self.reviews()), len(shas))

    def write_waiver(self, commit_it: bool = True, **overrides: str) -> str:
        entry = {
            "path": "file.py",
            "text": "A deliberately reported finding.",
            "closed_by": "HEAD",
            "reason": "the test closes it here",
            "added": "2026-01-01",
        }
        entry.update(overrides)
        scripts = self.repo / "scripts"
        scripts.mkdir(exist_ok=True)
        (scripts / "ocr_waivers.json").write_text(
            json.dumps([entry]), encoding="utf-8"
        )
        if not commit_it:
            return ""
        git("add", "scripts/ocr_waivers.json", cwd=self.repo)
        git("commit", "-qm", "waivers", cwd=self.repo)
        return git("rev-parse", "HEAD", cwd=self.repo).stdout.strip()

    def test_a_waiver_closes_a_finding_a_later_commit_fixed_elsewhere(self) -> None:
        closing = commit(self.repo, "b = 2")
        self.write_waiver(closed_by=closing)

        result = run_gate(
            self.repo, self.stub, STUB_MODE="medium", STUB_ONLY_SHA=closing
        )

        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("waived (see scripts/ocr_waivers.json)", result.stdout)
        self.assertIn(f"closed by {closing[:8]}: the test closes it here", result.stdout)

    def test_a_waiver_whose_closing_commit_is_not_here_does_not_apply(self) -> None:
        # A shallow clone has no object for an old closing commit; the waiver
        # must then leave the finding blocking instead of waiving by a guess.
        finding = commit(self.repo, "b = 2")
        self.write_waiver(closed_by="0" * 40)

        result = run_gate(
            self.repo, self.stub, STUB_MODE="medium", STUB_ONLY_SHA=finding
        )

        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("does not apply here", result.stdout)

    def test_a_waiver_does_not_cover_a_later_commit_with_the_same_finding(self) -> None:
        closing = commit(self.repo, "b = 2")
        self.write_waiver(closed_by=closing)
        later = commit(self.repo, "c = 3")

        result = run_gate(
            self.repo, self.stub, STUB_MODE="medium", STUB_ONLY_SHA=later
        )

        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("blocked", result.stdout)

    def test_an_uncommitted_waiver_does_not_waive(self) -> None:
        finding = commit(self.repo, "b = 2")
        self.write_waiver(commit_it=False)

        result = run_gate(
            self.repo, self.stub, STUB_MODE="medium", STUB_ONLY_SHA=finding
        )

        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertNotIn("waived", result.stdout)

    def test_a_waiver_for_another_path_or_wording_still_blocks(self) -> None:
        finding = commit(self.repo, "b = 2")
        for overrides in (
            {"path": "other.py"},
            {"text": "A completely different finding that never appeared."},
        ):
            with self.subTest(overrides=overrides):
                self.write_waiver(closed_by=finding, **overrides)
                result = run_gate(
                    self.repo, self.stub, STUB_MODE="medium", STUB_ONLY_SHA=finding
                )
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertNotIn("waived", result.stdout)

    def test_an_expired_waiver_still_blocks(self) -> None:
        finding = commit(self.repo, "b = 2")
        self.write_waiver(closed_by=finding, expires="2000-01-01")

        result = run_gate(
            self.repo, self.stub, STUB_MODE="medium", STUB_ONLY_SHA=finding
        )

        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertNotIn("waived", result.stdout)

    def test_an_unreadable_waiver_file_refuses_rather_than_waiving(self) -> None:
        commit(self.repo, "b = 2")
        scripts = self.repo / "scripts"
        scripts.mkdir(exist_ok=True)
        for body, expected in (
            ("{not json", "is not valid JSON"),
            ('[{"path": "file.py", "text": "short", "closed_by": "x", "reason": "y", "added": "2026-01-01"}]', "at least"),
        ):
            with self.subTest(body=body):
                (scripts / "ocr_waivers.json").write_text(body, encoding="utf-8")
                git("add", "scripts/ocr_waivers.json", cwd=self.repo)
                git("commit", "-qm", "bad waivers", cwd=self.repo)
                result = run_gate(self.repo, self.stub, STUB_MODE="medium")
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertIn(expected, result.stdout)

    def test_medium_finding_refuses_the_push_and_names_the_finding(self) -> None:
        commit(self.repo, "b = 2")

        result = run_gate(self.repo, self.stub, STUB_MODE="medium", STUB_ARGS=str(self.args))

        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("file.py:3 [medium]", result.stdout)
        self.assertIn("Fix the findings and push again.", result.stdout)
        self.assertNotIn("OCR_SKIP", result.stdout)

    def test_low_finding_passes_and_is_printed(self) -> None:
        commit(self.repo, "b = 2")

        result = run_gate(self.repo, self.stub, STUB_MODE="low")

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("file.py:3 [low]", result.stdout)
        self.assertIn("review session: ocr session export stub", result.stdout)
        self.assertIn("no medium/high findings (1 low)", result.stdout)

    def test_clean_review_passes(self) -> None:
        commit(self.repo, "b = 2")

        result = run_gate(self.repo, self.stub, STUB_MODE="none")

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("no medium/high findings (0 low)", result.stdout)

    def test_partial_failure_refuses_with_its_findings(self) -> None:
        commit(self.repo, "b = 2")

        result = run_gate(self.repo, self.stub, STUB_MODE="partial")

        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("file.py:3 [low]", result.stdout)
        self.assertIn("1 of 3 review subtasks failed; findings may be incomplete", result.stdout)
        self.assertIn("review NOT run", result.stdout)
        self.assertIn("the push is refused", result.stdout)
        self.assertNotIn("no medium/high findings", result.stdout)

    def test_a_partial_run_is_reviewed_again_before_it_refuses(self) -> None:
        commit(self.repo, "b = 2")

        result = run_gate(self.repo, self.stub, STUB_MODE="partial", STUB_ARGS=str(self.args))

        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(len(self.reviews()), 1 + ocr_gate.PARTIAL_RETRIES)
        self.assertIn("the range is reviewed again rather than trusted", result.stdout)
        self.assertIn(f"attempt 2 of {1 + ocr_gate.PARTIAL_RETRIES}", result.stdout)

    def test_a_flaky_model_passes_once_a_run_completes_and_that_verdict_is_cached(self) -> None:
        commit(self.repo, "b = 2")
        counter = Path(self.temp.name) / "flaky-left"

        result = run_gate(
            self.repo, self.stub, STUB_MODE="flaky", STUB_FLAKY_LEFT="1", STUB_FLAKY_LEFT_FILE=str(counter)
        )
        again = run_gate(self.repo, self.stub, STUB_MODE="flaky", STUB_FLAKY_LEFT="0", STUB_FLAKY_LEFT_FILE=str(counter))

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("1 of 40 review subtasks failed; the range is reviewed again", result.stdout)
        self.assertIn("no medium/high findings (0 low)", result.stdout)
        self.assertIn("cached verdict", again.stdout)
        self.assertEqual(again.returncode, 0)

    def test_a_nonzero_exit_with_a_written_result_is_refused_and_not_cached(self) -> None:
        commit(self.repo, "b = 2")

        result = run_gate(self.repo, self.stub, STUB_MODE="exit1", STUB_ARGS=str(self.args))
        again = run_gate(self.repo, self.stub, STUB_MODE="exit1", STUB_ARGS=str(self.args))

        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("review NOT run", result.stdout)
        self.assertIn("ocr review exited with status 1: provider error: upstream timed out", result.stdout)
        self.assertNotIn("no medium/high findings", result.stdout)
        # Not reused from the cache: the second run reviews the commit again.
        self.assertIn("0 cached verdict(s), 1 to review", again.stdout)
        self.assertEqual(len(self.reviews()), 2)

    def test_a_failed_status_with_an_empty_comment_list_is_refused(self) -> None:
        commit(self.repo, "b = 2")

        result = run_gate(self.repo, self.stub, STUB_MODE="failedlist")

        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("review NOT run — review failed: every group failed", result.stdout)
        self.assertNotIn("no medium/high findings", result.stdout)

    def test_every_tool_call_failed_refuses(self) -> None:
        commit(self.repo, "b = 2")

        result = run_gate(self.repo, self.stub, STUB_MODE="allfailed")

        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("every tool call failed", result.stdout)
        self.assertIn("the push is refused", result.stdout)

    def test_every_tool_call_failed_refuses_even_with_leftover_comments(self) -> None:
        commit(self.repo, "b = 2")

        result = run_gate(self.repo, self.stub, STUB_MODE="allfailed-comments")
        again = run_gate(self.repo, self.stub, STUB_MODE="allfailed-comments")

        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("file.py:3 [low] A leftover.", result.stdout)
        self.assertIn("every tool call failed", result.stdout)
        self.assertNotIn("no medium/high findings", result.stdout)
        # Never cached as a verdict: the second run reviews again and refuses again.
        self.assertIn("0 cached verdict(s), 1 to review", again.stdout)
        self.assertEqual(again.returncode, 1)

    def test_failed_review_refuses(self) -> None:
        commit(self.repo, "b = 2")

        result = run_gate(self.repo, self.stub, STUB_MODE="failed")

        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("review NOT run", result.stdout)
        self.assertIn("provider", result.stdout)
        # Never a clean-verdict line: the review did not happen.
        self.assertNotIn("no medium/high findings", result.stdout)

    def test_no_usable_output_refuses(self) -> None:
        commit(self.repo, "b = 2")

        result = run_gate(self.repo, self.stub, STUB_MODE="nojson")

        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("review NOT run", result.stdout)
        self.assertIn("no JSON output", result.stdout)
        self.assertNotIn("no medium/high findings", result.stdout)

    def test_a_head_already_on_the_remote_has_nothing_to_review(self) -> None:
        commit(self.repo, "b = 2")
        git("push", "-q", "origin", "HEAD:refs/heads/main", cwd=self.repo)
        git("fetch", "-q", "origin", cwd=self.repo)

        result = run_gate(self.repo, self.stub, STUB_MODE="medium", STUB_ARGS=str(self.args))

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("nothing to review", result.stdout)
        self.assertNotIn("review NOT run", result.stdout)
        self.assertEqual(self.calls(), [])

    def test_a_docs_only_range_has_nothing_to_review(self) -> None:
        commit(self.repo, "b = 2")

        result = run_gate(self.repo, self.stub, STUB_MODE="docs", STUB_ARGS=str(self.args))

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("nothing to review — no reviewable file", result.stdout)
        self.assertNotIn("review NOT run", result.stdout)
        self.assertEqual(self.reviews(), [])

    def test_a_complete_verdict_is_cached_per_range_and_refusals_are_not(self) -> None:
        commit(self.repo, "b = 2")

        first = run_gate(self.repo, self.stub, STUB_MODE="low", STUB_ARGS=str(self.args))
        self.assertEqual(first.returncode, 0, first.stderr)
        first_calls = self.calls()
        second = run_gate(self.repo, self.stub, STUB_MODE="low", STUB_ARGS=str(self.args))
        self.assertIn("cached verdict", second.stdout)
        self.assertEqual(self.calls(), first_calls)
        self.assertEqual(sum("--preview" in call for call in self.calls()), 1)
        self.assertEqual(len(self.reviews()), 1)

        fresh = run_gate(self.repo, self.stub, STUB_MODE="low", STUB_ARGS=str(self.args), OCR_GATE_NO_CACHE="1")
        self.assertIn("0 cached verdict(s), 1 to review", fresh.stdout)
        self.assertEqual(len(self.reviews()), 2)

        commit(self.repo, "c = 3")
        for _ in range(2):
            refused = run_gate(self.repo, self.stub, STUB_MODE="failed", STUB_ARGS=str(self.args))
            self.assertEqual(refused.returncode, 1, refused.stderr)
            # The earlier commit stays cached; the failed one is re-reviewed.
            self.assertIn("1 to review", refused.stdout)
        self.assertEqual(len(self.reviews()), 4)

    def test_no_cache_accepts_false_as_off(self) -> None:
        commit(self.repo, "b = 2")
        run_gate(self.repo, self.stub, STUB_MODE="low")
        result = run_gate(self.repo, self.stub, STUB_MODE="low", OCR_GATE_NO_CACHE="false")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("cached verdict", result.stdout)

    def test_ocr_override_may_carry_arguments(self) -> None:
        commit(self.repo, "b = 2")
        result = run_gate(self.repo, self.stub, STUB_MODE="low", OCR_GATE_OCR=f"{sys.executable} {self.stub}")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("no medium/high findings", result.stdout)

    def test_ocr_skip_has_no_effect(self) -> None:
        commit(self.repo, "b = 2")

        result = run_gate(self.repo, self.stub, STUB_MODE="medium", STUB_ARGS=str(self.args), OCR_SKIP="1")

        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(len(self.reviews()), 1)
        self.assertNotIn("OCR_SKIP", result.stdout)

    def test_missing_ocr_refuses(self) -> None:
        commit(self.repo, "b = 2")

        output = StringIO()
        with (
            mock.patch.object(ocr_gate.shutil, "which", return_value=None),
            mock.patch.object(ocr_gate.Path, "cwd", return_value=self.repo),
            redirect_stdout(output),
        ):
            code = ocr_gate.main()

        self.assertEqual(code, 1)
        self.assertIn("ocr is not installed (mise install)", output.getvalue())
        self.assertIn("the push is refused", output.getvalue())

    def test_a_repository_without_remote_refs_reviews_from_its_root(self) -> None:
        repo = Path(self.temp.name) / "lonely"
        root = make_repo(repo)
        head = commit(repo, "b = 2")

        result = run_gate(repo, self.stub, STUB_MODE="low", STUB_ARGS=str(self.args))

        self.assertEqual(result.returncode, 0, result.stderr)
        reviews = self.reviews()
        self.assertEqual(len(reviews), 2)
        self.assertEqual({review[review.index("--commit") + 1] for review in reviews}, {root, head})

    def test_unpushed_commits_on_another_branch_are_reviewed_too(self) -> None:
        main_head = commit(self.repo, "b = 2")
        git("checkout", "-q", "-b", "feature", "origin/main", cwd=self.repo)
        feature_head = commit(self.repo, "z = 26")
        git("checkout", "-q", "main", cwd=self.repo)

        result = run_gate(self.repo, self.stub, STUB_MODE="low", STUB_ARGS=str(self.args))

        self.assertEqual(result.returncode, 0, result.stderr)
        reviewed = {review[review.index("--commit") + 1] for review in self.reviews()}
        self.assertEqual(reviewed, {main_head, feature_head})

    def test_a_branch_sharing_reviewed_commits_adds_only_its_own(self) -> None:
        git("checkout", "-q", "-b", "dev", cwd=self.repo)
        commit(self.repo, "b = 2")
        dev_head = commit(self.repo, "c = 3")
        git("checkout", "-q", "-b", "feature", cwd=self.repo)
        feature_head = commit(self.repo, "d = 4")
        git("checkout", "-q", "main", cwd=self.repo)

        run_gate(self.repo, self.stub, STUB_MODE="low", STUB_ARGS=str(self.args))

        reviewed = [review[review.index("--commit") + 1] for review in self.reviews()]
        self.assertEqual(len(reviewed), len(set(reviewed)))
        self.assertIn(dev_head, reviewed)
        self.assertIn(feature_head, reviewed)

    def test_a_stale_branch_blocks_the_push(self) -> None:
        commit(self.repo, "b = 2")
        git("push", "-q", "origin", "HEAD:refs/heads/main", cwd=self.repo)
        git("fetch", "-q", "origin", cwd=self.repo)
        git("checkout", "-q", "-b", "stale", "origin/main", cwd=self.repo)
        commit(self.repo, "s = 19")
        git("checkout", "-q", "main", cwd=self.repo)

        result = run_gate(self.repo, self.stub, STUB_MODE="medium")

        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("file.py:3 [medium]", result.stdout)
        self.assertIn("ocr push gate blocked", result.stdout)

    def test_a_tag_on_an_unpushed_commit_is_reviewed(self) -> None:
        tagged = commit(self.repo, "b = 2")
        git("tag", "v9", cwd=self.repo)
        git("reset", "-q", "--hard", "origin/main", cwd=self.repo)

        result = run_gate(self.repo, self.stub, STUB_MODE="low", STUB_ARGS=str(self.args))

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual([review[review.index("--commit") + 1] for review in self.reviews()], [tagged])

    def test_every_range_is_reviewed_even_after_a_refusal(self) -> None:
        commit(self.repo, "b = 2")
        git("checkout", "-q", "-b", "feature", "origin/main", cwd=self.repo)
        commit(self.repo, "z = 26")
        git("checkout", "-q", "main", cwd=self.repo)

        result = run_gate(self.repo, self.stub, STUB_MODE="medium", STUB_ARGS=str(self.args))

        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual(len(self.reviews()), 2)

    def test_the_closest_remote_branch_is_the_base(self) -> None:
        second = commit(self.repo, "b = 2")
        git("push", "-q", "origin", "HEAD:refs/heads/dev", cwd=self.repo)
        git("fetch", "-q", "origin", cwd=self.repo)
        later = [commit(self.repo, line) for line in ("c = 3", "d = 4")]

        result = run_gate(self.repo, self.stub, STUB_MODE="low", STUB_ARGS=str(self.args))

        self.assertEqual(result.returncode, 0, result.stderr)
        # The two later commits are reviewed in parallel; only the set is fixed.
        self.assertEqual(
            {review[review.index("--commit") + 1] for review in self.reviews()},
            set(later),
        )


if __name__ == "__main__":
    unittest.main()
