#!/usr/bin/env bash
# Check the exact expected version and embedded commit without starting a
# server. Requires TRIPLE, EXE (empty or ".exe"), EXPECTED_VERSION and GITHUB_SHA.
set -euo pipefail

triple="${TRIPLE:?TRIPLE is required}"
exe="${EXE:-}"
sha="${GITHUB_SHA:?GITHUB_SHA is required}"
expected_version="${EXPECTED_VERSION:?EXPECTED_VERSION is required}"

binary="desktop/src-tauri/binaries/vibe-server-$triple$exe"
actual_version="$("$binary" --version)"
expected="vibe-server $expected_version"
if [ "$actual_version" != "$expected" ]; then
    echo "server version mismatch: expected '$expected', got '$actual_version'" >&2
    exit 1
fi
grep -aq "$sha" "$binary"
