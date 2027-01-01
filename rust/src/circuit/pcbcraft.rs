//! INK-R87, INK-R88, INK-R95, INK-R96: drives the user's local pcbcraft-cli. Every start is an argument list with no
//! shell. Reads use `mcp --read-only`; only the desk-gated update opens an editable session.

use std::path::{Path, PathBuf};
use std::time::Duration;

use regex::Regex;
use serde_json::{json, Value};

use crate::child::{self, StdioMcp};
use crate::errors::{Error, Refusal, RefusalCode};
use crate::js;
use crate::rename::Env;

pub const CALL_TIMEOUT: Duration = Duration::from_secs(180);
/// INK-R88
const TESTED: &str = "pcbcraft-cli 0.4.0";

pub struct Reply {
    pub is_error: bool,
    /// The structured reply, or the JSON of the first text part.
    pub body: Value,
    /// The first image part, base64.
    pub image: Option<String>,
}

impl Reply {
    /// The PCBCraft error code of a failed call; its message may hold local paths and is not repeated (INK-R91).
    pub fn error_code(&self) -> String {
        let nested = js::get(js::get(&self.body, "error"), "code");
        let code = if nested.is_null() {
            js::get(&self.body, "code")
        } else {
            nested
        };
        let code = js::string(code);
        let shaped = Regex::new(r"^[a-z_]{1,48}$").is_ok_and(|re| re.is_match(&code));
        if shaped {
            code
        } else {
            "error".to_owned()
        }
    }
}

/// PCBCRAFT_CLI, then PATH, then the usual install places of each platform. Nothing is tied to one machine.
fn find(env: &Env) -> Option<PathBuf> {
    if let Some(set) = env.get("PCBCRAFT_CLI").filter(|v| !v.is_empty()) {
        let path = PathBuf::from(set);
        return child::executable(&path).then_some(path);
    }
    let home = env
        .get("HOME")
        .or_else(|| env.get("USERPROFILE"))
        .filter(|v| !v.is_empty())
        .map(PathBuf::from);
    let in_home = |dir: &str| home.as_ref().map(|h| h.join(dir));
    let places: Vec<PathBuf> = if cfg!(windows) {
        ["LOCALAPPDATA", "ProgramFiles"]
            .iter()
            .filter_map(|k| env.get(*k).filter(|v| !v.is_empty()))
            .map(|d| Path::new(d).join("PCBCraft"))
            .collect()
    } else if cfg!(target_os = "macos") {
        vec![
            "/Applications/PCBCraft.app/Contents/MacOS".into(),
            "/usr/local/bin".into(),
            "/opt/homebrew/bin".into(),
        ]
        .into_iter()
        .chain(in_home("Applications/PCBCraft.app/Contents/MacOS"))
        .collect()
    } else {
        in_home(".local/bin")
            .into_iter()
            .chain(["/usr/local/bin".into(), "/opt/pcbcraft".into()])
            .collect()
    };
    let name = if cfg!(windows) {
        "pcbcraft-cli.exe"
    } else {
        "pcbcraft-cli"
    };
    child::find(env, name, &places)
}

pub struct Cli {
    pub program: PathBuf,
    pub version: String,
}

impl Cli {
    /// Runs one CLI subcommand and gives its exit code and output.
    pub async fn run(&self, args: &[&str]) -> (i64, String) {
        child::run_cli(&self.program, args, CALL_TIMEOUT).await
    }

    /// INK-R88: finds the CLI and checks its exact --version output before anything else runs.
    pub async fn tested(env: &Env) -> Result<Cli, Error> {
        let program = find(env).ok_or_else(|| {
            Error::from(Refusal::new(
                RefusalCode::PcbcraftNotFound,
                format!("no pcbcraft-cli was found; install a tested PCBCraft version ({TESTED}) from https://github.com/tangency-labs/pcbcraft, or point PCBCRAFT_CLI at it"),
            ))
        })?;
        let (code, out) = child::run_cli(&program, &["--version"], CALL_TIMEOUT).await;
        let version = out.trim().to_owned();
        if code != 0 || version != TESTED {
            return Err(Refusal::new(
                RefusalCode::UnpinnedPcbcraft,
                format!("the installed pcbcraft-cli is not a tested version; install {TESTED}"),
            )
            .into());
        }
        Ok(Cli { program, version })
    }

    /// One headless `pcbcraft-cli mcp` process on the saved project.
    pub async fn open(&self, project: &Path, read_only: bool) -> Result<Session, Error> {
        let mut args = vec!["mcp".to_owned()];
        if read_only {
            args.push("--read-only".to_owned());
        }
        args.push("--project".to_owned());
        args.push(project.to_string_lossy().into_owned());
        let mcp = StdioMcp::start(&self.program, &args, CALL_TIMEOUT)
            .await
            .map_err(|_| {
                Error::from(Refusal::new(
                    RefusalCode::PcbcraftFailed,
                    "pcbcraft-cli could not open the project",
                ))
            })?;
        Ok(Session { mcp })
    }
}

pub struct Session {
    mcp: StdioMcp,
}

fn parse(result: &Value) -> Reply {
    let (text, image) = child::parts(result);
    let mut body = js::get(result, "structuredContent").clone();
    if body.is_null() {
        body = text
            .and_then(|t| serde_json::from_str(t).ok())
            .unwrap_or_else(|| json!({}));
    }
    Reply {
        is_error: js::get(result, "isError") == true,
        body,
        image: image.map(str::to_owned),
    }
}

impl Session {
    pub async fn execute(&mut self, command: &str, params: Value) -> Reply {
        let arguments = json!({ "command": command, "params": params, "inspect": false });
        match self.mcp.call_tool("execute", arguments, CALL_TIMEOUT).await {
            Ok(result) => parse(&result),
            Err(_) => Reply {
                is_error: true,
                body: json!({ "code": "call_failed" }),
                image: None,
            },
        }
    }

    /// False once the process has ended (INK-R95: an ended session makes a preview stale).
    pub fn alive(&mut self) -> bool {
        self.mcp.alive()
    }

    pub async fn close(&mut self) {
        self.mcp.close().await;
    }
}
