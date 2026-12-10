#!/usr/bin/env bash
# Create empty sidecars for a desktop type-check. An optional manifest records
# only files created here, allowing the caller to remove placeholders without
# touching real sidecars.
set -euo pipefail

if ! rustc_info="$(rustc -vV 2>/dev/null)"; then
    echo "could not determine the host triple" >&2
    exit 1
fi
triple="$(sed -n 's/^host: //p' <<<"$rustc_info")"
[ -n "$triple" ] || {
    echo "could not determine the host triple" >&2
    exit 1
}
exe=""
case "$triple" in
*windows*) exe=".exe" ;;
esac

mkdir -p desktop/src-tauri/binaries
manifest="${1:-}"
for name in "vibe-server-$triple$exe" "vibe-diarize-native-$triple$exe" "ffmpeg-$triple$exe"; do
    path="desktop/src-tauri/binaries/$name"
    if [ ! -e "$path" ]; then
        : >"$path"
        chmod +x "$path"
        if [ -n "$manifest" ]; then
            printf '%s\n' "$path" >>"$manifest"
        fi
    fi
done
