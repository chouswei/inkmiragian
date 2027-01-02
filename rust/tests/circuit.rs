//! circuit_digest against the stub PCBCraft and a mock Copperleaf desk. The golden file was recorded from
//! the Node release: its result text and, request by request, what it sent to MemNet and to Copperleaf.
// The stand-in PC application is a shell script, so these run on Unix only.
#![cfg(unix)]

#[path = "common/desk.rs"]
mod support;

#[path = "common/mod.rs"]
mod mock;

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde_json::{json, Map, Value};
use support::*;
use systemiragian::account::{login_with_desk_key, DeskKeyLogin};
use systemiragian::account::{LinkKind, ResolvedDesk};
use systemiragian::adapters::copperleaf_circuit::{
    self, CircuitBaseline, CopperleafCircuit, ProposalState,
};
use systemiragian::adapters::CircuitDesk;
use systemiragian::circuit::{close_held_previews, digest, digest_through, Forwards, Input};
use systemiragian::core::{DeskAdapter, Fut, MemnetReply, RemoteStatus};
use systemiragian::errors::RefusalCode;

const GOLDEN: &str = include_str!("golden/circuit.json");

fn runs() -> Vec<Value> {
    let golden: Value = serde_json::from_str(GOLDEN).unwrap();
    golden["runs"].as_array().unwrap().clone()
}

fn write_files(root: &Path, files: &Value) {
    for (name, text) in files.as_object().unwrap() {
        let path = root.join(name);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text.as_str().unwrap()).unwrap();
    }
}

fn input(file: &Path, given: &Value) -> Input {
    let text = |k: &str| given[k].as_str().map(str::to_owned);
    Input {
        file_path: file.to_string_lossy().into_owned(),
        doc_key: "demo".to_owned(),
        operation: text("operation"),
        dry_run: given["dryRun"].as_bool(),
        prune: given["prune"] == true,
        include_renders: given["includeRenders"] == true,
        include_step: given["includeStep"] == true,
        forward_proposal_id: text("forwardProposalId"),
        export_fabrication_to: text("exportFabricationTo"),
        ..Input::default()
    }
}

/// The Copperleaf client behind the adapter port, standing in for the face this release cannot reach. The tool and the
/// CLI use the registry's adapter, which refuses.
struct Face(CopperleafCircuit, MockDesk);

impl DeskAdapter for Face {
    fn id(&self) -> &'static str {
        "copperleaf"
    }
    fn stamp_path(&self) -> String {
        unreachable!()
    }
    fn applied_path(&self, _: &str) -> String {
        unreachable!()
    }
    fn read_only_calls(&self) -> &'static [&'static str] {
        unreachable!()
    }
    fn status<'a>(&'a self, _: &'a str) -> Fut<'a, RemoteStatus> {
        unreachable!()
    }
    fn export_file<'a>(&'a self, _: &'a str) -> Fut<'a, Vec<u8>> {
        unreachable!()
    }
    fn list_files(&self) -> Fut<'_, Vec<String>> {
        unreachable!()
    }
    fn call_tool<'a>(&'a self, _: &'a str, _: Map<String, Value>) -> Fut<'a, Value> {
        unreachable!()
    }
    fn graph_id(&self) -> Fut<'_, MemnetReply> {
        self.1.graph_id()
    }
    fn read_memnet<'a>(&'a self, args: &'a [String]) -> Fut<'a, MemnetReply> {
        self.1.read_memnet(args)
    }
    fn write_working_graph<'a>(
        &'a self,
        args: &'a [String],
        stdin: &'a str,
    ) -> Fut<'a, MemnetReply> {
        self.1.write_working_graph(args, stdin)
    }
    fn stage_proposal<'a>(&'a self, proposal: &'a Value) -> Fut<'a, Value> {
        Box::pin(async move {
            let id = self.0.stage(proposal.as_object().unwrap().clone()).await?;
            Ok(json!({ "proposalId": id }))
        })
    }
}

impl CircuitDesk for Face {
    fn read_baseline<'a>(
        &'a self,
        project_id: &'a str,
        doc_key: &'a str,
    ) -> Fut<'a, CircuitBaseline> {
        Box::pin(self.0.read(project_id, doc_key))
    }
    fn read_proposal<'a>(
        &'a self,
        project_id: &'a str,
        proposal_id: &'a str,
    ) -> Fut<'a, Option<ProposalState>> {
        Box::pin(self.0.proposal(project_id, proposal_id))
    }
}

async fn face(url: &str) -> Face {
    let resolved = ResolvedDesk {
        link: serde_json::from_value(
            json!({ "desk": "copperleaf", "adapter": "copperleaf", "faceUrl": url }),
        )
        .unwrap(),
        bearer: "desk-key-good-0001".to_owned(),
        kind: LinkKind::Legacy,
    };
    Face(
        copperleaf_circuit::connect(&resolved).await.unwrap(),
        MockDesk::new("copperleaf"),
    )
}

/// A PC with the stub PCBCraft and the reference project of one golden run.
struct Pc {
    work: tempfile::TempDir,
    project: PathBuf,
    config: PathBuf,
    cli: PathBuf,
}

impl Pc {
    fn new(run: &Value) -> Pc {
        let work = tempfile::tempdir().unwrap();
        let project = work.path().join("board");
        write_files(&project, &run["files"]);
        let config = work.path().join("pcbcraft.json");
        std::fs::write(&config, run["config"].to_string()).unwrap();
        let cli = stub(work.path(), "stub-pcbcraft.mjs", &config);
        Pc {
            work,
            project,
            config,
            cli,
        }
    }

    fn log(&self) -> String {
        std::fs::read_to_string(format!("{}.log", self.config.display())).unwrap_or_default()
    }
}

#[tokio::test]
async fn results_and_traffic_match_the_node_release_byte_for_byte() {
    let runs = runs();
    let pc = Pc::new(&runs[0]);
    let replies = Arc::new(Mutex::new(VecDeque::<String>::new()));
    let queue = replies.clone();
    let desk = mock::Mock::start(move |_, _, _| {
        let reply = queue.lock().unwrap().pop_front();
        (reply.unwrap_or_else(|| "{}".to_owned()), false)
    });
    let d = deps(
        pc.work.path(),
        &[("PCBCRAFT_CLI", pc.cli.to_str().unwrap())],
    );
    configure(&d, &json!({ "memnetGraphId": GRAPH_ID }));
    login_with_desk_key(
        &d.account,
        &DeskKeyLogin {
            desk: "copperleaf",
            adapter: "copperleaf",
            face_url: &desk.base,
            key: "desk-key-good-0001",
            project_id: Some("cl-1"),
        },
    )
    .unwrap();

    let copperleaf = face(&desk.base).await;
    let mut forwards = Forwards::new();
    let mut seen_calls = 0;
    for run in &runs {
        let name = run["name"].as_str().unwrap();
        std::fs::write(&pc.config, run["config"].to_string()).unwrap();
        write_files(&pc.project, &run["files"]);
        let recorded = run["requests"].as_array().unwrap();
        copperleaf
            .1
            .expect(recorded.iter().map(|r| r["reply"].clone()));
        let calls = run["calls"].as_array().unwrap();
        replies.lock().unwrap().extend(
            calls
                .iter()
                .map(|c| c["reply"].as_str().unwrap().to_owned()),
        );

        let given = input(&pc.project, &run["input"]);
        let result = digest_through(&d, &given, &mut forwards, &copperleaf).await;

        let want = run["result"].as_str().unwrap();
        match result {
            Ok(v) => assert_eq!(v.to_string(), want, "{name}"),
            Err(e) => {
                let code = e.refusal_code().map_or("", RefusalCode::as_str);
                assert_eq!(format!("ERROR {code}: {e}"), want, "{name}");
            }
        }
        let made = desk.tool_calls().split_off(seen_calls);
        seen_calls += made.len();
        assert_eq!(made.len(), calls.len(), "{name}");
        for ((tool, args), call) in made.iter().zip(calls) {
            assert_eq!(tool, call["name"].as_str().unwrap(), "{name}");
            assert_eq!(args.to_string(), call["args"].as_str().unwrap(), "{name}");
        }
        let sent = copperleaf.1.take();
        for (i, (got, want)) in sent.iter().zip(recorded).enumerate() {
            assert_eq!(json!(got.args), want["args"], "{name} request {i}");
            assert_eq!(
                got.stdin,
                want["stdin"].as_str().unwrap(),
                "{name} request {i}"
            );
        }
        assert_eq!(sent.len(), recorded.len(), "{name}");
        assert_eq!(copperleaf.1.left(), 0, "{name}");
    }
    close_held_previews(&mut forwards).await;

    let log = pc.log();
    // The netlist diff read-back compared against the netlists a human saved.
    assert!(log.contains("project.compare_netlist"));
    // Only the desk-gated update opened the project for writing, and only it saved.
    assert!(log.contains("pcb.apply_update") && log.contains("file.save"));
    let result = |name: &str| {
        let run = runs.iter().find(|r| r["name"] == name).unwrap();
        run["result"].as_str().unwrap().to_owned()
    };
    for kind in ["boardOnlyEdit", "deskConflict", "outOfSync", "drcFinding"] {
        assert!(result("changed").contains(kind), "{kind}");
    }
    assert!(result("swapped").contains("boardOnlyEdit"));
    assert!(!result("apply").contains("plan-token"));
}

#[tokio::test]
async fn an_unavailable_copperleaf_desk_stops_a_write_before_pcbcraft_opens_the_project() {
    let pc = Pc::new(&runs()[0]);
    // A linked Copperleaf face: nothing may be sent to it.
    let linked = Silent::start();
    let d = deps(
        pc.work.path(),
        &[("PCBCRAFT_CLI", pc.cli.to_str().unwrap())],
    );
    configure(&d, &json!({ "memnetGraphId": GRAPH_ID }));
    login_with_desk_key(
        &d.account,
        &DeskKeyLogin {
            desk: "copperleaf",
            adapter: "copperleaf",
            face_url: &linked.url(),
            key: "desk-key-good-0001",
            project_id: Some("cl-1"),
        },
    )
    .unwrap();
    for (operation, stage_to_copperleaf) in
        [("digest", false), ("digest", true), ("readBack", false)]
    {
        let write = Input {
            stage_to_copperleaf,
            ..input(
                &pc.project,
                &json!({ "dryRun": false, "operation": operation }),
            )
        };
        let refused = digest(&d, &write, &mut Forwards::new()).await.unwrap_err();
        assert_eq!(
            refused.refusal_code(),
            Some(RefusalCode::CopperleafFaceUnavailable),
            "{operation}"
        );
    }
    assert_eq!(linked.connections(), 0);
    assert!(!pc.log().contains("\"mcp\""));
    assert!(!d.account.dir.join("circuit-sessions.json").exists());
}

#[tokio::test]
async fn a_forward_update_is_refused_with_the_copperleaf_adapter_code_and_changes_nothing() {
    let runs = runs();
    let pc = Pc::new(&runs[0]);
    let d = deps(
        pc.work.path(),
        &[("PCBCRAFT_CLI", pc.cli.to_str().unwrap())],
    );
    for operation in ["previewForwardUpdate", "applyForwardUpdate"] {
        let run = runs.iter().find(|r| r["name"] == "preview").unwrap();
        std::fs::write(&pc.config, run["config"].to_string()).unwrap();
        write_files(&pc.project, &run["files"]);
        let asked = json!({ "dryRun": false, "operation": operation, "forwardProposalId": "p-3" });
        let mut forwards = Forwards::new();
        let refused = digest(&d, &input(&pc.project, &asked), &mut forwards)
            .await
            .unwrap_err();
        assert_eq!(
            refused.refusal_code(),
            Some(RefusalCode::CopperleafFaceUnavailable),
            "{operation}"
        );
        assert!(forwards.is_empty());
    }
    let log = pc.log();
    assert!(!log.contains("pcb.apply_update") && !log.contains("file.save"));
}

/// A .pc archive of stored entries.
fn archive(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let (mut data, mut directory) = (Vec::new(), Vec::new());
    for (name, body) in entries {
        let at = data.len() as u32;
        let size = (body.len() as u32).to_le_bytes();
        let length = (name.len() as u16).to_le_bytes();
        data.extend(b"PK\x03\x04");
        data.extend([0; 14]);
        data.extend(size);
        data.extend(size);
        data.extend(length);
        data.extend([0; 2]);
        data.extend(name.as_bytes());
        data.extend(*body);
        directory.extend(b"PK\x01\x02");
        directory.extend([0; 16]);
        directory.extend(size);
        directory.extend(size);
        directory.extend(length);
        directory.extend([0; 12]);
        directory.extend(at.to_le_bytes());
        directory.extend(name.as_bytes());
    }
    let (start, size) = (data.len() as u32, directory.len() as u32);
    let count = (entries.len() as u16).to_le_bytes();
    data.extend(directory);
    data.extend(b"PK\x05\x06");
    data.extend([0; 4]);
    data.extend(count);
    data.extend(count);
    data.extend(size.to_le_bytes());
    data.extend(start.to_le_bytes());
    data.extend([0; 2]);
    data
}

#[tokio::test]
async fn archives_links_formats_and_output_folders_are_checked() {
    let runs = runs();
    let pc = Pc::new(&runs[0]);
    let d = deps(
        pc.work.path(),
        &[("PCBCRAFT_CLI", pc.cli.to_str().unwrap())],
    );
    let refusal = |given: Input| {
        let d = &d;
        async move {
            let e = digest(d, &given, &mut Forwards::new()).await.unwrap_err();
            (e.refusal_code().unwrap(), e.to_string())
        }
    };
    let dry = |path: &Path| input(path, &json!({}));

    let files = runs[0]["files"].as_object().unwrap();
    let entries: Vec<(&str, &[u8])> = files
        .iter()
        .map(|(n, t)| (n.as_str(), t.as_str().unwrap().as_bytes()))
        .collect();
    let packed = pc.work.path().join("demo.pc");
    std::fs::write(&packed, archive(&entries)).unwrap();
    let result = digest(&d, &dry(&packed), &mut Forwards::new())
        .await
        .unwrap();
    assert_eq!(result["dryRun"], true);

    std::fs::write(&packed, archive(&[("../project.json", b"{}")])).unwrap();
    assert_eq!(
        refusal(dry(&packed)).await.0,
        RefusalCode::UnsupportedFormat
    );

    let inside = Input {
        dry_run: Some(false),
        export_fabrication_to: Some(pc.project.join("fab").to_string_lossy().into_owned()),
        ..dry(&pc.project)
    };
    let (code, message) = refusal(inside).await;
    assert_eq!(code, RefusalCode::Usage);
    assert_eq!(message, "exportFabricationTo must be outside the project");

    let manifest = pc.project.join("project.json");
    let text = std::fs::read_to_string(&manifest).unwrap();
    std::fs::write(
        &manifest,
        text.replace("pcbcraft-project/87", "pcbcraft-project/77"),
    )
    .unwrap();
    assert_eq!(
        refusal(dry(&pc.project)).await.0,
        RefusalCode::UnknownFormatVersion
    );
    std::fs::write(&manifest, text).unwrap();

    #[cfg(unix)]
    {
        std::fs::write(pc.work.path().join("outside"), "x").unwrap();
        std::os::unix::fs::symlink(
            pc.work.path().join("outside"),
            pc.project.join("sheets/link"),
        )
        .unwrap();
        let (code, message) = refusal(dry(&pc.project)).await;
        assert_eq!(code, RefusalCode::UnsupportedFormat);
        assert!(!message.contains(pc.work.path().to_str().unwrap()));
    }
}
