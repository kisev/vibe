#!/usr/bin/env bash
# Package a built vibe-server binary with its staged ffmpeg sidecar into the
# release archive the app extracts:
# `package_server_release.sh <binary> <goos> <goarch> <archive> <ffmpeg>`.
#
# The archive holds `vibe-server` (or `.exe`) and `ffmpeg` at its root, which is
# what scripts/setup_sidecars.sh looks for by name.
set -euo pipefail

binary="${1:?usage: package_server_release.sh <binary> <goos> <goarch> <archive> <ffmpeg>}"
goos="${2:?}"
goarch="${3:?}"
archive="${4:?}"
ffmpeg="${5:?usage: package_server_release.sh <binary> <goos> <goarch> <archive> <ffmpeg>}"

[ -f "$binary" ] || {
    echo "binary not found: $binary" >&2
    exit 1
}
[ -s "$ffmpeg" ] || {
    echo "staged ffmpeg is missing or empty: $ffmpeg" >&2
    exit 1
}
case "$goos/$goarch" in
darwin/amd64 | darwin/arm64 | windows/amd64) ;;
*)
    echo "unsupported target for an ffmpeg bundle: $goos/$goarch" >&2
    exit 1
    ;;
esac

stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT

name="vibe-server"
case "$goos" in
windows) name="vibe-server.exe" ;;
esac
cp "$binary" "$stage/$name"
chmod 755 "$stage/$name"
ffmpeg_name="ffmpeg"
[ "$goos" = "windows" ] && ffmpeg_name="ffmpeg.exe"
cp "$ffmpeg" "$stage/$ffmpeg_name"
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
