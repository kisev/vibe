#!/usr/bin/env python3
"""Integration tests for the CI release asset scripts; no network or release writes."""

from __future__ import annotations

import os
import shutil
import subprocess
import tarfile
import tempfile
import unittest
import zipfile
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
CI = REPO / "scripts/ci"
PACKAGE_SERVER = REPO / "scripts/package_server_release.sh"
TRIPLES = {
    "aarch64-apple-darwin": "vibe-server-darwin-arm64",
    "x86_64-apple-darwin": "vibe-server-darwin-amd64",
    "x86_64-unknown-linux-gnu": "vibe-server-linux-amd64",
    "aarch64-unknown-linux-gnu": "vibe-server-linux-arm64",
    "x86_64-pc-windows-msvc": "vibe-server-windows-amd64",
}

SHA = "deadbeef" * 5

GH = r'''#!/usr/bin/env bash
set -euo pipefail
case "$2" in
view)
    if [[ "$*" == *" --json name --jq .name"* ]]; then
        printf '%s\n' "${STUB_RELEASE_NAME:?}"
    else
        printf '%s\n' "${STUB_ASSET_NAMES:?}"
    fi
    ;;
download)
    tag="$3"
    shift 3
    pattern=""
    directory=""
    while (($#)); do
        case "$1" in
        --pattern) pattern="$2"; shift 2 ;;
        --dir) directory="$2"; shift 2 ;;
        --clobber) shift ;;
        *) echo "unexpected gh argument: $1" >&2; exit 2 ;;
        esac
    done
    [[ -n "$tag" && -n "$pattern" && -n "$directory" ]]
    cp "${STUB_RELEASE_ASSETS:?}/$pattern" "$directory/$pattern"
    ;;
*) echo "unexpected gh command: $*" >&2; exit 2 ;;
esac
'''

# The suites drive bash scripts; resolve the interpreter instead of
# assuming /bin/bash, which a native Windows shell has no reason to provide.
BASH = shutil.which("bash")


@unittest.skipUnless(BASH, "the contract suites drive bash scripts")
class ReleaseContractsTest(unittest.TestCase):
    def setUp(self) -> None:
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        (self.root / "scripts/ci").mkdir(parents=True)
        self.bin = self.root / "bin"
        self.bin.mkdir()
        for name in (
            "server_asset_name.sh",
            "verify_server_asset.sh",
            "check_release_assets.sh",
            "check-server.sh",
        ):
            shutil.copy2(CI / name, self.root / "scripts/ci" / name)
        gh = self.bin / "gh"
        gh.write_text(GH, encoding="utf-8")
        gh.chmod(0o755)
        self.assets = self.root / "assets"
        self.assets.mkdir()
        self.github_env = self.root / "github-env"
        self.github_env.write_text("", encoding="utf-8")
        self.env = dict(
            os.environ,
            PATH=f"{self.bin}{os.pathsep}{os.environ['PATH']}",
            GH_TOKEN="test-token",
            STUB_RELEASE_ASSETS=str(self.assets),
            GITHUB_ENV=str(self.github_env),
        )

    def run_script(
        self,
        script: str,
        env: dict[str, str] | None = None,
    ) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [BASH, str(self.root / "scripts/ci" / script)],
            cwd=self.root,
            env=env or self.env,
            capture_output=True,
            text=True,
            check=False,
        )

    def test_server_asset_name_has_one_mapping_and_no_executable_suffix(self) -> None:
        for triple, name in TRIPLES.items():
            with self.subTest(triple=triple):
                result = subprocess.run(
                    [BASH, str(self.root / "scripts/ci/server_asset_name.sh"), triple],
                    cwd=self.root,
                    capture_output=True,
                    text=True,
                    check=False,
                )
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(result.stdout, name + "\n")
                self.assertFalse(result.stdout.rstrip().endswith(".exe"))

    def test_verify_downloads_and_checks_version_and_embedded_commit(self) -> None:
        binary = self.assets / "vibe-server-linux-amd64"
        binary.write_text(
            "#!/usr/bin/env bash\n"
            "if [[ \"$1\" == --version ]]; then echo 'vibe-server 1.2.3'; else exit 2; fi\n"
            "# commit " + SHA + "\n",
            encoding="utf-8",
        )
        # GitHub release downloads don't preserve Unix executable bits.
        binary.chmod(0o644)
        environment = dict(
            self.env,
            TRIPLE="x86_64-unknown-linux-gnu",
            EXE="",
            TAG="v1.2.3",
            EXPECTED_VERSION="1.2.3",
            GITHUB_SHA=SHA,
            GITHUB_WORKSPACE=str(self.root),
        )

        result = self.run_script("verify_server_asset.sh", environment)

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("verified vibe-server-linux-amd64", result.stdout)

    def test_verify_rejects_bad_version_or_commit(self) -> None:
        binary = self.assets / "vibe-server-windows-amd64.exe"
        binary.write_text(
            "#!/usr/bin/env bash\necho 'vibe-server 1.2.2'\n# commit " + SHA + "\n",
            encoding="utf-8",
        )
        binary.chmod(0o755)
        environment = dict(
            self.env,
            TRIPLE="x86_64-pc-windows-msvc",
            EXE=".exe",
            TAG="v1.2.3",
            EXPECTED_VERSION="1.2.3",
            GITHUB_SHA=SHA,
        )

        result = self.run_script("verify_server_asset.sh", environment)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("version mismatch", result.stderr)

    def test_verify_rejects_missing_embedded_commit(self) -> None:
        binary = self.assets / "vibe-server-linux-amd64"
        binary.write_text(
            "#!/usr/bin/env bash\necho 'vibe-server 1.2.3'\n# no embedded build hash\n",
            encoding="utf-8",
        )
        binary.chmod(0o755)
        environment = dict(
            self.env,
            TRIPLE="x86_64-unknown-linux-gnu",
            EXE="",
            TAG="v1.2.3",
            EXPECTED_VERSION="1.2.3",
            GITHUB_SHA=SHA,
        )

        result = self.run_script("verify_server_asset.sh", environment)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("does not contain GITHUB_SHA", result.stderr)

    def test_verify_refuses_an_abbreviated_commit(self) -> None:
        binary = self.assets / "vibe-server-linux-amd64"
        binary.write_text("#!/usr/bin/env bash\necho 'vibe-server 1.2.3'\n", encoding="utf-8")
        binary.chmod(0o755)
        environment = dict(
            self.env,
            TRIPLE="x86_64-unknown-linux-gnu",
            EXE="",
            TAG="v1.2.3",
            EXPECTED_VERSION="1.2.3",
            GITHUB_SHA="deadbeef",
        )

        result = self.run_script("verify_server_asset.sh", environment)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("must be a full 40-hex commit id", result.stderr)

    def test_verify_does_not_execute_an_asset_that_fails_the_commit_check(self) -> None:
        marker = self.root / "executed"
        binary = self.assets / "vibe-server-linux-amd64"
        binary.write_text(
            f"#!/usr/bin/env bash\ntouch {marker}\necho 'vibe-server 1.2.3'\n",
            encoding="utf-8",
        )
        binary.chmod(0o755)
        environment = dict(
            self.env,
            TRIPLE="x86_64-unknown-linux-gnu",
            EXE="",
            TAG="v1.2.3",
            EXPECTED_VERSION="1.2.3",
            GITHUB_SHA=SHA,
        )

        result = self.run_script("verify_server_asset.sh", environment)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("does not contain GITHUB_SHA", result.stderr)
        self.assertFalse(marker.exists())

    def test_verify_runs_the_asset_without_credentials(self) -> None:
        binary = self.assets / "vibe-server-linux-amd64"
        binary.write_text(
            "#!/usr/bin/env bash\n"
            # Not only the tokens: the step's other variables (the checkout path
            # among them) must be gone too, which `env -u` would leave in place.
            'if [ -n "${GH_TOKEN:-}${GITHUB_TOKEN:-}${GITHUB_WORKSPACE:-}" ]; then\n'
            '    echo "environment visible" >&2; exit 3\n'
            "fi\n"
            "echo 'vibe-server 1.2.3'\n"
            f"# commit {SHA}\n",
            encoding="utf-8",
        )
        binary.chmod(0o755)
        environment = dict(
            self.env,
            TRIPLE="x86_64-unknown-linux-gnu",
            EXE="",
            TAG="v1.2.3",
            EXPECTED_VERSION="1.2.3",
            GITHUB_SHA=SHA,
        )

        result = self.run_script("verify_server_asset.sh", environment)

        self.assertEqual(result.returncode, 0, result.stderr)

    def test_verify_refuses_an_asset_that_is_not_this_job_s_sidecar(self) -> None:
        binary = self.assets / "vibe-server-linux-amd64"
        binary.write_text(
            f"#!/usr/bin/env bash\necho 'vibe-server 1.2.3'\n# commit {SHA}\n",
            encoding="utf-8",
        )
        binary.chmod(0o755)
        sidecar = self.root / "desktop/src-tauri/binaries/vibe-server-x86_64-unknown-linux-gnu"
        sidecar.parent.mkdir(parents=True)
        sidecar.write_text("different bytes\n", encoding="utf-8")
        environment = dict(
            self.env,
            TRIPLE="x86_64-unknown-linux-gnu",
            EXE="",
            TAG="v1.2.3",
            EXPECTED_VERSION="1.2.3",
            GITHUB_SHA=SHA,
        )

        result = self.run_script("verify_server_asset.sh", environment)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("differs from the sidecar this job built", result.stderr)

    def test_verify_refuses_without_a_commit_to_check(self) -> None:
        binary = self.assets / "vibe-server-linux-amd64"
        binary.write_text(
            "#!/usr/bin/env bash\necho 'vibe-server 1.2.3'\n# commit " + SHA + "\n",
            encoding="utf-8",
        )
        binary.chmod(0o755)
        environment = dict(
            self.env,
            TRIPLE="x86_64-unknown-linux-gnu",
            EXE="",
            TAG="v1.2.3",
            EXPECTED_VERSION="1.2.3",
        )
        environment.pop("GITHUB_SHA", None)

        result = self.run_script("verify_server_asset.sh", environment)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("GITHUB_SHA is required", result.stderr)

    def make_release_assets(self) -> list[str]:
        names = [name + (".exe" if triple.endswith("msvc") else "") for triple, name in TRIPLES.items()]
        names.extend(
            [
                "vibe-server-darwin-arm64-with-ffmpeg.tar.gz",
                "vibe-server-darwin-amd64-with-ffmpeg.tar.gz",
                "vibe-server-windows-amd64-with-ffmpeg.zip",
            ]
        )
        server = self.assets / "vibe-server"
        server.write_text(
            "#!/usr/bin/env bash\necho 'vibe-server 1.2.3'\n",
            encoding="utf-8",
        )
        server.chmod(0o755)
        ffmpeg = self.assets / "ffmpeg"
        ffmpeg.write_bytes(b"mac ffmpeg")
        # The raw assets must be byte-identical to the bundles' server members:
        # the gate compares them, as publish_server.sh stages both from one
        # sidecar.
        for raw_name in ("vibe-server-darwin-arm64", "vibe-server-darwin-amd64"):
            (self.assets / raw_name).write_bytes(server.read_bytes())
        (self.assets / "vibe-server-windows-amd64.exe").write_bytes(
            b"windows server vibe-server 1.2.3"
        )
        for mac_name in (names[-3], names[-2]):
            with tarfile.open(self.assets / mac_name, "w:gz") as archive:
                archive.add(server, arcname="vibe-server")
                archive.add(ffmpeg, arcname="ffmpeg")
        with zipfile.ZipFile(self.assets / names[-1], "w") as archive:
            archive.writestr("vibe-server.exe", b"windows server vibe-server 1.2.3")
            archive.writestr("ffmpeg.exe", b"windows ffmpeg")
        return names

    def test_release_asset_check_validates_bundles_and_exports_version(self) -> None:
        names = self.make_release_assets()
        self.github_env.write_text("", encoding="utf-8")
        environment = dict(
            self.env,
            TAG="v1.2.3",
            STUB_RELEASE_NAME="v1.2.3",
            STUB_ASSET_NAMES="\n".join(names),
        )

        result = self.run_script("check_release_assets.sh", environment)

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(
            self.github_env.read_text(encoding="utf-8"),
            "EXPECTED_SERVER_VERSION=1.2.3\n",
        )
        self.assertIn("EXPECTED_SERVER_VERSION=1.2.3", result.stdout)

    def test_release_asset_check_resolves_the_version_without_downloading_bundles(self) -> None:
        # Matrix cells that only need EXPECTED_SERVER_VERSION set CHECK_BUNDLES=0
        # and never touch the bundle or raw asset bytes.
        names = self.make_release_assets()
        for name in (
            "vibe-server-darwin-arm64",
            "vibe-server-darwin-amd64",
            "vibe-server-windows-amd64.exe",
            names[-3],
            names[-2],
            names[-1],
        ):
            (self.assets / name).unlink()
        self.github_env.write_text("", encoding="utf-8")
        environment = dict(
            self.env,
            TAG="v1.2.3",
            STUB_RELEASE_NAME="v1.2.3",
            STUB_ASSET_NAMES="\n".join(names),
            CHECK_BUNDLES="0",
        )

        result = self.run_script("check_release_assets.sh", environment)

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(
            self.github_env.read_text(encoding="utf-8"),
            "EXPECTED_SERVER_VERSION=1.2.3\n",
        )

    def test_release_asset_check_requires_both_bundle_members(self) -> None:
        names = self.make_release_assets()
        with zipfile.ZipFile(self.assets / names[-1], "w") as archive:
            archive.writestr("vibe-server.exe", b"windows server")
        environment = dict(
            self.env,
            TAG="v1.2.3",
            STUB_RELEASE_NAME="v1.2.3",
            STUB_ASSET_NAMES="\n".join(names),
        )

        result = self.run_script("check_release_assets.sh", environment)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("must contain a nonempty ffmpeg.exe member", result.stderr)

    def test_release_asset_check_rejects_a_bundle_with_a_stale_server(self) -> None:
        names = self.make_release_assets()
        server = self.assets / "vibe-server"
        server.write_text(
            "#!/usr/bin/env bash\necho 'vibe-server 1.2.2'\n",
            encoding="utf-8",
        )
        with tarfile.open(self.assets / names[-3], "w:gz") as archive:
            archive.add(server, arcname="vibe-server")
            archive.add(self.assets / "ffmpeg", arcname="ffmpeg")
        environment = dict(
            self.env,
            TAG="v1.2.3",
            STUB_RELEASE_NAME="v1.2.3",
            STUB_ASSET_NAMES="\n".join(names),
        )

        result = self.run_script("check_release_assets.sh", environment)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn(
            "vibe-server-darwin-arm64-with-ffmpeg.tar.gz server differs from the raw vibe-server-darwin-arm64 asset",
            result.stderr,
        )

    def test_release_asset_check_rejects_a_stale_intel_bundle(self) -> None:
        names = self.make_release_assets()
        server = self.assets / "vibe-server"
        server.write_text(
            "#!/usr/bin/env bash\necho 'vibe-server 1.2.2'\n",
            encoding="utf-8",
        )
        with tarfile.open(self.assets / names[-2], "w:gz") as archive:
            archive.add(server, arcname="vibe-server")
            archive.add(self.assets / "ffmpeg", arcname="ffmpeg")
        environment = dict(
            self.env,
            TAG="v1.2.3",
            STUB_RELEASE_NAME="v1.2.3",
            STUB_ASSET_NAMES="\n".join(names),
        )

        result = self.run_script("check_release_assets.sh", environment)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn(
            "vibe-server-darwin-amd64-with-ffmpeg.tar.gz server differs from the raw vibe-server-darwin-amd64 asset",
            result.stderr,
        )

    def test_release_asset_check_rejects_a_stale_windows_bundle(self) -> None:
        names = self.make_release_assets()
        with zipfile.ZipFile(self.assets / names[-1], "w") as archive:
            archive.writestr("vibe-server.exe", b"windows server vibe-server 1.2.2")
            archive.writestr("ffmpeg.exe", b"windows ffmpeg")
        environment = dict(
            self.env,
            TAG="v1.2.3",
            STUB_RELEASE_NAME="v1.2.3",
            STUB_ASSET_NAMES="\n".join(names),
        )

        result = self.run_script("check_release_assets.sh", environment)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn(
            "vibe-server-windows-amd64-with-ffmpeg.zip server differs from the raw vibe-server-windows-amd64.exe asset",
            result.stderr,
        )

    def test_dev_tag_and_release_name_must_agree(self) -> None:
        names = [
            "vibe-server-darwin-arm64",
            "vibe-server-darwin-amd64",
            "vibe-server-linux-amd64",
            "vibe-server-linux-arm64",
            "vibe-server-windows-amd64.exe",
        ]
        environment = dict(
            self.env,
            TAG="dev.42",
            STUB_RELEASE_NAME="Dev build 1.2.3-dev.41.abcdef0",
            STUB_ASSET_NAMES="\n".join(names),
        )

        result = self.run_script("check_release_assets.sh", environment)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("sequence does not match tag", result.stderr)

    def test_dev_release_resolves_its_version_from_the_release_name(self) -> None:
        names = [
            "vibe-server-darwin-arm64",
            "vibe-server-darwin-amd64",
            "vibe-server-linux-amd64",
            "vibe-server-linux-arm64",
            "vibe-server-windows-amd64.exe",
        ]
        environment = dict(
            self.env,
            TAG="dev.42",
            STUB_RELEASE_NAME="Dev build 1.1.0-dev.42.abcdef0",
            STUB_ASSET_NAMES="\n".join(names),
        )

        result = self.run_script("check_release_assets.sh", environment)

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("EXPECTED_SERVER_VERSION=1.1.0-dev.42.abcdef0", result.stdout)

    def test_release_tag_must_be_v_prefixed(self) -> None:
        names = [
            "vibe-server-darwin-arm64",
            "vibe-server-darwin-amd64",
            "vibe-server-linux-amd64",
            "vibe-server-linux-arm64",
            "vibe-server-windows-amd64.exe",
            "vibe-server-darwin-arm64-with-ffmpeg.tar.gz",
            "vibe-server-darwin-amd64-with-ffmpeg.tar.gz",
            "vibe-server-windows-amd64-with-ffmpeg.zip",
        ]
        environment = dict(
            self.env,
            TAG="1.2.3",
            STUB_RELEASE_NAME="v1.2.3",
            STUB_ASSET_NAMES="\n".join(names),
        )

        result = self.run_script("check_release_assets.sh", environment)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("release tag must be v-prefixed", result.stderr)

    def test_release_asset_check_refuses_an_unknown_bundle_switch(self) -> None:
        names = self.make_release_assets()
        environment = dict(
            self.env,
            TAG="v1.2.3",
            STUB_RELEASE_NAME="v1.2.3",
            STUB_ASSET_NAMES="\n".join(names),
            CHECK_BUNDLES="true",
        )

        result = self.run_script("check_release_assets.sh", environment)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("CHECK_BUNDLES must be 0 or 1, not 'true'", result.stderr)

    def test_check_server_compares_the_exact_version_line(self) -> None:
        binaries = self.root / "desktop/src-tauri/binaries"
        binaries.mkdir(parents=True)
        binary = binaries / "vibe-server-x86_64-unknown-linux-gnu"
        binary.write_text(
            "#!/usr/bin/env bash\n"
            "echo 'vibe-server 1.2.3'\n"
            f"# commit {SHA}\n",
            encoding="utf-8",
        )
        binary.chmod(0o755)
        environment = dict(
            self.env,
            TRIPLE="x86_64-unknown-linux-gnu",
            EXE="",
            EXPECTED_VERSION="1.2.3",
            GITHUB_SHA=SHA,
        )

        result = self.run_script("check-server.sh", environment)
        self.assertEqual(result.returncode, 0, result.stderr)

        environment["EXPECTED_VERSION"] = "1.2.4"
        result = self.run_script("check-server.sh", environment)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(
            "server version mismatch: expected 'vibe-server 1.2.4', got 'vibe-server 1.2.3'",
            result.stderr,
        )

    def test_check_server_refuses_without_an_expected_version(self) -> None:
        binaries = self.root / "desktop/src-tauri/binaries"
        binaries.mkdir(parents=True)
        binary = binaries / "vibe-server-x86_64-unknown-linux-gnu"
        binary.write_text("#!/usr/bin/env bash\necho 'vibe-server 1.2.3'\n", encoding="utf-8")
        binary.chmod(0o755)
        environment = dict(
            self.env,
            TRIPLE="x86_64-unknown-linux-gnu",
            EXE="",
            GITHUB_SHA=SHA,
        )
        environment.pop("EXPECTED_VERSION", None)

        result = self.run_script("check-server.sh", environment)

        self.assertNotEqual(result.returncode, 0)
        self.assertIn("EXPECTED_VERSION is required", result.stderr)

    def test_server_bundle_packages_the_already_staged_ffmpeg(self) -> None:
        binary = self.root / "vibe-server"
        binary.write_bytes(b"server binary")
        ffmpeg = self.root / "ffmpeg"
        ffmpeg.write_bytes(b"staged ffmpeg")

        for goos, goarch, archive_name, server_name, ffmpeg_name in (
            ("darwin", "arm64", "bundle.tar.gz", "vibe-server", "ffmpeg"),
            ("windows", "amd64", "bundle.zip", "vibe-server.exe", "ffmpeg.exe"),
        ):
            with self.subTest(goos=goos):
                archive_path = self.root / archive_name
                result = subprocess.run(
                    [
                        "/bin/bash",
                        str(PACKAGE_SERVER),
                        str(binary),
                        goos,
                        goarch,
                        str(archive_path),
                        str(ffmpeg),
                    ],
                    cwd=self.root,
                    env=self.env,
                    capture_output=True,
                    text=True,
                    check=False,
                )
                self.assertEqual(result.returncode, 0, result.stderr)
                if archive_name.endswith(".zip"):
                    with zipfile.ZipFile(archive_path) as bundle:
                        self.assertEqual(bundle.read(server_name), b"server binary")
                        self.assertEqual(bundle.read(ffmpeg_name), b"staged ffmpeg")
                else:
                    with tarfile.open(archive_path, "r:gz") as bundle:
                        members = {
                            member.name.removeprefix("./"): member
                            for member in bundle.getmembers()
                        }
                        self.assertEqual(bundle.extractfile(members[server_name]).read(), b"server binary")
                        self.assertEqual(bundle.extractfile(members[ffmpeg_name]).read(), b"staged ffmpeg")


if __name__ == "__main__":
    unittest.main()
