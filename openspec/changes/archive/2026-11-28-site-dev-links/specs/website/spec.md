# Spec Delta

## REMOVED Requirements

### Requirement: The site publishes a dev twin from dev

**Reason**: GitHub skips the deploy job of a run on a `dev` ref — zero steps, no error, the run reads successful — even though the `github-pages` environment admits `dev`. The twin therefore only refreshed when `main` moved, and a preview that trails a release is not a preview. The maintainer asked for dev content to be visible without rebuilding the site.

**Migration**: The `/vibe/dev/` path, the second build and its hash router are removed; the dev channel is linked from the site instead (see the added requirement below). `main` remains the only deploy source.

## ADDED Requirements

### Requirement: The dev channel is linked, not rebuilt

The site SHALL expose the repository's dev channel as links to files in the `dev` branch on GitHub — the unreleased changelog, the OpenSpec changes that back the roadmap, and the branch's recent commits — plus the dev updater manifest at its served address, and SHALL NOT build, assemble or serve a second bundle for it. The links SHALL show the branch's current content without a site deploy.

#### Scenario: A visitor reads the unreleased notes

- **WHEN** a visitor follows the dev changelog entry
- **THEN** GitHub opens `dev`'s `i18n/changelog/unreleased.md` as it stands at that moment

#### Scenario: A dev change lands

- **WHEN** a change is pushed to `dev`
- **THEN** the linked page shows it without any site build or deploy

#### Scenario: A deploy runs

- **WHEN** the deploy workflow runs
- **THEN** it publishes content built from `main` only, and no `/vibe/dev/` path exists in the artifact

## MODIFIED Requirements

### Requirement: Only `main` deploys the public site

The Deploy Website workflow SHALL run for pushes to `main` that touch site inputs, for explicit manual dispatches, and for the dev-build workflow's automated dev-manifest refresh dispatch. It SHALL NOT run because of a release push or a `dev` push. A run on a ref other than `main` SHALL fail instead of reporting a skipped deploy as a success. The release site SHALL be built from `main` only — no dev preview is built or published by any deploy.

#### Scenario: A dev release is published

- **WHEN** a `dev.<n>` tag publishes a release
- **THEN** no Deploy Website run is created for that tag
- **AND** the site keeps serving the content deployed from `main`

#### Scenario: Site content lands on `main`

- **WHEN** a commit touching `website/**` or `i18n/**` is pushed to `main`
- **THEN** the site is built and deployed from that commit

#### Scenario: A dev push starts no deploy

- **WHEN** a commit touching site inputs is pushed to `dev`
- **THEN** no Deploy Website run is created for that push

#### Scenario: A dispatch on another ref fails

- **WHEN** the workflow is dispatched on a ref other than `main`
- **THEN** the guard job fails and no deploy is reported as successful

#### Scenario: Someone needs a deployment without a push

- **WHEN** the workflow is dispatched manually on `main`
- **THEN** it builds and deploys the release site from `main` only

#### Scenario: The dev-build workflow refreshes the dev manifest

- **WHEN** a dev build finishes and the dev-build workflow dispatches the Deploy Website workflow to refresh the dev channel manifest
- **THEN** the dispatch runs on `main` and the deploy updates only the served dev updater manifest
- **AND** no dev preview is built or published
