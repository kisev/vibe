#!/usr/bin/env -S uv run
"""Tests for `scripts/content_i18n.py`.

    uv run scripts/content_i18n_test.py
"""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

import content_i18n


def write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


ENGLISH = """---
version: unreleased
date: 2026-01-01
title: "Dev notes"
---

## New

- Something happened.
"""


class AuditTest(unittest.TestCase):
    """Runs the audit against a temporary tree instead of the repository."""

    def setUp(self) -> None:
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        self.root = root
        write(
            root / "i18n/locales.json",
            json.dumps(
                [
                    {"code": "en-US", "website": True},
                    {"code": "fr-FR", "website": True},
                    {"code": "ca-AD", "website": False},
                ]
            ),
        )
        self.changelog = root / "i18n/changelog"
        self.docs = root / "i18n/docs"
        write(self.changelog / "unreleased.md", ENGLISH)

        self.saved = (content_i18n.ROOT, content_i18n.CHANGELOG, content_i18n.DOCS, content_i18n.DOC_RELATIVE)
        content_i18n.ROOT = root
        content_i18n.CHANGELOG = self.changelog
        content_i18n.DOCS = self.docs
        # The docs tests set the page list they need; the changelog tests expect none.
        content_i18n.DOC_RELATIVE = ()
        self.addCleanup(self.restore)

    def restore(self) -> None:
        content_i18n.ROOT, content_i18n.CHANGELOG, content_i18n.DOCS, content_i18n.DOC_RELATIVE = self.saved

    def translated(self, source: str | None = None) -> Path:
        """The French dev entry, stamped with the English hash unless one is given."""
        stamp = source if source is not None else content_i18n.source_hash(self.changelog / "unreleased.md")
        path = self.changelog / "fr-FR/unreleased.md"
        write(
            path,
            f"""---
version: unreleased
date: 2026-01-01
title: "Notes de dev"
source: {stamp}
---

## New

- Quelque chose est arrivé.
""",
        )
        return path

    def test_a_locale_without_the_dev_entry_is_warned_about(self) -> None:
        issues, warnings = content_i18n.audit()

        self.assertEqual(issues, [])
        self.assertIn("changelog fr-FR: unreleased.md is not translated, using fallback", warnings)

    def test_a_current_translation_passes_the_audit(self) -> None:
        self.translated()

        issues, warnings = content_i18n.audit()

        self.assertEqual(issues, [])
        self.assertEqual(warnings, [])

    def test_a_translation_from_older_english_notes_is_warned_about(self) -> None:
        self.translated("000000000000")

        issues, warnings = content_i18n.audit()

        self.assertEqual(issues, [])
        self.assertIn("changelog fr-FR: unreleased translated from older English notes", warnings)

    def test_an_english_page_the_site_does_not_show_is_an_issue(self) -> None:
        content_i18n.DOC_RELATIVE = ("tutorials/install.md",)
        write(self.docs / "en-US/tutorials/install.md", "# Install\n")
        write(self.docs / "en-US/tutorials/retired.md", "# Retired\n")

        issues, _ = content_i18n.audit()

        self.assertIn("docs: i18n/docs/en-US/tutorials/retired.md is not a page the site shows", issues)

    def test_a_locale_without_a_docs_page_is_warned_about(self) -> None:
        content_i18n.DOC_RELATIVE = ("tutorials/install.md",)
        write(self.docs / "en-US/tutorials/install.md", "# Install\n")

        _, warnings = content_i18n.audit()

        self.assertIn("docs fr-FR: 1 of the 1 pages not translated, using fallback", warnings)

    def test_a_relative_link_is_rejected_because_the_site_cannot_resolve_it(self) -> None:
        content_i18n.DOC_RELATIVE = ("tutorials/install.md", "reference/meeting-browser.md")
        write(self.docs / "en-US/tutorials/install.md", "# Install\n")
        write(self.docs / "en-US/reference/meeting-browser.md", "# Meeting browser\n")
        write(self.docs / "fr-FR/reference/meeting-browser.md", "# Navigateur de réunion\n")
        path = self.docs / "fr-FR/tutorials/install.md"
        write(path, "# Installation\n\nVoir [la référence](../reference/meeting-browser.md).\n")

        issues, _ = content_i18n.audit()

        self.assertTrue(any("uses a relative link the site cannot resolve: ../reference/meeting-browser.md" in issue for issue in issues))

        write(path, "# Installation\n\nVoir [la référence](/vibe/docs#meeting-browser-reference).\n")

        issues, _ = content_i18n.audit()

        self.assertEqual([issue for issue in issues if "links to" in issue or "cannot resolve" in issue], [])

    def test_a_repository_address_is_allowed_for_an_english_only_document(self) -> None:
        content_i18n.DOC_RELATIVE = ("tutorials/install.md",)
        write(self.docs / "en-US/tutorials/install.md", "# Install\n")
        # The site renders the repository address as a plain link; a main-ref path
        # must exist in the tree, so the test root carries the file it points at.
        write(self.root / "docs/how-to/publish-a-release.md", "# Publish a release\n")
        write(
            self.docs / "fr-FR/tutorials/install.md",
            "# Installation\n\nVoir [le guide](https://github.com/kisev/vibe/blob/main/docs/how-to/publish-a-release.md).\n",
        )

        issues, _ = content_i18n.audit()

        self.assertEqual([issue for issue in issues if "links to" in issue], [])

        write(self.docs / "fr-FR/tutorials/install.md", "# Installation\n\nVoir [le guide](https://github.com/kisev/vibe/blob/main/docs/how-to/gone.md).\n")

        issues, _ = content_i18n.audit()

        self.assertTrue(any("links to a file missing from the repository: https://github.com/kisev/vibe/blob/main/docs/how-to/gone.md" in issue for issue in issues))

    def test_an_update_channel_page_shows_the_app_labels(self) -> None:
        write(
            self.docs / "fr-FR/reference/update-channels.md",
            "# Canaux\n\n| Canal | Fichier |\n| --- | --- |\n| Release | stable.json |\n| Beta | beta.json |\n| Dev | dev.json |\n",
        )

        issues, _ = content_i18n.audit()

        self.assertEqual([issue for issue in issues if "channel label" in issue], [])

        write(
            self.docs / "fr-FR/reference/update-channels.md",
            "# Canaux\n\n| Canal | Fichier |\n| --- | --- |\n| Version | stable.json |\n| Beta | beta.json |\n| Dev | dev.json |\n",
        )

        issues, _ = content_i18n.audit()

        self.assertTrue(any("'Version' is not a channel label" in issue for issue in issues))
        self.assertTrue(any("does not show the channel label Release" in issue for issue in issues))

    def test_the_device_placeholder_comes_from_the_catalog(self) -> None:
        content_i18n.DOC_RELATIVE = ("how-to/record-audio.md",)
        write(self.docs / "en-US/how-to/record-audio.md", "# Record\n\nChoose **None**.\n")
        write(self.root / "i18n/desktop/fr-FR.json", json.dumps({"noRecord": "Aucun"}))
        page = self.docs / "fr-FR/how-to/record-audio.md"
        write(page, "# Enregistrer\n\nChoisissez **Aucun**.\n")

        issues, _ = content_i18n.audit()

        self.assertEqual([issue for issue in issues if "noRecord" in issue], [])

        write(page, "# Enregistrer\n\nChoisissez **Aucune**.\n")

        issues, _ = content_i18n.audit()

        self.assertTrue(any("does not use the catalog's noRecord wording (Aucun)" in issue for issue in issues))

    def test_stamp_can_be_limited_to_the_pages_this_change_touched(self) -> None:
        content_i18n.DOC_RELATIVE = ("tutorials/install.md", "tutorials/first-transcription.md")
        write(self.docs / "en-US/tutorials/install.md", "# Install\n")
        write(self.docs / "en-US/tutorials/first-transcription.md", "# First transcription\n")
        install = self.docs / "fr-FR/tutorials/install.md"
        first = self.docs / "fr-FR/tutorials/first-transcription.md"
        write(install, "# Installation\n")
        write(first, "# Première transcription\n")

        stamped = content_i18n.stamp(("tutorials/install.md",))

        self.assertEqual(stamped, 1)
        self.assertTrue(install.read_text().startswith("<!-- source:"))
        self.assertFalse(first.read_text().startswith("<!-- source:"))


if __name__ == "__main__":
    unittest.main()
