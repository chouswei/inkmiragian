//! INK-R93: turns the netlists, the saved board records, PCBCraft's preview and its ERC and DRC report into findings.
//! Nothing here changes a project; a board-side difference is reported and never applied.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::sync::LazyLock;

use regex::Regex;
use serde_json::{json, Map, Value};

use super::graph::{board_records, list, terminal_set, Keys, Netlist, Snapshots};
use super::project::Project;
use crate::js;

fn re(p: &str) -> Regex {
    Regex::new(p).expect("a fixed pattern")
}

static QUOTED_PATH: LazyLock<Regex> = LazyLock::new(|| {
    re(
        r#"'(?:[A-Za-z]:[\\/]|\\\\|/)[^'"\r\n]*[\\/][^'"\r\n]*'|"(?:[A-Za-z]:[\\/]|\\\\|/)[^'"\r\n]*[\\/][^'"\r\n]*""#,
    )
});
static BARE_PATH: LazyLock<Regex> =
    LazyLock::new(|| re(r#"(?:[A-Za-z]:[\\/]|\\\\|/)[^\s\x{FEFF}'"]*[\\/][^\s\x{FEFF}'"]*"#));

/// Removes anything that looks like an absolute path, quoted paths with spaces included (INK-R91).
pub fn scrub_paths(text: &str) -> String {
    let text = QUOTED_PATH.replace_all(text, |c: &regex::Captures| {
        let quote = &c[0][..1];
        format!("{quote}[path]{quote}")
    });
    let mut out = String::new();
    let (mut kept, mut at) = (0, 0);
    while let Some(m) = BARE_PATH.find_at(&text, at) {
        let before = text[..m.start()].chars().next_back();
        // A drive letter may not follow a letter, nor a "/" a word, "." , ":" or "/".
        let inside_word = match m.as_str().as_bytes()[0] {
            b'/' => before
                .is_some_and(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | ':' | '/')),
            b'\\' => false,
            _ => before.is_some_and(|c| c.is_ascii_alphabetic()),
        };
        if inside_word {
            at = m.start() + 1;
            continue;
        }
        out.push_str(&text[kept..m.start()]);
        out.push_str("[path]");
        (kept, at) = (m.end(), m.end());
    }
    out.push_str(&text[kept..]);
    out
}

/// Free text from PCBCraft, bounded, on one line and without absolute paths (INK-R91).
pub fn clean(text: &str) -> String {
    let mut line = String::new();
    let mut gap = false;
    for c in scrub_paths(text).chars() {
        if c <= '\u{1f}' || c == '\u{7f}' {
            if !gap {
                line.push(' ');
            }
            gap = true;
        } else {
            line.push(c);
            gap = false;
        }
    }
    js::clip(&line, 600)
}

#[derive(Clone)]
pub struct Finding {
    pub kind: &'static str,
    pub affected: Vec<String>,
    pub detail: String,
}

impl Finding {
    pub fn new(kind: &'static str, affected: Vec<String>, detail: &str) -> Finding {
        let set: BTreeSet<String> = affected.into_iter().collect();
        Finding {
            kind,
            affected: set.into_iter().collect(),
            detail: clean(detail),
        }
    }

    /// A finding whose detail this release wrote itself.
    pub fn own(kind: &'static str, affected: String, detail: String) -> Finding {
        Finding {
            kind,
            affected: vec![affected],
            detail,
        }
    }

    pub fn value(&self) -> Value {
        json!({ "findingKind": self.kind, "affectedKeys": self.affected, "detail": self.detail })
    }
}

/// The keys of the parts a PCBCraft finding names.
fn named_parts(v: &Value, k: Keys) -> Vec<String> {
    static NAMED: LazyLock<Regex> = LazyLock::new(|| re(r"component-[0-9]+"));
    // Netlists name `component-N`; DRC reports give `"component": N` (INK-R93).
    static NUMBERED: LazyLock<Regex> = LazyLock::new(|| re(r#""component":([0-9]+)"#));
    let text = js::stable(v);
    let mut ids: Vec<String> = NAMED
        .find_iter(&text)
        .map(|m| m.as_str().to_owned())
        .collect();
    ids.extend(
        NUMBERED
            .captures_iter(&text)
            .map(|c| format!("component-{}", &c[1])),
    );
    let mut seen = HashSet::new();
    ids.into_iter()
        .filter(|id| seen.insert(id.clone()))
        .map(|id| k.part(&id))
        .collect()
}

/// `a ?? b` as text.
fn either(v: &Value, a: &str, b: &str) -> String {
    let first = js::get(v, a);
    js::string(if first.is_null() {
        js::get(v, b)
    } else {
        first
    })
}

/// outOfSync and boardOnlyEdit from the netlists, the board records and the non-mutating preview.
pub fn board_findings(
    k: Keys,
    project: &Project,
    schematic: &Netlist,
    board: Option<&Netlist>,
    preview: Option<&Value>,
) -> Vec<Finding> {
    let mut out = Vec::new();
    let (Some(project_board), Some(board)) = (&project.board, board) else {
        return out;
    };
    let board_key = k.board(&project_board.id);
    let on_board = || vec![board_key.clone()];
    let or_board = |affected: Vec<String>| {
        if affected.is_empty() {
            on_board()
        } else {
            affected
        }
    };
    if !board.has_baseline {
        out.push(Finding::new(
            "outOfSync",
            on_board(),
            "the board has no accepted baseline",
        ));
    }

    let mut pending = !board.has_baseline;
    for f in &board.findings {
        let kind = either(f, "kind", "code");
        if [
            "pending_update",
            "pending_net",
            "pending_removal",
            "out_of_sync",
        ]
        .contains(&kind.as_str())
        {
            pending = true;
            out.push(Finding::new(
                "outOfSync",
                or_board(named_parts(f, k)),
                &format!("{kind}: {}", js::stable(f)),
            ));
        } else if kind == "update_unavailable" {
            pending = true;
            out.push(Finding::new(
                "checkUnavailable",
                on_board(),
                &format!(
                    "the board cannot be compared with the schematic: {}",
                    either(f, "message", "reason")
                ),
            ));
        }
    }

    match preview {
        None => out.push(Finding::new(
            "checkUnavailable",
            on_board(),
            "pcb.preview_update could not run",
        )),
        Some(preview) => {
            let inner = js::get(preview, "board_update_preview");
            let body = if inner.is_null() { preview } else { inner };
            let changes = js::get(body, "changes");
            for (name, value) in changes.as_object().into_iter().flatten() {
                for row in js::array(value) {
                    pending = true;
                    out.push(Finding::new(
                        "outOfSync",
                        or_board(named_parts(row, k)),
                        &format!("pending {name}: {}", js::stable(row)),
                    ));
                }
            }
            if js::get(inner, "truncated") == true || js::get(changes, "truncated") == true {
                out.push(Finding::new(
                    "checkUnavailable",
                    on_board(),
                    "the update preview was truncated",
                ));
            }
        }
    }

    for b in &board.components {
        let s = schematic.components.iter().rev().find(|c| c.id == b.id);
        let r = board_records(project, &b.id);
        let affected = vec![k.part(&b.id), k.placement(&b.id)];
        let mut edit = |what: &str, on_board: &str, in_schematic: &str| {
            out.push(Finding::new(
                "boardOnlyEdit",
                affected.clone(),
                &format!("{what}: board {on_board}, schematic {in_schematic}"),
            ));
        };
        let package = js::get(js::get(&r, "accepted"), "package");
        let accepted = js::object(package);
        let assignment = r.get("assignment");
        let assigned = js::object(js::get(&r, "assignment"));
        let mapping = |v: &Value| js::stable(js::get(v, "mapping"));
        if js::truthy(package) && assignment.is_some() {
            if mapping(&assigned) != mapping(&accepted) {
                edit(
                    "terminal-to-pad mapping",
                    &mapping(&assigned),
                    &mapping(&accepted),
                );
            }
            let name = |p: &Value| {
                let revision = js::get(p, "definition_revision");
                let revision = if revision.is_null() {
                    js::get(p, "revision")
                } else {
                    revision
                };
                let raw = |k: &str| {
                    p.get(k)
                        .map_or_else(|| "undefined".to_owned(), js::raw_string)
                };
                let revision = if revision.is_null() && p.get("revision").is_none() {
                    "undefined".to_owned()
                } else {
                    js::raw_string(revision)
                };
                format!("{}/{}@{revision}", raw("library"), raw("definition"))
            };
            let (a, b) = (name(&assigned), name(&accepted));
            if a != b {
                let quoted = |s: &str| js::stable(&Value::from(s));
                edit("package", &quoted(&a), &quoted(&b));
            }
        }
        if let (Some(footprint), Some(_)) = (r.get("footprint"), assignment) {
            if mapping(footprint) != mapping(&assigned) {
                edit(
                    "placed terminal-to-pad mapping",
                    &mapping(footprint),
                    &mapping(&assigned),
                );
            }
        }
        // The export reports the live reference and value, so the saved board records are compared too.
        for (field, live) in [
            ("reference", s.map(|s| &s.reference)),
            ("value", s.map(|s| &s.value)),
        ] {
            let saved = js::get(js::get(&r, "footprint"), field).as_str();
            if let (Some(live), Some(saved)) = (live, saved) {
                if saved != live {
                    let quoted = |s: &str| js::stable(&Value::from(s));
                    edit(field, &quoted(saved), &quoted(live));
                }
            }
        }
    }
    // With nothing pending, a terminal on a different set of nets is a pin or gate swap made on the board.
    if !pending {
        let kept: HashSet<&str> = board.components.iter().map(|c| c.id.as_str()).collect();
        let membership = |n: &Netlist| {
            let mut order: Vec<(String, String)> = Vec::new();
            let mut at: HashMap<String, usize> = HashMap::new();
            let mut sets: HashMap<String, String> = HashMap::new();
            for net in &n.nets {
                let terminals: Vec<_> = net
                    .terminals
                    .iter()
                    .filter(|t| kept.contains(t.0.as_str()))
                    .cloned()
                    .collect();
                let set = terminal_set(&terminals);
                for (part, terminal) in &terminals {
                    let address = format!("{part}.{terminal}");
                    sets.insert(address.clone(), set.clone());
                    match at.get(&address) {
                        Some(&i) => order[i].1.clone_from(&set),
                        None => {
                            at.insert(address.clone(), order.len());
                            order.push((address, set.clone()));
                        }
                    }
                }
            }
            (order, sets)
        };
        let (_, before) = membership(schematic);
        let (now, _) = membership(board);
        for (address, nets) in &now {
            let other = before.get(address);
            // A net of one terminal only joins the pads of one unwired terminal.
            if (other.is_none() && nets == address) || other == Some(nets) {
                continue;
            }
            let (part, terminal) = address.split_once('.').unwrap_or((address, address));
            out.push(Finding::new(
                "boardOnlyEdit",
                vec![k.pin(part, terminal), k.part(part)],
                &format!(
                    "net of {address}: board {nets}, schematic {}",
                    other.map_or("unconnected", String::as_str)
                ),
            ));
        }
    }
    out
}

fn kind_for(kind: &str, otherwise: &'static str) -> &'static str {
    const KINDS: [(&[&str], &str); 6] = [
        (&["unplaced_unit"], "unplacedComponent"),
        (&["unplaced"], "unplacedComponent"),
        (&["orphan"], "orphanBoardDevice"),
        (
            &["unconnected", "unrouted", "disconnected"],
            "unconnectedCopper",
        ),
        (&["mismatch"], "deviceMismatch"),
        (&["out_of_sync"], "outOfSync"),
    ];
    KINDS
        .iter()
        .find(|(words, _)| words.iter().any(|w| kind.contains(w)))
        .map_or(otherwise, |k| k.1)
}

struct Report<'a> {
    keys: Keys<'a>,
    out: Vec<Finding>,
    truncated: bool,
}

impl Report<'_> {
    fn add(&mut self, kind: &'static str, row: &Value, label: &str) {
        let message = js::get(row, "message");
        let message = if message.is_null() {
            js::stable(row)
        } else {
            js::string(message)
        };
        let detail = format!("{label}: {}", clean(&message));
        self.out
            .push(Finding::new(kind, named_parts(row, self.keys), &detail));
    }

    /// Every finding list below an ERC rule, wherever that rule keeps it.
    fn walk(&mut self, v: &Value, rule: &str) {
        for (key, value) in v.as_object().into_iter().flatten() {
            if key == "truncated" && value == &Value::Bool(true) {
                self.truncated = true;
            } else if key == "findings" || key == "wire_findings" {
                for row in js::array(value) {
                    let kind = kind_for(&js::string(js::get(row, "kind")), "ercFinding");
                    self.add(kind, row, rule);
                }
            } else {
                self.walk(value, rule);
            }
        }
    }
}

/// Findings of `pcbcraft-cli check PROJECT --json -`; an unreadable or truncated report is checkUnavailable.
pub fn check_findings(k: Keys, exit_code: i64, stdout: &str) -> Vec<Finding> {
    let report: Value = serde_json::from_str(stdout).unwrap_or(Value::Null);
    let doc = || vec![k.doc.to_owned()];
    if (exit_code != 0 && exit_code != 3) || js::get(&report, "format") != "pcbcraft-check/1" {
        return vec![Finding::new(
            "checkUnavailable",
            doc(),
            "pcbcraft-cli check could not run",
        )];
    }
    let mut r = Report {
        keys: k,
        out: Vec::new(),
        truncated: false,
    };
    for rule in js::array(js::get(js::get(&report, "erc"), "rules")) {
        if js::get(rule, "truncated") == true {
            r.truncated = true;
        }
        let name = js::get(rule, "rule");
        let name = if name.is_null() {
            "erc".to_owned()
        } else {
            js::string(name)
        };
        r.walk(js::get(rule, "result"), &name);
    }
    let drc = js::get(&report, "drc");
    let violations = js::array(js::get(drc, "violations"));
    for v in violations {
        let kind = js::get(v, "kind");
        let kind = if kind.is_null() {
            "drc".to_owned()
        } else {
            js::string(kind)
        };
        r.add(kind_for(&kind, "drcFinding"), v, &kind);
    }
    let total = js::get(drc, "total").as_f64().unwrap_or(0.0);
    if js::get(drc, "truncated") == true || total > violations.len() as f64 {
        r.truncated = true;
    }
    if r.truncated {
        r.out.push(Finding::new(
            "checkUnavailable",
            doc(),
            "the ERC or DRC report was truncated",
        ));
    }
    r.out
}

/// Netlist findings that are not about board sync: unplaced schematic units and orphan board footprints.
pub fn netlist_findings(k: Keys, schematic: &Netlist, board: Option<&Netlist>) -> Vec<Finding> {
    let mut out = Vec::new();
    for f in &schematic.findings {
        if js::get(f, "kind") == "unplaced_unit" {
            out.push(Finding::new(
                "unplacedComponent",
                named_parts(f, k),
                &format!("unplaced schematic unit: {}", js::stable(f)),
            ));
        }
    }
    let Some(board) = board else { return out };
    let known: HashSet<&str> = schematic.components.iter().map(|c| c.id.as_str()).collect();
    for c in &board.components {
        if !known.contains(c.id.as_str()) && c.kind != "power" {
            out.push(Finding::new(
                "orphanBoardDevice",
                vec![k.placement(&c.id)],
                &format!("{} is on the board and not in the schematic", c.reference),
            ));
        } else if c.package.as_ref().is_some_and(|p| p.1.is_none()) {
            out.push(Finding::new(
                "unplacedComponent",
                vec![k.part(&c.id)],
                &format!("{} is not placed on the board", c.reference),
            ));
        }
    }
    out
}

pub fn unique(findings: Vec<Finding>) -> Vec<Finding> {
    let by_text: BTreeMap<String, Finding> = findings
        .into_iter()
        .map(|f| (js::stable(&f.value()), f))
        .collect();
    let mut all: Vec<(String, Finding)> = by_text.into_iter().collect();
    all.sort_by(|a, b| js::locale_cmp(&a.0, &b.0));
    all.into_iter().map(|(_, f)| f).collect()
}

fn entry(kind: &str, key: &str, before: Option<&str>, after: Option<&str>) -> Value {
    let mut out = Map::new();
    out.insert("changeKind".to_owned(), kind.into());
    out.insert("elementKey".to_owned(), key.into());
    if let Some(v) = before {
        out.insert("beforeValue".to_owned(), v.into());
    }
    if let Some(v) = after {
        out.insert("afterValue".to_owned(), v.into());
    }
    Value::Object(out)
}

/// Every added, removed and changed element between a saved snapshot and the current one (INK-R92).
pub fn diff_snapshots(before: Option<&Value>, after: &Snapshots) -> Vec<Value> {
    let mut out = Vec::new();
    let empty = Map::new();
    for (part, now) in [
        ("circuitSnapshot", &after.circuit),
        ("boardSnapshot", &after.board),
        ("bomSnapshot", &after.bom),
    ] {
        let old = before
            .and_then(|b| b.get(part))
            .and_then(Value::as_object)
            .unwrap_or(&empty);
        let mut keys: Vec<&String> = old
            .keys()
            .chain(now.keys())
            .collect::<HashSet<_>>()
            .into_iter()
            // The netlist texts are kept for project.compare_netlist and are not elements.
            .filter(|k| !k.ends_with(":netlist") && !k.ends_with(":boardNetlist"))
            .collect();
        keys.sort();
        for key in keys {
            let (was, is) = (old.get(key), now.get(key));
            if was == is {
                continue;
            }
            let kind = match (was, is) {
                (None, _) => "added",
                (_, None) => "removed",
                _ => "changed",
            };
            let was = was.map(js::string);
            let is = is.map(js::string);
            out.push(entry(kind, key, was.as_deref(), is.as_deref()));
        }
    }
    out
}

/// The elements project.compare_netlist reports as different, so a netlist difference is never missed (INK-R92).
pub fn comparison_changes(
    k: Keys,
    comparison: &Value,
    previous: &Netlist,
    current: &Netlist,
) -> Vec<Value> {
    static KIND: LazyLock<Regex> = LazyLock::new(|| re(r"^(part|terminal|net)_(missing|extra)$"));
    let inner = js::get(comparison, "comparison");
    let c = if inner.is_null() { comparison } else { inner };
    let mut out = Vec::new();
    for d in list(js::get(c, "differences")) {
        let part = js::get(&d, "part").as_str().unwrap_or_default();
        let terminal = js::string(js::get(&d, "terminal"));
        let index = |name: &str| js::get(&d, name).as_u64();
        let net = if js::get(&d, "expected_net").is_number() {
            index("expected_net").and_then(|i| current.nets.get(i as usize))
        } else {
            index("found_net").and_then(|i| previous.nets.get(i as usize))
        };
        let key = match (part.is_empty(), net) {
            (false, _) if terminal.is_empty() => k.part(part),
            (false, _) => k.pin(part, &terminal),
            (true, Some(net)) => k.net(&net.identity()),
            (true, None) => k.doc.to_owned(),
        };
        let kind = js::string(js::get(&d, "kind"));
        // The reference of the comparison is the current design, so "missing" from the saved file means added.
        let change = match KIND.captures(&kind) {
            Some(c) if &c[2] == "missing" => "added",
            Some(_) => "removed",
            None => "changed",
        };
        let found = d.get("found").map(|f| clean(&js::stable(f)));
        let after = clean(&format!("{kind}: {}", js::string(js::get(&d, "message"))));
        out.push(entry(change, &key, found.as_deref(), Some(&after)));
    }
    out
}

/// deskConflict: the desk circuit moved away from its last saved digest on an element this read-back also changes.
pub fn desk_conflicts(
    changes: &[Value],
    saved: Option<&Value>,
    desk: Option<&Value>,
) -> Vec<Finding> {
    let (Some(saved), Some(desk)) = (saved, desk) else {
        return Vec::new();
    };
    let mut all = Map::new();
    for part in ["circuitSnapshot", "boardSnapshot", "bomSnapshot"] {
        if let Some(m) = saved.get(part).and_then(Value::as_object) {
            all.extend(m.clone());
        }
    }
    let mut out = Vec::new();
    for c in changes {
        let key = js::string(js::get(c, "elementKey"));
        let (Some(was), Some(there)) = (all.get(&key), desk.get(&key)) else {
            continue;
        };
        let after = c.get("afterValue");
        if there != was && Some(there) != after {
            let after = after.map_or_else(|| "removed".to_owned(), js::string);
            let detail = format!(
                "desk value {}; PCBCraft value {}",
                js::clip(&js::string(there), 600),
                clean(&after)
            );
            out.push(Finding::own("deskConflict", key, detail));
        }
    }
    out
}
