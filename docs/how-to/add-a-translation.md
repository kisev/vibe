# Add a translation

Catalogs live under `i18n/`:

```text
i18n/desktop/{locale}.json     desktop UI strings
i18n/website/{locale}.json     website strings
i18n/changelog/{version}.md    release notes, one page per version
i18n/docs/{locale}/{category}/{slug}.md   user-facing docs pages served on /docs
```

Use a [BCP 47 locale code](https://gist.github.com/thewh1teagle/c8877e5c4c5e2780754ddd065ae2592e), such as `pt-BR`.

## Add a locale

1. Copy `i18n/desktop/en-US.json` and `i18n/website/en-US.json` to files named after the new locale.

1. Translate the values and keep the keys unchanged.

1. Add the locale to `i18n/locales.json` and the relevant Inlang settings file (`desktop/project.inlang`, `website/project.inlang`).

1. Compile the message catalogs:

   ```console
   task i18n:generate
   ```

1. Check coverage:

   ```console
   task i18n:audit
   ```

You can translate the desktop app, the website, or both. Missing translations fall back to English.

## Translate content pages

Changelog entries and docs pages carry a `source` hash of the English file they were made from. After translating a page, restamp the hashes so the audit can tell a stale translation from a current one:

```console
task i18n:stamp
```

The content audit (`scripts/check_i18n.py`) fails when a translated page is not one of the pages the site shows. A missing translation, or one whose source hash no longer matches, is a warning: the page falls back to English whole, with no paragraph-level mixing.

## Content policy

Three rules apply to every translated page; the content audit enforces them.

1. **Product labels stay as the app shows them.** Update-channel names are `Release`, `Beta` and `Dev` in every locale — the desktop client hardcodes those labels. Translate the sentence around them, not the label. A generic word for a release event stays translated; only the channel name is a label.
1. **Links use the site's slug form or the repository.** The site serves every docs page through one hash-routed page, so a relative path like `../reference/meeting-browser.md` resolves against the site root and 404s. A translated page links to another docs page with `/vibe/docs#meeting-browser-reference`, or to an absolute repository address such as `https://github.com/kisev/vibe/blob/main/docs/how-to/publish-a-release.md` for a maintainer-only document. Never a relative path — not even to a page the translated set carries.
1. **Interface wording comes from the catalog.** Where a page quotes a label the app shows, use the value in `i18n/desktop/<locale>.json`; the device placeholder is the catalog's `noRecord`. Do not invent a shorter variant of a label the reader sees in the app.

The audit fails on any relative link (the site cannot resolve it), on a repository `blob/main` address whose file is missing from the tree, on a missing `Release`/`Beta`/`Dev` label on an update-channel page, and on a `noRecord` placeholder that differs from the catalog.

For a bulk pass across locales, the `translate` project skill runs the catalogs and content through parallel agents and then runs the audit.
