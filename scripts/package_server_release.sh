#!/usr/bin/env bash
# Package a built vibe-server binary with ffmpeg into the release archive the app
# extracts: `package_server_release.sh <binary> <goos> <goarch> <archive>`.
#
# The archive holds `vibe-server` (or `.exe`) and `ffmpeg` at its root, which is
# what scripts/setup_sidecars.sh looks for by name.
set -euo pipefail

binary="${1:?usage: package_server_release.sh <binary> <goos> <goarch> <archive>}"
goos="${2:?}"
goarch="${3:?}"
archive="${4:?}"

[ -f "$binary" ] || {
    echo "binary not found: $binary" >&2
    exit 1
}

stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT

name="vibe-server"
case "$goos" in
windows) name="vibe-server.exe" ;;
esac
cp "$binary" "$stage/$name"
chmod 755 "$stage/$name"

# Each entry pins the exact archive: the URL and its SHA-256. gyan.dev's
# .../ffmpeg-release-essentials.zip is a rolling alias, so the pin names the
# versioned package it resolves to and the digest gyan.dev publishes beside it;
# osxexperts.net publishes the digest of the binary inside, not of the zip, and
# the macOS arm64 archive below carries the binary its page lists (verified
# 2026-11-27); macOS amd64 takes evermeet's 9.1 build (osxexperts stopped at
# 8.0 for Intel), GPG-verified against the key published at evermeet.cx/ffmpeg.
# Keep these in step with PINS in scripts/ci/fetch_ffmpeg.py.
case "$goos/$goarch" in
darwin/amd64)
    url="https://evermeet.cx/ffmpeg/ffmpeg-9.1.zip"
    sum="9962f7b3c01af9ac89673c91df9ef998343a280ac0857c295e2d2a301820598a"
    ;;
darwin/arm64)
    url="https://www.osxexperts.net/ffmpeg91arm.zip"
    sum="2d645bb619ba294ae7a4f7a01aa251d549610bfdcd82c7ec03fc963afcb59d5a"
    ;;
windows/amd64)
    url="https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.1-essentials_build.zip"
    sum="b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd"
    ;;
*)
    echo "unsupported target for the ffmpeg URL: $goos/$goarch" >&2
    exit 1
    ;;
esac

# macOS ships shasum, not sha256sum; Git Bash on Windows has both.
sha256_of() {
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum "$1" | cut -d' ' -f1
    else
        shasum -a 256 "$1" | cut -d' ' -f1
    fi
}

curl -fsSL --retry 3 --connect-timeout 20 --max-time 180 -o "$stage/ffmpeg.zip" "$url"
got="$(sha256_of "$stage/ffmpeg.zip")"
[ "$got" = "$sum" ] || {
    echo "checksum mismatch for $url: got $got, expected $sum" >&2
    exit 1
}
unzip -q -o "$stage/ffmpeg.zip" 'ffmpeg' 'ffmpeg.exe' -d "$stage" 2>/dev/null ||
    unzip -q -o "$stage/ffmpeg.zip" -d "$stage"
found="$(find "$stage" -type f \( -name ffmpeg -o -name ffmpeg.exe \) ! -name '*.zip' -print -quit)"
[ -n "$found" ] || {
    echo "the ffmpeg archive holds no binary" >&2
    exit 1
}
# Windows resolves the sidecar by its full name, so the extension is part of the contract.
ffmpeg_name="ffmpeg"
[ "$goos" = "windows" ] && ffmpeg_name="ffmpeg.exe"
# The macOS archives already hold ffmpeg at their root; moving a file onto
# itself is an error under `set -e`.
if [ "$found" != "$stage/$ffmpeg_name" ]; then
    mv "$found" "$stage/$ffmpeg_name"
fi
rm -f "$stage/ffmpeg.zip"
# The gyan.dev archive nests its binary (bin/ffmpeg.exe) and carries ffprobe,
# ffplay, docs and licenses; only the two files above belong in the archive.
find "$stage" -mindepth 1 -maxdepth 1 ! -name "$name" ! -name "$ffmpeg_name" -exec rm -rf {} +
chmod 755 "$stage/$ffmpeg_name"

# Everything at the staging root goes into the archive root, so the app finds the
# two files by name whether it unpacks a .zip or a .tar.gz.
case "$archive" in
/*) out="$archive" ;;
*) out="$PWD/$archive" ;;
esac
case "$archive" in
*.zip)
    # Git Bash on the Windows runners has no `zip`; Python is the one tool every runner has,
    # and its members sit at the archive root, which setup_sidecars expects.
    py="$(command -v python3 || command -v python)"
    [ -n "$py" ] || {
        echo "no python to build $archive" >&2
        exit 1
    }
    "$py" - "$out" "$stage" <<'PY'
import pathlib, sys, zipfile

out, stage = sys.argv[1], pathlib.Path(sys.argv[2])
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as archive:
    for path in sorted(stage.rglob("*")):
        if path.is_file() and not path.name.endswith(".zip"):
            archive.write(path, path.relative_to(stage).as_posix())
PY
    ;;
*) tar -czf "$out" -C "$stage" . ;;
esac
echo "packaged $archive"
