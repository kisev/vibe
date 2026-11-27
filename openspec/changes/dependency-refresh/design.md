# Design

## Context

The repository pins Rust, Node, Python and tool versions in several places and
vendors prebuilt ffmpeg binaries. The existing `deps:check`, `deps:update` and
`deps:update:major` tasks cover parts of that surface, but the requested refresh
is a one-time move to the latest stable line, including majors, before the Rust
engine change.

## Goals / Non-Goals

**Goals:**

- Every dependency moves to the newest stable release in one pass.
- No beta, RC, nightly or prerelease pin enters the tree.
- The repository still passes its full local and CI gates after the move.

**Non-Goals:**

- Changing dependency policy, Renovate cadence or the release model.
- Rewriting code for features unrelated to the upgrades.
- Updating model artifacts; those belong to the engine change.

## Decisions

- **One refresh, majors included.** Splitting majors creates intermediate
  states that the engine change would have to rebase over. The upgrade is one
  reviewable step with the complete diff.
- **Stable only.** A version is accepted only when the registry marks it as the
  latest stable release; `cargo outdated` may show prereleases that are
  deliberately skipped.
- **Per-ecosystem order.** Rust workspaces first, then pnpm, then uv, then the
  mise/toolchain pins, then Actions, then ffmpeg/yt-dlp. Each group is built
  and tested before the next, but all land in one commit.
- **ffmpeg sources.** 9.1 from evermeet for macOS Intel, osxexperts for macOS
  arm, gyan for Windows, and a reproducible Linux build bundled with the app.
  Every archive keeps a SHA-256 pin.
- **yt-dlp.** Update the offline fallback to the current stable tag; the
  runtime latest-release check stays.
- **No new policy.** Renovate and the check/update tasks keep their current
  semantics; the refresh only moves the pins.

## Risks / Trade-offs

- [A major upgrade breaks the build or behavior] → build and run the full
  `task verify` plus the five-platform CI after each ecosystem group; fix in
  the same commit.
- [A "latest" tag is actually a prerelease] → explicitly select the newest
  stable version from the registry, not the moving tag.
- [ffmpeg 9.1 changes CLI behavior used by the audio path] → run the audio
  fixtures and the desktop E2E suite, and pin the exact builds.
- [macOS Intel has no vendor 9.1 build on osxexperts] → use evermeet, which
  publishes 9.1 for Intel, and verify its signature/digest.

## Migration Plan

1. Land this refresh first, green on `task verify` and CI.
1. Start the engine change from the refreshed tree.
1. Rollback is the revert of this single commit; no data or schema migration is
   involved.

## Open Questions

None.
