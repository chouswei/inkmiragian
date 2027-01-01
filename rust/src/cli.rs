//! The CLI (INK-R04, R26): a thin layer over the same operations as the MCP tools. Results are compact JSON on stdout,
//! human prompts go to stderr. Exit codes: 0 ok, 1 drifted or refused, 2 usage or another caller input error.

use std::collections::HashMap;
use std::io::{Read as _, Write as _};
use std::path::PathBuf;

use serde::Serialize;
use serde_json::{json, Map, Value};

use crate::account::{self, DeskKeyLogin};
use crate::app::{self, Deps, DeskOp, RepoFs};
use crate::circuit;
use crate::config::DEFAULT_ACCOUNT_HOST;
use crate::core::PullOpts;
use crate::errors::{error_body, Error, Refusal, RefusalCode};
use crate::mcp;
use crate::mechanism;
use crate::rename::{env_var, stderr_say, Env, EnvSuffix};

const USAGE: &str = include_str!("usage.txt");

const BOOL_FLAGS: &[&str] = &[
    "with-token",
    "dry-run",
    "no-pr",
    "all",
    "no-open",
    "write",
    "prune",
    "ticket-stdin",
    "cross-check-urdf",
    "stage",
    "include-step",
    "include-renders",
    "current",
    "serve",
];
/// Flags that may be given more than once; the values are joined with a comma.
const LIST_FLAGS: &[&str] = &["node-kind", "edge-kind"];

fn usage_error(message: impl Into<String>) -> Error {
    Refusal::new(RefusalCode::Usage, message).into()
}

/// A line on stdout. A closed pipe is not a failure of the command.
fn out(line: &str) {
    let _ = writeln!(std::io::stdout().lock(), "{line}");
}

fn print<T: Serialize>(v: &T) {
    out(&serde_json::to_string(v).unwrap_or_default());
}

/// `{"ok":true, ...fields}`.
fn print_ok<T: Serialize>(v: &T) {
    let mut body = Map::new();
    body.insert("ok".to_owned(), Value::Bool(true));
    if let Ok(Value::Object(fields)) = serde_json::to_value(v) {
        body.extend(fields);
    }
    print(&body);
}

fn stdin_text() -> Result<String, Error> {
    let mut bytes = Vec::new();
    std::io::stdin()
        .lock()
        .take(1 << 20)
        .read_to_end(&mut bytes)?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

#[derive(Default)]
struct Parsed {
    pos: Vec<String>,
    flags: HashMap<String, Option<String>>,
}

impl Parsed {
    fn pos(&self, i: usize) -> Option<&str> {
        self.pos
            .get(i)
            .map(String::as_str)
            .filter(|s| !s.is_empty())
    }
    fn has(&self, k: &str) -> bool {
        self.flags.contains_key(k)
    }
    fn flag(&self, k: &str) -> Option<&str> {
        self.flags.get(k).and_then(Option::as_deref)
    }
    fn text(&self, k: &str) -> Option<String> {
        self.flag(k).map(str::to_owned)
    }
    fn only(&self, known: &[&str]) -> bool {
        self.flags.keys().all(|k| known.contains(&k.as_str()))
    }
}

fn parse(argv: &[String]) -> Result<Parsed, Error> {
    let mut p = Parsed::default();
    let mut args = argv.iter();
    while let Some(a) = args.next() {
        let Some(k) = a.strip_prefix("--") else {
            p.pos.push(a.clone());
            continue;
        };
        if BOOL_FLAGS.contains(&k) {
            p.flags.insert(k.to_owned(), None);
            continue;
        }
        let Some(v) = args.next() else {
            // INK-R49: in --name=value the value may be a secret, so only the name is repeated.
            let name = k.split('=').next().unwrap_or_default();
            return Err(usage_error(format!("--{name} needs a value")));
        };
        let value = match p.flag(k) {
            Some(before) if LIST_FLAGS.contains(&k) => format!("{before},{v}"),
            _ => v.clone(),
        };
        p.flags.insert(k.to_owned(), Some(value));
    }
    Ok(p)
}

/// INK-R41: --help, -h or help anywhere a flag may be (not as the value of another flag).
fn wants_help(argv: &[String]) -> bool {
    if argv.first().is_some_and(|a| a == "help") {
        return true;
    }
    let mut args = argv.iter();
    while let Some(a) = args.next() {
        if a == "--help" || a == "-h" {
            return true;
        }
        if a.strip_prefix("--")
            .is_some_and(|k| !BOOL_FLAGS.contains(&k))
        {
            args.next(); // skip the flag's value
        }
    }
    false
}

fn deps(env: &Env) -> Result<Deps, Error> {
    let cwd = std::env::current_dir()?;
    app::default_deps(cwd, env, stderr_say())
}

/// INK-R129: parsed apart from the flags, so a sentence may start with "--". No argument is ever echoed. Sending is
/// not ported yet.
fn feedback(args: &[String]) -> u8 {
    let separated = args.first().is_some_and(|a| a == "--");
    let rest = &args[usize::from(separated)..];
    let flag_like = rest.first().is_some_and(|a| {
        a.strip_prefix("--")
            .is_some_and(|k| !k.contains(char::is_whitespace))
    });
    let (why, exit) = if rest.len() > 1 || (!separated && flag_like) {
        (
            "give the sentence as one quoted argument or on standard input, and no flags",
            2,
        )
    } else {
        (
            "feedback is not yet ported to the Rust release; use the Node release",
            1,
        )
    };
    out(&format!("Not sent: {why}; nothing was stored."));
    exit
}

/// Runs one command line (without the program name) and returns the exit code.
pub async fn run(argv: &[String], env: &Env) -> u8 {
    let mut secrets: Vec<String> = Vec::new();
    match command(argv, env, &mut secrets).await {
        Ok(code) => code,
        Err(e) => {
            let secrets: Vec<&str> = secrets.iter().map(String::as_str).collect();
            let body = error_body(&e, &secrets);
            print(&body);
            // INK-R105: refusals that mean the caller asked for something that is not there.
            let input = [
                "usage",
                "unsupportedView",
                "nodeNotFound",
                "unknownKindFilter",
            ];
            if input.contains(&body.code.as_str()) {
                2
            } else {
                1
            }
        }
    }
}

async fn command(argv: &[String], env: &Env, secrets: &mut Vec<String>) -> Result<u8, Error> {
    if wants_help(argv) {
        // INK-R41: stdout, exit 0, before flag parsing and before any dependency is opened.
        out(USAGE.trim_end());
        return Ok(0);
    }
    if argv.first().is_some_and(|a| a == "feedback") {
        return Ok(feedback(&argv[1..]));
    }
    let p = parse(argv)?;
    let usage = || usage_error(USAGE.trim_end());
    let Some(a) = p.pos(0) else {
        eprintln!("{}", USAGE.trim_end());
        return Ok(2);
    };
    let b = p.pos(1);

    if a == "stamp" && b == Some("verify") {
        // Local only: no deps, no network, no token (INK-R10).
        let fs = RepoFs {
            root: PathBuf::from("."),
        };
        let files = &p.pos[2..];
        let r = app::verify_stamp(&fs, files, p.flag("stamp"))?;
        print(&r);
        return Ok(match (&r["ok"], r["code"].as_str()) {
            (Value::Bool(true), _) => 0,
            (_, Some("usage")) => 2,
            _ => 1,
        });
    }
    if a == "schematic" && b == Some("digest") {
        // INK-R58: refused for dry runs and writes; no deps, key store or token, and no Node process.
        if p.pos(2).is_none() || p.pos.len() > 3 || p.flag("doc").is_none_or(str::is_empty) {
            return Err(usage());
        }
        if p.has("write") && p.has("dry-run") {
            return Err(usage_error("give --dry-run or --write, not both"));
        }
        return Err(app::not_yet_ported("schematic digest").into());
    }

    let deps = deps(env)?;
    *secrets = app::held(&deps)?;
    match a {
        "mcp" => {
            let input = tokio::io::BufReader::new(tokio::io::stdin());
            mcp::serve(&deps, input, tokio::io::stdout()).await?;
            Ok(0)
        }
        "auth" => auth(&deps, &p, b, secrets).await,
        "mechanism" if b == Some("digest") => {
            let known = [
                "doc",
                "session",
                "dry-run",
                "write",
                "prune",
                "cross-check-urdf",
                "stage",
                "project",
            ];
            secrets.extend(p.text("session"));
            if p.pos(2).is_none()
                || p.pos.len() > 3
                || p.flag("doc").is_none_or(str::is_empty)
                || !p.only(&known)
            {
                return Err(usage());
            }
            if p.has("write") && p.has("dry-run") {
                return Err(usage_error("give --dry-run or --write, not both"));
            }
            let text = |k: &str| p.flag(k).map(str::to_owned);
            let input = mechanism::Input {
                file_path: p.pos(2).unwrap_or_default().to_owned(),
                doc_key: text("doc").unwrap_or_default(),
                session_key: text("session").filter(|s| !s.is_empty()),
                dry_run: !p.has("write"),
                prune: p.has("prune"),
                cross_check_urdf: p.has("cross-check-urdf"),
                stage_to_solidleaf: p.has("stage"),
                solidleaf_project: text("project"),
            };
            print(&mechanism::digest(&deps, &input).await?);
            Ok(0)
        }
        "circuit" if b == Some("digest") => {
            let known = [
                "doc",
                "operation",
                "session",
                "dry-run",
                "write",
                "prune",
                "include-step",
                "include-renders",
                "stage",
                "project",
                "proposal",
                "export-fabrication",
            ];
            secrets.extend(p.text("session"));
            let operations = [
                "digest",
                "readBack",
                "previewForwardUpdate",
                "applyForwardUpdate",
            ];
            if p.pos(2).is_none()
                || p.pos.len() > 3
                || p.flag("doc").is_none_or(str::is_empty)
                || !p.only(&known)
                || p.flag("operation")
                    .is_some_and(|o| !operations.contains(&o))
            {
                return Err(usage());
            }
            if p.has("write") && p.has("dry-run") {
                return Err(usage_error("give --dry-run or --write, not both"));
            }
            let text = |k: &str| p.flag(k).map(str::to_owned);
            let input = circuit::Input {
                file_path: p.pos(2).unwrap_or_default().to_owned(),
                doc_key: text("doc").unwrap_or_default(),
                operation: text("operation"),
                session: text("session").filter(|s| !s.is_empty()),
                dry_run: Some(!p.has("write")),
                prune: p.has("prune"),
                include_step: p.has("include-step"),
                include_renders: p.has("include-renders"),
                stage_to_copperleaf: p.has("stage"),
                copperleaf_project: text("project"),
                forward_proposal_id: text("proposal"),
                export_fabrication_to: text("export-fabrication"),
            };
            // A one-shot command cannot hold a preview open, so it is closed again.
            let mut forwards = circuit::Forwards::new();
            let result = circuit::digest(&deps, &input, &mut forwards).await;
            circuit::close_held_previews(&mut forwards).await;
            print(&result?);
            Ok(0)
        }
        "desk" => desk(&deps, &p, b).await,
        "view" => {
            view(&p, secrets)?;
            Err(app::not_yet_ported("view").into())
        }
        "atelier" if b == Some("view") => {
            atelier_view(env, &p)?;
            Err(app::not_yet_ported("atelier view").into())
        }
        _ => Err(usage()),
    }
}

async fn auth(
    deps: &Deps,
    p: &Parsed,
    sub: Option<&str>,
    secrets: &mut Vec<String>,
) -> Result<u8, Error> {
    let account = &deps.account;
    let host = p.flag("host").unwrap_or(DEFAULT_ACCOUNT_HOST);
    let signed_in = |profile: &crate::config::AccountProfile| {
        print(&json!({
            "ok": true,
            "account": profile.account,
            "host": profile.host,
            "desks": profile.desks.iter().map(|d| d.desk.as_str()).collect::<Vec<_>>(),
            "expiresAt": profile.expires_at,
            "stored": account.store.kind(),
        }));
    };
    match sub {
        Some("login") if p.has("with-token") => {
            let token = stdin_text()?.trim().to_owned();
            if token.is_empty() {
                return Err(usage_error("put the token on stdin"));
            }
            secrets.push(token.clone()); // INK-R17: a refusal below never echoes the token it was given
            if let Some(desk) = p.flag("desk").filter(|d| !d.is_empty()) {
                let Some(face_url) = p.flag("face").filter(|f| !f.is_empty()) else {
                    return Err(usage_error("legacy login needs --face <url>"));
                };
                account::login_with_desk_key(
                    account,
                    &DeskKeyLogin {
                        desk,
                        adapter: p.flag("adapter").unwrap_or("sysmledge"),
                        face_url,
                        project_id: p.flag("project").filter(|v| !v.is_empty()),
                        key: &token,
                    },
                )?;
                print(&json!({ "ok": true, "desk": desk, "stored": account.store.kind() }));
            } else {
                signed_in(&account::login_with_account_token(account, host, token).await?);
            }
        }
        Some("login") => signed_in(&account::login(account, host).await?),
        Some("logout") => print_ok(&account::logout(account, p.flag("desk")).await?),
        Some("status") => {
            let s = account::status(account).await?;
            let any = s.signed_in || !s.legacy_desks.is_empty();
            print_ok(&s);
            return Ok(u8::from(!any));
        }
        Some("switch") => print_ok(&account::switch_account(account, p.flag("host"))?),
        Some("refresh") => {
            let profile = account::refresh(account).await?;
            print(
                &json!({ "ok": true, "account": profile.account, "expiresAt": profile.expires_at }),
            );
        }
        _ => return Err(usage_error(USAGE.trim_end())),
    }
    Ok(0)
}

async fn desk(deps: &Deps, p: &Parsed, sub: Option<&str>) -> Result<u8, Error> {
    let usage = || usage_error(USAGE.trim_end());
    if sub == Some("list") {
        print(&json!({ "ok": true, "desks": app::desks_list(deps)? }));
        return Ok(0);
    }
    let (name, third) = (p.pos(2), p.pos(3));
    let Some(name) = name else {
        return Err(usage());
    };
    let pull_all = sub == Some("pull") && p.has("all");
    if third.is_none() && !pull_all {
        return Err(usage());
    }
    let third = third.unwrap_or_default().to_owned();
    match sub {
        Some("status") => {
            let r = app::desk_op(deps, name, DeskOp::Status { file: third }).await?;
            print(&r);
            Ok(u8::from(r["syncState"] != "inSync"))
        }
        Some("diff") => {
            let r = app::desk_op(deps, name, DeskOp::Diff { file: third }).await?;
            print(&r);
            Ok(u8::from(r["state"] != "same"))
        }
        Some("pull") => {
            let opts = PullOpts {
                file: None,
                files: p.pos.get(3..).unwrap_or_default().to_vec(),
                all: p.has("all"),
                dry_run: p.has("dry-run"),
                open_pr: !p.has("no-pr"),
                base: p.text("base").filter(|b| !b.is_empty()),
                title: p.text("title"),
                release: p.text("release"),
            };
            print(&app::desk_op(deps, name, DeskOp::Pull(opts)).await?);
            Ok(0)
        }
        Some("call") => {
            let args_json = p.pos.get(4).cloned().unwrap_or_else(|| "{}".to_owned());
            let op = DeskOp::Call {
                tool: third,
                args_json,
            };
            print(&app::desk_op(deps, name, op).await?);
            Ok(0)
        }
        _ => Err(usage()),
    }
}

/// `Number(text)`, then a whole port number.
fn port(text: Option<&str>) -> Result<(), Error> {
    let n = text.map_or(Some(0.0), |t| {
        let t = t.trim();
        if t.is_empty() {
            Some(0.0)
        } else {
            t.parse::<f64>().ok()
        }
    });
    match n {
        Some(n) if n.fract() == 0.0 && (0.0..=65535.0).contains(&n) => Ok(()),
        _ => Err(usage_error("--port must be 0 to 65535")),
    }
}

/// The flag rules of `view` (INK-R101). The view engine itself is not ported yet.
fn view(p: &Parsed, secrets: &mut Vec<String>) -> Result<(), Error> {
    let known = [
        "view",
        "from",
        "depth",
        "node-kind",
        "edge-kind",
        "format",
        "output",
        "serve",
        "port",
        "no-open",
        "source",
        "memnet-session",
        "current",
        "root",
    ];
    secrets.extend(p.text("memnet-session"));
    if p.pos.len() > 2 || !p.only(&known) {
        return Err(usage_error(USAGE.trim_end()));
    }
    let serve = p.has("serve");
    if serve && p.has("output") {
        return Err(usage_error("give --serve or --output, not both"));
    }
    if serve && p.flag("format").is_some_and(|f| f != "html") {
        return Err(usage_error(
            "--serve serves the HTML page; leave --format out",
        ));
    }
    if !serve && (p.has("port") || p.has("no-open")) {
        return Err(usage_error("--port and --no-open go with --serve"));
    }
    port(p.flag("port"))
}

/// INK-R46: neither credential is ever an argument. The page server is not ported yet, so no key or ticket is read.
fn atelier_view(env: &Env, p: &Parsed) -> Result<(), Error> {
    if !p.only(&["session", "port", "no-open", "ticket-stdin"]) {
        return Err(usage_error(
            "atelier view takes only --session, --port, --no-open and --ticket-stdin; a key or ticket is never an argument",
        ));
    }
    let session = p
        .text("session")
        .or_else(|| env_var(env, EnvSuffix::AtelierSession, &stderr_say()).value);
    if session.is_none_or(|s| s.is_empty()) {
        return Err(usage_error(
            "atelier view needs --session <name> (or SYSTEMIRAGIAN_ATELIER_SESSION)",
        ));
    }
    port(p.flag("port"))
}
