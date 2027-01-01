//! INK-R59 to INK-R65, R72: the symphonies of one session rebuilt from its rows. Nothing is guessed (INK-R64): a row
//! without the data to place it is listed as unplaced with the reason. The one inference is the playing state of
//! INK-R60, and each such note is flagged.

use std::cmp::Ordering;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::LazyLock;

use regex::Regex;
use serde_json::{json, Value};

use super::session::Row;
use super::text::{clip, close_outcome, movement_in, part_ref, re, segments, summarize};
use super::{scrub_deep, scrubbed, Screens, Sources};
use crate::errors::Error;

static SOLO_SEGMENT: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)^solo\s*:\s*\S"));
static NODE_ID: LazyLock<Regex> = LazyLock::new(|| re(r"^([A-Za-z0-9][A-Za-z0-9._-]*)"));
static PART: LazyLock<Regex> = LazyLock::new(|| re(r"^P[0-9]{1,3}$"));
static ROW_ID: LazyLock<Regex> = LazyLock::new(|| re(r"^r[0-9]{8}$"));
static TASK_ROW: LazyLock<Regex> =
    LazyLock::new(|| re(r"(?i)(?-u:\b)task\s*:\s*(r[0-9]{8})(?-u:\b)"));
static ANY_ROW_ID: LazyLock<Regex> = LazyLock::new(|| re(r"(?-u:\b)r[0-9]{8}(?-u:\b)"));
static PLAN_MOVEMENT: LazyLock<Regex> =
    LazyLock::new(|| re(r"(?i)^movement\s*:\s*M?([0-9]{1,3})(?-u:\b)"));
static BULLET: LazyLock<Regex> = LazyLock::new(|| re(r"^[-*]\s*"));
static BOUNDARY: LazyLock<Regex> =
    LazyLock::new(|| re(r"(?i)^boundary\s+(B[0-9]{1,3})(?-u:\b)(.*)$"));
static PARENS: LazyLock<Regex> = LazyLock::new(|| re(r"\([^)]*\)"));
static MOVEMENT_LIST: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)^movements?(\s+list)?\s*:"));
static M_NUMBER: LazyLock<Regex> = LazyLock::new(|| re(r"(?-u:\b)M([0-9]{1,3})(?-u:\b)"));
static MOVEMENT_HEAD: LazyLock<Regex> =
    LazyLock::new(|| re(r"(?i)^(?:movement\s+M?|M)([0-9]{1,3})(?-u:\b)"));
static VERDICT_SEGMENT: LazyLock<Regex> =
    LazyLock::new(|| re(r"(?i)^(?:(?:verdict|result)\s*:\s*)?(pass|fix|fail|block)$"));
static VERDICT: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)^(pass|fix|fail|block)(?-u:\b)"));
static SCORE_SCOPE: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)(?-u:\b)score(?-u:\b)"));
static BOUNDARY_SCOPE: LazyLock<Regex> =
    LazyLock::new(|| re(r"(?i)(?-u:\b)boundary\s+(B[0-9]{1,3})(?-u:\b)"));
static FINAL_SCOPE: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)(?-u:\b)final(?-u:\b)"));
static NOW: LazyLock<Regex> =
    LazyLock::new(|| re(r"(?i)^movement\s*:?\s*M?([0-9]{1,3})(?:\s+of\s+[0-9]+)?$"));
static COUNTS: LazyLock<Regex> = LazyLock::new(|| {
    re(
        r"(?i)([0-9]+)\s+of\s+([0-9]+)\s+parts?\s+done\s*,\s*([0-9]+)\s+running\s*,\s*([0-9]+)\s+blocked",
    )
});
static PENDING_TOTAL: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)parts total\s*:\s*pending"));
static SAVE_WAITS: LazyLock<Regex> = LazyLock::new(|| {
    re(
        r"(?i)(?-u:\b)(waits?|waiting|awaiting|awaits|pending|needs)(?-u:\b)[^|]{0,60}(?-u:\b)save(?-u:\b)|(?-u:\b)save(?-u:\b)[^|]{0,60}(?-u:\b)(waits?|waiting|awaiting|awaits|pending)(?-u:\b)",
    )
});
static DESK_WORD: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)(?-u:\b)(model|desk|owner)(?-u:\b)"));
static NO_SAVE: LazyLock<Regex> =
    LazyLock::new(|| re(r"(?i)(?-u:\b)no(?-u:\b)[^|]{0,20}(?-u:\b)save(?-u:\b)"));
static OWNER: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)^owner(?-u:\b)"));
static TO_OWNER: LazyLock<Regex> =
    LazyLock::new(|| re(r"(?i)(?-u:\b)reported to (the )?owner(?-u:\b)"));
static GOAL_KEY: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)^(solo|symphony|movement)\s*:"));
static SOLO_SIZE: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)^solo(?-u:\b)"));

const READ_KINDS: &[&str] = &[
    "ask",
    "plan",
    "task",
    "test-gate",
    "done",
    "blocker",
    "escalate",
    "move",
    "review",
    "digest",
    "progress",
    "close",
    "steer",
    "replan",
    "handoff",
    "stop",
];
const STATE_KINDS: &[&str] = &["done", "blocker", "escalate"];

struct Parsed<'a> {
    row: &'a Row,
    order: usize,
    segments: Vec<&'a str>,
}

impl std::ops::Deref for Parsed<'_> {
    type Target = Row;
    fn deref(&self) -> &Row {
        self.row
    }
}

type P<'a> = &'a Parsed<'a>;

impl Parsed<'_> {
    fn first_line(&self) -> &str {
        self.text.split('\n').next().unwrap_or_default()
    }

    /// Every "name: value" value, from first-line segments and the starts of later lines.
    fn fields(&self, names: &[&str]) -> Vec<&str> {
        let later = self.text.split('\n').skip(1).flat_map(|l| l.split('|'));
        (self.segments.iter().copied())
            .chain(later)
            .filter_map(|s| {
                let s = s.trim();
                let s = s.strip_prefix(['-', '*']).map_or(s, str::trim_start);
                let (key, value) = s.split_once(':')?;
                let named = names.iter().any(|n| key.trim_end().eq_ignore_ascii_case(n));
                Some(value.trim()).filter(|v| named && !v.is_empty())
            })
            .collect()
    }

    fn field(&self, names: &[&str]) -> Option<&str> {
        self.fields(names).first().copied()
    }

    fn movement(&self) -> Option<u64> {
        movement_in(self.field(&["movement"]))
    }

    fn headline(&self) -> String {
        self.segments.join(" | ").chars().take(160).collect()
    }

    fn summary(&self) -> String {
        summarize(&self.kind, &self.text)
    }

    fn event(&self) -> Value {
        json!({ "rowId": self.h, "kind": self.kind, "summary": self.summary(), "rawText": self.text })
    }

    fn node_id(&self) -> Option<String> {
        let named = self
            .field(&["node", "node id", "part", "part id"])
            .and_then(|v| NODE_ID.captures(v))
            .map(|m| m[1].trim_end_matches('.').to_owned());
        named.or_else(|| {
            (self.segments.iter().skip(1))
                .find(|s| PART.is_match(s))
                .map(|s| (*s).to_owned())
        })
    }

    /// A solo brief says so on its first line: "brief | solo: <slug> | <goal>".
    fn is_solo_brief(&self) -> bool {
        self.kind == "task" && self.segments.iter().any(|s| SOLO_SEGMENT.is_match(s))
    }
}

fn by_rev(a: &P, b: &P) -> Ordering {
    a.rev.cmp(&b.rev).then(a.order.cmp(&b.order))
}

fn sorted(mut rows: Vec<P>) -> Vec<P> {
    rows.sort_by(by_rev);
    rows
}

fn latest<'a>(rows: impl IntoIterator<Item = P<'a>>) -> Option<P<'a>> {
    rows.into_iter().max_by(by_rev)
}

/// Rows that another row of the same kind replaces.
fn replaced_same_kind<'a>(rows: &[P<'a>]) -> HashSet<&'a str> {
    let by_h: HashMap<&str, P> = rows.iter().map(|r| (r.h.as_str(), *r)).collect();
    let mut out = HashSet::new();
    for r in rows {
        for (kind, to) in &r.row.links {
            if kind == "replaces" && by_h.get(to.as_str()).is_some_and(|x| x.kind == r.kind) {
                out.insert(to.as_str());
            }
        }
    }
    out
}

/// The done, blocker or escalate rows that still stand: not replaced by another of them.
fn standing<'a>(rows: &[P<'a>]) -> Vec<P<'a>> {
    let gone: HashSet<&str> = (rows.iter())
        .flat_map(|r| r.row.links.iter().filter(|l| l.0 == "replaces"))
        .map(|l| l.1.as_str())
        .collect();
    rows.iter()
        .copied()
        .filter(|r| !gone.contains(r.h.as_str()))
        .collect()
}

#[derive(Default)]
struct Unplaced(Vec<Value>);

impl Unplaced {
    fn add(&mut self, row: &str, reason: impl Into<String>) {
        self.0
            .push(json!({ "rowId": row, "reason": reason.into() }));
    }
}

#[derive(Default)]
struct Tasks<'a> {
    /// (task row, its part), oldest first.
    rows: Vec<(P<'a>, String)>,
    by_h: HashMap<&'a str, String>,
    by_part: Vec<(String, P<'a>)>,
}

impl<'a> Tasks<'a> {
    fn new(tasks: Vec<P<'a>>) -> Tasks<'a> {
        let mut out = Tasks::default();
        for t in tasks {
            let part = t.node_id().unwrap_or_else(|| t.h.clone());
            out.by_h.insert(&t.row.h, part.clone());
            match out.by_part.iter_mut().find(|p| p.0 == part) {
                Some(p) => p.1 = t,
                None => out.by_part.push((part.clone(), t)),
            }
            out.rows.push((t, part));
        }
        out
    }

    fn has_part(&self, part: &str) -> bool {
        self.by_part.iter().any(|p| p.0 == part)
    }
}

/// The parts a row names: a stated task or node id, else a "task" link, else a node id segment, else (only when the row
/// names nothing) a single linked task. A row naming an unknown id is not re-read as another.
fn parts_named(
    p: P,
    t: &Tasks,
    state_parts: &HashMap<&str, Vec<String>>,
) -> Result<Vec<String>, String> {
    let mut out: Vec<String> = Vec::new();
    let mut unknown: Vec<String> = Vec::new();
    let add = |out: &mut Vec<String>, x: &str| {
        if !out.iter().any(|y| y == x) {
            out.push(x.to_owned());
        }
    };
    // A resume may name several tasks; the first word of each comma item is the id.
    for value in p.fields(&["task", "node", "node id", "part", "part id"]) {
        for item in value.split([',', ';']) {
            let id = item
                .split_whitespace()
                .next()
                .unwrap_or_default()
                .trim_end_matches('.');
            if id.is_empty() || ROW_ID.is_match(id) {
                continue;
            }
            if let Some(part) = t.by_h.get(id) {
                add(&mut out, part);
            } else if t.has_part(id) {
                add(&mut out, id);
            } else if id.bytes().any(|b| b.is_ascii_digit()) {
                unknown.push(id.to_owned());
            }
        }
    }
    let task_link =
        |(kind, to): &(String, String)| kind == "task" && t.by_h.contains_key(to.as_str());
    // A task named by row id resolves by that id or by the row's own "task" link; no other link stands in for it.
    for m in TASK_ROW.captures_iter(&p.row.text) {
        match t.by_h.get(&m[1]) {
            Some(part) => add(&mut out, part),
            None if !p.row.links.iter().any(task_link) => unknown.push(m[1].to_owned()),
            None => {}
        }
    }
    if !unknown.is_empty() {
        return Err(format!("names unknown task or part {}", unknown.join(", ")));
    }
    if out.is_empty() {
        for link in p.row.links.iter().filter(|l| task_link(l)) {
            add(&mut out, &t.by_h[link.1.as_str()]);
        }
    }
    if out.is_empty() {
        for s in p.segments.iter().skip(1).filter(|s| t.has_part(s)) {
            add(&mut out, s);
        }
    }
    if out.is_empty() {
        let mut linked = Vec::new();
        for (kind, to) in &p.row.links {
            if kind == "part-of" {
                continue;
            }
            if let Some(part) = t.by_h.get(to.as_str()) {
                add(&mut linked, part);
            } else if kind == "replaces" {
                for x in state_parts.get(to.as_str()).into_iter().flatten() {
                    add(&mut linked, x);
                }
            }
        }
        if linked.len() > 1 {
            return Err("links several tasks and names none".into());
        }
        out = linked;
    }
    if out.is_empty() {
        Err("names no task or part of this symphony".into())
    } else {
        Ok(out)
    }
}

struct Boundary<'a> {
    id: String,
    name: String,
    after: Option<u64>,
    holds: Vec<String>,
    row: P<'a>,
}

/// INK-R60: movements and boundary lines come only from plan rows.
fn read_plan<'a>(plans: &[P<'a>]) -> (Vec<u64>, Vec<Boundary<'a>>) {
    let mut movements = BTreeSet::new();
    let mut boundaries: Vec<Boundary> = Vec::new();
    let number = |m: &regex::Captures| m[1].parse::<u64>().ok();
    for p in plans {
        movements.extend(
            p.segments
                .iter()
                .filter_map(|s| number(&PLAN_MOVEMENT.captures(s)?)),
        );
        for raw in p.row.text.split('\n').skip(1) {
            let line = BULLET.replace(raw.trim(), "");
            if let Some(b) = BOUNDARY.captures(&line) {
                let cells: Vec<&str> = b[2].split('|').map(str::trim).collect();
                let get = |name: &str| {
                    cells.iter().find_map(|c| {
                        let (k, v) = c.split_once(':')?;
                        k.trim_end()
                            .eq_ignore_ascii_case(name)
                            .then(|| v.trim_start())
                    })
                };
                let holds = PARENS.replace_all(get("holds").unwrap_or_default(), " ");
                let found = Boundary {
                    id: b[1].to_uppercase(),
                    name: cells
                        .iter()
                        .find(|c| !c.is_empty())
                        .copied()
                        .unwrap_or_default()
                        .to_owned(),
                    after: movement_in(get("after")),
                    holds: (holds.split(|c: char| c.is_whitespace() || c == ',' || c == ';'))
                        .map(|x| x.trim_end_matches('.'))
                        .filter(|x| {
                            !x.is_empty()
                                && !x.eq_ignore_ascii_case("none")
                                && !x.eq_ignore_ascii_case("and")
                        })
                        .map(str::to_owned)
                        .collect(),
                    row: p,
                };
                match boundaries.iter_mut().find(|x| x.id == found.id) {
                    Some(x) => *x = found,
                    None => boundaries.push(found),
                }
                continue;
            }
            if MOVEMENT_LIST.is_match(&line) {
                movements.extend(PLAN_MOVEMENT.captures(&line).and_then(|m| number(&m)));
                movements.extend(M_NUMBER.captures_iter(&line).filter_map(|m| number(&m)));
                continue;
            }
            movements.extend(MOVEMENT_HEAD.captures(&line).and_then(|m| number(&m)));
        }
    }
    (movements.into_iter().collect(), boundaries)
}

/// INK-R59: a review row is read by its scope (score check, named boundary, final combined).
fn read_review(p: P) -> Vec<Value> {
    let scope = p.field(&["scope"]).unwrap_or_default();
    let result = (p.segments.iter())
        .find_map(|s| VERDICT_SEGMENT.captures(s).map(|m| m[1].to_lowercase()))
        .or_else(|| {
            let stated = p.field(&["verdict", "result"])?;
            Some(VERDICT.captures(stated)?[1].to_lowercase())
        });
    let mut common = json!({ "rowId": p.h, "rawText": p.text });
    if let Some(r) = result {
        common["result"] = r.into();
    }
    if let Some(m) = p.movement() {
        common["movement"] = m.into();
    }
    let with = |scope: &str, boundary: Option<String>| {
        let mut out = common.clone();
        out["scope"] = scope.into();
        if let Some(b) = boundary {
            out["boundaryId"] = b.into();
        }
        out
    };
    let mut out = Vec::new();
    if SCORE_SCOPE.is_match(scope) {
        out.push(with("scoreCheck", None));
    }
    for m in BOUNDARY_SCOPE.captures_iter(scope) {
        out.push(with("boundary", Some(m[1].to_uppercase())));
    }
    if FINAL_SCOPE.is_match(scope) {
        out.push(with("finalCombined", None));
    }
    out
}

/// Digit runs compare as numbers, letters without case first.
fn natural(a: &str, b: &str) -> Ordering {
    let key = |s: &str| {
        let mut out: Vec<(u8, u128, String)> = Vec::new();
        let mut chars = s.chars().peekable();
        while let Some(c) = chars.next() {
            if c.is_ascii_digit() {
                let mut n = u128::from(c as u8 - b'0');
                while let Some(d) = chars.peek().and_then(|d| d.to_digit(10)) {
                    n = n.saturating_mul(10).saturating_add(u128::from(d));
                    chars.next();
                }
                out.push((1, n, String::new()));
            } else {
                let kind = if c.is_alphabetic() { 2 } else { 0 };
                out.push((kind, 0, c.to_lowercase().collect()));
            }
        }
        out
    };
    key(a).cmp(&key(b)).then_with(|| b.cmp(a))
}

struct Note {
    row: String,
    part: String,
    movement: u64,
    state: String,
    held: bool,
    title: String,
    json: Value,
    gates: Vec<Value>,
    history: Vec<(String, String)>,
}

struct Symphony {
    label: String,
    closed: bool,
    notes: Vec<Note>,
    json: Value,
}

fn rebuild_symphony<'a>(ask: P<'a>, members: &[P<'a>], unplaced: &mut Unplaced) -> Symphony {
    let replaced = replaced_same_kind(members);
    let live = |kind: &str| {
        sorted(
            (members.iter().copied())
                .filter(|m| m.kind == kind && !replaced.contains(m.h.as_str()))
                .collect(),
        )
    };
    let (movements, plan_boundaries) = read_plan(&live("plan"));
    let listed: HashSet<u64> = movements.iter().copied().collect();
    let not_listed = |m: u64| format!("movement M{m} is not listed by any plan row");
    let tasks = Tasks::new(live("task"));

    // Parts of each done, blocker and escalate row, in row order so a resume can follow the blocker it replaces.
    let mut state_parts: HashMap<&str, Vec<String>> = HashMap::new();
    let mut state_rows: HashMap<String, Vec<P>> = HashMap::new();
    let states = sorted(
        members
            .iter()
            .copied()
            .filter(|m| STATE_KINDS.contains(&m.kind.as_str()))
            .collect(),
    );
    for r in states {
        let named = parts_named(r, &tasks, &state_parts).unwrap_or_else(|reason| {
            unplaced.add(&r.h, reason);
            Vec::new()
        });
        for part in &named {
            state_rows.entry(part.clone()).or_default().push(r);
        }
        state_parts.insert(&r.row.h, named);
    }

    // INK-R60 progress: the latest progress row places the now marker and gives the counts.
    let mut now = None;
    let mut counts = None;
    if let Some(progress) = latest(live("progress")) {
        let stated =
            (progress.segments.iter()).find_map(|s| NOW.captures(s)?[1].parse::<u64>().ok());
        match stated {
            None => unplaced.add(&progress.h, "progress row names no current movement"),
            Some(i) if !listed.contains(&i) => unplaced.add(
                &progress.h,
                format!("progress row names movement M{i}, which no plan row lists"),
            ),
            Some(i) => now = Some(i),
        }
        counts = COUNTS.captures(progress.first_line());
        if counts.is_none() && !PENDING_TOTAL.is_match(progress.first_line()) {
            unplaced.add(&progress.h, "progress row counts are not readable");
        }
    }

    let mut notes: Vec<Note> = Vec::new();
    // (part, title, movement), one per part.
    let mut parts: Vec<(String, String, u64)> = Vec::new();
    for (t, part) in &tasks.rows {
        let Some(movement) = t.movement() else {
            unplaced.add(&t.h, "task row states no movement");
            continue;
        };
        if !listed.contains(&movement) {
            unplaced.add(&t.h, not_listed(movement));
            continue;
        }
        let rows = state_rows.get(part).cloned().unwrap_or_default();
        let last = latest(standing(&rows));
        // INK-R60 playingInferred: no recorded row and the part is in the current movement.
        let inferred = last.is_none() && Some(movement) == now;
        let title: String = t
            .field(&["title", "name", "goal"])
            .unwrap_or_default()
            .chars()
            .take(80)
            .collect();
        let state = match last {
            Some(l) => l.kind.clone(),
            None if inferred => "playing".into(),
            None => "waiting".into(),
        };
        let summary = [
            last.map(|l| l.summary()).unwrap_or_default(),
            clip(&title, 100),
        ]
        .into_iter()
        .find(|s| !s.is_empty())
        .unwrap_or_else(|| t.summary());
        notes.push(Note {
            row: t.h.clone(),
            part: part.clone(),
            movement,
            held: false,
            json: json!({ "rowId": t.h, "partId": part, "movement": movement, "noteState": state,
                "stateInferred": inferred, "summary": summary, "rawText": t.text, "title": title,
                "history": rows.iter().map(|r| r.event()).collect::<Vec<_>>() }),
            history: rows.iter().map(|r| (r.kind.clone(), r.h.clone())).collect(),
            gates: Vec::new(),
            state,
            title: title.clone(),
        });
        match parts.iter_mut().find(|p| &p.0 == part) {
            Some(p) => *p = (part.clone(), title, movement),
            None => parts.push((part.clone(), title, movement)),
        }
    }
    // The last note of a part, and of a task row.
    let of_part: HashMap<String, usize> = notes
        .iter()
        .enumerate()
        .map(|(i, n)| (n.part.clone(), i))
        .collect();
    let of_row: HashMap<String, usize> = notes
        .iter()
        .enumerate()
        .map(|(i, n)| (n.row.clone(), i))
        .collect();

    // INK-R60 dependsLinks: from the depended-on note to the dependent note.
    let mut depends = Vec::new();
    for n in &notes {
        let Some((task, _)) = tasks.rows.iter().find(|t| t.0.h == n.row) else {
            continue;
        };
        for (kind, to) in &task.row.links {
            if kind != "dep" && kind != "depends-on" {
                continue;
            }
            // A dependency on a replaced task row points at the re-cut part that took its place.
            let from = of_row.get(to).or_else(|| {
                let old = members.iter().find(|m| &m.h == to && m.kind == "task")?;
                if !replaced.contains(old.h.as_str()) {
                    return None;
                }
                of_part.get(&old.node_id().unwrap_or_else(|| old.h.clone()))
            });
            match from {
                Some(&i) => depends.push(json!({ "fromRowId": notes[i].row, "toRowId": n.row })),
                None => unplaced.add(
                    &task.h,
                    "depends on a row that is not a placed task of this symphony",
                ),
            }
        }
    }

    // INK-R60 testGateMarks, and the notes a move names.
    let placed = |r: P| -> Result<Vec<usize>, Option<String>> {
        let named = parts_named(r, &tasks, &state_parts).map_err(Some)?;
        let on: Vec<usize> = named
            .iter()
            .filter_map(|x| of_part.get(x).copied())
            .collect();
        if on.is_empty() {
            Err(None)
        } else {
            Ok(on)
        }
    };
    for g in live("test-gate") {
        match placed(g) {
            Ok(on) => {
                for i in on {
                    notes[i].gates.push(g.event());
                }
            }
            Err(reason) => unplaced.add(
                &g.h,
                reason.unwrap_or_else(|| "the part it checks is not placed".into()),
            ),
        }
    }

    let mut reviews = Vec::new();
    for r in live("review") {
        let read = read_review(r);
        match read.first() {
            None => unplaced.add(&r.h, "review row states no readable scope"),
            Some(v) if v["result"].is_null() => unplaced.add(&r.h, "review row states no verdict"),
            Some(_) => {}
        }
        reviews.extend(read);
    }

    // INK-R60 boundaryResult, heldConsumers.
    let mut boundaries = Vec::new();
    for b in &plan_boundaries {
        let result = (reviews.iter().rfind(|r| r["boundaryId"] == b.id.as_str()))
            .and_then(|r| r["result"].as_str())
            .map(str::to_owned);
        let held: Vec<String> = (b.holds.iter())
            .map(|id| tasks.by_h.get(id.as_str()).unwrap_or(id).clone())
            .collect();
        for id in &held {
            if !tasks.has_part(id) {
                unplaced.add(
                    &b.row.h,
                    format!(
                        "boundary {} holds {id}, which names no task of this symphony",
                        b.id
                    ),
                );
            } else if let Some(&i) = of_part.get(id) {
                if result.as_deref() != Some("pass") {
                    notes[i].held = true;
                }
            }
        }
        let mut out = json!({ "boundaryId": b.id, "name": b.name, "heldPartIds": held });
        match b.after {
            None => unplaced.add(
                &b.row.h,
                format!("boundary {} states no movement it follows", b.id),
            ),
            Some(m) if !listed.contains(&m) => unplaced.add(
                &b.row.h,
                format!(
                    "boundary {} follows movement M{m}, which no plan row lists",
                    b.id
                ),
            ),
            Some(m) => out["afterMovement"] = m.into(),
        }
        if let Some(r) = result {
            out["reviewResult"] = r.into();
        }
        boundaries.push(out);
    }
    for r in &reviews {
        if r["scope"] == "boundary"
            && !boundaries
                .iter()
                .any(|b| b["boundaryId"] == r["boundaryId"])
        {
            let reason = format!(
                "reviews boundary {}, which no plan row names",
                r["boundaryId"].as_str().unwrap_or_default()
            );
            unplaced.add(r["rowId"].as_str().unwrap_or_default(), reason);
        }
    }

    // INK-R59 markRows, moveMark, replanShown.
    let mut marks = Vec::new();
    for m in live("move") {
        match placed(m) {
            Ok(on) => marks.push(
                json!({ "rowId": m.h, "kind": "move", "movement": notes[on[0]].movement,
                "partIds": on.iter().map(|&i| notes[i].part.clone()).collect::<Vec<_>>(),
                "summary": m.summary(), "rawText": m.text }),
            ),
            Err(reason) => unplaced.add(
                &m.h,
                reason.unwrap_or_else(|| "the part it moves is not placed".into()),
            ),
        }
    }
    for kind in ["steer", "replan", "handoff", "stop"] {
        for m in live(kind) {
            let stated = m.movement();
            let body = ANY_ROW_ID.replace_all(&m.row.text, " ");
            let mut ids: Vec<&str> = (tasks.by_part.iter())
                .map(|p| p.0.as_str())
                .filter(|id| names_word(&body, id))
                .collect();
            for (task, id) in &tasks.rows {
                if !ids.contains(&id.as_str()) && m.row.links.iter().any(|l| l.1 == task.h) {
                    ids.push(id);
                }
            }
            let movement = stated.filter(|s| listed.contains(s));
            match stated {
                Some(s) if movement.is_none() => unplaced.add(&m.h, not_listed(s)),
                _ if movement.is_none() && ids.is_empty() => {
                    unplaced.add(&m.h, "states no movement and names no part");
                }
                _ => {}
            }
            // With neither a listed movement nor a part there is nowhere to draw it.
            if movement.is_none() && ids.is_empty() {
                continue;
            }
            let mut mark = json!({ "rowId": m.h, "kind": kind, "partIds": ids, "summary": m.summary(), "rawText": m.text });
            if let Some(v) = movement {
                mark["movement"] = v.into();
            }
            marks.push(mark);
        }
    }

    let mut digests = Vec::new();
    for d in live("digest") {
        match d.movement() {
            None => unplaced.add(&d.h, "digest row states no movement"),
            Some(m) if !listed.contains(&m) => unplaced.add(&d.h, not_listed(m)),
            Some(m) => digests.push(json!({ "rowId": d.h, "movement": m, "rawText": d.text })),
        }
    }

    // INK-R60 progressCounts, progressMismatch: latest done or blocker row per part.
    let (mut done, mut blocked) = (0u64, 0u64);
    for (id, _) in &tasks.by_part {
        let rows = state_rows.get(id).cloned().unwrap_or_default();
        // An escalate after a blocker leaves the part blocked until a done row resumes it.
        let last = latest(standing(&rows).into_iter().filter(|r| r.kind != "escalate"));
        match last.map(|r| r.kind.as_str()) {
            Some("done") => done += 1,
            Some("blocker") => blocked += 1,
            _ => {}
        }
    }

    let close = latest(live("close"));
    let close_state = close.map_or("open", |c| close_outcome(&c.text));
    // INK-R72, R64: a close row that states neither outcome is listed rather than read as closed or pending.
    if let Some(c) = close.filter(|_| close_state == "open") {
        unplaced.add(
            &c.h,
            "close row states neither a pending nor a merged or closed outcome",
        );
    }
    let label: String = (ask.field(&["label"]).or_else(|| ask.field(&["symphony"])))
        .map(str::to_owned)
        .or_else(|| Some(ask.summary()).filter(|s| !s.is_empty()))
        .unwrap_or_else(|| ask.headline())
        .chars()
        .take(120)
        .collect();

    notes.sort_by(|a, b| {
        a.movement
            .cmp(&b.movement)
            .then_with(|| natural(&a.part, &b.part))
    });
    parts.sort_by(|a, b| a.2.cmp(&b.2).then_with(|| natural(&a.0, &b.0)));
    let opening: Vec<Value> = std::iter::once(ask)
        .chain(live("plan"))
        .map(|r| r.event())
        .collect();
    let mut out = json!({
        "askRowId": ask.h,
        "label": label,
        "notes": notes.iter().map(|n| {
            let mut note = n.json.clone();
            note["held"] = n.held.into();
            note["testGateRowIds"] = n.gates.iter().map(|g| g["rowId"].clone()).collect();
            note["testGates"] = n.gates.clone().into();
            note
        }).collect::<Vec<_>>(),
        "dependsLinks": depends,
        "boundaries": boundaries,
        "progressMismatch": counts.as_ref().is_some_and(|c| c[1].parse() != Ok(done) || c[4].parse() != Ok(blocked)),
        "marks": marks,
        "closeState": close_state,
        "closed": close_state == "closed",
        "movements": movements,
        "parts": parts.iter().map(|p| json!({ "partId": p.0, "title": p.1 })).collect::<Vec<_>>(),
        "reviews": reviews,
        "digests": digests,
        "openingRows": opening,
    });
    if let Some(c) = close {
        out["closeRow"] = c.event();
    }
    if !movements.is_empty() {
        out["movementCount"] = movements.len().into();
    }
    if let Some(m) = now {
        out["nowMovement"] = m.into();
    }
    if let Some(c) = counts {
        out["progressCounts"] = format!(
            "{} of {} parts done, {} running, {} blocked",
            &c[1], &c[2], &c[3], &c[4]
        )
        .into();
        out["recomputedCounts"] = format!(
            "{done} of {} parts done, {blocked} blocked",
            tasks.by_part.len()
        )
        .into();
    }
    debug_assert!(notes.iter().all(|n| n.title.chars().count() <= 80));
    Symphony {
        label,
        closed: close_state == "closed",
        notes,
        json: out,
    }
}

/// Whether `id` stands in `body` on its own.
fn names_word(body: &str, id: &str) -> bool {
    let word = |c: char| c.is_ascii_alphanumeric() || c == '_';
    body.match_indices(id).any(|(i, _)| {
        !body[..i].chars().next_back().is_some_and(word)
            && !body[i + id.len()..].chars().next().is_some_and(word)
    })
}

/// A desk Save waiting for the owner, not any line that happens to say "save".
fn save_pending(line: &str) -> bool {
    SAVE_WAITS.is_match(line) && DESK_WORD.is_match(line) && !NO_SAVE.is_match(line)
}

/// INK-R61: owner-gated items the rows state.
fn needs_you(
    rows: &[P],
    superseded: &HashSet<String>,
    labels: &HashMap<String, String>,
) -> Vec<Value> {
    let mut out = Vec::new();
    for r in rows.iter().filter(|r| !superseded.contains(&r.h)) {
        let first = r.first_line();
        let kind = if r.kind == "close" {
            (close_outcome(&r.text) == "awaitingMerge").then_some("pendingClose")
        } else if ["blocker", "task", "digest", "progress", "handoff"].contains(&r.kind.as_str())
            && save_pending(first)
        {
            Some("saveWaiting")
        } else {
            let to_owner = r
                .field(&["needs", "reported to", "to"])
                .is_some_and(|v| OWNER.is_match(v));
            (r.kind == "blocker" && (to_owner || TO_OWNER.is_match(first)))
                .then_some("ownerBlocker")
        };
        let Some(kind) = kind else { continue };
        let part = part_ref(&r.text).filter(|_| kind != "pendingClose");
        let words = Some(r.summary())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| r.kind.clone());
        let said: Vec<String> = part.into_iter().chain([words]).collect();
        let label = labels.get(&r.h).map_or("", String::as_str);
        // INK-R70: short enough that the page's lead words keep the line within 100 characters.
        out.push(json!({ "rowId": r.h, "kind": kind, "label": clip(&format!("{label}{}", said.join(" ")), 72), "rawText": r.text }));
    }
    out
}

/// INK-R59 symphonyGrouping: the ask rows a row reaches by part-of links.
fn asks_reached<'a>(r: P<'a>, by_h: &HashMap<&str, P<'a>>) -> Vec<&'a str> {
    let mut found = Vec::new();
    let mut seen = HashSet::new();
    let mut stack = vec![r];
    while let Some(x) = stack.pop() {
        if !seen.insert(x.row.h.as_str()) {
            continue;
        }
        if x.row.kind == "ask" {
            found.push(x.row.h.as_str());
            continue;
        }
        for (kind, to) in x.row.links.iter().rev() {
            if kind == "part-of" {
                stack.extend(by_h.get(to.as_str()).copied());
            }
        }
    }
    found
}

/// INK-R59 to INK-R61, R64: the score snapshot of one session from its rows.
pub fn rebuild_score(session_name: &str, input: &[Row]) -> Value {
    let parsed: Vec<Parsed> = (input.iter().enumerate())
        .map(|(order, row)| Parsed {
            row,
            order,
            segments: segments(&row.text),
        })
        .collect();
    let rows: Vec<P> = parsed.iter().collect();
    let by_h: HashMap<&str, P> = rows.iter().map(|r| (r.h.as_str(), *r)).collect();
    let mut unplaced = Unplaced::default();
    let replaced = replaced_same_kind(&rows);
    let asks: Vec<P> = (rows.iter().copied())
        .filter(|r| r.kind == "ask" && !replaced.contains(r.h.as_str()))
        .collect();

    let asks_of = |r| asks_reached(r, &by_h);

    // Solo jobs are kept apart: a solo brief with its rows, or an ask whose plan says size solo.
    let solo_size = |r: P| r.field(&["size"]).is_some_and(|v| SOLO_SIZE.is_match(v));
    let mut solo_asks: HashSet<String> = HashSet::new();
    // Asks that carry symphony work: a solo brief that only cites one does not turn it into a solo job.
    let mut symphony_asks: HashSet<&str> = HashSet::new();
    for r in rows.iter().copied() {
        if (r.kind == "task" && !r.is_solo_brief()) || (r.kind == "plan" && !solo_size(r)) {
            symphony_asks.extend(asks_of(r));
        }
        if r.kind == "plan" && solo_size(r) {
            solo_asks.extend(asks_of(r).into_iter().map(str::to_owned));
        }
    }
    let briefs: Vec<P> = (rows.iter().copied())
        .filter(|r| {
            !replaced.contains(r.h.as_str())
                && (r.is_solo_brief()
                    || (r.kind == "task" && asks_of(r).iter().any(|h| solo_asks.contains(*h))))
        })
        .collect();
    let brief_ids: HashSet<&str> = briefs.iter().map(|b| b.h.as_str()).collect();
    let mut taken: HashSet<&str> = (rows.iter())
        .filter(|r| r.kind == "task" && (r.is_solo_brief() || brief_ids.contains(r.h.as_str())))
        .map(|r| r.row.h.as_str())
        .collect();
    let mut slugs: HashMap<&str, Vec<&str>> = HashMap::new();
    for b in &briefs {
        if let Some(slug) = b.field(&["solo"]) {
            slugs.entry(slug).or_default().push(&b.row.h);
        }
        for (_, to) in &b.row.links {
            if by_h.get(to.as_str()).is_some_and(|x| x.kind == "ask")
                && !symphony_asks.contains(to.as_str())
            {
                solo_asks.insert(to.clone());
            }
        }
    }

    let mut solo_rows: Vec<(&str, Vec<P>)> = briefs
        .iter()
        .map(|b| (b.row.h.as_str(), Vec::new()))
        .collect();
    let states = sorted(
        rows.iter()
            .copied()
            .filter(|r| STATE_KINDS.contains(&r.kind.as_str()))
            .collect(),
    );
    for r in states {
        let linked = (r.row.links.iter()).find_map(|l| solo_rows.iter().position(|s| s.0 == l.1));
        // A resume or escalate row may link only the blocker it follows.
        let follows = || {
            (solo_rows.iter())
                .position(|s| s.1.iter().any(|x| r.row.links.iter().any(|l| l.1 == x.h)))
        };
        let by_slug = || {
            let named = slugs.get(r.field(&["solo"]).unwrap_or_default())?;
            let [one] = named[..] else { return None };
            solo_rows.iter().position(|s| s.0 == one)
        };
        if let Some(i) = linked.or_else(follows).or_else(by_slug) {
            solo_rows[i].1.push(r);
            taken.insert(&r.row.h);
        }
    }

    let mut solo_lines = Vec::new();
    let mut superseded: HashSet<String> = HashSet::new();
    let mut labels: HashMap<String, String> = HashMap::new();
    for (b, (_, states)) in briefs.iter().zip(&solo_rows) {
        let ask_rows = asks
            .iter()
            .filter(|a| solo_asks.contains(&a.h) && b.row.links.iter().any(|l| l.1 == a.h));
        let last = latest(standing(states));
        let goal = b
            .segments
            .iter()
            .skip(1)
            .copied()
            .filter(|s| !GOAL_KEY.is_match(s));
        let slug = b.field(&["solo"]);
        let mut label = slug.into_iter().chain(goal).collect::<Vec<_>>().join(": ");
        if label.is_empty() {
            label = b.headline();
        }
        let row_ids: Vec<&str> = (ask_rows.map(|a| a.h.as_str()))
            .chain([b.h.as_str()])
            .chain(states.iter().map(|s| s.h.as_str()))
            .collect();
        for h in &row_ids {
            labels.insert(
                (*h).to_owned(),
                format!("solo {}: ", slug.unwrap_or_default()),
            );
        }
        let raw: Vec<&str> = std::iter::once(b.text.as_str())
            .chain(states.iter().map(|s| s.text.as_str()))
            .collect();
        solo_lines.push(
            json!({ "rowIds": row_ids, "label": clip(&label, 90), "rawText": raw.join("\n\n"),
            "noteState": last.map_or("waiting", |l| l.kind.as_str()) }),
        );
        if last.is_some_and(|l| l.kind == "done") {
            superseded.extend(
                states
                    .iter()
                    .filter(|s| s.kind == "blocker")
                    .map(|s| s.h.clone()),
            );
            superseded.insert(b.h.clone());
        }
    }
    // An ask that only a solo job hangs from is part of that line, not a symphony.
    taken.extend(
        asks.iter()
            .filter(|a| solo_asks.contains(&a.h))
            .map(|a| a.row.h.as_str()),
    );
    for r in rows.iter().copied() {
        if r.kind == "plan" && asks_of(r).iter().any(|h| solo_asks.contains(*h)) {
            taken.insert(&r.row.h);
        }
    }

    let mut members: Vec<(&str, Vec<P>)> = (asks.iter())
        .filter(|a| !solo_asks.contains(&a.h))
        .map(|a| (a.row.h.as_str(), Vec::new()))
        .collect();
    for r in rows.iter().copied() {
        if taken.contains(r.h.as_str()) || (replaced.contains(r.h.as_str()) && r.kind == "ask") {
            continue;
        }
        let read = READ_KINDS.contains(&r.kind.as_str());
        if !read {
            let kind = if r.kind.is_empty() { "none" } else { &r.kind };
            unplaced.add(&r.h, format!("kind \"{kind}\" is not read by score mode"));
        } else if r.truncated {
            unplaced.add(&r.h, "row text could not be read whole");
        }
        if !read || r.kind == "ask" {
            continue;
        }
        let up: Vec<usize> = (asks_of(r).iter())
            .filter_map(|h| members.iter().position(|m| m.0 == *h))
            .collect();
        match up[..] {
            [one] => members[one].1.push(r),
            [] => unplaced.add(&r.h, "not linked to an ask row by part-of"),
            _ => unplaced.add(&r.h, "part-of links reach more than one ask row"),
        }
    }

    let mut symphonies = Vec::new();
    for (h, list) in &members {
        let ask = by_h[h];
        let s = rebuild_symphony(ask, list, &mut unplaced);
        for r in std::iter::once(&ask).chain(list) {
            labels.insert(r.h.clone(), format!("{}: ", s.label));
        }
        for n in s.notes.iter().filter(|n| n.state == "done") {
            superseded.insert(n.row.clone());
            superseded.extend(
                n.history
                    .iter()
                    .filter(|e| e.0 == "blocker")
                    .map(|e| e.1.clone()),
            );
        }
        // Only the latest progress, digest and close rows speak; a merged or killed close answers the symphony.
        for kind in ["progress", "digest", "close"] {
            let last =
                latest(list.iter().copied().filter(|r| r.kind == kind)).map(|r| r.h.as_str());
            superseded.extend(
                (list.iter())
                    .filter(|r| r.kind == kind && Some(r.h.as_str()) != last)
                    .map(|r| r.h.clone()),
            );
        }
        if s.closed && list.iter().any(|r| r.kind == "close") {
            superseded.extend(list.iter().map(|r| r.h.clone()));
        }
        symphonies.push(s.json);
    }

    // A blocker or gate that a done row replaces is answered.
    for r in rows.iter().filter(|r| r.kind == "done") {
        superseded.extend(
            r.row
                .links
                .iter()
                .filter(|l| l.0 == "replaces")
                .map(|l| l.1.clone()),
        );
    }
    superseded.extend(replaced.iter().map(|h| (*h).to_owned()));

    json!({ "sessionName": session_name, "partial": false, "symphonies": symphonies, "soloLines": solo_lines,
        "unplaced": unplaced.0, "needsYou": needs_you(&rows, &superseded, &labels) })
}

/// INK-R59, R65, R67: refresh and rebuild the score; every string is scrubbed (INK-R17), row text first (INK-R46).
pub async fn score_snapshot<S: Sources>(screens: &Screens<S>) -> Result<Value, Error> {
    let mut view = screens
        .session
        .lock()
        .await
        .refresh(&screens.sources)
        .await?;
    for row in &mut view.rows {
        row.text = scrubbed(&row.text, &screens.secrets);
    }
    let mut snapshot = rebuild_score(&screens.session_name().await, &view.rows);
    if let Value::Object(s) = &mut snapshot {
        s.extend(view.state);
    }
    scrub_deep(&mut snapshot, &screens.secrets);
    Ok(snapshot)
}
