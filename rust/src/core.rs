//! The desk port and the operations over it (INK-R06 to R10, R13, R18 to R21, R31, R33, R37). There is no propose
//! (INK-R12): online desk writes are proposals made elsewhere, and Save stays human.

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;

use serde::Serialize;
use serde_json::{json, Map, Value};

use crate::errors::{scrub, Error, Refusal, RefusalCode};
use crate::graph_view::DeskRead;
use crate::stamp::{
    format_stamp, parse_stamp, sha256_hex, stamp_sha_for, DeskStamp, StampFile, DESK_ID_RE,
    RELEASE_RE,
};

pub type Fut<'a, T> = Pin<Box<dyn Future<Output = Result<T, Error>> + Send + 'a>>;

#[derive(Debug, Clone)]
pub struct RemoteStatus {
    pub project_id: String,
    pub rev: String,
    /// None when the desk has no such file.
    pub file_sha256: Option<String>,
}

#[derive(Clone)]
pub struct DeskAccess {
    pub path: String,
    pub data: Vec<u8>,
}

/// What the core needs from one online desk (the adapter port, INK-R01, R23).
pub trait DeskAdapter: Send + Sync {
    fn id(&self) -> &'static str;
    /// Repo-relative path of the stamp file.
    fn stamp_path(&self) -> String;
    /// Repo-relative path of the applied file for a desk file path.
    fn applied_path(&self, file: &str) -> String;
    /// Desk tool names desk_call may relay (INK-R11).
    fn read_only_calls(&self) -> &'static [&'static str];
    fn status<'a>(&'a self, file: &'a str) -> Fut<'a, RemoteStatus>;
    /// The desk's bytes of one file. Refuses emptyExport when the export is empty (INK-R31).
    fn export_file<'a>(&'a self, file: &'a str) -> Fut<'a, Vec<u8>>;
    /// Desk paths of every file the desk exports for the project (INK-R08: pull --all).
    fn list_files(&self) -> Fut<'_, Vec<String>>;
    /// Relay one tool call to the online desk's MCP. The adapter adds the credential.
    fn call_tool<'a>(&'a self, name: &'a str, args: Map<String, Value>) -> Fut<'a, Value>;
    /// INK-R163: the desk's saved graph, whole or around one node to a depth; bounded. A desk with no graph refuses.
    fn read_graph<'a>(&'a self, _around: Option<(&'a str, i64)>) -> Fut<'a, DeskRead> {
        no_interface(self.id(), "graph read")
    }
    /// INK-R140, R163: stage a proposal on the desk for a human to Save. There is no save, commit or merge.
    fn stage_proposal<'a>(&'a self, _proposal: &'a Value) -> Fut<'a, Value> {
        no_interface(self.id(), "proposal")
    }
    /// INK-R140: the user's own lessons held by the desk. No desk face models this yet.
    fn read_lessons(&self) -> Fut<'_, Vec<crate::lesson::Lesson>> {
        no_interface(self.id(), "lesson read")
    }
    /// The desk sharing ticket file the export carries, when there is one. Written to the repo, never logged (INK-R37).
    fn desk_access(&self) -> Fut<'_, Option<DeskAccess>> {
        Box::pin(async { Ok(None) })
    }
}

fn no_interface<'a, T: Send + 'a>(desk: &'static str, what: &'static str) -> Fut<'a, T> {
    Box::pin(async move {
        Err(refusal(
            RefusalCode::AdapterStub,
            format!("no {what} interface is modelled for the {desk} desk; nothing was written"),
        ))
    })
}

pub trait ClientFs: Send + Sync {
    /// None when the file does not exist.
    fn read(&self, path: &str) -> Result<Option<Vec<u8>>, Error>;
    fn write(&self, path: &str, data: &[u8]) -> Result<(), Error>;
}

/// Runs git or gh in the repo with the customer's own credentials: trimmed stdout, an error on a non-zero exit.
pub trait Runner: Send + Sync {
    fn run<'a>(&'a self, cmd: &'a str, args: &'a [String]) -> Fut<'a, String>;
}

#[derive(Debug, Clone, Default)]
pub struct PullOpts {
    pub file: Option<String>,
    pub files: Vec<String>,
    pub all: bool,
    /// Push and open a PR after the commit. Off with `--no-pr`.
    pub open_pr: bool,
    pub base: Option<String>,
    pub title: Option<String>,
    pub release: Option<String>,
    pub dry_run: bool,
}

const TITLE_MAX: usize = 200;

fn usage(message: impl Into<String>) -> Error {
    Refusal::new(RefusalCode::Usage, message).into()
}

fn refusal(code: RefusalCode, message: impl Into<String>) -> Error {
    Refusal::new(code, message).into()
}

/// A PR title from the caller: one line, trimmed, at most 200 characters, no credential-shaped text.
pub fn clean_title(raw: &str) -> Result<String, Error> {
    let mut one_line = String::with_capacity(raw.len());
    let mut in_run = false;
    for c in raw.chars() {
        let breaks = matches!(c, '\r' | '\n' | '\0' | '\t');
        if !breaks {
            one_line.push(c);
        } else if !in_run {
            one_line.push(' ');
        }
        in_run = breaks;
    }
    let t = scrub(one_line.trim(), &[]);
    if t.is_empty() || t.encode_utf16().count() > TITLE_MAX {
        return Err(usage(format!(
            "--title must be 1 to {TITLE_MAX} characters on one line"
        )));
    }
    Ok(t)
}

pub fn clean_release(raw: &str) -> Result<String, Error> {
    let r = raw.trim();
    if RELEASE_RE.is_match(r) {
        Ok(r.to_owned())
    } else {
        Err(usage(
            "a release is written Name@Letter, for example Drone@C",
        ))
    }
}

/// A desk file path is relative and stays inside the desk tree (INK-R21).
pub fn assert_safe_file(file: &str) -> Result<(), Error> {
    if file.is_empty()
        || file.starts_with('/')
        || file.contains('\\')
        || file.contains('\0')
        || file.split('/').any(|p| p == ".." || p.is_empty())
    {
        return Err(usage("give a relative desk path such as models/Root.sysml"));
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SyncState {
    InSync,
    Drifted,
    NoFile,
    LocalEdit,
}

/// INK-R06.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusResult {
    pub desk_rev: Option<String>,
    pub desk_sha256: Option<String>,
    pub file_sha256: Option<String>,
    pub stamp_sha256: Option<String>,
    pub stamp_rev: Option<String>,
    pub project_id: Option<String>,
    pub sync_state: SyncState,
}

fn read_stamp(fs: &dyn ClientFs, path: &str) -> Result<Option<DeskStamp>, Error> {
    Ok(fs
        .read(path)?
        .and_then(|raw| parse_stamp(&String::from_utf8_lossy(&raw))))
}

/// `release`: a release pull counts a file as in sync only when the stamp already names that release (INK-R37).
pub async fn desk_status(
    desk: &dyn DeskAdapter,
    fs: &dyn ClientFs,
    file: &str,
    release: Option<&str>,
) -> Result<StatusResult, Error> {
    assert_safe_file(file)?;
    let d = desk.status(file).await?;
    if !DESK_ID_RE.is_match(&d.rev) || !DESK_ID_RE.is_match(&d.project_id) {
        return Err(refusal(
            RefusalCode::StampMismatch,
            "the desk reported a rev or project id with characters that cannot be stamped; nothing was written",
        ));
    }
    let stamp = read_stamp(fs, &desk.stamp_path())?;
    let applied = desk.applied_path(file);
    let file_sha = fs.read(&applied)?.map(|b| sha256_hex(&b));
    let stamp_sha = stamp
        .as_ref()
        .and_then(|s| stamp_sha_for(s, &applied))
        .map(str::to_owned);
    let sync_state = if d.file_sha256.is_none() {
        SyncState::NoFile
    } else if stamp_sha.is_some() && file_sha.is_some() && file_sha != stamp_sha {
        SyncState::LocalEdit
    } else if stamp.as_ref().is_some_and(|s| {
        s.project_id == d.project_id
            && stamp_sha == d.file_sha256
            && release.is_none_or(|r| s.release.as_deref() == Some(r))
    }) {
        SyncState::InSync
    } else {
        SyncState::Drifted
    };
    Ok(StatusResult {
        desk_rev: Some(d.rev),
        desk_sha256: d.file_sha256,
        file_sha256: file_sha,
        stamp_sha256: stamp_sha,
        stamp_rev: stamp.map(|s| s.rev),
        project_id: Some(d.project_id),
        sync_state,
    })
}

/// The desk's current bytes for one file, checked against the status hash.
async fn fetch_desk_file(
    desk: &dyn DeskAdapter,
    file: &str,
    expect: &str,
) -> Result<Vec<u8>, Error> {
    let data = desk.export_file(file).await?;
    if data.is_empty() {
        return Err(refusal(
            RefusalCode::EmptyExport,
            "the desk returned an empty file; nothing was written",
        ));
    }
    if sha256_hex(&data) != expect {
        return Err(refusal(
            RefusalCode::StampMismatch,
            "the exported file does not match the sha256 the desk reported (desk moved during the pull); retry",
        ));
    }
    Ok(data)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PullAction {
    Pulled,
    InSync,
    NoFile,
}

#[derive(Debug, Clone, Serialize)]
pub struct PullFile {
    pub file: String,
    pub applied: String,
    pub action: PullAction,
    pub sha256: Option<String>,
}

/// INK-R08. `noop` when every file is in sync or absent on the desk (`reason` says which).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullResult {
    pub noop: bool,
    pub dry_run: bool,
    pub branch: Option<String>,
    pub pr_url: Option<String>,
    pub commit_sha: Option<String>,
    pub rev: Option<String>,
    pub sha256: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<SyncState>,
    pub files: Vec<PullFile>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub release: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ticket_file: Option<bool>,
}

fn args(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| (*s).to_owned()).collect()
}

/// git and gh echo remote URLs and headers on failure; no credential-shaped text leaves here (INK-R17).
async fn git(run: &dyn Runner, cmd: &str, a: Vec<String>) -> Result<String, Error> {
    run.run(cmd, &a).await.map_err(|e| {
        let message = e.to_string();
        let first: String = scrub(message.split('\n').next().unwrap_or_default(), &[])
            .chars()
            .take(300)
            .collect();
        let sub = a.first().map(String::as_str).unwrap_or_default();
        refusal(
            RefusalCode::GitFailed,
            format!("{cmd} {sub} failed: {first}"),
        )
    })
}

/// A repo path as a literal git pathspec, so `*.sysml` or `:(top)x` is never read as a glob or magic (INK-R20).
fn literal(p: &str) -> String {
    format!(":(literal){p}")
}

/// `proposals/` is the desk's staged work, not applied files (INK-R08).
pub fn is_proposal_path(f: &str) -> bool {
    f == "proposals" || f.starts_with("proposals/")
}

async fn wanted_files(desk: &dyn DeskAdapter, opts: &PullOpts) -> Result<Vec<String>, Error> {
    let mut names: Vec<String> = opts
        .file
        .iter()
        .filter(|f| !f.is_empty())
        .cloned()
        .collect();
    names.extend(opts.files.iter().cloned());
    if opts.all {
        let listed = desk.list_files().await?;
        names.extend(listed.into_iter().filter(|f| !is_proposal_path(f)));
    }
    if names.is_empty() {
        return Err(usage("name the desk files to pull, or pass --all"));
    }
    let mut seen = std::collections::HashSet::new();
    names.retain(|n| seen.insert(n.clone()));
    for f in &names {
        assert_safe_file(f)?;
        if f.chars().any(|c| c.is_whitespace() || c == '\u{feff}') {
            return Err(usage(format!(
                "{f}: a desk path with whitespace cannot be stamped"
            )));
        }
    }
    Ok(names)
}

/// INK-R08, R09, R13, R20, R21, R31, R33. Several files of one desk rev go onto one branch `desk-pull/<rev>` and one
/// commit. Never merges, never pushes the default branch, never forces a push.
pub async fn pull(
    desk: &dyn DeskAdapter,
    fs: &dyn ClientFs,
    run: &dyn Runner,
    opts: &PullOpts,
) -> Result<PullResult, Error> {
    let release = opts.release.as_deref().map(clean_release).transpose()?;
    let title = opts.title.as_deref().map(clean_title).transpose()?;
    let names = wanted_files(desk, opts).await?;
    let dry_run = opts.dry_run;
    if !git(run, "git", args(&["status", "--porcelain"]))
        .await?
        .is_empty()
    {
        return Err(refusal(
            RefusalCode::DirtyTree,
            "the working tree has uncommitted changes; commit or stash them first. Nothing was written",
        ));
    }
    let mut states = Vec::new();
    for f in &names {
        states.push((
            f.clone(),
            desk_status(desk, fs, f, release.as_deref()).await?,
        ));
    }
    let edited: Vec<String> = states
        .iter()
        .filter(|(_, s)| s.sync_state == SyncState::LocalEdit)
        .map(|(f, _)| desk.applied_path(f))
        .collect();
    if !edited.is_empty() {
        let s = if edited.len() == 1 { "s" } else { "" };
        return Err(refusal(
            RefusalCode::LocalEditPresent,
            format!(
                "{} differ{s} from the stamp; commit or revert your edit first. Nothing was written",
                edited.join(", ")
            ),
        ));
    }
    let files: Vec<PullFile> = states
        .iter()
        .map(|(f, s)| {
            let (action, sha256) = match s.sync_state {
                SyncState::Drifted => (PullAction::Pulled, s.desk_sha256.clone()),
                SyncState::NoFile => (PullAction::NoFile, None),
                SyncState::InSync => (PullAction::InSync, s.stamp_sha256.clone()),
                SyncState::LocalEdit => (PullAction::InSync, None),
            };
            PullFile {
                file: f.clone(),
                applied: desk.applied_path(f),
                action,
                sha256,
            }
        })
        .collect();
    let mut result = PullResult {
        noop: true,
        dry_run,
        branch: None,
        pr_url: None,
        commit_sha: None,
        rev: None,
        sha256: None,
        reason: None,
        files,
        release: None,
        ticket_file: None,
    };
    let todo: Vec<&(String, StatusResult)> = states
        .iter()
        .filter(|(_, s)| s.sync_state == SyncState::Drifted)
        .collect();
    let Some((first, first_status)) = todo.first().map(|(f, s)| (f.clone(), s)) else {
        match states
            .iter()
            .find(|(_, s)| s.sync_state == SyncState::InSync)
        {
            Some((_, s)) => {
                result.reason = Some(SyncState::InSync);
                result.rev = s.stamp_rev.clone();
                result.sha256 = s.stamp_sha256.clone();
            }
            None => result.reason = Some(SyncState::NoFile),
        }
        return Ok(result);
    };
    let desk_rev = first_status.desk_rev.clone().unwrap_or_default();
    if states
        .iter()
        .any(|(_, s)| s.desk_rev.as_deref() != Some(&desk_rev))
    {
        return Err(refusal(
            RefusalCode::StampMismatch,
            "the desk moved to another rev during the pull; retry",
        ));
    }
    let project_id = first_status.project_id.clone().unwrap_or_default();
    let mut data: HashMap<String, Vec<u8>> = HashMap::new();
    for (f, s) in &todo {
        let want = s.desk_sha256.as_deref().unwrap_or_default();
        data.insert(f.clone(), fetch_desk_file(desk, f, want).await?);
    }
    let rev12: String = desk_rev.chars().take(12).collect();
    let branch = format!("desk-pull/{rev12}");
    let existing = run
        .run("git", &args(&["branch", "--list", &branch]))
        .await
        .unwrap_or_default();
    if !existing.is_empty() {
        return Err(refusal(
            RefusalCode::GitFailed,
            format!("branch {branch} already exists (an earlier pull of this desk rev). Check it out, or delete it if you do not need it, then run the pull again. Nothing was written"),
        ));
    }
    let sha256 = data.get(&first).map(|d| sha256_hex(d));
    // INK-R37: the desk sharing ticket file, when the export carries one and the repo's copy differs.
    let access = desk.desk_access().await?;
    let ticket = match access {
        Some(a) => {
            assert_safe_file(&a.path)?;
            (fs.read(&a.path)?.as_deref() != Some(a.data.as_slice())).then_some(a)
        }
        None => None,
    };
    result.noop = false;
    result.branch = Some(branch.clone());
    result.rev = Some(desk_rev.clone());
    result.sha256 = sha256;
    result.release = release.clone();
    result.ticket_file = ticket.is_some().then_some(true);
    if dry_run {
        return Ok(result);
    }
    // Stamp: every file this run covers plus entries already there for other files of the same project.
    let stamp_path = desk.stamp_path();
    let old = read_stamp(fs, &stamp_path)?;
    let covered: Vec<&PullFile> = result
        .files
        .iter()
        .filter(|x| x.action != PullAction::NoFile)
        .collect();
    let mut stamp_files: Vec<StampFile> = old
        .filter(|s| s.project_id == project_id)
        .map(|s| s.files)
        .unwrap_or_default();
    stamp_files.retain(|x| !covered.iter().any(|c| c.applied == x.path));
    stamp_files.extend(covered.iter().filter_map(|x| {
        x.sha256.clone().map(|sha256| StampFile {
            path: x.applied.clone(),
            sha256,
        })
    }));
    let mut paths: Vec<String> = todo.iter().map(|(f, _)| desk.applied_path(f)).collect();
    let label = match &release {
        Some(r) => format!("release {r}"),
        None if todo.len() == 1 => first.clone(),
        None => format!("{} files", todo.len()),
    };
    let stamp = DeskStamp {
        project_id,
        rev: desk_rev.clone(),
        sha256: None,
        files: stamp_files,
        desk: Some(desk.id().to_owned()),
        stamp_version: Some(2),
        release: release.clone(),
    };
    let stamp_text = format_stamp(&stamp)?;
    paths.push(stamp_path.clone());
    let specs: Vec<String> = paths.iter().map(|p| literal(p)).collect();
    let original = current_ref(run).await;
    let mut pushed = false;
    let done: Result<(), Error> = async {
        git(run, "git", args(&["checkout", "-b", &branch])).await?;
        for (f, _) in &todo {
            if let Some(bytes) = data.get(f) {
                fs.write(&desk.applied_path(f), bytes)?;
            }
        }
        fs.write(&stamp_path, stamp_text.as_bytes())?;
        // Literal pathspecs after `--`: add and commit only these files, never anything else already staged.
        let mut add = args(&["add", "--"]);
        add.extend(specs.iter().cloned());
        git(run, "git", add).await?;
        let message = format!("{}: pull {label} from the desk at {rev12}", desk.id());
        let mut commit = args(&["commit", "-m", &message, "--"]);
        commit.extend(specs.iter().cloned());
        git(run, "git", commit).await?;
        // INK-R37: the sharing ticket is a credential. It is written only after the commit and never staged.
        if let Some(t) = &ticket {
            fs.write(&t.path, &t.data)?;
        }
        let head = git(run, "git", args(&["rev-parse", "HEAD"])).await?;
        result.commit_sha = (!head.is_empty()).then_some(head);
        if opts.open_pr {
            git(run, "git", args(&["push", "-u", "origin", &branch])).await?;
            pushed = true;
            let list: Vec<String> = result
                .files
                .iter()
                .filter(|x| x.action == PullAction::Pulled)
                .map(|x| format!("{} {}", x.file, x.sha256.as_deref().unwrap_or_default()))
                .collect();
            let released = release
                .as_ref()
                .map(|r| format!(" Release {r}."))
                .unwrap_or_default();
            let body = format!(
                "Applied files synced from the desk. rev {desk_rev}. {}.{released} Review and merge by hand.",
                list.join("; ")
            );
            let title = title
                .clone()
                .unwrap_or_else(|| format!("Pull {label} from the desk at {rev12}"));
            let mut pr = args(&[
                "pr", "create", "--title", &title, "--body", &body, "--head", &branch,
            ]);
            if let Some(base) = opts.base.as_ref().filter(|b| !b.is_empty()) {
                pr.extend(args(&["--base", base]));
            }
            let url = git(run, "gh", pr).await?;
            result.pr_url = (!url.is_empty()).then_some(url);
        }
        Ok(())
    }
    .await;
    let Err(e) = done else {
        return Ok(result);
    };
    // INK-R31: a pull that fails leaves the user on their own branch with a clean tree and no desk-pull branch,
    // unless the branch was already pushed (then it stays, and the message says so).
    if pushed {
        return Err(match e {
            Error::Refusal(r) => refusal(
                r.code,
                format!("{}. Branch {branch} was pushed; open the PR by hand. The local branch was kept", r.message),
            ),
            other => other,
        });
    }
    if let Some(t) = &ticket {
        paths.push(t.path.clone());
    }
    rollback(run, original.as_deref(), &branch, &paths).await;
    Err(e)
}

/// The branch the user is on, or the commit when detached; None when git cannot say.
async fn current_ref(run: &dyn Runner) -> Option<String> {
    let b = run
        .run("git", &args(&["rev-parse", "--abbrev-ref", "HEAD"]))
        .await
        .ok()?;
    if !b.is_empty() && b != "HEAD" {
        return Some(b);
    }
    let sha = run.run("git", &args(&["rev-parse", "HEAD"])).await.ok()?;
    (!sha.is_empty()).then_some(sha)
}

/// Best effort, each step on its own: back to the user's ref, written files removed, the new local branch deleted.
async fn rollback(run: &dyn Runner, original: Option<&str>, branch: &str, paths: &[String]) {
    if let Some(original) = original {
        let _ = run
            .run("git", &args(&["checkout", "-f", original, "--"]))
            .await;
    }
    let mut clean = args(&["clean", "-f", "--"]);
    clean.extend(paths.iter().map(|p| literal(p)));
    let _ = run.run("git", &clean).await;
    let _ = run.run("git", &args(&["branch", "-D", branch])).await;
}

/// INK-R10. Local only: each applied file's sha256 equals the stamp's entry for it. Needs no key and no network.
/// With no `applied` it checks every file the stamp lists.
pub fn stamp_verify(
    fs: &dyn ClientFs,
    applied: &[String],
    stamp_path: &str,
) -> Result<Value, Error> {
    let fail = |code: &str, reason: &str, message: String| {
        Ok(json!({ "ok": false, "code": code, "reason": reason, "message": message }))
    };
    let Some(stamp) = read_stamp(fs, stamp_path)? else {
        return fail(
            "stampMismatch",
            "noStamp",
            format!("no complete stamp at {stamp_path}"),
        );
    };
    let paths: Vec<String> = if applied.is_empty() {
        stamp.files.iter().map(|f| f.path.clone()).collect()
    } else {
        applied.to_vec()
    };
    if paths.is_empty() {
        return fail(
            "usage",
            "noStamp",
            format!("{stamp_path} is a single-file stamp; name the applied file to check"),
        );
    }
    // The stamp is a file in the repo: a path it lists must not read outside the repo.
    paths.iter().try_for_each(|p| assert_safe_file(p))?;
    let mut first = None;
    for path in &paths {
        let rev = &stamp.rev;
        let Some(want) = stamp_sha_for(&stamp, path) else {
            return fail(
                "stampMismatch",
                "drift",
                format!("DRIFT: {path} is not listed in the stamp {stamp_path} (rev {rev})"),
            );
        };
        let Some(data) = fs.read(path)? else {
            return fail("stampMismatch", "noFile", format!("{path} does not exist"));
        };
        let actual = sha256_hex(&data);
        if actual != want {
            return fail(
                "stampMismatch",
                "drift",
                format!("DRIFT: {path} sha256 {actual} != stamp {want} (rev {rev})"),
            );
        }
        first.get_or_insert(actual);
    }
    Ok(json!({ "ok": true, "rev": stamp.rev, "sha256": first, "checked": paths }))
}

/// INK-R07.
#[derive(Debug, Clone, Serialize)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum DiffResult {
    NoFile {
        reason: String,
    },
    Same {
        sha256: String,
    },
    Different {
        local_sha256: Option<String>,
        desk_sha256: String,
        desk_rev: String,
        diff: String,
        truncated: bool,
    },
}

const DIFF_MAX_LINES: usize = 3000;
const DIFF_MAX_OUT: usize = 200;

/// Line diff of the desk's current file against the repo's applied file (read-only).
pub async fn desk_diff(
    desk: &dyn DeskAdapter,
    fs: &dyn ClientFs,
    file: &str,
) -> Result<DiffResult, Error> {
    assert_safe_file(file)?;
    let d = desk.status(file).await?;
    let Some(want) = d.file_sha256 else {
        return Ok(DiffResult::NoFile {
            reason: format!("the desk has no file {file}"),
        });
    };
    let local = fs.read(&desk.applied_path(file))?;
    let local_sha = local.as_deref().map(sha256_hex);
    if local_sha.as_deref() == Some(&want) {
        return Ok(DiffResult::Same { sha256: want });
    }
    let remote = fetch_desk_file(desk, file, &want).await?;
    let local_text = String::from_utf8_lossy(local.as_deref().unwrap_or_default());
    let remote_text = String::from_utf8_lossy(&remote);
    let a: Vec<&str> = local_text.split('\n').collect();
    let b: Vec<&str> = remote_text.split('\n').collect();
    let (diff, truncated) = line_diff(&a, &b);
    Ok(DiffResult::Different {
        local_sha256: local_sha,
        desk_sha256: want,
        desk_rev: d.rev,
        diff,
        truncated,
    })
}

/// Small LCS diff: "-" lines only in the repo copy, "+" lines only on the desk. Capped.
pub fn line_diff(a: &[&str], b: &[&str]) -> (String, bool) {
    let (n, m) = (a.len(), b.len());
    if n > DIFF_MAX_LINES || m > DIFF_MAX_LINES {
        return (
            format!("(files too large to diff: {n} vs {m} lines; compare the sha256 values)"),
            true,
        );
    }
    let width = m + 1;
    let mut t = vec![0u32; (n + 1) * width];
    for i in (0..n).rev() {
        for j in (0..m).rev() {
            t[i * width + j] = if a[i] == b[j] {
                t[(i + 1) * width + j + 1] + 1
            } else {
                t[(i + 1) * width + j].max(t[i * width + j + 1])
            };
        }
    }
    let mut out = Vec::new();
    let (mut i, mut j) = (0, 0);
    while i < n || j < m {
        if i < n && j < m && a[i] == b[j] {
            i += 1;
            j += 1;
        } else if j < m && (i == n || t[i * width + j + 1] >= t[(i + 1) * width + j]) {
            out.push(format!("+{}", b[j]));
            j += 1;
        } else {
            out.push(format!("-{}", a[i]));
            i += 1;
        }
    }
    let truncated = out.len() > DIFF_MAX_OUT;
    out.truncate(DIFF_MAX_OUT);
    (out.join("\n"), truncated)
}
