#!/usr/bin/env bash
# Check release completeness, naming/version metadata, and bundle contents.
set -euo pipefail

tag="${TAG:?TAG is required}"
: "${GH_TOKEN:?GH_TOKEN is required}"
github_env="${GITHUB_ENV:?GITHUB_ENV is required}"
release_name="$(gh release view "$tag" --json name --jq '.name')"
asset_names="$(gh release view "$tag" --json assets --jq '.assets[].name')"

required=(
    "$(bash scripts/ci/server_asset_name.sh aarch64-apple-darwin)"
    "$(bash scripts/ci/server_asset_name.sh x86_64-apple-darwin)"
    "$(bash scripts/ci/server_asset_name.sh x86_64-unknown-linux-gnu)"
    "$(bash scripts/ci/server_asset_name.sh aarch64-unknown-linux-gnu)"
    "$(bash scripts/ci/server_asset_name.sh x86_64-pc-windows-msvc).exe"
)
bundles=()
if [[ "$tag" != dev.* ]]; then
    bundles=(
        "$(bash scripts/ci/server_asset_name.sh aarch64-apple-darwin)-with-ffmpeg.tar.gz"
        "$(bash scripts/ci/server_asset_name.sh x86_64-apple-darwin)-with-ffmpeg.tar.gz"
        "$(bash scripts/ci/server_asset_name.sh x86_64-pc-windows-msvc)-with-ffmpeg.zip"
    )
fi

for asset in "${required[@]}" ${bundles[@]+"${bundles[@]}"}; do
    if ! grep -Fxq -- "$asset" <<<"$asset_names"; then
        echo "release $tag is missing required asset: $asset" >&2
        exit 1
    fi
done

if [[ "$tag" == dev.* ]]; then
    if [[ ! "$release_name" =~ ^Dev\ build\ (.+)-dev\.([0-9]+)\.([0-9a-f]{7})$ ]]; then
        echo "unexpected dev release name: $release_name" >&2
        exit 1
    fi
    if [[ "${BASH_REMATCH[2]}" != "${tag#dev.}" ]]; then
        echo "dev release name sequence does not match tag $tag: $release_name" >&2
        exit 1
    fi
    expected_version="${BASH_REMATCH[1]}-dev.${BASH_REMATCH[2]}.${BASH_REMATCH[3]}"
else
    if [[ "$tag" != v* || -z "${tag#v}" ]]; then
        echo "release tag must be v-prefixed: $tag" >&2
        exit 1
    fi
    expected_version="${tag#v}"
    if [[ "$release_name" != "v$expected_version" ]]; then
        echo "release name does not match tag $tag" >&2
        exit 1
    fi
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
# The bundle inspection is platform-independent, so callers that run it in
# every matrix cell set CHECK_BUNDLES=0 and keep only the name and version
# resolution (the per-cell download of the bundles is then done once
# elsewhere). Only 0 and 1 are answers: anything else is a caller's typo, and
# letting it fall through would silently skip the strongest check here.
bundle_check="${CHECK_BUNDLES:-1}"
case "$bundle_check" in
0 | 1) ;;
*)
    echo "CHECK_BUNDLES must be 0 or 1, not '$bundle_check'" >&2
    exit 1
    ;;
esac
if [[ "$tag" != dev.* ]] && [[ "$bundle_check" == "1" ]]; then
    python="$(command -v python3 || command -v python || true)"
    [ -n "$python" ] || {
        echo "Python is required to inspect release bundles" >&2
        exit 1
    }
    # A bundle's server must be the same bytes as its release's raw asset:
    # publish_server.sh stages both from one sidecar. A byte comparison is
    # stronger than searching for the version inside the binary and does not
    # depend on how the linker packs string literals next to each other.
    for mac_triple in aarch64-apple-darwin x86_64-apple-darwin; do
        mac_archive="$(bash scripts/ci/server_asset_name.sh "$mac_triple")-with-ffmpeg.tar.gz"
        raw_asset="$(bash scripts/ci/server_asset_name.sh "$mac_triple")"
        gh release download "$tag" --pattern "$raw_asset" --dir "$tmp" --clobber
        gh release download "$tag" --pattern "$mac_archive" --dir "$tmp" --clobber
        mkdir "$tmp/mac"
        "$python" - "$tmp/$mac_archive" "$tmp/mac" <<'PY'
import pathlib
import shutil
import sys
import tarfile

archive_path = pathlib.Path(sys.argv[1])
destination = pathlib.Path(sys.argv[2])
with tarfile.open(archive_path, "r:gz") as archive:
    members = {}
    for member in archive.getmembers():
        name = member.name[2:] if member.name.startswith("./") else member.name
        if name in ("vibe-server", "ffmpeg") and member.isfile():
            members[name] = member
    for name in ("vibe-server", "ffmpeg"):
        member = members.get(name)
        if member is None or member.size <= 0:
            raise SystemExit(
                f"{archive_path.name} must contain a nonempty {name} member"
            )
        source = archive.extractfile(member)
        if source is None:
            raise SystemExit(f"could not read {name} from {archive_path.name}")
        with source, (destination / name).open("wb") as target:
            shutil.copyfileobj(source, target)
PY
        mac_server="$tmp/mac/vibe-server"
        mac_ffmpeg="$tmp/mac/ffmpeg"
        [ -s "$mac_server" ] && [ -s "$mac_ffmpeg" ] || {
            echo "$mac_archive must contain nonempty vibe-server and ffmpeg members" >&2
            exit 1
        }
        if ! cmp -s "$mac_server" "$tmp/$raw_asset"; then
            echo "$mac_archive server differs from the raw $raw_asset asset" >&2
            exit 1
        fi
        rm -rf "$tmp/mac"
    done

    windows_archive="$(bash scripts/ci/server_asset_name.sh x86_64-pc-windows-msvc)-with-ffmpeg.zip"
    windows_raw="$(bash scripts/ci/server_asset_name.sh x86_64-pc-windows-msvc).exe"
    gh release download "$tag" --pattern "$windows_raw" --dir "$tmp" --clobber
    gh release download "$tag" --pattern "$windows_archive" --dir "$tmp" --clobber
    mkdir "$tmp/win"
    "$python" - "$tmp/$windows_archive" "$tmp/win" <<'PY'
import pathlib
import shutil
import sys
import zipfile

archive = pathlib.Path(sys.argv[1])
destination = pathlib.Path(sys.argv[2])
with zipfile.ZipFile(archive) as bundle:
    members = {
        pathlib.PurePosixPath(info.filename).name: info
        for info in bundle.infolist()
        if not info.is_dir()
    }
    for name in ("vibe-server.exe", "ffmpeg.exe"):
        info = members.get(name)
        if info is None or info.file_size <= 0:
            raise SystemExit(
                f"{archive.name} must contain a nonempty {name} member"
            )
    with bundle.open(members["vibe-server.exe"]) as source, (
        destination / "vibe-server.exe"
    ).open("wb") as target:
        shutil.copyfileobj(source, target)
PY
    if ! cmp -s "$tmp/win/vibe-server.exe" "$tmp/$windows_raw"; then
        echo "$windows_archive server differs from the raw $windows_raw asset" >&2
        exit 1
    fi
fi

printf 'EXPECTED_SERVER_VERSION=%s\n' "$expected_version" >>"$github_env"
printf 'EXPECTED_SERVER_VERSION=%s\n' "$expected_version"
