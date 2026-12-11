#!/usr/bin/env python3
"""Tests for bounded and base-less OCR push-gate ranges."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from contextlib import chdir, redirect_stdout
from io import StringIO
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))

import ocr_gate

STUB = """#!/usr/bin/env python3
import json, os, sys
args = sys.argv[1:]
if os.environ.get("STUB_ARGS"):
    with open(os.environ["STUB_ARGS"], "a", encoding="utf-8") as handle:
        handle.write(json.dumps(args) + "\\n")
if "--preview" in args:
    print("Preview: 1 file(s) changed")
    print("Will review (1):")
    print("  [A] file.py +1 -0")
    raise SystemExit(0)
output = args[args.index("--output") + 1]
comments = []
target = args[args.index("--commit") + 1] if "--commit" in args else None
only = os.environ.get("STUB_FINDING_SHA")
if os.environ.get("STUB_MODE") == "medium" and (not only or target == only):
    comment = {
        "path": "file.py",
        "start_line": 3,
        "severity": "medium",
        "content": "A deliberately reported finding.",
    }
    if os.environ.get("STUB_NOLINES"):
        comment.pop("start_line")
    comments.append(comment)
with open(output, "w", encoding="utf-8") as handle:
    json.dump({"status": "completed", "comments": comments, "session_id": "edge-test"}, handle)
"""


def git(root: Path, *args: str) -> str:
    result = subprocess.run(
        ["git", *args],
        cwd=root,
        capture_output=True,
        text=True,
        check=True,
        env={**os.environ, "GIT_CONFIG_GLOBAL": "/dev/null"},
    )
    return result.stdout.strip()


def commit(root: Path, filename: str, content: str) -> str:
    (root / filename).write_text(content, encoding="utf-8")
    git(root, "add", filename)
    git(root, "commit", "-qm", f"update {filename}")
    return git(root, "rev-parse", "HEAD")


def make_repo(root: Path, remote: bool) -> tuple[str, str | None]:
    root.mkdir(parents=True)
    git(root, "init", "-q")
    git(root, "config", "user.name", "ocr-edge-test")
    git(root, "config", "user.email", "ocr-edge-test@example.invalid")
    git(root, "config", "commit.gpgsign", "false")
    git(root, "config", "tag.gpgsign", "false")
    first = commit(root, "file.py", "a = 1\n")
    if not remote:
        return first, None

    bare = root.parent / f"{root.name}-remote.git"
    bare.mkdir()
    git(bare, "init", "--bare", "-q")
    git(root, "remote", "add", "origin", str(bare))
    git(root, "push", "-q", "origin", "HEAD:refs/heads/main")
    git(root, "fetch", "-q", "origin")
    return first, bare


class GateEdgeTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.repo = self.root / "repo"
        self.stub = self.root / "ocr-stub.py"
        self.stub.write_text(STUB, encoding="utf-8")
        self.stub.chmod(0o755)
        self.args = self.root / "ocr-args.jsonl"

    def run_main(self, repo: Path, extra_env: dict[str, str] | None = None) -> tuple[int, str]:
        environment = {"STUB_ARGS": str(self.args), "STUB_MODE": "low", "OCR_GATE_NO_CACHE": "1"}
        if extra_env:
            environment.update(extra_env)
        output = StringIO()
        with (
            chdir(repo),
            mock.patch.object(ocr_gate, "ocr_command", return_value=[sys.executable, str(self.stub)]),
            mock.patch.dict(os.environ, environment),
            redirect_stdout(output),
        ):
            result = ocr_gate.main()
        return result, output.getvalue()

    def calls(self) -> list[list[str]]:
        if not self.args.exists():
            return []
        return [json.loads(line) for line in self.args.read_text(encoding="utf-8").splitlines()]

    def test_no_unpushed_ranges_pass_before_ocr_is_required(self) -> None:
        make_repo(self.repo, remote=True)
        output = StringIO()
        with (
            chdir(self.repo),
            mock.patch.object(ocr_gate, "ocr_command", return_value=None),
            mock.patch.object(ocr_gate, "remote_branches", side_effect=AssertionError("must not enumerate remotes")),
            mock.patch.object(ocr_gate, "local_tips", side_effect=AssertionError("must not enumerate local refs")),
            redirect_stdout(output),
        ):
            result = ocr_gate.main()
        self.assertEqual(result, 0)
        self.assertIn("nothing to review", output.getvalue())

    def test_unexpected_range_planning_error_refuses_the_push(self) -> None:
        make_repo(self.repo, remote=True)
        commit(self.repo, "child.py", "child = True\n")
        output = StringIO()
        with (
            chdir(self.repo),
            mock.patch.object(ocr_gate, "push_ranges", side_effect=RuntimeError("synthetic planning failure")),
            redirect_stdout(output),
        ):
            result = ocr_gate.main()

        self.assertEqual(result, 1)
        self.assertIn("ocr push gate: review NOT run", output.getvalue())
        self.assertIn("synthetic planning failure", output.getvalue())
        self.assertIn("the push is refused", output.getvalue())

    def test_an_unborn_head_with_everything_pushed_still_passes(self) -> None:
        make_repo(self.repo, remote=True)
        commit(self.repo, "child.py", "child = True\n")
        git(self.repo, "push", "-q", "origin", "HEAD:refs/heads/main")
        git(self.repo, "fetch", "-q", "origin")
        git(self.repo, "checkout", "-q", "--orphan", "fresh")

        result, output = self.run_main(self.repo)

        self.assertEqual(result, 0, output)
        self.assertIn("nothing to review", output)

    def test_a_later_commit_fixing_the_same_place_suppresses_the_finding(self) -> None:
        make_repo(self.repo, remote=True)
        lines = [f"line {index} = {index}" for index in range(1, 41)]
        first = commit(self.repo, "file.py", "\n".join(lines[:2] + ["line 3 = early"] + lines[3:]) + "\n")
        commit(self.repo, "file.py", "\n".join(lines[:2] + ["line 3 = fixed"] + lines[3:]) + "\n")

        result, output = self.run_main(
            self.repo, {"STUB_MODE": "medium", "STUB_FINDING_SHA": first}
        )

        self.assertEqual(result, 0, output)
        self.assertIn("suppressed by a later commit that changes this place", output)
        self.assertIn("reviewed 2 commit(s)", output)

    def test_a_later_commit_touching_another_file_does_not_suppress(self) -> None:
        make_repo(self.repo, remote=True)
        lines = [f"line {index} = {index}" for index in range(1, 41)]
        first = commit(self.repo, "file.py", "\n".join(lines[:2] + ["line 3 = early"] + lines[3:]) + "\n")
        commit(self.repo, "other.py", "unrelated = 1\n")

        result, output = self.run_main(
            self.repo, {"STUB_MODE": "medium", "STUB_FINDING_SHA": first}
        )

        self.assertEqual(result, 1, output)
        self.assertNotIn("suppressed by a later commit", output)

    def test_a_later_commit_touching_the_same_file_elsewhere_does_not_suppress(self) -> None:
        make_repo(self.repo, remote=True)
        lines = [f"line {index} = {index}" for index in range(1, 41)]
        first_content = lines[:2] + ["line 3 = early"] + lines[3:]
        first = commit(self.repo, "file.py", "\n".join(first_content) + "\n")
        commit(
            self.repo,
            "file.py",
            "\n".join(first_content[:29] + ["line 30 = changed"] + first_content[30:]) + "\n",
        )

        result, output = self.run_main(
            self.repo, {"STUB_MODE": "medium", "STUB_FINDING_SHA": first}
        )

        self.assertEqual(result, 1, output)
        self.assertNotIn("suppressed by a later commit", output)

    def test_a_finding_without_a_place_is_never_suppressed(self) -> None:
        make_repo(self.repo, remote=True)
        lines = [f"line {index} = {index}" for index in range(1, 41)]
        first = commit(self.repo, "file.py", "\n".join(lines[:2] + ["line 3 = early"] + lines[3:]) + "\n")
        commit(self.repo, "file.py", "\n".join(lines[:2] + ["line 3 = fixed"] + lines[3:]) + "\n")

        result, output = self.run_main(
            self.repo, {"STUB_MODE": "medium", "STUB_FINDING_SHA": first, "STUB_NOLINES": "1"}
        )

        self.assertEqual(result, 1, output)
        self.assertNotIn("suppressed by a later commit", output)

    def test_the_fixing_commit_s_own_finding_still_blocks(self) -> None:
        make_repo(self.repo, remote=True)
        lines = [f"line {index} = {index}" for index in range(1, 41)]
        commit(self.repo, "file.py", "\n".join(lines[:2] + ["line 3 = early"] + lines[3:]) + "\n")
        second = commit(self.repo, "file.py", "\n".join(lines[:2] + ["line 3 = fixed"] + lines[3:]) + "\n")

        result, output = self.run_main(
            self.repo, {"STUB_MODE": "medium", "STUB_FINDING_SHA": second}
        )

        self.assertEqual(result, 1, output)
        self.assertIn("ocr push gate blocked", output)
        self.assertNotIn("suppressed by a later commit", output)

    def test_a_fix_that_shifts_lines_still_suppresses_the_finding(self) -> None:
        # The finding's lines live in the reviewed commit's tree; the fix
        # inserts lines above them and rewrites them, so only the old side of
        # the cumulative diff can say the place changed.
        make_repo(self.repo, remote=True)
        lines = [f"line {index} = {index}" for index in range(1, 41)]
        first = commit(self.repo, "file.py", "\n".join(lines[:2] + ["line 3 = early"] + lines[3:]) + "\n")
        fixed = ["inserted = 1", "inserted = 2"] + lines[:2] + ["line 3 = fixed"] + lines[3:]
        commit(self.repo, "file.py", "\n".join(fixed) + "\n")

        result, output = self.run_main(
            self.repo, {"STUB_MODE": "medium", "STUB_FINDING_SHA": first}
        )

        self.assertEqual(result, 0, output)
        self.assertIn("suppressed by a later commit that changes this place", output)

    def test_a_fix_suppresses_the_finding_under_every_diff_config(self) -> None:
        # The parse is pinned: colours, prefixes and inter-hunk context are
        # options of the invocation, not of the user's git config, so a
        # developer with any of them set still sees the fix suppress.
        make_repo(self.repo, remote=True)
        lines = [f"line {index} = {index}" for index in range(1, 41)]
        first = commit(self.repo, "file.py", "\n".join(lines[:2] + ["line 3 = early"] + lines[3:]) + "\n")
        commit(self.repo, "file.py", "\n".join(lines[:2] + ["line 3 = fixed"] + lines[3:]) + "\n")
        for setting in (
            ("color.ui", "always"),
            ("diff.noprefix", "true"),
            ("diff.mnemonicPrefix", "true"),
            ("diff.interHunkContext", "5"),
        ):
            with self.subTest(setting=setting):
                git(self.repo, "config", *setting)
                try:
                    result, output = self.run_main(
                        self.repo, {"STUB_MODE": "medium", "STUB_FINDING_SHA": first}
                    )
                finally:
                    git(self.repo, "config", "--unset", setting[0])
                self.assertEqual(result, 0, output)
                self.assertIn("suppressed by a later commit that changes this place", output)

    def test_a_removed_line_that_looks_like_a_header_does_not_steal_coverage(self) -> None:
        # A removed line whose text is "-- a/fake.py" renders as "--- a/fake.py",
        # a file header; only counting each hunk's body keeps it out of the parse.
        make_repo(self.repo, remote=True)
        lines = [f"line {index} = {index}" for index in range(1, 41)]
        first_content = lines[:2] + ["-- a/fake.py"] + lines[3:]
        first = commit(self.repo, "file.py", "\n".join(first_content) + "\n")
        commit(self.repo, "file.py", "\n".join(lines[:2] + ["line 3 = fixed"] + lines[3:]) + "\n")

        result, output = self.run_main(
            self.repo, {"STUB_MODE": "medium", "STUB_FINDING_SHA": first}
        )

        self.assertEqual(result, 0, output)
        self.assertIn("suppressed by a later commit that changes this place", output)
        self.assertNotIn("fake.py", output)

    def test_a_change_three_lines_below_the_finding_does_not_suppress(self) -> None:
        # Context windows would swallow the finding; --unified=0 keeps the
        # hunk to exactly the changed lines.
        make_repo(self.repo, remote=True)
        lines = [f"line {index} = {index}" for index in range(1, 41)]
        first_content = lines[:2] + ["line 3 = early"] + lines[3:]
        first = commit(self.repo, "file.py", "\n".join(first_content) + "\n")
        commit(self.repo, "file.py", "\n".join(first_content[:5] + ["line 6 = changed"] + first_content[6:]) + "\n")

        result, output = self.run_main(
            self.repo, {"STUB_MODE": "medium", "STUB_FINDING_SHA": first}
        )

        self.assertEqual(result, 1, output)
        self.assertNotIn("suppressed by a later commit", output)

    def test_deleting_the_finding_s_file_suppresses_it(self) -> None:
        make_repo(self.repo, remote=True)
        lines = [f"line {index} = {index}" for index in range(1, 41)]
        first = commit(self.repo, "file.py", "\n".join(lines[:2] + ["line 3 = early"] + lines[3:]) + "\n")
        git(self.repo, "rm", "-q", "file.py")
        git(self.repo, "commit", "-q", "-m", "remove the flagged file")

        result, output = self.run_main(
            self.repo, {"STUB_MODE": "medium", "STUB_FINDING_SHA": first}
        )

        self.assertEqual(result, 0, output)
        self.assertIn("suppressed by a later commit that changes this place", output)

    def test_a_cached_finding_is_suppressed_by_a_later_fix(self) -> None:
        make_repo(self.repo, remote=True)
        lines = [f"line {index} = {index}" for index in range(1, 41)]
        first = commit(self.repo, "file.py", "\n".join(lines[:2] + ["line 3 = early"] + lines[3:]) + "\n")
        enabled = {"OCR_GATE_NO_CACHE": "0", "STUB_MODE": "medium", "STUB_FINDING_SHA": first}

        first_run, output = self.run_main(self.repo, enabled)
        self.assertEqual(first_run, 1, output)

        commit(self.repo, "file.py", "\n".join(lines[:2] + ["line 3 = fixed"] + lines[3:]) + "\n")

        second_run, output = self.run_main(self.repo, {"OCR_GATE_NO_CACHE": "0"})

        self.assertEqual(second_run, 0, output)
        self.assertIn("1 cached verdict(s), 1 to review", output)
        self.assertIn("suppressed by a later commit that changes this place", output)

    def test_unrelated_branch_reviews_root_commit_and_descendants(self) -> None:
        make_repo(self.repo, remote=True)
        git(self.repo, "checkout", "--orphan", "orphan")
        git(self.repo, "rm", "-rf", ".")
        root_commit = commit(self.repo, "orphan.py", "root = True\n")
        head = commit(self.repo, "child.py", "child = True\n")

        result, output = self.run_main(self.repo)

        self.assertEqual(result, 0, output)
        reviews = [call for call in self.calls() if "--output" in call]
        self.assertEqual(
            {call[call.index("--commit") + 1] for call in reviews},
            {root_commit, head},
        )

    def test_no_remote_refs_reviews_root_and_descendants(self) -> None:
        root_commit, _ = make_repo(self.repo, remote=False)
        head = commit(self.repo, "child.py", "child = True\n")

        result, output = self.run_main(self.repo)

        self.assertEqual(result, 0, output)
        self.assertIn("planned", output)
        reviews = [call for call in self.calls() if "--output" in call]
        self.assertEqual(
            {call[call.index("--commit") + 1] for call in reviews},
            {root_commit, head},
        )

    def test_failed_base_distance_refuses_instead_of_becoming_best_candidate(self) -> None:
        make_repo(self.repo, remote=True)
        commit(self.repo, "child.py", "child = True\n")
        real_run_git = ocr_gate.run_git

        def broken_distance(*args: str, cwd: Path) -> subprocess.CompletedProcess[str]:
            if args[:2] == ("rev-list", "--count"):
                return subprocess.CompletedProcess(["git", *args], 1, "", "synthetic rev-list failure")
            return real_run_git(*args, cwd=cwd)

        with (
            mock.patch.object(ocr_gate, "run_git", broken_distance),
            self.assertRaisesRegex(ocr_gate.Refused, "could not measure range"),
        ):
            ocr_gate.push_ranges(self.repo)

    def test_merge_base_operational_failure_refuses_instead_of_root_fallback(self) -> None:
        make_repo(self.repo, remote=True)
        commit(self.repo, "child.py", "child = True\n")
        real_run_git = ocr_gate.run_git

        def failed_merge_base(*args: str, cwd: Path) -> subprocess.CompletedProcess[str]:
            if args[:1] == ("merge-base",):
                return subprocess.CompletedProcess(
                    ["git", *args], ocr_gate.GIT_TIMEOUT_EXIT, "", "git merge-base timed out"
                )
            return real_run_git(*args, cwd=cwd)

        with (
            mock.patch.object(ocr_gate, "run_git", failed_merge_base),
            self.assertRaisesRegex(ocr_gate.Refused, "could not merge-base"),
        ):
            ocr_gate.push_ranges(self.repo)

    def test_unpushed_existence_query_is_bounded(self) -> None:
        make_repo(self.repo, remote=True)
        commit(self.repo, "child.py", "child = True\n")
        real_run_git = ocr_gate.run_git
        existence_queries: list[tuple[str, ...]] = []

        def record(*args: str, cwd: Path) -> subprocess.CompletedProcess[str]:
            if args and args[0] == "rev-list" and "--count" not in args:
                existence_queries.append(args)
            return real_run_git(*args, cwd=cwd)

        with mock.patch.object(ocr_gate, "run_git", record):
            ocr_gate.push_ranges(self.repo)
        self.assertTrue(existence_queries)
        self.assertTrue(all("--max-count=1" in query for query in existence_queries))

    def test_rev_parse_timeout_and_oserror_refuse_instead_of_skipping_a_local_ref(self) -> None:
        make_repo(self.repo, remote=True)
        commit(self.repo, "child.py", "child = True\n")
        real_run_git = ocr_gate.run_git
        self.assertFalse(
            ocr_gate.git_ref_operational_failure(
                subprocess.CompletedProcess(["git"], 1, "", "")
            )
        )
        self.assertTrue(
            ocr_gate.git_ref_operational_failure(
                subprocess.CompletedProcess(["git"], 128, "", "fatal: repository error")
            )
        )

        for exit_code, detail in (
            (ocr_gate.GIT_TIMEOUT_EXIT, "timed out"),
            (ocr_gate.GIT_LAUNCH_ERROR_EXIT, "not executable"),
        ):
            with self.subTest(exit_code=exit_code):
                failure: BaseException = (
                    subprocess.TimeoutExpired(["git", "rev-parse"], ocr_gate.GIT_COMMAND_TIMEOUT_SECONDS)
                    if exit_code == ocr_gate.GIT_TIMEOUT_EXIT
                    else OSError(detail)
                )
                with mock.patch.object(ocr_gate.subprocess, "run", side_effect=failure):
                    failed = ocr_gate.run_git(
                        "rev-parse", "--verify", "refs/heads/main^{commit}", cwd=self.repo
                    )
                self.assertEqual(failed.returncode, exit_code)

                def failed_ref(
                    *args: str, cwd: Path, code: int = exit_code, message: str = detail
                ) -> subprocess.CompletedProcess[str]:
                    # Only the local-tip resolution fails operationally; the
                    # preflight's plain HEAD probe resolves normally.
                    if args[:2] == ("rev-parse", "--verify") and any(
                        arg.endswith("^{commit}") for arg in args
                    ):
                        return subprocess.CompletedProcess(["git", *args], code, "", message)
                    return real_run_git(*args, cwd=cwd)

                with (
                    mock.patch.object(ocr_gate, "run_git", failed_ref),
                    self.assertRaisesRegex(ocr_gate.Refused, "could not resolve local ref"),
                ):
                    ocr_gate.push_ranges(self.repo)

    def test_many_tags_and_upstream_refs_do_not_trigger_raw_count_refusal(self) -> None:
        base, _ = make_repo(self.repo, remote=True)
        for index in range(80):
            git(self.repo, "update-ref", f"refs/remotes/origin/release-{index}", base)
            git(self.repo, "tag", f"v{index:03d}", base)
        head = commit(self.repo, "child.py", "child = True\n")
        git(self.repo, "tag", "candidate", head)

        candidates = ocr_gate.remote_branches(self.repo, head)
        self.assertLessEqual(len(candidates), ocr_gate.MAX_REVIEW_BASES)

        result, output = self.run_main(self.repo)

        self.assertEqual(result, 0, output)
        reviews = [call for call in self.calls() if "--output" in call]
        self.assertEqual(len(reviews), 1)
        self.assertEqual(reviews[0][reviews[0].index("--commit") + 1], head)

    def test_many_unrelated_roots_are_bounded_before_review(self) -> None:
        roots = "\n".join(f"{index:040x}" for index in range(ocr_gate.MAX_REVIEW_RANGES + 1))
        with mock.patch.object(
            ocr_gate,
            "run_git",
            return_value=subprocess.CompletedProcess(["git"], 0, roots, ""),
        ), self.assertRaisesRegex(ocr_gate.Refused, "unrelated root commits"):
            ocr_gate.root_fallback_ranges(self.repo, "f" * 40)

    def test_a_push_with_too_many_unreviewed_commits_is_refused_before_preview(self) -> None:
        base, _ = make_repo(self.repo, remote=True)
        head = base
        for index in range(ocr_gate.MAX_STAGE_COMMITS + 1):
            head = commit(self.repo, f"file-{index}.py", f"value = {index}\n")

        result, output = self.run_main(self.repo)

        self.assertEqual(result, 1, output)
        self.assertIn("still need a review", output)
        self.assertIn("one push reviews at most", output)
        self.assertFalse(self.args.exists())

    def test_cached_commits_do_not_count_against_the_stage_cap(self) -> None:
        make_repo(self.repo, remote=True)
        shas = [
            commit(self.repo, f"file-{index}.py", f"value = {index}\n")
            for index in range(ocr_gate.MAX_STAGE_COMMITS + 1)
        ]
        command = [sys.executable, str(self.stub)]
        with mock.patch.dict(os.environ, {"STUB_MODE": "low", "OCR_GATE_NO_CACHE": "0"}):
            for sha in shas[:-1]:
                identifier = ocr_gate.commit_patch_id(self.repo, sha)
                self.assertEqual(
                    ocr_gate.review_commit(self.repo, command, sha, identifier), 0
                )

        result, output = self.run_main(self.repo, {"OCR_GATE_NO_CACHE": "0"})

        self.assertNotIn("still need a review", output)
        self.assertEqual(len([call for call in self.calls() if "--output" in call]), 1)

    def test_amending_one_commit_re_reviews_only_it(self) -> None:
        make_repo(self.repo, remote=True)
        second = commit(self.repo, "child.py", "second = True\n")
        third = commit(self.repo, "last.py", "third = True\n")
        enabled = {"OCR_GATE_NO_CACHE": "0"}

        first_run, output = self.run_main(self.repo, enabled)
        self.assertEqual(first_run, 0, output)
        first_calls = [call for call in self.calls() if "--output" in call]

        # Rewrite the middle commit; the neighbour keeps its diff and its verdict.
        git(self.repo, "reset", "-q", "--hard", second + "~1")
        amended = commit(self.repo, "child.py", "second = changed\n")
        git(self.repo, "cherry-pick", third)

        second_run, output = self.run_main(self.repo, enabled)

        self.assertEqual(second_run, 0, output)
        reviews = [call for call in self.calls() if "--output" in call]
        reviewed_now = [call for call in reviews if call not in first_calls]
        self.assertEqual(len(reviewed_now), 1)
        self.assertEqual(reviewed_now[0][reviewed_now[0].index("--commit") + 1], amended)
        self.assertIn("1 cached verdict(s), 1 to review", output)
        self.assertIn("reviewed 1 commit(s)", output)

    def test_rebasing_onto_a_new_base_keeps_every_verdict(self) -> None:
        make_repo(self.repo, remote=True)
        second = commit(self.repo, "child.py", "second = True\n")
        third = commit(self.repo, "last.py", "third = True\n")
        enabled = {"OCR_GATE_NO_CACHE": "0"}

        first_run, output = self.run_main(self.repo, enabled)
        self.assertEqual(first_run, 0, output)
        first_calls = self.calls()

        # The remote moves forward; the same diffs replay on top of the new base.
        git(self.repo, "reset", "-q", "--hard", "origin/main")
        commit(self.repo, "base.py", "base = True\n")
        git(self.repo, "push", "-q", "origin", "HEAD:refs/heads/main")
        git(self.repo, "fetch", "-q", "origin")
        git(self.repo, "cherry-pick", second)
        git(self.repo, "cherry-pick", third)

        second_run, output = self.run_main(self.repo, enabled)

        self.assertEqual(second_run, 0, output)
        self.assertIn("2 cached verdict(s), 0 to review", output)
        self.assertEqual(self.calls(), first_calls)

    def test_cached_blocking_verdicts_refuse_the_push_without_a_new_review(self) -> None:
        make_repo(self.repo, remote=True)
        commit(self.repo, "child.py", "child = True\n")

        first, output = self.run_main(self.repo, {"OCR_GATE_NO_CACHE": "0", "STUB_MODE": "medium"})
        self.assertEqual(first, 1, output)
        calls_after_first = len(self.calls())

        second, output = self.run_main(self.repo, {"OCR_GATE_NO_CACHE": "0", "STUB_MODE": "medium"})

        self.assertEqual(second, 1, output)
        self.assertEqual(len(self.calls()), calls_after_first)
        self.assertIn("1 cached verdict(s), 0 to review", output)
        self.assertIn("ocr push gate blocked", output)

    def test_model_change_invalidates_cached_verdicts(self) -> None:
        make_repo(self.repo, remote=True)
        commit(self.repo, "child.py", "child = True\n")
        enabled = {"OCR_GATE_NO_CACHE": "0"}
        home = self.root / "home"
        config = home / ".opencodereview" / "config.json"
        config.parent.mkdir(parents=True)

        config.write_text('{"provider": "ccr", "model": "qwen"}', encoding="utf-8")
        with mock.patch.object(ocr_gate.Path, "home", return_value=home):
            first, output = self.run_main(self.repo, enabled)
        self.assertEqual(first, 0, output)
        self.assertEqual(len([call for call in self.calls() if "--output" in call]), 1)

        config.write_text('{"provider": "ccr", "model": "other"}', encoding="utf-8")
        output = StringIO()
        with (
            chdir(self.repo),
            mock.patch.object(ocr_gate, "ocr_command", return_value=[sys.executable, str(self.stub)]),
            mock.patch.object(ocr_gate.Path, "home", return_value=home),
            mock.patch.dict(os.environ, {**enabled, "STUB_ARGS": str(self.args), "STUB_MODE": "low"}),
            redirect_stdout(output),
        ):
            second = ocr_gate.main()

        self.assertEqual(second, 0, output.getvalue())
        self.assertEqual(len([call for call in self.calls() if "--output" in call]), 2)

    def test_merge_commits_are_skipped_with_a_report_line(self) -> None:
        make_repo(self.repo, remote=True)
        commit(self.repo, "main.py", "main = True\n")
        git(self.repo, "checkout", "-q", "-b", "side")
        side = commit(self.repo, "side.py", "side = True\n")
        git(self.repo, "checkout", "-q", "main")
        git(self.repo, "merge", "-q", "--no-ff", "-m", "merge side", "side")

        result, output = self.run_main(self.repo)

        self.assertEqual(result, 0, output)
        self.assertIn("1 merge commit(s) skipped", output)
        reviews = [call for call in self.calls() if "--output" in call]
        reviewed = {call[call.index("--commit") + 1] for call in reviews}
        self.assertIn(side, reviewed)
        merge = git(self.repo, "rev-parse", "HEAD")
        self.assertNotIn(merge, reviewed)

if __name__ == "__main__":
    unittest.main()
