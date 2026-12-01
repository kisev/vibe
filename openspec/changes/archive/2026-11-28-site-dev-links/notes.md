# Notes

## 2026-12-01 — the workflow half landed on `main` as a hotfix

`website.yml` on `main` still built the `/vibe/dev/` twin, but it takes its
pipeline (taskfile, scripts) from `dev`, where this change had already removed
`website:build:dev` and `website:assemble`. Every deploy from `main` therefore
failed at "Build dev site" with `Task "website:build:dev" does not exist` and
never reached `deploy`; the release site could not publish the `1.1.0` updater
manifest.

Commit `124916ca` on `main` removes the three twin steps and uploads
`website/dist` directly — the same shape the workflow has on `dev`. Nothing else
of this change is on `main` yet: the Development area, the link rewriting and
the tests still arrive through the release pull request.
