//! INK-R80, INK-R81: the mechanism graph built from SolidCraft's replies, and its content hash.

use std::collections::{HashMap, HashSet};

use regex::Regex;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use crate::errors::{Error, Refusal, RefusalCode};
use crate::js;

pub const NODE_PROPS: &[(&str, &[&str])] = &[
    (
        "MechDoc",
        &[
            "name",
            "sourceSha256",
            "graphHash",
            "solidcraftVersion",
            "cadFormatVersion",
            "totalDof",
            "totalMassKg",
        ],
    ),
    (
        "MechPart",
        &[
            "name",
            "partNumber",
            "item",
            "description",
            "definition",
            "material",
            "surfaceFinish",
            "revision",
            "bomType",
            "quantity",
            "customProps",
        ],
    ),
    (
        "MechOcc",
        &[
            "name",
            "occPath",
            "fixed",
            "dof",
            "originMm",
            "massKg",
            "comMm",
            "comLocalMm",
            "inertiaLocalKgMm2",
            "inertiaWorldKgMm2",
        ],
    ),
    (
        "MechBody",
        &[
            "name",
            "material",
            "densityGCm3",
            "massKg",
            "volumeMm3",
            "closed",
        ],
    ),
    (
        "MechJoint",
        &[
            "name",
            "jointKind",
            "axis",
            "originMm",
            "jointValues",
            "suppressed",
            "inactive",
            "flip",
            "jointOffset",
            "offsetXy",
            "jointAngle",
            "couplings",
        ],
    ),
    (
        "MechParam",
        &[
            "name",
            "expression",
            "paramValue",
            "display",
            "unit",
            "comment",
        ],
    ),
];

pub const EDGE_SHAPES: &[(&str, &str, &str)] = &[
    ("hasPart", "MechDoc", "MechPart"),
    ("instanceOf", "MechOcc", "MechPart"),
    ("childOf", "MechOcc", "MechOcc"),
    ("bodyOf", "MechBody", "MechOcc"),
    ("jointA", "MechJoint", "MechOcc"),
    ("jointA", "MechJoint", "MechDoc"),
    ("jointB", "MechJoint", "MechOcc"),
    ("jointB", "MechJoint", "MechDoc"),
    ("coupledTo", "MechJoint", "MechJoint"),
    ("rigidWith", "MechOcc", "MechOcc"),
    ("dependsOn", "MechParam", "MechParam"),
    ("dependsOn", "MechJoint", "MechParam"),
    ("fixedToGround", "MechOcc", "MechDoc"),
];

const MAX_VALUE_BYTES: usize = 4000;

pub struct Node {
    pub label: &'static str,
    pub key: String,
    pub props: Vec<(&'static str, String)>,
}

impl Node {
    pub fn prop(&self, name: &str) -> &str {
        self.props
            .iter()
            .find(|(k, _)| *k == name)
            .map_or("", |(_, v)| v)
    }

    pub fn json(&self) -> Value {
        let props: Map<String, Value> = self
            .props
            .iter()
            .map(|(k, v)| ((*k).to_owned(), Value::from(v.as_str())))
            .collect();
        json!({ "label": self.label, "key": self.key, "props": props })
    }
}

#[derive(Clone)]
pub struct Edge {
    pub kind: &'static str,
    pub from_label: &'static str,
    pub from: String,
    pub to_label: &'static str,
    pub to: String,
}

impl Edge {
    pub fn json(&self) -> Value {
        json!({ "type": self.kind, "fromLabel": self.from_label, "from": self.from, "toLabel": self.to_label, "to": self.to })
    }
}

pub struct Graph {
    pub nodes: Vec<Node>,
    pub edges: Vec<Edge>,
    pub total_dof: u64,
    pub total_mass: f64,
    pub warnings: Vec<String>,
}

pub struct Replies {
    pub joints: Value,
    pub mass: Value,
    pub bom: Value,
    pub document: Value,
}

fn bad(what: &str) -> Error {
    Refusal::new(
        RefusalCode::SolidcraftFailed,
        format!("SolidCraft returned an unexpected {what}"),
    )
    .into()
}

fn list<'a>(v: &'a Value, what: &str) -> Result<&'a [Value], Error> {
    v.as_array().map(Vec::as_slice).ok_or_else(|| bad(what))
}

fn text(v: &Value) -> String {
    match v {
        Value::String(_) | Value::Number(_) | Value::Bool(_) => js::string(v),
        _ => String::new(),
    }
}

fn int(v: &Value, what: &str) -> Result<u64, Error> {
    match v.as_f64() {
        Some(n) if n.fract() == 0.0 && n >= 0.0 => Ok(n as u64),
        _ => Err(bad(what)),
    }
}

fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|n| n != 0.0),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

/// Numbers are rounded to ten digits so that solver noise does not change the graph hash.
fn round(n: f64) -> f64 {
    if !n.is_finite() || n.abs() < 1e-9 {
        0.0
    } else {
        format!("{n:.9e}").parse().unwrap_or(n)
    }
}

fn rounded(v: &Value) -> Value {
    match v {
        Value::Number(n) => js::number(round(n.as_f64().unwrap_or(f64::NAN))),
        Value::Array(a) => Value::Array(a.iter().map(rounded).collect()),
        Value::Object(m) => Value::Object(m.iter().map(|(k, v)| (k.clone(), rounded(v))).collect()),
        other => other.clone(),
    }
}

/// A property value: text as it is, numbers rounded, structures as canonical JSON; absent is empty.
fn value(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        other => js::stable(&rounded(other)),
    }
}

/// The named fields that are present, renamed.
fn pick(v: &Value, fields: &[(&str, &str)]) -> Value {
    Value::Object(
        fields
            .iter()
            .filter_map(|(to, from)| v.get(*from).map(|x| ((*to).to_owned(), x.clone())))
            .collect(),
    )
}

fn sha_hex(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}

/// INK-R80: independent of the order SolidCraft listed things in.
pub fn graph_hash(g: &Graph) -> String {
    let sort = |mut v: Vec<String>| {
        v.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
        v
    };
    let nodes = sort(
        g.nodes
            .iter()
            .map(|n| {
                let j = n.json();
                js::stable(&json!([j["label"], j["key"], j["props"]]))
            })
            .collect(),
    );
    let edges = sort(
        g.edges
            .iter()
            .map(|e| js::stable(&json!([e.kind, e.from, e.to])))
            .collect(),
    );
    sha_hex(json!([nodes, edges]).to_string().as_bytes())
}

/// INK-R81: each joined group of moving occurrences counts its largest number once; `shared` says a group held more
/// than one, so the total is then a lower bound.
fn total_dof(dof: &HashMap<u64, u64>, links: &[(f64, f64)]) -> (u64, bool) {
    let mut parent: HashMap<u64, u64> = dof
        .iter()
        .filter(|(_, d)| **d > 0)
        .map(|(o, _)| (*o, *o))
        .collect();
    fn find(parent: &mut HashMap<u64, u64>, x: u64) -> u64 {
        let mut root = x;
        while parent[&root] != root {
            root = parent[&root];
        }
        parent.insert(x, root);
        root
    }
    for &(a, b) in links {
        let known = |x: f64| {
            (x.fract() == 0.0 && x >= 0.0 && parent.contains_key(&(x as u64))).then_some(x as u64)
        };
        if let (Some(a), Some(b)) = (known(a), known(b)) {
            let (ra, rb) = (find(&mut parent, a), find(&mut parent, b));
            parent.insert(ra, rb);
        }
    }
    let members: Vec<u64> = parent.keys().copied().collect();
    let mut best: HashMap<u64, u64> = HashMap::new();
    for o in &members {
        let root = find(&mut parent, *o);
        let most = best.entry(root).or_insert(0);
        *most = (*most).max(dof[o]);
    }
    (best.values().sum(), best.len() < members.len())
}

#[derive(Default)]
struct Builder {
    nodes: Vec<Node>,
    edges: Vec<Edge>,
    edge_at: HashMap<(&'static str, String, String), usize>,
    warnings: Vec<String>,
}

impl Builder {
    fn node(&mut self, label: &'static str, key: &str, mut props: Vec<(&'static str, String)>) {
        for (k, v) in &mut props {
            if v.len() <= MAX_VALUE_BYTES {
                continue;
            }
            let cut = String::from_utf8_lossy(&v.as_bytes()[..MAX_VALUE_BYTES])
                .trim_end_matches('\u{fffd}')
                .to_owned();
            *v = cut;
            self.warnings
                .push(format!("{k} of {key} is cut to {MAX_VALUE_BYTES} bytes"));
        }
        self.nodes.push(Node {
            label,
            key: key.to_owned(),
            props,
        });
    }

    fn edge(
        &mut self,
        kind: &'static str,
        from_label: &'static str,
        from: &str,
        to_label: &'static str,
        to: &str,
    ) {
        let edge = Edge {
            kind,
            from_label,
            from: from.to_owned(),
            to_label,
            to: to.to_owned(),
        };
        match self
            .edge_at
            .get(&(kind, edge.from.clone(), edge.to.clone()))
        {
            Some(&i) => self.edges[i] = edge,
            None => {
                self.edge_at
                    .insert((kind, edge.from.clone(), edge.to.clone()), self.edges.len());
                self.edges.push(edge);
            }
        }
    }
}

struct Occurrence<'a> {
    o: &'a Value,
    id: u64,
    path: Vec<u64>,
    component: u64,
    bodies: &'a [Value],
}

fn dashed(path: &[u64]) -> String {
    path.iter()
        .map(u64::to_string)
        .collect::<Vec<_>>()
        .join("-")
}

pub fn build(doc: &str, r: &Replies) -> Result<Graph, Error> {
    let mut b = Builder::default();
    let failed = |m: String| -> Error { Refusal::new(RefusalCode::SolidcraftFailed, m).into() };
    let cut = |s: String, n: usize| -> String { s.chars().take(n).collect() };

    let errors = js::get(&r.joints, "errors");
    if !js::array(errors).is_empty() {
        return Err(failed(format!(
            "SolidCraft could not solve the joints: {}",
            cut(value(errors), 300)
        )));
    }
    for c in js::array(js::get(&r.joints, "conflicts")) {
        b.warnings
            .push(format!("joint conflict: {}", cut(value(c), 200)));
    }
    let mut dof: HashMap<u64, u64> = HashMap::new();
    for d in js::array(js::get(&r.joints, "dof")) {
        dof.insert(
            int(js::get(d, "occurrence"), "joint.list dof")?,
            int(js::get(d, "dof"), "joint.list dof")?,
        );
    }

    b.node("MechDoc", doc, vec![("name", doc.to_owned())]);

    let mut occurrences = Vec::new();
    for o in list(
        js::get(&r.mass, "occurrences"),
        "assembly.mass_properties reply",
    )? {
        let id = int(js::get(o, "occurrence"), "occurrence id")?;
        let path = js::array(js::get(o, "path"))
            .iter()
            .map(|p| int(p, "occurrence path"))
            .collect::<Result<Vec<_>, _>>()?;
        let component = int(js::get(o, "component"), "component id")?;
        occurrences.push(Occurrence {
            o,
            id,
            path,
            component,
            bodies: js::array(js::get(o, "bodies")),
        });
    }
    occurrences.retain(|x| !x.path.is_empty() || !x.bodies.is_empty());
    let mut occ_key: HashMap<u64, String> = HashMap::new();
    let mut by_path: HashMap<String, String> = HashMap::new();
    for x in &occurrences {
        let tail = if x.path.is_empty() {
            x.id.to_string()
        } else {
            dashed(&x.path)
        };
        let key = format!("{doc}/occ/{tail}");
        occ_key.insert(x.id, key.clone());
        if !x.path.is_empty() {
            by_path.insert(dashed(&x.path), key);
        }
    }

    let mut bom_of: HashMap<u64, &Value> = HashMap::new();
    for row in list(js::get(&r.bom, "rows"), "assembly.bom reply")? {
        for c in js::array(js::get(row, "components")) {
            if let Ok(c) = int(c, "component id") {
                bom_of.insert(c, row);
            }
        }
    }

    let mut total_mass = 0.0;
    let mut parts = HashSet::new();
    let none = Value::Null;
    let number_suffix = Regex::new(r":[0-9]+$").map_err(|e| Error::Failed(e.to_string()))?;
    for x in &occurrences {
        let key = occ_key[&x.id].clone();
        let mut name = text(js::get(x.o, "name"));
        if name.is_empty() {
            name = format!("occurrence {}", x.id);
        }
        let part = format!("{doc}/part/{}", x.component);
        if parts.insert(x.component) {
            let row = bom_of.get(&x.component).copied().unwrap_or(&none);
            let of = |k: &str| value(js::get(row, k));
            b.node(
                "MechPart",
                &part,
                vec![
                    ("name", number_suffix.replace(&name, "").into_owned()),
                    ("partNumber", of("part_number")),
                    ("item", of("item")),
                    ("description", of("description")),
                    ("definition", of("definition")),
                    ("material", of("material")),
                    // MemNet GQL reserves the word "finish".
                    ("surfaceFinish", of("finish")),
                    ("revision", of("revision")),
                    ("bomType", of("bom_type")),
                    ("quantity", of("count")),
                    ("customProps", of("properties")),
                ],
            );
            b.edge("hasPart", "MechDoc", doc, "MechPart", &part);
        }
        let mass = js::get(x.o, "mass");
        let of = |k: &str| value(js::get(mass, k));
        let fixed = js::get(x.o, "fixed") == &Value::Bool(true);
        b.node(
            "MechOcc",
            &key,
            vec![
                ("name", name.clone()),
                ("occPath", dashed(&x.path)),
                ("fixed", fixed.to_string()),
                ("dof", dof.get(&x.id).copied().unwrap_or(0).to_string()),
                ("originMm", value(js::get(js::get(x.o, "frame"), "origin"))),
                ("massKg", of("mass_kg")),
                ("comMm", of("center_of_mass_mm")),
                ("comLocalMm", of("center_of_mass_local_mm")),
                ("inertiaLocalKgMm2", of("inertia_local_kg_mm2")),
                ("inertiaWorldKgMm2", of("inertia_world_kg_mm2")),
            ],
        );
        b.edge("instanceOf", "MechOcc", &key, "MechPart", &part);
        if x.path.len() > 1 {
            if let Some(above) = by_path.get(&dashed(&x.path[..x.path.len() - 1])) {
                b.edge("childOf", "MechOcc", &key, "MechOcc", above);
            }
        }
        if fixed && !x.path.is_empty() {
            b.edge("fixedToGround", "MechOcc", &key, "MechDoc", doc);
        }
        for (i, body) in x.bodies.iter().enumerate() {
            let body_key = format!("{doc}/body/{}/{i}", &key[doc.len() + 5..]);
            total_mass += js::get(body, "mass_kg").as_f64().unwrap_or(0.0);
            let of = |k: &str| value(js::get(body, k));
            let body_name = text(js::get(body, "name"));
            b.node(
                "MechBody",
                &body_key,
                vec![
                    ("name", body_name.clone()),
                    ("material", text(js::get(body, "material"))),
                    ("densityGCm3", of("density_g_cm3")),
                    ("massKg", of("mass_kg")),
                    ("volumeMm3", of("volume_mm3")),
                    ("closed", of("closed")),
                ],
            );
            b.edge("bodyOf", "MechBody", &body_key, "MechOcc", &key);
            if js::get(body, "closed") == &Value::Bool(false) {
                b.warnings.push(format!("open body on {name}: {body_name}"));
            }
        }
        let skipped = js::get(x.o, "open_bodies_skipped");
        if skipped.as_f64().is_some_and(|n| n > 0.0) {
            b.warnings.push(format!(
                "{} open bodies of {name} are not in the mass",
                js::string(skipped)
            ));
        }
    }

    // User parameters (model parameters are SolidCraft's own).
    let params: Vec<&Value> = js::array(js::get(&r.document, "params"))
        .iter()
        .filter(|p| {
            js::get(p, "model") != &Value::Bool(true) && !text(js::get(p, "name")).is_empty()
        })
        .collect();
    let param_key: HashMap<String, String> = params
        .iter()
        .map(|p| {
            let name = text(js::get(p, "name"));
            let key = format!("{doc}/param/{name}");
            (name, key)
        })
        .collect();
    let words = Regex::new(r"[A-Za-z_][A-Za-z0-9_]*").map_err(|e| Error::Failed(e.to_string()))?;
    let uses =
        |b: &mut Builder, label: &'static str, from: &str, expression: &str, own: Option<&str>| {
            for word in words.find_iter(expression) {
                if let Some(to) = param_key.get(word.as_str()) {
                    if Some(word.as_str()) != own {
                        b.edge("dependsOn", label, from, "MechParam", to);
                    }
                }
            }
        };
    for p in &params {
        let name = text(js::get(p, "name"));
        let key = param_key[&name].clone();
        b.node(
            "MechParam",
            &key,
            vec![
                ("name", name.clone()),
                ("expression", text(js::get(p, "expression"))),
                ("paramValue", value(js::get(p, "value"))),
                ("display", value(js::get(p, "display_value"))),
                ("unit", text(js::get(p, "unit"))),
                ("comment", text(js::get(p, "comment"))),
            ],
        );
        uses(
            &mut b,
            "MechParam",
            &key,
            &text(js::get(p, "expression")),
            Some(&name),
        );
        if truthy(js::get(p, "error")) {
            b.warnings.push(format!("parameter {name} has an error"));
        }
    }
    for f in js::array(js::get(&r.document, "timeline")) {
        let (error, warning) = (js::get(f, "error"), js::get(f, "warning"));
        if truthy(error) || truthy(warning) {
            let mut said = text(error);
            if said.is_empty() {
                said = text(warning);
            }
            b.warnings.push(cut(
                format!("feature {}: {said}", text(js::get(f, "name"))),
                250,
            ));
        }
    }

    // Joints, couplings and rigid groups.
    let joints = list(js::get(&r.joints, "joints"), "joint.list reply")?;
    let mut joint_key: HashMap<u64, String> = HashMap::new();
    for j in joints {
        let id = int(js::get(j, "id"), "joint id")?;
        joint_key.insert(id, format!("{doc}/joint/{id}"));
    }
    let couplings = js::array(js::get(&r.joints, "links"));
    let mut moving: Vec<(f64, f64)> = Vec::new();
    let end = |occurrence: &Value, inside: &Value| -> Result<(&'static str, String), Error> {
        let top = int(occurrence, "joint occurrence")?;
        let mut path = vec![top];
        for i in js::array(inside) {
            path.push(int(i, "joint occurrence")?);
        }
        let last = path[path.len() - 1];
        if let Some(hit) = by_path.get(&dashed(&path)).or_else(|| occ_key.get(&last)) {
            return Ok(("MechOcc", hit.clone()));
        }
        if top == 0 && path.len() == 1 {
            return Ok(("MechDoc", doc.to_owned()));
        }
        Err(bad("joint end that names no occurrence"))
    };
    for j in joints {
        let id = int(js::get(j, "id"), "joint id")?;
        let key = joint_key[&id].clone();
        let raw = text(js::get(j, "type"));
        let plain: String = raw
            .to_lowercase()
            .chars()
            .filter(char::is_ascii_lowercase)
            .collect();
        let kind = match plain.as_str() {
            "rigid" => "rigid",
            "revolute" => "revolute",
            "slider" => "slider",
            "cylindrical" => "cylindrical",
            "pinslot" => "pinSlot",
            "planar" => "planar",
            "ball" => "ball",
            _ => return Err(bad(&format!("joint kind {}", cut(raw, 40)))),
        };
        let frame = js::get(j, "frame_a");
        let (a_label, a) = end(js::get(j, "a"), js::get(j, "a_inside"))?;
        let (b_label, to) = end(js::get(j, "b"), js::get(j, "b_inside"))?;
        let values = Value::Array(
            js::array(js::get(j, "values"))
                .iter()
                .map(|v| {
                    pick(
                        v,
                        &[
                            ("name", "name"),
                            ("unit", "unit"),
                            ("value", "value"),
                            ("limits", "limits"),
                            ("dynamics", "dynamics"),
                        ],
                    )
                })
                .collect(),
        );
        let links = Value::Array(
            couplings
                .iter()
                .filter(|l| js::get(l, "b").as_f64() == Some(id as f64))
                .map(|l| {
                    pick(
                        l,
                        &[
                            ("driver", "a"),
                            ("ia", "ia"),
                            ("ib", "ib"),
                            ("ratio", "ratio"),
                            ("offset", "offset"),
                            ("unit", "unit"),
                            ("coupling", "coupling"),
                        ],
                    )
                })
                .collect(),
        );
        let of = |k: &str| value(js::get(j, k));
        let suppressed = js::get(j, "suppressed") == &Value::Bool(true);
        b.node(
            "MechJoint",
            &key,
            vec![
                ("name", text(js::get(j, "name"))),
                ("jointKind", kind.to_owned()),
                ("axis", value(js::get(frame, "z"))),
                ("originMm", value(js::get(frame, "origin"))),
                ("jointValues", value(&values)),
                ("suppressed", suppressed.to_string()),
                ("inactive", of("inactive")),
                ("flip", of("flip")),
                ("jointOffset", of("offset")),
                ("offsetXy", of("offset_xy")),
                ("jointAngle", of("angle")),
                ("couplings", value(&links)),
            ],
        );
        b.edge("jointA", "MechJoint", &key, a_label, &a);
        b.edge("jointB", "MechJoint", &key, b_label, &to);
        uses(
            &mut b,
            "MechJoint",
            &key,
            &value(js::get(j, "expressions")),
            None,
        );
        if !suppressed {
            if let (Some(a), Some(c)) = (js::get(j, "a").as_f64(), js::get(j, "b").as_f64()) {
                moving.push((a, c));
            }
        }
    }
    for l in couplings {
        let key_of = |k: &str| {
            int(js::get(l, k), "joint id")
                .ok()
                .and_then(|id| joint_key.get(&id))
        };
        if truthy(js::get(l, "error")) {
            b.warnings.push(format!(
                "joint link error: {}",
                cut(text(js::get(l, "error")), 200)
            ));
        }
        if let (Some(from), Some(to)) = (key_of("a"), key_of("b")) {
            b.edge("coupledTo", "MechJoint", from, "MechJoint", to);
        }
    }
    for g in js::array(js::get(&r.mass, "groups")) {
        let mut members: Vec<u64> = js::array(js::get(g, "occurrences"))
            .iter()
            .filter_map(|m| int(m, "occurrence id").ok())
            .filter(|m| *m != 0 && occ_key.contains_key(m))
            .collect();
        members.sort_unstable();
        for m in members.iter().skip(1) {
            b.edge(
                "rigidWith",
                "MechOcc",
                &occ_key[&members[0]],
                "MechOcc",
                &occ_key[m],
            );
            moving.push((members[0] as f64, *m as f64));
        }
    }

    if b.nodes.iter().map(|n| &n.key).collect::<HashSet<_>>().len() != b.nodes.len() {
        return Err(bad("duplicate id"));
    }
    dof.retain(|o, _| occ_key.contains_key(o));
    let (total, shared) = total_dof(&dof, &moving);
    if shared {
        b.warnings.push(
            "totalDof counts each joined group once: it is a lower bound if the mechanism branches"
                .to_owned(),
        );
    }
    Ok(Graph {
        nodes: b.nodes,
        edges: b.edges,
        total_dof: total,
        total_mass: round(total_mass),
        warnings: b.warnings,
    })
}
