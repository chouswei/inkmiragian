//! INK-R44 to INK-R46, R66 to R69, R75, R76: the session's rows as a graph, with cross-desk references and staleness.

use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;
use std::time::{Duration, Instant};

use regex::Regex;
use serde_json::{json, Map, Value};

use super::text::{clip, movement_in, part_ref, re, segment_value, summarize};
use super::{scrub_deep, scrubbed, Lookups, Screens, Sources};
use crate::errors::Error;

const LOOKUP: Duration = Duration::from_secs(5 * 60);

static DESK_NAMED: LazyLock<Regex> = LazyLock::new(|| {
    re(r"(?i)(?-u:\b)(?:desk|deskRev)\s*:\s*([A-Za-z0-9_-]+)@([0-9a-f]{4,40})(?-u:\b)")
});
static DESK_BARE: LazyLock<Regex> =
    LazyLock::new(|| re(r"([A-Za-z0-9_-]{2,64})@([0-9a-f]{7,40})(?-u:\b)"));
static PROPOSAL_NAMED: LazyLock<Regex> =
    LazyLock::new(|| re(r"(?i)(?-u:\b)proposal\s*:\s*([A-Za-z0-9_-][A-Za-z0-9._-]*[A-Za-z0-9_])"));
static PROPOSAL_BARE: LazyLock<Regex> =
    LazyLock::new(|| re(r"(prop-[A-Za-z0-9][A-Za-z0-9-]*|im[0-9]+-[a-z0-9][a-z0-9-]*)"));
static PART_NAMED: LazyLock<Regex> = LazyLock::new(|| {
    re(
        r"(?i)(?-u:\b)datumleaf\s*:\s*([A-Za-z0-9_-]+\.[A-Za-z0-9_.-]*[A-Za-z0-9_])@([0-9]+)(?-u:\b)",
    )
});
static PART_BARE: LazyLock<Regex> =
    LazyLock::new(|| re(r"([a-z][a-z0-9_-]*\.[a-z0-9][a-z0-9_-]*)@([0-9]+)(?-u:\b)"));

/// The captures whose match does not follow a character of the same word (a look-behind the engine lacks).
fn unled<'t>(pattern: &Regex, text: &'t str, banned: &str) -> Vec<regex::Captures<'t>> {
    let mut out = Vec::new();
    let mut from = 0;
    while let Some(m) = pattern.captures_at(text, from) {
        let whole = m.get(0).expect("the match");
        let led = text[..whole.start()]
            .chars()
            .next_back()
            .is_some_and(|c| c.is_ascii_alphanumeric() || banned.contains(c));
        if led {
            from = whole.start() + 1;
        } else {
            from = whole.end();
            out.push(m);
        }
    }
    out
}

fn add<T: PartialEq>(list: &mut Vec<T>, item: T) {
    if !list.contains(&item) {
        list.push(item);
    }
}

/// INK-R44: desk revs (projectId, rev), proposals and Datumleaf parts (partId, atSeq) in row text.
#[allow(clippy::type_complexity)]
pub fn parse_refs(text: &str) -> (Vec<(String, String)>, Vec<String>, Vec<(String, u64)>) {
    let (mut desks, mut proposals, mut parts) = (Vec::new(), Vec::new(), Vec::new());
    for m in DESK_NAMED.captures_iter(text) {
        add(&mut desks, (m[1].to_owned(), m[2].to_owned()));
    }
    for m in unled(&DESK_BARE, text, "_.@-") {
        add(&mut desks, (m[1].to_owned(), m[2].to_owned()));
    }
    for m in PROPOSAL_NAMED.captures_iter(text) {
        add(&mut proposals, m[1].to_owned());
    }
    for m in unled(&PROPOSAL_BARE, text, "_-") {
        add(&mut proposals, m[1].to_owned());
    }
    let named = PART_NAMED.captures_iter(text).collect::<Vec<_>>();
    for m in named.into_iter().chain(unled(&PART_BARE, text, "_.@-")) {
        if let Ok(seq) = m[2].parse() {
            add(&mut parts, (m[1].to_owned(), seq));
        }
    }
    (desks, proposals, parts)
}

/// Newest audit sequence in a Datumleaf reply.
fn seq_of(r: &Value) -> Option<u64> {
    let take = |v: &Value| v.as_u64().or_else(|| v.as_str()?.parse().ok());
    let flat = ["head_seq", "headSeq", "seq", "latest_seq"]
        .iter()
        .filter_map(|k| take(&r[*k]));
    let listed = ["history", "entries", "events"]
        .iter()
        .filter_map(|k| r[*k].as_array())
        .flatten()
        .filter_map(|e| {
            take(if e["seq"].is_null() {
                &e["head_seq"]
            } else {
                &e["seq"]
            })
        });
    flat.chain(listed).max()
}

fn kept(lookups: &Lookups, key: &str) -> Option<Value> {
    let (at, value) = lookups.0.get(key)?;
    (at.elapsed() < LOOKUP).then(|| value.clone())
}

/// INK-R76: the part the row is about and what it says, else the symphony and movement it names.
fn title_of(kind: &str, text: &str) -> String {
    let movement = movement_in(segment_value(text, &["movement"]));
    let summary = Some(summarize(kind, text)).filter(|s| !s.is_empty());
    let said: Vec<String> = [part_ref(text), summary].into_iter().flatten().collect();
    let place: Vec<String> = [
        segment_value(text, &["symphony"]).map(str::to_owned),
        movement.map(|m| format!("Movement {m}")),
    ]
    .into_iter()
    .flatten()
    .collect();
    let line = if !said.is_empty() {
        said.join(" · ")
    } else if !place.is_empty() {
        place.join(" · ")
    } else {
        "(no text)".to_owned()
    };
    clip(&line, 100)
}

#[derive(Default)]
struct Graph {
    nodes: Vec<Value>,
    ids: HashSet<String>,
    edges: Vec<Value>,
    edge_keys: HashSet<String>,
}

impl Graph {
    fn edge(&mut self, from: &str, to: &str, kind: &str, relation: Option<&str>) {
        let key = format!("{from}|{to}|{kind}|{}", relation.unwrap_or_default());
        if self.edge_keys.insert(key) {
            let mut edge = json!({ "sourceId": from, "targetId": to, "kind": kind });
            if let Some(r) = relation {
                edge["relation"] = r.into();
            }
            self.edges.push(edge);
        }
    }

    fn node(&mut self, node: Value) {
        self.ids
            .insert(node["nodeId"].as_str().unwrap_or_default().to_owned());
        self.nodes.push(node);
    }
}

fn reference(id: &str, kind: &str, label: &str, chip: &str) -> Value {
    json!({ "nodeId": id, "kind": kind, "label": label, "rowKind": chip, "title": label, "stale": false })
}

fn mark_stale(node: &mut Value, reason: &str, current: String) {
    node["stale"] = true.into();
    node["staleReason"] = reason.into();
    node["currentRef"] = current.into();
}

/// The snapshot of the session. Every string is scrubbed (INK-R17), row text before any of it is cut (INK-R46).
pub async fn graph_snapshot<S: Sources>(screens: &Screens<S>) -> Result<Value, Error> {
    let mut view = screens
        .session
        .lock()
        .await
        .refresh(&screens.sources)
        .await?;
    for row in &mut view.rows {
        row.text = scrubbed(&row.text, &screens.secrets);
    }
    let mut graph = Graph::default();
    for r in &view.rows {
        let title = title_of(&r.kind, &r.text);
        let chip = if r.kind.is_empty() { "row" } else { &r.kind };
        let mut node = json!({ "nodeId": r.h, "kind": "atelierRow", "label": title, "rowKind": chip, "title": title,
            "rawText": r.text, "stale": false });
        if let Some(m) = movement_in(segment_value(&r.text, &["movement"])) {
            node["movement"] = m.into();
        }
        graph.node(node);
    }
    // INK-R69: edges come from the links read returned.
    for r in &view.rows {
        for (kind, to) in &r.links {
            if graph.ids.contains(to) {
                let relation = if kind.is_empty() { "link" } else { kind };
                graph.edge(&r.h, to, "atelierLink", Some(relation));
            }
        }
    }
    // INK-R44 cross-desk references, INK-R45 staleness.
    let mut lookups = screens.lookups.lock().await;
    let mut revs: HashMap<String, Option<String>> = HashMap::new();
    for r in &view.rows {
        let (desks, proposals, parts) = parse_refs(&r.text);
        for (project, rev) in desks {
            let label = format!("{project}@{rev}");
            let id = format!("desk:{label}");
            if !graph.ids.contains(&id) {
                let mut node = reference(&id, "deskRev", &label, "desk rev");
                if !revs.contains_key(&project) {
                    let key = format!("desk:{project}");
                    let got = match kept(&lookups, &key) {
                        Some(v) => Some(v),
                        None => {
                            let v = screens.sources.desk_rev(&project).await.ok();
                            if let Some(v) = &v {
                                lookups.0.insert(key, (Instant::now(), v.clone()));
                            }
                            v
                        }
                    };
                    // No linked desk or unreadable: not flagged.
                    let now = got.and_then(|v| v.as_str().map(str::to_owned));
                    revs.insert(project.clone(), now.filter(|s| !s.is_empty()));
                }
                if let Some(cur) = &revs[&project] {
                    if !cur.starts_with(&rev) && !rev.starts_with(cur.as_str()) {
                        let current = format!("{project}@{cur}");
                        mark_stale(&mut node, "the desk moved to a different rev", current);
                    }
                }
                graph.node(node);
            }
            graph.edge(&r.h, &id, "refsDeskRev", None);
        }
        for p in proposals {
            let id = format!("proposal:{p}");
            if !graph.ids.contains(&id) {
                graph.node(reference(&id, "proposal", &p, "proposal"));
            }
            graph.edge(&r.h, &id, "refsProposal", None);
        }
        for (part, seq) in parts {
            let label = format!("{part}@{seq}");
            let id = format!("part:{label}");
            if !graph.ids.contains(&id) {
                let mut node = reference(&id, "datumleafPart", &label, "part");
                let mpn = part.split_once('.').map_or(part.as_str(), |(_, m)| m);
                let mut head = None;
                for (tool, arg, value) in [
                    ("resolve_part", "mpn", mpn),
                    ("get_history", "spec_id", part.as_str()),
                ] {
                    let key = format!("{tool}:{part}");
                    let reply = match kept(&lookups, &key) {
                        Some(v) => Ok(v),
                        None => {
                            let args = Map::from_iter([(arg.to_owned(), value.into())]);
                            let got = screens.sources.datumleaf(tool, args).await;
                            if let Ok(v) = &got {
                                lookups.0.insert(key, (Instant::now(), v.clone()));
                            }
                            got
                        }
                    };
                    head = reply.ok().and_then(|v| seq_of(&v));
                    if head.is_some() {
                        break;
                    }
                }
                if let Some(head) = head.filter(|h| *h > seq) {
                    let current = format!("{part}@{head}");
                    mark_stale(&mut node, "Datumleaf has a newer audit seq", current);
                }
                graph.node(node);
            }
            graph.edge(&r.h, &id, "refsDatumleafPart", None);
        }
    }
    let mut snapshot = json!({ "sessionName": screens.session_name().await,
        "nodes": graph.nodes, "edges": graph.edges });
    if let Value::Object(s) = &mut snapshot {
        s.extend(view.state);
    }
    scrub_deep(&mut snapshot, &screens.secrets);
    Ok(snapshot)
}
