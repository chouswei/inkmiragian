//! The operations behind both the MCP tools and the CLI commands (INK-R04).

use std::path::PathBuf;

use serde::Serialize;
use serde_json::{Map, Value};

use crate::account::{
    self, held_secrets, known_desks, resolve_desk, AccountDeps, LinkKind, ResolvedDesk,
};
use crate::adapters::{self, read_only_for, unavailable, DeskId};
use crate::config::{config_dir, GATEWAY_TOKEN_ENV};
use crate::core::{
    assert_safe_file, desk_diff, desk_status, pull, stamp_verify, ClientFs, DeskAdapter, Fut,
    PullOpts, Runner,
};
use crate::errors::{scrub, Error, Refusal, RefusalCode};
use crate::relay::{assert_relay_allowed, redact};
use crate::rename::{Env, Say};
use crate::stamp::STAMP_PATH;
use crate::store::open_store;

/// The repo in the working directory.
pub struct RepoFs {
    pub root: PathBuf,
}

impl ClientFs for RepoFs {
    fn read(&self, path: &str) -> Result<Option<Vec<u8>>, Error> {
        Ok(std::fs::read(self.root.join(path)).ok())
    }
    fn write(&self, path: &str, data: &[u8]) -> Result<(), Error> {
        let path = self.root.join(path);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        Ok(std::fs::write(path, data)?)
    }
}

/// git and gh with the customer's own environment, so they use their own credentials (INK-R20). We never read them.
pub struct RepoRunner {
    pub root: PathBuf,
}

impl Runner for RepoRunner {
    fn run<'a>(&'a self, cmd: &'a str, args: &'a [String]) -> Fut<'a, String> {
        Box::pin(async move {
            let out = tokio::process::Command::new(cmd)
                .args(args)
                .current_dir(&self.root)
                .env_remove(GATEWAY_TOKEN_ENV)
                .stdin(std::process::Stdio::null())
                .output()
                .await
                .map_err(|e| Error::Failed(format!("{cmd} could not be started: {e}")))?;
            if !out.status.success() {
                return Err(Error::Failed(format!(
                    "Command failed: {cmd} {}\n{}",
                    args.join(" "),
                    String::from_utf8_lossy(&out.stderr)
                )));
            }
            Ok(String::from_utf8_lossy(&out.stdout).trim().to_owned())
        })
    }
}

pub struct Deps {
    pub fs: RepoFs,
    pub run: RepoRunner,
    pub account: AccountDeps,
    /// The customer's environment: the gateway settings and where the PC applications are.
    pub env: Env,
}

/// The working directory, the customer's environment and the key store.
pub fn default_deps(cwd: PathBuf, env: &Env, say: Say) -> Result<Deps, Error> {
    let dir = config_dir(env, &say);
    let store = open_store(&dir, env, &say)?;
    Ok(Deps {
        fs: RepoFs { root: cwd.clone() },
        run: RepoRunner { root: cwd },
        account: AccountDeps {
            dir,
            store,
            http: account::http_client()?,
            say,
        },
        env: env.clone(),
    })
}

/// INK-R05: one row per linked desk, never a token or key.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeskRow {
    pub desk: String,
    pub adapter: String,
    pub host_name: String,
    pub project_id: Option<String>,
    pub signed_in: bool,
    pub entitled: bool,
    /// INK-R144: `supported`, `readOnly` or `faceUnavailable`.
    pub adapter_status: &'static str,
    /// The codes this desk's adapter refuses operations with.
    pub refusals: Vec<&'static str>,
}

fn with_status(mut row: DeskRow) -> DeskRow {
    let Some(spec) = adapters::spec_of(&row.adapter) else {
        row.adapter_status = "unknownAdapter";
        return row;
    };
    row.adapter_status = spec.availability.as_str();
    row.refusals = spec
        .sync_refusal
        .into_iter()
        .chain(spec.call_refusal)
        .map(RefusalCode::as_str)
        .collect();
    row.refusals.dedup();
    row
}

/// INK-R05, R144: the linked desks, then every product desk with no link.
pub fn desks_list(deps: &Deps) -> Result<Vec<DeskRow>, Error> {
    let mut rows = known_desks(&deps.account)?
        .into_iter()
        .map(|k| {
            let url = url::Url::parse(&k.link.face_url)
                .map_err(|_| Error::Failed("Invalid URL".to_owned()))?;
            let host = url.host_str().unwrap_or_default();
            Ok(with_status(DeskRow {
                host_name: url
                    .port()
                    .map_or_else(|| host.to_owned(), |p| format!("{host}:{p}")),
                desk: k.link.desk,
                adapter: k.link.adapter,
                project_id: k.link.project_id,
                signed_in: k.signed_in,
                entitled: true,
                adapter_status: "",
                refusals: Vec::new(),
            }))
        })
        .collect::<Result<Vec<_>, Error>>()?;
    for desk in DeskId::ALL {
        if rows.iter().all(|r| r.adapter != desk.as_str()) {
            rows.push(with_status(DeskRow {
                desk: desk.as_str().to_owned(),
                adapter: desk.as_str().to_owned(),
                host_name: String::new(),
                project_id: None,
                signed_in: false,
                entitled: false,
                adapter_status: "",
                refusals: Vec::new(),
            }));
        }
    }
    Ok(rows)
}

/// A face-unavailable or export-less desk refuses before its link or any credential is read (INK-R146).
fn refuse_by_adapter(deps: &Deps, name: &str, op: &DeskOp) -> Result<(), Error> {
    let linked = known_desks(&deps.account)?
        .into_iter()
        .find(|k| k.link.desk == name)
        .map(|k| k.link.adapter);
    let Some(spec) = adapters::spec_of(linked.as_deref().unwrap_or(name)) else {
        return Ok(());
    };
    let code = match op {
        DeskOp::Call { .. } => spec.call_refusal,
        _ => spec.sync_refusal,
    };
    match code {
        Some(code) => Err(unavailable::face_refusal(spec.desk.as_str(), code).into()),
        None => Ok(()),
    }
}

/// One operation that needs a connection to a desk.
pub enum DeskOp {
    Status { file: String },
    Diff { file: String },
    Pull(PullOpts),
    Call { tool: String, args_json: String },
}

fn call_args(args_json: &str) -> Result<Map<String, Value>, Error> {
    let text = if args_json.is_empty() {
        "{}"
    } else {
        args_json
    };
    let usage = |m: &str| Error::from(Refusal::new(RefusalCode::Usage, m));
    match serde_json::from_str::<Value>(text) {
        Ok(Value::Object(m)) => Ok(m),
        Ok(_) => Err(usage("argsJson must be a JSON object")),
        Err(_) => Err(usage("argsJson is not valid JSON")),
    }
}

/// INK-R38, INK-R149: refuse before any connection, git step or write.
fn check_before(r: &ResolvedDesk, op: &DeskOp, args: &Map<String, Value>) -> Result<(), Refusal> {
    match op {
        DeskOp::Call { tool, .. } => {
            assert_relay_allowed(&r.link.adapter, read_only_for(&r.link.adapter), tool, args)
        }
        _ => Ok(()),
    }
}

async fn perform(
    deps: &Deps,
    desk: &dyn DeskAdapter,
    r: &ResolvedDesk,
    op: &DeskOp,
    args: &Map<String, Value>,
) -> Result<Value, Error> {
    let json = |v: Result<Value, serde_json::Error>| {
        v.map_err(|_| Error::Failed("the result could not be written".to_owned()))
    };
    match op {
        DeskOp::Status { file } => json(serde_json::to_value(
            desk_status(desk, &deps.fs, file, None).await?,
        )),
        DeskOp::Diff { file } => json(serde_json::to_value(desk_diff(desk, &deps.fs, file).await?)),
        DeskOp::Pull(o) => json(serde_json::to_value(
            pull(desk, &deps.fs, &deps.run, o).await?,
        )),
        DeskOp::Call { tool, .. } => {
            let reply = desk.call_tool(tool, args.clone()).await?;
            redact(&reply, &[r.bearer.as_str()])
        }
    }
}

async fn attempt(
    deps: &Deps,
    name: &str,
    op: &DeskOp,
    args: &Map<String, Value>,
    force_refresh: bool,
) -> Result<Value, Error> {
    let r = resolve_desk(&deps.account, name, force_refresh).await?;
    let done = async {
        check_before(&r, op, args)?;
        let desk = adapters::connect(&r, deps.account.store.as_ref()).await?;
        perform(deps, desk.as_ref(), &r, op, args).await
    }
    .await;
    // INK-R17: no credential in error text.
    done.map_err(|e| match e {
        Error::Refusal(mut refusal) => {
            refusal.message = scrub(&refusal.message, &[r.bearer.as_str()]);
            Error::Refusal(refusal)
        }
        Error::Atelier(mut a) => {
            a.message = scrub(&a.message, &[r.bearer.as_str()]);
            Error::Atelier(a)
        }
        e => Error::Failed(scrub(&e.to_string(), &[r.bearer.as_str()])),
    })
}

pub async fn desk_op(deps: &Deps, name: &str, op: DeskOp) -> Result<Value, Error> {
    let args = match &op {
        DeskOp::Call { args_json, .. } => call_args(args_json)?,
        _ => Map::new(),
    };
    refuse_by_adapter(deps, name, &op)?;
    match attempt(deps, name, &op, &args, false).await {
        Err(e) if e.refusal_code() == Some(RefusalCode::TokenExpired) => {
            let account = known_desks(&deps.account)?
                .iter()
                .any(|k| k.link.desk == name && k.kind == LinkKind::Account);
            if account {
                // One refresh, then give up.
                attempt(deps, name, &op, &args, true).await
            } else {
                Err(e)
            }
        }
        done => done,
    }
}

/// INK-R10: local only. No files means every file the stamp lists.
pub fn verify_stamp(
    fs: &dyn ClientFs,
    files: &[String],
    stamp: Option<&str>,
) -> Result<Value, Error> {
    for f in files {
        assert_safe_file(f)?;
    }
    let stamp = stamp.unwrap_or(STAMP_PATH);
    assert_safe_file(stamp)?;
    stamp_verify(fs, files, stamp)
}

/// An operation of the Node release that this build does not do yet. Nothing is read, written or connected.
pub fn not_yet_ported(what: &str) -> Refusal {
    Refusal::new(
        RefusalCode::NotYetPorted,
        format!("{what} is not yet ported to the Rust release of systemiragian; use the Node release systemiragian 0.5.1"),
    )
}

pub fn held(deps: &Deps) -> Result<Vec<String>, Error> {
    let mut all = held_secrets(&deps.account)?;
    // The MemNet gateway credential is redacted like any other.
    all.extend(
        deps.env
            .get(GATEWAY_TOKEN_ENV)
            .filter(|t| !t.is_empty())
            .cloned(),
    );
    Ok(all)
}

/// The project of the user's only link of one adapter. An account token is never sent to Solidleaf or Copperleaf.
fn linked_project(account: &AccountDeps, adapter: &str) -> Result<Option<String>, Error> {
    let links: Vec<_> = known_desks(account)?
        .into_iter()
        .filter(|k| k.kind == LinkKind::Legacy && k.link.adapter == adapter)
        .collect();
    Ok(match links.as_slice() {
        [only] => only.link.project_id.clone(),
        _ => None,
    })
}

/// A staging refusal that follows a MemNet write says that the write stands. The code is the adapter's.
pub(crate) fn after_memnet(e: Error) -> Error {
    match e {
        Error::Refusal(mut r) => {
            let said = r.message.replace(
                "nothing was read or written",
                "nothing was read or written on that desk",
            );
            r.message = format!("{said} (the digest was written to MemNet)");
            Error::Refusal(r)
        }
        other => other,
    }
}

/// INK-R94: the Copperleaf project a circuit proposal is for: the one given, else the one of the user's own Copperleaf
/// link. Empty when there is neither; the adapter decides what it can do.
pub fn copperleaf_project(account: &AccountDeps, given: Option<&str>) -> Result<String, Error> {
    if let Some(project) = given {
        return Ok(project.to_owned());
    }
    Ok(linked_project(account, "copperleaf")?.unwrap_or_default())
}
