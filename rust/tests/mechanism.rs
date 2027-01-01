//! mechanism_digest against the stub SolidCraft and a mock gateway. The golden file was recorded from the Node
//! release: its result text and, request by request, what it sent to MemNet and what MemNet answered.
// The stand-in PC application is a shell script, so these run on Unix only.
#![cfg(unix)]

#[path = "common/gateway.rs"]
mod support;

use serde_json::{json, Value};
use support::*;
use systemiragian::mechanism::{digest, Input};

const GOLDEN: &str = include_str!("golden/mechanism.json");

fn input(file: &std::path::Path, run: &Value) -> Input {
    Input {
        file_path: file.to_string_lossy().into_owned(),
        doc_key: "hinge".to_owned(),
        dry_run: run["input"]["dryRun"] != false,
        prune: run["input"]["prune"] == true,
        ..Input::default()
    }
}

#[tokio::test]
async fn results_and_memnet_traffic_match_the_node_release_byte_for_byte() {
    let golden: Value = serde_json::from_str(GOLDEN).unwrap();
    let work = tempfile::tempdir().unwrap();
    let file = work.path().join("hinge.sc");
    std::fs::write(&file, golden["file"].as_str().unwrap()).unwrap();
    let config = work.path().join("solidcraft.json");
    let program = stub(work.path(), "stub-solidcraft.mjs", &config);
    let gateway = Gateway::start(GRAPH_ID);
    let d = deps(
        work.path(),
        &[
            ("SOLIDCRAFT_CLI", program.to_str().unwrap()),
            ("SYSTEMIRAGIAN_GATEWAY_URL", &gateway.url),
            ("SYSTEMIRAGIAN_GATEWAY_TOKEN", TOKEN),
        ],
    );
    configure(
        &d,
        &json!({ "memnetGraphId": GRAPH_ID, "memnetHostAllowlist": ["127.0.0.1"] }),
    );

    for run in golden["runs"].as_array().unwrap() {
        let name = run["name"].as_str().unwrap();
        std::fs::write(&config, run["config"].to_string()).unwrap();
        let recorded = run["requests"].as_array().unwrap();
        gateway.expect(recorded.iter().map(|r| r["reply"].clone()));
        let result = digest(&d, &input(&file, run)).await.unwrap();
        let mut sent = gateway.take();
        // The graph id check is the one request the Node release does not make.
        if run["input"]["dryRun"] == false {
            assert_eq!(sent.remove(0).args, ["graph", "id"], "{name}");
        }
        for (i, (got, want)) in sent.iter().zip(recorded).enumerate() {
            assert_eq!(json!(got.args), want["args"], "{name} request {i}");
            assert_eq!(
                got.stdin,
                want["stdin"].as_str().unwrap(),
                "{name} request {i}"
            );
        }
        assert_eq!(sent.len(), recorded.len(), "{name}");
        assert_eq!(gateway.left(), 0, "{name}");
        assert_eq!(
            result.to_string(),
            run["result"].as_str().unwrap(),
            "{name}"
        );
    }
}

#[tokio::test]
async fn a_write_without_a_gateway_stops_before_solidcraft_starts() {
    let work = tempfile::tempdir().unwrap();
    let file = work.path().join("hinge.sc");
    std::fs::write(&file, r#"{"format":"solidcraft/107"}"#).unwrap();
    let config = work.path().join("solidcraft.json");
    let program = stub(work.path(), "stub-solidcraft.mjs", &config);
    let d = deps(
        work.path(),
        &[("SOLIDCRAFT_CLI", program.to_str().unwrap())],
    );
    let refused = digest(
        &d,
        &Input {
            file_path: file.to_string_lossy().into_owned(),
            doc_key: "hinge".to_owned(),
            ..Input::default()
        },
    )
    .await
    .unwrap_err();
    assert_eq!(
        refused.refusal_code().unwrap().to_string(),
        "gatewayUrlUnset"
    );
    assert!(!work.path().join("solidcraft.json.log").exists());
    assert!(!d.account.dir.join("mechanism-sessions.json").exists());
}

#[tokio::test]
async fn an_untested_format_or_version_is_refused() {
    let work = tempfile::tempdir().unwrap();
    let file = work.path().join("hinge.sc");
    let config = work.path().join("solidcraft.json");
    let program = stub(work.path(), "stub-solidcraft.mjs", &config);
    let d = deps(
        work.path(),
        &[("SOLIDCRAFT_CLI", program.to_str().unwrap())],
    );
    let run = json!({ "input": {} });
    let code = |e: systemiragian::errors::Error| e.refusal_code().unwrap().to_string();

    let zipped = systemiragian::zip::zip_store(&[systemiragian::zip::ZipEntry {
        name: "document.json".to_owned(),
        data: br#"{"format":"solidcraft/999"}"#.to_vec(),
    }]);
    std::fs::write(&file, zipped).unwrap();
    assert_eq!(
        code(digest(&d, &input(&file, &run)).await.unwrap_err()),
        "unknownFormatVersion"
    );

    std::fs::write(&file, r#"{"format":"solidcraft/107"}"#).unwrap();
    std::fs::write(&config, r#"{"version":"9.0.0","replies":{}}"#).unwrap();
    assert_eq!(
        code(digest(&d, &input(&file, &run)).await.unwrap_err()),
        "unpinnedSolidcraft"
    );
}
