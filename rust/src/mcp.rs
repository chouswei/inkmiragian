//! The stdio MCP server (INK-R02, R05 to R11, R17, R28, R38, R48, R78, R86, R101, R128): newline-delimited JSON-RPC
//! 2.0 with the wire behaviour of the Node release's server, exactly eleven tools and no listener. No tool takes or
//! returns a token or key, and there is no login, save, commit or merge tool.

use std::sync::LazyLock;

use regex::Regex;
use serde_json::{json, Map, Value};
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncWrite, AsyncWriteExt};

use crate::app::{self, Deps, DeskOp};
use crate::circuit;
use crate::core::PullOpts;
use crate::errors::{error_body, scrub, Error, Refusal, RefusalCode};
use crate::feedback;
use crate::graph_view::GraphViewInput;
use crate::mechanism;
use crate::paging::{self, Pager};
use crate::rename::NAME;
use crate::version::VERSION;
use crate::view;

/// The tool list as the Node release sends it, without the removed MemNet port and endpoint inputs (INK-R142).
static TOOLS: LazyLock<Value> = LazyLock::new(|| {
    let mut tools: Value =
        serde_json::from_str(include_str!("mcp_tools.json")).expect("the tool list");
    for tool in tools.as_array_mut().expect("the tool list") {
        // INK-R104: every tool whose answer can be long takes the cursor of its next page.
        if tool["name"] != "report_feedback" {
            tool["inputSchema"]["properties"]["cursor"] = json!({
                "type": "string",
                "maxLength": 64,
                "description": "nextCursor of a paged response; repeat the other arguments unchanged",
            });
        }
    }
    tools
});

const LATEST_PROTOCOL: &str = "2025-11-25";
const PROTOCOLS: &[&str] = &[
    LATEST_PROTOCOL,
    "2025-06-18",
    "2025-03-26",
    "2024-11-05",
    "2024-10-07",
];
/// The longest request line kept; a longer one is dropped.
const LINE_LIMIT: usize = 16 * 1024 * 1024;

/// Reads requests until the input ends. Requests are answered one at a time, in order.
pub async fn serve<R, W>(deps: &Deps, mut input: R, mut output: W) -> Result<(), Error>
where
    R: AsyncBufRead + Unpin,
    W: AsyncWrite + Unpin,
{
    let mut line = Vec::new();
    let mut skipping = false;
    // Previews stay open between calls so that a saved one can be applied; they end with the server.
    let mut forwards = circuit::Forwards::new();
    let mut pager = Pager::default();
    loop {
        let buf = input.fill_buf().await?;
        if buf.is_empty() {
            circuit::close_held_previews(&mut forwards).await;
            return Ok(());
        }
        let end = buf.iter().position(|b| *b == b'\n');
        let take = end.map_or(buf.len(), |i| i + 1);
        if !skipping {
            line.extend_from_slice(&buf[..take]);
        }
        input.consume(take);
        if line.len() > LINE_LIMIT {
            line = Vec::new();
            skipping = true;
        }
        if end.is_none() {
            continue;
        }
        if !std::mem::take(&mut skipping) {
            if let Some(reply) = handle(deps, &mut forwards, &mut pager, &line).await {
                let mut out = reply.to_string();
                out.push('\n');
                output.write_all(out.as_bytes()).await?;
                output.flush().await?;
            }
        }
        line.clear();
    }
}

fn ok(id: &Value, result: Value) -> Value {
    json!({ "result": result, "jsonrpc": "2.0", "id": id })
}

fn fail(id: &Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

fn kind(v: Option<&Value>) -> &'static str {
    match v {
        None => "undefined",
        Some(Value::Null) => "null",
        Some(Value::Bool(_)) => "boolean",
        Some(Value::Number(_)) => "number",
        Some(Value::String(_)) => "string",
        Some(Value::Array(_)) => "array",
        Some(Value::Object(_)) => "object",
    }
}

/// A request whose params do not fit the method.
fn bad_params(id: &Value, expected: &str, field: &str, got: Option<&Value>) -> Value {
    let issue = json!([{
        "expected": expected,
        "code": "invalid_type",
        "path": ["params", field],
        "message": format!("Invalid input: expected {expected}, received {}", kind(got)),
    }]);
    let text = serde_json::to_string_pretty(&issue).unwrap_or_default();
    fail(id, -32603, &text)
}

/// None for anything that gets no answer: not a request, a notification, or a line that is not JSON-RPC.
async fn handle(
    deps: &Deps,
    forwards: &mut circuit::Forwards,
    pager: &mut Pager,
    line: &[u8],
) -> Option<Value> {
    let message: Value = serde_json::from_slice(line).ok()?;
    let m = message.as_object()?;
    if m.get("jsonrpc").and_then(Value::as_str) != Some("2.0") {
        return None;
    }
    let method = m.get("method")?.as_str()?;
    let id = m
        .get("id")
        .filter(|v| v.is_string() || v.is_i64() || v.is_u64())?;
    let empty = Map::new();
    let params = match m.get("params") {
        None => &empty,
        Some(p) => p.as_object()?,
    };
    Some(match method {
        "initialize" => initialize(id, params),
        "ping" => ok(id, json!({})),
        "tools/list" => ok(id, json!({ "tools": *TOOLS })),
        "tools/call" => paged(deps, forwards, pager, id, params).await,
        _ => fail(id, -32601, "Method not found"),
    })
}

fn initialize(id: &Value, params: &Map<String, Value>) -> Value {
    let Some(asked) = params.get("protocolVersion").and_then(Value::as_str) else {
        return bad_params(
            id,
            "string",
            "protocolVersion",
            params.get("protocolVersion"),
        );
    };
    let version = if PROTOCOLS.contains(&asked) {
        asked
    } else {
        LATEST_PROTOCOL
    };
    ok(
        id,
        json!({
            "protocolVersion": version,
            "capabilities": { "tools": { "listChanged": true } },
            "serverInfo": { "name": NAME, "version": VERSION },
        }),
    )
}

fn text_result(text: String, is_error: bool) -> Value {
    let mut result = json!({ "content": [{ "type": "text", "text": text }] });
    if is_error {
        result["isError"] = Value::Bool(true);
    }
    result
}

/// One tool call, or the next page of an earlier one.
async fn paged(
    deps: &Deps,
    forwards: &mut circuit::Forwards,
    pager: &mut Pager,
    id: &Value,
    params: &Map<String, Value>,
) -> Value {
    let name = params
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let empty = Map::new();
    let args = params
        .get("arguments")
        .and_then(Value::as_object)
        .unwrap_or(&empty);
    let key = paging::call_key(name, args);
    if name != "report_feedback" {
        if let Some(cursor) = args.get("cursor").and_then(Value::as_str) {
            return pager.page(id, &key, cursor).unwrap_or_else(|| {
                let gone = Refusal::new(
                    RefusalCode::Usage,
                    "that cursor is not held for this call; call the tool again without it",
                );
                let body = error_body(&gone.into(), &[]);
                ok(
                    id,
                    text_result(serde_json::to_string(&body).unwrap_or_default(), true),
                )
            });
        }
    }
    let reply = call(deps, forwards, id, params).await;
    pager.bound(&key, reply)
}

async fn call(
    deps: &Deps,
    forwards: &mut circuit::Forwards,
    id: &Value,
    params: &Map<String, Value>,
) -> Value {
    let Some(name) = params.get("name").and_then(Value::as_str) else {
        return bad_params(id, "string", "name", params.get("name"));
    };
    let empty = Map::new();
    let args = match params.get("arguments") {
        None => &empty,
        Some(Value::Object(a)) => a,
        other => return bad_params(id, "record", "arguments", other),
    };
    let invalid = |m: String| ok(id, text_result(format!("MCP error -32602: {m}"), true));
    let tool = TOOLS
        .as_array()
        .and_then(|t| t.iter().find(|t| t["name"] == name));
    let Some(tool) = tool else {
        return invalid(format!("Tool {name} not found"));
    };
    let errors = validate(&tool["inputSchema"], args);
    if !errors.is_empty() {
        return invalid(format!(
            "Input validation error: Invalid arguments for tool {name}: {}",
            errors.join("\n")
        ));
    }

    // INK-R17, INK-R49: held credentials and the caller's session id are never repeated.
    let session = ["session", "sessionKey", "memnetSession"]
        .iter()
        .find_map(|k| args.get(*k).and_then(Value::as_str));
    if name == "report_feedback" {
        // INK-R128: one line of text, not a JSON body.
        let sentence = args.get("sentence").and_then(Value::as_str);
        let sent =
            feedback::report_feedback(sentence.unwrap_or_default(), &deps.env, &deps.account).await;
        return ok(id, text_result(sent.text, !sent.sent));
    }
    let held = app::held(deps);
    let mut secrets: Vec<&str> = session.into_iter().collect();
    let result = match &held {
        Ok(held) => {
            secrets.extend(held.iter().map(String::as_str));
            run(deps, forwards, name, args).await
        }
        Err(e) => Err(Error::Failed(e.to_string())),
    };
    ok(
        id,
        match result {
            // The view is text already, scrubbed by its engine.
            Ok(Value::String(content)) if name == "graph_view" => text_result(content, false),
            Ok(body) => text_result(scrub(&body.to_string(), &secrets), false),
            Err(e) => text_result(
                serde_json::to_string(&error_body(&e, &secrets)).unwrap_or_default(),
                true,
            ),
        },
    )
}

async fn run(
    deps: &Deps,
    forwards: &mut circuit::Forwards,
    name: &str,
    args: &Map<String, Value>,
) -> Result<Value, Error> {
    let text = |k: &str| args.get(k).and_then(Value::as_str).map(str::to_owned);
    let required = |k: &str| text(k).unwrap_or_default();
    let flag = |k: &str| args.get(k).and_then(Value::as_bool).unwrap_or(false);
    let list = |k: &str| -> Vec<String> {
        args.get(k)
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default()
    };
    let desk_op = |op| async move { app::desk_op(deps, &required("desk"), op).await };
    match name {
        "desks_list" => serde_json::to_value(app::desks_list(deps)?)
            .map_err(|_| Error::Failed("the result could not be written".to_owned())),
        "desk_status" => {
            desk_op(DeskOp::Status {
                file: required("file"),
            })
            .await
        }
        "desk_diff" => {
            desk_op(DeskOp::Diff {
                file: required("file"),
            })
            .await
        }
        "desk_pull" => {
            desk_op(DeskOp::Pull(PullOpts {
                file: text("file"),
                files: list("files"),
                all: flag("all"),
                open_pr: true,
                base: None,
                title: text("title"),
                release: text("release"),
                dry_run: flag("dryRun"),
            }))
            .await
        }
        "desk_call" => {
            desk_op(DeskOp::Call {
                tool: required("tool"),
                args_json: required("argsJson"),
            })
            .await
        }
        "stamp_verify" => {
            let mut files: Vec<String> = text("file").into_iter().collect();
            files.extend(list("files"));
            app::verify_stamp(&deps.fs, &files, text("stampPath").as_deref())
        }
        // INK-R101, INK-R110: the content itself, byte for byte what the CLI prints.
        "graph_view" => {
            let input = GraphViewInput {
                root_directory: text("rootDirectory"),
                desk: text("desk"),
                source: text("source"),
                memnet_session: text("memnetSession"),
                view_kind: text("viewKind"),
                from_node: text("fromNode"),
                depth: args.get("depth").and_then(Value::as_f64).map(|d| d as i64),
                node_kinds: list("nodeKinds"),
                edge_kinds: list("edgeKinds"),
                output_format: text("outputFormat"),
                current_revision: flag("currentRevision"),
            };
            view::graph_view(deps, &input)
                .await
                .map(|v| Value::String(v.content))
        }
        "mechanism_digest" => {
            let input = mechanism::Input {
                file_path: required("filePath"),
                doc_key: required("docKey"),
                session_key: text("sessionKey").filter(|s| !s.is_empty()),
                dry_run: args.get("dryRun") != Some(&Value::Bool(false)),
                prune: flag("prune"),
                cross_check_urdf: flag("crossCheckUrdf"),
                stage_to_solidleaf: flag("stageToSolidleaf"),
                solidleaf_project: text("solidleafProject"),
            };
            mechanism::digest(deps, &input).await
        }
        "circuit_digest" => {
            let input = circuit::Input {
                file_path: required("filePath"),
                doc_key: required("docKey"),
                operation: text("operation"),
                session: text("session").filter(|s| !s.is_empty()),
                dry_run: args.get("dryRun").and_then(Value::as_bool),
                prune: flag("prune"),
                include_step: flag("includeStep"),
                include_renders: flag("includeRenders"),
                stage_to_copperleaf: flag("stageToCopperleaf"),
                copperleaf_project: text("copperleafProject"),
                forward_proposal_id: text("forwardProposalId"),
                export_fabrication_to: text("exportFabricationTo"),
            };
            circuit::digest(deps, &input, forwards).await
        }
        // schematic_digest (INK-R58) is still to come.
        other => Err(app::not_yet_ported(other).into()),
    }
}

/// The message of a string that misses its pattern.
fn pattern_message(field: &str) -> &'static str {
    match field {
        "desk" => "desk names use 1-32 chars of a-z 0-9 _ -",
        "release" => "a release is written Name@Letter, e.g. Drone@C",
        "tool" => "tool name is not valid",
        "doc" => "doc uses 1-64 chars of A-Z a-z 0-9 _ . -",
        "docKey" => "docKey uses 1-64 chars of A-Z a-z 0-9 _ . -",
        "session" => "session is not a valid MemNet session id",
        "sessionKey" => "sessionKey is not a valid MemNet session id",
        "memnetSession" => "memnetSession is not a valid MemNet session id",
        _ => "Invalid",
    }
}

/// Checks the arguments against one tool's input schema. The messages and their order are the Node release's.
fn validate(schema: &Value, args: &Map<String, Value>) -> Vec<String> {
    let mut errors = Vec::new();
    let Some(properties) = schema["properties"].as_object() else {
        return errors;
    };
    let required = |name: &str| {
        schema["required"]
            .as_array()
            .is_some_and(|r| r.iter().any(|v| v == name))
    };
    for (name, property) in properties {
        match args.get(name) {
            Some(v) => check(properties, property, name, name, v, &mut errors),
            None if required(name) && name == "sentence" => {
                errors.push("sentence is required; nothing was sent at sentence".to_owned())
            }
            None if required(name) => errors.push(format!("Required at {name}")),
            None => {}
        }
    }
    let unknown: Vec<String> = args
        .keys()
        .filter(|k| !properties.contains_key(*k))
        .map(|k| format!("'{k}'"))
        .collect();
    if !unknown.is_empty() {
        errors.push(format!(
            "Unrecognized key(s) in object: {}",
            unknown.join(", ")
        ));
    }
    errors
}

fn check(
    properties: &Map<String, Value>,
    schema: &Value,
    field: &str,
    path: &str,
    v: &Value,
    errors: &mut Vec<String>,
) {
    // A repeated shape is written as a reference to the first property that has it.
    let schema = schema["$ref"]
        .as_str()
        .and_then(|r| r.strip_prefix("#/properties/"))
        .and_then(|name| properties.get(name))
        .unwrap_or(schema);
    let mut add = |m: String| errors.push(format!("{m} at {path}"));
    let want = schema["type"].as_str().unwrap_or("string");
    let right = match want {
        "string" => v.is_string(),
        "boolean" => v.is_boolean(),
        "array" => v.is_array(),
        _ => v.is_number(),
    };
    if !right {
        if let Some(options) = schema["enum"].as_array() {
            add(format!(
                "Expected {}, received {}",
                quoted(options),
                kind(Some(v))
            ));
        } else {
            let want = if want == "integer" { "number" } else { want };
            add(format!("Expected {want}, received {}", kind(Some(v))));
        }
        return;
    }
    let bound = |k: &str| schema[k].as_u64();
    match v {
        Value::String(s) => {
            if let Some(options) = schema["enum"].as_array() {
                if !options.iter().any(|o| o == v) {
                    add(format!(
                        "Invalid enum value. Expected {}, received '{s}'",
                        quoted(options)
                    ));
                }
                return;
            }
            let length = s.encode_utf16().count() as u64;
            if let Some(min) = bound("minLength").filter(|m| length < *m) {
                add(format!("String must contain at least {min} character(s)"));
            }
            if let Some(max) = bound("maxLength").filter(|m| length > *m) {
                add(format!("String must contain at most {max} character(s)"));
            }
            if let Some(p) = schema["pattern"].as_str() {
                if !Regex::new(p).is_ok_and(|re| re.is_match(s)) {
                    add(pattern_message(field).to_owned());
                }
            }
        }
        Value::Number(n) => {
            let x = n.as_f64().unwrap_or(f64::NAN);
            if want == "integer" && x.fract() != 0.0 {
                add("Expected integer, received float".to_owned());
            }
            if let Some(min) = schema["minimum"].as_i64().filter(|m| x < *m as f64) {
                add(format!("Number must be greater than or equal to {min}"));
            }
            if let Some(max) = schema["maximum"].as_i64().filter(|m| x > *m as f64) {
                add(format!("Number must be less than or equal to {max}"));
            }
        }
        Value::Array(items) => {
            if let Some(max) = bound("maxItems").filter(|m| items.len() as u64 > *m) {
                add(format!("Array must contain at most {max} element(s)"));
            }
            for (i, item) in items.iter().enumerate() {
                let path = format!("{path}[{i}]");
                check(properties, &schema["items"], field, &path, item, errors);
            }
        }
        _ => {}
    }
}

fn quoted(options: &[Value]) -> String {
    options
        .iter()
        .filter_map(Value::as_str)
        .map(|o| format!("'{o}'"))
        .collect::<Vec<_>>()
        .join(" | ")
}
