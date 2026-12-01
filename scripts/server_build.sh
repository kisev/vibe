#!/usr/bin/env bash
# Build vibe-server from server/ and stage it where `setup` puts the release, for
# iterating on the engine. The server links the prebuilt GGML, so the
# libraries for the target are fetched first when they are missing.
#
#     scripts/server_build.sh [triple]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

triple="${1:-}"
if [ -z "$triple" ]; then
    triple="$(rustc -vV | sed -n 's/^host: //p')"
fi

exe=""
case "$triple" in
*windows*) exe=".exe" ;;
esac

# The pinned ggml libraries live in a GitHub release (the same fetch the CI
# cells run); `task libs:fetch` is idempotent and skips what is already there.
TRIPLE="$triple" bash "$ROOT/scripts/ci/ggml-libs.sh"

cargo build --manifest-path server/Cargo.toml -p vibe-server --release --target "$triple"

bin="$ROOT/desktop/src-tauri/binaries"
mkdir -p "$bin"
cp "server/target/$triple/release/vibe-server$exe" "$bin/vibe-server-$triple$exe"
chmod 755 "$bin/vibe-server-$triple$exe"
echo "built vibe-server-$triple from server/"
