//! A loopback HTTP server that plays the online desks' MCP faces and the account service, and small repo helpers.
#![allow(dead_code)]

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::Path;
use std::process::Command;
use std::sync::{Arc, Mutex};

use base64::Engine as _;
use serde_json::{json, Value};
use systemiragian::stamp::sha256_hex;
use systemiragian::zip::{zip_store, ZipEntry};

pub const ROOT_MODEL: &[u8] = b"package Root {\n  part a;\n}\n";
pub const NEW_MODEL: &[u8] = b"package New;\n";

#[derive(Debug, Clone)]
pub struct Request {
    pub method: String,
    pub path: String,
    pub authorization: Option<String>,
    pub body: String,
}

impl Request {
    pub fn rpc(&self) -> Value {
        serde_json::from_str(&self.body).unwrap_or(Value::Null)
    }
    /// The tool name and arguments of a tools/call.
    pub fn tool_call(&self) -> Option<(String, Value)> {
        let m = self.rpc();
        (m["method"] == "tools/call").then(|| {
            (
                m["params"]["name"].as_str().unwrap_or_default().to_owned(),
                m["params"]["arguments"].clone(),
            )
        })
    }
}

pub struct Mock {
    pub base: String,
    log: Arc<Mutex<Vec<Request>>>,
}

/// A tool reply: the text of its one content item, and isError.
pub type Tool = (String, bool);

pub fn ok(v: Value) -> Tool {
    (v.to_string(), false)
}
pub fn refused(v: Value) -> Tool {
    (v.to_string(), true)
}

impl Mock {
    /// `tool` answers every tools/call that carries an accepted bearer (or none).
    pub fn start(tool: impl Fn(&str, &Value, &Request) -> Tool + Send + Sync + 'static) -> Mock {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let log = Arc::new(Mutex::new(Vec::new()));
        let (seen, tool, host) = (log.clone(), Arc::new(tool), base.clone());
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let (seen, tool, host) = (seen.clone(), tool.clone(), host.clone());
                std::thread::spawn(move || serve(stream, &seen, tool.as_ref(), &host));
            }
        });
        Mock { base, log }
    }

    pub fn requests(&self) -> Vec<Request> {
        self.log.lock().unwrap().clone()
    }

    pub fn tool_calls(&self) -> Vec<(String, Value)> {
        self.requests()
            .iter()
            .filter_map(Request::tool_call)
            .collect()
    }
}

fn serve(
    stream: TcpStream,
    log: &Mutex<Vec<Request>>,
    tool: &dyn Fn(&str, &Value, &Request) -> Tool,
    host: &str,
) {
    let mut reader = BufReader::new(stream.try_clone().unwrap());
    let mut out = stream;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).unwrap_or(0) == 0 {
            return;
        }
        let mut words = line.split_whitespace();
        let method = words.next().unwrap_or_default().to_owned();
        let path = words.next().unwrap_or_default().to_owned();
        let (mut length, mut authorization) = (0usize, None);
        loop {
            let mut header = String::new();
            if reader.read_line(&mut header).unwrap_or(0) == 0 {
                return;
            }
            let header = header.trim_end();
            if header.is_empty() {
                break;
            }
            if let Some((k, v)) = header.split_once(':') {
                match k.to_ascii_lowercase().as_str() {
                    "content-length" => length = v.trim().parse().unwrap(),
                    "authorization" => authorization = Some(v.trim().to_owned()),
                    _ => {}
                }
            }
        }
        let mut body = vec![0; length];
        if reader.read_exact(&mut body).is_err() {
            return;
        }
        let request = Request {
            method,
            path,
            authorization,
            body: String::from_utf8_lossy(&body).into_owned(),
        };
        log.lock().unwrap().push(request.clone());
        let (status, kind, reply) = answer(&request, tool, host);
        let head = format!(
            "HTTP/1.1 {status} X\r\ncontent-type: {kind}\r\ncontent-length: {}\r\nmcp-session-id: s1\r\n\r\n",
            reply.len()
        );
        if out
            .write_all(head.as_bytes())
            .and_then(|()| out.write_all(reply.as_bytes()))
            .is_err()
        {
            return;
        }
    }
}

fn answer(
    r: &Request,
    tool: &dyn Fn(&str, &Value, &Request) -> Tool,
    host: &str,
) -> (u16, &'static str, String) {
    const JSON: &str = "application/json";
    let json_ok = |v: Value| (200, JSON, v.to_string());
    match (r.method.as_str(), r.path.as_str()) {
        ("GET", "/v1/entitlements") => match r.authorization.as_deref() {
            Some("Bearer account-token-one" | "Bearer account-token-two") => json_ok(json!({
                "account": "me@example.test",
                "expiresAt": "2999-01-01T00:00:00.000Z",
                "desks": [{"desk": "acme", "faceUrl": host, "projectId": "proj1"}],
            })),
            _ => (401, JSON, "{}".to_owned()),
        },
        ("POST", "/oauth/device_authorization") => json_ok(json!({
            "device_code": "device-code", "user_code": "AB-CD",
            "verification_uri": format!("{host}/verify"), "interval": 1, "expires_in": 30,
        })),
        ("POST", "/oauth/token") => json_ok(json!({
            "access_token": "account-token-two", "refresh_token": "refresh-token-one", "expires_in": 3600,
        })),
        ("POST", "/oauth/revoke") => json_ok(json!({})),
        ("POST", path) if path.starts_with("/mcp") => {
            if r.authorization.as_deref() == Some("Bearer rejected-desk-key") {
                // A hostile reply that echoes the credential.
                return (401, JSON, "rejected rejected-desk-key".to_owned());
            }
            let m = r.rpc();
            if m.get("id").is_none() {
                return (202, JSON, String::new());
            }
            let result = match m["method"].as_str() {
                Some("initialize") => json!({
                    "protocolVersion": "2025-06-18", "capabilities": {"tools": {}},
                    "serverInfo": {"name": "mock", "version": "1"},
                }),
                Some("tools/call") => {
                    let (text, is_error) = tool(
                        m["params"]["name"].as_str().unwrap_or_default(),
                        &m["params"]["arguments"],
                        r,
                    );
                    json!({"content": [{"type": "text", "text": text}], "isError": is_error})
                }
                _ => json!({}),
            };
            let reply = json!({"jsonrpc": "2.0", "id": m["id"], "result": result});
            (
                200,
                "text/event-stream",
                format!("event: message\ndata: {reply}\n\n"),
            )
        }
        _ => (405, JSON, String::new()),
    }
}

/// The desk export: two model files, the access ticket, and entries that a pull must never apply.
pub fn export_zip() -> String {
    let entry = |name: &str, data: &[u8]| ZipEntry {
        name: name.to_owned(),
        data: data.to_vec(),
    };
    base64::engine::general_purpose::STANDARD.encode(zip_store(&[
        entry("sysml-models/models/Root.sysml", ROOT_MODEL),
        entry("sysml-models/models/New.sysml", NEW_MODEL),
        entry("sysml-models/proposals/p.sysml", b"proposal"),
        entry(".sysmledge/desk-access.json", b"{\"ticket\":\"T\"}"),
    ]))
}

/// A SysMLEdge desk holding [`export_zip`] at one revision.
pub fn sysmledge_tool(name: &str, args: &Value, _: &Request) -> Tool {
    match name {
        "rev_status" => {
            let data = match args["file"].as_str() {
                Some("models/Root.sysml") => Some(ROOT_MODEL),
                Some("models/New.sysml") => Some(NEW_MODEL),
                _ => None,
            };
            ok(json!({
                "projectId": "proj1", "rev.sha": "rev0123abc",
                "file": data.map(|d| json!({"sha256": sha256_hex(d)})),
            }))
        }
        "exportDesk" => ok(json!({"zipBase64": export_zip()})),
        _ => ok(json!({"tool": name, "args": args})),
    }
}

pub fn git(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .args(args)
        .current_dir(dir)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).trim().to_owned()
}

/// `<root>/repo` on main with one commit, pushed to the bare `<root>/remote.git`.
pub fn repo(root: &Path) -> std::path::PathBuf {
    let repo = root.join("repo");
    std::fs::create_dir(&repo).unwrap();
    git(root, &["init", "-q", "--bare", "remote.git"]);
    git(&repo, &["init", "-q", "-b", "main"]);
    git(&repo, &["config", "user.email", "t@example.test"]);
    git(&repo, &["config", "user.name", "t"]);
    git(&repo, &["remote", "add", "origin", "../remote.git"]);
    std::fs::write(repo.join("README"), "hi\n").unwrap();
    git(&repo, &["add", "README"]);
    git(&repo, &["commit", "-qm", "init"]);
    git(&repo, &["push", "-q", "-u", "origin", "main"]);
    repo
}
