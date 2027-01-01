//! INK-R43 to INK-R47 and INK-R59 to INK-R77: `atelier view`, the loopback-only, read-only screens of one Atelier
//! session. The two pages are the Node release's, byte for byte; the snapshots carry no credential (INK-R17).

mod graph;
mod score;
mod session;
mod text;

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::time::Instant;

use serde_json::{Map, Value};

use crate::errors::{error_body, scrub, Error};
use crate::view::Page;

pub use graph::{graph_snapshot, parse_refs};
pub use score::{rebuild_score, score_snapshot};
pub use session::{Row, Session, View};

const VIEW_HTML: &str = include_str!("view.html");
const SCORE_HTML: &str = include_str!("score.html");

pub type Reply<'a> = Pin<Box<dyn Future<Output = Result<Value, Error>> + 'a>>;

/// What the screens may ask: Atelier reads, the linked desk's rev, and Datumleaf without a credential.
pub trait Sources {
    /// `changes` and `read` only are ever asked; the connector enforces read only (INK-R46).
    fn atelier<'a>(&'a self, tool: &'a str, args: Map<String, Value>) -> Reply<'a>;
    /// The current rev of a linked SysMLEdge project as a string, or null.
    fn desk_rev<'a>(&'a self, project_id: &'a str) -> Reply<'a>;
    /// Only `resolve_part` and `get_history`.
    fn datumleaf<'a>(&'a self, tool: &'a str, args: Map<String, Value>) -> Reply<'a>;
}

/// Desk and Datumleaf answers kept across polls, so a refresh does not ask again for a while.
#[derive(Default)]
pub struct Lookups(HashMap<String, (Instant, Value)>);

/// One session behind the server: its row cache is shared by both screens (INK-R67).
pub struct Screens<S> {
    pub sources: S,
    pub session: tokio::sync::Mutex<Session>,
    pub lookups: tokio::sync::Mutex<Lookups>,
    pub secrets: Vec<String>,
}

impl<S: Sources> Screens<S> {
    pub fn new(sources: S, session_name: &str, secrets: Vec<String>) -> Screens<S> {
        Screens {
            sources,
            session: tokio::sync::Mutex::new(Session::new(session_name)),
            lookups: Default::default(),
            secrets,
        }
    }

    pub(crate) async fn session_name(&self) -> String {
        self.session.lock().await.name().to_owned()
    }

    pub async fn route(&self, path: &str) -> Page {
        let read = match path {
            "/" => return Page::html(VIEW_HTML),
            "/score" => return Page::html(SCORE_HTML),
            "/api/graph" => graph_snapshot(self).await,
            "/api/score" => score_snapshot(self).await,
            _ => return Page::not_found(),
        };
        match read {
            Ok(snapshot) => Page::json(200, &snapshot),
            Err(e) => {
                let held: Vec<&str> = self.secrets.iter().map(String::as_str).collect();
                let body = error_body(&e, &held);
                Page::refusal(502, &body.code, &body.message)
            }
        }
    }
}

pub(crate) fn scrub_deep(value: &mut Value, secrets: &[String]) {
    match value {
        Value::String(s) => *s = scrubbed(s, secrets),
        Value::Array(a) => a.iter_mut().for_each(|v| scrub_deep(v, secrets)),
        Value::Object(o) => o.values_mut().for_each(|v| scrub_deep(v, secrets)),
        _ => {}
    }
}

pub(crate) fn scrubbed(text: &str, secrets: &[String]) -> String {
    let held: Vec<&str> = secrets.iter().map(String::as_str).collect();
    scrub(text, &held)
}
