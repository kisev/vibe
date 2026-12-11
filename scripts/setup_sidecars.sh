#!/usr/bin/env bash
# Stage the sidecars the desktop build links against for one target triple.
# `scripts/ci/fetch_ffmpeg.py` owns the pinned ffmpeg archive mapping.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

triple="${1:-}"
if [ -z "$triple" ]; then
    if ! rustc_info="$(rustc -vV 2>/dev/null)"; then
        echo "could not determine the host triple; pass one explicitly" >&2
        exit 1
    fi
    triple="$(sed -n 's/^host: //p' <<<"$rustc_info")"
fi
[ -n "$triple" ] || {
    echo "could not determine the host triple; pass one explicitly" >&2
    exit 1
}

# 1 = the caller builds the server from source; only other required sidecars
# are staged here.
local_server="${VIBE_LOCAL_SERVER:-0}"
is_linux=false
exe=""
case "$triple" in
*linux*) is_linux=true ;;
*windows*) exe=".exe" ;;
esac

# Helper builds are host-native: a target triple that is not this machine's
# defers its helper to a checkout on that target instead of cross-compiling
# here, and that structural absence must not keep the provenance marker from
# certifying what this host did stage.
host_triple=""
if command -v rustc >/dev/null 2>&1; then
    host_triple="$(rustc -vV 2>/dev/null | sed -n 's/^host: //p' || true)"
fi
foreign_helper=false
if [ -n "$host_triple" ] && [ "$triple" != "$host_triple" ]; then
    foreign_helper=true
fi
# One predicate decides whether this host can skip the helper build, used by
# both the no-op check and the staging path: a no-op that accepts a helper the
# staging path would have refused leaves a stage that is never completed.
helper_deferrable=false
if [ -z "$host_triple" ] || { ! $is_linux && $foreign_helper; }; then
    # Without a host triple nothing can be built here at all; a foreign target
    # defers its host-native helper to a checkout on that target.
    helper_deferrable=true
fi

# The release publishes the server under a short platform name, not the
# triple; server_asset_name.sh is the single source for that mapping.
asset="$(bash "$ROOT/scripts/ci/server_asset_name.sh" "$triple")$exe"

bin="$ROOT/desktop/src-tauri/binaries"
server="$bin/vibe-server-$triple$exe"
helper="$bin/vibe-diarize-native-$triple$exe"
ffmpeg="$bin/ffmpeg-$triple$exe"
marker="$bin/.vibe-sidecars-$triple.provenance"
mkdir -p "$bin"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
python="$(command -v python3 || command -v python || true)"

source="tree"
reason="VIBE_LOCAL_SERVER=1: the caller builds the server"
tag=""
version=""
if [ "$local_server" != "1" ]; then
    if [ -n "$python" ]; then
        version="$("$python" -c 'import json; print(json.load(open("desktop/src-tauri/tauri.conf.json"))["version"])' 2>/dev/null || true)"
    fi
    if [ -n "$version" ]; then
        tag="v$version"
        verdict="$(bash scripts/ci/server_source.sh "$tag")"
        source="${verdict%%:*}"
        if [ "$source" = "release" ]; then
            reason="server/ is the tree of $tag"
        else
            reason="${verdict#*: }"
        fi
    else
        reason="could not resolve the app version; building from server/"
    fi
fi

# A foreign target cannot be built from this host. When server/ is not this
# tag's tree, the only server this host can stage for it is the one the release
# published: say that plainly and take it, instead of refusing the build the
# Windows-from-WSL workflow depends on.
if [ "$source" = "tree" ] && [ -n "$tag" ] && { $foreign_helper || [ -z "$host_triple" ]; }; then
    echo "server/ is not $tag's tree and $triple cannot be built on this host; staging the $tag release asset instead" >&2
    source="release"
    reason="server/ is not $tag's tree; staging the released server for $triple"
fi

# Bind release no-ops to the app version and source tree. For tree builds, the
# HEAD tree plus tracked/untracked status/diff prevents reuse after a source
# change, including local edits. Missing git metadata still gets a stable key
# tied to the app version and source mode.
tree_revision="$(git rev-parse --verify HEAD:server 2>/dev/null || printf 'unknown')"
tree_diff="$(git diff --binary HEAD -- server 2>/dev/null | git hash-object --stdin 2>/dev/null)" || tree_diff="unavailable"
tree_status="$(git status --porcelain --untracked-files=all -- server 2>/dev/null | git hash-object --stdin 2>/dev/null)" || tree_status="unavailable"
tree_untracked="$(
    git ls-files --others --exclude-standard -z -- server 2>/dev/null |
        while IFS= read -r -d '' path; do
            printf '%s ' "$path"
            git hash-object -- "$path"
        done |
        git hash-object --stdin 2>/dev/null
)" || tree_untracked="unavailable"

hash_file() {
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum "$1" | cut -d' ' -f1
    elif command -v shasum >/dev/null 2>&1; then
        shasum -a 256 "$1" | cut -d' ' -f1
    else
        echo "no SHA-256 utility is available to identify $1" >&2
        return 1
    fi
}

# The input hashes are computed once here: the marker mismatch cleanup below
# compares them field by field to drop only what the changed inputs staged.
ffmpeg_input="$(hash_file scripts/ci/fetch_ffmpeg.py)"
ggml_ci_input="$(hash_file scripts/ci/ggml-libs.sh)"
ggml_input="$(hash_file scripts/ggml_libs.sh)"
helper_input="$(hash_file scripts/ci/diarize-helper.sh)"
build_input="$(hash_file scripts/server_build.sh)"

# Named fields: the cleanup below reads them by name, so inserting a field can
# never silently shift what a slice of the marker means.
serialize_provenance() {
    local sidecar_source="$1"
    printf 'source=%s;version=%s;tag=%s;tree=%s,%s,%s,%s;ffmpeg=%s;helper=%s,%s,%s;build=%s' \
        "$sidecar_source" "$version" "$tag" "$tree_revision" "$tree_diff" \
        "$tree_status" "$tree_untracked" "$ffmpeg_input" "$ggml_ci_input" \
        "$ggml_input" "$helper_input" "$build_input"
}

marker_field() {
    local marker="$1" name="$2" field
    local -a fields=()
    [ -n "${marker//[[:space:]]/}" ] || return 1
    IFS=';' read -r -a fields <<<"$marker"
    for field in "${fields[@]}"; do
        case "$field" in
        "$name"=*)
            printf '%s' "${field#*=}"
            return 0
            ;;
        esac
    done
    return 1
}

provenance="$(serialize_provenance "$source")"

valid_binary() {
    [ -s "$1" ] && [ -x "$1" ]
}

# Without git metadata the tree fields collapse to placeholders, so server/
# edits are invisible to the key: such a checkout is never certified as a
# no-op, because the marker would keep describing a tree it cannot measure.
tree_unmeasured=false
if [ "$tree_revision" = "unknown" ] || [ "$tree_diff" = "unavailable" ] ||
    [ "$tree_status" = "unavailable" ] || [ "$tree_untracked" = "unavailable" ]; then
    tree_unmeasured=true
fi

# A marker that no longer matches means an input changed: drop only what the
# changed inputs staged, instead of certifying old bytes with the new key.
# ffmpeg's bytes depend on the fetch pin alone; the helper builds from
# server/ (the tree, ggml and helper-script inputs); the server restages on
# any mismatch anyway. A mismatching marker never grants the no-op, so it is
# only deleted once this run is past every no-op and about to replace bytes.
# Local-server runs never read or write the marker and already revalidate
# every sidecar at the end, so they are exempt: a release-to-local toggle
# must not re-download a byte-identical ffmpeg.
if [ "$local_server" != "1" ] && [ -f "$marker" ] && [ "$(cat "$marker")" != "$provenance" ]; then
    old_marker="$(cat "$marker")"
    old_fetch="$(marker_field "$old_marker" ffmpeg || true)"
    old_helper_inputs="$(marker_field "$old_marker" helper || true)"
    old_tree="$(marker_field "$old_marker" tree || true)"
    [ "$old_fetch" = "$ffmpeg_input" ] || rm -f "$ffmpeg"
    if $tree_unmeasured ||
        [ "$old_helper_inputs" != "$ggml_ci_input,$ggml_input,$helper_input" ] ||
        [ "$old_tree" != "$tree_revision,$tree_diff,$tree_status,$tree_untracked" ]; then
        rm -f "$helper"
    fi
fi

if [ "$local_server" != "1" ] &&
    [ -f "$marker" ] &&
    [ "$(cat "$marker")" = "$provenance" ] &&
    ! $tree_unmeasured &&
    valid_binary "$server" &&
    { valid_binary "$helper" || $helper_deferrable; } &&
    { $is_linux || valid_binary "$ffmpeg"; }; then
    echo "sidecars for $triple are already in place ($provenance)"
    exit 0
fi

if [ "$source" = "release" ]; then
    if ! command -v gh >/dev/null 2>&1; then
        echo "GitHub CLI (gh) is required to inspect/download $tag; install gh, authenticate with 'gh auth login', and retry" >&2
        exit 1
    fi
    if ! gh auth status >/dev/null 2>&1; then
        echo "GitHub CLI is not authenticated; run 'gh auth login' and retry" >&2
        exit 1
    fi
    if ! release_assets="$(gh release view "$tag" --repo kisev/vibe --json assets --jq '.assets[].name' 2>"$work/gh-view-error")"; then
        if grep -Eiq 'release not found|HTTP 404|404 Not Found' "$work/gh-view-error"; then
            echo "app release $tag is not published; building the server from the tree instead" >&2
            source="tree"
            reason="$tag has no published app release"
            provenance="$(serialize_provenance "$source")"
        else
            echo "could not inspect GitHub release $tag; check network access and GitHub authentication" >&2
            cat "$work/gh-view-error" >&2
            exit 1
        fi
    elif ! grep -Fxq "$asset" <<<"$release_assets"; then
        echo "$tag has no $asset; building the server from the tree instead" >&2
        source="tree"
        reason="$tag has no $asset"
        provenance="$(serialize_provenance "$source")"
    else
        # The marker certifies the bytes on disk; drop it before they are
        # replaced so an aborted stage cannot leave a certificate behind.
        rm -f "$marker"
        if ! gh release download "$tag" --repo kisev/vibe --pattern "$asset" --dir "$work" --clobber 2>"$work/gh-download-error"; then
            echo "could not download $asset from $tag; check network access and GitHub authentication, then retry" >&2
            cat "$work/gh-download-error" >&2
            exit 1
        fi
        if [ ! -s "$work/$asset" ]; then
            echo "GitHub returned an empty or missing $asset for $tag; refusing to stage it" >&2
            exit 1
        fi
        chmod 755 "$work/$asset"
        mv "$work/$asset" "$server"
        echo "installed vibe-server-$triple$exe from $tag ($reason)"
    fi
fi

# A release that turned out unpublished leaves the tree as the source. If the
# marker already certifies this tree, this run has nothing left to do; without
# this check every invocation would take the 404 path and rebuild the server.
if [ "$source" = "tree" ] && [ "$local_server" != "1" ] &&
    [ -f "$marker" ] && [ "$(cat "$marker")" = "$provenance" ] &&
    ! $tree_unmeasured &&
    valid_binary "$server" &&
    { valid_binary "$helper" || $helper_deferrable; } &&
    { $is_linux || valid_binary "$ffmpeg"; }; then
    echo "sidecars for $triple are already in place ($provenance)"
    exit 0
fi

# Past every no-op, this run stages: the marker must not outlive the bytes it
# certified while they are being replaced.
if [ "$local_server" != "1" ]; then
    rm -f "$marker"
fi

if [ "$local_server" = "1" ]; then
    rm -f "$server" "$marker"
elif [ "$source" = "tree" ]; then
    # Check that a source build is possible before replacing any existing
    # binary. server_build.sh stages only after cargo succeeds.
    if ! rustc_info="$(rustc -vV 2>/dev/null)"; then
        echo "cannot determine the host triple; refusing a tree build for $triple" >&2
        exit 1
    fi
    host_triple="$(sed -n 's/^host: //p' <<<"$rustc_info")"
    if [ -z "$host_triple" ]; then
        echo "cannot determine the host triple; refusing a tree build for $triple" >&2
        exit 1
    fi
    if [ "$triple" != "$host_triple" ]; then
        echo "cannot build vibe-server-$triple$exe from the $host_triple host; provide a matching app-release asset or run setup on a $triple host" >&2
        exit 1
    fi
    echo "building vibe-server-$triple$exe from server/ ($reason)"
    bash scripts/server_build.sh "$triple"
fi

# All platform configs require the diarization helper. Build it for the target
# alongside its pinned GGML libraries; EXE is part of the staged helper name on
# Windows.
deferred_helper=false
# A helper build is host-native: defer it when the target is foreign or the host
# cannot be determined at all (a rustc-less WSL checkout driving
# scripts/local_windows_build.sh), where nothing can be built. A probed Linux
# host keeps building, as it always did.
if ! valid_binary "$helper" && $helper_deferrable; then
    deferred_helper=true
    echo "deferring vibe-diarize-native-$triple$exe: helper builds are host-native; run setup in a $triple checkout (for example scripts/local_windows_build.sh)" >&2
fi

if ! $deferred_helper && ! valid_binary "$helper"; then
    echo "building vibe-diarize-native-$triple$exe"
    TRIPLE="$triple" EXE="$exe" bash "$ROOT/scripts/ci/ggml-libs.sh"
    TRIPLE="$triple" EXE="$exe" bash "$ROOT/scripts/ci/diarize-helper.sh"
fi

if ! $is_linux && ! valid_binary "$ffmpeg"; then
    if [ -z "$python" ]; then
        echo "Python 3 is required to fetch the ffmpeg sidecar for $triple; install python3 or python and retry" >&2
        exit 1
    fi
    TRIPLE="$triple" EXE="$exe" RUNNER_TEMP="$work" \
        "$python" scripts/ci/fetch_ffmpeg.py
fi

if ! $deferred_helper && ! valid_binary "$helper"; then
    echo "diarization helper for $triple is missing, empty, or not executable after staging" >&2
    exit 1
fi
if ! $is_linux && ! valid_binary "$ffmpeg"; then
    echo "ffmpeg for $triple is missing, empty, or not executable after staging" >&2
    exit 1
fi
if [ "$local_server" != "1" ] && ! valid_binary "$server"; then
    echo "vibe-server for $triple is missing, empty, or not executable after staging" >&2
    exit 1
fi

if [ "$local_server" != "1" ]; then
    # A deferred helper is structural to a foreign host, not a provenance
    # input: the marker still certifies what this host staged (the server and
    # ffmpeg), so the next cross-target run can no-op instead of
    # re-downloading a byte-identical release asset.
    printf '%s\n' "$provenance" >"$work/provenance"
    mv "$work/provenance" "$marker"
fi

if [ "$local_server" = "1" ]; then
    if $is_linux; then
        if $deferred_helper; then
            echo "the diarization helper for $triple cannot be built here (no host triple); build it on a $triple host (the server is built by the caller)"
        else
            echo "staged vibe-diarize-native-$triple$exe (the server is built by the caller)"
        fi
    elif $deferred_helper; then
        echo "staged ffmpeg-$triple$exe (the server and diarization helper are built by the caller)"
    else
        echo "staged ffmpeg-$triple$exe and vibe-diarize-native-$triple$exe (the server is built by the caller)"
    fi
elif $deferred_helper; then
    echo "vibe-server for $triple is in place; diarization helper is deferred for the native $triple build"
elif $is_linux; then
    echo "sidecars for $triple are in place (vibe-server and diarization helper; no bundled ffmpeg on Linux)"
else
    echo "sidecars for $triple are in place (vibe-server, diarization helper, and ffmpeg)"
fi
