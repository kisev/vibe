#!/usr/bin/env python3
"""Print the effective release version from desktop/src-tauri/tauri.conf.json.

After `task release:set-version` applied the workflow's override, the file
holds the version every later step of release.yml must agree on: the tag
tauri-action creates, the server's VIBE_SERVER_VERSION and the release the
server assets upload to. Reading it once, after the override, is what keeps a
candidate (`X.Y.Z-rc.N`) and a release on the same path.

Appends `version=<v>` to $GITHUB_OUTPUT when it is set, and always prints it.
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

TAURI_CONFIG = Path("desktop/src-tauri/tauri.conf.json")


def main() -> int:
    try:
        version = json.loads(TAURI_CONFIG.read_text(encoding="utf-8"))["version"]
    except (OSError, json.JSONDecodeError, KeyError, TypeError) as error:
        raise SystemExit(f"could not read a version from {TAURI_CONFIG}: {error}") from error
    if not isinstance(version, str) or not version.strip() or "\n" in version or "\r" in version:
        raise SystemExit(
            f"{TAURI_CONFIG} version must be a nonempty single-line string"
        )
    # Normalised, not just validated: the raw value would carry stray spaces
    # into the tag, VIBE_SERVER_VERSION and the release name via the output.
    version = version.strip()
    print(version)
    output = os.environ.get("GITHUB_OUTPUT")
    if output:
        with open(output, "a", encoding="utf-8") as handle:
            handle.write(f"version={version}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
