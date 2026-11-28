# Tasks

Policy first; the pages are brought in line when this change is taken.

> Verification (2026-11-28): `task i18n:audit` and `uv run scripts/check_docs_pages.py` both pass;
> the channel labels, the translated `reference/meeting-browser.md` in all 15 locales, the
> absolute maintainer links and the `noRecord` placeholder match the delta. Only the sync-docs
> page count in task 6 was stale (another in-flight change adds a page); the note no longer
> pins the number.

- [x] 1. Rewrite the update-channels pages in the locales that translated the channel names (`cs-CZ`, `ja-JP`, `ko-KR`, `no-NO`, `pl-PL`, `zh-HK`, and any other found by a scan) so `Release`, `Beta` and `Dev` stand as labels.

  Fixed `ja-JP` (`リリース`/`ベータ`/`開発`), `ko-KR` (`릴리스`/`베타`), `no-NO` (`Utgivelse`), `pl-PL` (`Wydanie`), `zh-HK` (`正式版`) and the scan-found `ru-RU` (`Релиз`) in `reference/update-channels.md`, `explanation/update-channels-design.md` and `how-to/switch-update-channels.md`. `cs-CZ` already used the labels in all three pages and was left alone. Ordinary release-event words (`最新リリース`, `릴리스 빌드`, `siste utgivelse`, `najnowsze wydanie`, `последний выпуск`, `最新發行版本`, …) stay translated; only channel names are labels.

- [x] 2. Add `reference/meeting-browser.md` to the translated set: copy the English page into `i18n/docs/en-US/`, translate it for every docs locale, and stamp.

  Copied `docs/reference/meeting-browser.md` to `i18n/docs/en-US/reference/meeting-browser.md`, added the page to `DOC_PAGES` in `scripts/content_i18n.py` and to `pageOrder` in `website/src/lib/docs.ts`, translated it into all 14 website locales, and stamped it. Every translation keeps the source's 6 headings, 18 table rows, 3 bullets, 17 code spans and 2 link targets. The existing explanation page already owns the `#meeting-browser` anchor, so the site entry names its file explicitly (`slug: 'meeting-browser-reference', file: 'meeting-browser'`) and `check_docs_pages.py` compares filenames; both pages keep their required paths and the anchors stay unique.

- [x] 3. In the English `reference/update-channels.md`, correct the `../explanation/update-channels.md` link to `update-channels-design.md`; in `explanation/meeting-browser.md` keep the reference link now that the target exists.

  `i18n/docs/en-US/reference/update-channels.md` now points at `../explanation/update-channels-design.md`; `i18n/docs/en-US/explanation/meeting-browser.md` keeps `../reference/meeting-browser.md`, which now exists in the translated set.

- [x] 4. In translated pages, replace relative links to maintainer-only documents (`publish-a-release`, `cut-a-dev-build`) with absolute repository addresses.

  All 14 translated `reference/update-channels.md` pages now link to `https://github.com/kisev/vibe/blob/main/docs/how-to/publish-a-release.md` and `.../cut-a-dev-build.md`. The same repair was applied to the English `i18n/docs/en-US` page, so the served English page does not inherit the dead links.

- [x] 5. Align the `record-audio` pages' device placeholder with the catalog's `noRecord` wording in every locale.

  `zh-HK` was the only mismatch (`無` vs the catalog's `無記錄`) and is fixed. The other 13 locales already matched their `i18n/desktop/<locale>.json` value; the audit now enforces `**<noRecord>**` on every page.

- [x] 6. `i18n:sync-docs`, then `stamp`, then `check_i18n.py` — the audit passes and no translated page links to a missing file.

  Added `task i18n:sync-docs` (the page-list check; it rewrites nothing) and it reports the page count followed by `site and audit agree` (19 pages when this change landed; the count moves as later changes add pages). Stamped the four touched page names with the filtered `content_i18n.py stamp <page>` form, deliberately not a global stamp: `reference/models.md` and `reference/settings.md` are stale from another in-flight change and blessing them would hide that. `task i18n:audit` exits 0; its remaining warnings are that pre-existing stale pair and the desktop catalog's missing keys. Link, channel-label and `noRecord` checks are now part of the audit, with unit tests in `scripts/content_i18n_test.py`.
