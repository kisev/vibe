#!/usr/bin/env -S uv run
"""Offline tests for the pinned ffmpeg source mapping."""

from __future__ import annotations

import unittest
from unittest.mock import patch

from fetch_ffmpeg import PINS, TRIPLE_URLS, pin_for, url_for


class FetchFfmpegMappingTest(unittest.TestCase):
    def test_each_bundled_target_maps_to_a_pinned_archive(self) -> None:
        self.assertEqual(
            set(TRIPLE_URLS),
            {
                "x86_64-apple-darwin",
                "aarch64-apple-darwin",
                "x86_64-pc-windows-msvc",
            },
        )
        for url in TRIPLE_URLS.values():
            with self.subTest(url=url):
                self.assertEqual(pin_for(url), PINS[url])

    def test_unknown_target_has_no_implicit_source(self) -> None:
        self.assertNotIn("aarch64-pc-windows-msvc", TRIPLE_URLS)

    def test_explicit_matching_url_keeps_the_target_pin(self) -> None:
        for triple, url in TRIPLE_URLS.items():
            with self.subTest(triple=triple):
                self.assertEqual(url_for(triple, url), url)
                self.assertEqual(pin_for(url), PINS[url])

    def test_explicit_mismatching_url_is_rejected_for_a_known_target(self) -> None:
        with self.assertRaisesRegex(SystemExit, "FFMPEG_URL mismatch for x86_64-apple-darwin"):
            url_for(
                "x86_64-apple-darwin",
                "https://www.osxexperts.net/ffmpeg91arm.zip",
            )

    def test_unknown_target_requires_an_url_and_digest_pin(self) -> None:
        triple = "aarch64-pc-windows-msvc"
        url = "https://example.invalid/ffmpeg.zip"
        digest = "a" * 64

        with self.assertRaisesRegex(SystemExit, "no ffmpeg archive is configured"):
            url_for(triple)
        self.assertEqual(url_for(triple, url), url)
        with (
            patch.dict("os.environ", {}, clear=True),
            self.assertRaisesRegex(SystemExit, "no pinned digest"),
        ):
            pin_for(url)
        with patch.dict("os.environ", {"FFMPEG_SHA256": digest}, clear=True):
            self.assertEqual(pin_for(url), (url, digest, None))


if __name__ == "__main__":
    unittest.main()
