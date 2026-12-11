#!/usr/bin/env bash
# Type-check the desktop crate. tauri's build script wants the frontend dist
# and the sidecar binaries to exist; both are only real in a release build, so
# placeholders with the host target-triple suffix stand in for them.
set -euo pipefail

placeholders="$(mktemp)"
cleanup() {
    while IFS= read -r path; do
        if [ -n "$path" ] && [ -f "$path" ] && [ ! -s "$path" ]; then
            rm -f "$path"
        fi
    done <"$placeholders"
    rm -f "$placeholders"
}
trap cleanup EXIT
# A cancelled CI job or a Ctrl-C ends bash by signal, which EXIT alone does not
# run: without these, the placeholders would stay and later runs would treat
# them as already staged.
trap 'cleanup; exit 130' INT
trap 'cleanup; exit 143' TERM

bash "$(dirname "${BASH_SOURCE[0]}")/placeholder-sidecars.sh" "$placeholders"
mkdir -p desktop/dist
cargo check --manifest-path desktop/src-tauri/Cargo.toml --all-targets
