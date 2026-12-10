---
name: release
description: Ship a Vibe release end to end — bump the version, PR and squash-merge, run release.yml unsigned, test the server assets, promote the prerelease, deploy the website. Use when the user asks to cut, ship or publish a release, or invokes /release.
---

# Release

Five steps. Each has a gate — do not start the next one until the gate is green.
Report the version, the run URLs and the gate results as you go; ask before
skipping a step.

Windows binaries ship unsigned, permanently: the fork has no code-signing
infrastructure (no Authenticode certificate, no SignPath approval) and never
passes `-f sign-windows=true`. Minisign protects the updater path; SmartScreen
warns once on first install and the release notes say so.

## 0. Preflight

```
git switch main && git pull --ff-only
git status --short          # must be empty
```

## 1. Bump and write the notes

Two files, one commit:

- `desktop/src-tauri/tauri.conf.json` → `"version"`.
- `i18n/changelog/<version>.md`. **release.yml fails without it.**

The server needs no release of its own: `release.yml` builds `vibe-server`
from the tagged revision in each platform's cell and uploads it to the app's
release, so a change under `server/` ships with the next app release. If
anything under `server/libs/` changed (`ggml-version`, `patches/`, `include/`)
or `scripts/ggml_libs.sh` did, bump `server/libs/revision` in the same commit
and publish the new bundle with `task libs:upload` on each platform it must
serve (~9 min per host) **before** the release; the upload refuses a release
that exists for another tree.

The notes are not written at release time — they accumulate in
`i18n/changelog/unreleased.md` (same frontmatter and `## New` / `## Improved` /
`## Fixed` sections, `- 🎯 **Term** — what changed` bullets) as user-visible
changes land, and the website renders that entry above every release. At release
time:

- Copy `unreleased.md` to `i18n/changelog/<version>.md`, set `version:` and
  `date:` in its frontmatter (the title was written as the entry grew;
  release.yml fails without the versioned file).
- Replace `unreleased.md` with a fresh skeleton so the next cycle starts empty.

If an entry is missing bullets, read what actually shipped —
`git log --oneline <previous tag>..main` and the PR bodies — and match the voice
of the last two entries: plain, concrete, user-visible. A refactor nobody can see
does not get a bullet.

Then translate it: invoke the `translate` skill, which fans one cheap subagent per
locale over the new file and stamps the hashes. Untranslated is not fatal — the
page falls back to English per entry — but the notes are the one page every user
opens on update day, so translate them unless the user says otherwise.

**Gate:** `uv run scripts/check_i18n.py` passes and `task check-types` is clean.

## 2. PR and squash merge

Commit title style: `Bump version to X, and <feature> (#PR)`.

```
git switch -c release/vX.Y.Z && git commit && git push -u origin HEAD
gh pr create --fill
```

**Gate:** `fmt` and `clippy` pass, then `gh pr merge <n> --squash --delete-branch`.
Repo-level auto-merge is **off** (`allow_auto_merge: false`), so `--auto` silently
does nothing — poll the checks and merge when they settle. Then `git switch main && git pull`.

## 3. Release

```
gh workflow run release.yml --ref main
```

~25 min. Each platform cell builds `vibe-server` beside the app, from the
tagged revision, and tauri-action creates the tag `vX.Y.Z` and a **prerelease**.
The prerelease body is assembled with `task release:notes` before the build, so
it already carries the website link line and the versioned English entry; step 4
rebuilds the same body instead of posting a link-only replacement. Leave both
signing inputs at their `false` defaults: there is no signing infrastructure to
reach, and a signing-enabled run would only fail or ship an unexpected config.
The Windows job produces an unsigned `vibe.exe`; that is the accepted permanent
state.

**Gate:** all 5 platform jobs green and the release lists the eight server
assets — five raw `vibe-server-*` binaries and three `-with-ffmpeg` bundles —
beside the app bundles. A single failed platform can be re-run with
`gh run rerun <id> --failed`; the re-run rebuilds and re-uploads both.

## 4. Test and promote

Test the server binaries on the five platforms before promoting:

```
gh workflow run server-test.yml -f tag=vX.Y.Z
```

Then rebuild the body and mark the release stable:

```
VERSION=<version> RELEASE_NOTES=/tmp/notes.md task release:notes
gh release edit vX.Y.Z --prerelease=false --latest --notes-file /tmp/notes.md
```

The body is the versioned English entry, so GitHub and the website never
disagree, under `Read this changelog in your language: https://kisev.github.io/vibe/changelog/<version>` — the same entry in the
reader's own language. Dev releases pick the body up from `unreleased.md`
automatically and link to `/changelog/dev` instead.

## 5. Deploy the website

```
gh workflow run website.yml --ref main
```

`website.yml` has no `release` trigger — the environment's branch policy leaves the
deploy job of a tag run skipped — so trigger it explicitly: the changelog page then
carries the new entry without waiting for the next push to `main`.

**Gate:** `website.yml` green, and `https://kisev.github.io/vibe/changelog/<version>`
serves the new entry.
