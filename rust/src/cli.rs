//! The CLI (INK-R04, R26): a thin layer over the same operations as the MCP tools. Results are compact JSON on stdout,
//! human prompts go to stderr. Exit codes: 0 ok, 1 drifted or refused, 2 usage or another caller input error.

use std::collections::HashMap;
use std::io::{Read as _, Write as _};
use std::path::PathBuf;

use serde::Serialize;
use serde_json::{json, Map, Value};

use crate::account::{self, DeskKeyLogin};
use crate::adapters::atelier::{self, AtelierOpts, ATELIER_KEY_NAME, ATELIER_TICKET_NAME};
use crate::app::{self, Deps, DeskOp, RepoFs};
use crate::atelier::Screens;
use crate::circuit;
use crate::config::DEFAULT_ACCOUNT_HOST;
use crate::core::PullOpts;
use crate::errors::{error_body, Error, Refusal, RefusalCode};
use crate::feedback;
use crate::graph_view::GraphViewInput;
use crate::mcp;
use crate::mechanism;
use crate::rename::{env_var, stderr_say, Env, EnvSuffix};
use crate::view;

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

/// INK-R129: parsed apart from the flags, so a sentence may start with "--". No argument is ever echoed.
async fn feedback(args: &[String], env: &Env) -> u8 {
    let separated = args.first().is_some_and(|a| a == "--");
    let rest = &args[usize::from(separated)..];
    let flag_like = rest.first().is_some_and(|a| {
        a.strip_prefix("--")
            .is_some_and(|k| !k.contains(char::is_whitespace))
    });
    let r = if rest.len() > 1 || (!separated && flag_like) {
        feedback::not_sent(
            "give the sentence as one quoted argument or on standard input, and no flags",
            2,
        )
    } else {
        let sentence = match rest.first() {
            Some(s) => Ok(s.clone()),
            None => stdin_text(),
        };
        match sentence.and_then(|s| Ok((s, deps(env)?))) {
            Ok((s, d)) => feedback::report_feedback(&s, env, &d.account).await,
            Err(_) => feedback::not_sent("the sentence or the key store could not be read", 1),
        }
    };
    out(&r.text);
    r.exit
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
        return Ok(feedback(&argv[1..], env).await);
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
                session_key: text("session"),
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
                session: text("session"),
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
        "view" => graph_view(&deps, &p, secrets).await,
        "atelier" if b == Some("view") => atelier_view(&deps, &p, secrets).await,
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
fn port(text: Option<&str>) -> Result<u16, Error> {
    let n = text.map_or(Some(0.0), |t| {
        let t = t.trim();
        if t.is_empty() {
            Some(0.0)
        } else {
            t.parse::<f64>().ok()
        }
    });
    match n {
        Some(n) if n.fract() == 0.0 && (0.0..=65535.0).contains(&n) => Ok(n as u16),
        _ => Err(usage_error("--port must be 0 to 65535")),
    }
}

/// INK-R101: the same input and engine as the graph_view tool.
async fn graph_view(deps: &Deps, p: &Parsed, secrets: &mut Vec<String>) -> Result<u8, Error> {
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
    let port = port(p.flag("port"))?;
    // A depth that is not a number is refused by the engine's own bounds.
    let depth = p
        .flag("depth")
        .map(|d| d.trim().parse::<i64>().unwrap_or(-1));
    let list = |k: &str| -> Vec<String> {
        p.flag(k)
            .map(|v| v.split(',').map(str::to_owned).collect())
            .unwrap_or_default()
    };
    let input = GraphViewInput {
        root_directory: p.text("root"),
        desk: p.pos.get(1).cloned(),
        source: p.text("source"),
        memnet_session: p.text("memnet-session"),
        view_kind: p.text("view"),
        from_node: p.text("from"),
        depth,
        node_kinds: list("node-kind"),
        edge_kinds: list("edge-kind"),
        output_format: p.text("format"),
        current_revision: p.has("current"),
    };
    let content = view::graph_view(deps, &input).await?.content;
    if let Some(output) = p.flag("output") {
        write_new(output, &content)?;
        print(&json!({ "ok": true, "output": output }));
    } else if serve {
        let (listener, port, url) = view::bind(port).await?;
        print(&json!({ "ok": true, "url": url, "port": port, "readOnly": true }));
        if !p.has("no-open") {
            view::open_url(&url);
        }
        let route = |path: String| {
            let page = if path == "/" {
                view::Page::html(content.clone())
            } else {
                view::Page::not_found()
            };
            std::future::ready(page)
        };
        view::serve(listener, route, view::stop_signal()).await;
    } else {
        out(&content);
    }
    Ok(0)
}

/// `--output` only creates a new file.
fn write_new(output: &str, content: &str) -> Result<(), Error> {
    let cannot = || usage_error(format!("--output {output} cannot be created"));
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(output)
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::AlreadyExists {
                Refusal::new(
                    RefusalCode::ViewOutputExists,
                    format!("{output} already exists; --output only creates a new file"),
                )
                .into()
            } else {
                cannot()
            }
        })?;
    writeln!(file, "{content}").map_err(|_| cannot())
}

/// INK-R46: neither credential is ever an argument. The page server is not ported yet, so no key or ticket is read.
async fn atelier_view(deps: &Deps, p: &Parsed, secrets: &mut Vec<String>) -> Result<u8, Error> {
    // INK-R46: neither credential is ever an argument. The flag is not echoed, since its name may carry a value.
    if !p.only(&["session", "port", "no-open", "ticket-stdin"]) {
        return Err(usage_error(
            "atelier view takes only --session, --port, --no-open and --ticket-stdin; a key or ticket is never an argument",
        ));
    }
    let session = p
        .text("session")
        .or_else(|| env_var(&deps.env, EnvSuffix::AtelierSession, &stderr_say()).value)
        .filter(|s| !s.is_empty());
    let Some(session) = session else {
        return Err(usage_error(
            "atelier view needs --session <name> (or SYSTEMIRAGIAN_ATELIER_SESSION)",
        ));
    };
    let port = port(p.flag("port"))?;
    let piped = match p.has("ticket-stdin") {
        true => Some(stdin_text()?.trim().to_owned()),
        false => None,
    };
    if piped.as_deref() == Some("") {
        return Err(usage_error("put the ticket on stdin"));
    }
    let store = deps.account.store.as_ref();
    secrets.extend(app::held(deps)?);
    let stored = [
        store.get(ATELIER_KEY_NAME)?,
        store.get(ATELIER_TICKET_NAME)?,
    ];
    secrets.extend(stored.into_iter().flatten().map(|s| s.trim().to_owned()));
    secrets.extend(piped.clone());
    let opts = AtelierOpts {
        face_url: None,
        ticket: piped.as_deref(),
        session: Some(&session),
    };
    let reader = atelier::connect(store, opts).await?;
    let sources = view::AtelierSources { deps, reader };
    // INK-R67: one cache for both pages, for as long as the server runs.
    let screens = Screens::new(sources, &session, secrets.clone());
    let (listener, port, url) = view::bind(port).await?;
    print(
        &json!({ "ok": true, "url": url, "scoreUrl": format!("{url}score"), "port": port,
        "session": session, "readOnly": true }),
    );
    if !p.has("no-open") {
        view::open_url(&url);
    }
    let screens = &screens;
    view::serve(
        listener,
        |path: String| async move { screens.route(&path).await },
        view::stop_signal(),
    )
    .await;
    Ok(0)
}
