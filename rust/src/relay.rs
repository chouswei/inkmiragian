//! desk_call checks (INK-R11, R12, R17, R21): one allowlisted read-only call, with no repo, git or key detail in the
//! arguments, and no held secret in the reply.

use std::sync::LazyLock;

use regex::Regex;
use serde_json::{Map, Value};

use crate::errors::{scrub, Error, Refusal, RefusalCode};

const BLOCKED_WORDS: &[&str] = &[
    "repo",
    "repository",
    "repos",
    "branch",
    "remote",
    "git",
    "github",
    "gitlab",
    "token",
    "secret",
    "password",
    "passwd",
    "credential",
    "credentials",
    "authorization",
    "auth",
    "apikey",
    "deskkey",
    "key",
    "ssh",
    "pat",
    "commit",
];
const BLOCKED_SUBSTRINGS: &[&str] = &[
    "repo",
    "branch",
    "git",
    "token",
    "secret",
    "passw",
    "credential",
    "authoriz",
    "apikey",
    "deskkey",
    "bearer",
    "jwt",
    "cookie",
    "ssh",
    "commit",
];

fn re(p: &str) -> Regex {
    Regex::new(p).expect("a fixed pattern")
}
static CAMEL: LazyLock<Regex> = LazyLock::new(|| re(r"([a-z0-9])([A-Z])"));
static GIT_URL: LazyLock<Regex> = LazyLock::new(|| {
    re(r"(?i-u)(github\.com|gitlab\.com|bitbucket\.org|git@[\w.-]+:|\.git\b|ssh://|git://)")
});
static SECRET_VALUE: LazyLock<Regex> = LazyLock::new(|| {
    re(r"(?-u:\b)(ghp_|gho_|ghs_|ghu_|github_pat_|glpat-|atb_|se_live_|sk-)[A-Za-z0-9_-]{8,}")
});
static TOOL_NAME: LazyLock<Regex> = LazyLock::new(|| re(r"^[A-Za-z][A-Za-z0-9_.-]{0,63}$"));

fn blocked_name(k: &str) -> bool {
    let words = CAMEL.replace_all(k, "${1} ${2}").to_lowercase();
    let flat: String = k
        .to_lowercase()
        .chars()
        .filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        .collect();
    words
        .split(|c: char| !(c.is_ascii_lowercase() || c.is_ascii_digit()))
        .any(|w| BLOCKED_WORDS.contains(&w))
        || BLOCKED_SUBSTRINGS.iter().any(|s| flat.contains(s))
}

fn usage(message: String) -> Refusal {
    Refusal::new(RefusalCode::Usage, message)
}

fn scan(v: &Value, path: &str) -> Result<(), Refusal> {
    match v {
        Value::String(s) if GIT_URL.is_match(s) || SECRET_VALUE.is_match(s) => {
            let at = if path.is_empty() { "input" } else { path };
            Err(usage(format!(
                "{at} looks like a repo URL or a credential; a desk never gets repo or git details"
            )))
        }
        Value::Array(items) => items
            .iter()
            .enumerate()
            .try_for_each(|(i, x)| scan(x, &format!("{path}[{i}]"))),
        Value::Object(map) => scan_map(map, path),
        _ => Ok(()),
    }
}

fn scan_map(map: &Map<String, Value>, path: &str) -> Result<(), Refusal> {
    for (k, x) in map {
        if blocked_name(k) {
            return Err(usage(format!(
                "argument name \"{k}\" is not sent to a desk (repo, branch, git and key fields are blocked)"
            )));
        }
        let next = if path.is_empty() {
            k.clone()
        } else {
            format!("{path}.{k}")
        };
        scan(x, &next)?;
    }
    Ok(())
}

/// A usage refusal when the arguments carry repo, branch, git or key material.
pub fn assert_relay_input(args: &Map<String, Value>) -> Result<(), Refusal> {
    scan_map(args, "")
}

/// Replaces any held secret (and key-shaped strings) in a reply (INK-R17).
pub fn redact(v: &Value, secrets: &[&str]) -> Result<Value, Error> {
    serde_json::from_str(&scrub(&crate::redact::js_stringify(v), secrets))
        .map_err(|_| Error::Failed("the reply could not be redacted".to_owned()))
}

/// Everything desk_call checks without a desk (INK-R11, R38): stub adapter, tool name, allowlist, arguments.
pub fn assert_relay_allowed(
    adapter: &str,
    read_only: &[&str],
    tool: &str,
    args: &Map<String, Value>,
) -> Result<(), Refusal> {
    if adapter != "sysmledge" && read_only.is_empty() {
        return Err(Refusal::new(
            RefusalCode::AdapterStub,
            format!("the {adapter} adapter is an interface stub in v1"),
        ));
    }
    if !TOOL_NAME.is_match(tool) {
        return Err(usage("tool name is not valid".to_owned()));
    }
    if !read_only.contains(&tool) {
        return Err(Refusal::new(
            RefusalCode::NotReadOnly,
            format!(
                "\"{tool}\" is not on the {adapter} read-only allowlist ({})",
                read_only.join(", ")
            ),
        ));
    }
    assert_relay_input(args)
}
