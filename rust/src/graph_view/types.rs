//! INK-R101 to INK-R110: inputs, results and refusals of the desk working-graph view.

use serde::Serialize;

pub const VIEW_KINDS: [&str; 4] = ["overview", "neighbourhood", "traversal", "outline"];
pub const VIEW_FORMATS: [&str; 3] = ["html", "text", "json"];
pub const VIEW_SOURCES: [&str; 2] = ["desk", "memnet"];

/// INK-R109: a change that removes or renames a JSON field must change this.
pub const FORMAT_VERSION: &str = "inkmiragian-graph-view/1";

/// The same input for `systemiragian view` and `graph_view` (INK-R101). No field holds a credential.
#[derive(Debug, Clone, Default)]
pub struct GraphViewInput {
    pub root_directory: Option<String>,
    pub desk: Option<String>,
    pub source: Option<String>,
    pub memnet_session: Option<String>,
    pub view_kind: Option<String>,
    pub from_node: Option<String>,
    pub depth: Option<i64>,
    pub node_kinds: Vec<String>,
    pub edge_kinds: Vec<String>,
    pub output_format: Option<String>,
    /// INK-R102 deskMoved: view the current desk revision although the stamp is older.
    pub current_revision: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewNode {
    pub node_id: String,
    pub kind: String,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewEdge {
    pub from_node: String,
    pub to_node: String,
    pub kind: String,
}

#[derive(Debug, Clone, Default)]
pub struct ViewGraph {
    pub nodes: Vec<ViewNode>,
    pub edges: Vec<ViewEdge>,
    pub truncated: bool,
}

/// One read of a desk's saved graph: nodes and typed edges at one revision (INK-R163).
#[derive(Debug, Clone, Default)]
pub struct DeskRead {
    pub graph: ViewGraph,
    pub rev: String,
    pub project_id: Option<String>,
    pub no_match: bool,
}

/// INK-R109: the JSON view format. Field names and their order are fixed.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphViewDocument {
    pub format_version: &'static str,
    pub desk_project: String,
    pub desk_revision: String,
    pub stamp_revision: String,
    pub source: String,
    pub view_kind: String,
    pub from_node: Option<String>,
    pub depth: Option<i64>,
    pub node_kinds: Vec<String>,
    pub edge_kinds: Vec<String>,
    pub nodes: Vec<ViewNode>,
    pub edges: Vec<ViewEdge>,
    pub truncated: bool,
    pub warnings: Vec<String>,
}
