# Tasks

- [x] 1.1 `server-test.yml`: the Apple-silicon cell asks for `macos-15` instead of the retired `macos-14`
- [x] 1.2 `server-release.yml`: both Apple binaries name an explicit target and are checked against `matrix.arch`; the Apple-silicon one is cross-compiled on `macos-15-intel`, because `macos-latest` and `macos-15` went unacquired for a day
- [x] 1.3 The macOS ffmpeg archives are mirrored in the prerelease `ffmpeg-macos` and pinned there in `scripts/package_server_release.sh` (overridable through `VIBE_FFMPEG_MIRROR`), `scripts/ci/fetch_ffmpeg.py` and `dev-build.yml`: osxexperts.net removed the pinned 9.0.2 build and rate-limits downloads
- [ ] 1.4 Settle the Apple-silicon jobs of every other workflow (`release.yml`, `dev-build.yml`, `lint.yml`, `lint_rust.yml`, `test-release.yml`) in the one-release-per-version change: cross-compile on `macos-15-intel` where the binary is only built, keep `macos-15` where it must run
- [ ] 1.5 Run `server-test.yml` on the Apple-silicon binary of `server-v1.1.0` once GitHub allocates arm64 runners again. Waived by the maintainer on 2026-12-02: the build-time architecture check passed, the four other platforms transcribe, and no arm64 runner was available to run the binary; a defect found on Apple Silicon is fixed on report.
