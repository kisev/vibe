use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use regex::Regex;
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};
use tauri_plugin_store::StoreExt;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

use crate::cmd::app::{get_commit_hash, is_avx2_enabled};

const REPO_URL: &str = "https://github.com/kisev/vibe";
/// GitHub truncates longer titles in the issue list.
const ISSUE_TITLE_MAX: usize = 90;
/// Lines always kept at the end of the issue log, so the failure context survives the filter.
const TAIL_LINES: usize = 60;
/// Byte cap for the issue log. The full log lives in the debug archive; this keeps the
/// percent-encoded GitHub URL inside the limit the site accepts.
const MAX_ISSUE_BYTES: usize = 2_000;
/// GitHub rejects pre-filled issue URLs longer than roughly 8 KB before encoding.
const MAX_ISSUE_URL_CHARS: usize = 7_500;

/// App lifecycle lines worth keeping even at INFO/DEBUG: they explain what the app was doing.
const LIFECYCLE: &[&str] = &[
    "App Running",
    "spawning server",
    "vibe-server ready",
    "model loaded",
    "transcription start",
    "transcription complete",
    "Setup logging",
    "App Info",
    "panicked at",
];

pub fn get_app_info() -> String {
    use tauri_plugin_os::{arch, platform, type_, version};
    let commit = {
        let embedded = get_commit_hash();
        if embedded.is_empty() {
            "unknown".to_string()
        } else {
            embedded
        }
    };

    let arch = arch();
    let platform = platform();
    let os_ver = version();
    let os_type = type_();

    let info = format!(
        "Commit Hash: {}\n\
         Arch: {}\n\
         Platform: {}\n\
         OS: {}\n\
         OS Version: {}\n\
         Catalog SHA-256: {}\n\
         AVX2: {}",
        commit,
        arch,
        platform,
        os_type,
        os_ver,
        catalog_digest(),
        is_avx2_enabled()
    );

    info
}

/// The catalog ships inside the binary, so its digest pins exactly what this build offered.
fn catalog_digest() -> String {
    let catalog = include_bytes!("../../src/data/catalog-vibe.json");
    Sha256::digest(catalog).iter().fold(String::new(), |mut out, byte| {
        out.push_str(&format!("{byte:02x}"));
        out
    })
}

pub fn get_issue_url(logs: String) -> String {
    let extra_info = get_app_info();
    format!(
        "{REPO_URL}/issues/new?assignees=octocat&labels=bug&projects=&template=bug_report.yaml&title=App+reports+bug&logs={}",
        urlencoding::encode(&format!("{}\n\n{}", extra_info, logs))
    )
}

/// The issue body and the URL that pre-fills it, built once so the preview and the opened page match.
#[derive(Debug, Serialize)]
pub struct IssueReport {
    pub title: String,
    pub body: String,
    pub url: String,
}

/// The body the app previews before opening GitHub: significant log lines, identifiers scrubbed.
/// Runs on a blocking thread: the log can be large and the scrubber is CPU work.
#[tauri::command]
pub async fn prepare_issue_report(app: AppHandle, extra: Option<String>) -> Result<IssueReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let logs = read_log(&app).map_err(|error| error.to_string())?;
        let device_names = settings_device_names(&app);
        Ok(build_issue(extra.as_deref(), &logs, &device_names))
    })
    .await
    .map_err(|error| error.to_string())?
}

/// The archive contents, shown before anything is written.
pub fn bundle_contents() -> Vec<String> {
    vec![
        "info.txt — app and server versions, platform, and the model catalog digest".to_string(),
        "settings.json — preferences with secrets reduced to their presence and paths to file names".to_string(),
        "log.txt — the current log file".to_string(),
        "README.txt — what the archive is and how to attach it to an issue".to_string(),
    ]
}

#[tauri::command]
pub fn debug_bundle_contents() -> Vec<String> {
    bundle_contents()
}

/// Writes the debug archive into the app config folder and reveals it; nothing leaves the machine.
/// Reading the log, asking the sidecar its version and compressing all run off the main thread.
#[tauri::command]
pub async fn prepare_debug_bundle(app: AppHandle) -> Result<String, String> {
    let path = tauri::async_runtime::spawn_blocking(move || {
        let dir = app.path().app_config_dir().map_err(|error| error.to_string())?;
        std::fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
        let log = read_log(&app).unwrap_or_default();
        let settings_path = dir.join(crate::config::STORE_FILENAME);
        let settings = std::fs::read_to_string(settings_path).unwrap_or_else(|_| "{}".to_string());
        let info = bundle_info(&app);
        assemble_bundle(&dir, &log, &settings, &info).map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())??;
    showfile::show_path_in_file_manager(path.clone());
    Ok(path.to_string_lossy().into_owned())
}

fn read_log(app: &AppHandle) -> eyre::Result<String> {
    let path = crate::logging::get_log_path(app)?;
    Ok(std::fs::read_to_string(path).unwrap_or_default())
}

fn bundle_info(app: &AppHandle) -> String {
    use tauri_plugin_os::{arch, platform, type_, version};

    format!(
        "Vibe {}\nServer: {}\nCommit: {}\nArch: {}\nPlatform: {}\nOS: {}\nOS Version: {}\nAVX2: {}\nCatalog SHA-256: {}",
        app.package_info().version,
        server_version(app),
        bundle_commit(app),
        arch(),
        platform(),
        type_(),
        version(),
        is_avx2_enabled(),
        catalog_digest()
    )
}

/// Local builds stamp the short hash into the version label (`…-local.<date>.<sha>`); a build
/// that also carries the compile-time hash uses that instead.
fn bundle_commit(app: &AppHandle) -> String {
    let embedded = get_commit_hash();
    if !embedded.is_empty() {
        return embedded;
    }
    let version = app.package_info().version.to_string();
    version
        .rsplit('.')
        .next()
        .filter(|segment| segment.len() >= 7 && segment.chars().all(|character| character.is_ascii_hexdigit()))
        .map(str::to_string)
        .unwrap_or_else(|| "unknown".to_string())
}

/// The sidecar carries its own version line; asking it once is cheaper than duplicating the
/// server's release number into the desktop build.
fn server_version(app: &AppHandle) -> String {
    use std::io::Read as _;
    use std::time::{Duration, Instant};

    let Ok(binary) = crate::cmd::server_cmd::resolve_server_binary(app) else {
        return "unknown".to_string();
    };
    let Ok(mut child) = std::process::Command::new(binary)
        .arg("--version")
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn()
    else {
        return "unknown".to_string();
    };
    let mut stdout = child.stdout.take();
    let deadline = Instant::now() + Duration::from_millis(2_000);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                if !status.success() {
                    return "unknown".to_string();
                }
                let mut text = String::new();
                if let Some(stream) = stdout.as_mut() {
                    let _ = stream.read_to_string(&mut text);
                }
                let text = text.trim().to_string();
                return if text.is_empty() { "unknown".to_string() } else { text };
            }
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return "unknown".to_string();
            }
        }
    }
}

fn assemble_bundle(dir: &Path, log: &str, settings: &str, info: &str) -> eyre::Result<PathBuf> {
    let name = format!("vibe-debug-{}.zip", chrono::Local::now().format("%Y%m%d-%H%M%S"));
    let path = dir.join(name);
    let file = std::fs::File::create(&path)?;
    let mut zip = ZipWriter::new(file);
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

    let readme = format!(
        "Vibe debug archive\n\nThis file was written locally by the app. Nothing was sent anywhere.\n\nContents:\n{}\n\nAttach it to an issue yourself after reviewing it.\n",
        bundle_contents()
            .iter()
            .map(|line| format!("- {line}"))
            .collect::<Vec<_>>()
            .join("\n")
    );
    for (name, contents) in [
        ("README.txt", readme),
        ("info.txt", info.to_string()),
        ("settings.json", redact_settings_json(settings)),
        ("log.txt", log.to_string()),
    ] {
        zip.start_file(name, options)?;
        zip.write_all(contents.as_bytes())?;
    }
    zip.finish()?;
    Ok(path)
}

/// Only allowlisted settings leave the app, and the allowlist decides how each one is reduced.
fn redact_settings_json(raw: &str) -> String {
    let parsed: serde_json::Value = serde_json::from_str(raw).unwrap_or_else(|_| serde_json::json!({}));
    let mut out = serde_json::Map::new();
    if let Some(object) = parsed.as_object() {
        for (key, value) in object {
            let redacted = match redaction_for(key) {
                Some(Redaction::Keep) => value.clone(),
                Some(Redaction::FileName) => serde_json::Value::String(file_name(value)),
                Some(Redaction::Presence) => {
                    if value.is_null() {
                        continue;
                    }
                    serde_json::Value::String("<set>".to_string())
                }
                Some(Redaction::Count) => {
                    serde_json::Value::Number(serde_json::Number::from(value.as_array().map_or(0, Vec::len) as u64))
                }
                None => {
                    if looks_secret(key) {
                        serde_json::Value::String("<set>".to_string())
                    } else {
                        continue;
                    }
                }
            };
            out.insert(key.clone(), redacted);
        }
    }
    serde_json::to_string_pretty(&serde_json::Value::Object(out)).unwrap_or_else(|_| "{}".to_string())
}

#[derive(Clone, Copy)]
enum Redaction {
    Keep,
    FileName,
    Presence,
    Count,
}

/// Settings that explain a bug without identifying the person. A new key is omitted by default.
fn redaction_for(key: &str) -> Option<Redaction> {
    Some(match key {
        "model.path" => Redaction::FileName,
        "transcription.modelOptions"
        | "transcription.recognizeSpeakers"
        | "transcription.ffmpegOptions"
        | "speakers.voiceMemoryEnabled"
        | "speakers.autoNameAt"
        | "speakers.askAt"
        | "speakers.embeddingModelId"
        | "general.displayLanguage"
        | "general.theme"
        | "general.updateChannel"
        | "general.skippedSetup"
        | "general.firstRun"
        | "browser.policy"
        | "ui.homeTab" => Redaction::Keep,
        "recording.inputDeviceName" | "recording.outputDeviceName" => Redaction::Presence,
        "recording.hiddenInputDevices" | "recording.hiddenOutputDevices" => Redaction::Count,
        "handoff.enabled" | "handoff.pairing" => Redaction::Presence,
        "browser.allowedHosts" => Redaction::Count,
        _ => return None,
    })
}

fn looks_secret(key: &str) -> bool {
    let lowered = key.to_ascii_lowercase();
    ["token", "secret", "password", "api_key", "apikey", "credential"]
        .iter()
        .any(|marker| lowered.contains(marker))
        || lowered.split(['.', '_', '-']).any(|part| part == "key")
}

fn file_name(value: &serde_json::Value) -> String {
    value
        .as_str()
        .and_then(|text| text.rsplit(['/', '\\']).find(|part| !part.is_empty()))
        .unwrap_or("<path>")
        .to_string()
}

fn build_issue(extra: Option<&str>, logs: &str, device_names: &[String]) -> IssueReport {
    // The exact replacement runs before the line scrubbing: a full name still exists
    // there, while the quoted-prefix lazy match would already have mangled it.
    let trimmed = scrub(&replace_known_devices(&trim_log(logs), device_names));
    let extra = extra
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(|text| scrub_user_text(text, device_names));
    // Only a real failure names the issue. A report opened from Settings carries no error, and a
    // random INFO line as the title is worse than the template's own "App reports bug".
    let specific_title = extra
        .as_deref()
        .and_then(|text| text.lines().map(str::trim).find(|line| !line.is_empty()))
        .map(shorten_title)
        .or_else(|| issue_title(&trimmed));
    let title = specific_title.clone().unwrap_or_else(|| "App reports bug".to_string());
    let what_happened = specific_title.is_some();

    let mut lines: Vec<&str> = trimmed.lines().collect();
    loop {
        let mut significant = String::new();
        if let Some(extra) = &extra {
            significant.push_str(extra);
            significant.push_str("\n\n");
        }
        significant.push_str(&lines.join("\n"));
        let body = format!(
            "{}\n\n<details>\n<summary>logs</summary>\n\n```console\n{}\n```\n</details>",
            get_app_info(),
            significant
        );
        let url = issue_url(&title, &body, what_happened);
        // GitHub rejects an over-long pre-filled URL outright; drop the oldest line and retry.
        if url.chars().count() <= MAX_ISSUE_URL_CHARS || lines.is_empty() {
            return IssueReport { title, body, url };
        }
        lines.remove(0);
    }
}

fn issue_url(title: &str, body: &str, what_happened: bool) -> String {
    let mut params = url::form_urlencoded::Serializer::new(String::new());
    params.append_pair("labels", "bug");
    params.append_pair("template", "bug_report.yaml");
    params.append_pair("title", title);
    if what_happened {
        params.append_pair("what-happened", title);
    }
    params.append_pair("logs", body);
    format!("{REPO_URL}/issues/new?{}", params.finish())
}

/// Errors and warnings, app lifecycle lines, and the tail of the log; routine progress is dropped.
fn trim_log(logs: &str) -> String {
    let lines: Vec<&str> = logs.lines().collect();
    let tail_start = lines.len().saturating_sub(TAIL_LINES);
    let kept: Vec<String> = lines
        .iter()
        .enumerate()
        .filter(|(index, line)| *index >= tail_start || is_significant(line))
        .filter_map(|(_, line)| readable_line(line))
        .collect();
    let mut text = kept.join("\n");
    if text.len() > MAX_ISSUE_BYTES {
        let mut start = text.len() - MAX_ISSUE_BYTES;
        while !text.is_char_boundary(start) {
            start += 1;
        }
        // Keep whole lines: the report must not open with a fragment of a log entry.
        if let Some(newline) = text[start..].find('\n') {
            start += newline + 1;
        }
        text = text[start..].trim_start().to_string();
    }
    text
}

fn is_significant(line: &str) -> bool {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return false;
    }
    if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(trimmed) {
        let level = parsed.get("level").and_then(|value| value.as_str()).unwrap_or_default();
        if level == "ERROR" || level == "WARN" {
            return true;
        }
        let message = parsed
            .pointer("/fields/message")
            .and_then(|value| value.as_str())
            .unwrap_or_default();
        return LIFECYCLE.iter().any(|marker| message.contains(marker));
    }
    let lowered = trimmed.to_ascii_lowercase();
    lowered.contains("error")
        || lowered.contains("panicked")
        || lowered.contains("fatal")
        || LIFECYCLE.iter().any(|marker| trimmed.contains(marker))
}

/// A tracing line becomes `[LEVEL] target: message`; plain text stays as it is.
fn readable_line(line: &str) -> Option<String> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(trimmed) {
        let level = parsed.get("level").and_then(|value| value.as_str()).unwrap_or_default();
        let target = parsed.get("target").and_then(|value| value.as_str()).unwrap_or_default();
        let message = parsed
            .pointer("/fields/message")
            .and_then(|value| value.as_str())
            .unwrap_or_default()
            .trim();
        if message.is_empty() {
            return None;
        }
        return Some(if target.is_empty() {
            format!("[{level}] {message}")
        } else {
            format!("[{level}] {target}: {message}")
        });
    }
    Some(trimmed.to_string())
}

/// The failure the person cares about, when the log has one: the first error or warning.
fn issue_title(text: &str) -> Option<String> {
    text.lines()
        .map(str::trim)
        .find(|line| line.starts_with("[ERROR]") || line.starts_with("[WARN]"))
        .map(shorten_title)
}

fn shorten_title(line: &str) -> String {
    if line.chars().count() > ISSUE_TITLE_MAX {
        let mut truncated: String = line.chars().take(ISSUE_TITLE_MAX - 1).collect();
        truncated = truncated.trim_end().to_string();
        truncated.push('…');
        truncated
    } else {
        line.to_string()
    }
}

/// Replaces personal identifiers with placeholders: home directories, media paths and device names.
fn scrub(text: &str) -> String {
    text.lines().map(scrub_line).collect::<Vec<_>>().join("\n")
}

/// A tracing line is JSON; scrub the message and re-encode, so escaping cannot hide a path.
fn scrub_line(line: &str) -> String {
    if let Ok(mut parsed) = serde_json::from_str::<serde_json::Value>(line) {
        scrub_value(&mut parsed);
        return serde_json::to_string(&parsed).unwrap_or_else(|_| scrub_message(line));
    }
    scrub_message(line)
}

/// Every string in a tracing line is scrubbed, not just `fields.message`: span fields and
/// structured values can carry a path or a token too.
fn scrub_value(value: &mut serde_json::Value) {
    match value {
        serde_json::Value::String(text) => *text = scrub_message(text),
        serde_json::Value::Array(items) => items.iter_mut().for_each(scrub_value),
        serde_json::Value::Object(map) => map.values_mut().for_each(scrub_value),
        _ => {}
    }
}

fn scrub_message(text: &str) -> String {
    let value = replace_device_calls(text);
    let value = quoted_device_regex().replace_all(&value, "$1<device>'").into_owned();
    let value = bare_device_regex().replace_all(&value, "$1<device> (id ").into_owned();
    scrub_identifiers(&value)
}

/// Paths and secrets, shared by the log scrubber and the user-text scrubber.
fn scrub_identifiers(text: &str) -> String {
    let value = media_regex().replace_all(text, "<media>/$1").into_owned();
    let value = home_regex().replace_all(&value, "~").into_owned();
    secret_regex().replace_all(&value, "\"$1\":\"<set>\"").into_owned()
}

/// The device names the settings store holds, singular string and plural array keys
/// alike: the recording UI persists the plural selections, the browser chrome mirrors
/// the singular key, and the error dialog's text interpolates from either. Reading the
/// live store (not the file) avoids the torn-write window of `fs::write` saves.
fn settings_device_names(app: &AppHandle) -> Vec<String> {
    let Ok(store) = app.store(crate::config::STORE_FILENAME) else {
        return Vec::new();
    };
    let mut names = Vec::new();
    for key in ["recording.inputDeviceName", "recording.outputDeviceName"] {
        if let Some(name) = store.get(key).and_then(|value| value.as_str().map(str::to_string)) {
            if !name.is_empty() {
                names.push(name);
            }
        }
    }
    for key in ["recording.inputDeviceNames", "recording.outputDeviceNames"] {
        if let Some(list) = store.get(key).and_then(|value| value.as_array().cloned()) {
            names.extend(
                list.iter()
                    .filter_map(|value| value.as_str())
                    .filter(|name| !name.is_empty())
                    .map(str::to_string),
            );
        }
    }
    names
}

/// Parses device names out of a raw settings JSON — the shape `settings_device_names`
/// reads from the live store. Exposed for the settings-shape test.
#[cfg(test)]
fn device_names_from_settings(raw: &str) -> Vec<String> {
    let Ok(parsed) = serde_json::from_str::<serde_json::Value>(raw) else {
        if !raw.trim().is_empty() {
            tracing::warn!("settings did not parse as JSON; device names cannot be redacted");
        }
        return Vec::new();
    };
    let value_for = |key: &str| parsed.get(key).cloned().unwrap_or(serde_json::Value::Null);
    let mut names = Vec::new();
    for key in ["recording.inputDeviceName", "recording.outputDeviceName"] {
        if let Some(name) = value_for(key).as_str() {
            if !name.is_empty() {
                names.push(name.to_string());
            }
        }
    }
    for key in ["recording.inputDeviceNames", "recording.outputDeviceNames"] {
        if let Some(list) = value_for(key).as_array() {
            names.extend(
                list.iter()
                    .filter_map(|value| value.as_str())
                    .filter(|name| !name.is_empty())
                    .map(str::to_string),
            );
        }
    }
    names
}

/// Replaces every known device name exactly, longest first so a name that contains
/// another is not partially rewritten. Covers names the quoted-prefix lazy match
/// cannot — an apostrophe inside a name leaves a tail the regex cannot reach.
fn replace_known_devices(text: &str, device_names: &[String]) -> String {
    let mut names = device_names.to_vec();
    names.sort_by_key(|name| std::cmp::Reverse(name.len()));
    let mut value = text.to_string();
    for name in names {
        value = value.replace(name.as_str(), "<device>");
    }
    value
}

/// The error dialog's text and the user's own words reach the same issue body. Paths
/// and secrets are scrubbed always; the known device names are replaced exactly —
/// no quote scanning, so ordinary prose is never rewritten.
fn scrub_user_text(text: &str, device_names: &[String]) -> String {
    let value = replace_known_devices(text, device_names);
    value.lines().map(scrub_identifiers).collect::<Vec<_>>().join("\n")
}

/// `Ok("Microphone (BRIO)")` and its escaped form both become `Ok("<device>")`.
/// Device names can contain parentheses, so the closing one is found by balance, not by `find(')')`.
fn replace_device_calls(text: &str) -> String {
    let mut value = text.to_string();
    let mut search = 0;
    while let Some(relative_start) = value[search..].find("Ok(") {
        let start = search + relative_start;
        let mut depth = 0i32;
        let mut end = None;
        for (offset, character) in value[start..].char_indices() {
            match character {
                '(' => depth += 1,
                ')' => {
                    depth -= 1;
                    if depth == 0 {
                        end = Some(start + offset + 1);
                        break;
                    }
                }
                _ => {}
            }
        }
        let Some(end) = end else {
            break;
        };
        let original = value[start..end].to_string();
        let replacement = if original.contains("\\\"") {
            "Ok(\\\"<device>\\\")"
        } else {
            "Ok(\"<device>\")"
        };
        value.replace_range(start..end, replacement);
        search = start + replacement.len();
    }
    value
}

fn media_regex() -> &'static Regex {
    static CELL: OnceLock<Regex> = OnceLock::new();
    CELL.get_or_init(|| {
        Regex::new(r#"(?i)(?:[A-Za-z]:\\|/)[^"']*?[\\/]([^\\/"']+\.(?:wav|mp3|m4a|mp4|mkv|webm|ogg|flac|json))"#)
            .expect("valid media regex")
    })
}

fn home_regex() -> &'static Regex {
    static CELL: OnceLock<Regex> = OnceLock::new();
    CELL.get_or_init(|| Regex::new(r#"(?i)(?:[A-Za-z]:\\Users\\|/home/|/Users/)[^\\/\s"']+"#).expect("valid home regex"))
}

fn secret_regex() -> &'static Regex {
    static CELL: OnceLock<Regex> = OnceLock::new();
    CELL.get_or_init(|| {
        Regex::new(r#"(?i)"([^"]*(?:token|secret|password|api[_-]?key|credential)[^"]*)"\s*:\s*"[^"]*""#)
            .expect("valid secret regex")
    })
}

/// ERROR/WARN lines keep their whole line in the trimmed body and interpolate the
/// device name in single quotes. The prefix list enumerates every audio call site
/// that names a device — a new call site adds its phrase here — so the rewrite is
/// anchored to known log phrasing and never touches prose or user text. A device
/// name that itself contains an apostrophe is a documented limitation: the lazy
/// match stops at the inner quote and may leave a fragment after it.
fn quoted_device_regex() -> &'static Regex {
    static CELL: OnceLock<Regex> = OnceLock::new();
    CELL.get_or_init(|| {
        Regex::new(
            r#"(Could not open '|Could not start a stream for '|Could not finalize the track of '|Could not enumerate devices while probing '|Device '|Loopback track '|Capture device '|using the default output '|No render endpoint matched '|matched render endpoint '|Stream started for '|Stopping stream for '|Finalizing writer for ').*?'"#,
        )
        .expect("valid quoted device regex")
    })
}

/// The one device interpolation that carries no quotes: the recording line names
/// the device bare before the capture id.
fn bare_device_regex() -> &'static Regex {
    static CELL: OnceLock<Regex> = OnceLock::new();
    CELL.get_or_init(|| Regex::new(r"(Recording from device: ).*? \(id ").expect("valid bare device regex"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn issue_url_points_at_the_fork() {
        let url = get_issue_url("transcript failed".to_string());
        assert!(
            url.starts_with("https://github.com/kisev/vibe/issues/new?"),
            "wrong repo in {url}"
        );
    }

    #[test]
    fn redaction_keeps_preferences_and_reduces_secrets_to_presence() {
        let raw = r#"{
            "handoff.pairing": {"invitationToken": "super-secret"},
            "transcription.recognizeSpeakers": true,
            "model.path": "C:\\Users\\me\\models\\gigaam-Q8_0.gguf",
            "recording.inputDeviceName": "Microphone (BRIO)",
            "some.apiKey": "abc123",
            "recording.hiddenOutputDevices": ["a", "b"],
            "unknown.personal": "keep me out"
        }"#;
        let redacted = redact_settings_json(raw);
        assert!(redacted.contains("\"transcription.recognizeSpeakers\": true"));
        assert!(redacted.contains("gigaam-Q8_0.gguf"));
        assert!(!redacted.contains("C:"));
        assert!(redacted.contains("\"recording.inputDeviceName\": \"<set>\""));
        assert!(redacted.contains("\"recording.hiddenOutputDevices\": 2"));
        assert!(redacted.contains("\"some.apiKey\": \"<set>\""));
        assert!(!redacted.contains("super-secret"));
        assert!(!redacted.contains("abc123"));
        assert!(!redacted.contains("unknown.personal"));
    }

    #[test]
    fn trimming_drops_progress_but_keeps_errors_and_lifecycle() {
        let mut lines = Vec::new();
        for index in 0..400 {
            lines.push(format!(
                r#"{{"timestamp":"t","level":"DEBUG","fields":{{"message":"progress {index}"}},"target":"x"}}"#
            ));
        }
        lines.push(r#"{"timestamp":"t","level":"ERROR","fields":{"message":"inference failed"},"target":"x"}"#.to_string());
        lines
            .push(r#"{"timestamp":"t","level":"INFO","fields":{"message":"vibe-server model loaded"},"target":"x"}"#.to_string());
        let trimmed = trim_log(&lines.join("\n"));
        assert!(trimmed.contains("inference failed"));
        assert!(trimmed.contains("vibe-server model loaded"));
        assert!(trimmed.len() <= MAX_ISSUE_BYTES + 1);
    }

    #[test]
    fn scrubbing_replaces_home_media_and_device_names() {
        let line = r#"cmd: "C:\Users\kirill\Documents\Vibe\2026-11-13 Meeting\audio.wav" Default Input Device: Ok("Microphone (BRIO)") "invitationToken":"eyJhbGciOi""#;
        let scrubbed = scrub(line);
        assert!(!scrubbed.contains("kirill"));
        assert!(scrubbed.contains("<media>/audio.wav"));
        assert!(scrubbed.contains("\"<device>\""));
        assert!(!scrubbed.contains("eyJhbGciOi"));
    }

    #[test]
    fn scrubbing_replaces_quoted_device_names_in_kept_error_lines() {
        let lines = "ERROR cmd::audio: Could not open 'Microphone (BRIO)': cpal error\n\
                     ERROR cmd::audio: Could not start a stream for 'Microphone (BRIO)': failed\n\
                     WARN cmd::audio_loopback: Loopback track 'Speakers (Realtek)' received no audio after 30s\n\
                     ERROR cmd::audio: Could not finalize the track of 'Microphone (BRIO)': failed\n\
                     WARN cmd::audio_capture: Device 'Microphone (BRIO)' reported a stream error\n\
                     WARN cmd::audio_capture: Device 'Speakers (Realtek)' stalled\n\
                     ERROR cmd::audio_capture: Could not enumerate devices while probing 'Microphone (BRIO)': failed\n\
                     WARN cmd::audio_loopback: Capture device ' Speakers (Realtek) [WaveRT]' did not match the pinned name, using the default output 'Speakers (Realtek)'\n\
                     ERROR cmd::audio_loopback: Loopback capture failed: No render endpoint matched 'Speakers (Realtek) [WaveRT]'\n\
                     INFO cmd::audio_loopback: Capture device ' Speakers (Realtek) [WaveRT]' matched render endpoint 'Speakers (Realtek)'\n\
                     DEBUG cmd::audio: Stream started for 'Microphone (BRIO)'\n\
                     DEBUG cmd::audio: Stopping stream for 'Microphone (BRIO)'\n\
                     DEBUG cmd::audio: Finalizing writer for 'Microphone (BRIO)'\n\
                     INFO cmd::audio: Recording from device: Microphone (BRIO) (id 42)\n\
                     ERROR cmd::audio: Could not open 'Microphone (BRIO)': cpal's error chain";
        let scrubbed = scrub(lines);
        assert!(scrubbed.contains("Could not open '<device>'"));
        assert!(scrubbed.contains("Could not start a stream for '<device>'"));
        assert!(scrubbed.contains("Loopback track '<device>' received no audio"));
        assert!(scrubbed.contains("Could not finalize the track of '<device>'"));
        assert!(scrubbed.contains("Device '<device>' reported a stream error"));
        assert!(scrubbed.contains("Device '<device>' stalled"));
        assert!(scrubbed.contains("Could not enumerate devices while probing '<device>'"));
        assert!(scrubbed.contains("did not match the pinned name, using the default output '<device>'"));
        assert!(scrubbed.contains("No render endpoint matched '<device>'"));
        assert!(scrubbed.contains("matched render endpoint '<device>'"));
        assert!(scrubbed.contains("Stream started for '<device>'"));
        assert!(scrubbed.contains("Stopping stream for '<device>'"));
        assert!(scrubbed.contains("Finalizing writer for '<device>'"));
        assert!(scrubbed.contains("Recording from device: <device> (id 42)"));
        // A contraction after the name is prose, not part of it: the lazy match
        // closes at the name's quote and the chain text survives.
        assert!(scrubbed.contains("'<device>': cpal's error chain"));
        assert!(!scrubbed.contains("BRIO"));
        assert!(!scrubbed.contains("Realtek"));
    }

    #[test]
    fn device_names_come_from_both_settings_shapes() {
        // The recording UI persists the plural arrays; the browser chrome mirrors the
        // singular string. Both feed the redaction set.
        let raw = r#"{
            "recording.inputDeviceNames": ["Camera Mic", "Desk Mic"],
            "recording.outputDeviceNames": ["Speakers (Realtek)"],
            "recording.inputDeviceName": "Microphone (BRIO)"
        }"#;
        let names = device_names_from_settings(raw);
        assert_eq!(
            names,
            vec!["Microphone (BRIO)", "Camera Mic", "Desk Mic", "Speakers (Realtek)"]
        );
        assert!(device_names_from_settings("{}").is_empty());
        assert!(device_names_from_settings("").is_empty());
    }

    #[test]
    fn an_exact_name_replacement_closes_the_apostrophe_tail_in_log_lines() {
        // The lazy quoted-prefix match cannot consume a name with an inner apostrophe;
        // the exact replacement over the trimmed log removes the whole name first.
        let logs = "ERROR cmd::audio: Could not open 'John's AirPods Pro': failed\n";
        let report = build_issue(None, logs, &["John's AirPods Pro".to_string()]);
        assert!(report.body.contains("Could not open '<device>'"));
        assert!(!report.body.contains("AirPods"));
    }

    #[test]
    fn user_text_is_scrubbed_for_paths_secrets_and_known_devices() {
        // The error dialog's text and the user's own words: quotes are ordinary
        // prose and stay; paths and JSON-shaped secrets are scrubbed; the known
        // pinned device names are replaced exactly.
        let text = "The pinned device Microphone (BRIO) is not available.\n\
                     I clicked 'Record' and picked '/home/me/audio.wav'; the log said \"api_key\": \"leak\"";
        let names = vec!["Microphone (BRIO)".to_string()];
        let scrubbed = scrub_user_text(text, &names);
        assert!(scrubbed.contains("The pinned device <device> is not available."));
        assert!(scrubbed.contains("I clicked 'Record'"));
        assert!(scrubbed.contains("'<media>/audio.wav'"));
        assert!(!scrubbed.contains("home/me"));
        assert!(!scrubbed.contains("leak"));
        assert!(!scrubbed.contains("BRIO"));
    }

    #[test]
    fn the_issue_body_and_url_share_the_trimmed_text() {
        let report = build_issue(
            Some("Could not transcribe C:\\Users\\me\\Documents\\Vibe\\Meeting\\audio.wav"),
            r#"{"level":"ERROR","fields":{"message":"inference failed"},"target":"x"}"#,
            &[],
        );
        assert!(report.title.contains("Could not transcribe"));
        assert!(report.body.contains("inference failed"));
        assert!(!report.body.contains("Users\\me"));
        assert!(report.url.contains("logs="));
        assert!(report.url.starts_with("https://github.com/kisev/vibe/issues/new?"));
    }

    #[test]
    fn the_issue_url_stays_inside_the_github_limit() {
        let line = r#"{"level":"ERROR","fields":{"message":"inference failed while reading C:\\Users\\me\\Documents\\Vibe\\Meeting\\audio.wav and the context repeats to fill the log"},"target":"x"}"#;
        let logs = (0..200).map(|_| line).collect::<Vec<_>>().join("\n");
        let report = build_issue(None, &logs, &[]);
        assert!(
            report.url.chars().count() <= MAX_ISSUE_URL_CHARS + 1,
            "url is {} chars",
            report.url.chars().count()
        );
        assert!(report.body.contains("inference failed"));
    }

    #[test]
    fn a_report_without_an_error_keeps_the_template_title() {
        let logs =
            r#"{"level":"INFO","fields":{"message":"Dictation indicator webview ready"},"target":"vibe::dictation_indicator"}"#;
        let report = build_issue(None, logs, &[]);
        assert_eq!(report.title, "App reports bug");
        assert!(!report.url.contains("what-happened="), "url {}", report.url);
        assert!(report.body.contains("Dictation indicator webview ready"));
    }

    #[test]
    fn the_trimmed_log_keeps_whole_readable_lines() {
        let line = format!(
            r#"{{"level":"INFO","fields":{{"message":"{}"}},"target":"vibe::cmd::audio"}}"#,
            "x".repeat(200)
        );
        let logs = (0..100).map(|_| line.clone()).collect::<Vec<_>>().join("\n");
        let trimmed = trim_log(&logs);
        assert!(
            trimmed.lines().all(|line| line.starts_with("[INFO] vibe::cmd::audio: ")),
            "fragment in trimmed log: {trimmed}"
        );
    }

    #[test]
    fn the_title_prefers_an_error_over_routine_lines() {
        let logs = [
            r#"{"level":"INFO","fields":{"message":"deleted model file ~\\x\\w.onnx"},"target":"vibe::cmd::download"}"#,
            r#"{"level":"ERROR","fields":{"message":"inference failed"},"target":"vibe_server::stream"}"#,
        ]
        .join("\n");
        let report = build_issue(None, &logs, &[]);
        assert!(report.title.contains("inference failed"), "title {}", report.title);
    }

    #[test]
    fn the_bundle_contains_what_it_promised() {
        let dir = std::env::temp_dir().join(format!("vibe-diag-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let path = assemble_bundle(&dir, "log line", r#"{"transcription.recognizeSpeakers":true}"#, "info").expect("bundle");
        let file = std::fs::File::open(&path).expect("open bundle");
        let mut archive = zip::ZipArchive::new(file).expect("zip");
        let names: Vec<String> = (0..archive.len())
            .map(|index| archive.by_index(index).expect("entry").name().expect("name").to_string())
            .collect();
        assert_eq!(names, vec!["README.txt", "info.txt", "settings.json", "log.txt"]);
        std::fs::remove_dir_all(dir).ok();
    }
}
