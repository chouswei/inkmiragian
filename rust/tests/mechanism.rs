//! mechanism_digest against the stub SolidCraft and a mock gateway. The golden file was recorded from the Node
//! release: its result text and, request by request, what it sent to MemNet and what MemNet answered.
// The stand-in PC application is a shell script, so these run on Unix only.
#![cfg(unix)]

#[path = "common/gateway.rs"]
mod support;

use serde_json::{json, Value};
use support::*;
use systemiragian::account::{login_with_desk_key, DeskKeyLogin};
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

#[tokio::test]
async fn a_missing_gateway_credential_is_refused_without_touching_the_key_store() {
    let work = tempfile::tempdir().unwrap();
    let file = work.path().join("hinge.sc");
    std::fs::write(&file, r#"{"format":"solidcraft/107"}"#).unwrap();
    let silent = Silent::start();
    let url = silent.url();
    for token in [None, Some("")] {
        let mut env = vec![("SYSTEMIRAGIAN_GATEWAY_URL", url.as_str())];
        env.extend(token.map(|t| ("SYSTEMIRAGIAN_GATEWAY_TOKEN", t)));
        let mut d = deps(work.path(), &env);
        d.account.store = Box::new(Untouchable);
        let write = Input {
            file_path: file.to_string_lossy().into_owned(),
            doc_key: "hinge".to_owned(),
            ..Input::default()
        };
        let refused = digest(&d, &write).await.unwrap_err();
        assert_eq!(
            refused.refusal_code().unwrap().to_string(),
            "gatewayCredentialUnset"
        );
    }
    assert_eq!(silent.connections(), 0);
}

#[tokio::test]
async fn staging_writes_memnet_and_then_refuses_with_the_solidleaf_adapter_code() {
    let golden: Value = serde_json::from_str(GOLDEN).unwrap();
    let run = golden["runs"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["name"] == "first")
        .unwrap();
    let work = tempfile::tempdir().unwrap();
    let file = work.path().join("hinge.sc");
    std::fs::write(&file, golden["file"].as_str().unwrap()).unwrap();
    let config = work.path().join("solidcraft.json");
    let program = stub(work.path(), "stub-solidcraft.mjs", &config);
    std::fs::write(&config, run["config"].to_string()).unwrap();
    let gateway = Gateway::start(GRAPH_ID);
    // A linked Solidleaf face: nothing may be sent to it.
    let desk = Silent::start();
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
    login_with_desk_key(
        &d.account,
        &DeskKeyLogin {
            desk: "solidleaf",
            adapter: "solidleaf",
            face_url: &desk.url(),
            key: "desk-key-good-0001",
            project_id: Some("sl-1"),
        },
    )
    .unwrap();
    let recorded = run["requests"].as_array().unwrap();
    gateway.expect(recorded.iter().map(|r| r["reply"].clone()));

    let staging = Input {
        stage_to_solidleaf: true,
        solidleaf_project: Some("sl-1".to_owned()),
        ..input(&file, run)
    };
    let refused = digest(&d, &staging).await.unwrap_err();

    assert_eq!(
        refused.refusal_code().unwrap().to_string(),
        "solidleafFaceUnavailable"
    );
    assert!(
        refused.to_string().contains("written to MemNet"),
        "{refused}"
    );
    let mut sent = gateway.take();
    assert_eq!(sent.remove(0).args, ["graph", "id"]);
    assert_eq!(sent.len(), recorded.len());
    for (got, want) in sent.iter().zip(recorded) {
        assert_eq!(json!(got.args), want["args"]);
        assert_eq!(got.stdin, want["stdin"].as_str().unwrap());
    }
    assert_eq!(gateway.left(), 0);
    assert_eq!(desk.connections(), 0);
}
