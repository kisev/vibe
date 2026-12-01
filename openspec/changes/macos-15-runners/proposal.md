# Proposal

## Why

GitHub retired the macOS 14 runner image on 2026-11-02: a job that asks for `macos-14` is cancelled before any runner picks it up, with "The configuration 'macos-14-arm64-us-default' is not supported". `server-test.yml` on `main` still asked for it, so its Apple-silicon cell could never run. On 2026-12-01 the `macos-latest` alias then went unacquired for nine runs in a row ("capacity constraints"), which left the re-cut `server-v1.1.0` release without its Apple-silicon assets.

## What Changes

- `server-test.yml` and `server-release.yml` name the `macos-15` image for their Apple-silicon cells instead of `macos-14` (retired) and `macos-latest` (an alias whose capacity could not be relied on during a release).
- Nothing about the server or the test changes: the cells build and test the same `aarch64-apple-darwin` target.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

None: the runner label is an implementation detail of the workflows that `server-release` and `dev-build` already describe.

## Impact

- `.github/workflows/server-test.yml` and `.github/workflows/server-release.yml` on `main` (hotfix commit `238ce8dd`).
- `dev` carries its own choice (`macos-latest`, commit `f0c5fdbf`), and every other Apple-silicon job in the repository (`dev-build.yml`, `release.yml`, `lint.yml`, `lint_rust.yml`, `test-release.yml`) still uses `macos-latest`; one label for all of them is settled in the one-release-per-version change.
