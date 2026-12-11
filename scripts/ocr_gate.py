#!/usr/bin/env python3
"""Review everything that was not pushed with OCR and gate the push on the outcome.

The pre-push hook cannot see which ref is being pushed (lefthook does not
forward the hook's stdin), so nothing is assumed about it: every commit
reachable from a local branch, a tag or HEAD that no remote-tracking ref
contains is the push's content, whatever branch it sits on. Each such ref is
reviewed as one range against the closest remote branch — or against a head
this run already reviewed, so a branch that shares reviewed commits adds only
its own. A checkout with no unpushed commit has nothing to review, and says so.

The gate fails closed. A critical, medium or high finding refuses the push; so
does a review that did not complete — OCR missing, provider down, timeout, no
usable output, every tool call failed, a partly failed run whose findings may
be incomplete. There is no variable that skips the review. Only complete
verdicts are cached, per range and provider settings; `OCR_GATE_NO_CACHE=1`
forces a fresh review, which is stricter, not a skip.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date
from pathlib import Path
from typing import NamedTuple

EFFORT = "high"
# One review round is budgeted per commit, because a commit is what a review
# covers: thirty minutes was measured on the smallest real commit.
BASE_REVIEW_MINUTES = 30
# A push is bounded by commits, not by a round budget no round uses. With three
# reviews at a time, twenty commits still cost a developer several hours.
MAX_STAGE_COMMITS = 20
GIT_COMMAND_TIMEOUT_SECONDS = 30
GIT_TIMEOUT_EXIT = 124
GIT_LAUNCH_ERROR_EXIT = 127
GATE_VERSION = "4"
BLOCKING_SEVERITIES = {"high", "medium", "critical"}
PREVIEW_TIMEOUT_SECONDS = 120
MAX_REVIEW_BASES = 64
MAX_REVIEW_RANGES = 8
EFFORT_ROUNDS: dict[str, int] = {"low": 1, "medium": 2, "high": 3}
# Commits of one range are reviewed independently, so a few OCR sessions run at
# once: three keeps a long chain from costing its length in wall-clock hours and
# still leaves the provider room to answer. Each session gets its own temporary
# directory and its own review, so a commit that must be reviewed again occupies
# one worker and never holds the others back.
REVIEW_PARALLEL = 3
# Waivers name a finding a later commit closed somewhere else — another file, a
# test, a workflow. The text is a normalised prefix so a reworded tail of the
# finding still matches; a short prefix would waive findings it never meant.
WAIVERS_FILE = "scripts/ocr_waivers.json"
WAIVER_TEXT_MIN = 24


def review_timeout_seconds(minutes: int) -> int:
    """Bound one OCR invocation by its per-round timeout and effort multiplier."""
    return (minutes * EFFORT_ROUNDS[EFFORT] + 1) * 60


# A model now and then submits a malformed final tool call, which ocr counts as a
# failed subtask and does not retry (`--resume` only continues an interrupted run).
# A partly failed range is reviewed again this many times before the push is refused.
PARTIAL_RETRIES = 2
REFUSED = "; the push is refused"


def run_git(*args: str, cwd: Path) -> subprocess.CompletedProcess[str]:
    command = ["git", *args]
    try:
        return subprocess.run(
            command,
            cwd=cwd,
            capture_output=True,
            text=True,
            timeout=GIT_COMMAND_TIMEOUT_SECONDS,
            check=False,
        )
    except subprocess.TimeoutExpired as error:
        return subprocess.CompletedProcess(
            command,
            GIT_TIMEOUT_EXIT,
            "",
            f"git command timed out after {GIT_COMMAND_TIMEOUT_SECONDS}s: {error}",
        )
    except OSError as error:
        return subprocess.CompletedProcess(command, GIT_LAUNCH_ERROR_EXIT, "", str(error))


def ocr_command() -> list[str] | None:
    override = os.environ.get("OCR_GATE_OCR")
    if override:
        return shlex.split(override)
    mise = shutil.which("mise")
    if mise is None:
        return None
    return [mise, "exec", "--", "ocr"]


def refuse(reason: str) -> int:
    """The push stops; say so where the hook output lands.

    A review that did not happen must never read like a review that found nothing:
    "no medium/high findings" is the clean verdict, and this line is its opposite.
    """
    print(f"ocr push gate: review NOT run — {reason}{REFUSED}")
    return 1


def find_value(payload: object, key: str) -> object | None:
    """Find the first value for `key` anywhere in a JSON document."""
    stack = [payload]
    while stack:
        node = stack.pop()
        if isinstance(node, dict):
            if key in node:
                return node[key]
            stack.extend(node.values())
        elif isinstance(node, list):
            stack.extend(node)
    return None


def extract_comments(payload: object) -> list[dict] | None:
    """Return the review's comment list, or None when the run produced no result."""
    comments = find_value(payload, "comments")
    if isinstance(comments, list):
        return [comment for comment in comments if isinstance(comment, dict)]
    if comments is None and isinstance(payload, dict):
        # A clean review may report zero comments as null; a failed one says so.
        summary = payload.get("summary")
        if payload.get("status") != "failed" and isinstance(summary, dict) and summary.get("comments") == 0:
            return []
    return None


def tool_calls_failed(payload: object) -> bool:
    """True when every tool call failed, which some providers still report as complete."""
    counts = tool_call_counts(payload)
    return counts is not None and counts[0] == counts[1] and counts[1] > 0


def tool_call_counts(payload: object) -> tuple[int, int] | None:
    """The (failed, total) tool-call counts when the provider reports any failure."""
    tool_calls = find_value(payload, "tool_calls")
    if not isinstance(tool_calls, dict):
        return None
    total = tool_calls.get("total")
    failure = tool_calls.get("failure")
    if not isinstance(total, int) or not isinstance(failure, int) or total == 0:
        return None
    return (failure, total)


def partial_failure(payload: object) -> tuple[int, int] | None:
    counts = tool_call_counts(payload)
    if counts is not None and 0 < counts[0] < counts[1]:
        return counts
    return None


def severity_of(comment: dict) -> str:
    return str(comment.get("severity") or comment.get("level") or "unknown").strip().lower()


def blocks(comment: dict) -> bool:
    return severity_of(comment) in BLOCKING_SEVERITIES


def describe(comment: dict) -> str:
    path = comment.get("path") or comment.get("file") or "?"
    line = comment.get("start_line") or comment.get("line") or "?"
    text = str(comment.get("content") or comment.get("message") or "").strip()
    text = " ".join(text.split())
    return f"{path}:{line} [{severity_of(comment)}] {text}"


def classify(comments: list[dict]) -> tuple[list[dict], list[dict]]:
    blocking = [comment for comment in comments if blocks(comment)]
    low = [comment for comment in comments if not blocks(comment)]
    return blocking, low


def cache_dir(root: Path) -> Path:
    git_dir = run_git("rev-parse", "--absolute-git-dir", cwd=root)
    if git_dir.returncode != 0:
        return root / ".git" / "ocr-gate"
    return Path(git_dir.stdout.strip()) / "ocr-gate"


def cache_key(reviewed_id: str, settings: str) -> str:
    material = f"{GATE_VERSION}:{EFFORT}:{settings}:{reviewed_id}".encode()
    return hashlib.sha256(material).hexdigest()


def review_settings_fingerprint() -> str:
    """Identify the provider/model that will run the review, so a switch re-reviews.

    The configuration lives outside the repository (`~/.opencodereview/config.json`),
    and its provider/model pair is the part that decides review quality. The whole
    file is hashed when it cannot be parsed, so an unreadable shape still invalidates
    the cache instead of pretending the settings are unchanged.
    """
    config = Path.home() / ".opencodereview" / "config.json"
    try:
        text = config.read_text(encoding="utf-8")
    except OSError:
        return "unconfigured"
    try:
        data = json.loads(text)
    except ValueError:
        return hashlib.sha256(text.encode()).hexdigest()
    if isinstance(data, dict):
        provider = str(data.get("provider") or "")
        model = str(data.get("model") or "")
        if provider or model:
            return hashlib.sha256(f"{provider}:{model}".encode()).hexdigest()
    return hashlib.sha256(text.encode()).hexdigest()


def read_cache(path: Path) -> dict | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) and isinstance(data.get("comments"), list) else None


def write_cache(path: Path, comments: list[dict], session_id: str | None) -> None:
    # Only a complete verdict lands here; a refused run has returned already.
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        payload = {"comments": comments, "session_id": session_id}
        temporary = path.with_suffix(f".{os.getpid()}.tmp")
        temporary.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
        temporary.replace(path)
    except OSError:
        # A read-only git dir only costs the next push a second review.
        pass


def reviewable_count(preview_text: str) -> int | None:
    match = re.search(r"Will review \((\d+)\)", preview_text)
    if match:
        return int(match.group(1))
    # A preview that lists only excluded files has no "Will review" block.
    if "Excluded from review" in preview_text and "Preview:" in preview_text:
        return 0
    return None


OUTPUT_LOCK = threading.Lock()


def emit(lines: list[str]) -> None:
    """Print one whole block at once.

    A review verdict is several lines, and parallel reviews write to the same
    stdout: printing line by line lets another commit's findings land inside
    this verdict. One write under a lock keeps each verdict readable.
    """
    with OUTPUT_LOCK:
        sys.stdout.write("".join(f"{line}\n" for line in lines))
        sys.stdout.flush()


def report(
    blocking: list[dict],
    low: list[dict],
    session_id: str | None,
    range_name: str | None = None,
    waived: int = 0,
) -> int:
    lines: list[str] = []
    if range_name:
        lines.append(f"ocr push gate: verdict for {range_name}")
    lines.extend(describe(comment) for comment in blocking)
    if waived:
        lines.append(f"ocr push gate: {waived} waived (see {WAIVERS_FILE}).")
    if blocking:
        # The blocking set is not just medium/high: a critical finding refuses
        # the push too, and the verdict line must not hide which severity did it.
        lines.append(
            f"ocr push gate blocked: {len(blocking)} blocking finding(s) "
            "(medium, high or critical)."
        )
        if low:
            if session_id:
                lines.append(
                    f"{len(low)} low finding(s) not shown; run `ocr session export {session_id}` for the full list."
                )
            else:
                lines.append(f"{len(low)} low finding(s) not shown.")
        if session_id:
            lines.append(f"review session: ocr session export {session_id}")
        lines.append("Fix the findings and push again.")
        emit(lines)
        return 1
    # The spec says low findings are printed and allowed through, so a clean
    # verdict still names each one instead of only counting it.
    lines.extend(describe(comment) for comment in low)
    if low and session_id:
        lines.append(f"review session: ocr session export {session_id}")
    lines.append(f"ocr push gate: no medium/high findings ({len(low)} low).")
    emit(lines)
    return 0


def refuse_after(
    comments: list[dict],
    session_id: str | None,
    reason: str,
    range_name: str | None = None,
) -> int:
    """A run that did not complete may still return findings; show them, then refuse."""
    if range_name:
        print(f"ocr push gate: incomplete review for {range_name}")
    for comment in comments:
        print(describe(comment))
    if session_id:
        print(f"review session: ocr session export {session_id}")
    return refuse(reason)


def refuse_partial(
    partial: tuple[int, int],
    comments: list[dict],
    session_id: str | None,
    range_name: str | None = None,
) -> int:
    return refuse_after(
        comments,
        session_id,
        f"{partial[0]} of {partial[1]} review subtasks failed; findings may be incomplete",
        range_name,
    )


class Refused(Exception):
    """The review cannot run; the message names why, and the push stops."""


class ReviewRange(NamedTuple):
    base: str | None
    head: str


def range_label(base: str | None, head: str) -> str:
    return f"{base[:8]}..{head[:8]}" if base else f"commit {head[:8]}"


def remote_branches(root: Path, head: str, limit: int = MAX_REVIEW_BASES) -> list[str]:
    """Choose bounded remote bases: ancestors of this head first, recent refs otherwise."""
    if limit <= 0:
        return []
    args = [
        "for-each-ref",
        f"--count={limit}",
        "--sort=-committerdate",
        "--format=%(refname)",
        f"--merged={head}",
        "refs/remotes/",
    ]
    refs = run_git(*args, cwd=root)
    if refs.returncode != 0:
        raise Refused(f"git for-each-ref failed: {refs.stderr.strip()}")
    branches = [ref for ref in refs.stdout.split() if not ref.endswith("/HEAD")]
    if branches:
        return branches
    # Unrelated histories have no ancestor candidate. A bounded recent sample
    # still lets closest_base find a shared ancestor without walking every ref.
    refs = run_git(
        "for-each-ref",
        f"--count={limit}",
        "--sort=-committerdate",
        "--format=%(refname)",
        "refs/remotes/",
        cwd=root,
    )
    if refs.returncode != 0:
        raise Refused(f"git for-each-ref failed: {refs.stderr.strip()}")
    branches = [ref for ref in refs.stdout.split() if not ref.endswith("/HEAD")]
    return branches


def local_tips(root: Path) -> list[str]:
    """Every ref that may hold unpushed commits: local branches, tags and HEAD."""
    refs = run_git("for-each-ref", "--format=%(refname)", "refs/heads/", "refs/tags/", cwd=root)
    if refs.returncode != 0:
        raise Refused(f"git for-each-ref failed: {refs.stderr.strip()}")
    return [*refs.stdout.split(), "HEAD"]


def git_ref_operational_failure(result: subprocess.CompletedProcess[str]) -> bool:
    """Whether a failed ref lookup was operational rather than an unresolved ref."""
    # `rev-parse --verify -q` uses status 1 with no diagnostic for an absent
    # revision. Other statuses or any diagnostic indicate an operational issue.
    return result.returncode != 1 or bool(result.stderr.strip())


def root_fallback_ranges(root: Path, head: str) -> list[ReviewRange]:
    """Review all root commits and the final tree when no remote base exists."""
    roots = run_git(
        "rev-list",
        "--max-parents=0",
        f"--max-count={MAX_REVIEW_RANGES + 1}",
        head,
        cwd=root,
    )
    if roots.returncode != 0:
        raise Refused(f"git could not find the root commits for {head[:8]}: {roots.stderr.strip()}")
    commits = roots.stdout.split()
    if not commits:
        raise Refused(f"no root commit can be used to review {head[:8]}")
    if len(commits) > MAX_REVIEW_RANGES:
        raise Refused(
            f"{head[:8]} has more than {MAX_REVIEW_RANGES} unrelated root commits; "
            "review fewer local histories at once"
        )

    ranges = [ReviewRange(None, commit) for commit in commits]
    primary_root = commits[0]
    if head != primary_root:
        ranges.append(ReviewRange(primary_root, head))
    return ranges


def has_unpushed_commits(root: Path) -> bool:
    """Bounded preflight so an empty push passes before ref-selection limits."""
    # An unborn HEAD (an orphan checkout before its first commit) resolves to
    # nothing; pushing other refs from such a checkout must still work.
    refs = ["--branches", "--tags"]
    head = run_git("rev-parse", "--verify", "-q", "HEAD", cwd=root)
    if head.returncode == 0:
        refs.append("HEAD")
    elif git_ref_operational_failure(head):
        raise Refused(f"git could not resolve HEAD: {head.stderr.strip()}")
    result = run_git("rev-list", "--max-count=1", *refs, "--not", "--remotes", cwd=root)
    if result.returncode != 0:
        raise Refused(f"git could not check for unpushed commits: {result.stderr.strip()}")
    return bool(result.stdout.strip())


def push_ranges(root: Path) -> list[ReviewRange]:
    """One (base, head) range per local ref with commits no remote ref contains.

    Everything local that was not pushed is reviewed, whatever branch it sits
    on: lefthook does not say which ref the push carries. A ref whose commits
    a range reviewed earlier in this run already covered adds only its own,
    and its base is the closest of the remote branches and those reviewed heads.
    """
    if not has_unpushed_commits(root):
        return []

    reviewed: list[str] = []
    ranges: list[ReviewRange] = []
    for tip in local_tips(root):
        resolved = run_git("rev-parse", "--verify", "-q", f"{tip}^{{commit}}", cwd=root)
        if resolved.returncode != 0:
            if git_ref_operational_failure(resolved):
                raise Refused(f"git could not resolve local ref {tip}: {resolved.stderr.strip()}")
            continue
        head = resolved.stdout.strip()
        unpushed = run_git("rev-list", head, "--not", "--remotes", *reviewed, "--max-count=1", cwd=root)
        if unpushed.returncode != 0:
            raise Refused(f"git rev-list failed: {unpushed.stderr.strip()}")
        if not unpushed.stdout.strip():
            continue
        remotes = remote_branches(root, head, MAX_REVIEW_BASES - len(reviewed))
        bases = [*remotes, *reviewed]
        base = closest_base(root, head, bases) if bases else None
        if base is None:
            ranges.extend(root_fallback_ranges(root, head))
        else:
            ranges.append(ReviewRange(base, head))
        reviewed.append(head)
        if len(ranges) > MAX_REVIEW_RANGES:
            raise Refused(
                f"{len(ranges)} unpushed review ranges exceed the limit ({MAX_REVIEW_RANGES}); "
                "push fewer active branches or remove stale local refs"
            )
    return ranges


def closest_base(root: Path, head: str, bases: list[str]) -> str | None:
    """The merge-base with the ref that has the fewest commits between itself and `head`."""
    distances: list[tuple[int, str]] = []
    for candidate in bases:
        count = run_git("rev-list", "--count", f"{candidate}..{head}", cwd=root)
        if count.returncode != 0:
            raise Refused(f"git could not measure range from {candidate}: {count.stderr.strip()}")
        try:
            distances.append((int(count.stdout.strip()), candidate))
        except ValueError as error:
            raise Refused(f"git returned an invalid range count for {candidate}") from error

    for _, candidate in sorted(distances):
        base = run_git("merge-base", head, candidate, cwd=root)
        if base.returncode == 0 and base.stdout.strip():
            return base.stdout.strip()
        # Exit 1 with no output is "no common ancestor"; anything else is an
        # operational failure that must refuse rather than fall back to
        # reviewing the whole history from its roots.
        if git_ref_operational_failure(base):
            raise Refused(
                f"git could not merge-base {head[:8]} with {candidate}: {base.stderr.strip()}"
            )
    return None


def parse_result_file(path: Path) -> object | None:
    try:
        return json.loads(path.read_text(encoding="utf-8", errors="replace"))
    except (OSError, ValueError):
        return None


def range_commit_count(root: Path, base: str | None, head: str) -> int:
    if base is None:
        return 1
    counted = run_git("rev-list", "--count", f"{base}..{head}", cwd=root)
    if counted.returncode != 0:
        raise Refused(f"git could not count {base[:8]}..{head[:8]}: {counted.stderr.strip()}")
    try:
        return max(1, int(counted.stdout.strip()))
    except ValueError as error:
        raise Refused(f"git returned an invalid commit count for {base[:8]}..{head[:8]}") from error


def range_commit_shas(root: Path, base: str | None, head: str) -> list[str]:
    """The commits of one range, oldest first; a bare head is just itself."""
    if base is None:
        return [head]
    listed = run_git("rev-list", "--reverse", f"{base}..{head}", cwd=root)
    if listed.returncode != 0:
        raise Refused(f"git could not list {base[:8]}..{head[:8]}: {listed.stderr.strip()}")
    return listed.stdout.split()


def is_merge_commit(root: Path, sha: str) -> bool:
    second = run_git("rev-parse", "--verify", "-q", f"{sha}^2", cwd=root)
    return second.returncode == 0


def merge_introduces_content(root: Path, sha: str) -> bool:
    """Whether a merge's own combined diff is non-empty.

    A plain merge of two already-reviewed parents shows nothing here; a merge
    that resolved a conflict or edited while merging shows the hunks that belong
    to neither parent, which is the only part a per-commit review would miss.
    """
    combined = run_git("diff-tree", "-p", "--cc", "--no-commit-id", "--no-color", sha, cwd=root)
    if combined.returncode != 0:
        raise Refused(f"git could not read the merge {sha[:8]}: {combined.stderr.strip()}")
    return bool(combined.stdout.strip())


def commit_patch_id(root: Path, sha: str) -> str | None:
    """The stable patch-id of a commit's own diff; None for merges and empty diffs.

    The patch-id survives rebase, amend and neighbour changes, so it identifies
    what was reviewed rather than where the commit sits in history. `--verbatim`
    keeps whitespace in the hash: without it, a re-indented block — which Python
    reads as a different block — and a string changed from "a b" to "ab" would
    reuse the verdict of the diff they no longer are. `--stable` cannot be
    combined with it; verified that a cherry-pick onto another base keeps the id.
    """
    diff = run_git("diff-tree", "-p", "--no-color", sha, cwd=root)
    if diff.returncode != 0 or not diff.stdout.strip():
        return None
    try:
        result = subprocess.run(
            ["git", "patch-id", "--verbatim"],
            input=diff.stdout,
            cwd=root,
            capture_output=True,
            text=True,
            timeout=GIT_COMMAND_TIMEOUT_SECONDS,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    if result.returncode != 0:
        return None
    parts = result.stdout.split()
    return parts[0] if parts else None


# A suppressor answers: which later commit (if any) changes the place a
# finding points at, so the finding no longer describes the pushed tree.
Suppressor = Callable[[str, int, int], "str | None"]


def changed_files(root: Path, sha: str) -> set[str]:
    """The files a commit itself touched (empty for a merge)."""
    listed = run_git("diff-tree", "--no-commit-id", "--name-only", "-r", sha, cwd=root)
    if listed.returncode != 0:
        raise Refused(f"git could not list the files of {sha[:8]}: {listed.stderr.strip()}")
    return set(listed.stdout.split())


def parse_hunk_header(header: str) -> tuple[int, int, int] | None:
    """The old start, old count and new count of a hunk header, or None."""
    parts = header.split("@@")
    if len(parts) < 3:
        return None
    left, _, right = parts[1].strip().partition(" ")

    def counts(value: str) -> tuple[int, int] | None:
        number, _, length = value.lstrip("-+").partition(",")
        try:
            return int(number), int(length or "1")
        except ValueError:
            return None

    old = counts(left)
    new = counts(right)
    if old is None or new is None:
        return None
    return old[0], old[1], new[1]


def range_coverage(root: Path, base: str, head: str) -> dict[str, list[tuple[int, int]]]:
    """Old-side changed-line ranges of the cumulative diff base..head, per file.

    The finding's line numbers live in the reviewed commit's tree, so the
    only comparable coordinates are the OLD side of what changed after it.
    `--unified=0` keeps hunks to exactly the changed lines, and every option
    here is pinned so the user's git config cannot change the parse: colours,
    external diff drivers, `diff.noprefix`/`diff.mnemonicPrefix`, quoted
    paths and `diff.interHunkContext` (which would merge untouched lines into
    a hunk and silently suppress a neighbour's finding). A whole-file deletion
    covers every line, so findings in a deleted file suppress.
    """
    diff = run_git(
        "-c",
        "core.quotePath=false",
        "diff",
        "--unified=0",
        "--no-color",
        "--no-ext-diff",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        "--inter-hunk-context=0",
        base,
        head,
        cwd=root,
    )
    if diff.returncode != 0:
        raise Refused(f"git could not diff {base[:8]}..{head[:8]}: {diff.stderr.strip()}")

    coverage: dict[str, list[tuple[int, int]]] = {}
    lines = diff.stdout.splitlines()
    path: str | None = None
    index = 0
    while index < len(lines):
        line = lines[index]
        index += 1
        if line.startswith("diff --git ") or line.startswith("diff --cc "):
            path = None
            continue
        if line.startswith("--- ") and path is None:
            # The old-side header of this file section. `--- /dev/null` (a new
            # file) names no old side, so its hunks cover no old line.
            name = line[4:]
            path = name[2:] if name.startswith("a/") else None
            continue
        if not line.startswith("@@") or path is None:
            continue
        parsed = parse_hunk_header(line)
        if parsed is None:
            raise Refused(f"git returned an unparseable hunk header in {base[:8]}..{head[:8]}")
        start_i, old_count, new_count = parsed
        if old_count > 0:
            coverage.setdefault(path, []).append((start_i, start_i + old_count - 1))
        # A hunk's body is exactly its counted lines; skipping them by count
        # keeps a removed line that begins with "--- a/" from being read as the
        # next file's header. "\ No newline" notes are skipped too.
        remaining = old_count + new_count
        while index < len(lines) and remaining > 0:
            body = lines[index]
            index += 1
            if body.startswith("\\"):
                continue
            remaining -= 1
    return coverage


def finding_range(comment: dict) -> tuple[int, int] | None:
    """The finding's line range; None when it cannot be established."""
    start = comment.get("start_line")
    end = comment.get("end_line") or start
    if not isinstance(start, int) or not isinstance(end, int) or start < 1 or end < start:
        return None
    return start, end


def filter_suppressed(blocking: list[dict], suppressor: Suppressor) -> list[dict]:
    """Drop findings a later commit already changed the place of.

    The suppressed findings are printed with the commit that covers them, so
    the verdict stays honest about what was found and why it no longer blocks.
    A finding whose place cannot be established is kept: fail-closed.
    """
    kept: list[dict] = []
    for comment in blocking:
        lines = finding_range(comment)
        covered = suppressor(comment.get("path"), *lines) if lines else None
        if covered is None:
            kept.append(comment)
        else:
            emit(
                [
                    f"ocr push gate: {describe(comment)}",
                    f"ocr push gate: suppressed by a later commit that changes "
                    f"this place ({covered[:8]})",
                ]
            )
    return kept


def waiver_text(value: object) -> str:
    """A finding's or a waiver's text, normalised for prefix matching."""
    return " ".join(str(value or "").split()).casefold()


class Waivers:
    """Findings a later commit closed somewhere other than the place they name.

    The gate's own suppression only sees a fix that changes the same lines, so a
    finding closed by a test, a doc or a workflow would refuse the push forever.
    A waiver records that closure once, with the commit that did it; anything the
    file does not name still blocks, and a file that cannot be read or parsed
    refuses instead of quietly waiving nothing.
    """

    def __init__(
        self,
        entries: list[dict],
        covers: Callable[[str, str], bool] | None = None,
    ) -> None:
        self.entries = entries
        self.covers = covers or (lambda _sha, _closed_by: True)

    def match(self, comment: dict, sha: str) -> dict | None:
        """The waiver for this finding, if it was closed for this commit.

        A waiver names the commit that closed its finding, so it covers the
        findings of that commit and of the commits before it — never a later
        commit that happens to report the same words again.
        """
        path = comment.get("path")
        text = waiver_text(comment.get("content"))
        if not path or not text:
            return None
        for entry in self.entries:
            if entry["path"] != path:
                continue
            prefix = waiver_text(entry["text"])
            if len(prefix) < WAIVER_TEXT_MIN or not text.startswith(prefix):
                continue
            if self.covers(sha, entry["closed_by"]):
                return entry
        return None


def _waiver_date(entry: dict, field: str, index: int) -> date:
    try:
        return date.fromisoformat(str(entry[field]))
    except (KeyError, ValueError) as error:
        raise Refused(
            f"{WAIVERS_FILE} entry {index}: '{field}' must be an ISO date (YYYY-MM-DD)"
        ) from error


def waiver_covers(root: Path) -> Callable[[str, str], bool]:
    """Whether a finding's commit is at or before the commit that closed it."""
    decided: dict[tuple[str, str], bool] = {}

    def covers(sha: str, closed_by: str) -> bool:
        key = (sha, closed_by)
        if key not in decided:
            result = run_git("merge-base", "--is-ancestor", sha, closed_by, cwd=root)
            if result.returncode not in (0, 1):
                raise Refused(
                    f"git could not compare {sha[:8]} with the waiver's closing "
                    f"commit {closed_by[:8]}: {result.stderr.strip()}"
                )
            decided[key] = result.returncode == 0
        return decided[key]

    return covers


def load_waivers(root: Path, revision: str = "HEAD", today: date | None = None) -> Waivers:
    """Read the committed waivers, dropping the ones that have expired.

    The list is read from the history being pushed, not from the working tree:
    an uncommitted edit must not waive a finding, because nothing in the pushed
    history would record it — the same reason there is no skip switch.
    """
    present = run_git("cat-file", "-e", f"{revision}:{WAIVERS_FILE}", cwd=root)
    if present.returncode != 0:
        return Waivers([])
    shown = run_git("show", f"{revision}:{WAIVERS_FILE}", cwd=root)
    if shown.returncode != 0:
        raise Refused(f"could not read {WAIVERS_FILE} at {revision}: {shown.stderr.strip()}")
    raw = shown.stdout
    try:
        data = json.loads(raw)
    except ValueError as error:
        raise Refused(f"{WAIVERS_FILE} is not valid JSON: {error}") from error
    if isinstance(data, dict):
        data = data.get("waivers")
    if not isinstance(data, list):
        raise Refused(f"{WAIVERS_FILE} must hold a list of waivers")

    today = today or date.today()
    entries: list[dict] = []
    for index, entry in enumerate(data, 1):
        if not isinstance(entry, dict):
            raise Refused(f"{WAIVERS_FILE} entry {index} is not an object")
        for field in ("path", "text", "closed_by", "reason"):
            value = entry.get(field)
            if not isinstance(value, str) or not value.strip():
                raise Refused(f"{WAIVERS_FILE} entry {index}: '{field}' is required")
        if len(waiver_text(entry["text"])) < WAIVER_TEXT_MIN:
            raise Refused(
                f"{WAIVERS_FILE} entry {index}: 'text' must be at least "
                f"{WAIVER_TEXT_MIN} characters of the finding it closes"
            )
        _waiver_date(entry, "added", index)
        if "expires" in entry and _waiver_date(entry, "expires", index) < today:
            continue
        entries.append(entry)
    return Waivers(entries, waiver_covers(root))


def apply_waivers(
    blocking: list[dict], waivers: Waivers | None, sha: str
) -> tuple[list[dict], int]:
    """Drop the findings a waiver names, printing each with the commit that closed it."""
    if waivers is None:
        return blocking, 0
    kept: list[dict] = []
    waived = 0
    for comment in blocking:
        entry = waivers.match(comment, sha)
        if entry is None:
            kept.append(comment)
            continue
        waived += 1
        emit(
            [
                f"ocr push gate: {describe(comment)}",
                f"ocr push gate: waived by {WAIVERS_FILE} — closed by "
                f"{str(entry['closed_by'])[:8]}: {entry['reason']}",
            ]
        )
    return kept, waived


def review_commit(
    root: Path,
    command: list[str],
    sha: str,
    identifier: str | None = None,
    minutes: int = BASE_REVIEW_MINUTES,
    suppressor: Suppressor | None = None,
    waivers: Waivers | None = None,
) -> int:
    """Review one commit and return the gate's exit code for it."""
    label = f"commit {sha[:8]}"
    identifier = identifier if identifier is not None else f"commit:{sha}"
    budget_seconds = review_timeout_seconds(minutes)

    cache_path = cache_dir(root) / f"{cache_key(identifier, review_settings_fingerprint())}.json"
    if os.environ.get("OCR_GATE_NO_CACHE", "").strip().lower() not in {
        "1",
        "true",
        "yes",
    }:
        cached = read_cache(cache_path)
        if cached is not None:
            blocking, low = classify(cached["comments"])
            if suppressor is not None:
                blocking = filter_suppressed(blocking, suppressor)
            blocking, waived = apply_waivers(blocking, waivers, sha)
            print(f"ocr push gate: cached verdict for {label}")
            return report(blocking, low, cached.get("session_id"), label, waived=waived)

    print(
        f"ocr push gate: reviewing {label} ("
        f"{minutes} minutes per OCR round; up to {budget_seconds // 60} minutes per attempt)"
    )
    preview_command = [*command, "review", "--commit", sha, "--preview", "--repo", str(root)]
    try:
        preview = subprocess.run(
            preview_command,
            cwd=root,
            capture_output=True,
            text=True,
            timeout=PREVIEW_TIMEOUT_SECONDS,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        return refuse(f"{label}: ocr preview could not run: {error}")
    count = reviewable_count(f"{preview.stdout}\n{preview.stderr}")
    if preview.returncode != 0 or count is None:
        return refuse(f"{label}: ocr preview did not report reviewable files")
    if count == 0:
        print(f"ocr push gate: nothing to review — no reviewable file in {label}")
        return 0

    for attempt in range(1 + PARTIAL_RETRIES):
        if attempt:
            print(
                f"ocr push gate: reviewing {label} again "
                f"(attempt {attempt + 1} of {1 + PARTIAL_RETRIES})"
            )
        with tempfile.TemporaryDirectory(prefix="ocr-gate-") as work:
            output = Path(work) / "review.json"
            review_command = [
                *command,
                "review",
                "--commit",
                sha,
                "--format",
                "json",
                "--output",
                str(output),
                "--audience",
                "agent",
                "--effort",
                EFFORT,
                "--timeout",
                str(minutes),
                "--repo",
                str(root),
            ]
            try:
                review = subprocess.run(
                    review_command,
                    cwd=root,
                    capture_output=True,
                    text=True,
                    timeout=budget_seconds,
                    check=False,
                )
            except (OSError, subprocess.TimeoutExpired) as error:
                return refuse(f"{label}: ocr review could not run: {error}")
            payload = parse_result_file(output)
            if payload is None:
                detail = "no JSON output"
                if review.stderr.strip():
                    detail = f"{detail}: {review.stderr.strip().splitlines()[-1]}"
                return refuse(f"{label}: {detail}")
            session_id = find_value(payload, "session_id")
            session_id = session_id if isinstance(session_id, str) else None
            comments = extract_comments(payload) or []
            if isinstance(payload, dict) and payload.get("status") == "failed":
                message = find_value(payload, "message")
                return refuse_after(
                    comments,
                    session_id,
                    f"review failed: {message}" if message else "review failed",
                    label,
                )
            if extract_comments(payload) is None:
                return refuse(f"{label}: review produced no comment list")
            counts = tool_call_counts(payload)
            if counts is not None and counts[0] == counts[1]:
                # Every tool call failed: whatever came back, nothing was examined.
                return refuse_after(
                    comments,
                    session_id,
                    "the provider returned no usable findings (every tool call failed)",
                    label,
                )
            if partial_failure(payload) is not None:
                partial = partial_failure(payload)
                if attempt < PARTIAL_RETRIES:
                    print(
                        f"ocr push gate: {label}: {partial[0]} of {partial[1]} review subtasks failed; "
                        "the range is reviewed again rather than trusted"
                    )
                    continue
                return refuse_partial(partial, comments, session_id, label)

            # ocr exits non-zero on operational failures; its JSON may still carry findings.
            if review.returncode != 0:
                tail = review.stderr.strip().splitlines()[-1] if review.stderr.strip() else "no stderr"
                return refuse_after(
                    comments,
                    session_id,
                    f"ocr review exited with status {review.returncode}: {tail}",
                    label,
                )

        write_cache(cache_path, comments, session_id)
        blocking, low = classify(comments)
        if suppressor is not None:
            blocking = filter_suppressed(blocking, suppressor)
        blocking, waived = apply_waivers(blocking, waivers, sha)
        return report(blocking, low, session_id, label, waived=waived)
    return refuse(f"{label}: the review did not complete")


def make_suppressor(
    later: list[tuple[str, set[str]]],
    coverage: dict[str, list[tuple[int, int]]],
    fallback: str,
) -> Suppressor:
    """A per-commit check: which later commit changes the place a finding names.

    `later` pairs each later commit with the files it itself touched, newest
    knowledge last; `coverage` holds the cumulative old-side ranges for the
    finding's commit, and `fallback` names the range head when only the net
    change (for instance through a merge) can be attributed.
    """

    def check(path: str, start_line: int, end_line: int) -> str | None:
        covered = False
        for hunk_start, hunk_end in coverage.get(path, []):
            if start_line <= hunk_end and hunk_start <= end_line:
                covered = True
                break
        if not covered:
            return None
        for commit, files in reversed(later):
            if path in files:
                return commit
        return fallback

    return check


def _main() -> int:
    root_result = run_git("rev-parse", "--show-toplevel", cwd=Path.cwd())
    if root_result.returncode != 0:
        return refuse("not inside a git worktree")
    root = Path(root_result.stdout.strip())

    try:
        ranges = push_ranges(root)
    except Refused as error:
        return refuse(str(error))
    if not ranges:
        print("ocr push gate: nothing to review — every local commit is on a remote branch")
        return 0

    try:
        plan = [
            (target, range_commit_count(root, target.base, target.head))
            for target in ranges
        ]
    except Refused as error:
        return refuse(str(error))
    planned = [
        (target, commits, BASE_REVIEW_MINUTES)
        for target, commits in plan
    ]

    command = ocr_command()
    if command is None:
        return refuse("ocr is not installed (mise install)")

    try:
        waivers = load_waivers(root)
    except Refused as error:
        return refuse(str(error))
    if waivers.entries:
        print(f"ocr push gate: {len(waivers.entries)} waiver(s) from {WAIVERS_FILE}")

    worst_case_seconds = sum(
        (review_timeout_seconds(BASE_REVIEW_MINUTES) + PREVIEW_TIMEOUT_SECONDS)
        * (1 + PARTIAL_RETRIES)
        * commits
        for _, commits, _ in planned
    )
    print(
        f"ocr push gate: {len(planned)} review range(s) planned; "
        f"worst-case allowance {worst_case_seconds // 60} minutes"
    )
    for target, commits, _minutes in planned:
        print(
            f"  {range_label(target.base, target.head)}: {commits} commit(s), "
            f"--timeout {BASE_REVIEW_MINUTES} min/round per commit"
        )

    # Verdicts are cached per commit: the key is the patch-id of the commit's
    # own diff, so a rebase, an amend or a fix of one commit never invalidates
    # its neighbours. Every range is still walked even after a refusal, so one
    # push shows all its findings at once; any refusal refuses the push. A gate
    # that crashes refuses too, and says so, instead of dying without a verdict.
    settings = review_settings_fingerprint()
    cache_disabled = os.environ.get("OCR_GATE_NO_CACHE", "").strip().lower() in {
        "1",
        "true",
        "yes",
    }
    worst = 0
    reviewed_count = 0
    review_seconds = 0.0
    uncovered_total = 0
    for target, commits, _minutes in planned:
        label = range_label(target.base, target.head)
        try:
            shas = range_commit_shas(root, target.base, target.head)
        except Refused as error:
            worst = max(worst, refuse(str(error)))
            continue
        cached_hits: list[tuple[str, dict]] = []
        uncovered: list[tuple[str, str]] = []
        merges: list[str] = []
        for sha in shas:
            if is_merge_commit(root, sha):
                # A plain merge adds no content of its own; one that changes the
                # merged tree (a hand-resolved conflict, an evil merge) holds a
                # diff neither parent's commit contains, and nothing reviewed it.
                try:
                    resolves = merge_introduces_content(root, sha)
                except Refused as error:
                    worst = max(worst, refuse(f"{error}"))
                    resolves = True
                if resolves:
                    worst = max(
                        worst,
                        refuse(
                            f"commit {sha[:8]} is a merge that changes the merged "
                            "tree; nothing reviews a conflict resolution. Put the "
                            "resolution on the branch you merge and merge again, or "
                            "redo the merge without editing it"
                        ),
                    )
                else:
                    merges.append(sha)
                continue
            identifier = commit_patch_id(root, sha) or f"commit:{sha}"
            payload = (
                None
                if cache_disabled
                else read_cache(cache_dir(root) / f"{cache_key(identifier, settings)}.json")
            )
            if payload is None:
                uncovered.append((sha, identifier))
            else:
                cached_hits.append((sha, payload))
        print(
            f"ocr push gate: {label}: {len(shas)} commit(s) — "
            f"{len(cached_hits)} cached verdict(s), {len(uncovered)} to review, "
            f"{len(merges)} merge commit(s) skipped"
        )
        # Cached commits cost nothing, so the bound is on the work this push
        # buys, not on how long its history happens to be: twenty reviews at
        # three at a time is already several hours of hook time. The count is
        # across every range, because one push reviews all of them.
        uncovered_total += len(uncovered)
        if uncovered_total > MAX_STAGE_COMMITS:
            worst = max(
                worst,
                refuse(
                    f"this push leaves {uncovered_total} commit(s) to review; one push "
                    f"reviews at most {MAX_STAGE_COMMITS}. Push a first stage of at most "
                    f"{MAX_STAGE_COMMITS} commits explicitly (git push origin "
                    "<sha>:<branch>) and the rest in the next push"
                ),
            )
            continue
        # Suppression: a finding only blocks while no later commit in this
        # range changes the place it points at, measured on the old side of
        # the cumulative diff from the finding's commit to the range head —
        # the one coordinate system the finding's lines also live in. A diff
        # that cannot be computed suppresses nothing — a finding then stays
        # blocking.
        coverage_cache: dict[str, dict[str, list[tuple[int, int]]] | None] = {}
        touched_cache: dict[str, set[str] | None] = {}
        for sha in shas:
            try:
                touched_cache[sha] = changed_files(root, sha)
            except Refused as error:
                print(f"ocr push gate: {error}")
                touched_cache[sha] = None
        suppressors: dict[str, Suppressor] = {}
        for index, sha in enumerate(shas):
            later = [
                (other, touched_cache[other] or set())
                for other in shas[index + 1 :]
            ]
            if sha not in coverage_cache:
                try:
                    coverage_cache[sha] = range_coverage(root, sha, target.head)
                except Refused as error:
                    print(f"ocr push gate: {error}")
                    coverage_cache[sha] = None
            coverage = coverage_cache[sha]
            if coverage is None:
                suppressors[sha] = make_suppressor([], {}, target.head)
            else:
                suppressors[sha] = make_suppressor(later, coverage, target.head)

        for sha, payload in cached_hits:
            blocking, low = classify(payload["comments"])
            if blocking:
                blocking = filter_suppressed(blocking, suppressors[sha])
            blocking, waived = apply_waivers(blocking, waivers, sha)
            # Every cached commit still reports its verdict: a run whose commits
            # are all cached must end on "no medium/high findings", not on
            # nothing, or a clean cached push reads like a review that never ran.
            worst = max(
                worst,
                report(
                    blocking,
                    low,
                    payload.get("session_id"),
                    f"commit {sha[:8]}",
                    waived=waived,
                ),
            )
        if uncovered:
            # Commits are independent, so a handful of reviews run at once; each
            # has its own temporary directory and its own OCR session, and a
            # commit that has to be reviewed again occupies one worker only.
            workers = min(REVIEW_PARALLEL, len(uncovered))
            print(
                f"ocr push gate: reviewing {len(uncovered)} commit(s), "
                f"{workers} in parallel"
            )
            started = time.monotonic()
            with ThreadPoolExecutor(max_workers=workers) as pool:
                pending = {
                    pool.submit(
                        review_commit,
                        root,
                        command,
                        sha,
                        identifier,
                        BASE_REVIEW_MINUTES,
                        suppressors[sha],
                        waivers,
                    ): sha
                    for sha, identifier in uncovered
                }
                for future in as_completed(pending):
                    sha = pending[future]
                    try:
                        code = future.result()
                    except Exception as error:  # noqa: BLE001 — the push stops whatever broke
                        code = refuse(f"commit {sha[:8]}: review crashed: {error!r}")
                    worst = max(worst, code)
            review_seconds += time.monotonic() - started
            reviewed_count += len(uncovered)
    if reviewed_count:
        print(
            f"ocr push gate: reviewed {reviewed_count} commit(s) "
            f"in {review_seconds / 60:.1f} minutes"
        )
    return worst


def main() -> int:
    """Run the gate, refusing safely if any unexpected ordinary exception escapes."""
    try:
        return _main()
    except Exception as error:  # noqa: BLE001 — fail closed even before review starts
        return refuse(f"gate could not complete safely: {error!r}")


if __name__ == "__main__":
    sys.exit(main())
