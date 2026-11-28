# Tasks

- [x] 1. List the current navigation entries and where each lives (header vs footer) in `Nav.tsx` and `Footer.tsx`, and name the ones that exist in both.
  Done: the header carried features and roadmap (both `hidden … sm:flex`) plus the download button; the footer repeated features, roadmap, docs, changelog and home. Features and roadmap existed in both places; docs and changelog lived only in the footer; the download entry lived only in the header.
- [x] 2. Move every section link into the header, with a collapsed menu below the `sm` breakpoint that reaches all of them; keep the header's current look at desktop width.
  Done: `website/src/lib/nav.ts` holds the single section list; the header renders it inline at `sm` and above, and a `sm:hidden` trigger opens the same list (plus the download entry) below `sm`.
- [x] 3. Remove the duplicated section links from the footer, leaving language, licence, repository and contact.
  Done: the footer now holds the licence link, the repository, contact (issues) and the privacy policy; the language selector stays in the header.
- [x] 4. Tests: a phone-width render exposes every section from the header and none from the footer; the desktop render keeps its previous entries.
  Done: `Nav.test.tsx` covers the desktop list and the collapsed menu at every width; `Footer.test.tsx` proves no section link survives in the footer.
- [x] 5. `docs/how-to/maintain-the-repository.md` matches the new structure, and the synced `site-roadmap` requirement is checked against the code.
  Done: the doc names the header sections and the footer's remaining controls; the roadmap entry is in the shared header list and the collapsed menu, so it is reachable at every viewport. Verification also corrected the proposal's account of the pre-change split (the header carried `features`, `roadmap` and the download entry; the footer repeated those plus `docs`, `changelog` and home) and added the `development` section to the proposal's and the added requirement's section lists.
- [x] 6. `pnpm --dir website exec vitest run` and `pnpm --dir website exec tsc --noEmit` are green.
