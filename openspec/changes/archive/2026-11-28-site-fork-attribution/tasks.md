# Tasks

- [x] 1. Point the footer and call-to-action repository links at `github.com/kisev/vibe`.
- [x] 2. Point `index.html`'s canonical URL, `og:url`, social images and author link at the fork's domain and account.
- [x] 3. Update `sitemap.xml`, `robots.txt`, `llm.txt`, `structured-data.jsonld` and `linux_install_options.json` to the fork's addresses, so they agree with the canonical URL.
- [x] 4. Point `installer.sh`'s RPM and DEB downloads at the fork's releases and update the URL in its header comment.
- [x] 5. Add `website/tests/forkAttribution.test.ts`: scans `website/src`, `website/public` and the entry page for the upstream host names, skipping the docs mirror and the generated roadmap, and fails with the offending files.
- [x] 6. Drop the upstream account from the site's untranslatable-brand allowlist, where it was only there to let upstream copy pass.
- [x] 7. `pnpm --dir website exec vitest run` green (the attribution test included) and `tsc --noEmit` clean.
- [x] 8. Extend `website/tests/forkAttribution.test.ts` so the enforced allowlist covers the full deliberate set including upstream repository paths: the audit found its regex matches only `thewh1teagle.github.io|com` hosts, not `github.com/thewh1teagle` links, so the footer credit is currently outside what the test sees. Done: the upstream pattern now also matches `github.com/thewh1teagle` repository paths, and the deliberate set is named explicitly — `src/lib/site.ts`, the one constant per surface that carries the footer credit's upstream links; the docs mirror and the generated roadmap stay skipped as before, and the test fails naming any other file that reintroduces upstream. Verification also asserts that file carries exactly the two credit constants and that the canonical URL, `og:url` and the structured data's WebSite URL name the same fork address; `design.md` now states that the static served assets carry those addresses literally rather than importing the constants.
