//! INK-R43 to INK-R77: the screens of `atelier view`. golden/atelier.json was written by the Node release from its rows.

use std::sync::Mutex;

use serde_json::{json, Map, Value};
use systemiragian::atelier::{rebuild_score, Reply, Row, Screens, Sources};
use systemiragian::errors::{AtelierError, Error};

fn golden() -> Value {
    serde_json::from_str(include_str!("golden/atelier.json")).unwrap()
}

fn rows(golden: &Value) -> Vec<Row> {
    let s = |v: &Value| v.as_str().unwrap().to_owned();
    golden["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| Row {
            h: s(&r["h"]),
            kind: s(&r["kind"]),
            text: s(&r["text"]),
            rev: s(&r["rev"]),
            truncated: r["truncated"] == true,
            links: (r["links"].as_array().unwrap().iter())
                .map(|l| (s(&l["type"]), s(&l["to"])))
                .collect(),
        })
        .collect()
}

/// Serves the golden rows as `changes` and `read` would.
struct Fake {
    rows: Vec<Value>,
    asked: Mutex<Vec<String>>,
    refuse: Option<&'static str>,
}

impl Sources for Fake {
    fn atelier<'a>(&'a self, tool: &'a str, args: Map<String, Value>) -> Reply<'a> {
        self.asked.lock().unwrap().push(tool.to_owned());
        Box::pin(async move {
            if let Some(code) = self.refuse {
                return Err(Error::Atelier(AtelierError {
                    code: code.into(),
                    message: "no".into(),
                    reason: None,
                    next_action: None,
                }));
            }
            Ok(match tool {
                "changes" => json!({ "rev": "000040", "changes": self.rows.iter().map(|r| {
                    json!({ "h": r["h"], "kind": r["kind"], "rev": r["rev"], "op": "created" })
                }).collect::<Vec<_>>() }),
                _ => json!({ "rows": args["h"].as_array().unwrap().iter().map(|h| {
                    self.rows.iter().find(|r| r["h"] == *h).unwrap().clone()
                }).collect::<Vec<_>>() }),
            })
        })
    }
    fn desk_rev<'a>(&'a self, _: &'a str) -> Reply<'a> {
        Box::pin(async { Ok(json!("ffff0000")) })
    }
    fn datumleaf<'a>(&'a self, tool: &'a str, _: Map<String, Value>) -> Reply<'a> {
        Box::pin(async move {
            Ok(if tool == "resolve_part" {
                json!({})
            } else {
                json!({ "history": [{ "seq": "2" }, { "head_seq": 9 }] })
            })
        })
    }
}

fn screens(refuse: Option<&'static str>) -> Screens<Fake> {
    let fake = Fake {
        rows: golden()["rows"].as_array().unwrap().clone(),
        asked: Mutex::default(),
        refuse,
    };
    Screens::new(fake, "s1", vec!["cargo test".into()])
}

#[test]
fn ink_r59_the_score_matches_the_node_release() {
    let g = golden();
    let score = rebuild_score("s1", &rows(&g));
    for key in ["symphonies", "soloLines", "unplaced", "needsYou"] {
        assert_eq!(score[key], g["score"][key], "{key}");
    }
    assert_eq!(score, g["score"]);
}

#[tokio::test]
async fn ink_r44_the_graph_matches_the_node_release_and_reads_rows_once() {
    let s = screens(None);
    let page = s.route("/api/graph").await;
    assert_eq!(page.status, 200, "{}", page.body);
    let graph: Value = serde_json::from_str(&page.body).unwrap();
    assert_eq!(graph["nodes"], golden()["graph"]["nodes"]);
    assert_eq!(graph, golden()["graph"]);
    let score: Value = serde_json::from_str(&s.route("/api/score").await.body).unwrap();
    assert_eq!(score["sessionName"], "s1");
    let asked = s.sources.asked.lock().unwrap().clone();
    let reads = asked.iter().filter(|t| *t == "read").count();
    assert_eq!(
        reads,
        golden()["rows"].as_array().unwrap().len().div_ceil(10)
    );
    // INK-R46: changes and read, nothing else.
    assert!(
        asked.iter().all(|t| t == "changes" || t == "read"),
        "{asked:?}"
    );
}

#[tokio::test]
async fn ink_r68_a_refusal_is_shown_and_polling_stops_or_backs_off() {
    for (code, stop) in [("ticket_expired", true), ("rate_limited", false)] {
        let s = screens(Some(code));
        for _ in 0..2 {
            let page = s.route("/api/graph").await;
            let body: Value = serde_json::from_str(&page.body).unwrap();
            assert_eq!(body["refusal"]["code"], code);
            assert_eq!(body["refusal"]["stopPolling"], stop);
        }
        assert_eq!(s.sources.asked.lock().unwrap().len(), 1, "{code}");
    }
}

#[tokio::test]
async fn ink_r43_the_pages_are_served_and_nothing_else() {
    let s = screens(None);
    for path in ["/", "/score"] {
        let page = s.route(path).await;
        assert!(page.body.starts_with("<!doctype html>"), "{path}");
        assert!(!page.body.contains("<form"), "{path}");
    }
    assert_eq!(s.route("/api/other").await.status, 404);
}

fn run(args: &[&str]) -> (i32, String) {
    let dir = tempfile::tempdir().unwrap();
    let out = std::process::Command::new(env!("CARGO_BIN_EXE_systemiragian"))
        .args(args)
        .current_dir(dir.path())
        .env_clear()
        .envs(std::env::var("SYSTEMROOT").map(|v| ("SYSTEMROOT", v)))
        .env("HOME", dir.path())
        .env("SYSTEMIRAGIAN_KEYCHAIN", "file")
        .env("SYSTEMIRAGIAN_CONFIG_DIR", dir.path().join("cfg"))
        .stdin(std::process::Stdio::null())
        .output()
        .unwrap();
    (
        out.status.code().unwrap(),
        String::from_utf8(out.stdout).unwrap(),
    )
}

#[test]
fn ink_r46_atelier_view_takes_no_credential_argument_and_needs_a_session_and_a_key() {
    let (code, out) = run(&["atelier", "view", "--session", "s", "--ticket=abcdefgh123"]);
    assert_eq!(code, 2, "{out}");
    assert!(!out.contains("abcdefgh123"), "{out}");
    let (code, out) = run(&["atelier", "view"]);
    assert_eq!(code, 2, "{out}");
    let (_, out) = run(&["atelier", "view", "--session", "s", "--no-open"]);
    assert!(out.contains("notLoggedIn"), "{out}");
}
