#!/usr/bin/env bash
# Decide where `task setup` takes vibe-server from for one app tag: `release`
# when the checkout's server/ tree is byte-for-byte the tag's tree and nothing
# under server/ is uncommitted, `tree` otherwise. Prints the source and, for
# `tree`, the reason after a colon, so the caller can say why it builds.
#
# Pure git: no network, no build. The server is its own Cargo workspace and
# the ggml libraries are keyed by the server/libs tree, so server/ is the unit
# that decides whether a released binary would be this checkout's binary.
#
#     scripts/ci/server_source.sh v1.1.0
set -euo pipefail

tag="${1:?usage: server_source.sh <tag>}"

rev_parse() {
    git rev-parse "$@" 2>/dev/null
}

refuse_operational_rev_parse() {
    [ "$1" -eq 1 ] && return 0
    echo "server source: git rev-parse failed operationally (status $1)" >&2
    exit 1
}

# Under a git hook GIT_DIR and friends name the host repository; these reads
# must concern the checkout the command runs in (ocr_gate_test.py's rule).
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY \
    GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_COMMON_DIR

if repo_root="$(rev_parse --show-toplevel)"; then
    :
else
    status=$?
    if [ "$status" -eq 1 ] || [ "$status" -eq 128 ]; then
        echo "tree: not inside a git worktree"
        exit 0
    fi
    refuse_operational_rev_parse "$status"
fi
cd "$repo_root"

if rev_parse -q --verify "refs/tags/$tag^{commit}" >/dev/null; then
    :
else
    status=$?
    refuse_operational_rev_parse "$status"
    echo "tree: tag $tag is not fetched"
    exit 0
fi
# The untracked mode is forced so the decision is independent of the user's
# status.showUntrackedFiles config: with it set to "no" an uncommitted new
# file under server/ would hide and the script could answer "release".
if ! worktree_status="$(git status --porcelain --untracked-files=all -- ':/server')"; then
    echo "tree: could not inspect git status under server/"
    exit 0
fi
if [ -n "$worktree_status" ]; then
    echo "tree: uncommitted changes under server/"
    exit 0
fi
if head_tree="$(rev_parse --verify -q "HEAD:server")"; then
    :
else
    status=$?
    refuse_operational_rev_parse "$status"
    echo "tree: HEAD has no server tree"
    exit 0
fi
if tag_tree="$(rev_parse --verify -q "$tag^{commit}:server")"; then
    :
else
    status=$?
    refuse_operational_rev_parse "$status"
    echo "tree: tag $tag has no server tree"
    exit 0
fi
if [ "$head_tree" = "$tag_tree" ]; then
    echo "release"
else
    echo "tree: server/ differs from $tag"
fi
