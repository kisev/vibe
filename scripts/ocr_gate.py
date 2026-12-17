#!/usr/bin/env python3
"""Review every local ref with unpushed commits as one native OCR range per ref.

No per-commit runs, no suppression tables and no waivers. Completed verdicts
are recorded in the shared git directory per ref, so a retry or a push with no
new commits never pays for the same range twice. New commits after a clean
verdict review only the new range; a blocked range stays the subject until a
clean verdict covers it. An incomplete OCR review is resumed natively up to
twice, reusing completed files and retrying only failed ones.

The gate fails closed: missing OCR, provider failure, timeout, a failed or
still-incomplete review, or a result without a comment list refuses the push
and leaves the recorded verdict untouched. A critical, high or medium finding
refuses with the findings printed; low findings are printed and pass.
"""

from __future__ import annotations

import json
import os
import shlex
import shutil
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path

EFFORT_ROUNDS: dict[str, int] = {"low": 1, "medium": 2, "high": 3}
DEFAULT_EFFORT = "medium"
DEFAULT_TIMEOUT_MINUTES = 45
GIT_TIMEOUT_SECONDS = 30
BLOCKING_SEVERITIES = {"high", "medium", "critical"}
REFUSED = "; the push is refused"
STATE_VERSION = 1
MAX_RESUME_ATTEMPTS = 3


class Refused(Exception):
    """The gate cannot produce a trustworthy verdict."""


def run_git(root: Path, *args: str) -> subprocess.CompletedProcess[str]:
    try:
        return subprocess.run(
            ["git", *args],
            cwd=root,
            capture_output=True,
            text=True,
            timeout=GIT_TIMEOUT_SECONDS,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        raise Refused(f"git {' '.join(args)} failed: {error}") from error


def git_out(root: Path, *args: str) -> str:
    result = run_git(root, *args)
    if result.returncode != 0:
        detail = result.stderr.strip() or f"exit {result.returncode}"
        raise Refused(f"git {' '.join(args)} failed: {detail}")
    return result.stdout.strip()


def is_ancestor(root: Path, older: str, newer: str) -> bool:
    result = run_git(root, "merge-base", "--is-ancestor", older, newer)
    return result.returncode == 0


def ocr_command() -> list[str] | None:
    override = os.environ.get("OCR_GATE_OCR")
    if override:
        return shlex.split(override)
    if shutil.which("mise") is None:
        return None
    return ["mise", "exec", "--", "ocr"]


def refusal(reason: str) -> int:
    print(f"ocr push gate: review NOT run — {reason}{REFUSED}")
    return 1


def common_git_dir(root: Path) -> Path:
    value = git_out(root, "rev-parse", "--git-common-dir")
    path = Path(value)
    return path if path.is_absolute() else (root / path).resolve()


def state_file(root: Path) -> Path:
    return common_git_dir(root) / "ocr-gate" / "state.json"


def read_state(root: Path) -> dict:
    path = state_file(root)
    if not path.exists():
        return {"version": STATE_VERSION, "branches": {}}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise Refused(f"review state {path} cannot be read: {error}") from error
    if not isinstance(data, dict) or not isinstance(data.get("branches"), dict):
        raise Refused(f"review state {path} has an unknown shape")
    return data


def write_state(root: Path, state: dict) -> None:
    path = state_file(root)
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.with_suffix(f".{os.getpid()}.tmp")
        temporary.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
        temporary.replace(path)
    except OSError as error:
        raise Refused(f"review state {path} cannot be written: {error}") from error


def current_branch(root: Path) -> str:
    result = run_git(root, "symbolic-ref", "--quiet", "--short", "HEAD")
    if result.returncode != 0:
        return "HEAD"
    return result.stdout.strip() or "HEAD"


def has_unpushed(root: Path, tip: str) -> bool:
    result = run_git(root, "rev-list", "--max-count=1", tip, "--not", "--remotes")
    if result.returncode != 0:
        raise Refused(f"git could not list unpushed commits: {result.stderr.strip()}")
    return bool(result.stdout.strip())


def local_targets(root: Path) -> list[tuple[str, str]]:
    """Every local branch, tag or HEAD with commits no remote ref contains."""
    targets: list[tuple[str, str]] = []
    branch = current_branch(root)
    head = run_git(root, "rev-parse", "--verify", "-q", "HEAD")
    if head.returncode != 0:
        if not (head.returncode == 1 and not head.stderr.strip()):
            raise Refused(f"git could not resolve HEAD: {head.stderr.strip()}")
    else:
        sha = head.stdout.strip()
        key = f"refs/heads/{branch}" if branch != "HEAD" else branch
        targets.append((key, sha))
    refs = run_git(
        root,
        "for-each-ref",
        "--format=%(refname) %(*objectname) %(objectname)",
        "refs/heads/",
        "refs/tags/",
    )
    if refs.returncode != 0:
        raise Refused(f"git could not list local refs: {refs.stderr.strip()}")
    seen = {sha for _, sha in targets}
    for line in refs.stdout.splitlines():
        parts = line.split(" ")
        if len(parts) != 3:
            continue
        refname, peeled, direct = parts
        sha = peeled or direct
        if not sha or refname == f"refs/heads/{branch}" or sha in seen:
            continue
        if has_unpushed(root, sha):
            targets.append((refname, sha))
            seen.add(sha)
    return [(key, sha) for key, sha in targets if has_unpushed(root, sha)]


def remote_refs(root: Path, head: str, limit: int = 64) -> list[str]:
    seen: list[str] = []
    for extra in (["--merged", head], []):
        refs = run_git(
            root,
            "for-each-ref",
            f"--count={limit}",
            "--sort=-committerdate",
            "--format=%(refname)",
            *extra,
            "refs/remotes/",
        )
        if refs.returncode != 0:
            raise Refused(f"git could not list remote refs: {refs.stderr.strip()}")
        for ref in refs.stdout.split():
            if not ref.endswith("/HEAD") and ref not in seen:
                seen.append(ref)
        if seen:
            break
    return seen


def closest_remote_base(root: Path, head: str) -> str | None:
    candidates: list[tuple[int, str]] = []
    seen_bases: set[str] = set()
    for ref in remote_refs(root, head):
        merged = run_git(root, "merge-base", head, ref)
        if merged.returncode != 0 or not merged.stdout.strip():
            if merged.returncode not in (0, 1) or merged.stderr.strip():
                raise Refused(
                    f"git could not merge-base {head[:8]} with {ref}: {merged.stderr.strip()}"
                )
            continue
        base = merged.stdout.strip()
        if base in seen_bases:
            continue
        seen_bases.add(base)
        counted = run_git(root, "rev-list", "--count", f"{base}..{head}")
        if counted.returncode != 0:
            raise Refused(f"git could not count {base[:8]}..{head[:8]}: {counted.stderr.strip()}")
        try:
            candidates.append((int(counted.stdout.strip()), base))
        except ValueError as error:
            raise Refused("git returned an invalid commit count") from error
    if not candidates:
        return None
    return min(candidates)[1]


def root_fallback(root: Path, head: str) -> str | None:
    listed = run_git(root, "rev-list", "--max-parents=0", "--max-count=2", head)
    if listed.returncode != 0:
        raise Refused(f"git could not find the root commits for {head[:8]}: {listed.stderr.strip()}")
    roots = listed.stdout.split()
    if len(roots) > 1:
        return None
    return roots[0] if roots else None


def review_start(root: Path, base: str, head: str, record: dict | None) -> tuple[str, bool]:
    """Return (start, already_reviewed) for the range that still needs a verdict."""
    if not record:
        return base, False
    tip = record.get("reviewed_tip")
    if not isinstance(tip, str) or not tip:
        return base, False
    if not is_ancestor(root, tip, head):
        # A rebase or other rewrite moved the history; the recorded tip cannot
        # cover this tree, so the whole unpushed range is reviewed again.
        return base, False
    if record.get("verdict") == "blocked":
        if tip == head:
            return tip, True
        registered = record.get("range_start")
        if isinstance(registered, str) and is_ancestor(root, base, registered):
            return registered, False
        return base, False
    if is_ancestor(root, base, tip):
        return tip, tip == head
    if is_ancestor(root, tip, base):
        return base, base == head
    return base, False


def normalize_effort() -> str:
    effort = os.environ.get("OCR_GATE_EFFORT", DEFAULT_EFFORT).strip().lower()
    if effort not in EFFORT_ROUNDS:
        raise Refused(f"OCR_GATE_EFFORT must be low, medium or high (got {effort!r})")
    return effort


def timeout_minutes() -> int:
    raw = os.environ.get("OCR_GATE_TIMEOUT", str(DEFAULT_TIMEOUT_MINUTES)).strip()
    try:
        value = int(raw)
    except ValueError as error:
        raise Refused(f"OCR_GATE_TIMEOUT must be a whole number of minutes (got {raw!r})") from error
    if value <= 0:
        raise Refused(f"OCR_GATE_TIMEOUT must be positive (got {value})")
    return value


def severity(comment: dict) -> str:
    return str(comment.get("severity") or comment.get("level") or "unknown").strip().lower()


def describe(comment: dict) -> str:
    path = comment.get("path") or comment.get("file") or "?"
    line = comment.get("start_line") or comment.get("line") or "?"
    text = " ".join(str(comment.get("content") or comment.get("message") or "").split())
    return f"{path}:{line} [{severity(comment)}] {text}"


def find_value(payload: object, key: str) -> object | None:
    """Find the first value for `key` in a JSON document, including wrapped results."""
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


def comments_of(payload: object) -> list[dict] | None:
    comments = find_value(payload, "comments")
    if isinstance(comments, list):
        return [comment for comment in comments if isinstance(comment, dict)]
    if comments is None:
        summary = find_value(payload, "summary")
        if isinstance(summary, dict) and summary.get("comments") == 0:
            status = find_value(payload, "status")
            if status != "failed":
                return []
    return None


def tool_failures(payload: object) -> tuple[int, int] | None:
    calls = find_value(payload, "tool_calls")
    if not isinstance(calls, dict):
        return None
    total = calls.get("total")
    failure = calls.get("failure")
    if isinstance(total, int) and isinstance(failure, int) and total > 0:
        return failure, total
    return None


def failed_files(payload: object) -> int:
    summary = find_value(payload, "summary")
    if isinstance(summary, dict):
        failed = summary.get("failed_files")
        if isinstance(failed, int):
            return failed
    manifest = find_value(payload, "manifest")
    if isinstance(manifest, dict):
        coverage = manifest.get("coverage")
        if isinstance(coverage, dict):
            failed = coverage.get("failed")
            if isinstance(failed, list):
                return len(failed)
    return 0


def terminal_state(payload: object) -> str | None:
    manifest = find_value(payload, "manifest")
    if isinstance(manifest, dict):
        state = manifest.get("terminal_state")
        if isinstance(state, str):
            return state
    return None


def print_findings(comments: list[dict]) -> None:
    for comment in comments:
        print(describe(comment))


def session_line(session_id: object) -> str | None:
    if isinstance(session_id, str) and session_id:
        return f"review session: ocr session show {session_id}"
    return None


def report_blocking(
    blocking: list[dict], low_count: int, session_id: object, start: str, head: str
) -> int:
    print(f"ocr push gate: blocking findings in {start[:8]}..{head[:8]}")
    print_findings(blocking)
    if low_count:
        print(f"{low_count} low finding(s) not shown; inspect the review session for details.")
    line = session_line(session_id)
    if line:
        print(line)
    print(f"ocr push gate: refused — {len(blocking)} blocking finding(s). Fix them with new commits and push again.")
    return 1


def report_clean(low: list[dict], session_id: object, start: str, head: str) -> int:
    print_findings(low)
    line = session_line(session_id)
    if line and low:
        print(line)
    print(f"ocr push gate: range {start[:8]}..{head[:8]} clean ({len(low)} low).")
    return 0


def record_verdict(
    root: Path,
    branch: str,
    base: str,
    start: str,
    head: str,
    payload: dict,
    blocking: list[dict],
    low: list[dict],
) -> None:
    state = read_state(root)
    state["version"] = STATE_VERSION
    state["branches"][branch] = {
        "base": base,
        "range_start": start,
        "reviewed_tip": head,
        "verdict": "blocked" if blocking else "clean",
        "session_id": find_value(payload, "session_id"),
        "blocking": blocking,
        "low": len(low),
        "reviewed_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }
    write_state(root, state)


def cached_verdict(record: dict) -> int:
    blocking = [item for item in record.get("blocking", []) if isinstance(item, dict)]
    low_count = record.get("low") if isinstance(record.get("low"), int) else 0
    session_id = record.get("session_id")
    start = str(record.get("range_start") or record.get("reviewed_tip") or "?")
    head = str(record.get("reviewed_tip") or start)
    label = f"{start[:8]}..{head[:8]}"
    if record.get("verdict") == "blocked" and blocking:
        print(f"ocr push gate: cached verdict for {label}")
        return report_blocking(blocking, low_count, session_id, start, head)
    if record.get("verdict") == "clean":
        print(f"ocr push gate: cached clean verdict for {label} ({low_count} low).")
        return 0
    return refusal(f"recorded verdict for {label} is incomplete")


def run_review(
    root: Path, command: list[str], base: str | None, start: str, head: str, branch: str
) -> int:
    effort = normalize_effort()
    minutes = timeout_minutes()
    deadline = (minutes * EFFORT_ROUNDS[effort] + 1) * 60
    label = f"{start[:8]}..{head[:8]}" if base is not None else f"commit {head[:8]}"
    print(
        f"ocr push gate: reviewing {label} as one range "
        f"(effort {effort}, timeout {minutes} min/round, up to {deadline // 60} min)"
    )
    revision_args = ["--from", start, "--to", head] if base is not None else ["--commit", head]
    budget = os.environ.get("OCR_GATE_MAX_TOKENS_BUDGET", "").strip()
    review_env = os.environ.copy()
    review_env.setdefault("OCR_LLM_TIMEOUT", "900")
    started = time.monotonic()
    session: str | None = None
    payload: dict | None = None
    comments: list[dict] = []
    session_id: object = None
    with tempfile.TemporaryDirectory(prefix="ocr-gate-") as work:
        for attempt in range(1 + MAX_RESUME_ATTEMPTS):
            output = Path(work) / f"review-{attempt}.json"
            review_command = [
                *command,
                "review",
                *revision_args,
                "--format",
                "json",
                "--output",
                str(output),
                "--audience",
                "agent",
                "--effort",
                effort,
                "--timeout",
                str(minutes),
                "--repo",
                str(root),
            ]
            if session:
                review_command.extend(["--resume", session])
            if budget:
                review_command.extend(["--max-tokens-budget", budget])
            try:
                review = subprocess.run(
                    review_command,
                    cwd=root,
                    env=review_env,
                    capture_output=True,
                    text=True,
                    timeout=deadline,
                    check=False,
                )
            except subprocess.TimeoutExpired as error:
                return refusal(f"ocr review timed out after {deadline // 60} min: {error}")
            except OSError as error:
                return refusal(f"ocr review could not run: {error}")
            try:
                loaded = json.loads(output.read_text(encoding="utf-8"))
            except (OSError, ValueError) as error:
                if review.returncode != 0:
                    tail = review.stderr.strip().splitlines()[-1] if review.stderr.strip() else "no stderr"
                    return refusal(f"ocr review exited with status {review.returncode}: {tail}")
                detail = "no JSON output"
                if review.stderr.strip():
                    detail = f"{detail}: {review.stderr.strip().splitlines()[-1]}"
                return refusal(f"{detail} ({error})")
            if not isinstance(loaded, dict):
                return refusal("review produced an unexpected result shape")
            payload = loaded
            comments = comments_of(payload) or []
            session_id = find_value(payload, "session_id")
            status = find_value(payload, "status")
            incomplete_files = failed_files(payload)
            terminal = terminal_state(payload)
            incomplete = incomplete_files > 0 or terminal in {"failed", "incomplete", "partial"}
            if incomplete and session_id and attempt < MAX_RESUME_ATTEMPTS:
                print(
                    f"ocr push gate: incomplete review ({incomplete_files} file(s) failed); "
                    f"resuming only the failed files from session {session_id}"
                )
                session = str(session_id)
                continue
            if status == "failed":
                if comments:
                    print_findings(comments)
                line = session_line(session_id)
                if line:
                    print(line)
                message = find_value(payload, "message") or "review failed"
                return refusal(str(message))
            if incomplete:
                if comments:
                    print_findings(comments)
                line = session_line(session_id)
                if line:
                    print(line)
                return refusal(
                    f"incomplete review: {incomplete_files} file(s) failed "
                    f"(terminal state {terminal or 'unknown'})"
                )
            if comments_of(payload) is None:
                return refusal("review produced no comment list")
            if review.returncode != 0:
                if comments:
                    print_findings(comments)
                line = session_line(session_id)
                if line:
                    print(line)
                tail = review.stderr.strip().splitlines()[-1] if review.stderr.strip() else "no stderr"
                return refusal(f"ocr review exited with status {review.returncode}: {tail}")
            break
        else:
            return refusal("review did not complete after resuming failed files")
    elapsed = time.monotonic() - started
    assert payload is not None
    failures = tool_failures(payload)
    if failures is not None and failures[0] == failures[1]:
        if comments:
            print_findings(comments)
        line = session_line(session_id)
        if line:
            print(line)
        return refusal("the provider returned no usable findings (every tool call failed)")
    if failures is not None and failures[0] > 0:
        print(
            f"ocr push gate: warning — {failures[0]} of {failures[1]} tool calls failed, "
            "but OCR marked every file complete"
        )
    blocking = [comment for comment in comments if severity(comment) in BLOCKING_SEVERITIES]
    low = [comment for comment in comments if severity(comment) not in BLOCKING_SEVERITIES]
    code = (
        report_blocking(blocking, len(low), session_id, start, head)
        if blocking
        else report_clean(low, session_id, start, head)
    )
    try:
        record_verdict(root, branch, base or head, start, head, payload, blocking, low)
    except Refused as error:
        print(f"ocr push gate: warning — the verdict was not recorded: {error}")
    print(f"ocr push gate: review took {elapsed / 60:.1f} min")
    return code


def _main() -> int:
    root_result = run_git(Path.cwd(), "rev-parse", "--show-toplevel")
    if root_result.returncode != 0:
        return refusal("not inside a git worktree")
    root = Path(root_result.stdout.strip())
    targets = local_targets(root)
    if not targets:
        print("ocr push gate: nothing to review — every local commit is on a remote branch")
        return 0
    worst = 0
    for key, head in targets:
        base = closest_remote_base(root, head)
        if base is None:
            root_commit = root_fallback(root, head)
            if root_commit is None:
                worst = max(
                    worst,
                    refusal(
                        f"no remote-tracking branch shares history with {key} and the history has "
                        "multiple roots; fetch the remote (git fetch origin) first"
                    ),
                )
                continue
            if root_commit != head:
                command = ocr_command()
                if command is None:
                    return refusal("ocr is not installed (mise install)")
                root_key = f"{key}:root"
                root_record = read_state(root)["branches"].get(root_key)
                if isinstance(root_record, dict) and root_record.get("reviewed_tip") == root_commit:
                    worst = max(worst, cached_verdict(root_record))
                else:
                    try:
                        worst = max(
                            worst,
                            run_review(root, command, None, root_commit, root_commit, root_key),
                        )
                    except Refused as error:
                        worst = max(worst, refusal(str(error)))
            base = None if root_commit == head else root_commit
        state = read_state(root)
        record = state["branches"].get(key)
        if base is not None and isinstance(record, dict):
            start, cached = review_start(root, base, head, record)
            if cached:
                worst = max(worst, cached_verdict(record))
                continue
        else:
            start = base or head
        command = ocr_command()
        if command is None:
            return refusal("ocr is not installed (mise install)")
        try:
            worst = max(worst, run_review(root, command, base, start, head, key))
        except Refused as error:
            worst = max(worst, refusal(str(error)))
    return worst


def main() -> int:
    try:
        return _main()
    except Refused as error:
        return refusal(str(error))
    except Exception as error:  # noqa: BLE001 — the gate fails closed on any crash
        return refusal(f"gate could not complete safely: {error!r}")


if __name__ == "__main__":
    sys.exit(main())
