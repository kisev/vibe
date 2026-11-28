# Design

## Context

See `proposal.md`. The `/vibe/dev/` preview rebuilt `dev` content inside the main deploy and never went live; a rebuild-based preview cannot show dev content without a deploy anyway. The maintainer wants the dev channel readable without any build.

## Decisions

- **Link, don't rebuild.** The Development area is a list of links into the `dev` branch on GitHub — the unreleased changelog at its `blob/dev` URL, the OpenSpec changes that back the roadmap at `tree/dev`, the branch's recent commits. A GitHub link always shows the branch's current content; nothing on the site needs a rebuild for dev to be readable.
- **The dev updater manifest is served, not linked from the branch.** The manifest is generated at deploy time from the newest complete dev release (`scripts/dev_manifest.py`) and never committed to `dev`, so a `blob/dev` link would 404. The Development area links its served address, `/vibe/updater/dev.json`.
- **One bundle, one deploy.** The second checkout, second Vite build, assemble script, hash router, dev banner and dev-specific link rewriting are deleted; the deploy publishes one site built from `main`, from `main`, and the guard job fails any ref other than `main` instead of reporting a skipped deploy as success.
- **The dev-build workflow refreshes the manifest through a dispatch on `main`.** After each dev build, the workflow dispatches the website deploy on `main`; the rebuild regenerates only the served manifest, so the release site content never comes from `dev`.
