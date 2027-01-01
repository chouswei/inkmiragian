//! INK-R86 to INK-R96: the core of circuit_digest and `systemiragian circuit digest`. Order: check versions, hash,
//! export through a read-only PCBCraft session, build the graph, check the files did not change, read the Copperleaf
//! baseline through its adapter, write MemNet, stage a proposal through the adapter. A PCBCraft project is written only by the desk-gated update (INK-R95).

mod findings;
mod graph;
mod pcbcraft;
mod project;
mod write;

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use regex::Regex;
use serde_json::{json, Map, Value};

use crate::adapters::copperleaf_circuit::CircuitBaseline;
use crate::adapters::{self, CircuitDesk};
use crate::app::{self, Deps};
use crate::errors::{Error, Refusal, RefusalCode};
use crate::gateway::Gateway;
use crate::js;
use crate::memnet;
use findings::{clean, scrub_paths, Finding};
use graph::{Bom, Graph, GraphInput, Netlist, Snapshots};
use pcbcraft::{Cli, Session};
use project::{read_project, sha256, Project};

const SESSIONS_FILE: &str = "circuit-sessions.json";
const MAX_RENDER_CHARS: usize = 700_000;

#[derive(Default, Clone)]
pub struct Input {
    pub file_path: String,
    pub doc_key: String,
    pub operation: Option<String>,
    pub session: Option<String>,
    /// Anything but `Some(false)` is a dry run.
    pub dry_run: Option<bool>,
    pub prune: bool,
    pub include_step: bool,
    pub include_renders: bool,
    pub stage_to_copperleaf: bool,
    pub copperleaf_project: Option<String>,
    pub forward_proposal_id: Option<String>,
    pub export_fabrication_to: Option<String>,
}

/// One preview held open until it is applied, replaced or lost. The plan token never leaves this process.
pub struct Held {
    session: Session,
    plan_token: String,
    revision: Value,
    source_sha256: String,
    proposal_id: String,
    canonical_graph_hash: String,
    forward_update: Value,
}

pub type Forwards = HashMap<String, Held>;

/// Ends every held preview; the plan tokens die with the sessions.
pub async fn close_held_previews(forwards: &mut Forwards) {
    for (_, mut held) in forwards.drain() {
        held.session.close().await;
    }
}

fn refuse(code: RefusalCode, message: impl Into<String>) -> Error {
    Refusal::new(code, message).into()
}

fn usage(message: &str) -> Error {
    refuse(RefusalCode::Usage, message)
}

struct Render {
    kind: &'static str,
    /// "doc" or a sheet id.
    target: String,
    media_type: &'static str,
    data: Vec<u8>,
}

struct Exports {
    revision: Value,
    schematic: Netlist,
    board: Option<Netlist>,
    board_failed: bool,
    boms: Vec<Bom>,
    preview: Option<Value>,
}

/// Removes every plan token from a PCBCraft reply (INK-R95).
fn without_token(v: &Value) -> Value {
    match v {
        Value::Array(a) => a.iter().map(without_token).collect(),
        Value::Object(m) => Value::Object(
            m.iter()
                .filter(|(k, _)| *k != "plan_token")
                .map(|(k, x)| (k.clone(), without_token(x)))
                .collect(),
        ),
        other => other.clone(),
    }
}

fn token_of(reply: &Value) -> String {
    let nested = js::get(js::get(reply, "board_update_preview"), "plan_token");
    js::string(if nested.is_null() {
        js::get(reply, "plan_token")
    } else {
        nested
    })
}

async fn required(session: &mut Session, command: &str, params: Value) -> Result<Value, Error> {
    let r = session.execute(command, params).await;
    if r.is_error {
        return Err(refuse(
            RefusalCode::PcbcraftFailed,
            format!("PCBCraft could not run {command} ({})", r.error_code()),
        ));
    }
    Ok(r.body)
}

fn variant_names(reply: &Value) -> Vec<String> {
    let holder = if reply["variants"].is_array() {
        Some(reply)
    } else {
        reply
            .as_object()
            .and_then(|m| m.values().find(|v| v["variants"].is_array()))
    };
    holder
        .map_or(&[][..], |h| js::array(&h["variants"]))
        .iter()
        .map(|v| {
            if let Value::String(s) = v {
                return s.clone();
            }
            let id = js::get(v, "id");
            js::string(if id.is_null() { js::get(v, "name") } else { id })
        })
        .filter(|s| !s.is_empty())
        .collect()
}

/// `project.bom` returns `columns` (headers) and `rows` of cell text; each row becomes one record (INK-R89).
fn bom_rows(reply: &Value) -> Result<Vec<Value>, Error> {
    let shape = || {
        refuse(
            RefusalCode::PcbcraftFailed,
            "PCBCraft returned a BOM in an unexpected shape",
        )
    };
    let columns = reply["columns"].as_array().ok_or_else(shape)?;
    let rows = reply["rows"].as_array().ok_or_else(shape)?;
    rows.iter()
        .map(|row| {
            let cells = row.as_array().ok_or_else(shape)?;
            let record: Map<String, Value> = columns
                .iter()
                .enumerate()
                .map(|(i, name)| {
                    let cell = cells.get(i).filter(|c| !c.is_null());
                    let cell = cell.cloned().unwrap_or_else(|| Value::from(""));
                    (js::raw_string(name), cell)
                })
                .collect();
            Ok(Value::Object(record))
        })
        .collect()
}

/// The three exports and the non-mutating update preview of one PCBCraft session (INK-R89, INK-R90).
async fn export_all(session: &mut Session, project: &Project) -> Result<Exports, Error> {
    let mut revisions: Vec<Value> = Vec::new();
    let mut note = |reply: &Value| {
        let r = &reply["revision"];
        if r.is_number() && !revisions.contains(r) {
            revisions.push(r.clone());
        }
    };
    let s = required(session, "project.export_netlist", json!({})).await?;
    note(&s);
    let schematic = graph::parse_netlist(&s["netlist"], "schematic")?;
    let mut boms = Vec::new();
    let inspected = required(session, "project.inspect_variants", json!({})).await?;
    let variants = std::iter::once(None).chain(variant_names(&inspected).into_iter().map(Some));
    for variant in variants {
        let params = json!({ "grouped": false, "variant": variant });
        let b = required(session, "project.bom", params).await?;
        note(&b);
        boms.push(Bom {
            variant: variant.unwrap_or_else(|| "base".to_owned()),
            rows: bom_rows(&b)?,
        });
    }
    let mut board = None;
    let mut board_failed = false;
    if let Some(b) = &project.board {
        let reply = session
            .execute("pcb.export_netlist", json!({ "board": b.id }))
            .await;
        if reply.is_error {
            board_failed = true;
        } else {
            note(&reply.body);
            board = Some(graph::parse_netlist(&reply.body["netlist"], "accepted")?);
        }
    }
    if revisions.len() > 1 {
        return Err(refuse(
            RefusalCode::SourceChanged,
            "the schematic netlist, board netlist and BOM report different PCBCraft revisions; run the digest again",
        ));
    }
    let revision = revisions.pop().unwrap_or_else(|| Value::from(0));
    let mut preview = None;
    if let Some(b) = &project.board {
        let params = json!({ "board": b.id, "expected_revision": revision });
        let reply = session.execute("pcb.preview_update", params).await;
        preview = (!reply.is_error).then_some(reply.body);
    }
    Ok(Exports {
        revision,
        schematic,
        board,
        board_failed,
        boms,
        preview,
    })
}

fn image(reply: &pcbcraft::Reply) -> Option<Vec<u8>> {
    let data = reply.image.as_deref().filter(|_| !reply.is_error)?;
    Some(js::base64(data)).filter(|d| !d.is_empty())
}

/// INK-R90: optional renders. A failed one is named in a missingArtifact finding and the graph is kept.
async fn renders(
    session: &mut Session,
    cli: &Cli,
    project: &Project,
    input: &Input,
    temp: &Path,
) -> (Vec<Render>, Vec<Finding>) {
    let mut out = Vec::new();
    let mut found = Vec::new();
    let mut missing = |name: &str| {
        found.push(Finding::own(
            "missingArtifact",
            input.doc_key.clone(),
            format!("the {name} could not be exported"),
        ));
    };
    for (id, name) in &project.sheets {
        let r = session
            .execute("schematic.render_sheet", json!({ "sheet": id }))
            .await;
        match image(&r) {
            Some(data) => out.push(Render {
                kind: "schematicSheet",
                target: id.clone(),
                media_type: "image/png",
                data,
            }),
            None => missing(&format!("schematic render of sheet {}", clean(name))),
        }
    }
    if let Some(board) = &project.board {
        let r = session
            .execute("pcb.render_layout", json!({ "board": board.id }))
            .await;
        match image(&r) {
            Some(data) => out.push(Render {
                kind: "boardLayout",
                target: "doc".to_owned(),
                media_type: "image/png",
                data,
            }),
            None => missing("board layout render"),
        }
    }
    let path = project.path.to_string_lossy();
    let files = [
        (
            input.include_renders,
            "board3d",
            "board 3D picture",
            "image/png",
            "board.png",
        ),
        (
            input.include_step,
            "boardStep",
            "STEP export",
            "model/step",
            "board.step",
        ),
    ];
    for (wanted, kind, name, media_type, file_name) in files {
        if !wanted || project.board.is_none() {
            continue;
        }
        let file = temp.join(file_name);
        let file_text = file.to_string_lossy();
        let args: Vec<&str> = if kind == "board3d" {
            vec!["snapshot", &path, "iso", &file_text, "--size", "1200x900"]
        } else {
            vec!["export-step", &path, &file_text]
        };
        let (code, _) = cli.run(&args).await;
        match (code == 0).then(|| std::fs::read(&file).ok()).flatten() {
            Some(data) => out.push(Render {
                kind,
                target: "doc".to_owned(),
                media_type,
                data,
            }),
            None => missing(name),
        }
    }
    (out, found)
}

struct Local {
    project: Project,
    version: String,
    doc_key: String,
    exports: Exports,
    findings: Vec<Finding>,
    renders: Vec<Render>,
}

impl Local {
    fn graph_input(&self) -> GraphInput<'_> {
        GraphInput {
            doc_key: &self.doc_key,
            project: &self.project,
            pcbcraft_version: &self.version,
            schematic: &self.exports.schematic,
            board: self.exports.board.as_ref(),
            boms: &self.exports.boms,
        }
    }
}

/// Everything read from the user's PC: exports, renders, check, and the proof that the files stayed the same.
async fn read_local(
    input: &Input,
    cli: &Cli,
    project: Project,
    session: &mut Session,
) -> Result<Local, Error> {
    // Removed when dropped.
    let temp = tempfile::Builder::new()
        .prefix("systemiragian-circuit-")
        .tempdir()?;
    let exports = export_all(session, &project).await?;
    let (art, mut found) = renders(session, cli, &project, input, temp.path()).await;
    let mut local = Local {
        project,
        version: cli.version.clone(),
        doc_key: input.doc_key.clone(),
        exports,
        findings: Vec::new(),
        renders: art,
    };
    let i = local.graph_input();
    let k = i.keys();
    found.extend(findings::netlist_findings(k, i.schematic, i.board));
    found.extend(findings::board_findings(
        k,
        i.project,
        i.schematic,
        i.board,
        local.exports.preview.as_ref(),
    ));
    if let Some(b) = &local.project.board {
        let board = k.board(&b.id);
        let document = b.document.as_ref().unwrap_or(&Value::Null);
        let placed = document["footprints"]
            .as_array()
            .is_some_and(|f| !f.is_empty());
        if !js::truthy(&document["baseline"]) && placed {
            found.push(Finding::own(
                "outOfSync",
                board.clone(),
                "the board has no accepted baseline".to_owned(),
            ));
        }
        if local.exports.board_failed {
            found.push(Finding::own(
                "checkUnavailable",
                board,
                "the board netlist could not be exported; saved board data is kept".to_owned(),
            ));
        }
    }
    let path = local.project.path.to_string_lossy().into_owned();
    let (code, stdout) = cli.run(&["check", &path, "--json", "-"]).await;
    found.extend(findings::check_findings(
        local.graph_input().keys(),
        code,
        &stdout,
    ));
    if read_project(&input.file_path)?.sha256 != local.project.sha256 {
        return Err(refuse(
            RefusalCode::SourceChanged,
            "the project files changed while they were exported; run the digest again",
        ));
    }
    local.findings = found;
    Ok(local)
}

struct Made {
    graph: Graph,
    hash: String,
    outputs: String,
    findings: Vec<Finding>,
    render_sha256: Vec<String>,
}

/// The graph with its render and finding nodes, and the hashes that identify it.
fn assemble(local: &Local, mut all: Vec<Finding>) -> Made {
    let i = local.graph_input();
    let k = i.keys();
    let doc = &local.doc_key;
    let mut graph = graph::build(&i);
    if local.exports.board_failed {
        graph.nodes.retain(|n| n.label != "CircuitPlacement");
        graph.edges.retain(|e| e.from_label != "CircuitPlacement");
        for n in graph.nodes.iter_mut().filter(|n| n.label == "SchPin") {
            n.props.retain(|p| p.0 != "pads");
        }
    }
    let mut render_sha256 = Vec::new();
    for r in &local.renders {
        let digest = sha256(&r.data);
        render_sha256.push(digest.clone());
        let data = STANDARD.encode(&r.data);
        if data.len() > MAX_RENDER_CHARS {
            all.push(Finding::own(
                "missingArtifact",
                doc.clone(),
                format!("the {} output is too large to store in MemNet", r.kind),
            ));
            continue;
        }
        let key = format!("{doc}:render:{}:{}", r.kind, r.target);
        let (to_label, to) = if r.target == "doc" {
            ("SchDoc", doc.clone())
        } else {
            ("SchSheet", k.sheet(&r.target))
        };
        graph.nodes.push(graph::Node {
            label: "CircuitRender",
            key: key.clone(),
            props: vec![
                ("kind", r.kind.to_owned()),
                ("mediaType", r.media_type.to_owned()),
                ("sha256", digest),
                ("data", data),
                ("manufacturingAssessment", "notAssessed".to_owned()),
            ],
        });
        graph.edges.push(graph::Edge {
            kind: "renderOf",
            from: key,
            from_label: "CircuitRender",
            to,
            to_label,
        });
    }
    let findings = findings::unique(all);
    graph::add_findings(&mut graph, doc, &findings);
    render_sha256.sort();
    Made {
        hash: graph::hash(&graph),
        outputs: sha256(js::stable(&json!(render_sha256)).as_bytes()),
        graph,
        findings,
        render_sha256,
    }
}

/// `name=n`, sorted by name.
fn counts<'a>(names: impl Iterator<Item = &'a str>) -> Vec<String> {
    let mut all: BTreeMap<&str, usize> = BTreeMap::new();
    for name in names {
        *all.entry(name).or_default() += 1;
    }
    all.into_iter().map(|(n, c)| format!("{n}={c}")).collect()
}

/// The snapshots with the netlist texts that the next read-back compares against.
fn proposal_snapshots(local: &Local, saved: Option<&Value>) -> Snapshots {
    let mut now = graph::snapshots(&local.graph_input());
    let doc = &local.doc_key;
    now.circuit.insert(
        format!("{doc}:netlist"),
        local.exports.schematic.text.clone().into(),
    );
    if let Some(board) = &local.exports.board {
        now.board
            .insert(format!("{doc}:boardNetlist"), board.text.clone().into());
    }
    // A board that could not be exported keeps what was saved before.
    if local.exports.board_failed {
        now.board = saved
            .map(|s| &s["boardSnapshot"])
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
    }
    now
}

/// project.compare_netlist against the netlists of the last human-saved digest (INK-R92).
async fn netlist_diff(
    session: &mut Session,
    local: &Local,
    saved: Option<&Value>,
) -> (Vec<Value>, Vec<Finding>) {
    let mut changes = Vec::new();
    let mut found = Vec::new();
    let doc = &local.doc_key;
    let pairs = [
        (
            "circuitSnapshot",
            format!("{doc}:netlist"),
            Some(&local.exports.schematic),
            "schematic",
        ),
        (
            "boardSnapshot",
            format!("{doc}:boardNetlist"),
            local.exports.board.as_ref(),
            "accepted",
        ),
    ];
    for (part, key, current, basis) in pairs {
        let before = saved
            .and_then(|s| s[part][key.as_str()].as_str())
            .filter(|b| !b.is_empty());
        let (Some(before), Some(current)) = (before, current) else {
            continue;
        };
        let params = json!({ "netlist": before, "report": "summary" });
        let r = session.execute("project.compare_netlist", params).await;
        let inner = &r.body["comparison"];
        let report = if inner.is_null() { &r.body } else { inner };
        let mut unavailable = |detail: String| {
            found.push(Finding::own("checkUnavailable", doc.clone(), detail));
        };
        if r.is_error || report["truncated"] == true {
            unavailable(format!("the {basis} netlist comparison could not run"));
            continue;
        }
        let netlist = json!({ "files": [{ "contents": before }] });
        match graph::parse_netlist(&netlist, basis) {
            Ok(previous) => changes.extend(findings::comparison_changes(
                local.graph_input().keys(),
                &r.body,
                &previous,
                current,
            )),
            Err(_) => unavailable(format!("the saved {basis} netlist cannot be read")),
        }
    }
    (changes, found)
}

#[allow(clippy::too_many_arguments)]
fn proposal_of(
    kind: &str,
    project_id: &str,
    base_rev: &str,
    local: &Local,
    made: &Made,
    snaps: Snapshots,
    changes: &[Value],
    include_renders: bool,
    forward_update: Option<&Value>,
) -> Map<String, Value> {
    let mut out = Map::new();
    let mut set = |k: &str, v: Value| {
        out.insert(k.to_owned(), v);
    };
    set("proposalKind", kind.into());
    set("projectId", project_id.into());
    set("baseRev", base_rev.into());
    set("docKey", local.doc_key.clone().into());
    set("sourceSha256", local.project.sha256.clone().into());
    set("canonicalGraphHash", made.hash.clone().into());
    set("pcbcraftVersion", local.version.clone().into());
    set("fileFormatVersion", local.project.format.clone().into());
    for (name, snapshot) in [
        ("circuitSnapshot", snaps.circuit),
        ("boardSnapshot", snaps.board),
        ("bomSnapshot", snaps.bom),
    ] {
        set(name, js::stable(&Value::Object(snapshot)).into());
    }
    if let Some(update) = forward_update {
        set("forwardUpdate", update.clone());
    }
    set("changes", changes.to_vec().into());
    set(
        "findings",
        made.findings.iter().map(Finding::value).collect(),
    );
    set("renderSha256", made.render_sha256.clone().into());
    let included: Vec<Value> = local
        .renders
        .iter()
        .filter(|_| include_renders)
        .map(|r| {
            json!({
                "name": format!("{}:{}", r.kind, r.target),
                "sha256": sha256(&r.data),
                "base64": STANDARD.encode(&r.data),
            })
        })
        .collect();
    set("includedRenders", included.into());
    set("manufacturingAssessment", "notAssessed".into());
    set("humanSaveRequired", true.into());
    out
}

/// (proposalId, baseRev)
type Staged = (String, String);

fn result_of(
    local: &Local,
    made: &Made,
    dry_run: bool,
    noop: bool,
    staged: Option<Staged>,
) -> Map<String, Value> {
    let mut out = Map::new();
    let mut set = |k: &str, v: Value| {
        out.insert(k.to_owned(), v);
    };
    set("dryRun", dry_run.into());
    set("sourceSha256", local.project.sha256.clone().into());
    set("canonicalGraphHash", made.hash.clone().into());
    set("pcbcraftVersion", local.version.clone().into());
    set("fileFormatVersion", local.project.format.clone().into());
    set("noop", noop.into());
    set(
        "nodeCounts",
        counts(made.graph.nodes.iter().map(|n| n.label)).into(),
    );
    set(
        "edgeCounts",
        counts(made.graph.edges.iter().map(|e| e.kind)).into(),
    );
    set(
        "findings",
        made.findings.iter().map(Finding::value).collect(),
    );
    set("renderSha256", made.render_sha256.clone().into());
    if let Some((id, base)) = staged {
        set("stagedProposalId", id.into());
        set("stagedBaseRev", base.into());
    }
    set("manufacturingAssessment", "notAssessed".into());
    out
}

/// The session given, else the one kept for this document while it lives, else a new one.
async fn memnet_session(g: &Gateway, input: &Input, dir: &Path) -> Result<String, Error> {
    if let Some(id) = &input.session {
        return Ok(id.clone());
    }
    let kind = write::kind();
    let slot = format!("{} {}", g.target(), input.doc_key);
    if let Some(id) = memnet::kept_session(dir, SESSIONS_FILE, &slot) {
        if memnet::session_rows(g, &id, &kind).await?.is_some() {
            return Ok(id);
        }
    }
    let id = memnet::open_session(g, &kind).await?;
    memnet::keep_session(dir, SESSIONS_FILE, &slot, &id)?;
    Ok(id)
}

struct Once<'a> {
    /// The Copperleaf adapter: everything asked of that desk goes through it.
    copperleaf: &'a dyn CircuitDesk,
    dry_run: bool,
    stage: bool,
    gateway: Option<&'a Gateway>,
}

async fn stage_on(
    copperleaf: &dyn CircuitDesk,
    proposal: Map<String, Value>,
) -> Result<String, Error> {
    let staged = copperleaf.stage_proposal(&Value::Object(proposal)).await?;
    Ok(js::string(js::get(&staged, "proposalId")))
}

/// digest and readBack: the graph into MemNet and, when asked, the difference onto Copperleaf.
async fn digest_once(
    deps: &Deps,
    input: &Input,
    cli: &Cli,
    project: Project,
    o: Once<'_>,
) -> Result<Map<String, Value>, Error> {
    let mut session = cli.open(&project.path, true).await?;
    let done = digest_in(deps, input, cli, project, &o, &mut session).await;
    session.close().await;
    done
}

async fn digest_in(
    deps: &Deps,
    input: &Input,
    cli: &Cli,
    project: Project,
    o: &Once<'_>,
    session: &mut Session,
) -> Result<Map<String, Value>, Error> {
    let local = read_local(input, cli, project, session).await?;
    if o.dry_run {
        let made = assemble(&local, local.findings.clone());
        return Ok(result_of(&local, &made, true, false, None));
    }

    let mut desk: Option<(String, CircuitBaseline)> = None;
    let mut unreachable_face = None;
    let mut snaps = None;
    let mut changes: Vec<Value> = Vec::new();
    let mut all = local.findings.clone();
    let mut asked = None;
    if o.stage {
        let project_id =
            app::copperleaf_project(&deps.account, input.copperleaf_project.as_deref())?;
        match o
            .copperleaf
            .read_baseline(&project_id, &input.doc_key)
            .await
        {
            Ok(base) => asked = Some((project_id, base)),
            // With no face there is nothing to compare or stage, but the MemNet write below still runs.
            Err(Error::Refusal(r)) if r.code == RefusalCode::CopperleafFaceUnavailable => {
                unreachable_face = Some((project_id, r));
            }
            Err(e) => return Err(e),
        }
    }
    if let Some((project_id, base)) = asked {
        let saved = base.saved.as_ref();
        snaps = Some(proposal_snapshots(&local, saved));
        let (compared, found) = netlist_diff(session, &local, saved).await;
        all.extend(found);
        let mut by_key: Map<String, Value> = Map::new();
        let current = snaps.as_ref().map(|s| findings::diff_snapshots(saved, s));
        for c in compared.into_iter().chain(current.into_iter().flatten()) {
            by_key.insert(js::string(&c["elementKey"]), c);
        }
        let mut sorted: Vec<(String, Value)> = by_key.into_iter().collect();
        sorted.sort_by(|a, b| js::locale_cmp(&a.0, &b.0));
        changes = sorted.into_iter().map(|(_, c)| c).collect();
        all.extend(findings::desk_conflicts(
            &changes,
            saved,
            base.desk.as_ref(),
        ));
        desk = Some((project_id, base));
    }
    let made = assemble(&local, all);

    let doc = &input.doc_key;
    let known: HashSet<String> = desk
        .iter()
        .flat_map(|d| d.1.saved_findings.iter())
        .map(|f| graph::finding_key(doc, f))
        .collect();
    // A new or a resolved finding also needs a human Save, so that it is recorded or cleared (INK-R93).
    let current: HashSet<String> = made
        .findings
        .iter()
        .map(|f| graph::finding_key(doc, &f.value()))
        .collect();
    let mut proposal = None;
    let mut reused = None;
    if let (Some((project_id, base)), Some(snaps)) = (&desk, snaps) {
        if base.saved.is_none() || !changes.is_empty() || current != known {
            let pending: Vec<_> = base
                .pending
                .iter()
                .filter(|p| p.proposal["proposalKind"] == "readBack")
                .collect();
            let same = pending.iter().find(|p| {
                p.proposal["sourceSha256"] == local.project.sha256.as_str()
                    && p.proposal["canonicalGraphHash"] == made.hash.as_str()
            });
            if let Some(same) = same {
                reused = Some((
                    same.proposal_id.clone(),
                    js::string(&same.proposal["baseRev"]),
                ));
            } else if let Some(other) = pending.first() {
                return Err(refuse(
                    RefusalCode::PendingProposalConflict,
                    format!(
                        "proposal {} is still pending (source {}, graph {}, {} changes) and differs from this read-back (source {}, graph {}, {} changes); Save or reject it first. Nothing was written",
                        other.proposal_id,
                        js::string(&other.proposal["sourceSha256"]),
                        js::string(&other.proposal["canonicalGraphHash"]),
                        js::array(&other.proposal["changes"]).len(),
                        local.project.sha256,
                        made.hash,
                        changes.len()
                    ),
                ));
            } else {
                proposal = Some(proposal_of(
                    "readBack",
                    project_id,
                    &base.current_rev,
                    &local,
                    &made,
                    snaps,
                    &changes,
                    input.include_renders,
                    None,
                ));
            }
        }
    }

    let mut noop = false;
    if let Some(g) = o.gateway {
        let id = memnet_session(g, input, &deps.account.dir).await?;
        // Findings stay until a digest without them is saved by a human; board data stays when its export failed.
        let finding = format!("{doc}:finding:");
        let board_keys = [format!("{doc}:placement:"), format!("{doc}:board:")];
        let (no_base, board_failed) = (desk.is_none(), local.exports.board_failed);
        let retain = |key: &str| {
            (key.starts_with(&finding) && (no_base || known.contains(key)))
                || (board_failed && board_keys.iter().any(|p| key.starts_with(p)))
        };
        let provenance = write::Provenance {
            source_sha256: &local.project.sha256,
            graph_hash: &made.hash,
            outputs: &made.outputs,
        };
        noop = write::write(g, &id, &made.graph, doc, &provenance, input.prune, &retain).await?;
    }

    let noop = noop && proposal.is_none();
    let mut staged = reused;
    if let (Some((_, base)), Some(proposal)) = (&desk, proposal) {
        let id = stage_on(o.copperleaf, proposal).await?;
        staged = Some((id, base.current_rev.clone()));
    }
    if let Some((project_id, refusal)) = unreachable_face {
        // The adapter gives the refusal of the staging itself.
        let asked = json!({ "projectId": project_id, "docKey": doc });
        let e = o.copperleaf.stage_proposal(&asked).await.err();
        let e = e.unwrap_or(Error::Refusal(refusal));
        return Err(if o.gateway.is_some() {
            app::after_memnet(e)
        } else {
            e
        });
    }
    Ok(result_of(&local, &made, false, noop, staged))
}

/// previewForwardUpdate: an editable session, the preview, and a forwardUpdate proposal for a human to Save (INK-R95).
async fn preview(
    deps: &Deps,
    input: &Input,
    cli: &Cli,
    project: Project,
    forwards: &mut Forwards,
    copperleaf: &dyn CircuitDesk,
) -> Result<Map<String, Value>, Error> {
    if project.board.is_none() {
        return Err(usage("this project has no board to update"));
    }
    let dry_run = input.dry_run != Some(false);
    if !dry_run {
        if let Some(mut old) = forwards.remove(&input.doc_key) {
            old.session.close().await;
        }
    }
    let mut session = cli.open(&project.path, dry_run).await?;
    match preview_in(deps, input, cli, project, &mut session, copperleaf).await {
        Ok((result, Some(held))) => {
            forwards.insert(input.doc_key.clone(), held.into_held(session));
            Ok(result)
        }
        Ok((result, None)) => {
            session.close().await;
            Ok(result)
        }
        Err(e) => {
            session.close().await;
            Err(e)
        }
    }
}

struct Pending {
    plan_token: String,
    revision: Value,
    source_sha256: String,
    proposal_id: String,
    canonical_graph_hash: String,
    forward_update: Value,
}

impl Pending {
    fn into_held(self, session: Session) -> Held {
        Held {
            session,
            plan_token: self.plan_token,
            revision: self.revision,
            source_sha256: self.source_sha256,
            proposal_id: self.proposal_id,
            canonical_graph_hash: self.canonical_graph_hash,
            forward_update: self.forward_update,
        }
    }
}

async fn preview_in(
    deps: &Deps,
    input: &Input,
    cli: &Cli,
    project: Project,
    session: &mut Session,
    copperleaf: &dyn CircuitDesk,
) -> Result<(Map<String, Value>, Option<Pending>), Error> {
    let local = read_local(input, cli, project, session).await?;
    let made = assemble(&local, local.findings.clone());
    if input.dry_run != Some(false) {
        return Ok((result_of(&local, &made, true, false, None), None));
    }
    let no_preview = || {
        refuse(
            RefusalCode::PcbcraftFailed,
            "PCBCraft returned no update preview",
        )
    };
    let reply = local.exports.preview.as_ref().ok_or_else(no_preview)?;
    let plan_token = token_of(reply);
    let board = local.project.board.as_ref().ok_or_else(no_preview)?;
    if plan_token.is_empty() {
        return Err(no_preview());
    }
    let inner = &reply["board_update_preview"];
    let body = js::object(if inner.is_null() { reply } else { inner });
    let mut deferred: Vec<Value> = Vec::new();
    for c in js::array(&body["change_choices"]) {
        if !c["blocked_by"].is_null() {
            let id = js::number(js::to_number(c.get("id")));
            if !deferred.contains(&id) {
                deferred.push(id);
            }
        }
    }
    let forward_update = json!({
        "boardId": board.id,
        "previewChanges": without_token(&body),
        "deferredChanges": deferred,
    });
    let project_id = app::copperleaf_project(&deps.account, input.copperleaf_project.as_deref())?;
    let base = copperleaf
        .read_baseline(&project_id, &input.doc_key)
        .await?;
    let proposal = proposal_of(
        "forwardUpdate",
        &project_id,
        &base.current_rev,
        &local,
        &made,
        proposal_snapshots(&local, base.saved.as_ref()),
        &[],
        input.include_renders,
        Some(&forward_update),
    );
    let proposal_id = stage_on(copperleaf, proposal).await?;
    let staged = (proposal_id.clone(), base.current_rev.clone());
    let result = result_of(&local, &made, false, false, Some(staged));
    let held = Pending {
        plan_token,
        revision: local.exports.revision.clone(),
        source_sha256: local.project.sha256.clone(),
        proposal_id,
        canonical_graph_hash: made.hash,
        forward_update,
    };
    Ok((result, Some(held)))
}

/// PCBCraft refuses to apply a preview with blockers unless `exclude_changes` is named, even as [] (INK-R95).
fn has_blockers(update: &Value) -> bool {
    !js::array(&update["previewChanges"]["changes"]["blockers"]).is_empty()
}

/// applyForwardUpdate: apply only a preview that a human saved on Copperleaf, in the same PCBCraft session (INK-R95).
async fn apply(
    deps: &Deps,
    input: &Input,
    cli: &Cli,
    project: Project,
    forwards: &mut Forwards,
    copperleaf: &dyn CircuitDesk,
) -> Result<Map<String, Value>, Error> {
    if input.dry_run != Some(false) {
        return Err(usage(
            "applyForwardUpdate writes the project, so it needs dryRun false",
        ));
    }
    let proposal_id = input
        .forward_proposal_id
        .as_deref()
        .filter(|p| !p.is_empty())
        .ok_or_else(|| usage("applyForwardUpdate needs forwardProposalId"))?;
    let project_id = app::copperleaf_project(&deps.account, input.copperleaf_project.as_deref())?;
    let not_saved = |m: &str| refuse(RefusalCode::ForwardUpdateNotSaved, m);
    let state = copperleaf
        .read_proposal(&project_id, proposal_id)
        .await?
        .filter(|s| {
            s.proposal["proposalKind"] == "forwardUpdate"
                && s.proposal["docKey"] == input.doc_key.as_str()
                && (s.human_saved || s.superseded)
        })
        .ok_or_else(|| {
            not_saved("Copperleaf does not show that a human saved this forwardUpdate proposal; nothing was changed")
        })?;
    let mut stale = None;
    if state.superseded {
        stale = Some("the Copperleaf proposal was superseded");
    } else {
        let live = forwards
            .get_mut(&input.doc_key)
            .filter(|h| h.proposal_id == proposal_id)
            .and_then(|h| h.session.alive().then_some(&*h));
        match live {
            Some(h) => {
                if h.source_sha256 != project.sha256 {
                    stale = Some("the project changed on disk after the preview");
                } else if state.proposal["canonicalGraphHash"] != h.canonical_graph_hash.as_str()
                    || js::stable(&state.proposal["forwardUpdate"]) != js::stable(&h.forward_update)
                {
                    return Err(not_saved(
                        "the saved proposal is not the preview that was staged; nothing was changed",
                    ));
                }
            }
            None => stale = Some("the PCBCraft session of that preview has ended"),
        }
    }
    let held = match stale {
        None => forwards.remove(&input.doc_key),
        Some(_) => None,
    };
    let Some(mut held) = held else {
        let why = stale.unwrap_or("the PCBCraft session of that preview has ended");
        return again(deps, input, cli, forwards, why, copperleaf).await;
    };

    let mut params = json!({
        "board": held.forward_update["boardId"],
        "expected_revision": held.revision,
        "plan_token": held.plan_token,
    });
    let deferred = &held.forward_update["deferredChanges"];
    if !js::array(deferred).is_empty() || has_blockers(&held.forward_update) {
        params["exclude_changes"] = deferred.clone();
    }
    let applied = held.session.execute("pcb.apply_update", params).await;
    if applied.is_error {
        held.session.close().await;
        let why = format!("PCBCraft refused the preview ({})", applied.error_code());
        return again(deps, input, cli, forwards, &why, copperleaf).await;
    }
    let result = without_token(&applied.body["board_update_result"]);
    let saved = held.session.execute("file.save", json!({})).await;
    held.session.close().await;
    let save_failed = saved.is_error.then(|| {
        format!(
            "file.save failed ({}); the project on disk was not changed",
            saved.error_code()
        )
    });

    let after = || read_project(&input.file_path);
    let dry = || Once {
        copperleaf,
        dry_run: true,
        stage: false,
        gateway: None,
    };
    let note = match save_failed {
        Some(note) => note,
        None => {
            let write = Once {
                copperleaf,
                dry_run: false,
                stage: true,
                gateway: None,
            };
            match digest_once(deps, input, cli, after()?, write).await {
                Ok(mut read_back) => {
                    read_back.insert("boardUpdateResult".to_owned(), result);
                    return Ok(read_back);
                }
                Err(e) => {
                    let why = match &e {
                        Error::Refusal(r) => format!("{}: {}", r.code.as_str(), r.message),
                        other => other.to_string(),
                    };
                    format!(
                        "the update was applied and saved; read-back stopped with {}",
                        clean(&why)
                    )
                }
            }
        }
    };
    let mut local = digest_once(deps, input, cli, after()?, dry()).await?;
    local.insert("dryRun".to_owned(), false.into());
    local.insert("boardUpdateResult".to_owned(), result);
    local.insert("forwardUpdateNote".to_owned(), note.into());
    Ok(local)
}

/// A stale preview applies nothing: it is staged anew and needs a new human Save.
async fn again(
    deps: &Deps,
    input: &Input,
    cli: &Cli,
    forwards: &mut Forwards,
    why: &str,
    copperleaf: &dyn CircuitDesk,
) -> Result<Map<String, Value>, Error> {
    let project = read_project(&input.file_path)?;
    let mut out = preview(deps, input, cli, project, forwards, copperleaf).await?;
    let note =
        format!("nothing was applied: {why}. A new preview is staged and needs a new human Save");
    out.insert("forwardUpdateNote".to_owned(), note.into());
    Ok(out)
}

/// INK-R96: the fabrication folder must be new and outside the project.
fn fabrication_dir(target: &str, project: &Project) -> Result<PathBuf, Error> {
    let dir = project::resolve(Path::new(target));
    let inside = !project.is_archive && dir.starts_with(&project.path);
    // A symlinked parent must not lead back into the project.
    let parent = dir.parent().unwrap_or(&dir);
    let parent = std::fs::canonicalize(parent).unwrap_or_else(|_| parent.to_owned());
    let real = dir
        .file_name()
        .map_or_else(|| parent.clone(), |n| parent.join(n));
    let inside_real =
        !project.is_archive && real.starts_with(std::fs::canonicalize(&project.path)?);
    if inside || inside_real {
        return Err(usage("exportFabricationTo must be outside the project"));
    }
    if std::fs::metadata(&dir).is_ok() {
        return Err(usage("exportFabricationTo must name a new directory"));
    }
    Ok(dir)
}

/// Refusals keep their code; every error loses absolute paths (INK-R91).
pub async fn digest(deps: &Deps, input: &Input, forwards: &mut Forwards) -> Result<Value, Error> {
    let copperleaf = adapters::copperleaf_adapter();
    digest_through(deps, input, forwards, &copperleaf).await
}

/// `digest` with the Copperleaf adapter to use. The tool and the CLI always use the registry's.
pub async fn digest_through(
    deps: &Deps,
    input: &Input,
    forwards: &mut Forwards,
    copperleaf: &dyn CircuitDesk,
) -> Result<Value, Error> {
    match dispatch(deps, input, forwards, copperleaf).await {
        Ok(result) => Ok(Value::Object(result)),
        Err(Error::Refusal(mut r)) => {
            r.message = scrub_paths(&r.message);
            Err(Error::Refusal(r))
        }
        Err(e @ Error::Atelier(_)) => Err(e),
        Err(e) => Err(Error::Failed(clean(&e.to_string()))),
    }
}

async fn dispatch(
    deps: &Deps,
    input: &Input,
    forwards: &mut Forwards,
    copperleaf: &dyn CircuitDesk,
) -> Result<Map<String, Value>, Error> {
    let operation = input.operation.as_deref().unwrap_or("digest");
    let dry_run = input.dry_run != Some(false);
    let shaped = |pattern: &str, v: &str| Regex::new(pattern).is_ok_and(|re| re.is_match(v));
    if !shaped(r"^[A-Za-z0-9_.-]{1,64}$", &input.doc_key) {
        return Err(usage("docKey must be 1 to 64 letters, digits, _ . or -"));
    }
    if input
        .session
        .as_deref()
        .is_some_and(|s| !shaped(r"^[A-Za-z0-9._:-]{1,128}$", s))
    {
        return Err(usage("session is not a MemNet session id"));
    }
    let forward = matches!(operation, "previewForwardUpdate" | "applyForwardUpdate");
    if input.export_fabrication_to.is_some() && forward {
        return Err(usage(
            "exportFabricationTo goes with digest or readBack only",
        ));
    }
    let cli = Cli::tested(&deps.env).await?;
    let project = read_project(&input.file_path)?;
    if operation == "previewForwardUpdate" {
        return preview(deps, input, &cli, project, forwards, copperleaf).await;
    }
    if operation == "applyForwardUpdate" {
        return apply(deps, input, &cli, project, forwards, copperleaf).await;
    }

    if input.export_fabrication_to.is_some() && dry_run {
        return Err(usage(
            "exportFabricationTo writes files, so it needs dryRun false",
        ));
    }
    let dir = input
        .export_fabrication_to
        .as_deref()
        .map(|t| fabrication_dir(t, &project))
        .transpose()?;
    // A refused target or a missing credential stops the run before PCBCraft opens the project (INK-R83).
    let gateway = if dry_run {
        None
    } else {
        Some(Gateway::open(&deps.env, &deps.account.dir).await?)
    };
    let stage = !dry_run && (operation == "readBack" || input.stage_to_copperleaf);
    let path = project.path.to_string_lossy().into_owned();
    let once = Once {
        copperleaf,
        dry_run,
        stage,
        gateway: gateway.as_ref(),
    };
    let mut result = digest_once(deps, input, &cli, project, once).await?;
    let Some(dir) = dir else { return Ok(result) };

    std::fs::create_dir(&dir)?;
    let file = "fabrication.zip";
    let target = dir.join(file);
    let (code, _) = cli
        .run(&["export", &path, "Fabrication", &target.to_string_lossy()])
        .await;
    if code != 0 {
        let _ = std::fs::remove_dir_all(&dir);
        return Err(refuse(
            RefusalCode::PcbcraftFailed,
            "pcbcraft-cli export did not produce the fabrication files; the project needs a saved output recipe named Fabrication",
        ));
    }
    std::fs::write(
        dir.join("REQUIRES-HUMAN-REVIEW.txt"),
        "These fabrication files are not assessed (notAssessed). A human must review them before any use.\n",
    )?;
    result.insert(
        "fabricationExport".to_owned(),
        json!({ "file": file, "requiresHumanReview": true }),
    );
    Ok(result)
}
