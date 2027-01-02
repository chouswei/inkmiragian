//! mechanism_digest against the stub SolidCraft and a mock Solidleaf desk. The golden file was recorded from the Node
//! release: its result text and, request by request, what it sent to MemNet and what MemNet answered.
// The stand-in PC application is a shell script, so these run on Unix only.
#![cfg(unix)]

#[path = "common/desk.rs"]
mod support;

use serde_json::{json, Value};
use support::*;
use systemiragian::account::{login_with_desk_key, DeskKeyLogin};
use systemiragian::errors::RefusalCode;
use systemiragian::mechanism::{digest, digest_through, Input};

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
    let desk = MockDesk::new("solidleaf");
    let d = deps(
        work.path(),
        &[("SOLIDCRAFT_CLI", program.to_str().unwrap())],
    );
    configure(&d, &json!({ "memnetGraphId": GRAPH_ID }));

    for run in golden["runs"].as_array().unwrap() {
        let name = run["name"].as_str().unwrap();
        std::fs::write(&config, run["config"].to_string()).unwrap();
        let recorded = run["requests"].as_array().unwrap();
        desk.expect(recorded.iter().map(|r| r["reply"].clone()));
        let result = digest_through(&d, &input(&file, run), &desk).await.unwrap();
        let sent = desk.take();
        for (i, (got, want)) in sent.iter().zip(recorded).enumerate() {
            assert_eq!(json!(got.args), want["args"], "{name} request {i}");
            assert_eq!(
                got.stdin,
                want["stdin"].as_str().unwrap(),
                "{name} request {i}"
            );
        }
        assert_eq!(sent.len(), recorded.len(), "{name}");
        assert_eq!(desk.left(), 0, "{name}");
        // A digest write is a working-graph write: no proposal.
        assert!(desk.staged.lock().unwrap().is_empty(), "{name}");
        assert_eq!(
            result.to_string(),
            run["result"].as_str().unwrap(),
            "{name}"
        );
    }
}

#[tokio::test]
async fn an_unavailable_solidleaf_desk_stops_a_write_before_solidcraft_starts() {
    let work = tempfile::tempdir().unwrap();
    let file = work.path().join("hinge.sc");
    std::fs::write(&file, r#"{"format":"solidcraft/107"}"#).unwrap();
    let config = work.path().join("solidcraft.json");
    let program = stub(work.path(), "stub-solidcraft.mjs", &config);
    // A linked Solidleaf face: nothing may be sent to it, and no key is read.
    let face = Silent::start();
    let mut d = deps(
        work.path(),
        &[("SOLIDCRAFT_CLI", program.to_str().unwrap())],
    );
    login_with_desk_key(
        &d.account,
        &DeskKeyLogin {
            desk: "solidleaf",
            adapter: "solidleaf",
            face_url: &face.url(),
            key: "desk-key-good-0001",
            project_id: Some("sl-1"),
        },
    )
    .unwrap();
    d.account.store = Box::new(Untouchable);
    configure(&d, &json!({ "memnetGraphId": GRAPH_ID }));
    for stage_to_solidleaf in [false, true] {
        let write = Input {
            file_path: file.to_string_lossy().into_owned(),
            doc_key: "hinge".to_owned(),
            stage_to_solidleaf,
            solidleaf_project: Some("sl-1".to_owned()),
            ..Input::default()
        };
        let refused = digest(&d, &write).await.unwrap_err();
        assert_eq!(
            refused.refusal_code(),
            Some(RefusalCode::SolidleafFaceUnavailable)
        );
    }
    assert_eq!(face.connections(), 0);
    assert!(!work.path().join("solidcraft.json.log").exists());
    assert!(!d.account.dir.join("mechanism-sessions.json").exists());
}

#[tokio::test]
async fn a_graph_that_is_not_the_users_is_neither_read_nor_written() {
    let work = tempfile::tempdir().unwrap();
    let file = work.path().join("hinge.sc");
    std::fs::write(&file, r#"{"format":"solidcraft/107"}"#).unwrap();
    let desk = MockDesk::new("solidleaf");
    let d = deps(work.path(), &[]);
    let write = Input {
        file_path: file.to_string_lossy().into_owned(),
        doc_key: "hinge".to_owned(),
        ..Input::default()
    };
    for config in [json!({}), json!({ "memnetGraphId": "someone-elses-graph" })] {
        configure(&d, &config);
        let refused = digest_through(&d, &write, &desk).await.unwrap_err();
        assert_eq!(refused.refusal_code(), Some(RefusalCode::MemnetUnavailable));
    }
    assert!(desk.take().is_empty());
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
async fn a_refused_stage_leaves_the_working_graph_untouched() {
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
    let desk = MockDesk::new("solidleaf");
    *desk.refuse_stage.lock().unwrap() = Some(RefusalCode::StaleDeskBase);
    let d = deps(
        work.path(),
        &[("SOLIDCRAFT_CLI", program.to_str().unwrap())],
    );
    configure(&d, &json!({ "memnetGraphId": GRAPH_ID }));
    let staging = Input {
        stage_to_solidleaf: true,
        solidleaf_project: Some("sl-1".to_owned()),
        ..input(&file, run)
    };
    let refused = digest_through(&d, &staging, &desk).await.unwrap_err();

    assert_eq!(refused.refusal_code(), Some(RefusalCode::StaleDeskBase));
    // No session and no write.
    assert!(desk.take().is_empty());
}
