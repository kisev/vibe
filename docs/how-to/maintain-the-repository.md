# Maintain the repository

Small repository chores that do not deserve their own page. Dependency updates live in [Update dependencies](update-dependencies.md); release work lives in [Publish a release](publish-a-release.md) and [Cut a dev build](cut-a-dev-build.md).

## Regenerate generated docs

The models table on the site is generated from the vendored catalog:

```console
task docs:models          # regenerate i18n/docs/en-US/reference/models.md
task docs:models:check    # fail when the generated page is stale
```

The model catalog itself is refreshed and checked with `task sync:catalog` and `task sync:catalog:check`.

The acknowledgments data is generated the same way, but locally and committed — the deploy job has no Rust toolchain, so crate licenses cannot be resolved at build time. After any dependency or catalog change, regenerate it before the website suite will pass:

```console
uv run scripts/acknowledgments.py   # rewrite website/public/acknowledgments.json
```

The website test re-derives the expected set from the same locks and catalogs, so a stale file fails `task website:test` the way a stale models page fails `docs:models:check`.

## Read the site and its development channel

The Pages deploy at <https://kisev.github.io> publishes one build from `main` at `/vibe/`, with path routing (`/vibe/roadmap`). The header carries every section — features, docs, changelog, roadmap and development — and collapses them into a menu at phone width. The footer holds only the licence, the repository, contact and the privacy policy; it repeats none of the section links.

The Development page links the `dev` branch's current content on GitHub: the unreleased changelog (`i18n/changelog/unreleased.md`), the active OpenSpec changes, the dev updater manifest and the branch's recent commits. Nothing about dev is built into the site, so a change pushed to `dev` is visible as soon as it lands. The updater manifest is the one generated file in that set: `scripts/dev_manifest.py` writes `updater/dev.json` at build time from the newest complete dev release, and the site serves it at `/vibe/updater/dev.json`.

A deploy starts from `main`: a push that touches the site, or a manual dispatch on `main`. A `dev` push deploys nothing, because GitHub skips the deploy job of a run on a ref the `github-pages` environment does not admit and still reports the run as successful; the workflow's guard job fails any ref other than `main` instead of reporting a skipped deploy as a success. There is no `/vibe/dev/` preview.

Build the site locally with `task website:build` (into `website/dist`).

## Clear GitHub Actions caches

```console
gh cache delete -a
```

## Compress website images

The site's screenshots and feature images live under `website/public/`. Compress them with `tinypng-go` and commit only the smaller files:

```console
pnpx tinypng-go website/public/*.png design/*.png
```

## Convert the privacy policy to PDF

```console
go install github.com/mandolyte/mdtopdf/cmd/md2pdf@latest
md2pdf -i website/public/privacy_policy.md -o website/public/privacy_policy.pdf
```

## Normalize a WAV fixture

The server fixtures are 16 kHz mono PCM. Convert a new recording to the same shape:

```console
ffmpeg -i file.wav -ar 16000 -ac 1 -c:a pcm_s16le normal.wav
```

## Speed up dev builds with cranelift

Useful on Windows, where debug builds are slow:

```console
rustup toolchain install nightly
rustup component add rustc-codegen-cranelift-preview --toolchain nightly
# Unix
CARGO_PROFILE_DEV_CODEGEN_BACKEND="cranelift" cargo +nightly build -Zcodegen-backend
# PowerShell
$env:CARGO_PROFILE_DEV_CODEGEN_BACKEND="cranelift" ; cargo +nightly build -Zcodegen-backend
```

## Sign a commit when the signing agent refuses

Commits and tags are signed with the SSH key `~/.ssh/personal` (`gpg.format=ssh`). The agent behind that key can be locked — a commit then stops with `error: Signing file … agent refused operation?` (or `Couldn't sign message`), after the hooks have already run.

```console
ssh-add ~/.ssh/personal          # unlock: asks for the key's passphrase once
ssh-add -l                       # confirm the key is listed
ssh-keygen -Y sign -f ~/.ssh/personal -n git /dev/null   # probe: writes a signature, no prompt if unlocked
```

With the key loaded the retry signs silently; if a confirmation window appears, approve it — it belongs to the commit, not to the editor. Do not commit with `-c commit.gpgsign=false`: an unsigned commit in a signed history is what the pre-push gate and the release flow are meant to prevent.

## Check out someone else's pull request

Pull requests are limited to a few collaborators, but a review sometimes needs a local checkout:

```console
gh pr checkout <url>
git push <fork-url>
```

## Run the task facade

`task --list` is the index of every facade task. [Tooling](../reference/tooling.md) lists the task groups and what each one covers.
