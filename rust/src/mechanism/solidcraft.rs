//! INK-R78, INK-R79: finds the user's solidcraft-cli, checks its version and reads the saved document through its
//! headless MCP server, and reads the format tag of a CAD file.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::{json, Value};

use crate::child::{self, StdioMcp};
use crate::errors::{Error, Refusal, RefusalCode};
use crate::rename::Env;
use crate::zip;

/// Tested releases only; the lists change with a tested systemiragian release.
const TESTED_CLI: &[&str] = &["0.77.0"];
const TESTED_FORMATS: &[&str] = &["solidcraft/107"];
const CALL_TIMEOUT: Duration = Duration::from_secs(600);
const MAX_INFLATED: usize = 256 * 1024 * 1024;

fn refuse(code: RefusalCode, message: impl Into<String>) -> Error {
    Refusal::new(code, message).into()
}

fn failed(message: impl Into<String>) -> Error {
    refuse(RefusalCode::SolidcraftFailed, message)
}

fn one_line(text: &str) -> String {
    let flat: String = text
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    flat.trim().chars().take(300).collect()
}

fn places(env: &Env) -> Vec<PathBuf> {
    let var = |k: &str| env.get(k).filter(|v| !v.is_empty()).map(PathBuf::from);
    let home = var("HOME").or_else(|| var("USERPROFILE"));
    let mut out = Vec::new();
    if cfg!(windows) {
        out.extend(
            ["ProgramFiles", "ProgramFiles(x86)"]
                .iter()
                .filter_map(|k| var(k))
                .map(|d| d.join("SolidCraft")),
        );
        out.extend(var("LOCALAPPDATA").map(|d| d.join("Programs").join("SolidCraft")));
    } else if cfg!(target_os = "macos") {
        out.push("/Applications/SolidCraft.app/Contents/MacOS".into());
        out.extend(home.map(|h| h.join("Applications/SolidCraft.app/Contents/MacOS")));
        out.extend(["/usr/local/bin".into(), "/opt/homebrew/bin".into()]);
    } else {
        out.extend([
            "/usr/local/bin".into(),
            "/usr/bin".into(),
            "/opt/solidcraft".into(),
        ]);
        out.extend(home.map(|h| h.join(".local/bin")));
    }
    out
}

pub fn find(env: &Env) -> Result<PathBuf, Error> {
    let not_found = |m: &str| refuse(RefusalCode::SolidcraftNotFound, m);
    if let Some(set) = env.get("SOLIDCRAFT_CLI").filter(|v| !v.is_empty()) {
        let path = PathBuf::from(set);
        return if child::executable(&path) {
            Ok(path)
        } else {
            Err(not_found("SOLIDCRAFT_CLI does not name a runnable file"))
        };
    }
    let name = if cfg!(windows) {
        "solidcraft-cli.exe"
    } else {
        "solidcraft-cli"
    };
    child::find(env, name, &places(env)).ok_or_else(|| {
        not_found(
            "solidcraft-cli was not found; install SolidCraft or set SOLIDCRAFT_CLI to its path",
        )
    })
}

pub struct Session {
    mcp: StdioMcp,
}

/// One headless server on the saved file; it may write only under `writable`.
pub async fn open(program: &Path, file: &Path, writable: Option<&Path>) -> Result<Session, Error> {
    let text = |p: &Path| p.to_string_lossy().into_owned();
    let mut args = vec![
        "mcp".to_owned(),
        "--headless".to_owned(),
        "--in".to_owned(),
        text(file),
    ];
    if let Some(dir) = writable {
        args.extend(["--allow-path".to_owned(), text(dir)]);
    }
    let mut mcp = StdioMcp::start(program, &args, Duration::from_secs(60))
        .await
        .map_err(|e| failed(format!("SolidCraft did not start: {}", one_line(&e))))?;
    let version = mcp.server_version.clone();
    if !TESTED_CLI.contains(&version.as_str()) {
        mcp.close().await;
        let shown = Some(one_line(&version)).filter(|v| !v.is_empty());
        return Err(refuse(
            RefusalCode::UnpinnedSolidcraft,
            format!(
                "SolidCraft {} is not a tested version (tested: {})",
                shown.as_deref().unwrap_or("(no version)"),
                TESTED_CLI.join(", ")
            ),
        ));
    }
    Ok(Session { mcp })
}

impl Session {
    pub fn version(&self) -> &str {
        &self.mcp.server_version
    }

    pub async fn execute(&mut self, command: &str, params: Value) -> Result<Value, Error> {
        let reply = self
            .mcp
            .call_tool(
                "execute",
                json!({ "command": command, "params": params }),
                CALL_TIMEOUT,
            )
            .await
            .map_err(|e| failed(format!("SolidCraft {command} failed: {}", one_line(&e))))?;
        let text = child::parts(&reply).0.unwrap_or_default();
        if reply["isError"] == true {
            return Err(failed(format!(
                "SolidCraft {command} failed: {}",
                one_line(text)
            )));
        }
        let parsed: Value = serde_json::from_str(text)
            .map_err(|_| failed(format!("SolidCraft {command} returned no JSON")))?;
        if !parsed.is_object() {
            return Err(failed(format!("SolidCraft {command} returned no object")));
        }
        Ok(parsed)
    }

    pub async fn close(&mut self) {
        self.mcp.close().await;
    }
}

/// INK-R79: the format tag of a CAD file, refused unless tested.
pub fn tested_format(bytes: &[u8]) -> Result<String, Error> {
    let unknown = |m: &str| refuse(RefusalCode::UnknownFormatVersion, m);
    let unreadable = || unknown("the file is not a readable SolidCraft document");
    let inflated;
    let json = if bytes.starts_with(&[0x50, 0x4b, 0x03, 0x04]) {
        let entries = zip::entries(bytes).ok_or_else(unreadable)?;
        let document = entries
            .iter()
            .find(|e| e.name == "document.json")
            .ok_or_else(|| unknown("the file has no readable document.json"))?;
        inflated = zip::content(bytes, document, MAX_INFLATED).ok_or_else(unreadable)?;
        &inflated[..]
    } else {
        bytes
    };
    let doc: Value = serde_json::from_slice(json).map_err(|_| unreadable())?;
    let format = doc["format"]
        .as_str()
        .filter(|f| (1..=64).contains(&f.len()) && f.bytes().all(|b| (0x21..=0x7e).contains(&b)))
        .ok_or_else(|| unknown("the file carries no SolidCraft format tag"))?;
    if !TESTED_FORMATS.contains(&format) {
        return Err(unknown(&format!(
            "{format} is not a tested SolidCraft format (tested: {})",
            TESTED_FORMATS.join(", ")
        )));
    }
    Ok(format.to_owned())
}
