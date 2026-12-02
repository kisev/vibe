# Proposal

## Why

GitHub retired the macOS 14 runner image on 2026-11-02: a job that asks for `macos-14` is cancelled before any runner picks it up, with "The configuration 'macos-14-arm64-us-default' is not supported". `server-test.yml` on `main` still asked for it, so its Apple-silicon cell could never run. On 2026-12-01 the `macos-latest` alias then went unacquired for nine runs in a row ("capacity constraints"), which left the re-cut `server-v1.1.0` release without its Apple-silicon assets.

## What Changes

- `server-test.yml` names the `macos-15` image for its Apple-silicon cell instead of the retired `macos-14`.
- `server-release.yml` builds both Apple binaries with an explicit target and checks each against `matrix.arch`; the Apple-silicon one is cross-compiled on `macos-15-intel`, the same way `dev-build.yml` builds the Intel bundle on an arm64 runner. The `macos-latest` alias and the explicit `macos-15` both went unacquired for a day, and the scheduler cancels such a job after fifteen minutes.
- The macOS ffmpeg archives are mirrored in the prerelease `ffmpeg-macos` and pinned there: osxexperts.net removed the 9.0.2 Apple-silicon build the scripts had pinned (404) and rate-limits downloads (429). The Intel archive is byte-for-byte the one pinned before; the Apple-silicon one is the vendor's 9.1 build, its inner digest equal to the vendor's published value.
- Nothing about the server or the test changes otherwise: the cells build and test the same targets.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None: the runner label is an implementation detail of the workflows that `server-release` and `dev-build` already describe.

## Impact

- `.github/workflows/server-test.yml`, `.github/workflows/server-release.yml`, `.github/workflows/dev-build.yml`, `scripts/ci/fetch_ffmpeg.py`, `scripts/package_server_release.sh` on `main` (hotfix commits `238ce8dd`, `a1534d58`, `0101a8a4`); the prerelease `ffmpeg-macos` on GitHub.
- `dev` carries its own choices (`macos-latest` in every Apple-silicon job, commit `f0c5fdbf`; the osxexperts.net pins), and every other Apple-silicon job in the repository (`dev-build.yml`, `release.yml`, `lint.yml`, `lint_rust.yml`, `test-release.yml`) still relies on an arm64 runner; one approach for all of them is settled in the one-release-per-version change.
