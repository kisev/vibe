#!/usr/bin/env -S uv run
"""Tests for `scripts/setup_sidecars.sh`.

    uv run scripts/setup_sidecars_test.py

The script downloads a release, compiles the server and fetches ffmpeg, so it
runs from a scratch tree: a copy of the script beside recording stubs for
`server_source.sh`, `server_build.sh`, the helper scripts and `gh`, with a
stub `python3` answering the version read and the ffmpeg fetch. The checkout's
own `desktop/src-tauri/binaries` is never touched, and neither is the network.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
SCRIPT = REPO / "scripts" / "setup_sidecars.sh"

# `gh release download <tag> --repo kisev/vibe --pattern <asset> --dir <dir> --clobber`
GH = r'''#!/bin/bash
set -euo pipefail
if [ "$1 $2" = "auth status" ]; then
    [ "${STUB_AUTH_FAIL:-0}" = "0" ]
    exit
fi
if [ "$1 $2" = "release view" ]; then
    tag="$3"
    printf 'view %s\n' "$tag" >>"${STUB_EVENTS:?}"
    case "${STUB_RELEASE_VIEW:-ok}" in
    ok) ;;
    missing) echo "release not found" >&2; exit 1 ;;
    *) echo "network unavailable" >&2; exit 1 ;;
    esac
    if [ "${STUB_RELEASE_ASSETS:-present}" = "present" ]; then
        printf '%s\n' vibe-server-darwin-arm64 vibe-server-darwin-amd64 \
            vibe-server-windows-amd64.exe vibe-server-linux-amd64 vibe-server-linux-arm64
    fi
    exit
fi
[ "$1 $2" = "release download" ] || exit 2
tag="$3"
asset=""
dir=""
while [ "$#" -gt 0 ]; do
    case "$1" in
    --pattern) asset="$2" ;;
    --dir) dir="$2" ;;
    esac
    shift
done
printf 'download %s %s\n' "$tag" "$asset" >>"${STUB_EVENTS:?}"
[ "${STUB_DOWNLOAD:-ok}" = ok ] || exit 1
printf 'downloaded\n' >"$dir/$asset"
'''

RUSTC = r'''#!/bin/bash
set -euo pipefail
[ "${STUB_RUSTC_FAIL:-0}" = "0" ] || exit 1
printf 'rustc 1.0.0\nhost: %s\n' "${STUB_TRIPLE:-x86_64-unknown-linux-gnu}"
'''

PYTHON = r'''#!/bin/bash
set -euo pipefail
if [ "$1" = "-c" ]; then
    printf 'version-read\n' >>"${STUB_EVENTS:?}"
    [ "${STUB_VERSION_ERROR:-0}" = "1" ] && exit 1
    sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' desktop/src-tauri/tauri.conf.json
    exit 0
fi
case "$1" in
*fetch_ffmpeg.py)
    printf 'ffmpeg %s%s\n' "${TRIPLE:?}" "${EXE:-}" >>"${STUB_EVENTS:?}"
    printf 'ffmpeg sidecar\n' >"desktop/src-tauri/binaries/ffmpeg-${TRIPLE}${EXE:-}"
    chmod 755 "desktop/src-tauri/binaries/ffmpeg-${TRIPLE}${EXE:-}"
    ;;
esac
'''

SERVER_SOURCE = r'''#!/bin/bash
printf 'source %s %s\n' "$1" "${STUB_VERDICT:-release}" >>"${STUB_EVENTS:?}"
printf '%s\n' "${STUB_VERDICT:-release}"
'''

GIT = r'''#!/bin/bash
set -euo pipefail
[ "${STUB_GIT_FAIL:-0}" = "1" ] && exit 1
case "$*" in
"rev-parse --verify HEAD:server")
    printf '%s\n' "${STUB_TREE_REVISION:-tree-a}"
    ;;
"diff --binary HEAD -- server")
    printf '%s\n' "${STUB_TREE_DIFF:-clean}"
    ;;
"status --porcelain --untracked-files=all -- server")
    printf '%s\n' "${STUB_TREE_STATUS:-}"
    ;;
"ls-files --others --exclude-standard -z -- server")
    exit 0
    ;;
"hash-object --stdin")
    sha256sum | cut -d' ' -f1
    ;;
*)
    exit 1
    ;;
esac
'''

SERVER_BUILD = r'''#!/bin/bash
set -euo pipefail
printf 'build %s\n' "$1" >>"${STUB_EVENTS:?}"
[ "${STUB_BUILD_FAIL:-0}" = "0" ] || exit 1
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
exe=""
case "$1" in
*windows*) exe=".exe" ;;
esac
printf 'tree-built\n' >"$root/desktop/src-tauri/binaries/vibe-server-$1$exe"
chmod 755 "$root/desktop/src-tauri/binaries/vibe-server-$1$exe"
'''

GGML_LIBS = r'''#!/bin/bash
printf 'ggml-libs %s\n' "${TRIPLE:?}" >>"${STUB_EVENTS:?}"
'''

DIARIZE = r'''#!/bin/bash
set -euo pipefail
printf 'diarize %s\n' "${TRIPLE:?}" >>"${STUB_EVENTS:?}"
if [ "${STUB_DIARIZE_EMPTY:-0}" = "1" ]; then
    exit 0
fi
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
exe="${EXE:-}"
printf 'helper\n' >"$root/desktop/src-tauri/binaries/vibe-diarize-native-${TRIPLE}${exe}"
chmod 755 "$root/desktop/src-tauri/binaries/vibe-diarize-native-${TRIPLE}${exe}"
'''

PATH_STUBS = {"gh": GH, "rustc": RUSTC, "python3": PYTHON, "git": GIT}
TREE_STUBS = {
    "scripts/ci/server_source.sh": SERVER_SOURCE,
    "scripts/server_build.sh": SERVER_BUILD,
    "scripts/ci/ggml-libs.sh": GGML_LIBS,
    "scripts/ci/diarize-helper.sh": DIARIZE,
}
PROVENANCE_INPUTS = (
    "scripts/ci/fetch_ffmpeg.py",
    "scripts/ci/ggml-libs.sh",
    "scripts/ggml_libs.sh",
    "scripts/ci/diarize-helper.sh",
    "scripts/server_build.sh",
)
# Real helper scripts the script under test invokes (no stubs).
REAL_SCRIPTS = ("scripts/ci/server_asset_name.sh",)
LINUX = "x86_64-unknown-linux-gnu"
MAC = "aarch64-apple-darwin"
WINDOWS = "x86_64-pc-windows-msvc"

# The suites drive bash scripts; resolve the interpreter instead of
# assuming /bin/bash, which a native Windows shell has no reason to provide.
BASH = shutil.which("bash")


@unittest.skipUnless(BASH, "the contract suites drive bash scripts")
class SetupSidecarsTest(unittest.TestCase):
    def setUp(self) -> None:
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.path = self.root / "bin"
        self.path.mkdir()
        for name, body in PATH_STUBS.items():
            stub = self.path / name
            stub.write_text(body, encoding="utf-8")
            stub.chmod(0o755)
        for name, body in TREE_STUBS.items():
            stub = self.root / name
            stub.parent.mkdir(parents=True, exist_ok=True)
            stub.write_text(body, encoding="utf-8")
            stub.chmod(0o755)
        for name in PROVENANCE_INPUTS:
            if name in TREE_STUBS:
                # This stub is both a provenance input and the command setup invokes.
                continue
            source = REPO / name
            destination = self.root / name
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, destination)
        for name in REAL_SCRIPTS:
            source = REPO / name
            destination = self.root / name
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, destination)
        (self.root / "desktop/src-tauri/binaries").mkdir(parents=True)
        (self.root / "desktop/src-tauri/tauri.conf.json").write_text('{"version": "1.1.0"}\n', encoding="utf-8")
        # A copy, so ROOT resolves to the scratch tree and not to the checkout.
        (self.root / "scripts/setup_sidecars.sh").write_text(SCRIPT.read_text(encoding="utf-8"), encoding="utf-8")
        self.events = self.root / "events.log"
        self.events.write_text("", encoding="utf-8")

    def binaries(self) -> Path:
        return self.root / "desktop/src-tauri/binaries"

    def stage(self, name: str, content: bytes = b"stale", executable: bool = True) -> None:
        path = self.binaries() / name
        path.write_bytes(content)
        path.chmod(0o755 if executable else 0o644)

    def run_setup(self, *args: str, env: dict[str, str] | None = None) -> subprocess.CompletedProcess[str]:
        environment = dict(os.environ)
        for variable in (
            "VIBE_LOCAL_SERVER",
            "STUB_VERDICT",
            "STUB_DOWNLOAD",
            "STUB_TRIPLE",
            "STUB_VERSION_ERROR",
            "STUB_RELEASE_ASSETS",
            "STUB_RELEASE_VIEW",
            "STUB_AUTH_FAIL",
            "STUB_RUSTC_FAIL",
            "STUB_TREE_REVISION",
            "STUB_TREE_DIFF",
            "STUB_TREE_STATUS",
            "STUB_DIARIZE_EMPTY",
        ):
            environment.pop(variable, None)
        environment["PATH"] = f"{self.path}{os.pathsep}{environment['PATH']}"
        environment["STUB_EVENTS"] = str(self.events)
        if env:
            environment.update(env)
        return subprocess.run(
            [BASH, str(self.root / "scripts/setup_sidecars.sh"), *args],
            cwd=self.root,
            env=environment,
            capture_output=True,
            text=True,
            check=False,
        )

    def event_lines(self) -> list[str]:
        return self.events.read_text(encoding="utf-8").splitlines()

    def content(self, name: str) -> str:
        return (self.binaries() / name).read_text(encoding="utf-8")

    def test_a_matching_tree_downloads_the_server_of_the_app_release(self) -> None:
        result = self.run_setup(LINUX)

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.event_lines(), ["version-read", "source v1.1.0 release", "view v1.1.0", "download v1.1.0 vibe-server-linux-amd64", "ggml-libs x86_64-unknown-linux-gnu", "diarize x86_64-unknown-linux-gnu"])
        self.assertEqual(self.content("vibe-server-x86_64-unknown-linux-gnu"), "downloaded\n")
        self.assertIn("installed vibe-server-x86_64-unknown-linux-gnu from v1.1.0 (server/ is the tree of v1.1.0)", result.stdout)
        self.assertEqual(self.content("vibe-diarize-native-x86_64-unknown-linux-gnu"), "helper\n")

    def test_staged_release_sidecars_are_left_alone(self) -> None:
        first = self.run_setup(LINUX)
        self.assertEqual(first.returncode, 0, first.stderr)
        self.stage("vibe-server-x86_64-unknown-linux-gnu", b"released")
        result = self.run_setup(LINUX)

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("already in place", result.stdout)
        self.assertEqual(self.event_lines(), ["version-read", "source v1.1.0 release", "view v1.1.0", "download v1.1.0 vibe-server-linux-amd64", "ggml-libs x86_64-unknown-linux-gnu", "diarize x86_64-unknown-linux-gnu", "version-read", "source v1.1.0 release"])
        self.assertEqual(self.content("vibe-server-x86_64-unknown-linux-gnu"), "released")

    def test_staged_sidecars_from_a_tree_build_are_redone(self) -> None:
        self.stage("vibe-server-x86_64-unknown-linux-gnu", b"stale")
        self.stage("vibe-diarize-native-x86_64-unknown-linux-gnu", b"helper")
        result = self.run_setup(LINUX, env={"STUB_VERDICT": "tree: server/ differs from v1.1.0"})

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.event_lines(), ["version-read", "source v1.1.0 tree: server/ differs from v1.1.0", "build x86_64-unknown-linux-gnu"])
        self.assertEqual(self.content("vibe-server-x86_64-unknown-linux-gnu"), "tree-built\n")
        self.assertIn("building vibe-server-x86_64-unknown-linux-gnu from server/ (server/ differs from v1.1.0)", result.stdout)

    def test_a_release_without_the_asset_falls_back_to_the_tree(self) -> None:
        result = self.run_setup(LINUX, env={"STUB_RELEASE_ASSETS": "absent"})

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.event_lines(), ["version-read", "source v1.1.0 release", "view v1.1.0", "build x86_64-unknown-linux-gnu", "ggml-libs x86_64-unknown-linux-gnu", "diarize x86_64-unknown-linux-gnu"])
        self.assertIn("v1.1.0 has no vibe-server-linux-amd64; building the server from the tree instead", result.stderr)
        self.assertEqual(self.content("vibe-server-x86_64-unknown-linux-gnu"), "tree-built\n")

    def test_release_inspection_failure_is_not_misattributed_to_a_missing_asset(self) -> None:
        result = self.run_setup(LINUX, env={"STUB_RELEASE_VIEW": "fail"})

        self.assertEqual(result.returncode, 1)
        self.assertIn("could not inspect GitHub release v1.1.0", result.stderr)
        self.assertNotIn("has no vibe-server", result.stderr)
        self.assertNotIn("build x86_64-unknown-linux-gnu", self.event_lines())

    def test_unpublished_release_falls_back_to_a_tree_build(self) -> None:
        result = self.run_setup(LINUX, env={"STUB_RELEASE_VIEW": "missing"})

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("app release v1.1.0 is not published", result.stderr)
        self.assertIn("build x86_64-unknown-linux-gnu", self.event_lines())

    def test_release_authentication_failure_has_actionable_guidance(self) -> None:
        result = self.run_setup(LINUX, env={"STUB_AUTH_FAIL": "1"})

        self.assertEqual(result.returncode, 1)
        self.assertIn("run 'gh auth login'", result.stderr)
        self.assertNotIn("build x86_64-unknown-linux-gnu", self.event_lines())

    def test_download_failure_does_not_fall_back_to_a_tree_build(self) -> None:
        result = self.run_setup(LINUX, env={"STUB_DOWNLOAD": "fail"})

        self.assertEqual(result.returncode, 1)
        self.assertIn("could not download vibe-server-linux-amd64", result.stderr)
        self.assertNotIn("build x86_64-unknown-linux-gnu", self.event_lines())

    def test_release_noop_rebuilds_empty_or_non_executable_sidecars(self) -> None:
        first = self.run_setup(LINUX)
        self.assertEqual(first.returncode, 0, first.stderr)
        server = self.binaries() / "vibe-server-x86_64-unknown-linux-gnu"
        server.write_bytes(b"")

        result = self.run_setup(LINUX)

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(server.read_bytes(), b"downloaded\n")
        self.assertIn("download v1.1.0 vibe-server-linux-amd64", self.event_lines())

        server.write_bytes(b"not executable")
        server.chmod(0o644)
        result = self.run_setup(LINUX)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(server.stat().st_mode & 0o111)

    def test_release_noop_rebuilds_when_app_version_changes(self) -> None:
        first = self.run_setup(LINUX)
        self.assertEqual(first.returncode, 0, first.stderr)
        (self.root / "desktop/src-tauri/tauri.conf.json").write_text(
            '{"version": "1.2.0"}\n', encoding="utf-8"
        )

        result = self.run_setup(LINUX)

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("view v1.2.0", self.event_lines())
        self.assertIn("download v1.2.0 vibe-server-linux-amd64", self.event_lines())

    def test_release_noop_rebuilds_when_server_tree_provenance_changes(self) -> None:
        first = self.run_setup(LINUX)
        self.assertEqual(first.returncode, 0, first.stderr)

        result = self.run_setup(LINUX, env={"STUB_TREE_REVISION": "tree-b"})

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("download v1.1.0 vibe-server-linux-amd64", self.event_lines())

    def test_marker_mismatch_restages_only_what_its_inputs_changed(self) -> None:
        first = self.run_setup(MAC, env={"STUB_TRIPLE": MAC})
        self.assertEqual(first.returncode, 0, first.stderr)
        ffmpeg = self.binaries() / f"ffmpeg-{MAC}"

        # The fetch pin changes: the server restages, the pinned ffmpeg
        # re-fetches, the helper is untouched (it builds from server/).
        base = len(self.event_lines())
        path = self.root / "scripts/ci/fetch_ffmpeg.py"
        path.write_bytes(path.read_bytes() + b"\n# changed\n")
        result = self.run_setup(MAC, env={"STUB_TRIPLE": MAC})
        lines = self.event_lines()[base:]

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(lines.count("download v1.1.0 vibe-server-darwin-arm64"), 1)
        self.assertEqual(lines.count("ffmpeg aarch64-apple-darwin"), 1)
        self.assertNotIn("diarize aarch64-apple-darwin", lines)
        self.assertNotIn("ggml-libs aarch64-apple-darwin", lines)

        # A ggml input changes: the helper rebuilds, the pinned ffmpeg stays.
        base = len(self.event_lines())
        path = self.root / "scripts/ci/ggml-libs.sh"
        path.write_bytes(path.read_bytes() + b"\n# changed\n")
        result = self.run_setup(MAC, env={"STUB_TRIPLE": MAC})
        lines = self.event_lines()[base:]

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(lines.count("download v1.1.0 vibe-server-darwin-arm64"), 1)
        self.assertEqual(lines.count("ggml-libs aarch64-apple-darwin"), 1)
        self.assertEqual(lines.count("diarize aarch64-apple-darwin"), 1)
        self.assertNotIn("ffmpeg aarch64-apple-darwin", lines)
        self.assertEqual(ffmpeg.read_bytes(), b"ffmpeg sidecar\n")

    def test_a_server_tree_change_rebuilds_the_helper_but_keeps_ffmpeg(self) -> None:
        first = self.run_setup(MAC, env={"STUB_TRIPLE": MAC})
        self.assertEqual(first.returncode, 0, first.stderr)
        ffmpeg = self.binaries() / f"ffmpeg-{MAC}"
        base = len(self.event_lines())

        result = self.run_setup(
            MAC, env={"STUB_TRIPLE": MAC, "STUB_TREE_REVISION": "tree-b"}
        )
        lines = self.event_lines()[base:]

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(lines.count("download v1.1.0 vibe-server-darwin-arm64"), 1)
        self.assertEqual(lines.count("ggml-libs aarch64-apple-darwin"), 1)
        self.assertEqual(lines.count("diarize aarch64-apple-darwin"), 1)
        self.assertNotIn("ffmpeg aarch64-apple-darwin", lines)
        self.assertEqual(ffmpeg.read_bytes(), b"ffmpeg sidecar\n")

    def test_release_noop_rebuilds_a_missing_helper(self) -> None:
        first = self.run_setup(LINUX)
        self.assertEqual(first.returncode, 0, first.stderr)
        helper = self.binaries() / f"vibe-diarize-native-{LINUX}"
        helper.write_bytes(b"")

        result = self.run_setup(LINUX)

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(helper.read_bytes(), b"helper\n")
        self.assertIn("diarize x86_64-unknown-linux-gnu", self.event_lines())

    def test_release_noop_rebuilds_a_missing_ffmpeg(self) -> None:
        first = self.run_setup(MAC, env={"STUB_TRIPLE": MAC})
        self.assertEqual(first.returncode, 0, first.stderr)
        ffmpeg = self.binaries() / f"ffmpeg-{MAC}"
        ffmpeg.write_bytes(b"")

        result = self.run_setup(MAC, env={"STUB_TRIPLE": MAC})

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(ffmpeg.read_bytes(), b"ffmpeg sidecar\n")
        self.assertIn(f"ffmpeg {MAC}", self.event_lines())

    def test_an_unreadable_app_version_falls_back_to_the_tree(self) -> None:
        result = self.run_setup(LINUX, env={"STUB_VERSION_ERROR": "1"})

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.event_lines(), ["version-read", "build x86_64-unknown-linux-gnu", "ggml-libs x86_64-unknown-linux-gnu", "diarize x86_64-unknown-linux-gnu"])
        self.assertIn("building vibe-server-x86_64-unknown-linux-gnu from server/ (could not resolve the app version; building from server/)", result.stdout)
        self.assertEqual(self.content("vibe-server-x86_64-unknown-linux-gnu"), "tree-built\n")

    def test_an_unfetched_tag_builds_without_trying_a_download(self) -> None:
        result = self.run_setup(
            MAC,
            env={"STUB_VERDICT": "tree: tag v1.1.0 is not fetched", "STUB_TRIPLE": MAC},
        )

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.event_lines(), ["version-read", "source v1.1.0 tree: tag v1.1.0 is not fetched", "build aarch64-apple-darwin", "ggml-libs aarch64-apple-darwin", "diarize aarch64-apple-darwin", "ffmpeg aarch64-apple-darwin"])
        self.assertEqual(self.content("vibe-server-aarch64-apple-darwin"), "tree-built\n")
        self.assertEqual(self.content("ffmpeg-aarch64-apple-darwin"), "ffmpeg sidecar\n")

    def test_an_aborted_restage_leaves_no_marker_certifying_the_bytes(self) -> None:
        first = self.run_setup(LINUX, env={"STUB_VERDICT": "tree: local changes"})
        self.assertEqual(first.returncode, 0, first.stderr)
        marker = self.binaries() / f".vibe-sidecars-{LINUX}.provenance"
        self.assertTrue(marker.exists())

        failed = self.run_setup(
            LINUX,
            env={
                "STUB_VERDICT": "tree: local changes",
                "STUB_TREE_REVISION": "tree-b",
                "STUB_BUILD_FAIL": "1",
            },
        )

        self.assertNotEqual(failed.returncode, 0)
        self.assertFalse(marker.exists())

    def test_an_unpublished_release_does_not_rebuild_the_tree_server_every_run(self) -> None:
        environment = {
            "STUB_VERDICT": "release",
            "STUB_RELEASE_VIEW": "missing",
        }
        first = self.run_setup(LINUX, env=environment)
        second = self.run_setup(LINUX, env=environment)

        self.assertEqual(first.returncode, 0, first.stderr)
        self.assertEqual(second.returncode, 0, second.stderr)
        self.assertIn("already in place", second.stdout)
        self.assertEqual(self.event_lines().count("build x86_64-unknown-linux-gnu"), 1)

    def test_a_checkout_without_git_metadata_is_never_certified_as_a_no_op(self) -> None:
        # Without git metadata the tree fields are placeholders, so a marker
        # would keep describing a tree it cannot measure.
        first = self.run_setup(LINUX, env={"STUB_VERDICT": "tree: no metadata", "STUB_GIT_FAIL": "1"})
        second = self.run_setup(LINUX, env={"STUB_VERDICT": "tree: no metadata", "STUB_GIT_FAIL": "1"})

        self.assertEqual(first.returncode, 0, first.stderr)
        self.assertEqual(second.returncode, 0, second.stderr)
        self.assertNotIn("already in place", second.stdout)
        self.assertEqual(self.event_lines().count("build x86_64-unknown-linux-gnu"), 2)

    def test_a_foreign_tree_fallback_stages_the_release_for_that_target(self) -> None:
        # Windows from WSL cannot build the server, so the released asset is the
        # only server this host can stage; the run says which one it took.
        result = self.run_setup(
            WINDOWS,
            env={"STUB_VERDICT": "tree: tag v1.1.0 is not fetched", "STUB_TRIPLE": LINUX},
        )

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("staging the v1.1.0 release asset instead", result.stderr)
        self.assertNotIn("build x86_64-pc-windows-msvc", self.event_lines())
        self.assertEqual(self.content("vibe-server-x86_64-pc-windows-msvc.exe"), "downloaded\n")

    def test_a_foreign_tree_fallback_without_a_release_is_refused(self) -> None:
        result = self.run_setup(
            WINDOWS,
            env={
                "STUB_VERDICT": "tree: tag v1.1.0 is not fetched",
                "STUB_TRIPLE": LINUX,
                "STUB_RELEASE_VIEW": "missing",
            },
        )

        self.assertEqual(result.returncode, 1)
        self.assertIn(
            "cannot build vibe-server-x86_64-pc-windows-msvc.exe from the x86_64-unknown-linux-gnu host",
            result.stderr,
        )
        self.assertNotIn("build x86_64-pc-windows-msvc", self.event_lines())

    def test_a_host_that_cannot_be_probed_stages_the_release_instead_of_building(self) -> None:
        # A rustc-less checkout (the WSL one that drives local_windows_build.sh)
        # cannot build, so the released server is what it can stage.
        self.stage("vibe-server-x86_64-unknown-linux-gnu", b"known-good")
        result = self.run_setup(
            LINUX,
            env={"STUB_VERDICT": "tree: tag v1.1.0 is not fetched", "STUB_RUSTC_FAIL": "1"},
        )

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("cannot be built on this host; staging the v1.1.0 release asset", result.stderr)
        self.assertIn("deferring vibe-diarize-native-x86_64-unknown-linux-gnu", result.stderr)
        self.assertNotIn("build x86_64-unknown-linux-gnu", self.event_lines())
        self.assertEqual(self.content("vibe-server-x86_64-unknown-linux-gnu"), "downloaded\n")

    def test_a_local_server_build_stages_ffmpeg_only_and_removes_the_stale_server(self) -> None:
        self.stage("vibe-server-x86_64-pc-windows-msvc.exe", b"stale")
        result = self.run_setup(WINDOWS, env={"VIBE_LOCAL_SERVER": "1"})

        self.assertEqual(result.returncode, 0, result.stderr)
        # The Windows helper is host-native: from this Linux-host stub it is
        # deferred to the Windows checkout instead of cross-compiled here.
        self.assertEqual(self.event_lines(), ["ffmpeg x86_64-pc-windows-msvc.exe"])
        self.assertFalse((self.binaries() / "vibe-server-x86_64-pc-windows-msvc.exe").exists())
        self.assertEqual(self.content("ffmpeg-x86_64-pc-windows-msvc.exe"), "ffmpeg sidecar\n")
        self.assertIn("staged ffmpeg-x86_64-pc-windows-msvc.exe (the server and diarization helper are built by the caller)", result.stdout)

    def test_a_local_server_build_removes_the_stale_linux_server(self) -> None:
        self.stage("vibe-server-x86_64-unknown-linux-gnu", b"stale")
        result = self.run_setup(LINUX, env={"VIBE_LOCAL_SERVER": "1"})

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse((self.binaries() / "vibe-server-x86_64-unknown-linux-gnu").exists())
        self.assertEqual(self.event_lines(), ["ggml-libs x86_64-unknown-linux-gnu", "diarize x86_64-unknown-linux-gnu"])
        self.assertIn("staged vibe-diarize-native-x86_64-unknown-linux-gnu", result.stdout)

    def test_foreign_release_helper_defers_and_certifies_the_rest(self) -> None:
        first = self.run_setup(WINDOWS)

        self.assertEqual(first.returncode, 0, first.stderr)
        self.assertEqual(
            self.event_lines(),
            [
                "version-read",
                "source v1.1.0 release",
                "view v1.1.0",
                "download v1.1.0 vibe-server-windows-amd64.exe",
                "ffmpeg x86_64-pc-windows-msvc.exe",
            ],
        )
        self.assertIn("deferring vibe-diarize-native-x86_64-pc-windows-msvc.exe", first.stderr)
        self.assertIn("run setup in a x86_64-pc-windows-msvc checkout", first.stderr)
        self.assertNotIn("sidecars for x86_64-pc-windows-msvc are in place", first.stdout)
        self.assertFalse((self.binaries() / f"vibe-diarize-native-{WINDOWS}.exe").exists())
        # The deferral is structural to a foreign host, not a provenance
        # input: the run still certifies the server and ffmpeg it staged, so
        # the next run reuses them instead of re-downloading.
        self.assertTrue((self.binaries() / f".vibe-sidecars-{WINDOWS}.provenance").exists())

        second = self.run_setup(WINDOWS)

        self.assertEqual(second.returncode, 0, second.stderr)
        self.assertIn("already in place", second.stdout)
        self.assertEqual(
            self.event_lines(),
            [
                "version-read",
                "source v1.1.0 release",
                "view v1.1.0",
                "download v1.1.0 vibe-server-windows-amd64.exe",
                "ffmpeg x86_64-pc-windows-msvc.exe",
                "version-read",
                "source v1.1.0 release",
            ],
        )

    def test_local_server_toggling_from_a_release_run_keeps_staged_sidecars(self) -> None:
        # The local-server key never matches a release marker; the cleanup
        # must not fire on that toggle and re-download byte-identical sidecars.
        first = self.run_setup(MAC, env={"STUB_TRIPLE": MAC})
        self.assertEqual(first.returncode, 0, first.stderr)
        ffmpeg = self.binaries() / f"ffmpeg-{MAC}"
        helper = self.binaries() / f"vibe-diarize-native-{MAC}"
        self.assertEqual(ffmpeg.read_bytes(), b"ffmpeg sidecar\n")
        events_after_first = self.event_lines()

        second = self.run_setup(MAC, env={"STUB_TRIPLE": MAC, "VIBE_LOCAL_SERVER": "1"})

        self.assertEqual(second.returncode, 0, second.stderr)
        self.assertEqual(ffmpeg.read_bytes(), b"ffmpeg sidecar\n")
        self.assertEqual(helper.read_bytes(), b"helper\n")
        self.assertEqual(self.event_lines(), events_after_first)

    def test_local_server_foreign_triple_defers_the_helper_too(self) -> None:
        result = self.run_setup(WINDOWS, env={"VIBE_LOCAL_SERVER": "1"})

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("deferring vibe-diarize-native-x86_64-pc-windows-msvc.exe", result.stderr)
        self.assertNotIn("ggml-libs x86_64-pc-windows-msvc", self.event_lines())
        self.assertNotIn("diarize x86_64-pc-windows-msvc", self.event_lines())
        self.assertFalse((self.binaries() / f"vibe-diarize-native-{WINDOWS}.exe").exists())

    def test_a_host_without_rustc_still_defers_a_foreign_helper(self) -> None:
        # A rustc-less WSL checkout driving local_windows_build.sh cannot
        # prove the target foreign; the local-server contract is that the
        # caller builds the helper, so the run defers instead of refusing.
        result = self.run_setup(WINDOWS, env={"VIBE_LOCAL_SERVER": "1", "STUB_RUSTC_FAIL": "1"})

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("deferring vibe-diarize-native-x86_64-pc-windows-msvc.exe", result.stderr)
        self.assertNotIn("cannot determine the host triple", result.stderr)
        self.assertEqual(self.content("ffmpeg-x86_64-pc-windows-msvc.exe"), "ffmpeg sidecar\n")

    def test_local_server_without_python_keeps_staged_sidecars(self) -> None:
        self.stage("ffmpeg-aarch64-apple-darwin", b"ffmpeg")
        self.stage("vibe-diarize-native-aarch64-apple-darwin", b"helper")
        # Only the stubs the run still needs; no python3 anywhere on PATH.
        bare = self.root / "bare-bin"
        bare.mkdir()
        for name in ("gh", "rustc", "git"):
            shutil.copyfile(self.path / name, bare / name)
            (bare / name).chmod(0o755)

        environment = dict(os.environ)
        environment["PATH"] = f"{bare}{os.pathsep}{os.environ['PATH']}"
        environment["VIBE_LOCAL_SERVER"] = "1"
        result = subprocess.run(
            [BASH, str(self.root / "scripts/setup_sidecars.sh"), MAC],
            cwd=self.root,
            env=environment,
            capture_output=True,
            text=True,
            check=False,
        )

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn("Python 3 is required", result.stderr)
        self.assertEqual(self.content("ffmpeg-aarch64-apple-darwin"), "ffmpeg")

    def test_a_staged_ffmpeg_is_kept(self) -> None:
        self.stage("ffmpeg-aarch64-apple-darwin", b"ffmpeg")
        self.stage("vibe-diarize-native-aarch64-apple-darwin", b"helper")
        self.run_setup(MAC, env={"VIBE_LOCAL_SERVER": "1"})

        result = self.run_setup(MAC, env={"VIBE_LOCAL_SERVER": "1"})

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.event_lines(), [])
        self.assertEqual(self.content("ffmpeg-aarch64-apple-darwin"), "ffmpeg")

    def test_without_an_argument_the_host_triple_is_used(self) -> None:
        result = self.run_setup(env={"STUB_TRIPLE": "aarch64-unknown-linux-gnu"})

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("download v1.1.0 vibe-server-linux-arm64", self.event_lines())
        self.assertTrue((self.binaries() / "vibe-server-aarch64-unknown-linux-gnu").exists())

    def test_an_unknown_triple_is_refused(self) -> None:
        result = self.run_setup("riscv64gc-unknown-linux-gnu")

        self.assertEqual(result.returncode, 1)
        self.assertIn("the release publishes no server named for riscv64gc-unknown-linux-gnu", result.stderr)
        self.assertEqual(self.event_lines(), [])

    def test_desktop_check_removes_only_placeholders_it_created(self) -> None:
        ci = self.root / "scripts/ci"
        ci.mkdir(parents=True, exist_ok=True)
        shutil.copy(REPO / "scripts/ci/desktop-check.sh", ci / "desktop-check.sh")
        shutil.copy(REPO / "scripts/ci/placeholder-sidecars.sh", ci / "placeholder-sidecars.sh")
        cargo = self.path / "cargo"
        cargo.write_text("#!/bin/bash\nexit \"${STUB_CARGO_STATUS:-0}\"\n", encoding="utf-8")
        cargo.chmod(0o755)
        real_server = self.binaries() / f"vibe-server-{LINUX}"
        real_server.write_bytes(b"existing real binary")

        environment = dict(os.environ)
        environment["PATH"] = f"{self.path}{os.pathsep}{environment['PATH']}"
        result = subprocess.run(
            [BASH, str(ci / "desktop-check.sh")],
            cwd=self.root,
            env=environment,
            capture_output=True,
            text=True,
            check=False,
        )

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(real_server.exists())
        self.assertFalse((self.binaries() / f"vibe-diarize-native-{LINUX}").exists())
        self.assertFalse((self.binaries() / f"ffmpeg-{LINUX}").exists())

        environment["STUB_CARGO_STATUS"] = "1"
        result = subprocess.run(
            [BASH, str(ci / "desktop-check.sh")],
            cwd=self.root,
            env=environment,
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(result.returncode, 1)
        self.assertFalse((self.binaries() / f"vibe-diarize-native-{LINUX}").exists())

    def test_placeholders_are_empty_executable_and_rejected_by_setup_validation(self) -> None:
        ci = self.root / "scripts/ci"
        ci.mkdir(parents=True, exist_ok=True)
        shutil.copy(REPO / "scripts/ci/placeholder-sidecars.sh", ci / "placeholder-sidecars.sh")
        result = subprocess.run(
            [BASH, str(ci / "placeholder-sidecars.sh")],
            cwd=self.root,
            env={**os.environ, "PATH": f"{self.path}{os.pathsep}{os.environ['PATH']}"},
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        placeholders = (
            f"vibe-server-{LINUX}",
            f"vibe-diarize-native-{LINUX}",
            f"ffmpeg-{LINUX}",
        )
        for name in placeholders:
            with self.subTest(name=name):
                placeholder = self.binaries() / name
                self.assertEqual(placeholder.read_bytes(), b"")
                self.assertTrue(placeholder.stat().st_mode & 0o111)

        placeholder = self.binaries() / f"vibe-diarize-native-{LINUX}"
        checked = self.run_setup(
            LINUX,
            env={"VIBE_LOCAL_SERVER": "1", "STUB_DIARIZE_EMPTY": "1"},
        )
        self.assertEqual(checked.returncode, 1)
        self.assertIn(
            "diarization helper for x86_64-unknown-linux-gnu is missing, empty, or not executable",
            checked.stderr,
        )


if __name__ == "__main__":
    unittest.main()
