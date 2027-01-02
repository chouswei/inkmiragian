//! The desk adapters, the core and the account against a loopback mock of the online faces.

mod common;

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use common::*;
use serde_json::{json, Map, Value};
use systemiragian::account::{
    self, known_desks, login_with_account_token, login_with_desk_key, resolve_desk, AccountDeps,
    DeskKeyLogin, LinkKind, ResolvedDesk,
};
use systemiragian::adapters::atelier::{self, AtelierOpts};
use systemiragian::adapters::solidleaf::{self, SolidleafDigestProposal};
use systemiragian::adapters::{self, copperleaf_circuit, ATELIER_KEY_NAME, ATELIER_TICKET_NAME};
use systemiragian::app::{desk_op, Deps, DeskOp, RepoFs, RepoRunner};
use systemiragian::config::DeskLink;
use systemiragian::errors::{Error, RefusalCode};
use systemiragian::store::{FileSecretStore, SecretStore};

const KEY: &str = "desk-key-good-0001";

fn account(dir: &std::path::Path) -> AccountDeps {
    AccountDeps {
        dir: dir.to_owned(),
        store: Box::new(FileSecretStore::new(dir.join("secrets"))),
        http: account::http_client().unwrap(),
        say: Arc::new(|_| {}),
    }
}

fn link(d: &AccountDeps, desk: &str, adapter: &str, face: &str, project: Option<&str>) {
    login_with_desk_key(
        d,
        &DeskKeyLogin {
            desk,
            adapter,
            face_url: face,
            key: KEY,
            project_id: project,
        },
    )
    .unwrap();
}

fn resolved(adapter: &str, face: &str, bearer: &str) -> ResolvedDesk {
    ResolvedDesk {
        link: DeskLink {
            desk: adapter.to_owned(),
            adapter: adapter.to_owned(),
            face_url: face.to_owned(),
            project_id: Some("proj1".to_owned()),
            extra: Map::new(),
        },
        bearer: bearer.to_owned(),
        kind: LinkKind::Legacy,
    }
}

fn code<T>(r: Result<T, Error>) -> RefusalCode {
    match r {
        Ok(_) => panic!("not refused"),
        Err(e) => e.refusal_code().unwrap_or_else(|| panic!("{e}")),
    }
}

fn object(v: Value) -> Map<String, Value> {
    v.as_object().cloned().unwrap()
}

fn deps(root: &std::path::Path, repo: std::path::PathBuf) -> Deps {
    Deps {
        fs: RepoFs { root: repo.clone() },
        run: RepoRunner { root: repo },
        account: account(&root.join("cfg")),
        env: Default::default(),
    }
}

fn call(tool: &str, args_json: &str) -> DeskOp {
    DeskOp::Call {
        tool: tool.to_owned(),
        args_json: args_json.to_owned(),
    }
}

#[tokio::test]
async fn sysmledge_relays_reads_with_its_own_project_and_redacts() {
    let mock = Mock::start(|_, args, r| ok(json!({"args": args, "echo": r.authorization})));
    let dir = tempfile::tempdir().unwrap();
    let d = deps(dir.path(), dir.path().to_owned());
    link(&d.account, "legacy", "sysmledge", &mock.base, Some("proj1"));

    let out = desk_op(
        &d,
        "legacy",
        call("gql", r#"{"q":"x","projectId":"other"}"#),
    )
    .await
    .unwrap();
    assert_eq!(out["args"], json!({"q": "x", "projectId": "proj1"}));
    assert!(!out.to_string().contains(KEY), "{out}");
    let sent = mock.requests();
    assert!(sent
        .iter()
        .all(|r| r.authorization.as_deref() == Some(&format!("Bearer {KEY}"))));

    // Refused before any request.
    let before = mock.requests().len();
    for tool in ["saveDesk", "exportDesk", "stageEdit"] {
        let r = desk_op(&d, "legacy", call(tool, "{}")).await;
        assert_eq!(code(r), RefusalCode::NotReadOnly, "{tool}");
    }
    let r = desk_op(&d, "legacy", call("gql", r#"{"branch":"main"}"#)).await;
    assert_eq!(code(r), RefusalCode::Usage);
    assert_eq!(mock.requests().len(), before);
}

#[tokio::test]
async fn sysmledge_maps_refusals_and_retries_a_busy_desk() {
    let busy = AtomicUsize::new(0);
    let mock = Mock::start(move |name, _, _| match name {
        "ask" => ("Invalid arguments: need q".to_owned(), true),
        "pin_map" => refused(json!({"code": "unauthorized"})),
        _ if busy.fetch_add(1, Ordering::SeqCst) == 0 => {
            refused(json!({"code": "temporarily_unavailable"}))
        }
        _ => ok(json!({"ok": 1})),
    });
    let dir = tempfile::tempdir().unwrap();
    let d = deps(dir.path(), dir.path().to_owned());
    link(&d.account, "legacy", "sysmledge", &mock.base, Some("proj1"));
    let r = desk_op(&d, "legacy", call("ask", "{}")).await;
    assert_eq!(code(r), RefusalCode::InvalidArguments);
    let r = desk_op(&d, "legacy", call("pin_map", "{}")).await;
    assert_eq!(code(r), RefusalCode::EntitlementDenied);
    let out = desk_op(&d, "legacy", call("guide", "{}")).await.unwrap();
    assert_eq!(out, json!({"ok": 1}));

    link(&d.account, "bad", "sysmledge", &mock.base, None);
    d.account
        .store
        .set("desk:bad", "rejected-desk-key")
        .unwrap();
    let e = desk_op(&d, "bad", call("gql", "{}")).await.unwrap_err();
    assert_eq!(e.refusal_code(), Some(RefusalCode::TokenExpired));
    assert!(!e.to_string().contains("rejected-desk-key"), "{e}");
}

#[tokio::test]
async fn datumleaf_sends_no_credential_and_refuses_writes_and_sync() {
    let mock = Mock::start(|name, args, _| ok(json!({"tool": name, "args": args})));
    let dir = tempfile::tempdir().unwrap();
    let d = deps(dir.path(), dir.path().to_owned());
    let face = format!("{}/mcp", mock.base);
    link(&d.account, "parts", "datumleaf", &face, None);

    for tool in ["prepare_write", "submit_write", "not_a_tool"] {
        let r = desk_op(&d, "parts", call(tool, "{}")).await;
        assert_eq!(code(r), RefusalCode::NotReadOnly, "{tool}");
    }
    let client = adapters::connect(&resolved("datumleaf", &face, KEY), d.account.store.as_ref())
        .await
        .unwrap();
    let file = "models/Root.sysml";
    let no_export = RefusalCode::DatumleafExportUnavailable;
    assert_eq!(code(client.status(file).await.map(|_| ())), no_export);
    assert_eq!(code(client.export_file(file).await), no_export);
    assert_eq!(code(client.list_files().await), no_export);
    let out = desk_op(&d, "parts", call("cite", r#"{"id":"x"}"#))
        .await
        .unwrap();
    assert_eq!(out, json!({"tool": "cite", "args": {"id": "x"}}));
    assert_eq!(mock.tool_calls().len(), 1);
    assert!(mock.requests().iter().all(|r| r.authorization.is_none()));
}

/// INK-R154, R155, R158, VER-125, VER-126, VER-129: no face, so no operation connects or reads a credential.
#[tokio::test]
async fn desks_without_a_face_refuse_every_operation_with_their_own_code() {
    let mock = Mock::start(|_, _, _| ok(json!({})));
    let dir = tempfile::tempdir().unwrap();
    let d = deps(dir.path(), dir.path().to_owned());
    for (adapter, want) in [
        ("solidleaf", RefusalCode::SolidleafFaceUnavailable),
        ("copperleaf", RefusalCode::CopperleafFaceUnavailable),
        ("syngraph", RefusalCode::SyngraphFaceUnavailable),
    ] {
        link(&d.account, adapter, adapter, &mock.base, None);
        let file = "models/Root.sysml".to_owned();
        for op in [
            DeskOp::Status { file: file.clone() },
            DeskOp::Diff { file: file.clone() },
            call("rev_status", "{}"),
        ] {
            assert_eq!(code(desk_op(&d, adapter, op).await), want, "{adapter}");
        }
        let client = adapters::connect(
            &resolved(adapter, &mock.base, KEY),
            d.account.store.as_ref(),
        )
        .await
        .unwrap();
        assert_eq!(code(client.list_files().await), want);
        assert_eq!(code(client.read_graph(None).await.map(|_| ())), want);
        assert_eq!(code(client.stage_proposal(&json!({})).await), want);
        assert_eq!(code(client.call_tool("guide", Map::new()).await), want);
    }
    assert!(mock.requests().is_empty());
}

/// INK-R157, VER-128: Endleaf relays its read tools with its own key; it has no export.
#[tokio::test]
async fn endleaf_relays_reads_only() {
    let mock = Mock::start(|name, _, _| ok(json!({"tool": name})));
    let dir = tempfile::tempdir().unwrap();
    let d = deps(dir.path(), dir.path().to_owned());
    link(
        &d.account,
        "docs",
        "endleaf",
        &format!("{}/mcp", mock.base),
        None,
    );
    d.account.store.set("desk:docs", KEY).unwrap();
    let out = desk_op(&d, "docs", call("guide", "{}")).await.unwrap();
    assert_eq!(out, json!({"tool": "guide"}));
    let r = desk_op(&d, "docs", call("saveDocument", "{}")).await;
    assert_eq!(code(r), RefusalCode::NotReadOnly);
    let file = "models/Root.sysml".to_owned();
    let r = desk_op(&d, "docs", DeskOp::Status { file }).await;
    assert_eq!(code(r), RefusalCode::EndleafExportUnavailable);
    assert_eq!(mock.tool_calls().len(), 1);
}

/// INK-R153, VER-124: Atelier relays four read tools with the desk key; the ticket is redacted from the reply.
#[tokio::test]
async fn atelier_desk_relays_reads_only() {
    let mock = Mock::start(|_, _, _| ok(json!({"rows": ["ticket-value-1"]})));
    let dir = tempfile::tempdir().unwrap();
    let d = deps(dir.path(), dir.path().to_owned());
    link(
        &d.account,
        "atelier",
        "atelier",
        &format!("{}/mcp", mock.base),
        None,
    );
    d.account.store.set("desk:atelier", KEY).unwrap();
    d.account
        .store
        .set("desk:atelier-ticket", "ticket-value-1")
        .unwrap();
    for tool in ["search", "read", "traverse", "changes"] {
        let out = desk_op(&d, "atelier", call(tool, "{}")).await.unwrap();
        assert!(!out.to_string().contains("ticket-value-1"), "{out}");
    }
    let r = desk_op(&d, "atelier", call("write", "{}")).await;
    assert_eq!(code(r), RefusalCode::NotReadOnly);
    let r = desk_op(
        &d,
        "atelier",
        DeskOp::Diff {
            file: "a".to_owned(),
        },
    )
    .await;
    assert_eq!(code(r), RefusalCode::AtelierExportUnavailable);
    assert_eq!(mock.tool_calls().len(), 4);
}

#[tokio::test]
async fn atelier_reads_only_and_sends_the_ticket_only_off_the_shared_session() {
    let mock = Mock::start(|_, args, _| match args["session"].as_str() {
        Some("closed") => refused(
            json!({"ok": false, "error": {"code": "forbidden", "message": "no ticket-value-1"}}),
        ),
        _ => ok(json!({"rows": []})),
    });
    let dir = tempfile::tempdir().unwrap();
    let store = FileSecretStore::new(dir.path());
    let face = format!("{}/mcp", mock.base);
    let opts = |session| AtelierOpts {
        face_url: Some(&face),
        ticket: None,
        session: Some(session),
    };
    let r = atelier::connect(&store, opts("shared")).await;
    assert_eq!(code(r.map(|_| ())), RefusalCode::NotLoggedIn);
    store.set(ATELIER_KEY_NAME, "atelier-key-1").unwrap();
    assert!(atelier::connect(&store, opts("mine")).await.is_err());
    assert!(
        mock.requests().is_empty(),
        "nothing is sent without a ticket"
    );

    store.set(ATELIER_TICKET_NAME, "ticket-value-1").unwrap();
    let a = atelier::connect(&store, opts("mine")).await.unwrap();
    assert_eq!(
        code(a.call("write", Map::new()).await),
        RefusalCode::NotReadOnly
    );
    a.call("read", object(json!({"session": "shared", "ticket": "x"})))
        .await
        .unwrap();
    a.call("changes", object(json!({"session": "mine"})))
        .await
        .unwrap();
    let e = a
        .call("read", object(json!({"session": "closed"})))
        .await
        .unwrap_err();
    assert!(!e.to_string().contains("ticket-value-1"), "{e}");
    let calls = mock.tool_calls();
    assert_eq!(calls[0].1, json!({"session": "shared"}));
    assert_eq!(calls[1].1["ticket"], "ticket-value-1");
}

#[tokio::test]
async fn solidleaf_stages_a_proposal_a_human_must_save() {
    let mock = Mock::start(|name, args, _| match name {
        "rev_status" => ok(json!({"rev": "r7"})),
        _ if args["baseRev"] == "old" => refused(json!({"code": "staleBase"})),
        _ => ok(json!({"proposalId": "p1"})),
    });
    let s = solidleaf::connect(&resolved("solidleaf", &mock.base, KEY))
        .await
        .unwrap();
    assert_eq!(s.base_rev("proj1").await.unwrap(), "r7");
    let mut p = SolidleafDigestProposal {
        project_id: "proj1".to_owned(),
        base_rev: "r7".to_owned(),
        doc_key: "doc".to_owned(),
        source_sha256: "a".repeat(64),
        canonical_graph_hash: "b".repeat(64),
        solidcraft_version: "1".to_owned(),
        cad_format_version: "1".to_owned(),
        digest_schema_version: "1",
        human_save_required: true,
    };
    assert_eq!(s.stage(&p, vec![], vec![]).await.unwrap(), "p1");
    assert_eq!(mock.tool_calls()[1].1["humanSaveRequired"], true);
    p.base_rev = "old".to_owned();
    assert_eq!(
        code(s.stage(&p, vec![], vec![]).await),
        RefusalCode::StaleDeskBase
    );
}

#[tokio::test]
async fn copperleaf_reads_the_saved_baseline_and_stages_only_on_the_current_rev() {
    let mock = Mock::start(|name, _, r| match name {
        "rev_status" => ok(json!({"rev": "r7"})),
        "read_circuit_digest" => ok(json!({
            "currentRev": "r7",
            "savedProposals": [
                {"proposalKind": "readBack", "docKey": "doc", "findings": [1],
                 "circuitSnapshot": "{\"a\":1}", "boardSnapshot": "{}", "bomSnapshot": "{}"},
                {"proposalKind": "forwardUpdate", "docKey": "doc"},
            ],
            "deskElements": {"echo": r.authorization},
        })),
        "stage_digest_proposal" => ok(json!({"proposalId": "p1"})),
        _ => refused(json!({"code": "roleDenied"})),
    });
    let c = copperleaf_circuit::connect(&resolved("copperleaf", &mock.base, KEY))
        .await
        .unwrap();
    let b = c.read("proj1", "doc").await.unwrap();
    assert_eq!(b.saved.unwrap()["circuitSnapshot"], json!({"a": 1}));
    assert_eq!(b.saved_findings, [json!(1)]);
    assert!(!b.desk.unwrap().to_string().contains(KEY));
    assert_eq!(
        code(c.proposal("proj1", "p1").await),
        RefusalCode::EntitlementDenied
    );
    let proposal =
        |rev: &str| object(json!({"projectId": "proj1", "docKey": "doc", "baseRev": rev}));
    assert_eq!(c.stage(proposal("r7")).await.unwrap(), "p1");
    assert_eq!(
        code(c.stage(proposal("r6")).await),
        RefusalCode::StaleDeskBase
    );
    let staged: Vec<_> = mock
        .tool_calls()
        .into_iter()
        .filter(|c| c.0 == "stage_digest_proposal")
        .collect();
    assert_eq!(staged.len(), 1);
    assert_eq!(staged[0].1["generatedPackage"], "circuitDigest/doc");
}

#[tokio::test]
async fn account_sign_in_refresh_and_sign_out_keep_tokens_out_of_results() {
    let mock = Mock::start(sysmledge_tool);
    let dir = tempfile::tempdir().unwrap();
    let d = account(dir.path());
    let e = login_with_account_token(&d, &mock.base, "wrong-token-value".to_owned())
        .await
        .unwrap_err();
    assert_eq!(e.refusal_code(), Some(RefusalCode::TokenExpired));
    assert!(!e.to_string().contains("wrong-token-value"));

    let p = login_with_account_token(&d, &mock.base, "account-token-one".to_owned())
        .await
        .unwrap();
    assert!(!serde_json::to_string(&p).unwrap().contains("account-token"));
    assert_eq!(known_desks(&d).unwrap()[0].link.desk, "acme");
    let r = resolve_desk(&d, "acme", false).await.unwrap();
    assert_eq!(r.bearer, "account-token-one");
    // A headless sign-in has no refresh token.
    assert_eq!(code(account::refresh(&d).await), RefusalCode::TokenExpired);

    account::login(&d, &mock.base).await.unwrap();
    account::refresh(&d).await.unwrap();
    let out = account::logout(&d, None).await.unwrap();
    assert!(out.revoked);
    assert!(mock.requests().iter().any(|r| r.path == "/oauth/revoke"));
    assert_eq!(
        code(resolve_desk(&d, "acme", false).await.map(|_| ())),
        RefusalCode::NotLoggedIn
    );
}

#[tokio::test]
async fn pull_commits_on_a_new_branch_and_never_on_main() {
    let mock = Mock::start(sysmledge_tool);
    let root = tempfile::tempdir().unwrap();
    let repo = repo(root.path());
    let main = git(&repo, &["rev-parse", "main"]);
    let d = deps(root.path(), repo.clone());
    link(&d.account, "legacy", "sysmledge", &mock.base, Some("proj1"));
    let client = adapters::connect(
        &resolve_desk(&d.account, "legacy", false).await.unwrap(),
        d.account.store.as_ref(),
    )
    .await
    .unwrap();
    let opts = |dry_run| systemiragian::core::PullOpts {
        file: None,
        files: vec![],
        all: true,
        open_pr: false,
        base: None,
        title: None,
        release: None,
        dry_run,
    };
    let pull = |dry| {
        let o = opts(dry);
        let (client, d) = (&client, &d);
        async move { systemiragian::core::pull(client.as_ref(), &d.fs, &d.run, &o).await }
    };

    let dry = pull(true).await.unwrap();
    assert!(dry.dry_run && dry.commit_sha.is_none());
    assert_eq!(git(&repo, &["branch", "--show-current"]), "main");
    assert!(!repo.join("sysml-models").exists());

    std::fs::write(repo.join("dirty"), "x").unwrap();
    assert_eq!(code(pull(false).await), RefusalCode::DirtyTree);
    std::fs::remove_file(repo.join("dirty")).unwrap();

    let done = pull(false).await.unwrap();
    assert_eq!(done.branch.as_deref(), Some("desk-pull/rev0123abc"));
    assert_eq!(
        std::fs::read(repo.join("sysml-models/models/Root.sysml")).unwrap(),
        ROOT_MODEL
    );
    assert!(!repo.join("sysml-models/proposals").exists());
    assert_eq!(git(&repo, &["rev-parse", "main"]), main);
    assert_eq!(
        git(&repo, &["ls-remote", "origin", "main"])
            .split_whitespace()
            .next(),
        Some(main.as_str())
    );
    let committed = git(&repo, &["show", "--name-only", "--format=", "HEAD"]);
    assert!(!committed.contains(".sysmledge"), "{committed}");

    let verified = systemiragian::app::verify_stamp(&d.fs, &[], None).unwrap();
    assert_eq!(verified["ok"], true, "{verified}");
    std::fs::write(repo.join("sysml-models/models/Root.sysml"), "edited\n").unwrap();
    let drift = systemiragian::app::verify_stamp(&d.fs, &[], None).unwrap();
    assert_eq!(drift["code"], "stampMismatch");
}
