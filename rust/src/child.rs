//! Drives the user's own SolidCraft and PCBCraft command lines. Every start is an argument list with no shell, every
//! wait is bounded, output is capped at 64 MB and a child that runs over either limit is killed.

use crate::config::GATEWAY_TOKEN_ENV;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};

use crate::rename::Env;
use crate::version::VERSION;

const MAX_OUTPUT: usize = 64 * 1024 * 1024;
/// What a child server inherits, as the Node release's MCP client does.
#[cfg(windows)]
const INHERITED: &[&str] = &[
    "APPDATA",
    "HOMEDRIVE",
    "HOMEPATH",
    "LOCALAPPDATA",
    "PATH",
    "PROCESSOR_ARCHITECTURE",
    "SYSTEMDRIVE",
    "SYSTEMROOT",
    "TEMP",
    "USERNAME",
    "USERPROFILE",
    "PROGRAMFILES",
];
#[cfg(not(windows))]
const INHERITED: &[&str] = &["HOME", "LOGNAME", "PATH", "SHELL", "TERM", "USER"];

pub fn executable(path: &Path) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return false;
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.is_file() && meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        meta.is_file()
    }
}

/// The first runnable `name` in the directories of PATH, then in `places`.
pub fn find(env: &Env, name: &str, places: &[PathBuf]) -> Option<PathBuf> {
    let path = env.get("PATH").or_else(|| env.get("Path"));
    path.map(|p| std::env::split_paths(p).collect::<Vec<_>>())
        .unwrap_or_default()
        .into_iter()
        .filter(|d| !d.as_os_str().is_empty())
        .chain(places.iter().cloned())
        .map(|d| d.join(name))
        .find(|p| executable(p))
}

/// Runs one subcommand and gives its exit code and output; -1 when it did not run to the end.
pub async fn run_cli(program: &Path, args: &[&str], limit: Duration) -> (i64, String) {
    let failed = (-1, String::new());
    let spawned = Command::new(program)
        .args(args)
        .env_remove(GATEWAY_TOKEN_ENV)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn();
    let Ok(mut child) = spawned else {
        return failed;
    };
    let Some(stdout) = child.stdout.take() else {
        return failed;
    };
    let done = tokio::time::timeout(limit, async {
        let mut out = Vec::new();
        stdout
            .take(MAX_OUTPUT as u64 + 1)
            .read_to_end(&mut out)
            .await
            .ok()?;
        if out.len() > MAX_OUTPUT {
            return None;
        }
        let status = child.wait().await.ok()?;
        Some((status.code().map_or(-1, i64::from), out))
    })
    .await;
    match done {
        Ok(Some((code, out))) => (code, String::from_utf8_lossy(&out).into_owned()),
        _ => {
            let _ = child.kill().await;
            failed
        }
    }
}

/// One headless MCP server on stdio.
pub struct StdioMcp {
    child: Child,
    stdin: Option<ChildStdin>,
    stdout: BufReader<ChildStdout>,
    next: u64,
    open: bool,
    /// `serverInfo.version` of the handshake.
    pub server_version: String,
}

impl StdioMcp {
    /// Starts the server and completes the MCP handshake. The error says why, without any local path.
    pub async fn start(program: &Path, args: &[String], limit: Duration) -> Result<Self, String> {
        let mut command = Command::new(program);
        command.args(args).env_clear();
        for name in INHERITED {
            // Exported shell functions are not passed on.
            if let Ok(value) = std::env::var(name) {
                if !value.starts_with("()") {
                    command.env(name, value);
                }
            }
        }
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(|e| e.kind().to_string())?;
        let stdin = child.stdin.take();
        let stdout = child.stdout.take().ok_or("no output pipe")?;
        let mut mcp = StdioMcp {
            child,
            stdin,
            stdout: BufReader::new(stdout),
            next: 0,
            open: true,
            server_version: String::new(),
        };
        let hello = mcp
            .request(
                "initialize",
                json!({
                    "protocolVersion": "2025-11-25",
                    "capabilities": {},
                    "clientInfo": { "name": "systemiragian", "version": VERSION },
                }),
                limit,
            )
            .await?;
        mcp.server_version = hello["serverInfo"]["version"]
            .as_str()
            .unwrap_or_default()
            .to_owned();
        mcp.write(&json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }))
            .await?;
        Ok(mcp)
    }

    async fn write(&mut self, message: &Value) -> Result<(), String> {
        let stdin = self.stdin.as_mut().ok_or("the process has ended")?;
        let line = format!("{message}\n");
        let sent = async {
            stdin.write_all(line.as_bytes()).await?;
            stdin.flush().await
        };
        sent.await.map_err(|_| "the process has ended".to_owned())
    }

    async fn line(&mut self) -> Result<Vec<u8>, String> {
        let mut line = Vec::new();
        loop {
            let buf = self
                .stdout
                .fill_buf()
                .await
                .map_err(|_| "the process has ended")?;
            if buf.is_empty() {
                return Err("the process has ended".to_owned());
            }
            let end = buf.iter().position(|b| *b == b'\n');
            let take = end.map_or(buf.len(), |i| i + 1);
            line.extend_from_slice(&buf[..take]);
            self.stdout.consume(take);
            if line.len() > MAX_OUTPUT {
                return Err("the reply is over 64 MB".to_owned());
            }
            if end.is_some() {
                return Ok(line);
            }
        }
    }

    async fn answer(&mut self, id: u64, message: Value) -> Result<Value, String> {
        self.write(&message).await?;
        loop {
            let line = self.line().await?;
            let Ok(reply) = serde_json::from_slice::<Value>(&line) else {
                continue;
            };
            if let Some(method) = reply["method"].as_str() {
                // A request from the server: ping is answered, anything else is not offered.
                if !reply["id"].is_null() {
                    let mut back = json!({ "jsonrpc": "2.0", "id": reply["id"] });
                    if method == "ping" {
                        back["result"] = json!({});
                    } else {
                        back["error"] = json!({ "code": -32601, "message": "Method not found" });
                    }
                    self.write(&back).await?;
                }
                continue;
            }
            if reply["id"].as_u64() != Some(id) {
                continue;
            }
            if let Some(error) = reply.get("error") {
                return Err(format!(
                    "MCP error {}: {}",
                    error["code"],
                    error["message"].as_str().unwrap_or_default()
                ));
            }
            return Ok(reply["result"].clone());
        }
    }

    /// One request. A run-over or broken pipe kills the process.
    pub async fn request(
        &mut self,
        method: &str,
        params: Value,
        limit: Duration,
    ) -> Result<Value, String> {
        if !self.open {
            return Err("the process has ended".to_owned());
        }
        self.next += 1;
        let id = self.next;
        let message = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
        match tokio::time::timeout(limit, self.answer(id, message)).await {
            Ok(Ok(result)) => Ok(result),
            Ok(Err(why)) if why.starts_with("MCP error") => Err(why),
            done => {
                self.open = false;
                let _ = self.child.kill().await;
                Err(match done {
                    Ok(Err(why)) => why,
                    _ => "Request timed out".to_owned(),
                })
            }
        }
    }

    pub async fn call_tool(
        &mut self,
        name: &str,
        arguments: Value,
        limit: Duration,
    ) -> Result<Value, String> {
        self.request(
            "tools/call",
            json!({ "name": name, "arguments": arguments }),
            limit,
        )
        .await
    }

    /// False once the process has ended.
    pub fn alive(&mut self) -> bool {
        self.open && matches!(self.child.try_wait(), Ok(None))
    }

    pub async fn close(&mut self) {
        self.open = false;
        drop(self.stdin.take());
        if tokio::time::timeout(Duration::from_secs(2), self.child.wait())
            .await
            .is_err()
        {
            let _ = self.child.kill().await;
        }
    }
}

/// The text of the first text part and the data of the first image part of a tool result.
pub fn parts(result: &Value) -> (Option<&str>, Option<&str>) {
    let content = result["content"].as_array();
    let first = |kind: &str, field: &str| {
        content
            .and_then(|c| c.iter().find(|p| p["type"] == kind))
            .and_then(|p| p[field].as_str())
    };
    (first("text", "text"), first("image", "data"))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::app::RepoRunner;
    use crate::core::Runner;

    #[tokio::test]
    async fn the_gateway_credential_is_not_handed_to_child_processes() {
        std::env::set_var(GATEWAY_TOKEN_ENV, "not-for-children");
        let args = ["-c", "printf %s \"${SYSTEMIRAGIAN_GATEWAY_TOKEN-unset}\""];
        let out = run_cli(Path::new("/bin/sh"), &args, Duration::from_secs(10)).await;
        assert_eq!(out, (0, "unset".to_owned()));
        let repo = RepoRunner {
            root: PathBuf::from("/"),
        };
        let owned: Vec<String> = args.iter().map(|a| (*a).to_owned()).collect();
        assert_eq!(repo.run("/bin/sh", &owned).await.unwrap(), "unset");
    }
}
