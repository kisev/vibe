#!/usr/bin/env bash
# Download and verify the published raw server asset for one target.
# The commit check is static and runs before the asset is executed: whatever
# the binary says about itself is not evidence about itself. The binary is then
# run without the credentials this script needs, so an untrusted asset cannot
# read a write-scoped token while it is still being judged.
set -euo pipefail

triple="${TRIPLE:?TRIPLE is required}"
exe="${EXE:-}"
tag="${TAG:?TAG is required}"
expected_version="${EXPECTED_VERSION:?EXPECTED_VERSION is required}"
sha="${GITHUB_SHA:?GITHUB_SHA is required}"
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

if ! grep -aqF -- "$sha" "$binary"; then
    echo "published server asset does not contain GITHUB_SHA $sha" >&2
    exit 1
fi

actual="$(env -u GH_TOKEN -u GITHUB_TOKEN "$binary" --version)"
expected="vibe-server $expected_version"
if [ "$actual" != "$expected" ]; then
    echo "published server version mismatch: expected '$expected', got '$actual'" >&2
    exit 1
fi

echo "verified $asset from $tag ($actual)"
