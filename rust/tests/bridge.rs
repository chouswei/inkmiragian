//! VER-132 (four ends and eight paths), VER-133 (remote control of the PC applications) and the lesson bridge
//! (INK-R140).

#[path = "common/desk.rs"]
mod mock_desk;

use serde_json::{json, Map, Value};
use systemiragian::adapters::DeskId;
use systemiragian::bridge::{AppOp, AppRequest, RemoteAppPort, ENDS, PATHS, PURPOSE};
use systemiragian::circuit::Forwards;
use systemiragian::core::{DeskAdapter, Fut, MemnetReply, RemoteStatus};
use systemiragian::errors::RefusalCode;
use systemiragian::lesson::{self, Lesson, LocalGraph};

use mock_desk::{configure, deps, stub, MockDesk, GRAPH_ID};

const MODEL: &str = include_str!("../../sysml-models/models/root-inkmiragian.sysml");

#[test]
fn ver_132_the_root_part_has_the_four_ends_and_the_eight_paths() {
    let root = MODEL
        .split_once("\n  part inkmiragian {")
        .expect("the root part")
        .1;
    assert!(root.contains(&format!("doc /* {PURPOSE} */")), "{PURPOSE}");
    for end in ENDS {
        assert!(root.contains(&format!("part {end} : ")), "{end}");
    }
    for p in PATHS {
        let line = format!(
            "connection {} : SystemiragianDeskAdapters::BridgePath connect {} to {};",
            p.name, p.from, p.to
        );
        assert!(root.contains(&line), "{line}");
        for side in [p.from, p.to] {
            let end = side.split('.').next().unwrap();
            assert!(ENDS.contains(&end), "{side}");
        }
    }
    assert_eq!(root.matches("\n    connection ").count(), PATHS.len());
}

#[test]
fn ver_133_unsupported_operations_refuse_with_named_codes() {
    use AppOp::*;
    assert_eq!(RemoteAppPort::SolidCraft.host_desk(), DeskId::Solidleaf);
    assert_eq!(RemoteAppPort::PcbCraft.host_desk(), DeskId::Copperleaf);
    let table = |app: RemoteAppPort| -> Vec<(AppOp, Option<&'static str>)> {
        AppOp::ALL
            .iter()
            .map(|op| (*op, app.refusal(*op).map(|r| r.code.as_str())))
            .collect()
    };
    let solid = Some("solidleafFaceUnavailable");
    let copper = Some("copperleafFaceUnavailable");
    let save = Some("saveForbidden");
    assert_eq!(
        table(RemoteAppPort::SolidCraft),
        [
            (Read, None),
            (LoadSavedDeskState, solid),
            (Render, solid),
            (Check, None),
            (NetlistCompare, solid),
            (PreviewUpdate, solid),
            (ApplyUpdate, solid),
            (ExportForReview, None),
            (Edit, solid),
            (ChangeDeskRecord, save),
        ]
    );
    assert_eq!(
        table(RemoteAppPort::PcbCraft),
        [
            (Read, None),
            (LoadSavedDeskState, copper),
            (Render, None),
            (Check, None),
            (NetlistCompare, None),
            (PreviewUpdate, None),
            (ApplyUpdate, None),
            (ExportForReview, None),
            (Edit, copper),
            (ChangeDeskRecord, save),
        ]
    );
}

#[tokio::test]
async fn ver_133_a_refused_operation_leaves_the_working_copy_as_it_was() {
    let dir = tempfile::tempdir().unwrap();
    let project = dir.path().join("board.pc");
    std::fs::write(&project, "working copy").unwrap();
    let d = deps(dir.path(), &[]);
    let request = AppRequest {
        file_path: project.to_string_lossy().into_owned(),
        doc_key: "board".to_owned(),
        ..Default::default()
    };
    let mut forwards = Forwards::new();
    for app in RemoteAppPort::ALL {
        for op in AppOp::ALL {
            let Some(refused) = app.refusal(op) else {
                continue;
            };
            let e = app.run(&d, &mut forwards, op, &request).await.unwrap_err();
            assert_eq!(e.refusal_code(), Some(refused.code), "{app:?} {op:?}");
        }
    }
    assert_eq!(std::fs::read_to_string(&project).unwrap(), "working copy");
}

/// A desk with a lesson interface, which no real face models yet.
struct LessonDesk {
    graph: &'static str,
    lessons: Vec<Lesson>,
    staged: std::sync::Mutex<Vec<Value>>,
}

impl DeskAdapter for LessonDesk {
    fn id(&self) -> &'static str {
        "solidleaf"
    }
    fn graph_id(&self) -> Fut<'_, MemnetReply> {
        let stdout = format!("@GRAPH: {}|\n", self.graph);
        Box::pin(async move {
            Ok(MemnetReply {
                exit_code: 0,
                stdout,
                stderr: String::new(),
            })
        })
    }
    fn applied_path(&self, file: &str) -> String {
        file.to_owned()
    }
    fn stamp_path(&self) -> String {
        String::new()
    }
    fn read_only_calls(&self) -> &'static [&'static str] {
        &[]
    }
    fn status<'a>(&'a self, _file: &'a str) -> Fut<'a, RemoteStatus> {
        unreachable!()
    }
    fn export_file<'a>(&'a self, _file: &'a str) -> Fut<'a, Vec<u8>> {
        unreachable!()
    }
    fn list_files(&self) -> Fut<'_, Vec<String>> {
        unreachable!()
    }
    fn call_tool<'a>(&'a self, _name: &'a str, _args: Map<String, Value>) -> Fut<'a, Value> {
        unreachable!()
    }
    fn read_lessons(&self) -> Fut<'_, Vec<Lesson>> {
        Box::pin(async { Ok(self.lessons.clone()) })
    }
    fn stage_proposal<'a>(&'a self, proposal: &'a Value) -> Fut<'a, Value> {
        self.staged.lock().unwrap().push(proposal.clone());
        Box::pin(async { Ok(json!({ "proposalId": "p1" })) })
    }
}

fn reply(stdout: &str) -> Value {
    json!({ "exit_code": 0, "stdout": stdout, "stderr": "" })
}

#[tokio::test]
async fn ink_r140_lessons_move_unchanged_as_proposals_through_the_users_own_graph() {
    let dir = tempfile::tempdir().unwrap();
    let d = deps(dir.path(), &[]);
    configure(&d, &json!({ "memnetGraphId": GRAPH_ID }));
    let sysmledge = MockDesk::new("sysmledge");
    let graph = LocalGraph {
        sysmledge: &sysmledge,
        dir: &d.account.dir,
        session: "lessons-session",
    };
    let mut desk = LessonDesk {
        graph: GRAPH_ID,
        lessons: vec![Lesson {
            key: "k1".to_owned(),
            text: "check the footprint first".to_owned(),
        }],
        staged: Default::default(),
    };

    // Toward SysMLEdge: a proposal, and no MemNet write.
    assert_eq!(lesson::from_desk(&graph, &desk).await.unwrap(), 1);
    assert_eq!(
        sysmledge.staged.lock().unwrap().as_slice(),
        [json!({ "kind": "lesson", "key": "k1", "text": "check the footprint first" })]
    );
    assert!(sysmledge.take().is_empty());

    sysmledge.expect([reply(
        "@ROW: 0|{\"text\":\"as it is held\"}\n@STAT: read_cursor|-\n",
    )]);
    lesson::to_desk(&graph, &desk, "k1").await.unwrap();
    assert_eq!(
        desk.staged.lock().unwrap().as_slice(),
        [json!({ "kind": "lesson", "key": "k1", "text": "as it is held" })]
    );
    sysmledge.take();

    // Either desk holding a graph that is not the user's own: nothing is read or staged.
    for (sysmledge_graph, desk_graph) in [
        ("someone-elses-graph", GRAPH_ID),
        (GRAPH_ID, "someone-elses-graph"),
    ] {
        sysmledge.serve_graph(sysmledge_graph);
        desk.graph = desk_graph;
        let graph = LocalGraph {
            sysmledge: &sysmledge,
            dir: &d.account.dir,
            session: "lessons-session",
        };
        for e in [
            lesson::to_desk(&graph, &desk, "k1").await.unwrap_err(),
            lesson::from_desk(&graph, &desk).await.unwrap_err(),
        ] {
            assert_eq!(
                e.refusal_code(),
                Some(RefusalCode::MemnetUnavailable),
                "{e}"
            );
        }
        assert_eq!(desk.staged.lock().unwrap().len(), 1);
        assert_eq!(sysmledge.staged.lock().unwrap().len(), 1);
        assert!(sysmledge.take().is_empty());
    }
}

#[tokio::test]
async fn ink_r140_an_unavailable_sysmledge_desk_refuses_and_stages_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let d = deps(dir.path(), &[]);
    configure(&d, &json!({ "memnetGraphId": GRAPH_ID }));
    let sysmledge = systemiragian::adapters::unavailable::Unavailable(
        *systemiragian::adapters::spec_of("sysmledge").unwrap(),
    );
    let graph = LocalGraph {
        sysmledge: &sysmledge,
        dir: &d.account.dir,
        session: "lessons-session",
    };
    let desk = MockDesk::new("solidleaf");
    for e in [
        lesson::to_desk(&graph, &desk, "k1").await.unwrap_err(),
        lesson::from_desk(&graph, &desk).await.unwrap_err(),
    ] {
        assert_eq!(
            e.refusal_code(),
            Some(RefusalCode::SysmledgeFaceUnavailable),
            "{e}"
        );
    }
    assert!(desk.staged.lock().unwrap().is_empty());
}

#[tokio::test]
async fn ink_r140_a_desk_with_no_lesson_interface_refuses_and_stages_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let d = deps(dir.path(), &[]);
    configure(&d, &json!({ "memnetGraphId": GRAPH_ID }));
    let sysmledge = MockDesk::new("sysmledge");
    let graph = LocalGraph {
        sysmledge: &sysmledge,
        dir: &d.account.dir,
        session: "lessons-session",
    };
    for spec in systemiragian::adapters::ADAPTERS {
        if spec.desk == DeskId::Sysmledge {
            continue;
        }
        let desk = systemiragian::adapters::unavailable::Unavailable(*spec);
        let e = lesson::from_desk(&graph, &desk).await.unwrap_err();
        assert!(e.refusal_code().is_some(), "{e}");
    }
    assert!(sysmledge.staged.lock().unwrap().is_empty());
}

#[cfg(unix)]
#[tokio::test]
async fn ver_133_supported_operations_run_without_a_human_and_change_no_record() {
    let golden: Value = serde_json::from_str(include_str!("golden/circuit.json")).unwrap();
    let run = &golden["runs"][0];
    let work = tempfile::tempdir().unwrap();
    let project = work.path().join("board");
    for (name, text) in run["files"].as_object().unwrap() {
        let file = project.join(name);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(file, text.as_str().unwrap()).unwrap();
    }
    let config = work.path().join("pcbcraft.json");
    std::fs::write(&config, run["config"].to_string()).unwrap();
    let pcbcraft = stub(work.path(), "stub-pcbcraft.mjs", &config);

    std::fs::create_dir_all(work.path().join("mech")).unwrap();
    let document = work.path().join("mech").join("hinge.sc");
    let golden: Value = serde_json::from_str(include_str!("golden/mechanism.json")).unwrap();
    std::fs::write(&document, golden["file"].as_str().unwrap()).unwrap();
    let config = work.path().join("solidcraft.json");
    let mut cad = golden["runs"][0]["config"].clone();
    cad["urdf"] = json!("<robot name=\"hinge\"/>");
    std::fs::write(&config, cad.to_string()).unwrap();
    let solidcraft = stub(work.path(), "stub-solidcraft.mjs", &config);

    // No desk is configured: these operations need neither, so none can change a record.
    let d = deps(
        work.path(),
        &[
            ("PCBCRAFT_CLI", pcbcraft.to_str().unwrap()),
            ("SOLIDCRAFT_CLI", solidcraft.to_str().unwrap()),
        ],
    );
    let mut forwards = Forwards::new();
    let request = |file: &std::path::Path| AppRequest {
        file_path: file.to_string_lossy().into_owned(),
        doc_key: "doc".to_owned(),
        export_to: Some(work.path().join("review").to_string_lossy().into_owned()),
        ..Default::default()
    };
    for (app, file, op) in [
        (RemoteAppPort::PcbCraft, &project, AppOp::Read),
        (RemoteAppPort::PcbCraft, &project, AppOp::Check),
        (RemoteAppPort::SolidCraft, &document, AppOp::Read),
        (RemoteAppPort::SolidCraft, &document, AppOp::ExportForReview),
    ] {
        let done = app.run(&d, &mut forwards, op, &request(file)).await;
        assert!(done.is_ok(), "{app:?} {op:?}: {done:?}");
    }
    assert!(work.path().join("review/review.urdf").is_file());
    assert_eq!(
        std::fs::read_to_string(&document).unwrap(),
        golden["file"].as_str().unwrap()
    );
}
