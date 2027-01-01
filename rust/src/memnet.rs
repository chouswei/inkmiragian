//! INK-R83, INK-R89: the MemNet verbs both digests use. Each goes through [`Gateway`] (INK-R142).

use std::path::Path;

use regex::Regex;
use serde_json::{Map, Value};

use crate::errors::{Error, Refusal, RefusalCode};
use crate::gateway::{Gateway, Reply};
use crate::store::write_private;

const BATCH_LINES: usize = 1000;
const BATCH_BYTES: usize = 1_000_000;
const TTL_MINUTES: &str = "1440";

/// The graph a digest writes: its name in messages and the SCHEMA map lines its labels need.
pub struct Kind {
    pub name: &'static str,
    pub schema: Vec<String>,
}

pub fn schema_line(label: &str, props: &[&str]) -> String {
    format!(
        "SCHEMA {label} ; fields=key {} src gen stale recycle",
        props.join(" ")
    )
}

fn strings(args: &[&str]) -> Vec<String> {
    args.iter().map(|s| (*s).to_owned()).collect()
}

fn capture(pattern: &str, text: &str) -> Option<String> {
    Regex::new(pattern)
        .ok()?
        .captures(text)
        .map(|c| c[1].to_owned())
}

pub fn error_code(r: &Reply) -> Option<String> {
    capture(r"@ERR:\s*([a-z_]{1,48})\b", &r.stderr)
}

fn unavailable(message: impl Into<String>) -> Error {
    Refusal::new(RefusalCode::MemnetUnavailable, message).into()
}

pub fn check(r: &Reply, kind: &Kind) -> Result<(), Error> {
    if r.exit_code == 0 && capture(r"\b(fail=[1-9])", &r.stderr).is_none() {
        return Ok(());
    }
    match error_code(r).as_deref() {
        Some("unknown_tag") => Err(Refusal::new(
            RefusalCode::SchemaMissing,
            format!(
                "the MemNet session lacks a {} label; open it with these SCHEMA map lines:\n{}",
                kind.name,
                kind.schema.join("\n")
            ),
        )
        .into()),
        code => Err(unavailable(format!(
            "MemNet refused the request ({})",
            code.unwrap_or("no error code")
        ))),
    }
}

pub async fn open_session(g: &Gateway, kind: &Kind) -> Result<String, Error> {
    let mut args = strings(&["session", "open"]);
    for line in &kind.schema {
        args.extend(["--map".to_owned(), line.clone()]);
    }
    args.extend(strings(&["--ttl", TTL_MINUTES]));
    let r = g.send(&args, "").await?;
    match capture(r"(?m)^@SESSION: ([^|\s]+)\|", &r.stdout) {
        Some(id) if r.exit_code == 0 => Ok(id),
        _ => Err(Refusal::new(
            RefusalCode::SessionRequired,
            format!(
                "no MemNet session could be opened ({}); nothing was written",
                error_code(&r).as_deref().unwrap_or("no session id")
            ),
        )
        .into()),
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Limits {
    pub row_cap: usize,
    pub rows: usize,
}

/// The session's row cap and use, or None when the session is gone. Raising the cap is asked for first.
pub async fn session_rows(
    g: &Gateway,
    session: &str,
    kind: &Kind,
) -> Result<Option<Limits>, Error> {
    let gone = |r: &Reply| {
        matches!(
            error_code(r).as_deref(),
            Some("session_not_found" | "session_expired")
        )
    };
    let mut r = g
        .send(
            &strings(&[
                "session",
                "set-limits",
                "--raise-rows",
                "--session",
                session,
            ]),
            "",
        )
        .await?;
    if r.exit_code != 0 && !gone(&r) {
        r = g
            .send(&strings(&["session", "limits", "--session", session]), "")
            .await?;
    }
    if r.exit_code != 0 && gone(&r) {
        return Ok(None);
    }
    check(&r, kind)?;
    let stat = |name: &str| {
        capture(&format!(r"(?m)^@STAT: {name}\|(\d+)\|"), &r.stdout)
            .and_then(|v| v.parse::<usize>().ok())
    };
    match (stat("max_rows"), stat("rows")) {
        (Some(row_cap), Some(rows)) => Ok(Some(Limits { row_cap, rows })),
        _ => Err(unavailable("MemNet did not report the session's row cap")),
    }
}

fn control(c: char) -> bool {
    matches!(c, '\u{0}'..='\u{1f}' | '\u{7f}'..='\u{9f}' | '\u{2028}' | '\u{2029}')
}

pub fn quote(v: &str) -> String {
    let escaped = v
        .replace('\\', "\\\\")
        .replace('\'', "\\'")
        .replace('\n', "\\n")
        .replace('\r', "\\r")
        .replace('\t', "\\t");
    format!("'{}'", escaped.replace(control, ""))
}

/// What MemNet ends up holding: no control characters, and nothing that ends a MERGE pattern.
pub fn held(v: &str) -> String {
    let kept = v.replace(|c| control(c) && !matches!(c, '\t' | '\n' | '\r'), "");
    let mut out = String::with_capacity(kept.len());
    let chars = kept.char_indices();
    for (i, c) in chars {
        let closes = c == '}'
            && kept[i + 1..]
                .trim_start_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
                .starts_with(')');
        out.push(if closes { ']' } else { c });
    }
    out
}

pub fn pattern(name: &str, label: &str, key: &str) -> String {
    format!("({name}:{label} {{key:{}}})", quote(key))
}

pub fn merge<'a>(
    label: &str,
    key: &str,
    props: impl IntoIterator<Item = (&'a str, &'a str)>,
) -> String {
    let set: Vec<String> = props
        .into_iter()
        .map(|(k, v)| format!("n.{k} = {}", quote(&held(v))))
        .collect();
    format!("MERGE {} SET {}", pattern("n", label, key), set.join(", "))
}

pub async fn mutate(
    g: &Gateway,
    session: &str,
    lines: &[String],
    dry_run: bool,
    kind: &Kind,
) -> Result<(), Error> {
    let mut args = strings(&[
        "mutate",
        "--stdin",
        "--allow-new-relation",
        "--session",
        session,
    ]);
    if dry_run {
        args.push("--dry-run".to_owned());
    }
    let mut batch: Vec<&str> = Vec::new();
    let mut bytes = 0;
    for line in lines {
        let n = line.len() + 1;
        if (batch.len() >= BATCH_LINES || bytes + n > BATCH_BYTES) && !batch.is_empty() {
            check(
                &g.send(&args, &format!("{}\n", batch.join("\n"))).await?,
                kind,
            )?;
            batch.clear();
            bytes = 0;
        }
        batch.push(line);
        bytes += n;
    }
    if !batch.is_empty() {
        check(
            &g.send(&args, &format!("{}\n", batch.join("\n"))).await?,
            kind,
        )?;
    }
    Ok(())
}

/// Every row of a paged read. A relation the session has never held gives no rows.
pub async fn read(
    g: &Gateway,
    session: &str,
    query: &str,
    cap: usize,
    kind: &Kind,
) -> Result<Vec<Value>, Error> {
    let mut rows = Vec::new();
    let mut page = strings(&["--paged"]);
    loop {
        let mut args = strings(&["query", "gql-read", "--query", query, "--session", session]);
        args.append(&mut page);
        let r = g.send(&args, "").await?;
        if r.exit_code != 0 && error_code(&r).as_deref() == Some("unknown_relation") {
            return Ok(rows);
        }
        check(&r, kind)?;
        let mut cursor = "-".to_owned();
        for line in r.stdout.split('\n') {
            if line.starts_with("@ROW: ") {
                let json = line.split_once('|').map_or(line, |(_, j)| j);
                rows.push(
                    serde_json::from_str(json)
                        .map_err(|_| unavailable("MemNet sent a row that is not JSON"))?,
                );
            } else if line.starts_with("@STAT: read_cursor|") {
                cursor = line.split('|').nth(1).unwrap_or("-").to_owned();
            }
        }
        if cursor == "-" {
            return Ok(rows);
        }
        if rows.len() > cap {
            return Err(unavailable(
                "MemNet returned more rows than a session holds",
            ));
        }
        page = vec!["--cursor".to_owned(), cursor];
    }
}

/// The session kept for one target and document.
pub fn kept_session(dir: &Path, file: &str, slot: &str) -> Option<String> {
    kept_sessions(dir, file)
        .get(slot)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

fn kept_sessions(dir: &Path, file: &str) -> Map<String, Value> {
    std::fs::read(dir.join(file))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

pub fn keep_session(dir: &Path, file: &str, slot: &str, id: &str) -> Result<(), Error> {
    let mut all = kept_sessions(dir, file);
    all.insert(slot.to_owned(), Value::from(id));
    write_private(dir, file, &Value::Object(all).to_string())?;
    Ok(())
}
