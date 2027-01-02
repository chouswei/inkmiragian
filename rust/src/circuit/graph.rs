//! INK-R50, INK-R88, INK-R89: parses PCBCraft's netlist and BOM exports and builds the circuit graph under the
//! existing schematic node and edge names plus the circuit ones. Every key is prefixed with the docKey.

use std::collections::{BTreeSet, HashMap};

use regex::Regex;
use serde_json::{json, Map, Value};

use super::findings::Finding;
use super::project::{sha256, Project};
use crate::errors::{Error, Refusal, RefusalCode};
use crate::js;

const SCHEMATIC_FORMAT: &str = "pcbcraft-netlist/1";
const BOARD_FORMAT: &str = "pcbcraft-netlist/2";

/// (part, terminal)
pub type Terminal = (String, String);

pub struct NetComponent {
    pub id: String,
    pub kind: String,
    pub reference: String,
    pub value: String,
    pub definition: String,
    /// (unit, symbol, sheet)
    pub units: Vec<(String, String, String)>,
    /// (terminal, name, pads)
    pub terminals: Vec<(String, String, Vec<String>)>,
    /// (name, footprint)
    pub package: Option<(String, Option<String>)>,
}

pub struct Net {
    pub id: Option<String>,
    pub name: String,
    pub terminals: Vec<Terminal>,
}

impl Net {
    /// A net's identity: its persistent UUID, or its sorted terminal set when that is null.
    pub fn identity(&self) -> String {
        match &self.id {
            Some(id) => id.clone(),
            None => {
                let set = terminal_set(&self.terminals);
                format!("set-{}", &sha256(set.as_bytes())[..32])
            }
        }
    }
}

pub struct Netlist {
    pub text: String,
    pub has_baseline: bool,
    pub components: Vec<NetComponent>,
    pub nets: Vec<Net>,
    pub findings: Vec<Value>,
}

pub struct Bom {
    pub variant: String,
    pub rows: Vec<Value>,
}

pub fn list(v: &Value) -> Vec<Value> {
    js::array(v).iter().map(js::object).collect()
}

pub fn terminal_set(terminals: &[Terminal]) -> String {
    let mut all: Vec<String> = terminals.iter().map(|(p, t)| format!("{p}.{t}")).collect();
    all.sort();
    all.join("+")
}

fn failed(m: &str) -> Error {
    Refusal::new(RefusalCode::PcbcraftFailed, m).into()
}

/// Reads the `netlist` part of an export reply and refuses any unlisted format or basis (INK-R88).
pub fn parse_netlist(netlist: &Value, basis: &str) -> Result<Netlist, Error> {
    let reply = js::object(netlist);
    let files = list(js::get(&reply, "files"));
    let file = files.first().unwrap_or(&reply);
    let contents = js::get(file, "contents")
        .as_str()
        .ok_or_else(|| failed("PCBCraft returned no netlist text"))?;
    let doc: Value = serde_json::from_str(contents)
        .map_err(|_| failed("PCBCraft returned a netlist that is not JSON"))?;
    let want = if basis == "schematic" {
        SCHEMATIC_FORMAT
    } else {
        BOARD_FORMAT
    };
    if js::get(&doc, "format") != want || js::get(&doc, "basis") != basis {
        return Err(Refusal::new(
            RefusalCode::UnknownFormatVersion,
            format!("the {basis} netlist is not {want} with basis {basis}"),
        )
        .into());
    }
    let text = |v: &Value, k: &str| js::string(js::get(v, k));
    let versioned = |v: &Value| {
        format!(
            "{}/{}@{}",
            text(v, "library"),
            text(v, "id"),
            text(v, "revision")
        )
    };
    let components = list(js::get(&doc, "components"))
        .iter()
        .map(|c| NetComponent {
            id: text(c, "id"),
            kind: text(c, "kind"),
            reference: text(c, "reference"),
            value: text(c, "value"),
            definition: versioned(js::get(c, "definition")),
            units: list(js::get(c, "units"))
                .iter()
                .map(|u| (text(u, "unit"), text(u, "symbol"), text(u, "sheet")))
                .collect(),
            terminals: list(js::get(c, "terminals"))
                .iter()
                .map(|t| {
                    let pads = js::array(js::get(t, "pads"))
                        .iter()
                        .map(js::raw_string)
                        .collect();
                    (text(t, "terminal"), text(t, "name"), pads)
                })
                .collect(),
            package: Some(js::get(c, "package"))
                .filter(|p| js::truthy(p))
                .map(|p| {
                    let footprint = js::get(p, "footprint").as_str().map(str::to_owned);
                    (versioned(p), footprint)
                }),
        })
        .collect();
    let nets = list(js::get(&doc, "nets"))
        .iter()
        .map(|n| Net {
            id: js::get(n, "id").as_str().map(str::to_owned),
            name: text(n, "name"),
            terminals: list(js::get(n, "terminals"))
                .iter()
                .map(|t| (text(t, "part"), text(t, "terminal")))
                .collect(),
        })
        .collect();
    Ok(Netlist {
        text: contents.to_owned(),
        has_baseline: js::truthy(js::get(js::get(&doc, "board"), "source")),
        components,
        nets,
        findings: list(js::get(&reply, "findings")),
    })
}

/// Every node label with its properties.
pub const NODE_PROPS: [(&str, &[&str]); 11] = [
    (
        "SchDoc",
        &[
            "reader",
            "projectId",
            "name",
            "pcbcraftVersion",
            "fileFormatVersion",
            "netlistFormat",
            "boardNetlistFormat",
            "sourceSha256",
            "graphHash",
            "outputs",
            "manufacturingAssessment",
        ],
    ),
    ("SchSheet", &["sheetId", "name", "manufacturingAssessment"]),
    (
        "SchPart",
        &[
            "componentId",
            "kind",
            "reference",
            "value",
            "definition",
            "manufacturingAssessment",
        ],
    ),
    ("SchGate", &["unit", "symbol", "manufacturingAssessment"]),
    (
        "SchPin",
        &[
            "componentId",
            "terminal",
            "name",
            "pads",
            "manufacturingAssessment",
        ],
    ),
    ("SchNet", &["netId", "name", "manufacturingAssessment"]),
    (
        "CircuitBoard",
        &["boardId", "record", "manufacturingAssessment"],
    ),
    (
        "CircuitPlacement",
        &[
            "componentId",
            "footprint",
            "package",
            "record",
            "manufacturingAssessment",
        ],
    ),
    (
        "CircuitBomEntry",
        &["variant", "record", "manufacturingAssessment"],
    ),
    (
        "CircuitRender",
        &[
            "kind",
            "mediaType",
            "sha256",
            "data",
            "manufacturingAssessment",
        ],
    ),
    (
        "CircuitFinding",
        &["findingKind", "detail", "manufacturingAssessment"],
    ),
];

/// Every edge type with the labels it may join.
pub const EDGE_SHAPES: [(&str, &str, &str); 20] = [
    ("hasSheet", "SchDoc", "SchSheet"),
    ("sheetOf", "SchGate", "SchSheet"),
    ("gateOf", "SchGate", "SchPart"),
    ("pinOf", "SchPin", "SchPart"),
    ("pinGate", "SchPin", "SchGate"),
    ("pinOnNet", "SchPin", "SchNet"),
    ("hasBoard", "SchDoc", "CircuitBoard"),
    ("placementOn", "CircuitPlacement", "CircuitBoard"),
    ("placementOf", "CircuitPlacement", "SchPart"),
    ("bomLists", "CircuitBomEntry", "SchPart"),
    ("renderOf", "CircuitRender", "SchDoc"),
    ("renderOf", "CircuitRender", "SchSheet"),
    ("findingOn", "CircuitFinding", "SchDoc"),
    ("findingOn", "CircuitFinding", "SchSheet"),
    ("findingOn", "CircuitFinding", "SchPart"),
    ("findingOn", "CircuitFinding", "SchPin"),
    ("findingOn", "CircuitFinding", "SchNet"),
    ("findingOn", "CircuitFinding", "CircuitBoard"),
    ("findingOn", "CircuitFinding", "CircuitPlacement"),
    ("findingOn", "CircuitFinding", "CircuitBomEntry"),
];

#[derive(Clone)]
pub struct Node {
    pub label: &'static str,
    pub key: String,
    pub props: Vec<(&'static str, String)>,
}

impl Node {
    pub fn prop(&self, name: &str) -> &str {
        self.props
            .iter()
            .find(|p| p.0 == name)
            .map_or("", |p| p.1.as_str())
    }
}

#[derive(Clone)]
pub struct Edge {
    pub kind: &'static str,
    pub from: String,
    pub from_label: &'static str,
    pub to: String,
    pub to_label: &'static str,
}

#[derive(Default)]
pub struct Graph {
    pub nodes: Vec<Node>,
    pub edges: Vec<Edge>,
}

/// Keys of the elements of one document.
#[derive(Clone, Copy)]
pub struct Keys<'a> {
    pub doc: &'a str,
}

impl Keys<'_> {
    pub fn sheet(&self, id: &str) -> String {
        format!("{}:sheet:{id}", self.doc)
    }
    pub fn part(&self, id: &str) -> String {
        format!("{}:part:{id}", self.doc)
    }
    pub fn gate(&self, part: &str, unit: &str) -> String {
        format!("{}:gate:{part}.{unit}", self.doc)
    }
    pub fn pin(&self, part: &str, terminal: &str) -> String {
        format!("{}:pin:{part}.{terminal}", self.doc)
    }
    pub fn net(&self, identity: &str) -> String {
        format!("{}:net:{identity}", self.doc)
    }
    pub fn board(&self, id: &str) -> String {
        format!("{}:board:{id}", self.doc)
    }
    pub fn placement(&self, part: &str) -> String {
        format!("{}:placement:{part}", self.doc)
    }
}

pub struct GraphInput<'a> {
    pub doc_key: &'a str,
    pub project: &'a Project,
    pub pcbcraft_version: &'a str,
    pub schematic: &'a Netlist,
    pub board: Option<&'a Netlist>,
    pub boms: &'a [Bom],
}

impl GraphInput<'_> {
    pub fn keys(&self) -> Keys<'_> {
        Keys { doc: self.doc_key }
    }
}

/// The saved records of one board component, from the native project (INK-R92). Only those present are kept.
pub fn board_records(project: &Project, part: &str) -> Value {
    let document = project.board.as_ref().and_then(|b| b.document.as_ref());
    let empty = Value::Null;
    let doc = document.unwrap_or(&empty);
    let number = part.strip_prefix("component-").unwrap_or(part);
    let id = number.trim().parse::<f64>().ok();
    let of = |name: &str| {
        list(js::get(doc, name))
            .into_iter()
            .find(|r| id.is_some() && js::get(r, "component").as_f64() == id)
    };
    let mut out = Map::new();
    if let Some(a) = of("assignments") {
        out.insert("assignment".to_owned(), a);
    }
    if let Some(f) = of("footprints") {
        out.insert("footprint".to_owned(), f);
    }
    let key = id.map_or_else(|| "NaN".to_owned(), crate::redact::js_number);
    let accepted = js::get(js::get(js::get(doc, "baseline"), "components"), &key);
    if js::truthy(accepted) {
        out.insert("accepted".to_owned(), js::object(accepted));
    }
    Value::Object(out)
}

/// Component IDs (component-N) a BOM row names, by ID where the row has one, else by reference.
fn bom_parts(row: &Value, by_reference: &HashMap<&str, &str>) -> Vec<String> {
    struct Walk<'a> {
        id: Regex,
        named: Regex,
        component: Regex,
        split: Regex,
        by_reference: &'a HashMap<&'a str, &'a str>,
        out: BTreeSet<String>,
    }
    impl Walk<'_> {
        fn walk(&mut self, v: &Value, key: &str) {
            match v {
                Value::Array(a) => a.iter().for_each(|x| self.walk(x, key)),
                Value::Object(m) => m.iter().for_each(|(k, x)| self.walk(x, k)),
                Value::Number(_) if self.component.is_match(key) => {
                    self.out.insert(format!("component-{}", js::string(v)));
                }
                Value::String(s) if self.id.is_match(s) => {
                    self.out.insert(s.clone());
                }
                Value::String(s) if self.named.is_match(key) => {
                    for r in self.split.split(s) {
                        if let Some(id) = self.by_reference.get(r) {
                            self.out.insert((*id).to_owned());
                        }
                    }
                }
                _ => {}
            }
        }
    }
    let re = |p: &str| Regex::new(p).expect("a fixed pattern");
    let mut w = Walk {
        id: re(r"^component-[0-9]+$"),
        named: re(r"(?i)reference|designator"),
        component: re(r"(?i)component"),
        split: re(r"[,\s]+"),
        by_reference,
        out: BTreeSet::new(),
    };
    w.walk(row, "");
    w.out.into_iter().collect()
}

/// Insertion-ordered maps of nodes and edges: a repeated key replaces the earlier entry in place.
#[derive(Default)]
struct Builder {
    graph: Graph,
    nodes: HashMap<String, usize>,
    edges: HashMap<(&'static str, String, String), usize>,
}

impl Builder {
    fn node(&mut self, label: &'static str, key: &str, mut props: Vec<(&'static str, String)>) {
        props.push(("manufacturingAssessment", "notAssessed".to_owned()));
        let node = Node {
            label,
            key: key.to_owned(),
            props,
        };
        match self.nodes.get(key) {
            Some(&at) => self.graph.nodes[at] = node,
            None => {
                self.nodes.insert(key.to_owned(), self.graph.nodes.len());
                self.graph.nodes.push(node);
            }
        }
    }

    fn edge(
        &mut self,
        kind: &'static str,
        from_label: &'static str,
        from: &str,
        to_label: &'static str,
        to: &str,
    ) {
        if !self.nodes.contains_key(from) || !self.nodes.contains_key(to) {
            return;
        }
        let edge = Edge {
            kind,
            from: from.to_owned(),
            from_label,
            to: to.to_owned(),
            to_label,
        };
        let id = (kind, from.to_owned(), to.to_owned());
        match self.edges.get(&id) {
            Some(&at) => self.graph.edges[at] = edge,
            None => {
                self.edges.insert(id, self.graph.edges.len());
                self.graph.edges.push(edge);
            }
        }
    }
}

pub fn build(i: &GraphInput) -> Graph {
    let k = i.keys();
    let doc = i.doc_key;
    let mut b = Builder::default();
    // The document node's key is the docKey itself; its projectId is the PCBCraft UUID.
    b.node(
        "SchDoc",
        doc,
        vec![
            ("reader", "pcbcraft".to_owned()),
            ("projectId", i.project.id.clone()),
            ("name", i.project.name.clone()),
            ("pcbcraftVersion", i.pcbcraft_version.to_owned()),
            ("fileFormatVersion", i.project.format.clone()),
            ("netlistFormat", SCHEMATIC_FORMAT.to_owned()),
            ("boardNetlistFormat", BOARD_FORMAT.to_owned()),
        ],
    );
    for (id, name) in &i.project.sheets {
        let sheet = k.sheet(id);
        b.node(
            "SchSheet",
            &sheet,
            vec![("sheetId", id.clone()), ("name", name.clone())],
        );
        b.edge("hasSheet", "SchDoc", doc, "SchSheet", &sheet);
    }
    let mut by_reference = HashMap::new();
    for c in &i.schematic.components {
        by_reference.insert(c.reference.as_str(), c.id.as_str());
        let part = k.part(&c.id);
        b.node(
            "SchPart",
            &part,
            vec![
                ("componentId", c.id.clone()),
                ("kind", c.kind.clone()),
                ("reference", c.reference.clone()),
                ("value", c.value.clone()),
                ("definition", c.definition.clone()),
            ],
        );
        for (unit, symbol, sheet) in &c.units {
            let gate = k.gate(&c.id, unit);
            b.node(
                "SchGate",
                &gate,
                vec![("unit", unit.clone()), ("symbol", symbol.clone())],
            );
            b.edge("gateOf", "SchGate", &gate, "SchPart", &part);
            b.edge("sheetOf", "SchGate", &gate, "SchSheet", &k.sheet(sheet));
        }
        let placed = i
            .board
            .and_then(|board| board.components.iter().find(|x| x.id == c.id));
        for (terminal, name, _) in &c.terminals {
            let pads = placed
                .and_then(|p| p.terminals.iter().find(|t| &t.0 == terminal))
                .map_or(String::new(), |t| t.2.join(","));
            let pin = k.pin(&c.id, terminal);
            b.node(
                "SchPin",
                &pin,
                vec![
                    ("componentId", c.id.clone()),
                    ("terminal", terminal.clone()),
                    ("name", name.clone()),
                    ("pads", pads),
                ],
            );
            b.edge("pinOf", "SchPin", &pin, "SchPart", &part);
            // A netlist names no terminal's unit, so only a single-unit part's pins join their gate.
            if let [(unit, _, _)] = c.units.as_slice() {
                b.edge("pinGate", "SchPin", &pin, "SchGate", &k.gate(&c.id, unit));
            }
        }
    }
    for n in &i.schematic.nets {
        let net = k.net(&n.identity());
        let id = n.id.clone().unwrap_or_default();
        b.node(
            "SchNet",
            &net,
            vec![("netId", id), ("name", n.name.clone())],
        );
        for (part, terminal) in &n.terminals {
            b.edge("pinOnNet", "SchPin", &k.pin(part, terminal), "SchNet", &net);
        }
    }
    if let Some(project_board) = &i.project.board {
        let board = k.board(&project_board.id);
        let empty = Value::Null;
        let document = project_board.document.as_ref().unwrap_or(&empty);
        let setup = js::stable(js::get(document, "setup"));
        b.node(
            "CircuitBoard",
            &board,
            vec![
                ("boardId", project_board.id.clone()),
                ("record", js::clip(&setup, 20_000)),
            ],
        );
        b.edge("hasBoard", "SchDoc", doc, "CircuitBoard", &board);
        let mut placed: BTreeSet<String> = i
            .board
            .map(|n| n.components.iter().map(|c| c.id.clone()).collect())
            .unwrap_or_default();
        placed.extend(
            list(js::get(document, "footprints"))
                .iter()
                .map(|f| format!("component-{}", js::string(js::get(f, "component")))),
        );
        for part in &placed {
            let package = i
                .board
                .and_then(|n| n.components.iter().find(|x| &x.id == part))
                .and_then(|c| c.package.as_ref());
            let records = board_records(i.project, part);
            let footprint = records.get("footprint");
            if package.is_none() && footprint.is_none() {
                continue;
            }
            let placement = k.placement(part);
            let named = package.and_then(|p| p.1.clone()).unwrap_or_else(|| {
                footprint.map_or(String::new(), |f| {
                    format!("footprint-{}", js::string(js::get(f, "id")))
                })
            });
            b.node(
                "CircuitPlacement",
                &placement,
                vec![
                    ("componentId", part.clone()),
                    ("footprint", named),
                    ("package", package.map_or(String::new(), |p| p.0.clone())),
                    ("record", js::stable(&records)),
                ],
            );
            b.edge(
                "placementOn",
                "CircuitPlacement",
                &placement,
                "CircuitBoard",
                &board,
            );
            b.edge(
                "placementOf",
                "CircuitPlacement",
                &placement,
                "SchPart",
                &k.part(part),
            );
        }
    }
    for bom in i.boms {
        for row in &bom.rows {
            let parts = bom_parts(row, &by_reference);
            let mut id = parts.join("+");
            if id.is_empty() {
                id = sha256(js::stable(row).as_bytes())[..16].to_owned();
            }
            let entry = format!("{doc}:bom:{}:{id}", bom.variant);
            b.node(
                "CircuitBomEntry",
                &entry,
                vec![
                    ("variant", bom.variant.clone()),
                    ("record", js::stable(row)),
                ],
            );
            for p in &parts {
                b.edge("bomLists", "CircuitBomEntry", &entry, "SchPart", &k.part(p));
            }
        }
    }
    b.graph
}

pub fn finding_key(doc_key: &str, finding: &Value) -> String {
    let hash = sha256(js::stable(finding).as_bytes());
    format!("{doc_key}:finding:{}", &hash[..32])
}

/// Adds each finding as a node linked to the elements it affects (INK-R93).
pub fn add_findings(graph: &mut Graph, doc_key: &str, findings: &[Finding]) {
    let mut labels: HashMap<String, &'static str> = graph
        .nodes
        .iter()
        .map(|n| (n.key.clone(), n.label))
        .collect();
    for f in findings {
        let key = finding_key(doc_key, &f.value());
        if labels.contains_key(&key) {
            continue;
        }
        labels.insert(key.clone(), "CircuitFinding");
        graph.nodes.push(Node {
            label: "CircuitFinding",
            key: key.clone(),
            props: vec![
                ("findingKind", f.kind.to_owned()),
                ("detail", f.detail.clone()),
                ("manufacturingAssessment", "notAssessed".to_owned()),
            ],
        });
        let mut targets: Vec<&str> = f
            .affected
            .iter()
            .map(String::as_str)
            .filter(|a| labels.contains_key(*a))
            .collect();
        if targets.is_empty() {
            targets.push(doc_key);
        }
        for to in targets {
            graph.edges.push(Edge {
                kind: "findingOn",
                from: key.clone(),
                from_label: "CircuitFinding",
                to: to.to_owned(),
                to_label: labels.get(to).copied().unwrap_or("SchDoc"),
            });
        }
    }
}

/// A hash of the graph's content that does not depend on the order it was built in (INK-R91).
pub fn hash(graph: &Graph) -> String {
    let mut lines: Vec<String> = graph
        .nodes
        .iter()
        .filter(|n| n.label != "CircuitRender")
        .map(|n| {
            let props: Map<String, Value> = n
                .props
                .iter()
                .map(|(k, v)| ((*k).to_owned(), Value::from(v.as_str())))
                .collect();
            js::stable(&json!([n.label, n.key, props]))
        })
        .chain(
            graph
                .edges
                .iter()
                .filter(|e| e.from_label != "CircuitRender")
                .map(|e| js::stable(&json!([e.kind, e.from, e.to]))),
        )
        .collect();
    lines.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    sha256(lines.join("\n").as_bytes())
}

/// Element key to canonical value text (INK-R92).
pub struct Snapshots {
    pub circuit: Map<String, Value>,
    pub board: Map<String, Value>,
    pub bom: Map<String, Value>,
}

/// The normalized schematic, board and BOM of one digest, element by element.
pub fn snapshots(i: &GraphInput) -> Snapshots {
    let k = i.keys();
    let mut circuit = Map::new();
    let mut board = Map::new();
    let mut bom = Map::new();
    for c in &i.schematic.components {
        let fields = i.project.components.get(&c.id).unwrap_or(&Value::Null);
        let text = js::stable(&json!({
            "kind": c.kind, "reference": c.reference, "value": c.value,
            "definition": c.definition, "fields": fields,
        }));
        circuit.insert(k.part(&c.id), text.into());
    }
    for n in &i.schematic.nets {
        let text = js::stable(&json!({ "name": n.name, "terminals": terminal_set(&n.terminals) }));
        circuit.insert(k.net(&n.identity()), text.into());
    }
    if let (Some(_), Some(netlist)) = (&i.project.board, i.board) {
        for c in &netlist.components {
            let package = c
                .package
                .as_ref()
                .map(|(name, footprint)| json!({ "name": name, "footprint": footprint }));
            let terminals: Vec<Value> = c.terminals.iter().map(|t| json!([t.0, t.2])).collect();
            let text = js::stable(&json!({
                "reference": c.reference, "value": c.value, "package": package,
                "terminals": terminals, "saved": board_records(i.project, &c.id),
            }));
            board.insert(k.placement(&c.id), text.into());
        }
        for n in &netlist.nets {
            let text =
                js::stable(&json!({ "name": n.name, "terminals": terminal_set(&n.terminals) }));
            board.insert(
                format!("{}:boardNet:{}", i.doc_key, n.identity()),
                text.into(),
            );
        }
    }
    for node in build(i).nodes {
        if node.label == "CircuitBomEntry" {
            bom.insert(node.key.clone(), node.prop("record").into());
        }
    }
    Snapshots {
        circuit,
        board,
        bom,
    }
}
