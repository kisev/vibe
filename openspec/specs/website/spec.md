# website Specification

## Purpose

How the public site is built, deployed and navigated: which refs may publish it, whose addresses and identity it publishes, what a release event does, whether the phone handoff is part of the artifact, how the dev channel is surfaced, and how every section is reached.

## Requirements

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

### Requirement: The phone handoff is optional

The site SHALL publish without `/phone/` when the release line (`main`) does not ship `handoff/`, and SHALL include it when it does. The rest of the site SHALL deploy whether or not the phone job runs.

#### Scenario: The release line has no handoff

- **WHEN** `main` does not contain `handoff/`
- **THEN** the phone job is skipped and the site is built and deployed without `/phone/`

#### Scenario: The release line ships the handoff

- **WHEN** `main` contains `handoff/`
- **THEN** the phone PWA is built and deployed with the site

### Requirement: The site carries no upstream support surfaces

The website SHALL NOT show donation dialogs, supporter walls, funding links or other references to the original project's support channel. The privacy policy SHALL describe the local-only behaviour.

#### Scenario: Browsing the site

- **WHEN** the user visits any page
- **THEN** no Ko-fi dialog, link or supporters section is reachable

#### Scenario: Reading the privacy policy

- **WHEN** the user opens the privacy page
- **THEN** it states that no telemetry is collected and nothing is transmitted automatically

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

### Requirement: The site publishes the fork's addresses

Every address the site publishes — its canonical URL and social metadata, its sitemap and robots file, its machine-readable summary, its repository and download links, its installer's release URLs and its structured data — SHALL name the fork. The addresses SHALL agree with each other. Upstream SHALL appear only where the fork credits it: the brief footer credit (which links to the full acknowledgments section) and the documentation that explains the upstream relationship.

#### Scenario: A visitor follows the repository link

- **WHEN** a visitor opens the repository link in the footer or the call to action
- **THEN** it opens the fork's repository

#### Scenario: A crawler reads the site's identity

- **WHEN** a crawler reads the canonical URL, `og:url` and the structured data
- **THEN** all three name the same fork address

#### Scenario: Someone installs from the installer

- **WHEN** the published installer fetches a package
- **THEN** it downloads the fork's release, not upstream's

#### Scenario: A future edit reintroduces upstream

- **WHEN** a site source or served asset mentions an upstream host outside the deliberate credits
- **THEN** the attribution test fails and names the file

### Requirement: The header carries the site's navigation

Every site section SHALL be reachable from the header at every viewport width: at phone width the header SHALL present its links through a collapsed menu rather than hiding them. The footer SHALL NOT repeat those links.

#### Scenario: A visitor on a phone

- **WHEN** a visitor opens any page at phone width
- **THEN** the header offers features, docs, changelog, roadmap, development and the download entry
- **AND** the footer repeats none of them

#### Scenario: A section is added

- **WHEN** a new site section is introduced
- **THEN** its link is added in the header's entry list only, and the footer needs no change
