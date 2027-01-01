//! The built binary: commands, exit codes, the stdout/stderr split and the MCP stdio server.

mod common;

use std::io::Write as _;
use std::path::Path;
use std::process::{Command, Stdio};

use common::*;
use serde_json::{json, Value};

const BIN: &str = env!("CARGO_BIN_EXE_systemiragian");
const KEY: &str = "desk-key-good-0001";

struct Out {
    code: i32,
    stdout: String,
    stderr: String,
}

/// Runs one program with a clean environment: file secret store, its own config directory, and `path` as PATH.
fn run_as(program: &Path, cwd: &Path, path: &str, args: &[&str], stdin: &str) -> Out {
    let mut child = Command::new(program)
        .args(args)
        .current_dir(cwd)
        .env_clear()
        .envs(std::env::var("SYSTEMROOT").map(|v| ("SYSTEMROOT", v)))
        .env("PATH", path)
        .env("HOME", cwd)
        .env("SYSTEMIRAGIAN_KEYCHAIN", "file")
        .env("SYSTEMIRAGIAN_CONFIG_DIR", cwd.join("cfg"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    // A command that reads no stdin may already have exited.
    let _ = child.stdin.take().unwrap().write_all(stdin.as_bytes());
    let out = child.wait_with_output().unwrap();
    Out {
        code: out.status.code().unwrap(),
        stdout: String::from_utf8(out.stdout).unwrap(),
        stderr: String::from_utf8(out.stderr).unwrap(),
    }
}

fn run(cwd: &Path, args: &[&str], stdin: &str) -> Out {
    let path = std::env::var("PATH").unwrap_or_default();
    run_as(Path::new(BIN), cwd, &path, args, stdin)
}

fn error_code(o: &Out) -> String {
    let body: Value = serde_json::from_str(&o.stdout).unwrap_or_else(|_| panic!("{}", o.stdout));
    body["code"].as_str().unwrap_or_default().to_owned()
}

fn login(cwd: &Path, desk: &str, adapter: &str, face: &str) {
    let args = [
        "auth",
        "login",
        "--with-token",
        "--desk",
        desk,
        "--adapter",
        adapter,
        "--face",
        face,
        "--project",
        "proj1",
    ];
    let o = run(cwd, &args, KEY);
    assert_eq!(o.code, 0, "{}{}", o.stdout, o.stderr);
    assert!(!o.stdout.contains(KEY) && !o.stderr.contains(KEY));
}

#[test]
fn help_usage_and_refusals_have_the_node_exit_codes_and_streams() {
    let dir = tempfile::tempdir().unwrap();
    let help = run(dir.path(), &["--help"], "");
    assert_eq!((help.code, help.stderr.as_str()), (0, ""));
    assert!(help.stdout.contains("systemiragian"));
    for args in [&["-h"][..], &["help"]] {
        assert_eq!(run(dir.path(), args, "").stdout, help.stdout);
    }
    // The Node release has no --version: a flag with no value is a usage error.
    let version = run(dir.path(), &["--version"], "");
    assert_eq!((version.code, error_code(&version).as_str()), (2, "usage"));
    let none = run(dir.path(), &["nonsense"], "");
    assert_eq!(none.code, 2, "{}{}", none.stdout, none.stderr);
}

#[cfg(unix)]
#[test]
fn schematic_digest_is_not_ported_and_never_starts_node() {
    use std::os::unix::fs::PermissionsExt as _;
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("bin");
    std::fs::create_dir(&bin).unwrap();
    let marker = dir.path().join("node-ran");
    let node = bin.join("node");
    std::fs::write(&node, format!("#!/bin/sh\n: > '{}'\n", marker.display())).unwrap();
    std::fs::set_permissions(&node, std::fs::Permissions::from_mode(0o755)).unwrap();
    let path = bin.to_str().unwrap();

    let o = run_as(
        Path::new(BIN),
        dir.path(),
        path,
        &["schematic", "digest", "x.sch", "--doc", "d"],
        "",
    );
    assert_eq!(
        (o.code, error_code(&o).as_str()),
        (1, "notYetPorted"),
        "{}",
        o.stderr
    );
    let call = json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": {"name": "schematic_digest", "arguments": {"file": "x.sch", "doc": "d"}}});
    let m = run_as(
        Path::new(BIN),
        dir.path(),
        path,
        &["mcp"],
        &format!("{call}\n"),
    );
    assert!(m.stdout.contains("notYetPorted"), "{}", m.stdout);
    assert!(!marker.exists());
}

#[cfg(unix)]
#[test]
fn the_inkmiragian_name_still_works_and_says_so_on_stderr() {
    let dir = tempfile::tempdir().unwrap();
    let alias = dir.path().join("inkmiragian");
    std::os::unix::fs::symlink(BIN, &alias).unwrap();
    let o = run_as(&alias, dir.path(), "", &["--help"], "");
    assert_eq!(o.code, 0);
    assert!(o.stderr.contains("inkmiragian"), "{}", o.stderr);
    assert_eq!(o.stdout, run(dir.path(), &["--help"], "").stdout);
}

#[test]
fn desk_commands_pull_to_a_branch_and_verify_offline() {
    let mock = Mock::start(sysmledge_tool);
    let root = tempfile::tempdir().unwrap();
    let repo = repo(root.path());
    // The config directory sits inside the run directory; keep it out of the tree.
    std::fs::write(repo.join(".git/info/exclude"), "cfg/\n.sysmledge/\n").unwrap();
    login(&repo, "legacy", "sysmledge", &mock.base);
    login(&repo, "parts", "datumleaf", &format!("{}/mcp", mock.base));

    let list = run(&repo, &["desk", "list"], "");
    assert_eq!(list.code, 0);
    assert!(list.stdout.contains("\"legacy\"") && !list.stdout.contains(KEY));

    let status = run(
        &repo,
        &["desk", "status", "legacy", "models/Root.sysml"],
        "",
    );
    assert_eq!(status.code, 1, "{}", status.stdout);
    for op in ["status", "diff", "pull"] {
        let o = run(&repo, &["desk", op, "parts", "models/Root.sysml"], "");
        assert_eq!(
            (o.code, error_code(&o).as_str()),
            (1, "datumleafExportUnavailable"),
            "{op}"
        );
    }

    let main = git(&repo, &["rev-parse", "main"]);
    let dry = run(&repo, &["desk", "pull", "legacy", "--all", "--dry-run"], "");
    assert_eq!(dry.code, 0, "{}", dry.stdout);
    assert_eq!(git(&repo, &["branch", "--list", "desk-pull/*"]), "");
    let pulled = run(&repo, &["desk", "pull", "legacy", "--all", "--no-pr"], "");
    assert_eq!(pulled.code, 0, "{}{}", pulled.stdout, pulled.stderr);
    assert_eq!(
        git(&repo, &["branch", "--show-current"]),
        "desk-pull/rev0123abc"
    );
    assert_eq!(git(&repo, &["rev-parse", "main"]), main);

    let requests = mock.requests().len();
    let verify = run(&repo, &["stamp", "verify"], "");
    assert_eq!(verify.code, 0, "{}", verify.stdout);
    assert_eq!(
        mock.requests().len(),
        requests,
        "stamp verify uses no network"
    );
}

#[test]
fn mcp_stdio_initializes_lists_and_calls_tools() {
    let mock = Mock::start(|_, _, r| ok(json!({"echo": r.authorization})));
    let dir = tempfile::tempdir().unwrap();
    login(dir.path(), "legacy", "sysmledge", &mock.base);
    let call = |id: u32, name: &str, arguments: Value| {
        json!({"jsonrpc": "2.0", "id": id, "method": "tools/call",
            "params": {"name": name, "arguments": arguments}})
    };
    let input: String = [
        json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
            "protocolVersion": "2025-06-18", "capabilities": {},
            "clientInfo": {"name": "t", "version": "1"}}}),
        json!({"jsonrpc": "2.0", "method": "notifications/initialized"}),
        json!({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}),
        call(3, "desks_list", json!({})),
        call(4, "desk_call", json!({"desk": "legacy", "tool": "guide"})),
        call(
            5,
            "desk_call",
            json!({"desk": "legacy", "tool": "saveDesk"}),
        ),
        call(6, "desk_call", json!({"desk": 7})),
        json!({"jsonrpc": "2.0", "id": 7, "method": "no/such"}),
    ]
    .iter()
    .map(|m| format!("{m}\n"))
    .collect();
    let o = run(dir.path(), &["mcp"], &input);
    assert_eq!(o.code, 0, "{}", o.stderr);
    assert!(!o.stdout.contains(KEY) && !o.stderr.contains(KEY));
    let replies: Vec<Value> = o
        .stdout
        .lines()
        .map(|l| serde_json::from_str(l).expect("stdout carries only JSON-RPC"))
        .collect();
    assert_eq!(replies.len(), 7, "the notification gets no reply");
    assert_eq!(replies[0]["result"]["protocolVersion"], "2025-06-18");
    assert_eq!(replies[0]["result"]["serverInfo"]["version"], "0.6.0");

    let tools = replies[1]["result"]["tools"].as_array().unwrap();
    let names: Vec<&str> = tools.iter().map(|t| t["name"].as_str().unwrap()).collect();
    assert_eq!(
        names,
        [
            "desks_list",
            "desk_status",
            "desk_diff",
            "desk_pull",
            "stamp_verify",
            "desk_call",
            "schematic_digest",
            "mechanism_digest",
            "circuit_digest",
            "graph_view",
            "report_feedback",
        ]
    );
    for t in tools {
        let schema = t["inputSchema"].to_string();
        for absent in ["servePort", "memnetEndpoint", "\"token\"", "\"key\""] {
            assert!(!schema.contains(absent), "{}: {absent}", t["name"]);
        }
        assert!(t["annotations"].is_object(), "{}", t["name"]);
    }
    let text = |i: usize| replies[i]["result"]["content"][0]["text"].as_str().unwrap();
    assert!(text(2).contains("legacy"));
    assert!(text(3).contains("[redacted]"), "{}", text(3));
    assert_eq!(replies[4]["result"]["isError"], true);
    assert!(text(4).contains("notReadOnly"), "{}", text(4));
    assert_eq!(replies[5]["result"]["isError"], true);
    assert_eq!(replies[6]["error"]["code"], -32601);
}

#[test]
fn stamp_verify_never_reads_outside_the_repo() {
    let dir = tempfile::tempdir().unwrap();
    let repo = dir.path().join("repo");
    std::fs::create_dir_all(repo.join("sysml-models")).unwrap();
    let outside = dir.path().join("outside.txt");
    std::fs::write(&outside, "private\n").unwrap();
    let call = json!({"jsonrpc": "2.0", "id": 1, "method": "tools/call",
        "params": {"name": "stamp_verify", "arguments": {}}});
    for path in [outside.to_str().unwrap(), "../outside.txt"] {
        let stamp = format!("projectId: p\nrev: r\nfile: {path} {}\n", "0".repeat(64));
        std::fs::write(repo.join("sysml-models/.desk-rev"), stamp).unwrap();
        let cli = run(&repo, &["stamp", "verify"], "");
        assert_eq!(
            (cli.code, error_code(&cli).as_str()),
            (2, "usage"),
            "{path}"
        );
        let mcp = run(&repo, &["mcp"], &format!("{call}\n"));
        for out in [cli.stdout, mcp.stdout] {
            assert!(out.contains("usage") && !out.contains("DRIFT"), "{out}");
        }
    }
}
