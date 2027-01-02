//! VER-120 and VER-131: one adapter per registered desk, checked over every `DeskId`.

mod common;

use common::*;
use serde_json::{json, Map};
use systemiragian::account::{login_with_desk_key, AccountDeps, DeskKeyLogin, ResolvedDesk};
use systemiragian::adapters::{
    self, adapter_in, check_registry, spec_of, Availability, DeskId, ADAPTERS,
};
use systemiragian::app::{desk_op, desks_list, Deps, DeskOp, RepoFs, RepoRunner};
use systemiragian::config::DeskLink;
use systemiragian::errors::RefusalCode;
use systemiragian::store::FileSecretStore;

const KEY: &str = "desk-key-under-test-0001";

fn deps(root: &std::path::Path) -> Deps {
    Deps {
        fs: RepoFs {
            root: root.to_owned(),
        },
        run: RepoRunner {
            root: root.to_owned(),
        },
        account: AccountDeps {
            dir: root.to_owned(),
            store: Box::new(FileSecretStore::new(root.join("secrets"))),
            http: systemiragian::account::http_client().unwrap(),
            say: std::sync::Arc::new(|_| {}),
        },
        env: Default::default(),
    }
}

fn link(d: &Deps, adapter: &str, face: &str) {
    login_with_desk_key(
        &d.account,
        &DeskKeyLogin {
            desk: adapter,
            adapter,
            face_url: face,
            key: KEY,
            project_id: None,
        },
    )
    .unwrap();
}

fn call(tool: &str) -> DeskOp {
    DeskOp::Call {
        tool: tool.to_owned(),
        // The Atelier desk needs a ticket off its shared session.
        args_json: r#"{"session":"shared"}"#.to_owned(),
    }
}

#[test]
fn ver_120_the_registry_and_the_adapters_match() {
    let desks: Vec<&str> = DeskId::ALL.iter().map(|d| d.as_str()).collect();
    let adapters: Vec<&str> = ADAPTERS.iter().map(|a| a.desk.as_str()).collect();
    assert_eq!(
        desks,
        [
            "sysmledge",
            "atelier",
            "solidleaf",
            "copperleaf",
            "datumleaf",
            "endleaf",
            "syngraph"
        ]
    );
    assert_eq!(check_registry(&desks, &adapters), Ok(()));

    // Removing any adapter fails and names its desk.
    for gone in &adapters {
        let rest: Vec<&str> = adapters.iter().copied().filter(|a| a != gone).collect();
        let bad = check_registry(&desks, &rest).unwrap_err();
        assert_eq!(bad, [format!("desk \"{gone}\" has no adapter")]);
    }
    // An eighth registered desk without an adapter fails, and a request to it refuses.
    let mut eight = desks.clone();
    eight.push("newleaf");
    assert_eq!(
        check_registry(&eight, &adapters).unwrap_err(),
        ["desk \"newleaf\" has no adapter"]
    );
    assert_eq!(
        adapter_in(ADAPTERS, "newleaf").unwrap_err().code,
        RefusalCode::DeskAdapterMissing
    );
    let mut twice = adapters.clone();
    twice.push("endleaf");
    assert_eq!(
        check_registry(&desks, &twice).unwrap_err(),
        ["desk \"endleaf\" has more than one adapter"]
    );
}

/// VER-131 for one desk: listed, read back or refused by name, proposal-only writes.
async fn one_desk(desk: DeskId) {
    let name = desk.as_str();
    let spec = spec_of(name).unwrap_or_else(|| panic!("{name} has no adapter"));
    let mock = Mock::start(|tool, _, _| ok(json!({"read": tool})));
    let dir = tempfile::tempdir().unwrap();
    let d = deps(dir.path());

    // Listed before it is linked, with its status.
    let row = desks_list(&d)
        .unwrap()
        .into_iter()
        .find(|r| r.desk == name)
        .unwrap_or_else(|| panic!("{name} is not listed"));
    assert_eq!(row.adapter_status, spec.availability.as_str(), "{name}");
    // Only the public Datumleaf face needs no link (INK-R39).
    assert_eq!(row.entitled, desk == DeskId::Datumleaf, "{name}");

    link(&d, name, &format!("{}/mcp", mock.base));

    // No write reaches a desk through desk_call.
    for tool in [
        "save",
        "saveDesk",
        "commit",
        "merge",
        "edit",
        "delete",
        "prepare_write",
    ] {
        let code = desk_op(&d, name, call(tool))
            .await
            .unwrap_err()
            .refusal_code();
        let want = spec.call_refusal.unwrap_or(RefusalCode::NotReadOnly);
        assert_eq!(code, Some(want), "{name} {tool}");
        assert!(!spec.read_only.contains(&tool), "{name} {tool}");
    }
    assert!(mock.tool_calls().is_empty(), "{name}");

    // Read back, or refuse with the desk's own code.
    match spec.availability {
        Availability::FaceUnavailable => {
            let code = desk_op(&d, name, call("rev_status"))
                .await
                .unwrap_err()
                .refusal_code();
            assert_eq!(code, spec.call_refusal, "{name}");
            assert_eq!(row.refusals.len(), 1, "{name}");
            assert!(mock.requests().is_empty(), "{name}");
        }
        Availability::Supported | Availability::ReadOnly => {
            let tool = spec.read_only[0];
            let out = desk_op(&d, name, call(tool)).await.unwrap();
            assert_eq!(out, json!({"read": tool}), "{name}");
        }
    }

    // A stage refuses where no proposal interface exists; it never saves.
    let resolved = ResolvedDesk {
        link: DeskLink {
            desk: name.to_owned(),
            adapter: name.to_owned(),
            face_url: format!("{}/mcp", mock.base),
            project_id: None,
            extra: Map::new(),
        },
        bearer: KEY.to_owned(),
        kind: systemiragian::account::LinkKind::Legacy,
    };
    let adapter = adapters::connect(&resolved, d.account.store.as_ref())
        .await
        .unwrap();
    assert_eq!(adapter.id(), name);
    let before = mock.tool_calls().len();
    let code = adapter
        .stage_proposal(&json!({}))
        .await
        .unwrap_err()
        .refusal_code();
    let want = spec.call_refusal.unwrap_or(RefusalCode::AdapterStub);
    assert_eq!(code, Some(want), "{name}");
    assert_eq!(mock.tool_calls().len(), before, "{name}");
}

#[tokio::test]
async fn ver_131_every_desk_is_listed_readable_or_refusing_and_proposal_only() {
    for desk in DeskId::ALL {
        one_desk(*desk).await;
    }
}

/// VER-131, VER-134: a desk's adapter is the only way to its MemNet data, and an adapter whose face offers none
/// refuses with the desk's own code.
#[tokio::test]
async fn ver_131_an_adapter_with_no_memnet_face_refuses_with_its_desk_code() {
    use systemiragian::adapters::{memnet_refusal, unavailable::Unavailable, ADAPTERS};
    use systemiragian::core::DeskAdapter as _;

    let want = [
        "sysmledgeFaceUnavailable",
        "atelierExportUnavailable",
        "solidleafFaceUnavailable",
        "copperleafFaceUnavailable",
        "datumleafExportUnavailable",
        "endleafExportUnavailable",
        "syngraphFaceUnavailable",
    ];
    for (spec, code) in ADAPTERS.iter().zip(want) {
        let desk = Unavailable(*spec);
        assert_eq!(memnet_refusal(desk.id()).code.as_str(), code);
        for refused in [
            desk.graph_id().await,
            desk.read_memnet(&[]).await,
            desk.write_working_graph(&[], "").await,
        ] {
            let e = refused.unwrap_err();
            assert_eq!(e.refusal_code().unwrap().as_str(), code);
        }
    }
}
