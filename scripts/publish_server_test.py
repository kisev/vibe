#!/usr/bin/env -S uv run
"""Tests for `scripts/ci/publish_server.sh`.

    uv run scripts/publish_server_test.py

The script uploads to a GitHub release, so `gh` and the packaging script are
recording stubs and the sidecars live in a scratch tree: nothing touches the
checkout's `desktop/src-tauri/binaries`, the network or a release.
"""

from __future__ import annotations

import os
import subprocess
import shutil
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
SCRIPT = REPO / "scripts" / "ci" / "publish_server.sh"

GH = r'''#!/bin/bash
set -euo pipefail
events="${STUB_EVENTS:?}"
if [ "$1 $2" != "release upload" ]; then
    printf 'gh %s\n' "$*" >>"$events"
    exit 0
fi
tag="$3"
shift 3
flags=""
for path in "$@"; do
    case "$path" in
    --*) flags="$flags $path" ;;
    *) cp "$path" "${STUB_CAPTURE:?}/${path##*/}"; printf 'upload %s %s\n' "$tag" "${path##*/}" >>"$events" ;;
    esac
done
printf 'flags%s\n' "$flags" >>"$events"
'''

PACKAGE = r'''#!/bin/bash
set -euo pipefail
printf 'package %s %s %s %s %s\n' "${1##*/}" "$2" "$3" "${4##*/}" "${5##*/}" >>"${STUB_EVENTS:?}"
printf 'ffmpeg beside %s\n' "${1##*/}" >"$4"
'''

# (triple, exe, release name, archive or None)
CELLS = {
    "aarch64-apple-darwin": ("", "vibe-server-darwin-arm64", "vibe-server-darwin-arm64-with-ffmpeg.tar.gz"),
    "x86_64-apple-darwin": ("", "vibe-server-darwin-amd64", "vibe-server-darwin-amd64-with-ffmpeg.tar.gz"),
    "x86_64-unknown-linux-gnu": ("", "vibe-server-linux-amd64", None),
    "aarch64-unknown-linux-gnu": ("", "vibe-server-linux-arm64", None),
    "x86_64-pc-windows-msvc": (".exe", "vibe-server-windows-amd64.exe", "vibe-server-windows-amd64-with-ffmpeg.zip"),
}

# The suites drive bash scripts; resolve the interpreter instead of
# assuming /bin/bash, which a native Windows shell has no reason to provide.
BASH = shutil.which("bash")


@unittest.skipUnless(BASH, "the contract suites drive bash scripts")
class PublishServerTest(unittest.TestCase):
    def setUp(self) -> None:
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.stubs = self.root / "bin"
        self.stubs.mkdir()
        (self.root / "scripts").mkdir()
        (self.root / "scripts/ci").mkdir()
        (self.root / "desktop/src-tauri/binaries").mkdir(parents=True)
        helper = self.root / "scripts/ci/server_asset_name.sh"
        helper.write_bytes((REPO / "scripts/ci/server_asset_name.sh").read_bytes())
        self.capture = self.root / "uploaded"
        self.capture.mkdir()
        for name, body in {"gh": GH}.items():
            stub = self.stubs / name
            stub.write_text(body, encoding="utf-8")
            stub.chmod(0o755)
        package = self.root / "scripts" / "package_server_release.sh"
        package.write_text(PACKAGE, encoding="utf-8")
        package.chmod(0o755)
        self.events = self.root / "events.log"
        self.events.write_text("", encoding="utf-8")

    def stage(self, triple: str, exe: str, content: bytes = b"server") -> None:
        sidecar = self.root / "desktop/src-tauri/binaries" / f"vibe-server-{triple}{exe}"
        sidecar.write_bytes(content)
        sidecar.chmod(0o755)
        ffmpeg = self.root / "desktop/src-tauri/binaries" / f"ffmpeg-{triple}{exe}"
        ffmpeg.write_bytes(b"staged ffmpeg")
        ffmpeg.chmod(0o755)

    def run_publish(self, triple: str, exe: str = "", archive: bool = False) -> subprocess.CompletedProcess[str]:
        environment = dict(os.environ)
        environment.update(
            {
                "PATH": f"{self.stubs}{os.pathsep}{environment['PATH']}",
                "STUB_EVENTS": str(self.events),
                "STUB_CAPTURE": str(self.capture),
                "TRIPLE": triple,
                "EXE": exe,
                "TAG": "v1.1.0",
                "GH_TOKEN": "test-token",
            }
        )
        environment.pop("SERVER_ARCHIVE", None)
        if archive:
            environment["SERVER_ARCHIVE"] = "1"
        return subprocess.run(
            [BASH, str(SCRIPT)],
            cwd=self.root,
            env=environment,
            capture_output=True,
            text=True,
            check=False,
        )

    def event_lines(self) -> list[str]:
        return self.events.read_text(encoding="utf-8").splitlines()

    def test_every_triple_uploads_its_binary_under_the_release_name(self) -> None:
        for triple, (exe, name, _) in CELLS.items():
            with self.subTest(triple=triple):
                self.events.write_text("", encoding="utf-8")
                self.stage(triple, exe, f"binary of {triple}".encode())
                result = self.run_publish(triple, exe)

                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(self.event_lines(), [f"upload v1.1.0 {name}", "flags --clobber"])
                self.assertEqual((self.capture / name).read_bytes(), f"binary of {triple}".encode())
                self.assertEqual((self.capture / name).stat().st_mode & 0o111, 0o111)

    def test_the_archive_is_packaged_only_for_the_bundling_cells(self) -> None:
        for triple, (exe, name, archive) in CELLS.items():
            if archive is None:
                continue
            with self.subTest(triple=triple):
                self.events.write_text("", encoding="utf-8")
                self.stage(triple, exe)
                result = self.run_publish(triple, exe, archive=True)

                self.assertEqual(result.returncode, 0, result.stderr)
                events = self.event_lines()
                package_os = "windows" if triple.endswith("msvc") else "darwin"
                package_arch = "arm64" if triple.startswith("aarch64") else "amd64"
                ffmpeg = f"ffmpeg-{triple}{exe}"
                self.assertEqual(
                    events[0],
                    f"package {name} {package_os} {package_arch} {archive} {ffmpeg}",
                )
                self.assertEqual(events[1], f"upload v1.1.0 {name}")
                self.assertEqual(events[2], f"upload v1.1.0 {archive}")
                self.assertEqual(events[3], "flags --clobber")

    def test_a_linux_cell_refuses_to_package_a_bundle(self) -> None:
        self.stage("x86_64-unknown-linux-gnu", "")
        result = self.run_publish("x86_64-unknown-linux-gnu", archive=True)

        self.assertEqual(result.returncode, 1)
        self.assertIn("only the macOS and Windows cells ship an ffmpeg bundle", result.stderr)
        self.assertEqual(self.event_lines(), [])

    def test_without_the_archive_flag_nothing_is_packaged(self) -> None:
        self.stage("aarch64-apple-darwin", "")
        result = self.run_publish("aarch64-apple-darwin")

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.event_lines(), ["upload v1.1.0 vibe-server-darwin-arm64", "flags --clobber"])

    def test_invalid_archive_flag_is_rejected_before_upload(self) -> None:
        self.stage("aarch64-apple-darwin", "")
        environment = dict(os.environ)
        environment.update(
            {
                "PATH": f"{self.stubs}{os.pathsep}{environment['PATH']}",
                "STUB_EVENTS": str(self.events),
                "STUB_CAPTURE": str(self.capture),
                "TRIPLE": "aarch64-apple-darwin",
                "TAG": "v1.1.0",
                "GH_TOKEN": "test-token",
                "SERVER_ARCHIVE": "yes",
            }
        )
        result = subprocess.run(
            [BASH, str(SCRIPT)],
            cwd=self.root,
            env=environment,
            capture_output=True,
            text=True,
            check=False,
        )

        self.assertEqual(result.returncode, 1)
        self.assertIn("SERVER_ARCHIVE must be 0 or 1", result.stderr)
        self.assertEqual(self.event_lines(), [])

    def test_a_missing_sidecar_stops_before_any_upload(self) -> None:
        result = self.run_publish("x86_64-pc-windows-msvc", ".exe")

        self.assertEqual(result.returncode, 1)
        self.assertIn("the server sidecar is not staged", result.stderr)
        self.assertEqual(self.event_lines(), [])

    def test_a_missing_or_empty_ffmpeg_refuses_to_package(self) -> None:
        for state in ("missing", "empty"):
            with self.subTest(state=state):
                self.events.write_text("", encoding="utf-8")
                triple = "aarch64-apple-darwin"
                self.stage(triple, "")
                ffmpeg = self.root / "desktop/src-tauri/binaries" / f"ffmpeg-{triple}"
                if state == "missing":
                    ffmpeg.unlink()
                else:
                    ffmpeg.write_bytes(b"")
                result = self.run_publish(triple, archive=True)

                self.assertEqual(result.returncode, 1)
                self.assertIn("staged ffmpeg sidecar is missing, empty, or not executable", result.stderr)
                self.assertEqual(self.event_lines(), [])

    def test_an_unknown_triple_is_refused(self) -> None:
        self.stage("riscv64gc-unknown-linux-gnu", "")
        result = self.run_publish("riscv64gc-unknown-linux-gnu")

        self.assertEqual(result.returncode, 1)
        self.assertIn("no server named for riscv64gc-unknown-linux-gnu", result.stderr)


if __name__ == "__main__":
    unittest.main()
