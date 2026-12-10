#!/usr/bin/env bash
# Print the raw published server asset basename for a Rust target triple.
set -euo pipefail

triple="${1:?usage: server_asset_name.sh <triple>}"
case "$triple" in
aarch64-apple-darwin) printf '%s\n' "vibe-server-darwin-arm64" ;;
x86_64-apple-darwin) printf '%s\n' "vibe-server-darwin-amd64" ;;
x86_64-unknown-linux-gnu) printf '%s\n' "vibe-server-linux-amd64" ;;
aarch64-unknown-linux-gnu) printf '%s\n' "vibe-server-linux-arm64" ;;
x86_64-pc-windows-msvc) printf '%s\n' "vibe-server-windows-amd64" ;;
*)
    echo "the release publishes no server named for $triple" >&2
    exit 1
    ;;
esac
