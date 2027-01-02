//! INK-R110: the one view engine behind `systemiragian view`, `graph_view` and CI checks. It checks the input and the
//! stamp, selects the source, reads the graph, applies the view kind, depth and filters, and emits html, text or json.
//! It writes nothing (INK-R103).

use std::collections::{BTreeSet, HashSet};
use std::path::Path;

use serde_json::{Map, Value};

use super::render::{render_html, render_text};
use super::sources::{
    around_query, desk_error, graph_query, parse_desk_reply, read_memnet_graph, read_memnet_record,
    DESK_MAX_DEPTH, GRAPH_EDGE_KINDS, GRAPH_NODE_KINDS,
};
use super::types::*;
use super::views::{containment_order, neighbourhood, normalise, traversal, Cut};
use crate::adapters::{self, unavailable, Availability};
use crate::core::DeskAdapter;
use crate::core::{assert_safe_file, stamp_verify, ClientFs};
use crate::errors::{Error, Refusal, RefusalCode};
use crate::memnet;
use crate::stamp::{parse_stamp, DeskStamp, STAMP_PATH};

#[derive(Debug, Clone)]
pub struct LinkedDesk {
    pub desk: String,
    pub adapter: String,
    pub project_id: Option<String>,
}

#[allow(async_fn_in_trait)] // used only generically, on one thread
pub trait ViewDeps {
    /// Reads files under one root directory.
    fn fs_for(&self, root: &str) -> Box<dyn ClientFs>;
    fn desks(&self) -> Result<Vec<LinkedDesk>, Error>;
    /// The desk_call relay path for one desk.
    async fn desk_call(
        &self,
        desk: &str,
        tool: &str,
        args: Map<String, Value>,
    ) -> Result<Value, Error>;
    /// The directory whose settings name the user's own graph.
    fn config_dir(&self) -> &Path;
    /// The adapter of one linked desk, for MemNet reads.
    async fn memnet(&self, desk: &str) -> Result<Box<dyn DeskAdapter>, Error>;
    /// Credentials this install holds; none may appear in an output.
    fn secrets(&self) -> Result<Vec<String>, Error>;
}

struct Asked {
    root: String,
    source: &'static str,
    view: &'static str,
    format: &'static str,
    from: Option<String>,
    depth: Option<i64>,
    node_kinds: Vec<String>,
    edge_kinds: Vec<String>,
}

fn refused(code: RefusalCode, message: impl Into<String>) -> Error {
    Refusal::new(code, message).into()
}

fn usage(message: impl Into<String>) -> Error {
    refused(RefusalCode::Usage, message)
}

fn one_of(list: &[&'static str], v: &str) -> Option<&'static str> {
    list.iter().find(|x| **x == v).copied()
}

fn cleaned(v: &[String]) -> Vec<String> {
    let set: BTreeSet<&str> = v
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect();
    set.into_iter().map(str::to_owned).collect()
}

/// The checks that need no file and no connection.
fn check_input(input: &GraphViewInput) -> Result<Asked, Error> {
    let from = input.from_node.as_deref().filter(|s| !s.is_empty());
    let default_view = if from.is_some() {
        "neighbourhood"
    } else {
        "overview"
    };
    let asked_view = input.view_kind.as_deref().unwrap_or(default_view);
    let Some(view) = one_of(&VIEW_KINDS, asked_view) else {
        let mut r = Refusal::new(
            RefusalCode::UnsupportedView,
            format!(
                "unsupported view \"{asked_view}\"; supported views: {}",
                VIEW_KINDS.join(", ")
            ),
        );
        r.supported_kinds = Some(VIEW_KINDS.map(str::to_owned).into());
        return Err(r.into());
    };
    let source = input.source.as_deref().unwrap_or("desk");
    let source = one_of(&VIEW_SOURCES, source).ok_or_else(|| {
        usage(format!(
            "unknown source \"{source}\"; give {}",
            VIEW_SOURCES.join(" or ")
        ))
    })?;
    let format = input.output_format.as_deref().unwrap_or("html");
    let format = one_of(&VIEW_FORMATS, format).ok_or_else(|| {
        usage(format!(
            "unknown format \"{format}\"; give {}",
            VIEW_FORMATS.join(", ")
        ))
    })?;
    let around = view == "neighbourhood" || view == "traversal";
    if around && from.is_none() {
        return Err(usage(format!(
            "the {view} view needs a chosen node (--from, fromNode)"
        )));
    }
    if !around && from.is_some() {
        return Err(usage(format!(
            "the {view} view takes no chosen node; use neighbourhood or traversal"
        )));
    }
    let depth = input.depth.unwrap_or(1);
    if depth < 1 {
        return Err(usage("depth is a whole number of at least 1"));
    }
    Ok(Asked {
        root: input.root_directory.clone().unwrap_or_else(|| ".".into()),
        source,
        view,
        format,
        from: from.map(str::to_owned),
        depth: around.then_some(depth),
        node_kinds: cleaned(&input.node_kinds),
        edge_kinds: cleaned(&input.edge_kinds),
    })
}

/// INK-R102: the stamp is there, lists files, and every listed file still matches it.
fn check_stamp(fs: &dyn ClientFs) -> Result<DeskStamp, Error> {
    let stamp = fs
        .read(STAMP_PATH)?
        .and_then(|raw| parse_stamp(&String::from_utf8_lossy(&raw)))
        .ok_or_else(|| {
            refused(
                RefusalCode::StampMissing,
                format!("no complete stamp at {STAMP_PATH}; pull the desk first: systemiragian desk pull <desk> --all"),
            )
        })?;
    if stamp.files.is_empty() {
        return Err(refused(
            RefusalCode::LegacyStamp,
            format!("{STAMP_PATH} is a legacy single-file stamp; pull again to write a stamp that lists its files: systemiragian desk pull <desk> --all"),
        ));
    }
    for f in &stamp.files {
        assert_safe_file(&f.path)?;
    }
    let checked = stamp_verify(fs, &[], STAMP_PATH)?;
    if checked["ok"] != Value::Bool(true) {
        let why = checked["message"].as_str().unwrap_or_default();
        return Err(refused(
            RefusalCode::StalePull,
            format!("the pull recorded in {STAMP_PATH} is stale ({why}); restore the file or pull again: systemiragian desk pull <desk> --all"),
        ));
    }
    Ok(stamp)
}

/// The named desk, else the SysMLEdge desk linked to the stamp's project, else the only SysMLEdge desk.
fn pick_desk(desks: &[LinkedDesk], asked: Option<&str>, project_id: &str) -> Result<String, Error> {
    if let Some(asked) = asked {
        // INK-R108: a desk with no reachable face refuses with its own code, linked or not.
        let adapter = desks
            .iter()
            .find(|d| d.desk == asked)
            .map_or(asked, |d| d.adapter.as_str());
        if let Some(spec) = adapters::spec_of(adapter) {
            if let (Availability::FaceUnavailable, Some(code)) =
                (spec.availability, spec.call_refusal)
            {
                return Err(unavailable::face_refusal(spec.desk.as_str(), code).into());
            }
        }
        let hit = desks.iter().find(|d| d.desk == asked).ok_or_else(|| {
            refused(
                RefusalCode::NoSuchDesk,
                format!("no linked desk \"{asked}\"; see: systemiragian desk list"),
            )
        })?;
        if hit.adapter != "sysmledge" {
            return Err(refused(
                RefusalCode::GraphSourceMissing,
                format!("desk \"{asked}\" holds no such graph, neither from the desk nor from a MemNet session; only a SysMLEdge desk does"),
            ));
        }
        if hit
            .project_id
            .as_deref()
            .is_some_and(|p| !p.is_empty() && p != project_id)
        {
            return Err(usage(format!(
                "desk \"{asked}\" is linked to another project than {STAMP_PATH} records"
            )));
        }
        return Ok(hit.desk.clone());
    }
    let sysml: Vec<&LinkedDesk> = desks.iter().filter(|d| d.adapter == "sysmledge").collect();
    let hit = sysml
        .iter()
        .find(|d| d.project_id.as_deref() == Some(project_id))
        .or_else(|| {
            sysml.first().filter(|d| {
                sysml.len() == 1 && d.project_id.as_deref().unwrap_or_default().is_empty()
            })
        });
    hit.map(|d| d.desk.clone()).ok_or_else(|| {
        refused(
            RefusalCode::GraphSourceMissing,
            format!("no linked SysMLEdge desk for the project in {STAMP_PATH}; link the desk (systemiragian auth login)"),
        )
    })
}

fn same_rev(a: &str, b: &str) -> bool {
    a == b || (a.len().min(b.len()) >= 7 && (a.starts_with(b) || b.starts_with(a)))
}

/// INK-R102 deskMoved. Returns the warning to show when the caller chose the current revision.
fn check_rev(rev: &str, stamp: &DeskStamp, current: bool) -> Result<Option<String>, Error> {
    if same_rev(rev, &stamp.rev) {
        return Ok(None);
    }
    if !current {
        return Err(refused(
            RefusalCode::DeskRevMoved,
            format!("the graph is at desk revision {rev} but {STAMP_PATH} records {}; pull again, or ask for the current revision (--current, currentRevision)", stamp.rev),
        ));
    }
    Ok(Some(format!(
        "the graph is at desk revision {rev}, not the stamped revision {}",
        stamp.rev
    )))
}

/// INK-R105: a filter names only kinds the graph contains.
fn check_kinds<'a>(
    what: &str,
    asked: &[String],
    present: impl Iterator<Item = &'a str>,
    truncated: bool,
) -> Result<(), Error> {
    let mut known: BTreeSet<&str> = present.collect();
    // A cut read may have missed a kind: then any kind a desk graph can hold is accepted.
    if truncated {
        known.extend(if what == "node" {
            GRAPH_NODE_KINDS
        } else {
            GRAPH_EDGE_KINDS
        });
    }
    let bad: Vec<String> = asked
        .iter()
        .filter(|k| !known.contains(k.as_str()))
        .map(|k| format!("\"{k}\""))
        .collect();
    if bad.is_empty() {
        return Ok(());
    }
    let known = known.into_iter().collect::<Vec<_>>().join(", ");
    Err(refused(
        RefusalCode::UnknownKindFilter,
        format!(
            "the graph has no {what} kind {}; known {what} kinds: {}",
            bad.join(", "),
            if known.is_empty() { "none" } else { &known }
        ),
    ))
}

struct Graphs {
    /// What the view is cut from.
    read: ViewGraph,
    /// What filter values are judged against (the whole graph, as far as it was read).
    whole: Option<ViewGraph>,
    rev: String,
    warnings: Vec<String>,
}

fn node_missing(id: &str, cut: bool) -> Error {
    let cut = if cut {
        " in what was read (a read cap cut the graph)"
    } else {
        ""
    };
    refused(
        RefusalCode::NodeNotFound,
        format!("the graph has no node \"{id}\"{cut}; node ids are qualified names, listed by the overview and outline views"),
    )
}

async fn from_desk<D: ViewDeps>(
    deps: &D,
    input: &GraphViewInput,
    asked: &Asked,
    stamp: &DeskStamp,
) -> Result<Graphs, Error> {
    let desk = pick_desk(&deps.desks()?, input.desk.as_deref(), &stamp.project_id)?;
    let mut warnings: Vec<String> = Vec::new();
    let ask = |tool: &'static str, args: Map<String, Value>| {
        let desk = desk.clone();
        async move {
            let body = deps
                .desk_call(&desk, tool, args)
                .await
                .map_err(desk_error)?;
            parse_desk_reply(tool, &body)
        }
    };
    let mut check = |r: &DeskRead| -> Result<(), Error> {
        if r.project_id
            .as_ref()
            .is_some_and(|p| *p != stamp.project_id)
        {
            return Err(usage(format!(
                "desk \"{desk}\" answered for another project than {STAMP_PATH} records"
            )));
        }
        if let Some(w) = check_rev(&r.rev, stamp, input.current_revision)? {
            if !warnings.contains(&w) {
                warnings.push(w);
            }
        }
        Ok(())
    };
    let Some(from) = asked.from.as_deref() else {
        let g = ask("gql", graph_query()).await?;
        check(&g)?;
        return Ok(Graphs {
            read: g.graph,
            whole: None,
            rev: g.rev,
            warnings,
        });
    };
    let depth = asked.depth.unwrap_or(1);
    let mut around = ask("pin_map", around_query(from, depth)).await?;
    check(&around)?;
    if around.no_match || !around.graph.nodes.iter().any(|n| n.node_id == from) {
        return Err(node_missing(from, false));
    }
    // Filter values are judged against the whole graph, not only the neighbourhood.
    let mut all = None;
    if !asked.node_kinds.is_empty() || !asked.edge_kinds.is_empty() {
        let g = ask("gql", graph_query()).await?;
        check(&g)?;
        all = Some(g.graph);
    }
    if depth > DESK_MAX_DEPTH {
        around.graph.truncated = true;
        warnings.push(format!(
            "the desk was read to depth {DESK_MAX_DEPTH}, not {depth}"
        ));
    }
    let whole = all.map(|mut all| {
        all.nodes.extend(around.graph.nodes.iter().cloned());
        all.edges.extend(around.graph.edges.iter().cloned());
        all.truncated |= around.graph.truncated;
        all
    });
    Ok(Graphs {
        read: around.graph,
        whole,
        rev: around.rev,
        warnings,
    })
}

async fn from_memnet<D: ViewDeps>(
    deps: &D,
    input: &GraphViewInput,
    asked: &Asked,
    stamp: &DeskStamp,
) -> Result<Graphs, Error> {
    let missing = |m: String| refused(RefusalCode::GraphSourceMissing, m);
    let session = input
        .memnet_session
        .as_deref()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| missing("no MemNet session given; name the one that holds the desk graph (--memnet-session), or view from the desk (--source desk)".into()))?;
    let desk = pick_desk(&deps.desks()?, input.desk.as_deref(), &stamp.project_id)?;
    let g = deps.memnet(&desk).await?;
    memnet::own_graph(g.as_ref(), deps.config_dir()).await?;
    let (project, rev) = read_memnet_record(g.as_ref(), session).await?.ok_or_else(|| {
        refused(
            RefusalCode::GraphRevUnknown,
            "the MemNet session does not record the desk project and desk revision of its graph; nothing was rendered",
        )
    })?;
    if project != stamp.project_id {
        return Err(missing(format!("the MemNet session holds the graph of another desk project than {STAMP_PATH} records; give the matching session, or view from the desk (--source desk)")));
    }
    let warning = check_rev(&rev, stamp, input.current_revision)?;
    let read = read_memnet_graph(g.as_ref(), session).await?;
    if read.nodes.is_empty() {
        return Err(missing("the MemNet session holds no desk graph; view from the desk (--source desk), or give the MemNet session that holds it".into()));
    }
    if let Some(from) = asked.from.as_deref() {
        if !read.nodes.iter().any(|n| n.node_id == from) {
            return Err(node_missing(from, read.truncated));
        }
    }
    Ok(Graphs {
        read,
        whole: None,
        rev,
        warnings: warning.into_iter().collect(),
    })
}

/// Applies the view kind, then the kind filters; an edge is shown only when both its ends are (INK-R104).
fn shape(asked: &Asked, read: &ViewGraph) -> (Cut, usize) {
    let (all, dropped) = normalise(read);
    let from = asked.from.as_deref().unwrap_or_default();
    let depth = asked.depth.unwrap_or(1);
    let cut = match asked.view {
        "neighbourhood" => neighbourhood(&all, from, depth),
        "traversal" => traversal(&all, from, depth),
        _ => all,
    };
    let mut nodes = cut.nodes;
    if !asked.node_kinds.is_empty() {
        nodes.retain(|n| asked.node_kinds.contains(&n.kind));
    }
    let shown: HashSet<&str> = nodes.iter().map(|n| n.node_id.as_str()).collect();
    let mut edges = cut.edges;
    edges.retain(|e| {
        (asked.edge_kinds.is_empty() || asked.edge_kinds.contains(&e.kind))
            && shown.contains(e.from_node.as_str())
            && shown.contains(e.to_node.as_str())
    });
    if asked.view == "outline" {
        nodes = containment_order(&nodes, &edges)
            .into_iter()
            .map(|x| x.0.clone())
            .collect();
    }
    (Cut { nodes, edges }, dropped)
}

#[derive(Debug, Clone)]
pub struct GraphViewResult {
    pub document: GraphViewDocument,
    pub content: String,
}

pub async fn build_graph_view<D: ViewDeps>(
    input: &GraphViewInput,
    deps: &D,
) -> Result<GraphViewResult, Error> {
    let asked = check_input(input)?;
    let stamp = check_stamp(deps.fs_for(&asked.root).as_ref())?;
    let graphs = if asked.source == "memnet" {
        from_memnet(deps, input, &asked, &stamp).await?
    } else {
        from_desk(deps, input, &asked, &stamp).await?
    };
    let whole = graphs.whole.as_ref().unwrap_or(&graphs.read);
    check_kinds(
        "node",
        &asked.node_kinds,
        whole.nodes.iter().map(|n| n.kind.as_str()),
        whole.truncated,
    )?;
    check_kinds(
        "edge",
        &asked.edge_kinds,
        whole.edges.iter().map(|e| e.kind.as_str()),
        whole.truncated,
    )?;
    let (cut, dropped) = shape(&asked, &graphs.read);
    let mut warnings = graphs.warnings;
    if graphs.read.truncated {
        warnings.push("the graph was cut by a read cap; some nodes or edges are missing".into());
    }
    if dropped > 0 {
        warnings.push(format!(
            "{dropped} edge(s) left out because an end node was not read"
        ));
    }
    // INK-R108: no credential in an output, whatever the graph holds. Graph strings are redacted whole, before the
    // renderers clip or escape them.
    let mut held = deps.secrets()?;
    held.retain(|s| s.len() >= 6);
    let redact = |text: &str| {
        held.iter()
            .fold(text.to_owned(), |t, s| t.replace(s, "[redacted]"))
    };
    let document = GraphViewDocument {
        format_version: FORMAT_VERSION,
        desk_project: stamp.project_id.clone(),
        desk_revision: graphs.rev,
        stamp_revision: stamp.rev.clone(),
        source: asked.source.to_owned(),
        view_kind: asked.view.to_owned(),
        from_node: asked.from.as_deref().map(redact),
        depth: asked.depth,
        node_kinds: asked.node_kinds.iter().map(|s| redact(s)).collect(),
        edge_kinds: asked.edge_kinds.iter().map(|s| redact(s)).collect(),
        nodes: cut
            .nodes
            .iter()
            .map(|n| ViewNode {
                node_id: redact(&n.node_id),
                kind: redact(&n.kind),
                label: redact(&n.label),
            })
            .collect(),
        edges: cut
            .edges
            .iter()
            .map(|e| ViewEdge {
                from_node: redact(&e.from_node),
                to_node: redact(&e.to_node),
                kind: redact(&e.kind),
            })
            .collect(),
        truncated: graphs.read.truncated,
        warnings,
    };
    let content = match asked.format {
        "json" => serde_json::to_string_pretty(&document)
            .map_err(|_| Error::Failed("the result could not be written".to_owned()))?,
        "text" => render_text(&document),
        _ => render_html(&document),
    };
    let content = redact(&content);
    Ok(GraphViewResult { document, content })
}
