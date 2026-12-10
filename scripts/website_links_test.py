#!/usr/bin/env -S uv run
"""Tests for the release listing `scripts/website_links.py` writes.

    uv run scripts/website_links_test.py

An app release carries the server assets beside the bundles; the download page
must list the bundles only.
"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import website_links  # noqa: E402

# What one release carries: the desktop bundles, the updater's files, and the
# five raw server binaries with the three ffmpeg bundles.
ASSETS = [
    "latest.json",
    "vibe_1.1.0_aarch64.dmg",
    "vibe_1.1.0_x64.dmg",
    "vibe_aarch64.app.tar.gz",
    "vibe_aarch64.app.tar.gz.sig",
    "vibe_x64.app.tar.gz",
    "vibe_x64.app.tar.gz.sig",
    "vibe_1.1.0_amd64.deb",
    "vibe_1.1.0_amd64.deb.sig",
    "vibe_1.1.0_arm64.deb",
    "vibe_1.1.0_arm64.deb.sig",
    "vibe_1.1.0-1.x86_64.rpm",
    "vibe_1.1.0-1.aarch64.rpm",
    "vibe_1.1.0_x64-setup.exe",
    "vibe_1.1.0_x64-setup.exe.sig",
    "vibe-server-linux-amd64",
    "vibe-server-linux-arm64",
    "vibe-server-darwin-arm64",
    "vibe-server-darwin-amd64",
    "vibe-server-windows-amd64.exe",
    "vibe-server-darwin-arm64-with-ffmpeg.tar.gz",
    "vibe-server-darwin-amd64-with-ffmpeg.tar.gz",
    "vibe-server-windows-amd64-with-ffmpeg.zip",
]
LISTED = [
    "vibe_1.1.0_aarch64.dmg",
    "vibe_1.1.0_x64.dmg",
    "vibe_1.1.0_amd64.deb",
    "vibe_1.1.0_arm64.deb",
    "vibe_1.1.0_x64-setup.exe",
]


def assets(names: list[str]) -> list[dict]:
    return [{"name": name, "browser_download_url": f"https://example.invalid/{name}"} for name in names]


class ReleaseListingTest(unittest.TestCase):
    def test_the_download_page_lists_the_bundles_only(self) -> None:
        kept = [asset["name"] for asset in website_links.filter_valid_assets(assets(ASSETS))]

        self.assertEqual(kept, LISTED)

    def test_a_dev_release_would_keep_its_bundles_and_drop_its_server(self) -> None:
        dev = assets(["vibe-server-linux-amd64", "latest.json", "vibe_1.1.0-dev.1.abc1234_amd64.deb", "vibe_aarch64.app.tar.gz"])

        self.assertEqual([asset["name"] for asset in website_links.filter_valid_assets(dev)], ["vibe_1.1.0-dev.1.abc1234_amd64.deb"])

    def test_mapped_assets_keep_platform_and_architecture(self) -> None:
        mapped = website_links.map_assets(assets(LISTED))
        by_name = {asset["name"]: (asset["platform"], asset["arch"]) for asset in mapped}

        self.assertEqual(by_name["vibe_1.1.0_aarch64.dmg"], ("MacOS", "darwin-aarch64"))
        self.assertEqual(by_name["vibe_1.1.0_x64.dmg"], ("MacOS", "darwin-x86_64"))
        self.assertEqual(by_name["vibe_1.1.0_x64-setup.exe"], ("Windows", "windows-x86_64"))


if __name__ == "__main__":
    unittest.main()
