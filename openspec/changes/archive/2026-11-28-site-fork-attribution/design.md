# Design

## Context

See `proposal.md`. Every address the site publishes is the fork's identity, not credit; upstream appears only where credit is deliberate. The main `website` spec already bans donation and funding surfaces, so the site's deliberate upstream credits are exactly two: the brief footer credit (linking to the acknowledgments section) and the documentation explaining the upstream relationship.

## Decisions

- **One source of fork identity in the app, one guarded set in the served assets.** The fork's URLs live as constants in `website/src/lib/site.ts` (site, repository) and the footer and the call to action consume them. The static files the deploy serves — `index.html` metadata, the sitemap, robots, `llm.txt`, the installer script and the structured data — carry the same addresses literally, because a static file cannot import a constant; the attribution test fails if any of them names upstream.
- **Upstream lives in exactly two constants.** The footer credit's upstream repository and author URLs are the only upstream addresses in `src/lib/site.ts`, and the deliberate set is enumerable: the test asserts that file carries exactly those two constants, and fails if any other site source or served asset mentions upstream.
- **The attribution test is the guard.** `website/tests/forkAttribution.test.ts` scans the site's sources and served assets for upstream host names — both the `thewh1teagle.github.io|com` hosts and `github.com/thewh1teagle` repository paths — and fails on any occurrence outside the deliberate set. It also checks that the canonical URL, `og:url` and the structured data name the same fork address. The committed docs mirror and the generated roadmap are skipped: one is a byte-committed mirror of upstream docs, the other is generated data whose entries name their own sources.
- **No new credit surfaces.** The site carries no donation link or funding surface (the main spec forbids them); crediting upstream happens through the footer credit and the acknowledgments section it links to, not through new site chrome.
