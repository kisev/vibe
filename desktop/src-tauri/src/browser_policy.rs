//! The embedded browser's allowlist and blocked-host registry.
//!
//! One policy decides what may load, independent of the engine: a host is allowed over https,
//! on the exact name or any subdomain. A top-level navigation and every resource request are
//! checked by the same functions; the per-platform code only translates an engine's event into
//! a decision and records what it refused.

use crate::config::STORE_FILENAME;
use once_cell::sync::Lazy;
use std::sync::{Arc, Mutex, RwLock};
use tauri::{AppHandle, Emitter, Url};
use tauri_plugin_store::StoreExt;

/// The persistent allowlist. Replaces the old meeting-host key.
pub const ALLOWED_HOSTS_KEY: &str = "browser.allowedHosts";
/// The key the previous release wrote; migrated into [`ALLOWED_HOSTS_KEY`] on startup.
pub const LEGACY_HOSTS_KEY: &str = "meeting.browserHosts";
/// The strictness setting. There is deliberately no "off": navigation is always gated.
pub const POLICY_KEY: &str = "browser.policy";
/// Emitted with the full blocked list whenever it changes.
pub const BLOCKED_HOSTS_EVENT: &str = "browser-blocked-hosts";
/// Emitted with the new mode whenever the policy is saved, so an already-open chrome updates.
pub const POLICY_CHANGED_EVENT: &str = "browser-policy";

/// Set when an engine's resource filter could not be installed: `strict` stops being offered
/// (see [`resource_filter_supported`]) until the run restarts, and the reason was logged — the
/// gap is always reported, never a silent degrade to navigation-only blocking.
static RESOURCE_FILTER_UNAVAILABLE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Withdraw the strict resource filter: an engine that could not install its filter reports the
/// gap here, so Settings stops offering `strict` as if it filtered resources on this run.
pub fn note_resource_filter_unavailable(reason: &str) {
    tracing::warn!("strict resource filtering is unavailable on this run: {reason}");
    RESOURCE_FILTER_UNAVAILABLE.store(true, std::sync::atomic::Ordering::Relaxed);
}

/// Whether `strict` mode's resource filtering is enforced on this platform. Every engine ships
/// a filter — WebView2 interception on Windows, a WebKitGTK content filter on Linux, a
/// `WKContentRuleList` on macOS — so `strict` is offered and enforced everywhere; only a filter
/// that failed to install withdraws it (see [`note_resource_filter_unavailable`]).
pub fn resource_filter_supported() -> bool {
    !RESOURCE_FILTER_UNAVAILABLE.load(std::sync::atomic::Ordering::Relaxed)
}

/// How far the allowlist reaches. `strict` checks every origin; `trusted-site` lets an allowed
/// page load its resources from anywhere but never relaxes the navigation gate.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Policy {
    #[default]
    Strict,
    TrustedSite,
}

impl Policy {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Strict => "strict",
            Self::TrustedSite => "trusted-site",
        }
    }

    /// Reject anything that is not one of the two known modes; there is no third value.
    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim() {
            "strict" => Ok(Self::Strict),
            "trusted-site" => Ok(Self::TrustedSite),
            other => Err(format!(
                "Unknown browser policy {other:?}; expected \"strict\" or \"trusted-site\""
            )),
        }
    }

    /// Navigation is gated identically in both modes.
    pub fn blocks_navigation(self, url: &str, allowed: &[String]) -> bool {
        should_block(url, allowed, false)
    }

    /// Only `strict` blocks resources; `trusted-site` leaves them to the engine.
    pub fn blocks_resource(self, url: &str, allowed: &[String]) -> bool {
        match self {
            Self::Strict => should_block(url, allowed, true),
            Self::TrustedSite => false,
        }
    }
}

/// The WebKit content-blocker rule set that enforces `strict` on the engines without a
/// per-request hook: WebKitGTK compiles it into a user content filter, macOS into a
/// `WKContentRuleList`. It is the JSON form of `should_block(url, allowed, /* resource */
/// true)`: the catch-all block comes first and the exempt rules after it, because an
/// `ignore-previous-rules` action undoes every rule above it in the list — a URL an exempt
/// rule matches keeps loading, everything else is refused.
///
/// The triggers are written in the restricted dialect WebKit's content-extension compiler
/// accepts: no alternation, no non-capturing groups, no bounded repetition, and no pattern
/// that can only match the empty string. The forms used here are the ones WebKit itself
/// generates for domain conditions — `([^/]*\\.)` for subdomains, `[:/]` after the host — plus
/// one rule per scheme where a disjunction would be the natural spelling.
pub fn strict_filter_json(allowed: &[String]) -> String {
    let mut rules: Vec<serde_json::Value> = Vec::new();
    // Everything — every scheme, every host — is blocked first, exactly as `should_block`
    // refuses whatever is not explicitly let through. Every URL contains a lowercase letter
    // (its parsed scheme), and a bare `.*` is rejected by the compiler as a pattern that
    // matches everything, so the class is the catch-all.
    rules.push(serde_json::json!({"trigger": {"url-filter": "[a-z]"}, "action": {"type": "block"}}));
    // Engine-internal documents pass as subresources; a top-level data:/blob: navigation is
    // refused by the navigation gate, not by the filter.
    for scheme in ["data", "blob", "about"] {
        rules.push(exempt_rule(format!("^{scheme}:")));
    }
    for host in allowed {
        // One rule per scheme: the dialect has no alternation. The host matches itself and any
        // dot-separated subdomain, and `[:/]` covers the path separator or a port after it.
        // A URL with userinfo before the host is not exempted (the pattern requires the host
        // right after the scheme or a subdomain dot); that is more refusal than the policy
        // asks for, which is the safe direction.
        for scheme in ["https", "wss"] {
            rules.push(exempt_rule(format!(
                "^{scheme}://([^/]*\\.)*{}[:/]",
                escape_host_pattern(host)
            )));
        }
    }
    serde_json::to_string(&rules).expect("the rule set is plain JSON")
}

/// One `ignore-previous-rules` rule with the given trigger.
fn exempt_rule(url_filter: String) -> serde_json::Value {
    serde_json::json!({"trigger": {"url-filter": url_filter}, "action": {"type": "ignore-previous-rules"}})
}

/// Escape an already-normalized host for the trigger dialect: everything but hostname
/// characters is backslash-escaped, so a literal dot or an IPv6 bracket cannot change what the
/// pattern matches.
fn escape_host_pattern(host: &str) -> String {
    let mut escaped = String::with_capacity(host.len() * 2);
    for character in host.chars() {
        if character.is_ascii_alphanumeric() || character == '-' {
            escaped.push(character);
        } else {
            escaped.push('\\');
            escaped.push(character);
        }
    }
    escaped
}

/// Last saved allowlist, so the resource-request hot path never touches the store.
///
/// Held behind an `Arc` so a request handler clones a pointer instead of the whole list: the
/// Windows filter asks for it on every resource request of every open page.
static ALLOWED: Lazy<Mutex<Arc<Vec<String>>>> = Lazy::new(|| Mutex::new(Arc::default()));
/// The mode in effect, seeded from the store at startup and replaced by [`save_policy`].
///
/// Request handlers consult this instead of the store, so a Settings change applies to a page
/// that is already open on its next request.
static POLICY: Lazy<RwLock<Policy>> = Lazy::new(|| RwLock::new(Policy::default()));
/// Unique blocked hosts, newest first. Per app run, cleared only by allowing a host.
static BLOCKED: Lazy<Mutex<Vec<String>>> = Lazy::new(|| Mutex::new(Vec::new()));
/// Serialises the allowlist read-modify-write. Tauri commands run on a thread pool, so two
/// concurrent add/remove calls could each read the old list and the last save would drop the
/// other's change (or bring a just-removed host back, which fails open at the gate).
static HOSTS_EDIT: Lazy<Mutex<()>> = Lazy::new(|| Mutex::new(()));

/// Accepts a bare host name or a pasted URL and returns a lowercase host name, or `None` when
/// nothing usable is left (empty input, or a single label other than `localhost`).
pub fn normalize_host(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let candidate = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };
    let parsed = Url::parse(&candidate).ok()?;
    let host = parsed.host_str()?.trim_end_matches('.').to_ascii_lowercase();
    // A single label such as `com` would make "this host and its subdomains" allow every site
    // under that suffix. `localhost` is the one bare name a self-hosted server can use.
    // (The frontend's `normalizeAllowedHost` and the mock follow the same rule.)
    (host == "localhost" || host.contains('.')).then_some(host)
}

/// Normalize and dedupe a list of hosts, dropping anything that is not a host name.
pub fn normalize_hosts(hosts: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut normalized: Vec<String> = Vec::new();
    for raw in hosts {
        let Some(host) = normalize_host(&raw) else {
            continue;
        };
        if !normalized.contains(&host) {
            normalized.push(host);
        }
    }
    normalized
}

fn parse_host_list(value: Option<serde_json::Value>) -> Vec<String> {
    value
        .and_then(|value| value.as_array().cloned())
        .map(|items| normalize_hosts(items.iter().filter_map(|item| item.as_str().map(str::to_string))))
        .unwrap_or_default()
}

/// The host of a URL, lowercase and without the trailing dot.
pub fn host_of(url: &str) -> String {
    Url::parse(url)
        .ok()
        .and_then(|parsed| parsed.host_str().map(|host| host.trim_end_matches('.').to_ascii_lowercase()))
        .unwrap_or_default()
}

/// A host matches itself and its subdomains; an entry never matches a parent domain.
pub fn is_allowed_host(host: &str, allowed: &[String]) -> bool {
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    // `host.ends_with(&format!(".{entry}"))` without the per-entry allocation.
    allowed
        .iter()
        .any(|entry| host == *entry || host.strip_suffix(entry.as_str()).is_some_and(|rest| rest.ends_with('.')))
}

/// Only https URLs load; the rule is a host rule, so a port does not change the decision.
pub fn is_allowed_url(url: &str, allowed: &[String]) -> bool {
    let Ok(parsed) = Url::parse(url) else {
        return false;
    };
    if parsed.scheme() != "https" {
        return false;
    }
    let Some(host) = parsed.host_str() else {
        return false;
    };
    is_allowed_host(host, allowed)
}

/// Whether an engine event should be refused. `about:` stays untouched; plain http and ws are
/// refused outright, and https/wss must point at an allowed host (so a page's secure socket to an
/// allowed origin keeps working). `data:`/`blob:` documents are fine as subresources but not as a
/// top-level navigation: the address bar would keep showing the previous URL while generated
/// content paints the page.
///
/// Everything else — `file:`, `javascript:`, a custom scheme, a URL the parser rejects — is
/// refused too: navigation is gated in every mode, so the only schemes that pass without a host
/// check are the engine's own internals.
pub fn should_block(url: &str, allowed: &[String], resource: bool) -> bool {
    let Ok(parsed) = Url::parse(url) else {
        return true;
    };
    match parsed.scheme() {
        "http" | "ws" => true,
        "https" | "wss" => parsed.host_str().map(|host| !is_allowed_host(host, allowed)).unwrap_or(true),
        "about" => false,
        "data" | "blob" => !resource,
        _ => true,
    }
}

fn set_cache(hosts: Vec<String>) -> Vec<String> {
    if let Ok(mut cache) = ALLOWED.lock() {
        *cache = Arc::new(hosts.clone());
    }
    hosts
}

/// A snapshot of the current allowlist from memory. Call [`load_allowed`] first to refresh from
/// the store. The snapshot is shared, so a hot-path caller pays for an `Arc` clone, not the list.
pub fn allowed() -> Arc<Vec<String>> {
    ALLOWED.lock().map(|cache| Arc::clone(&cache)).unwrap_or_default()
}

/// Read the allowlist from the store and refresh the in-memory copy.
pub fn load_allowed(app: &AppHandle) -> Vec<String> {
    let hosts = app
        .store(STORE_FILENAME)
        .ok()
        .map(|store| parse_host_list(store.get(ALLOWED_HOSTS_KEY)))
        .unwrap_or_default();
    set_cache(hosts)
}

/// Decode the stored policy: missing means `strict`, and an unknown or non-string value is an
/// error rather than a silent third mode.
pub fn parse_stored_policy(value: Option<serde_json::Value>) -> Result<Policy, String> {
    match value {
        None => Ok(Policy::default()),
        Some(serde_json::Value::String(raw)) => Policy::parse(&raw),
        Some(other) => Err(format!("Stored browser policy must be a string, found {other}")),
    }
}

/// The policy in effect, without touching the store. Seeded at startup by [`seed_policy`] and
/// replaced by [`save_policy`].
pub fn cached_policy() -> Policy {
    POLICY.read().map(|policy| *policy).unwrap_or_default()
}

fn set_policy_cache(policy: Policy) -> Policy {
    if let Ok(mut cache) = POLICY.write() {
        *cache = policy;
    }
    policy
}

/// Read the policy from the store. A corrupt value falls back to `strict` (the safe mode) and
/// leaves the stored value alone so the user can still see and fix it.
pub fn load_policy(app: &AppHandle) -> Policy {
    let stored = app.store(STORE_FILENAME).ok().and_then(|store| store.get(POLICY_KEY));
    match parse_stored_policy(stored) {
        Ok(policy) => policy,
        Err(error) => {
            tracing::warn!("{error}; using the strict browser policy");
            Policy::default()
        }
    }
}

/// Read the stored policy once at startup into the cache the request handlers use.
pub fn seed_policy(app: &AppHandle) -> Policy {
    set_policy_cache(load_policy(app))
}

/// Whether the cached policy refuses this resource request. Reads no store, so it is safe on
/// the request hot path and follows a Settings change without reopening the page.
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub fn blocks_resource(url: &str, allowed: &[String]) -> bool {
    cached_policy().blocks_resource(url, allowed)
}

/// Persist one of the two known policies; anything else is refused before it touches the store.
/// The cache is replaced only after the store accepted the value, and listeners are told.
pub fn save_policy(app: &AppHandle, raw: &str) -> Result<Policy, String> {
    let policy = Policy::parse(raw)?;
    let store = app.store(STORE_FILENAME).map_err(|error| error.to_string())?;
    store.set(POLICY_KEY, serde_json::json!(policy.as_str()));
    store.save().map_err(|error| error.to_string())?;
    set_policy_cache(policy);
    if let Err(error) = app.emit(POLICY_CHANGED_EVENT, policy.as_str()) {
        tracing::warn!("could not emit the browser policy change: {error}");
    }
    Ok(policy)
}

fn save_allowed(app: &AppHandle, hosts: Vec<String>) -> Result<Vec<String>, String> {
    let hosts = normalize_hosts(hosts);
    let store = app.store(STORE_FILENAME).map_err(|error| error.to_string())?;
    store.set(ALLOWED_HOSTS_KEY, serde_json::json!(hosts));
    store.save().map_err(|error| error.to_string())?;
    Ok(set_cache(hosts))
}

/// Merge the previous release's meeting lists into the allowlist, keeping anything the user
/// already added to the new key and removing the legacy key so the migration runs once.
pub fn merge_allowlist(existing: &[String], legacy: &[String]) -> Vec<String> {
    let mut merged = normalize_hosts(existing.iter().cloned());
    for host in normalize_hosts(legacy.iter().cloned()) {
        if !merged.contains(&host) {
            merged.push(host);
        }
    }
    merged
}

/// One-shot startup migration from `meeting.browserHosts` to `browser.allowedHosts`.
/// Only what the user stored is carried over: there are no seeded defaults.
pub fn migrate(app: &AppHandle) -> Result<(), String> {
    let store = app.store(STORE_FILENAME).map_err(|error| error.to_string())?;
    let existing = parse_host_list(store.get(ALLOWED_HOSTS_KEY));
    let Some(legacy) = store.get(LEGACY_HOSTS_KEY) else {
        set_cache(existing);
        return Ok(());
    };
    let legacy = parse_host_list(Some(legacy));
    let merged = merge_allowlist(&existing, &legacy);
    // Use the merged list even if persisting it fails; the legacy key is retried next launch.
    let merged = set_cache(merged);
    store.set(ALLOWED_HOSTS_KEY, serde_json::json!(merged));
    store.delete(LEGACY_HOSTS_KEY);
    store.save().map_err(|error| error.to_string())?;
    Ok(())
}

/// The unique blocked hosts, newest first.
pub fn blocked_hosts() -> Vec<String> {
    BLOCKED.lock().map(|hosts| hosts.clone()).unwrap_or_default()
}

/// Insert a host at the front unless it is already recorded. Returns whether the list changed.
fn push_blocked(hosts: &mut Vec<String>, host: &str) -> bool {
    let Some(host) = normalize_host(host) else {
        return false;
    };
    if hosts.iter().any(|item| item == &host) {
        return false;
    }
    hosts.insert(0, host);
    true
}

fn emit_blocked(app: &AppHandle) -> Vec<String> {
    let hosts = blocked_hosts();
    if let Err(error) = app.emit(BLOCKED_HOSTS_EVENT, hosts.clone()) {
        tracing::warn!("could not emit the blocked hosts: {error}");
    }
    hosts
}

/// Record a refused host once and publish the registry.
pub fn record_blocked_host(app: &AppHandle, raw: &str) -> Vec<String> {
    let changed = {
        let Ok(mut hosts) = BLOCKED.lock() else {
            return Vec::new();
        };
        push_blocked(&mut hosts, raw)
    };
    if changed {
        emit_blocked(app)
    } else {
        blocked_hosts()
    }
}

fn remove_blocked_host(app: &AppHandle, host: &str) -> bool {
    let removed = {
        let Ok(mut hosts) = BLOCKED.lock() else {
            return false;
        };
        let Some(position) = hosts.iter().position(|item| item == host) else {
            return false;
        };
        hosts.remove(position);
        true
    };
    if removed {
        emit_blocked(app);
    }
    removed
}

/// Add a host to the allowlist and drop it from the blocked registry.
pub fn allow_host(app: &AppHandle, raw: &str) -> Result<Vec<String>, String> {
    // Held from the read to the save, so a concurrent mutation cannot lose this one.
    let _edit = HOSTS_EDIT.lock().map_err(|_| "allowlist state is unavailable".to_string())?;
    let host = normalize_host(raw).ok_or_else(|| format!("Enter a bare host name, not {raw:?}"))?;
    let mut hosts = load_allowed(app);
    if !hosts.contains(&host) {
        hosts.push(host.clone());
    }
    let saved = save_allowed(app, hosts)?;
    remove_blocked_host(app, &host);
    Ok(saved)
}

/// Remove a host from the allowlist; open pages keep what they already loaded until the next
/// navigation, which is then refused and recorded.
pub fn remove_allowed_host(app: &AppHandle, raw: &str) -> Result<Vec<String>, String> {
    let _edit = HOSTS_EDIT.lock().map_err(|_| "allowlist state is unavailable".to_string())?;
    let host = normalize_host(raw).ok_or_else(|| format!("Invalid host {raw:?}"))?;
    let hosts = load_allowed(app);
    save_allowed(app, hosts.into_iter().filter(|item| item != &host).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hosts(items: &[&str]) -> Vec<String> {
        items.iter().map(|item| (*item).to_string()).collect()
    }

    #[test]
    fn matching_is_https_exact_host_or_subdomain() {
        let allowed = hosts(&["example.com"]);
        assert!(is_allowed_url("https://example.com/room/1", &allowed));
        assert!(is_allowed_url("https://meet.example.com/room/1", &allowed));
        assert!(is_allowed_url("https://EXAMPLE.COM:8443/room", &allowed));
        assert!(!is_allowed_url("http://example.com/room/1", &allowed));
        assert!(!is_allowed_url("https://notexample.com/x", &allowed));
        assert!(!is_allowed_url("https://example.com.evil.test/x", &allowed));
        assert!(!is_allowed_url("https://example.org/x", &allowed));
    }

    #[test]
    fn navigation_and_resources_block_http_and_foreign_hosts_only() {
        let allowed = hosts(&["example.com"]);
        assert!(!should_block("https://cdn.example.com/app.js", &allowed, true));
        assert!(should_block("https://cdn.other.test/app.js", &allowed, true));
        // Plain http is refused even from an allowed host.
        assert!(should_block("http://example.com/app.js", &allowed, true));
        // A secure socket keeps working only on an allowed origin.
        assert!(!should_block("wss://meet.example.com/socket", &allowed, true));
        assert!(should_block("wss://other.test/socket", &allowed, true));
        assert!(should_block("ws://meet.example.com/socket", &allowed, true));
        // Generated documents pass as subresources, but a top-level data:/blob: navigation is
        // refused: the address bar would keep showing the previous page's URL.
        assert!(!should_block("about:blank", &allowed, false));
        assert!(!should_block("data:text/plain,hi", &allowed, true));
        assert!(!should_block("blob:https://example.com/abc", &allowed, true));
        assert!(should_block("data:text/html,<script>alert(1)</script>", &allowed, false));
        assert!(should_block("blob:https://example.com/abc", &allowed, false));
        // Only the engine's own internals pass without a host check; every other scheme,
        // including a URL the parser rejects, is refused.
        assert!(should_block("file:///etc/passwd", &allowed, true));
        assert!(should_block("javascript:alert(1)", &allowed, true));
        assert!(should_block("zoommtg://zoom.us/join?confno=1", &allowed, true));
        assert!(should_block("not a url", &allowed, true));
    }

    #[test]
    fn host_normalization_accepts_urls_and_dedupes() {
        let normalized = normalize_hosts(vec![
            " Meet.Example.COM. ".to_string(),
            "https://meet.example.com/path".to_string(),
            "meet.example.com".to_string(),
            "   ".to_string(),
        ]);
        assert_eq!(normalized, hosts(&["meet.example.com"]));
    }

    #[test]
    fn a_bare_label_is_refused_but_localhost_is_allowed() {
        // `com` would allow every `.com` site through the subdomain rule.
        assert_eq!(normalize_host("com"), None);
        assert_eq!(normalize_host("https://com/"), None);
        assert_eq!(normalize_host("localhost"), Some("localhost".to_string()));
        // A name or an address literal with a dot still works.
        assert_eq!(normalize_host("intranet.example"), Some("intranet.example".to_string()));
        assert_eq!(normalize_host("192.168.1.5"), Some("192.168.1.5".to_string()));
    }

    #[test]
    fn migration_keeps_new_and_legacy_hosts_once() {
        let merged = merge_allowlist(
            &hosts(&["new.example.com"]),
            &hosts(&["telemost.yandex.ru", "New.Example.com."]),
        );
        assert_eq!(merged, hosts(&["new.example.com", "telemost.yandex.ru"]));
        assert!(merge_allowlist(&[], &[]).is_empty());
    }

    #[test]
    fn blocked_hosts_are_unique_and_newest_first() {
        let mut blocked = Vec::new();
        assert!(push_blocked(&mut blocked, "first.example.com"));
        assert!(push_blocked(&mut blocked, "second.example.com"));
        assert!(!push_blocked(&mut blocked, "first.example.com"));
        assert_eq!(blocked, hosts(&["second.example.com", "first.example.com"]));
        // The same host arriving through a URL is the same entry.
        assert!(!push_blocked(&mut blocked, "https://second.example.com/path"));
        assert!(!push_blocked(&mut blocked, "   "));
        assert_eq!(blocked.len(), 2);
    }

    #[test]
    fn policy_modes_gate_resources_but_never_navigation() {
        let allowed = hosts(&["example.com"]);
        let third_party = "https://cdn.other.test/app.js";

        // Strict refuses a resource from an origin outside the list.
        assert!(Policy::Strict.blocks_resource(third_party, &allowed));
        // Trusted-site leaves resources to the engine, whatever their origin.
        assert!(!Policy::TrustedSite.blocks_resource(third_party, &allowed));

        // Navigation is refused identically in both modes.
        for policy in [Policy::Strict, Policy::TrustedSite] {
            assert!(policy.blocks_navigation("https://other.test/room", &allowed));
            assert!(policy.blocks_navigation("http://example.com/room", &allowed));
            assert!(!policy.blocks_navigation("https://meet.example.com/room", &allowed));
        }
    }

    #[test]
    fn cached_policy_decides_resource_requests_without_the_store() {
        // The cache is process-wide; put back whatever another test left so this stays isolated.
        let previous = cached_policy();
        let allowed = hosts(&["example.com"]);
        let third_party = "https://cdn.other.test/app.js";

        // No store or AppHandle is involved: the cached mode alone decides.
        set_policy_cache(Policy::Strict);
        assert!(blocks_resource(third_party, &allowed));

        set_policy_cache(Policy::TrustedSite);
        assert!(!blocks_resource(third_party, &allowed));
        // The page's own origin keeps loading in either mode.
        assert!(!blocks_resource("https://example.com/app.js", &allowed));

        set_policy_cache(previous);
    }

    #[test]
    fn stored_policy_defaults_to_strict_and_refuses_unknown_values() {
        assert_eq!(parse_stored_policy(None), Ok(Policy::Strict));
        assert_eq!(parse_stored_policy(Some(serde_json::json!("strict"))), Ok(Policy::Strict));
        assert_eq!(
            parse_stored_policy(Some(serde_json::json!("trusted-site"))),
            Ok(Policy::TrustedSite)
        );
        // No "off", no unknown string, no non-string value.
        assert!(parse_stored_policy(Some(serde_json::json!("off"))).is_err());
        assert!(parse_stored_policy(Some(serde_json::json!(""))).is_err());
        assert!(parse_stored_policy(Some(serde_json::json!(true))).is_err());
        assert!(Policy::parse("nonsense").is_err());
    }

    #[test]
    fn strict_filter_json_is_the_allowlist_in_content_blocker_form() {
        // The exact document: the internal-scheme exemptions, two exempt rules per allowed host
        // (one per scheme — the dialect has no alternation), and the trailing catch-all. Any
        // change here changes what the engines compile.
        // The block comes first; the exemptions after it, because an `ignore-previous-rules`
        // action only undoes the rules above it in the list.
        let expected = serde_json::json!([
            {"trigger": {"url-filter": "[a-z]"}, "action": {"type": "block"}},
            {"trigger": {"url-filter": "^data:"}, "action": {"type": "ignore-previous-rules"}},
            {"trigger": {"url-filter": "^blob:"}, "action": {"type": "ignore-previous-rules"}},
            {"trigger": {"url-filter": "^about:"}, "action": {"type": "ignore-previous-rules"}},
            {"trigger": {"url-filter": "^https://([^/]*\\.)*example\\.com[:/]"}, "action": {"type": "ignore-previous-rules"}},
            {"trigger": {"url-filter": "^wss://([^/]*\\.)*example\\.com[:/]"}, "action": {"type": "ignore-previous-rules"}},
        ]);
        let actual: serde_json::Value =
            serde_json::from_str(&strict_filter_json(&hosts(&["example.com"]))).expect("the filter is valid JSON");
        assert_eq!(actual, expected);
        // An empty allowlist is the three scheme exemptions and one catch-all: strict blocks
        // every resource.
        let empty: serde_json::Value = serde_json::from_str(&strict_filter_json(&[])).unwrap();
        assert_eq!(empty.as_array().map(Vec::len), Some(4));
        // Two hosts, four exempt rules, in the stored order.
        let two: serde_json::Value = serde_json::from_str(&strict_filter_json(&hosts(&["a.example", "b.example"]))).unwrap();
        let filters: Vec<&str> = two
            .as_array()
            .expect("the rule set is an array")
            .iter()
            .filter_map(|rule| rule["trigger"]["url-filter"].as_str())
            .collect();
        assert_eq!(filters.len(), 8);
        assert!(filters.contains(&"^https://([^/]*\\.)*a\\.example[:/]"));
        assert!(filters.contains(&"^wss://([^/]*\\.)*b\\.example[:/]"));
    }

    #[test]
    fn the_filter_json_mirrors_the_resource_decision() {
        // The exempt triggers must let through exactly what `should_block(url, allowed, true)`
        // lets through, so the compiled engines refuse what the Windows handler refuses. The
        // engine matches the URL the parser produced, so the test re-parses each URL first.
        let allowed = hosts(&["example.com"]);
        let rules: Vec<serde_json::Value> =
            serde_json::from_str(&strict_filter_json(&allowed)).expect("the filter is valid JSON");
        let exempt: Vec<regex::Regex> = rules
            .iter()
            .filter(|rule| rule["action"]["type"] == "ignore-previous-rules")
            .filter_map(|rule| rule["trigger"]["url-filter"].as_str())
            .map(|pattern| regex::Regex::new(pattern).expect("the trigger is a valid regex"))
            .collect();
        let catch_all: Vec<&str> = rules
            .iter()
            .filter(|rule| rule["action"]["type"] == "block")
            .filter_map(|rule| rule["trigger"]["url-filter"].as_str())
            .collect();
        assert_eq!(catch_all, vec!["[a-z]"]);
        let urls = [
            "https://example.com/room/1",
            "https://example.com",
            "https://meet.example.com:8443/room",
            "wss://meet.example.com/socket",
            "data:text/plain,hi",
            "blob:https://example.com/abc",
            "about:blank",
            "http://example.com/app.js",
            "ws://meet.example.com/socket",
            "https://notexample.com/x",
            "https://example.com.evil.test/x",
            "https://evil-example.com/x",
            "https://cdn.other.test/app.js",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "zoommtg://zoom.us/join?confno=1",
            "not a url",
        ];
        for raw in urls {
            let normalized = Url::parse(raw)
                .ok()
                .map(|parsed| parsed.to_string())
                .unwrap_or_else(|| raw.to_string());
            let blocked = !exempt.iter().any(|pattern| pattern.is_match(&normalized));
            assert_eq!(
                blocked,
                should_block(raw, &allowed, true),
                "{raw:?}: the filter and the decision function disagree"
            );
        }
    }
}
