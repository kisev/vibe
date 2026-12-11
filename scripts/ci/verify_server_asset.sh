#!/usr/bin/env bash
# Download and verify the published raw server asset for one target.
# The commit check is static and runs before the asset is executed: whatever
# the binary says about itself is not evidence about itself. The binary is then
# run from the download directory with nothing but PATH in its environment, so
# neither this step's tokens nor the checkout the workflow token was persisted
# in are reachable by a plain mistake. That is not a sandbox — hence the static
# checks first and the byte comparison with the sidecar this job built.
set -euo pipefail

triple="${TRIPLE:?TRIPLE is required}"
exe="${EXE:-}"
tag="${TAG:?TAG is required}"
expected_version="${EXPECTED_VERSION:?EXPECTED_VERSION is required}"
sha="${GITHUB_SHA:?GITHUB_SHA is required}"
: "${GH_TOKEN:?GH_TOKEN is required}"

# An abbreviated SHA appears by accident in a large binary, so it would make
# the static check pass for an unrelated asset; require the full commit id.
if ! [[ "$sha" =~ ^[0-9a-f]{40}$ ]]; then
    echo "GITHUB_SHA must be a full 40-hex commit id, not '$sha'" >&2
    exit 1
fi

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

# A string search proves only that the commit appears somewhere. When this job
# built the same sidecar, the published bytes must be those bytes — the check
# check_release_assets.sh relies on for the bundles, applied to the raw asset.
sidecar="desktop/src-tauri/binaries/vibe-server-$triple$exe"
if [ -f "$sidecar" ] && ! cmp -s -- "$binary" "$sidecar"; then
    echo "published server asset differs from the sidecar this job built: $asset" >&2
    exit 1
fi

if ! grep -aqF -- "$sha" "$binary"; then
    echo "published server asset does not contain GITHUB_SHA $sha" >&2
    exit 1
fi

actual="$(cd "$tmp" && env -i PATH="$PATH" "$binary" --version)"
expected="vibe-server $expected_version"
if [ "$actual" != "$expected" ]; then
    echo "published server version mismatch: expected '$expected', got '$actual'" >&2
    exit 1
fi

echo "verified $asset from $tag ($actual)"
