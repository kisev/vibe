#!/usr/bin/env python3
"""Fetch the bundled ffmpeg sidecar for one target.

Linux takes a system ffmpeg; the other platforms bundle one as a sidecar, but
only where the model needs it, so this matches what tauri.*.windows.conf.json
and the macOS build expect. Python because the runners' tar differs: macOS has
bsdtar, which reads zip; the Windows runner's GNU tar does not.

Reads FFMPEG_URL, TRIPLE, EXE and RUNNER_TEMP from the environment, and
FFMPEG_SHA256 for a URL this script does not already pin.
"""

from __future__ import annotations

import hashlib
import os
import pathlib
import shutil
import urllib.request
import zipfile

# The workflow names a source; this table pins exactly which archive it must
# produce, as (pinned URL, SHA-256 of the archive, SHA-256 of the binary inside
# or None).
#
# * gyan.dev's ffmpeg-release-essentials.zip is a rolling alias whose contents
#   change with every ffmpeg release, so the pin names the versioned package it
#   resolved to and the digest gyan.dev publishes beside it (.zip.sha256). The
#   vendor publishes no per-file digest, so only the archive is checked.
# * osxexperts.net publishes the SHA-256 of the binary inside each download, not
#   of the zip. The archive below was downloaded on 2026-11-27 and its `ffmpeg`
#   member hash equals the vendor's published value, so that is what is checked
#   after extraction; the zip digest freezes the exact download.
# * evermeet.cx has no Intel build from osxexperts (they stopped at 8.0), so
#   macOS Intel takes evermeet's 9.1 release build. The vendor signs releases
#   with the GPG key published at evermeet.cx/ffmpeg (0x476C4B611A660874)
#   instead of publishing digests, so both hashes below were computed from the
#   2026-11-27 download after `gpg --verify` of ffmpeg-9.1.zip.sig succeeded
#   against that key.
PINS: dict[str, tuple[str, str, str | None]] = {
    "https://evermeet.cx/ffmpeg/ffmpeg-9.1.zip": (
        "https://evermeet.cx/ffmpeg/ffmpeg-9.1.zip",
        "9962f7b3c01af9ac89673c91df9ef998343a280ac0857c295e2d2a301820598a",
        "1e3026f19f8b8d67c5fa0987aa3bac376d45c7b0e0485dc22515fc011546f8c2",
    ),
    "https://www.osxexperts.net/ffmpeg91arm.zip": (
        "https://www.osxexperts.net/ffmpeg91arm.zip",
        "2d645bb619ba294ae7a4f7a01aa251d549610bfdcd82c7ec03fc963afcb59d5a",
        "f3cc9de031a39020b7285a62667b951949a0377483b7cbf708c7126234fda34f",
    ),
    "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip": (
        "https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.1-essentials_build.zip",
        "b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd",
        None,
    ),
}

TRIPLE_URLS: dict[str, str] = {
    "x86_64-apple-darwin": "https://evermeet.cx/ffmpeg/ffmpeg-9.1.zip",
    "aarch64-apple-darwin": "https://www.osxexperts.net/ffmpeg91arm.zip",
    "x86_64-pc-windows-msvc": "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip",
}


def pin_for(url: str) -> tuple[str, str, str | None]:
    """The archive to download for `url`, its digest, and the binary digest if known."""
    pinned = PINS.get(url)
    if pinned is not None:
        return pinned
    digest = os.environ.get("FFMPEG_SHA256", "").strip().lower()
    if not digest:
        raise SystemExit(
            f"no pinned digest for {url}; add it to PINS in this script or set FFMPEG_SHA256"
        )
    return url, digest, None


def url_for(triple: str, override: str | None = None) -> str:
    """Resolve the source URL without allowing a target's pin to be overridden."""
    pinned_url = TRIPLE_URLS.get(triple)
    if pinned_url is not None:
        if override and override != pinned_url:
            raise SystemExit(
                f"FFMPEG_URL mismatch for {triple}: expected its pinned URL {pinned_url}, "
                f"got {override}"
            )
        return override or pinned_url
    if override:
        return override
    raise SystemExit(f"no ffmpeg archive is configured for target {triple}")


def main() -> None:
    triple = os.environ["TRIPLE"]
    url = url_for(triple, os.environ.get("FFMPEG_URL") or None)
    exe = os.environ.get("EXE", "")
    pinned_url, expected, binary_expected = pin_for(url)
    tmp = pathlib.Path(os.environ["RUNNER_TEMP"]) / "ffmpeg-download"
    tmp.mkdir(parents=True, exist_ok=True)
    archive = tmp / "ffmpeg.zip"
    urllib.request.urlretrieve(pinned_url, archive)
    with archive.open("rb") as handle:
        digest = hashlib.file_digest(handle, "sha256").hexdigest()
    if digest != expected:
        raise SystemExit(
            f"checksum mismatch for {pinned_url}: got {digest}, expected {expected}"
        )
    with zipfile.ZipFile(archive) as bundle:
        member = next(
            (
                name
                for name in bundle.namelist()
                if pathlib.PurePosixPath(name).name == "ffmpeg" + exe
            ),
            None,
        )
        if member is None:
            raise SystemExit(f"no ffmpeg{exe} member in the archive from {url}")
        if binary_expected is not None:
            payload = bundle.read(member)
            binary_digest = hashlib.sha256(payload).hexdigest()
            if binary_digest != binary_expected:
                raise SystemExit(
                    f"binary checksum mismatch inside {pinned_url}: got {binary_digest}, "
                    f"expected {binary_expected} (the vendor's published digest)"
                )
        bundle.extract(member, tmp / "out")
    target = pathlib.Path("desktop/src-tauri/binaries") / f"ffmpeg-{triple}{exe}"
    target.parent.mkdir(parents=True, exist_ok=True)
    # RUNNER_TEMP and the workspace sit on different drives on Windows runners, and
    # os.replace cannot cross devices; shutil.move copies and removes instead.
    shutil.move(str(tmp / "out" / member), str(target))
    os.chmod(target, 0o755)
    print(f"installed {target}")


if __name__ == "__main__":
    main()
