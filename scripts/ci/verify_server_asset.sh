#!/usr/bin/env bash
# Download and verify the published raw server asset for one target.
set -euo pipefail

triple="${TRIPLE:?TRIPLE is required}"
exe="${EXE:-}"
tag="${TAG:?TAG is required}"
expected_version="${EXPECTED_VERSION:?EXPECTED_VERSION is required}"
: "${GH_TOKEN:?GH_TOKEN is required}"

name="$(bash scripts/ci/server_asset_name.sh "$triple")"
asset="$name$exe"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

gh release download "$tag" --pattern "$asset" --dir "$tmp" --clobber
binary="$tmp/$asset"
[ -s "$binary" ] || {
    echo "published server asset is missing or empty: $asset" >&2
    exit 1
}
chmod 755 "$binary"

actual="$("$binary" --version)"
expected="vibe-server $expected_version"
if [ "$actual" != "$expected" ]; then
    echo "published server version mismatch: expected '$expected', got '$actual'" >&2
    exit 1
fi

if [ -n "${GITHUB_SHA:-}" ] && ! grep -aqF -- "$GITHUB_SHA" "$binary"; then
    echo "published server asset does not contain GITHUB_SHA $GITHUB_SHA" >&2
    exit 1
fi
echo "verified $asset from $tag ($actual)"
