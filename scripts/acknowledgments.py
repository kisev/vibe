#!/usr/bin/env -S uv run
"""Write the site's acknowledgments data from the repository's dependency locks and model catalogs.

The acknowledgments page credits everything the app builds on: every crate the
workspaces resolve, every npm package the three JavaScript projects install,
every Python package the repository scripts need, and every model the model
catalog offers. The set comes from the committed locks and catalogs, so it
cannot drift behind the code without the page noticing.

    uv run scripts/acknowledgments.py    # write website/public/acknowledgments.json

A Cargo.lock carries no license, so crate licenses and repository links come
from `cargo metadata` (offline first, letting cargo fetch when the cache is
cold); npm and PyPI metadata come from their public registries. The site's
deploy build has no Rust toolchain, so the file is regenerated here and
committed rather than rebuilt at deploy time — `website/tests/acknowledgments.test.ts`
re-derives the exact set from the same locks and catalogs and fails when the
file is stale, the way `docs:models:check` pins the models page.

The lockfile rules and the model merge mirror what that test enforces:
workspace members (packages without a source) are this repository, not credits;
every other locked package is. The pnpm locks hold two YAML documents, the
package manager's own first and the project's second; the manager's `@pnpm/*`
entries are tooling, everything else in a `packages:` section is a dependency.
The model merge mirrors `desktop/src/lib/catalog.ts`: the handy layer wins and
a vibe entry whose files all exist in the handy layer is dropped.

A package the registries cannot describe fails the run by name, the way
`roadmap.py` refuses to publish a partial list.
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import httpx

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "website/public/acknowledgments.json"

CARGO_WORKSPACES = ["", "server", "handoff/probe", "handoff/wasm"]
PNPM_LOCKS = ["desktop/pnpm-lock.yaml", "website/pnpm-lock.yaml", "handoff/pwa/pnpm-lock.yaml"]
UV_LOCK = ROOT / "uv.lock"
HANDY_CATALOG = ROOT / "desktop/src/data/handy-catalog.json"
VIBE_CATALOG = ROOT / "desktop/src/data/catalog-vibe.json"

REGISTRY_WORKERS = 12


def fail(what: str, reason: str) -> None:
    raise SystemExit(f"acknowledgments: {what}: {reason}")


# --- upstream addresses ---


def repository_url(raw: Any) -> str | None:
    """A repository reference in any of the shapes registries accept, as https."""
    if not isinstance(raw, str):
        return None
    url = raw.strip()
    shorthand = re.match(r"^github:([^/]+)/(.+?)(?:\.git)?$", url)
    if shorthand:
        return f"https://github.com/{shorthand.group(1)}/{shorthand.group(2)}"
    scp = re.match(r"^git@([^:]+):(.+?)(?:\.git)?$", url)
    if scp:
        return f"https://{scp.group(1)}/{scp.group(2)}"
    url = re.sub(r"^git\+", "", url)
    url = re.sub(r"^git://", "https://", url)
    url = re.sub(r"^ssh://git@", "https://", url)
    url = re.sub(r"\.git$", "", url)
    return url if re.match(r"^https?://", url) else None


# --- cargo ---


def https_url(raw: Any) -> str | None:
    """A homepage or repository a crate declares, upgraded to https."""
    if not isinstance(raw, str):
        return None
    url = raw.strip()
    return re.sub(r"^http://", "https://", url) if re.match(r"^https?://", url) else None


def cargo_entries() -> list[dict[str, str]]:
    """Every locked crate of the four workspaces that is not this repository's own."""
    seen: dict[tuple[str, str], dict[str, str]] = {}
    for workspace in CARGO_WORKSPACES:
        directory = ROOT / workspace
        result: subprocess.CompletedProcess[str] | None = None
        for offline in (True, False):
            result = subprocess.run(
                ["cargo", "metadata", "--format-version", "1"] + (["--offline"] if offline else []),
                check=False,
                cwd=directory,
                capture_output=True,
                text=True,
            )
            if result.returncode == 0:
                break
        if result is None or result.returncode != 0:
            assert result is not None
            fail(f"cargo metadata in {workspace or 'the root workspace'}", result.stderr.strip())
        for package in json.loads(result.stdout)["packages"]:
            if package.get("source") is None:
                continue  # a workspace member: this repository, not a credit
            key = (package["name"], package["version"])
            if key in seen:
                continue
            seen[key] = {
                "name": package["name"],
                "version": package["version"],
                "license": package.get("license") or "",
                "url": https_url(package.get("repository"))
                or https_url(package.get("homepage"))
                or f"https://crates.io/crates/{package['name']}",
            }
    return sorted(seen.values(), key=lambda entry: (entry["name"].lower(), entry["version"]))


# --- npm ---


def pnpm_keys(path: Path) -> set[tuple[str, str]]:
    """The (name, version) pairs a pnpm lock's `packages:` sections carry."""
    keys: set[tuple[str, str]] = set()
    for document in path.read_text(encoding="utf-8").split("\n---\n"):
        section = re.search(r"^packages:\s*$", document, re.MULTILINE)
        if not section:
            continue
        for line in document[section.end() :].split("\n"):
            if line and not line[0].isspace():
                break  # the next top-level section
            quoted = re.match(r"^  '([^']+)':\s*$", line)
            plain = re.match(r"^  ([^:\s']+):\s*$", line)
            key = (quoted or plain) and (quoted.group(1) if quoted else plain.group(1))
            if not key or key.startswith(("@pnpm/", "pnpm@")) or key == "pnpm":
                continue
            name, _, version = key.split("(")[0].rpartition("@")
            keys.add((name, version))
    return keys


def fetch_json(client: httpx.Client, url: str, what: str) -> dict:
    """One registry document, retried on the transient statuses, never guessed."""
    for attempt in range(3):
        try:
            response = client.get(url)
            if response.status_code == 200:
                return response.json()
            if response.status_code not in (429, 500, 502, 503, 504):
                fail(what, f"HTTP {response.status_code}")
        except httpx.HTTPError as error:
            if attempt == 2:
                fail(what, str(error))
        time.sleep(2 * (attempt + 1))
    fail(what, "still rate-limited after retries")


def npm_entries(client: httpx.Client) -> list[dict[str, str]]:
    pairs: set[tuple[str, str]] = set()
    for lock in PNPM_LOCKS:
        pairs |= pnpm_keys(ROOT / lock)

    def entry(pair: tuple[str, str]) -> dict[str, str]:
        name, version = pair
        metadata = fetch_json(client, f"https://registry.npmjs.org/{name}/{version}", f"npm {name}@{version}")
        repository = metadata.get("repository")
        raw_url = repository.get("url") if isinstance(repository, dict) else repository
        return {
            "name": name,
            "version": version,
            "license": metadata.get("license") or "",
            "url": repository_url(raw_url) or metadata.get("homepage") or f"https://www.npmjs.com/package/{name}",
        }

    with ThreadPoolExecutor(max_workers=REGISTRY_WORKERS) as pool:
        found = list(pool.map(entry, sorted(pairs)))
    return sorted(found, key=lambda item: (item["name"].lower(), item["version"]))


# --- python ---


def uv_pairs() -> set[tuple[str, str]]:
    """The registry-sourced packages of the repository's uv project."""
    pairs: set[tuple[str, str]] = set()
    for block in re.findall(r"\[\[package\]\]\n(.*?)(?=\n\[\[|\Z)", UV_LOCK.read_text(encoding="utf-8"), re.DOTALL):
        name = re.search(r'^name = "(.*?)"', block, re.MULTILINE)
        version = re.search(r'^version = "(.*?)"', block, re.MULTILINE)
        registry = re.search(r"^source = \{ registry = ", block, re.MULTILINE)
        if name and version and registry:
            pairs.add((name.group(1), version.group(1)))
    return pairs


def python_license(info: dict) -> str:
    """The license PyPI declares, preferring the PEP 639 expression over the classifiers."""
    declared = (info.get("license") or info.get("license_expression") or "").strip()
    if declared:
        return declared
    for classifier in info.get("classifiers") or []:
        match = re.match(r"^License :: (?:OSI Approved :: )?(.+?) License$", classifier)
        if match:
            return f"{match.group(1)} License"
    return ""


def python_entries(client: httpx.Client) -> list[dict[str, str]]:
    def entry(pair: tuple[str, str]) -> dict[str, str]:
        name, version = pair
        what = f"pypi {name}=={version}"
        document = fetch_json(client, f"https://pypi.org/pypi/{name}/{version}/json", what)
        info = document.get("info", {})
        urls = {key.lower(): value for key, value in (info.get("project_urls") or {}).items() if isinstance(value, str)}
        raw_url = next(
            (urls[key] for key in ("source", "source code", "repository", "homepage") if key in urls),
            info.get("home_page"),
        )
        return {
            "name": name,
            "version": version,
            "license": python_license(info),
            "url": repository_url(raw_url) or f"https://pypi.org/project/{name}/",
        }

    with ThreadPoolExecutor(max_workers=REGISTRY_WORKERS) as pool:
        found = list(pool.map(entry, sorted(uv_pairs())))
    return sorted(found, key=lambda item: (item["name"].lower(), item["version"]))


# --- models ---


def model_entries() -> list[dict[str, str]]:
    """Every model the merged catalog offers, whatever role the app downloads it for."""
    handy = json.loads(HANDY_CATALOG.read_text(encoding="utf-8"))
    vibe = json.loads(VIBE_CATALOG.read_text(encoding="utf-8"))

    def identity(model: dict, quant: str) -> str:
        file = model["files"].get(quant)
        suffix = file["filename"] if file else model["id"]
        return f"{model['repository']}@{model['revision']}/{suffix}"

    seen_files: set[str] = set()
    for model in handy["models"]:
        for quant in model["files"]:
            seen_files.add(identity(model, quant))
    merged = list(handy["models"])
    for model in vibe["models"]:
        novel = [
            quant
            for quant, file in model["files"].items()
            if f"{model['repository']}@{model['revision']}/{file['filename']}" not in seen_files
        ]
        if not novel:
            continue
        if len(novel) != len(model["files"]):
            print(f"acknowledgments: vibe model {model['id']} partially overlaps the handy layer; skipping", file=sys.stderr)
            continue
        for quant in model["files"]:
            seen_files.add(identity(model, quant))
        merged.append(model)

    entries = [
        {
            "id": model["id"],
            "name": model["name"],
            "license": model.get("license") or "",
            "url": f"https://huggingface.co/{model['repository']}",
        }
        for model in merged
    ]
    return sorted(entries, key=lambda entry: entry["name"].lower())


def render(data: dict[str, list[dict[str, str]]]) -> str:
    return json.dumps(data, indent=2, ensure_ascii=False) + "\n"


def main() -> None:
    data = {"cargo": cargo_entries()}
    with httpx.Client(
        headers={"User-Agent": "vibe-acknowledgments/1.0 (site build script)"},
        timeout=60,
        follow_redirects=True,
    ) as client:
        data["npm"] = npm_entries(client)
        data["python"] = python_entries(client)
    data["models"] = model_entries()

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(render(data), encoding="utf-8")
    counts = ", ".join(f"{len(data[section])} {section}" for section in data)
    print(f"acknowledgments: {counts} -> {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
