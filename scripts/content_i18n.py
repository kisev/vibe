"""Coverage, staleness and stamping for the translated Markdown content.

Two sets of files, both laid out the same way — English at the top, a
translation under a locale directory, carrying a `source` hash of the English
file it was made from:

    i18n/changelog/<version>.md       i18n/changelog/<locale>/<version>.md
    i18n/docs/en-US/<category>/<slug>.md
    i18n/docs/<locale>/<category>/<slug>.md

The newest RECENT releases plus the unreleased dev entry are worth translating;
anything older stays English and nobody is asked about it. Every docs page is
expected everywhere.

    uv run scripts/content_i18n.py          report coverage and staleness
    uv run scripts/content_i18n.py stamp    refresh every `source` hash

`stamp` is the step after translating: write the files, then stamp them, so a
later edit to the English original shows up as stale instead of silently
drifting. A release note carries the hash in its frontmatter, a docs page in an
HTML comment on the first line, which the site strips before rendering.
"""

import hashlib
import json
import re
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
CHANGELOG = ROOT / "i18n/changelog"
DOCS = ROOT / "i18n/docs"
# How many of the newest releases are expected in every website locale.
RECENT = 75
# The pages shown on /docs, expected in every website locale. Paths are relative
# to the locale directory, so a page's Diátaxis category is part of its identity.
DOC_PAGES = (
    ("tutorials", "install"),
    ("tutorials", "first-transcription"),
    ("how-to", "record-audio"),
    ("how-to", "transcribe-a-link"),
    ("how-to", "use-a-custom-model"),
    ("how-to", "transcribe-from-a-phone"),
    ("how-to", "summarize-transcripts"),
    ("how-to", "switch-update-channels"),
    ("how-to", "clean-install"),
    ("how-to", "use-the-meeting-browser"),
    ("reference", "models"),
    ("reference", "formats"),
    ("reference", "cli"),
    ("reference", "settings"),
    ("reference", "update-channels"),
    ("reference", "meeting-browser"),
    ("explanation", "privacy"),
    ("explanation", "engine"),
    ("explanation", "meeting-browser"),
    ("explanation", "update-channels-design"),
)
DOC_RELATIVE = tuple(f"{category}/{slug}.md" for category, slug in DOC_PAGES)
# A page whose site anchor differs from its filename stem. `meeting-browser`
# exists in both reference and explanation; the site gives the reference page
# the `-reference` anchor so both links stay unique.
DOC_SLUG_ALIASES = {"reference/meeting-browser.md": "meeting-browser-reference"}
DOC_STAMP = re.compile(r"^<!--\s*source:\s*([0-9a-f]+)\s*-->\n*")
# Update-channel names are product labels: the desktop client hardcodes them,
# so a translation must show them verbatim. These are the pages that name them.
CHANNEL_LABELS = ("Release", "Beta", "Dev")
CHANNEL_PAGES = (
    "reference/update-channels.md",
    "explanation/update-channels-design.md",
    "how-to/switch-update-channels.md",
)
LINK = re.compile(r"(?<!!)\[[^\]]*\]\(([^)\s]+)")
CHANNEL_BULLET = re.compile(r"^- (.+?) → `(?:stable|beta|dev)\.json`")


def website_locales() -> list[str]:
    registry = json.loads((ROOT / "i18n/locales.json").read_text())
    return [item["code"] for item in registry if item["website"] and item["code"] != "en-US"]


def version_key(version: str) -> tuple[int, ...]:
    # The unreleased entry is the dev line in progress — it sorts above every
    # released version and is never expected in a locale until a release cuts it.
    if version == "unreleased":
        return (10**9,)
    return tuple(int(part) for part in version.split("."))


def english_releases() -> list[Path]:
    """Every English entry, newest first."""
    return sorted(CHANGELOG.glob("*.md"), key=lambda path: version_key(path.stem), reverse=True)


def source_hash(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()[:12]


def frontmatter(path: Path) -> dict[str, str]:
    match = re.match(r"^---\n(.*?)\n---\n", path.read_text(), re.DOTALL)
    if not match:
        return {}
    meta = {}
    for line in match.group(1).split("\n"):
        key, sep, value = line.partition(":")
        if sep:
            meta[key.strip()] = value.strip().strip('"')
    return meta


def expected_changelog() -> dict[str, Path]:
    """The entries every website locale is expected to carry: the dev line plus the newest releases."""
    releases = english_releases()
    unreleased = [path for path in releases if path.stem == "unreleased"]
    recent = [path for path in releases if path.stem != "unreleased"][:RECENT]
    return {path.stem: path for path in [*unreleased, *recent]}


def changelog_audit() -> tuple[list[str], list[str]]:
    """Returns (issues, warnings). A missing translation is only ever a warning."""
    issues: list[str] = []
    warnings: list[str] = []
    expected = expected_changelog()
    released = {version: path for version, path in expected.items() if version != "unreleased"}

    for locale in website_locales():
        directory = CHANGELOG / locale
        translated = sorted(directory.glob("*.md")) if directory.is_dir() else []
        stale = []
        for path in translated:
            english = CHANGELOG / path.name
            if not english.exists():
                issues.append(f"changelog: {locale}/{path.name} translates a release that does not exist")
                continue
            meta = frontmatter(path)
            english_meta = frontmatter(english)
            if not meta.get("title"):
                issues.append(f"changelog: {locale}/{path.name} has no title in its frontmatter")
            for field in ("version", "date"):
                if meta.get(field) != english_meta.get(field):
                    issues.append(f"changelog: {locale}/{path.name} {field} does not match the English entry")
            if meta.get("source") != source_hash(english):
                stale.append(path.stem)
        missing = [version for version in expected if not (directory / f"{version}.md").exists()]
        missing_releases = [version for version in missing if version != "unreleased"]
        if "unreleased" in missing:
            warnings.append(f"changelog {locale}: unreleased.md is not translated, using fallback")
        if missing_releases:
            warnings.append(f"changelog {locale}: {len(released) - len(missing_releases)} of the {len(released)} newest releases translated, using fallback")
        if stale:
            warnings.append(f"changelog {locale}: {', '.join(sorted(stale, key=version_key))} translated from older English notes")
    return issues, warnings


def link_issues(locale: str, directory: Path, relative: str, text: str) -> list[str]:
    """Every link resolves: a site slug or the repository; relative links cannot resolve on the site."""
    issues: list[str] = []
    slugs = {Path(item).stem for item in DOC_RELATIVE} | set(DOC_SLUG_ALIASES.values())
    for match in LINK.finditer(text):
        target = match.group(1)
        line = text.count("\n", 0, match.start()) + 1
        if target.startswith("https://github.com/kisev/vibe/blob/"):
            # The site renders these as plain external links; a main-ref path must
            # exist in this tree, or the link is dead the day it ships. A fragment
            # (#section) or query (?plain=1) belongs to the page, not the path.
            ref, _, path = target.removeprefix("https://github.com/kisev/vibe/blob/").partition("/")
            path = path.partition("#")[0].partition("?")[0]
            if ref == "main" and path and not (ROOT / path).exists():
                issues.append(f"docs: {locale}/{relative}:{line} links to a file missing from the repository: {target}")
            continue
        if target.startswith(("http://", "https://", "mailto:", "#")):
            continue
        if target.startswith("/vibe/docs"):
            slug = target.partition("#")[2]
            if slug and slug not in slugs:
                issues.append(f"docs: {locale}/{relative}:{line} links to a missing docs page: {target}")
            continue
        if target.startswith("/"):
            continue
        # A relative .md target resolves on GitHub, but the site serves every docs
        # page through one hash-routed page, so the browser resolves the relative
        # link against the site root and lands on a 404.
        issues.append(
            f"docs: {locale}/{relative}:{line} uses a relative link the site cannot resolve: {target} "
            "(use /vibe/docs#slug for a docs page, or the repository address for a document that exists only in English)"
        )
    return issues


def channel_issues(locale: str, directory: Path) -> list[str]:
    """The update-channel pages show the app's labels, not translated prose."""
    issues: list[str] = []
    for relative in CHANNEL_PAGES:
        path = directory / relative
        if not path.exists():
            continue
        text = path.read_text()
        if relative == "explanation/update-channels-design.md":
            labels = [match.group(1) for line in text.splitlines() if (match := CHANNEL_BULLET.match(line))]
        else:
            labels = []
            in_body = False
            for line in text.splitlines():
                if not line.startswith("|"):
                    in_body = False
                    continue
                cells = [cell.strip() for cell in line.strip().strip("|").split("|")]
                if all(set(cell) <= set("-: ") for cell in cells):
                    in_body = True
                    continue
                if in_body and cells:
                    labels.append(cells[0])
        for label in labels:
            if label not in CHANNEL_LABELS:
                issues.append(f"docs: {locale}/{relative}: {label!r} is not a channel label (Release/Beta/Dev)")
        for label in CHANNEL_LABELS:
            if label not in text:
                issues.append(f"docs: {locale}/{relative} does not show the channel label {label}")
    return issues


def placeholder_issues(locale: str) -> list[str]:
    """A quoted device placeholder matches the desktop catalog's noRecord."""
    catalog = ROOT / "i18n/desktop" / f"{locale}.json"
    page = DOCS / locale / "how-to/record-audio.md"
    if not catalog.exists() or not page.exists():
        return []
    value = json.loads(catalog.read_text()).get("noRecord")
    if value and f"**{value}**" not in page.read_text():
        return [f"docs: {locale}/how-to/record-audio.md does not use the catalog's noRecord wording ({value})"]
    return []


def docs_audit() -> tuple[list[str], list[str]]:
    """Same contract as changelog_audit: only structural breakage is an issue."""
    issues: list[str] = []
    warnings: list[str] = []
    for relative in DOC_RELATIVE:
        if not (DOCS / "en-US" / relative).exists():
            issues.append(f"docs: i18n/docs/en-US/{relative} is missing")
    # The reverse check: an English page the site never shows is dead content the
    # reader cannot reach, and nothing else would notice it.
    for path in sorted((DOCS / "en-US").rglob("*.md")):
        relative = path.relative_to(DOCS / "en-US").as_posix()
        if relative not in DOC_RELATIVE:
            issues.append(f"docs: i18n/docs/en-US/{relative} is not a page the site shows")
            continue
        issues.extend(link_issues("en-US", DOCS / "en-US", relative, path.read_text()))
    issues.extend(channel_issues("en-US", DOCS / "en-US"))
    issues.extend(placeholder_issues("en-US"))

    for locale in website_locales():
        directory = DOCS / locale
        translated = sorted(path.relative_to(directory).as_posix() for path in directory.rglob("*.md")) if directory.is_dir() else []
        missing = [relative for relative in DOC_RELATIVE if relative not in translated]
        stale = []
        for relative in translated:
            if relative not in DOC_RELATIVE:
                issues.append(f"docs: {locale}/{relative} is not a page the site shows")
                continue
            english = DOCS / "en-US" / relative
            # A translation whose English original is gone is already an issue
            # above; hashing the missing file must not abort the audit.
            if not english.exists():
                issues.append(f"docs: {locale}/{relative} has no English original")
                continue
            text = (directory / relative).read_text()
            match = DOC_STAMP.match(text)
            if not match or match.group(1) != source_hash(english):
                stale.append(relative)
            issues.extend(link_issues(locale, directory, relative, text))
        issues.extend(channel_issues(locale, directory))
        issues.extend(placeholder_issues(locale))
        if missing:
            warnings.append(f"docs {locale}: {len(missing)} of the {len(DOC_RELATIVE)} pages not translated, using fallback")
        if stale:
            warnings.append(f"docs {locale}: {', '.join(sorted(stale))} translated from an older English page")
    return issues, warnings


def audit() -> tuple[list[str], list[str]]:
    changelog_issues, changelog_warnings = changelog_audit()
    docs_issues, docs_warnings = docs_audit()
    return changelog_issues + docs_issues, changelog_warnings + docs_warnings


def stamp(paths: tuple[str, ...] | None = None) -> int:
    """Refresh every `source` hash, or only the docs pages named in `paths`.

    A filtered run is how a change stamps what it actually translated without
    blessing unrelated pages whose English source moved for another change.
    """
    stamped = 0
    for locale in website_locales():
        for path in sorted((CHANGELOG / locale).glob("*.md")) if (CHANGELOG / locale).is_dir() and paths is None else []:
            english = CHANGELOG / path.name
            if not english.exists():
                continue
            text = path.read_text()
            match = re.match(r"^---\n(.*?)\n---\n", text, re.DOTALL)
            if not match:
                print(f"  skipped {locale}/{path.name}: no frontmatter")
                continue
            body = match.group(1)
            line = f"source: {source_hash(english)}"
            body = re.sub(r"^source:.*$", line, body, flags=re.MULTILINE) if re.search(r"^source:", body, re.MULTILINE) else f"{body}\n{line}"
            updated = f"---\n{body}\n---\n" + text[match.end() :]
            if updated != text:
                path.write_text(updated)
                stamped += 1
    for locale in website_locales():
        for path in sorted((DOCS / locale).rglob("*.md")) if (DOCS / locale).is_dir() else []:
            relative = path.relative_to(DOCS / locale).as_posix()
            if paths is not None and relative not in paths:
                continue
            english = DOCS / "en-US" / relative
            if not english.exists():
                continue
            text = path.read_text()
            updated = f"<!-- source: {source_hash(english)} -->\n\n{DOC_STAMP.sub('', text).lstrip()}"
            if updated != text:
                path.write_text(updated)
                stamped += 1
    return stamped


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "stamp":
        print(f"stamped {stamp(tuple(sys.argv[2:]) or None)} translated files")
        raise SystemExit(0)
    issues, warnings = audit()
    for warning in warnings:
        print(warning)
    if issues:
        print(f"\ncontent i18n failed with {len(issues)} issue(s):\n")
        print("\n".join(issues))
        raise SystemExit(1)
    print("content i18n passed" if not warnings else "\ncontent i18n passed with fallback warnings")
