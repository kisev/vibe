#!/usr/bin/env bash
# Build the Windows installer on the Windows host from this WSL checkout.
#
# The Windows side is where the app is used, and it already has the MSVC
# toolchain, pnpm and WebView2. Building there costs minutes; a dev tag costs a
# GitHub matrix run whose macOS cells are cancelled at random. This target
# publishes nothing: no tag, no release, no signature.
#
#     scripts/local_windows_build.sh [--verified] [--local-server]
#
# `--local-server` compiles vibe-server from the synced checkout instead of
# staging the released sidecar, so server changes are testable in an installer.
# The Windows build discovers CMake/Ninja from Visual Studio Build Tools and the
# LunarG Vulkan SDK when installed; without the SDK it builds a CPU-only server
# and warns.
#
# The checkout path comes from VIBE_WIN_CHECKOUT (default: <Windows home>\vibe-build),
# so nothing depends on a particular user name. The version is stamped
# 1.0.0-local.<YYYYMMDD>T<HHMM>.<sha>, which the updater refuses to move off;
# the time keeps two builds of the same commit apart in the UI.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

verified=false
local_server=false
for arg in "$@"; do
    case "$arg" in
    --verified) verified=true ;;
    --local-server) local_server=true ;;
    *)
        echo "unknown argument: $arg" >&2
        exit 1
        ;;
    esac
done

if ! command -v powershell.exe >/dev/null 2>&1 || ! command -v wslpath >/dev/null 2>&1; then
    echo "this target builds on the Windows host and must run inside WSL with Windows interop" >&2
    exit 1
fi

if [ "$verified" = true ]; then
    echo "==> task verify"
    task verify
fi

checkout_win="${VIBE_WIN_CHECKOUT:-}"
if [ -z "$checkout_win" ]; then
    # `wslpath -w "$HOME"` gives the WSL share, which is a UNC path: the Windows
    # toolchain refuses to run there (cargo and pnpm both fall back to C:\Windows).
    # The Windows profile is the honest default, and it is per-user, not hardcoded.
    # shellcheck disable=SC2016 # the expression must reach PowerShell, not bash
    profile="$(powershell.exe -NoProfile -Command '$env:USERPROFILE' | tr -d '\r')"
    checkout_win="${profile}\\vibe-build"
fi
if ! printf '%s' "$checkout_win" | grep -qiE '^[A-Za-z]:[\\/]'; then
    printf 'VIBE_WIN_CHECKOUT must be a Windows drive path (for example C:\\vibe-build); got: %s\n' "$checkout_win" >&2
    printf 'a UNC path such as \\\\wsl.localhost\\... cannot run the Windows toolchain\n' >&2
    exit 1
fi
checkout="$(wslpath -u "$checkout_win")"
echo "==> checkout: $checkout_win"

version="1.0.0-local.$(date +%Y%m%dT%H%M).$(git rev-parse --short HEAD)"
commit_hash="$(git rev-parse HEAD)"
echo "==> version: $version"

echo "==> sidecars for x86_64-pc-windows-msvc"
if [ "$local_server" = true ]; then
    VIBE_LOCAL_SERVER=1 bash scripts/setup_sidecars.sh x86_64-pc-windows-msvc
else
    bash scripts/setup_sidecars.sh x86_64-pc-windows-msvc
fi

echo "==> syncing the tree"
mkdir -p "$checkout"
# .git is left behind: the build reads the version from the override, and a full
# history copy is the slowest part of the sync.
rsync -a --delete \
    --exclude '.git' \
    --exclude 'node_modules' \
    --exclude 'target' \
    --exclude 'dist' \
    --exclude 'desktop/src/paraglide' \
    --exclude 'website/src/paraglide' \
    --exclude '__pycache__' \
    --exclude '.claude' \
    --exclude '.opencode' \
    "$ROOT/" "$checkout/"

# A Tauri config overlay is simpler to pass through PowerShell than a JSON string.
# Updater artifacts need the release signing key, which a local build must not use.
cat >"$checkout/desktop/local-build.json" <<JSON
{
  "version": "$version",
  "bundle": { "createUpdaterArtifacts": false }
}
JSON

# The checkout carries Linux ggml libraries from the sync; the Windows helper and
# the desktop crate link the Windows ones, so fetch this platform's archive into
# the checkout itself (the script resolves ROOT from its own path).
echo "==> ggml libraries for Windows"
TRIPLE=x86_64-pc-windows-msvc bash "$checkout/scripts/ci/ggml-libs.sh"

checkout_fwd="$(printf '%s' "$checkout_win" | sed 's|\\|/|g')"

# The server step is generated separately: the main script below is an unquoted
# here-doc (bash substitutes the paths), while this block must reach PowerShell
# with its own `$` variables intact.
server_block=""
if [ "$local_server" = true ]; then
    server_version="$(sed -n 's/^version = "\(.*\)"/\1/p' server/crates/vibe-server/Cargo.toml | head -1)"
    server_commit="$(git rev-parse HEAD)"
    server_block="$(
        cat <<'PS'
# The server is built from this checkout instead of the released sidecar.
$vsWhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
if (Test-Path $vsWhere) {
    $vsPath = & $vsWhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
    if ($vsPath) {
        $cmakeBin = Join-Path $vsPath 'Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin'
        if (Test-Path (Join-Path $cmakeBin 'cmake.exe')) {
            # Ninja rides in the sibling directory; both join the PATH together.
            $ninjaBin = Join-Path $vsPath 'Common7\IDE\CommonExtensions\Microsoft\CMake\Ninja'
            $env:PATH = "$cmakeBin;$ninjaBin;$env:PATH"
        }
    }
}
# A directory alone is not an SDK: the installer creates it before it finishes,
# and an interrupted install would otherwise turn into a Vulkan-on build that
# CMake cannot configure. Require the three files FindVulkan needs.
$vulkan = Get-ChildItem 'C:\VulkanSDK' -Directory -ErrorAction SilentlyContinue |
    Where-Object {
        (Test-Path (Join-Path $_.FullName 'Bin\glslc.exe')) -and
        (Test-Path (Join-Path $_.FullName 'Include\vulkan\vulkan.h')) -and
        (Test-Path (Join-Path $_.FullName 'Lib\vulkan-1.lib'))
    } |
    Sort-Object Name -Descending | Select-Object -First 1
$cmakeArgs = ''
if ($vulkan) {
    $env:VULKAN_SDK = $vulkan.FullName
    $env:PATH = "$($vulkan.FullName)\Bin;$env:PATH"
    $env:LIB = "$($vulkan.FullName)\Lib;$env:LIB"
    Write-Host "==> Vulkan SDK: $($vulkan.Name)"
} else {
    $cmakeArgs = '-DTRANSCRIBE_VULKAN=OFF'
    Write-Warning 'No complete Vulkan SDK under C:\VulkanSDK (need Bin\glslc.exe, Include\vulkan\vulkan.h, Lib\vulkan-1.lib); building the server CPU-only. Finish installing the LunarG Vulkan SDK for GPU support.'
}
$env:TRANSCRIBE_CMAKE_ARGS = $cmakeArgs
$env:VIBE_SERVER_VERSION = '__SERVER_VERSION__'
$env:VIBE_SERVER_COMMIT = '__SERVER_COMMIT__'
$serverPath = Join-Path $Checkout 'desktop\src-tauri\binaries\vibe-server-x86_64-pc-windows-msvc.exe'
Remove-Item $serverPath -ErrorAction SilentlyContinue
& $bash -lc "cd '$Checkout' && TRIPLE=x86_64-pc-windows-msvc EXE=.exe bash scripts/ci/build-server.sh"
if ($LASTEXITCODE -ne 0) { throw 'the server failed to build' }
if (-not (Test-Path $serverPath)) { throw 'the local server sidecar was not staged' }
PS
    )"
    server_block="${server_block//__SERVER_VERSION__/$server_version}"
    server_block="${server_block//__SERVER_COMMIT__/$server_commit}"
fi

# The Windows-side steps live in a script file: nesting quotes through `powershell.exe -Command`
# from bash is where this kind of build breaks, and a file is also what a user can re-run alone.
cat >"$checkout/local-build.ps1" <<PS1
param([string]\$Checkout = '$checkout_fwd')
\$ErrorActionPreference = 'Stop'
# Default the release builds to bounded parallelism: the profiles compile hefty
# single-codegen-unit crates (windows-sys, the GGML-linked helper, the server) and an
# unbounded parallel run peaks past the host's memory — rustc dies with an allocation
# failure that reads like a compiler crash. An explicitly exported value wins.
if (-not \$env:CARGO_BUILD_JOBS) { \$env:CARGO_BUILD_JOBS = '2' }
\$bash = 'C:\Program Files\Git\bin\bash.exe'
if (-not (Test-Path \$bash)) { throw 'Git Bash is not installed on the Windows host' }
& \$bash -lc "cd '\$Checkout' && TRIPLE=x86_64-pc-windows-msvc EXE=.exe bash scripts/ci/diarize-helper.sh"
if (\$LASTEXITCODE -ne 0) { throw 'the diarization helper failed to build' }
${server_block}
Set-Location "\$Checkout\desktop"
\$env:COMMIT_HASH = '$commit_hash'
pnpm install --frozen-lockfile
if (\$LASTEXITCODE -ne 0) { throw 'pnpm install failed' }
pnpm exec tauri build --config local-build.json --bundles nsis
if (\$LASTEXITCODE -ne 0) { throw 'tauri build failed' }
PS1

echo "==> building on Windows"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$checkout_win\local-build.ps1"

echo "==> installer:"
newest="$(find "$checkout/target/release/bundle/nsis" -maxdepth 1 -name '*.exe' -printf '%T@ %p\n' 2>/dev/null | sort -nr | head -1 | cut -d' ' -f2- || true)"
if [ -n "$newest" ]; then
    printf '    %s\n' "$(wslpath -w "$newest")"
    printf '    %s\n' "$newest"
fi
