//! graph_view and `view` (INK-R101, INK-R102, INK-R105; VER-66, VER-67), the loopback page server, and
//! report_feedback (INK-R128 to INK-R131; VER-96), over loopback fakes only.

mod common;

#[path = "common/desk.rs"]
mod mock_desk;

use mock_desk::{MockDesk, GRAPH_ID};
use std::io::Write as _;
use std::path::Path;
use std::process::{Command, Stdio};
use systemiragian::app::RepoFs;
use systemiragian::core::{ClientFs, DeskAdapter};
use systemiragian::errors::{Error, RefusalCode};
use systemiragian::graph_view::{build_graph_view, GraphViewInput, LinkedDesk, ViewDeps};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

use common::{ok, Mock};
use serde_json::{json, Value};
use systemiragian::feedback::{redact_sentence, FEEDBACK_URL_ENV, INPUT_LIMIT};
use systemiragian::stamp::sha256_hex;
use systemiragian::view;

const BIN: &str = env!("CARGO_BIN_EXE_systemiragian");
const REV: &str = "abcdef0123456789";
const SOURCE: &[u8] = b"package Home {}\n";

fn graph_desk() -> Mock {
    Mock::start(|name, _, _| match name {
        "gql" => ok(json!({
            "rev.sha": REV,
            "projectId": "p1",
            "nodes": [{"qname": "Home", "kind": "package"}, {"qname": "Home::Lamp", "kind": "part"}],
            "edges": [{"from": "Home", "to": "Home::Lamp", "kind": "contains"}],
            "truncated": false,
        })),
        other => (format!("unexpected {other}"), true),
    })
}

fn run(cwd: &Path, args: &[&str], stdin: &str, envs: &[(&str, &str)]) -> (i32, String) {
    let mut command = Command::new(BIN);
    command
        .args(args)
        .current_dir(cwd)
        .env_clear()
        .envs(std::env::var("SYSTEMROOT").map(|v| ("SYSTEMROOT", v)))
        .env("PATH", std::env::var("PATH").unwrap_or_default())
        .env("HOME", cwd)
        .env("SYSTEMIRAGIAN_KEYCHAIN", "file")
        .env("SYSTEMIRAGIAN_CONFIG_DIR", cwd.join("cfg"))
        .envs(envs.iter().copied())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = command.spawn().unwrap();
    let _ = child.stdin.take().unwrap().write_all(stdin.as_bytes());
    let out = child.wait_with_output().unwrap();
    (
        out.status.code().unwrap(),
        String::from_utf8(out.stdout).unwrap(),
    )
}

fn mcp(cwd: &Path, name: &str, args: Value, envs: &[(&str, &str)]) -> (bool, String) {
    let call = json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": {"name": name, "arguments": args}});
    let (code, out) = run(cwd, &["mcp"], &format!("{call}\n"), envs);
    assert_eq!(code, 0, "{out}");
    let reply: Value = serde_json::from_str(out.trim()).unwrap();
    let result = &reply["result"];
    (
        result["isError"] == true,
        result["content"][0]["text"].as_str().unwrap().to_owned(),
    )
}

fn stamped(face: &str) -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(dir.path().join("sysml-models/models")).unwrap();
    std::fs::write(dir.path().join("sysml-models/models/Home.sysml"), SOURCE).unwrap();
    std::fs::write(
        dir.path().join("sysml-models/.desk-rev"),
        format!(
            "projectId: p1\nrev: {REV}\nfile: sysml-models/models/Home.sysml {}\n",
            sha256_hex(SOURCE)
        ),
    )
    .unwrap();
    let args = [
        "auth",
        "login",
        "--with-token",
        "--desk",
        "sysmledge",
        "--face",
        face,
        "--project",
        "p1",
    ];
    let (code, out) = run(dir.path(), &args, "sk-test-graph-view-000001\n", &[]);
    assert_eq!(code, 0, "{out}");
    dir
}

#[test]
fn ver_66_the_cli_and_graph_view_give_the_same_content_and_output_never_overwrites() {
    let mock = graph_desk();
    let dir = stamped(&mock.base);
    let (code, printed) = run(dir.path(), &["view", "--format", "json"], "", &[]);
    assert_eq!(code, 0, "{printed}");
    let document: Value = serde_json::from_str(&printed).unwrap();
    assert_eq!(
        document["formatVersion"], "inkmiragian-graph-view/1",
        "{printed}"
    );
    let (is_error, text) = mcp(
        dir.path(),
        "graph_view",
        json!({"outputFormat": "json"}),
        &[],
    );
    assert!(!is_error, "{text}");
    assert_eq!(format!("{text}\n"), printed);

    let argv = ["view", "--format", "json", "--output", "view.json"];
    let (code, out) = run(dir.path(), &argv, "", &[]);
    assert_eq!(code, 0, "{out}");
    assert_eq!(
        std::fs::read_to_string(dir.path().join("view.json")).unwrap(),
        printed
    );
    let (code, out) = run(dir.path(), &argv, "", &[]);
    assert_eq!(code, 1, "{out}");
    assert!(out.contains("viewOutputExists"), "{out}");

    let (code, html) = run(dir.path(), &["view"], "", &[]);
    assert_eq!(code, 0);
    assert!(html.contains("<svg"), "{html}");
}

#[test]
fn ver_67_a_view_without_a_stamp_refuses_and_calls_no_desk() {
    let mock = graph_desk();
    let dir = stamped(&mock.base);
    std::fs::remove_file(dir.path().join("sysml-models/.desk-rev")).unwrap();
    let (code, out) = run(dir.path(), &["view"], "", &[]);
    assert_eq!(code, 1, "{out}");
    assert!(out.contains("stampMissing"), "{out}");
    let (is_error, text) = mcp(dir.path(), "graph_view", json!({}), &[]);
    assert!(is_error && text.contains("stampMissing"), "{text}");
    assert!(mock.tool_calls().is_empty());
}

#[tokio::test]
async fn the_page_server_is_loopback_and_read_only() {
    let (listener, port, url) = view::bind(0).await.unwrap();
    assert_eq!(url, format!("http://127.0.0.1:{port}/"));
    let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
    let route = |path: String| {
        std::future::ready(if path == "/" {
            view::Page::html("<p>page</p>")
        } else {
            view::Page::not_found()
        })
    };
    let server = view::serve(listener, route, async {
        let _ = stopped.await;
    });
    let client = async {
        let http = systemiragian::account::http_client().unwrap();
        let got = http.get(&url).send().await.unwrap();
        assert_eq!(got.status().as_u16(), 200);
        assert_eq!(got.headers()["cache-control"], "no-store");
        assert_eq!(got.text().await.unwrap(), "<p>page</p>");
        let posted = http.post(&url).send().await.unwrap();
        assert_eq!(posted.status().as_u16(), 405);
        let foreign = http.get(&url).header("host", "example.com");
        assert_eq!(foreign.send().await.unwrap().status().as_u16(), 403);
        let missing = http.get(format!("{url}nope")).send().await.unwrap();
        assert_eq!(missing.status().as_u16(), 404);
        stop.send(()).unwrap();
    };
    tokio::join!(server, client);
}

#[test]
fn ver_96_report_feedback_sends_one_redacted_sentence_with_the_account_sign_in() {
    let mock = Mock::start(|_, _, _| ok(json!({})));
    let dir = tempfile::tempdir().unwrap();
    let url = format!("{}/feedback", mock.base);
    let envs = [(FEEDBACK_URL_ENV, url.as_str())];

    let (is_error, text) = mcp(
        dir.path(),
        "report_feedback",
        json!({"sentence": "it broke"}),
        &envs,
    );
    assert!(is_error && text.starts_with("Not sent: "), "{text}");
    assert!(text.contains("not signed in"), "{text}");

    let login = [
        "auth",
        "login",
        "--with-token",
        "--host",
        mock.base.as_str(),
    ];
    let (code, out) = run(dir.path(), &login, "account-token-one\n", &[]);
    assert_eq!(code, 0, "{out}");
    let sentence = "my password is correcthorse and account-token-one leaked";
    let (code, out) = run(dir.path(), &["feedback", sentence], "", &envs);
    let sent = mock
        .requests()
        .into_iter()
        .find(|r| r.path == "/feedback")
        .unwrap_or_else(|| panic!("{code}: {out}"));
    let body: Value = serde_json::from_str(&sent.body).unwrap();
    assert_eq!(
        body,
        json!({"sentence": "my password is [redacted] and [redacted] leaked"})
    );
    assert_eq!(
        sent.authorization.as_deref(),
        Some("Bearer account-token-one")
    );

    let (code, out) = run(dir.path(), &["feedback", "a", "b"], "", &envs);
    assert_eq!(code, 2, "{out}");
    let (code, out) = run(dir.path(), &["feedback", "--token"], "", &envs);
    assert_eq!(code, 2, "{out}");
    assert!(!out.contains("--token"), "{out}");
}

#[test]
fn ver_96_prefixes_headers_url_credentials_and_encodings_are_replaced() {
    // Joined here so that no scanner takes a made-up fixture for a real key.
    let made = |prefix: &str| format!("{prefix}MadeUp0Fixture000000");
    let mut cases: Vec<(String, String)> = [
        "se_live_",
        "atk_",
        "atb_",
        "ato_",
        "atc_",
        "ghp_",
        "gho_",
        "github_pat_",
        "glpat-",
        "sk-",
    ]
    .iter()
    .map(|p| (format!("key {} was refused", made(p)), made(p)))
    .collect();
    for (sentence, secret) in [
        ("sent Bearer abc123def456 and got 401", "abc123def456"),
        ("header Authorization: token zzzz9999yyyy", "zzzz9999yyyy"),
        (
            "clone https://bob:hunter2pw@git.example/x.git failed",
            "hunter2pw",
        ),
        ("ssh bob:hunter2pw@host.example failed", "hunter2pw"),
        (
            "GET /r?access_token=plainwordvalue&x=1 failed",
            "plainwordvalue",
        ),
        ("ticket 7f3a9c1e2b was refused", "7f3a9c1e2b"),
        (
            "desk qX7vB2nM9kL4pR8tW3yZ6cF1 refused",
            "qX7vB2nM9kL4pR8tW3yZ6cF1",
        ),
        (
            "key se%5Flive%5FMadeUp0Fixture000000 was refused",
            "MadeUp0Fixture000000",
        ),
        (
            "key se\\u005flive\\u005fMadeUp0Fixture000000 was refused",
            "MadeUp0Fixture000000",
        ),
        ("sent Bearer%20abc123def456 and got 401", "abc123def456"),
        (
            "url https%253A%252F%252Fbob%253Ahunter2pw%2540git.example failed",
            "hunter2pw",
        ),
    ] {
        cases.push((sentence.to_owned(), secret.to_owned()));
    }
    for (sentence, secret) in cases {
        let got = redact_sentence(&sentence, &[]);
        assert!(
            !got.contains(&secret) && got.contains("[redacted]"),
            "{sentence} -> {got}"
        );
    }
}

#[test]
fn ver_96_labelled_secrets_are_replaced_and_ordinary_words_are_kept() {
    for (input, want) in [
        ("password: hunterhunter", "password: [redacted]"),
        (
            "password=\"correct horse battery\"",
            "password=\"[redacted]\"",
        ),
        (
            "{\"password\": \"ab\\\"cdefgh\"}",
            "{\"password\": \"[redacted]\"}",
        ),
        (
            "user:hunter2pw@10.0.0.5 refused",
            "[redacted]@10.0.0.5 refused",
        ),
        (
            "redis://bob:p@ss#word@db.example failed",
            "redis://[redacted]@db.example failed",
        ),
        (
            "note=password+is+correcthorse",
            "note=password+is+[redacted]",
        ),
    ] {
        assert_eq!(redact_sentence(input, &[]), want, "{input}");
    }
    for plain in [
        "Bearer authentication fails at https://example.com:8443/a?b=1 for INK-R131 in src/cli.ts:42, rev 40b9973b, 100% of runs\\n.",
        "parse_test_results, the generator_config and response_test_helper return nothing",
    ] {
        assert_eq!(redact_sentence(plain, &[]), plain);
    }
}

#[test]
fn ver_96_redaction_of_the_longest_hostile_input_stays_fast() {
    for unit in [
        "//a:",
        "(a:",
        "eyJ",
        "key:",
        "key=\"",
        "password: ",
        "Bearer+",
        "%2525",
        "\\\\",
    ] {
        let input: String = unit.chars().cycle().take(INPUT_LIMIT).collect();
        let start = std::time::Instant::now();
        redact_sentence(&input, &[]);
        let took = start.elapsed();
        println!("{unit:?} {took:?}");
        assert!(took.as_secs() < 30, "{unit:?} took {took:?}");
    }
}

#[tokio::test]
async fn ink_r104_an_oversized_tool_response_is_paged_over_mcp_without_running_the_tool_again() {
    let big = json!({ "rows": "é\"\\\n漢 row;".repeat(50_000) });
    let body = big.clone();
    let mock = Mock::start(move |_, _, _| ok(body.clone()));
    let dir = stamped(&mock.base);
    let mut child = tokio::process::Command::new(BIN)
        .arg("mcp")
        .current_dir(dir.path())
        .env_clear()
        .envs(std::env::var("SYSTEMROOT").map(|v| ("SYSTEMROOT", v)))
        .env("PATH", std::env::var("PATH").unwrap_or_default())
        .env("HOME", dir.path())
        .env("SYSTEMIRAGIAN_KEYCHAIN", "file")
        .env("SYSTEMIRAGIAN_CONFIG_DIR", dir.path().join("cfg"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    let mut output = BufReader::new(child.stdout.take().unwrap());
    let mut cursor: Option<String> = None;
    let (mut all, mut pages) = (String::new(), 0);
    loop {
        let mut args = json!({"desk": "sysmledge", "tool": "gql", "argsJson": "{}"});
        if let Some(c) = &cursor {
            args["cursor"] = c.clone().into();
        }
        let call = json!({"jsonrpc": "2.0", "id": pages, "method": "tools/call",
            "params": {"name": "desk_call", "arguments": args}});
        input
            .write_all(format!("{call}\n").as_bytes())
            .await
            .unwrap();
        let mut line = String::new();
        output.read_line(&mut line).await.unwrap();
        assert!(line.len() <= 262_144, "{}", line.len());
        let reply: Value = serde_json::from_str(&line).unwrap();
        let content = &reply["result"]["content"];
        all.push_str(content[0]["text"].as_str().unwrap());
        pages += 1;
        let about: Value = serde_json::from_str(content[1]["text"].as_str().unwrap()).unwrap();
        match about["nextCursor"].as_str() {
            Some(next) => cursor = Some(next.to_owned()),
            None => {
                assert_eq!(about["complete"], true);
                break;
            }
        }
    }
    assert!(pages >= 3, "{pages}");
    assert_eq!(serde_json::from_str::<Value>(&all).unwrap(), big);
    assert_eq!(mock.tool_calls().len(), 1);
}

/// The view's dependencies over a mock SysMLEdge desk, which no real face models yet.
struct MockView(std::path::PathBuf, std::path::PathBuf, MockDesk);

impl ViewDeps for MockView {
    fn fs_for(&self, _root: &str) -> Box<dyn ClientFs> {
        Box::new(RepoFs {
            root: self.0.clone(),
        })
    }
    fn desks(&self) -> Result<Vec<LinkedDesk>, Error> {
        Ok(vec![LinkedDesk {
            desk: "sysmledge".to_owned(),
            adapter: "sysmledge".to_owned(),
            project_id: Some("p1".to_owned()),
        }])
    }
    async fn desk_call(
        &self,
        _: &str,
        _: &str,
        _: serde_json::Map<String, Value>,
    ) -> Result<Value, Error> {
        unreachable!("a MemNet view calls no desk tool")
    }
    fn config_dir(&self) -> &Path {
        &self.1
    }
    async fn memnet(&self, _: &str) -> Result<Box<dyn DeskAdapter>, Error> {
        Ok(Box::new(self.2.clone()))
    }
    fn secrets(&self) -> Result<Vec<String>, Error> {
        Ok(Vec::new())
    }
}

#[tokio::test]
async fn ink_r108_a_memnet_view_reads_only_the_users_own_graph() {
    let repo = stamped("http://127.0.0.1:1/");
    let config = tempfile::tempdir().unwrap();
    std::fs::write(
        config.path().join("config.json"),
        json!({ "memnetGraphId": GRAPH_ID }).to_string(),
    )
    .unwrap();
    let view = MockView(
        repo.path().to_owned(),
        config.path().to_owned(),
        MockDesk::new("sysmledge"),
    );
    let input = GraphViewInput {
        source: Some("memnet".to_owned()),
        memnet_session: Some("desk-session".to_owned()),
        ..Default::default()
    };
    view.2.serve_graph("someone-elses-graph");
    let refused = build_graph_view(&input, &view).await.unwrap_err();
    assert_eq!(refused.refusal_code(), Some(RefusalCode::MemnetUnavailable));
    assert!(view.2.take().is_empty());

    view.2.serve_graph(GRAPH_ID);
    build_graph_view(&input, &view).await.unwrap_err();
    assert!(!view.2.take().is_empty(), "the user's own graph is read");
}
