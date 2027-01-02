//! report_feedback and `systemiragian feedback` (INK-R128 to INK-R132): one redacted sentence, sent over HTTPS to
//! systemiragian's own feedback server with the account credential in the Authorization header. Nothing is stored or
//! logged here (INK-R134, INK-R138).

use std::sync::LazyLock;
use std::time::Duration;

use regex::{Regex, RegexBuilder};
use serde_json::{json, Value};

use crate::account::{account_credential, held_secrets, AccountDeps};
use crate::config::assert_safe_url;
use crate::redact::redact_encoded;
use crate::rename::Env;

/// The full URL of the feedback endpoint. There is no default: unset means nothing is sent.
pub const FEEDBACK_URL_ENV: &str = "SYSTEMIRAGIAN_FEEDBACK_URL";
pub const SENTENCE_LIMIT: usize = 280;
/// Bound of the caller's input; anything up to it is redacted first and then cut to SENTENCE_LIMIT.
pub const INPUT_LIMIT: usize = 65536;
const REPLY_LIMIT: usize = 1000;
const REPLY_BYTES: usize = 64 * 1024;
const TIMEOUT: Duration = Duration::from_secs(15);
const SIGN_IN: &str = "run: systemiragian auth login";

/// Narrows a loose pattern, or stands for a lookahead: the secret and the text from its start.
type Check = fn(secret: &str, rest: &str) -> bool;

/// Each pattern is (kept)(secret), then what has to follow: only the second group is replaced.
struct Pattern {
    re: Regex,
    check: Option<Check>,
}

fn any(_: &str, _: &str) -> bool {
    true
}

fn pattern(re: &str, check: Check) -> Pattern {
    Pattern {
        re: RegexBuilder::new(re)
            .size_limit(1 << 26)
            .build()
            .expect("a fixed pattern"),
        check: Some(check),
    }
}

fn not_a_word(secret: &str, _: &str) -> bool {
    let word = secret.strip_suffix('.').unwrap_or(secret);
    let mut chars = word.chars();
    let plain = chars.next().is_some_and(|c| c.is_ascii_alphabetic())
        && chars.all(|c| c.is_ascii_lowercase());
    secret.len() >= 20 || !plain
}

/// `user:1234/...` is a host and port, not a password.
fn not_a_port(secret: &str, rest: &str) -> bool {
    let after = &rest[secret.find(':').map_or(0, |at| at + 1)..];
    let digits = after.bytes().take_while(u8::is_ascii_digit).count();
    let ends = after[digits..]
        .chars()
        .next()
        .is_none_or(|c| matches!(c, '/' | '?' | '#') || c.is_whitespace());
    !((1..=5).contains(&digits) && ends)
}

fn has_a_digit(secret: &str, _: &str) -> bool {
    secret.chars().take(257).any(|c| c.is_ascii_digit())
}

fn mixed(secret: &str, _: &str) -> bool {
    secret.bytes().any(|b| b.is_ascii_lowercase())
        && secret.bytes().any(|b| b.is_ascii_uppercase())
        && secret.bytes().any(|b| b.is_ascii_digit())
}

static PATTERNS: LazyLock<Vec<Pattern>> = LazyLock::new(|| {
    vec![
        // Known key prefixes. Not after a letter or digit, so "parse_test_results" stays.
        pattern(
            r"(^|[^A-Za-z0-9])((?:gh[pousr]_|github_pat_|glpat-|atb_|ato_|atc_|atk_|se_live_|se_test_|xox[abprs]-)[A-Za-z0-9_.-]{6,})",
            any,
        ),
        pattern(r"(^|[^A-Za-z0-9])(sk-[A-Za-z0-9_-]{8,})", any),
        pattern(
            r"()(npm_[A-Za-z0-9]{30,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,})",
            any,
        ),
        // JSON web tokens.
        pattern(
            r"(^|[^A-Za-z0-9_-])(eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]*)*)",
            any,
        ),
        // Authorization header values, to the end of the line.
        pattern(
            r#"(?i)((?:authorization|x-access-token|private-token|x-api-key)["']?\s*[:=]\s*)([^\r\n}]+)"#,
            any,
        ),
        // Bearer and Basic values; an ordinary word ("Bearer authentication") is left alone.
        pattern(
            r"(?i)((?:Bearer|Basic)(?:\s|\+)+)([A-Za-z0-9._~+/=-]{8,})",
            not_a_word,
        ),
        // URL credentials: user info before the @, and scheme-less user:password@host.
        pattern(r"(//)([^\s/?#]+)@", any),
        pattern(r"(//)([^\s/:@]+:\S{1,512})@", not_a_port),
        pattern(
            r#"(^|[\s("'`<\[=])([A-Za-z0-9._-]{1,128}:[^\s@/]{1,256})@[A-Za-z0-9\[]"#,
            any,
        ),
        // Named values. A quoted value is replaced whole; key=... and label: ... need no digit.
        pattern(
            r#"(?i)((?:token|secret|password|passwd|pwd|ticket|signature|key)["']?\s*[:=]\s*")((?:\\.|[^"\\\r\n]){4,})""#,
            any,
        ),
        pattern(
            r#"(?i)((?:token|secret|password|passwd|pwd|ticket|signature|key)["']?\s*[:=]\s*')([^'\r\n]{4,})'"#,
            any,
        ),
        pattern(
            r#"(?i)((?:token|secret|password|passwd|pwd|ticket|signature|sig|key)["']?\s*=\s*["']?)([^\s&"',;]{4,})"#,
            any,
        ),
        pattern(
            r#"(?i)((?:token|secret|password|passwd|pwd|ticket|key):\s*)([^\s,;"']{8,})"#,
            any,
        ),
        pattern(
            r#"(?i)((?:password|passwd|pwd)(?::\s*|\s+is\s+))([^\s,;"']{4,})"#,
            any,
        ),
        pattern(
            r"(?i)((?:token|secret|ticket|key)(?:\s+:\s*|\s+(?:is\s+)?))([^\s,;]{8,})",
            has_a_digit,
        ),
        // Unprefixed keys and tickets: long hex, or long text mixing lower case, upper case and digits.
        pattern(r"()([0-9a-fA-F]{32,})", any),
        pattern(r"()([A-Za-z0-9_+=-]{24,})", mixed),
    ]
});

/// The secret ranges of `text`, in UTF-16 code units.
fn pattern_spans(text: &[u16]) -> Vec<(usize, usize)> {
    // A lone surrogate becomes U+FFFD, which is also one code unit, so offsets hold.
    let s = String::from_utf16_lossy(text);
    // The UTF-16 offset of every byte offset that starts a character.
    let mut unit = vec![0; s.len() + 1];
    let mut n = 0;
    for (i, c) in s.char_indices() {
        unit[i] = n;
        n += c.len_utf16();
    }
    unit[s.len()] = n;
    let mut spans = Vec::new();
    for p in PATTERNS.iter() {
        let mut at = 0;
        while at <= s.len() {
            let Some(m) = p.re.captures_at(&s, at) else {
                break;
            };
            let (Some(all), Some(secret)) = (m.get(0), m.get(2)) else {
                break;
            };
            if p.check
                .is_none_or(|ok| ok(secret.as_str(), &s[secret.start()..]))
            {
                spans.push((unit[secret.start()], unit[secret.end()]));
                at = secret.end().max(all.start() + 1);
            } else if m.get(1).is_some_and(|kept| kept.is_empty()) {
                // A bare run: what fails for the whole run fails for every end of it. Going on one byte at a time
                // would take quadratic time on a long run.
                at = secret.end();
            } else {
                at = all.start() + 1;
            }
            while !s.is_char_boundary(at.min(s.len())) {
                at += 1;
            }
        }
    }
    spans
}

fn usable(secrets: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for s in secrets {
        let s = s.trim().to_owned();
        if s.encode_utf16().count() >= 4 && !out.contains(&s) {
            out.push(s);
        }
    }
    out
}

/// INK-R131: every key, token, ticket, Authorization value, URL credential and stored credential is replaced.
pub fn redact_sentence(text: &str, secrets: &[String]) -> String {
    redact_encoded(text, &usable(secrets.iter().cloned()), pattern_spans)
}

/// `text` is the one reply line of both surfaces; `exit` is the CLI exit code (INK-R26).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Outcome {
    pub sent: bool,
    pub exit: u8,
    pub text: String,
}

pub fn not_sent(why: &str, exit: u8) -> Outcome {
    Outcome {
        sent: false,
        exit,
        text: format!("Not sent: {why}; nothing was stored."),
    }
}

/// INK-R132: once a request has started, the server may have received it even without a readable reply.
fn uncertain(why: &str) -> Outcome {
    Outcome {
        sent: false,
        exit: 1,
        text: format!("Delivery unconfirmed: {why}; the sentence may have been received."),
    }
}

fn lost(e: &reqwest::Error) -> Outcome {
    uncertain(if e.is_timeout() {
        "the feedback server timed out"
    } else {
        "the feedback server connection failed or its reply could not be read"
    })
}

pub async fn report_feedback(sentence: &str, env: &Env, account: &AccountDeps) -> Outcome {
    let input = sentence.trim();
    if input.is_empty() {
        return not_sent("the sentence is empty", 2);
    }
    if sentence.encode_utf16().count() > INPUT_LIMIT {
        return not_sent(&format!("the input is over {INPUT_LIMIT} characters"), 2);
    }
    let Some(raw) = env
        .get(FEEDBACK_URL_ENV)
        .map(|v| v.trim())
        .filter(|v| !v.is_empty())
    else {
        return not_sent(
            &format!("no feedback server is configured (set {FEEDBACK_URL_ENV})"),
            1,
        );
    };
    // INK-R22, before any credential is read.
    let Ok(url) = assert_safe_url(raw) else {
        return not_sent(
            &format!("{FEEDBACK_URL_ENV} must be an https URL (plain http only for loopback) without a user name or password"),
            1,
        );
    };
    // No error text below is repeated: it may quote a header, a URL or a credential (INK-R138).
    let unusable = || {
        not_sent(
            &format!("the account sign-in could not be used ({SIGN_IN})"),
            1,
        )
    };
    // A refresh replaces tokens that may be in the sentence, so the old ones are read first.
    let Ok(mut held) = held_secrets(account) else {
        return unusable();
    };
    let Ok(bearer) = account_credential(account).await else {
        return unusable();
    };
    let Ok(after) = held_secrets(account) else {
        return unusable();
    };
    held.extend(after);
    let held = usable(held);
    let Some(bearer) = bearer.filter(|b| !b.is_empty()) else {
        return not_sent(&format!("you are not signed in ({SIGN_IN})"), 1);
    };
    // Redact before cutting, so a secret across the limit cannot leave a part behind.
    let clean: String = redact_sentence(input, &held)
        .chars()
        .take(SENTENCE_LIMIT)
        .collect();
    // The credential never follows a redirect.
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(TIMEOUT)
        .build();
    let Ok(client) = client else {
        return not_sent("the feedback server could not be reached", 1);
    };
    let sent = client
        .post(url)
        .bearer_auth(bearer)
        .header("content-type", "application/json")
        .header("accept", "application/json")
        .body(json!({ "sentence": clean }).to_string())
        .send()
        .await;
    let mut response = match sent {
        Ok(r) => r,
        Err(e) => return lost(&e),
    };
    match response.status().as_u16() {
        200 => {}
        401 | 403 => {
            return not_sent(
                &format!("the feedback server refused the account sign-in ({SIGN_IN})"),
                1,
            )
        }
        status => return not_sent(&format!("the feedback server answered {status}"), 1),
    }
    let mut body = Vec::new();
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) if body.len() + chunk.len() <= REPLY_BYTES => {
                body.extend_from_slice(&chunk)
            }
            Ok(Some(_)) => return uncertain("the feedback server gave no readable reply"),
            Ok(None) => break,
            Err(e) => return lost(&e),
        }
    }
    let Ok(reply) = serde_json::from_slice::<Value>(&body) else {
        return uncertain("the feedback server connection failed or its reply could not be read");
    };
    match reply["text"].as_str() {
        Some(text) if !text.trim().is_empty() && text.encode_utf16().count() <= REPLY_LIMIT => {
            // INK-R132: unchanged, except that it stays one line and never repeats a stored credential.
            let mut line = String::with_capacity(text.len());
            let mut control = false;
            for c in text.chars() {
                if !c.is_control() {
                    line.push(c);
                } else if !control {
                    line.push(' ');
                }
                control = c.is_control();
            }
            Outcome {
                sent: true,
                exit: 0,
                text: redact_encoded(&line, &held, |_| Vec::new()),
            }
        }
        _ => uncertain("the feedback server gave no readable reply"),
    }
}
