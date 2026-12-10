#!/usr/bin/env bash
# Stage the built vibe-server under its release name and upload it to a release.
#
# The build stages the sidecar as vibe-server-<triple>, the name Tauri looks
# for; a release publishes it as vibe-server-<os>-<arch>, the name `task setup`
# downloads and server-test.yml tests. With SERVER_ARCHIVE=1 (the macOS and
# Windows cells of release.yml) ffmpeg is packaged beside it with
# scripts/package_server_release.sh, as the bundle a standalone server needs.
# The dev build uploads the raw binaries alone, so every dev release exercises
# the asset path an app release takes.
#
# Requires TRIPLE, EXE (empty or ".exe"), TAG and GH_TOKEN.
set -euo pipefail

triple="${TRIPLE:?TRIPLE is required}"
exe="${EXE:-}"
tag="${TAG:?TAG is required}"
: "${GH_TOKEN:?GH_TOKEN is required}"
archive_flag="${SERVER_ARCHIVE:-0}"
case "$archive_flag" in
0 | 1) ;;
*)
    echo "SERVER_ARCHIVE must be 0 or 1, got: $archive_flag" >&2
    exit 1
    ;;
esac

name="$(bash scripts/ci/server_asset_name.sh "$triple")" || exit 1

sidecar="desktop/src-tauri/binaries/vibe-server-$triple$exe"
[ -f "$sidecar" ] || {
    echo "the server sidecar is not staged: $sidecar" >&2
    exit 1
}
[ -s "$sidecar" ] || {
    echo "the server sidecar is empty: $sidecar" >&2
    exit 1
}

stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
cp "$sidecar" "$stage/$name$exe"
chmod 755 "$stage/$name$exe"
assets=("$stage/$name$exe")

if [ "$archive_flag" = "1" ]; then
    case "$triple" in
    aarch64-apple-darwin)
        package_os=darwin package_arch=arm64 archive="$stage/$name-with-ffmpeg.tar.gz"
        ffmpeg="desktop/src-tauri/binaries/ffmpeg-$triple$exe"
        ;;
    x86_64-apple-darwin)
        package_os=darwin package_arch=amd64 archive="$stage/$name-with-ffmpeg.tar.gz"
        ffmpeg="desktop/src-tauri/binaries/ffmpeg-$triple$exe"
        ;;
    x86_64-pc-windows-msvc)
        package_os=windows package_arch=amd64 archive="$stage/$name-with-ffmpeg.zip"
        ffmpeg="desktop/src-tauri/binaries/ffmpeg-$triple$exe"
        ;;
    *)
        echo "only the macOS and Windows cells ship an ffmpeg bundle, not $triple" >&2
        exit 1
        ;;
    esac
    [ -s "$ffmpeg" ] && [ -x "$ffmpeg" ] || {
        echo "the staged ffmpeg sidecar is missing, empty, or not executable: $ffmpeg" >&2
        exit 1
    }
    bash scripts/package_server_release.sh "$stage/$name$exe" "$package_os" "$package_arch" "$archive" "$ffmpeg"
    assets+=("$archive")
fi

gh release upload "$tag" "${assets[@]}" --clobber
for asset in "${assets[@]}"; do
    printf 'published %s to %s\n' "${asset##*/}" "$tag"
done
