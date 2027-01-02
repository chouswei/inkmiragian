//! INK-R66 to INK-R69: the server's copy of one session, shared by both screens. It calls `changes` and `read` only.
//!
//! A handle names one version of one row, so a delta that updates or tombstones rows cannot say which cached handle it
//! replaces: the session is then listed again and what is no longer listed is evicted. Only uncached handles are read.

use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use super::Sources;
use crate::errors::{AtelierError, Error};

const MAX_ROWS: usize = 2000;
const MAX_PAGES: usize = 100;
const MAX_BACKOFF: u64 = 300;

#[derive(Clone)]
pub struct Row {
    pub h: String,
    pub kind: String,
    pub text: String,
    pub rev: String,
    pub truncated: bool,
    /// (type, to)
    pub links: Vec<(String, String)>,
}

/// One poll's result: the rows and the snapshot fields about them.
pub struct View {
    pub rows: Vec<Row>,
    pub state: Map<String, Value>,
}

#[derive(Default)]
pub struct Session {
    name: String,
    /// Live handles as last listed, in listing order: (handle, kind, rev).
    listing: Vec<(String, String, String)>,
    cache: HashMap<String, Row>,
    last_rev: Option<String>,
    latest_seq: Option<u64>,
    page_capped: bool,
    row_capped: bool,
    stopped: Option<Value>,
    waiting: Option<(Value, Instant)>,
    backoffs: u32,
}

fn text(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        _ => String::new(),
    }
}

fn objects(v: &Value) -> impl Iterator<Item = &Value> {
    v.as_array().into_iter().flatten().filter(|v| v.is_object())
}

fn links(v: &Value, end: &str) -> Vec<(String, String)> {
    objects(v)
        .map(|l| (text(&l["type"]), text(&l[end])))
        .collect()
}

impl Session {
    pub fn new(name: &str) -> Session {
        Session {
            name: name.to_owned(),
            ..Default::default()
        }
    }

    pub fn name(&self) -> &str {
        &self.name
    }

    fn args(&self, more: Value) -> Map<String, Value> {
        let mut args = Map::new();
        args.insert("session".into(), self.name.clone().into());
        args.insert("botName".into(), "inkmiragian".into());
        if let Value::Object(more) = more {
            args.extend(more);
        }
        args
    }

    /// INK-R66: changes from a revision, following `more` and `next`: (entries, rev, capped).
    async fn pages(
        &mut self,
        sources: &dyn Sources,
        mut since: String,
    ) -> Result<(Vec<Value>, String, bool), Error> {
        let mut entries = Vec::new();
        let mut n = 1;
        loop {
            let args = self.args(json!({ "since": since, "limit": 100 }));
            let r = sources.atelier("changes", args).await?;
            entries.extend(
                objects(&r["changes"])
                    .filter(|e| e["h"].is_string())
                    .cloned(),
            );
            let rev = text(&r["rev"]);
            if !rev.is_empty() && rev.bytes().all(|b| b.is_ascii_digit()) {
                self.latest_seq = rev.parse().ok();
            }
            if r["more"] != true {
                return Ok((entries, rev, false));
            }
            let next = text(&r["next"]);
            if next.is_empty() || next == since || n >= MAX_PAGES {
                let at = if next.is_empty() { since } else { next };
                return Ok((entries, at, true));
            }
            since = next;
            n += 1;
        }
    }

    /// INK-R67, R69: brings the listing up to date and evicts what is gone.
    async fn sync(&mut self, sources: &dyn Sources) -> Result<(), Error> {
        let start = || "000000".to_owned();
        let since = self.last_rev.clone();
        let mut full = since.is_none();
        let mut got = self.pages(sources, since.unwrap_or_else(start)).await?;
        if !full && got.0.iter().any(|e| e["op"] != "created") {
            got = self.pages(sources, start()).await?;
            full = true;
        }
        let (entries, rev, capped) = got;
        if full {
            self.listing.clear();
            self.row_capped = false;
        }
        let mut at: HashMap<String, usize> = (self.listing.iter().enumerate())
            .map(|(i, e)| (e.0.clone(), i))
            .collect();
        let mut gone = HashSet::new();
        for e in &entries {
            let h = text(&e["h"]);
            if e["op"] == "tombstoned" {
                gone.insert(h);
                continue;
            }
            gone.remove(&h);
            let entry = (h.clone(), text(&e["kind"]), text(&e["rev"]));
            match at.get(&h) {
                Some(&i) => self.listing[i] = entry,
                None => {
                    at.insert(h, self.listing.len());
                    self.listing.push(entry);
                }
            }
        }
        self.listing.retain(|e| !gone.contains(&e.0));
        if self.listing.len() > MAX_ROWS {
            self.row_capped = true;
            let mut by_age: Vec<(u64, String)> = (self.listing.iter())
                .map(|e| (e.2.parse().unwrap_or(0), e.0.clone()))
                .collect();
            by_age.sort_by_key(|e| e.0);
            let old: HashSet<String> = (by_age.into_iter())
                .take(self.listing.len() - MAX_ROWS)
                .map(|e| e.1)
                .collect();
            self.listing.retain(|e| !old.contains(&e.0));
        }
        self.page_capped = capped;
        self.last_rev = Some(rev).filter(|r| !r.is_empty());
        let listed: HashSet<&str> = self.listing.iter().map(|e| e.0.as_str()).collect();
        let evicted: HashSet<String> = (self.cache.keys())
            .filter(|h| !listed.contains(h.as_str()))
            .cloned()
            .collect();
        if !evicted.is_empty() {
            self.cache.retain(|h, _| !evicted.contains(h));
            for row in self.cache.values_mut() {
                row.links.retain(|l| !evicted.contains(&l.1));
            }
        }
        Ok(())
    }

    /// INK-R67: reads only listed handles that are not cached, ten at a time.
    async fn read_missing(&mut self, sources: &dyn Sources) -> Result<(), Error> {
        let missing: Vec<String> = (self.listing.iter())
            .filter(|e| !self.cache.contains_key(&e.0))
            .map(|e| e.0.clone())
            .collect();
        for asked in missing.chunks(10) {
            let args = self.args(json!({ "h": asked, "edges": "full", "maxChars": 32000 }));
            let reply = sources.atelier("read", args).await?;
            let got: Vec<&Value> = objects(&reply["rows"]).collect();
            for (n, asked_h) in asked.iter().enumerate() {
                // Rows come back in the order asked; one that moved on carries its newer handle.
                let x = got
                    .iter()
                    .find(|g| g["h"] == asked_h.as_str())
                    .or_else(|| got.get(n).filter(|_| got.len() == asked.len()));
                let Some(x) = x else { continue };
                let h = text(&x["h"]);
                let Some(i) = self.listing.iter().position(|e| &e.0 == asked_h) else {
                    continue;
                };
                if x["status"] == "tombstone" {
                    self.listing.remove(i);
                    continue;
                }
                let or = |v: String, other: &str| if v.is_empty() { other.to_owned() } else { v };
                let row = Row {
                    h: h.clone(),
                    kind: or(text(&x["kind"]), &self.listing[i].1),
                    text: text(&x["text"]),
                    rev: or(text(&x["rev"]), &self.listing[i].2),
                    truncated: x["truncated"] == true,
                    links: links(&x["links"], "to"),
                };
                self.listing[i] = (h.clone(), row.kind.clone(), row.rev.clone());
                self.cache.insert(h.clone(), row);
                // A cached row that links here was read against the old handle: its link moves without a re-read.
                for (kind, from) in links(&x["inbound"], "from") {
                    if let Some(source) = self.cache.get_mut(&from) {
                        let link = (kind, h.clone());
                        if !source.links.contains(&link) {
                            source.links.push(link);
                        }
                    }
                }
            }
        }
        Ok(())
    }

    fn view(&self, refusal: Option<Value>) -> View {
        let mut reasons = Vec::new();
        if self.page_capped {
            reasons.push(format!(
                "the listing stopped at the safety cap of {MAX_PAGES} pages"
            ));
        }
        if self.row_capped {
            reasons.push(format!("only the newest {MAX_ROWS} rows are kept"));
        }
        if self.listing.iter().any(|e| !self.cache.contains_key(&e.0)) {
            reasons.push("some listed rows have not been read".to_owned());
        }
        let mut rows: Vec<Row> = self.cache.values().cloned().collect();
        rows.sort_by(|a, b| {
            let rev = |r: &Row| r.rev.parse::<u64>().unwrap_or(0);
            rev(a).cmp(&rev(b)).then_with(|| a.h.cmp(&b.h))
        });
        let mut state = Map::new();
        state.insert("partial".into(), (!reasons.is_empty()).into());
        if !reasons.is_empty() {
            state.insert("partialReason".into(), reasons.join("; ").into());
        }
        if let Some(rev) = &self.last_rev {
            state.insert("lastRev".into(), rev.clone().into());
        }
        if let Some(seq) = self.latest_seq {
            state.insert("latestSeq".into(), seq.into());
        }
        if let Some(refusal) = refusal {
            state.insert("refusal".into(), refusal);
        }
        View { rows, state }
    }

    /// INK-R68: the stop or back-off policy of a refusal.
    fn refused(&mut self, e: &AtelierError) -> View {
        let stop = matches!(
            e.code.as_str(),
            "denied" | "access_ended" | "ticket_expired"
        );
        let mut refusal = json!({ "code": e.code, "stopPolling": stop });
        if let Some(reason) = &e.reason {
            refusal["reason"] = reason.clone().into();
        }
        if let Some(next) = &e.next_action {
            refusal["nextAction"] = next.clone().into();
        }
        if stop {
            self.stopped = Some(refusal.clone());
        }
        let first = match e.code.as_str() {
            "rate_limited" => Some(30),
            "unavailable" => Some(40),
            _ => None,
        };
        if let Some(first) = first {
            let seconds = (first << self.backoffs.min(8)).min(MAX_BACKOFF);
            self.backoffs += 1;
            refusal["backoffSeconds"] = seconds.into();
            let until = Instant::now() + Duration::from_secs(seconds);
            self.waiting = Some((refusal.clone(), until));
        }
        // A revision the server no longer accepts: list from the start next time.
        if e.code == "bad_request" {
            self.last_rev = None;
        }
        self.view(Some(refusal))
    }

    async fn poll(&mut self, sources: &dyn Sources) -> Result<(), Error> {
        self.sync(sources).await?;
        match self.read_missing(sources).await {
            // INK-R68: list the session once more for fresh handles, then read once more.
            Err(Error::Atelier(e)) if e.code == "handle_invalid" => {
                self.last_rev = None;
                self.sync(sources).await?;
                self.read_missing(sources).await
            }
            other => other,
        }
    }

    /// One poll. A refusal comes back in the view with the rows already cached; any other failure is an error.
    pub async fn refresh(&mut self, sources: &dyn Sources) -> Result<View, Error> {
        if let Some(refusal) = self.stopped.clone() {
            return Ok(self.view(Some(refusal)));
        }
        if let Some((mut refusal, until)) = self.waiting.clone() {
            let left = until.saturating_duration_since(Instant::now());
            if !left.is_zero() {
                refusal["backoffSeconds"] = (left.as_secs_f64().ceil() as u64).into();
                return Ok(self.view(Some(refusal)));
            }
        }
        match self.poll(sources).await {
            Ok(()) => {
                self.waiting = None;
                self.backoffs = 0;
                Ok(self.view(None))
            }
            Err(Error::Atelier(e)) => Ok(self.refused(&e)),
            Err(e) => Err(e),
        }
    }
}
