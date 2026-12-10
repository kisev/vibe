//! The server ships inside the app release: one tag, one version, one release.
//! The release and dev workflows build `vibe-server` beside the app and upload
//! it through `ci:publish-server`, the server test takes an app tag, and
//! nothing in the tree names the retired `server-v*` line or its pin.
//! Nothing else in the build would notice if one of these came back.

// Test harness: a panic with context beats a silent skip.
#![allow(clippy::expect_used)]

use std::fs;
use std::path::{Path, PathBuf};

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../..")
        .canonicalize()
        .expect("resolve the repository root")
}

fn read(relative: &str) -> String {
    fs::read_to_string(repo_root().join(relative)).unwrap_or_else(|error| panic!("read {relative}: {error}"))
}

fn require(text: &str, needle: &str, why: &str) {
    assert!(text.contains(needle), "`{needle}` is missing: {why}");
}

/// The release workflow builds the server from the tagged revision in the
/// cell that bundles it, checks it, and uploads it to the same release.
#[test]
fn the_release_builds_and_publishes_the_server_beside_the_app() {
    let workflow = read(".github/workflows/release.yml");
    for step in [
        "task ci:build-server",
        "task ci:check-server",
        "task ci:fetch-ffmpeg",
        "task ci:publish-server",
    ] {
        require(
            &workflow,
            step,
            "release.yml must build, check and publish vibe-server in each cell",
        );
    }
    require(
        &workflow,
        "VIBE_SERVER_VERSION: ${{ steps.version.outputs.version }}",
        "a release binary reports the app version it ships with",
    );
    assert!(
        !workflow.contains("task setup"),
        "release.yml must not download a server: it builds the one it ships"
    );
    require(
        &workflow,
        "group: release",
        "release runs cannot overlap while uploading assets for the same version",
    );
    require(&workflow, "ffmpeg: \"\"", "Linux matrix cells explicitly have no ffmpeg URL");
    require(
        &workflow,
        "matrix.ffmpeg != null",
        "the release ffmpeg condition safely handles a missing matrix value",
    );
    let build = workflow.find("task ci:build-server").expect("build step");
    let publish = workflow.find("task ci:publish-server").expect("publish step");
    assert!(build < publish, "the server is built before it is published");
    let verify = workflow
        .find("task ci:verify-server-asset")
        .expect("consumer-visible asset verification task");
    assert!(publish < verify, "the uploaded server asset is verified afterward");
    require(
        &workflow,
        "timeout-minutes: 240",
        "release timeout leaves margin for LTO, uploads and notarization",
    );
}

#[test]
fn the_dev_build_publishes_its_raw_server() {
    let workflow = read(".github/workflows/dev-build.yml");
    require(
        &workflow,
        "task ci:publish-server",
        "every dev release carries its raw vibe-server, so the asset path is exercised before a release",
    );
    require(
        &workflow,
        "task ci:verify-server-asset",
        "dev builds fetch the just-uploaded asset through its consumer-visible release path",
    );
}

#[test]
fn the_server_test_takes_an_app_tag() {
    let workflow = read(".github/workflows/server-test.yml");
    let release_workflow = read(".github/workflows/release.yml");
    let dev_workflow = read(".github/workflows/dev-build.yml");
    require(
        &workflow,
        "inputs.tag",
        "server-test.yml is dispatched with an app tag, not a server tag",
    );
    require(
        &workflow,
        "releases/download/${TAG}/${BINARY}",
        "the test downloads the raw binaries the release publishes",
    );
    require(
        &workflow,
        "task ci:fetch-ffmpeg",
        "the bundling cells stage the pinned ffmpeg sidecar",
    );
    require(
        &workflow,
        "MISE_EXEC_AUTO_INSTALL: \"false\"",
        "the task-only mise install must not trigger installation of the whole toolchain",
    );
    require(
        &workflow,
        "! -x \"${STAGED_FFMPEG}\"",
        "macOS must fail instead of silently falling back when the staged ffmpeg is absent",
    );
    require(
        &workflow,
        "Test-Path -LiteralPath $env:STAGED_FFMPEG -PathType Leaf",
        "Windows must fail instead of silently falling back when the staged ffmpeg is absent",
    );
    require(
        &workflow,
        "--enhance-audio",
        "the sample must force the server through the ffmpeg conversion path",
    );
    require(
        &workflow,
        "grep -Eiq 'fellow.*americans'",
        "Unix verifies the known reference text case-insensitively",
    );
    require(
        &workflow,
        "ConvertFrom-Json",
        "Windows verifies the transcription result, not just a successful process exit",
    );
    require(
        &workflow,
        "PATH=\"$RUNNER_TEMP/no-ffmpeg-in-path\"",
        "Unix sidecar cells cannot silently use a PATH ffmpeg instead of the staged one",
    );
    require(
        &workflow,
        "task ci:check-release-assets",
        "required raw binaries and release bundles are checked before third-party ffmpeg downloads",
    );
    require(
        &workflow,
        "expected=\"vibe-server ${EXPECTED_SERVER_VERSION}\"",
        "Unix checks the downloaded binary's version before transcription",
    );
    require(
        &workflow,
        "$env:EXPECTED_SERVER_VERSION",
        "Windows checks the downloaded binary's version before transcription",
    );
    require(
        &workflow,
        "if ($LASTEXITCODE -ne 0) { throw \"wget failed",
        "Windows checks every native wget process exit status",
    );
    require(
        &release_workflow,
        "EXPECTED_VERSION: ${{ steps.version.outputs.version }}",
        "release build checks the server against the expected version",
    );
    require(
        &dev_workflow,
        "EXPECTED_VERSION: ${{ steps.dev-version.outputs.version }}",
        "dev build checks the server against the expected version",
    );
    require(
        &workflow,
        "if: ${{ matrix.ffmpeg || '' }}",
        "server-test skips ffmpeg fetch for null and empty matrix values",
    );
    require(
        &workflow,
        "EXPECTED_SERVER_VERSION",
        "the release checker exports the resolved version for binary checks",
    );
}

fn text_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            text_files(&path, out);
        } else if fs::read_to_string(&path).is_ok() {
            out.push(path);
        }
    }
}

/// No workflow, script, task, doc or skill names the retired line. Archived
/// changes are history and upstream's `server/README.md` is upstream's.
#[test]
fn nothing_names_the_server_line() {
    let root = repo_root();
    assert!(
        !root.join(".server-version").exists(),
        ".server-version is gone: the app release names the server's version"
    );
    assert!(
        !root.join(".github/workflows/server-release.yml").exists(),
        "server-release.yml is gone: release.yml publishes the server"
    );

    let mut files = vec![root.join("AGENTS.md"), root.join("taskfile.yml")];
    for dir in [".github/workflows", "scripts", "docs", "server/docs", ".claude/skills"] {
        text_files(&root.join(dir), &mut files);
    }
    for path in files {
        let text = fs::read_to_string(&path).unwrap_or_default();
        for needle in ["server-v", ".server-version"] {
            assert!(
                !text.contains(needle),
                "{} still names `{needle}`: the server ships inside the app release",
                path.strip_prefix(&root).unwrap_or(&path).display()
            );
        }
    }
}
