//! VER-118 and the own-graph checks of the shared MemNet gateway.

#[path = "common/gateway.rs"]
mod support;

use serde_json::json;
use support::*;
use systemiragian::errors::{Error, RefusalCode};
use systemiragian::gateway::Gateway as Client;

async fn open(deps: &systemiragian::app::Deps) -> Result<Client, Error> {
    Client::open(&deps.env, &deps.account.dir, deps.account.store.as_ref()).await
}

fn code(r: Result<Client, Error>) -> RefusalCode {
    match r {
        Ok(_) => panic!("not refused"),
        Err(e) => {
            assert!(!e.to_string().contains(TOKEN), "{e}");
            e.refusal_code().unwrap_or_else(|| panic!("{e}"))
        }
    }
}

#[tokio::test]
async fn ver_118_a_missing_url_or_credential_opens_no_connection() {
    let silent = Silent::start();
    let url = silent.url();
    let dir = tempfile::tempdir().unwrap();
    for env in [
        vec![("SYSTEMIRAGIAN_GATEWAY_TOKEN", TOKEN)],
        vec![
            ("SYSTEMIRAGIAN_GATEWAY_TOKEN", TOKEN),
            ("SYSTEMIRAGIAN_GATEWAY_URL", ""),
        ],
    ] {
        let d = deps(dir.path(), &env);
        configure(&d, &json!({ "gatewayUrl": "" }));
        assert_eq!(code(open(&d).await), RefusalCode::GatewayUrlUnset);
    }
    for env in [
        vec![("SYSTEMIRAGIAN_GATEWAY_URL", url.as_str())],
        vec![
            ("SYSTEMIRAGIAN_GATEWAY_URL", url.as_str()),
            ("SYSTEMIRAGIAN_GATEWAY_TOKEN", ""),
        ],
    ] {
        let d = deps(dir.path(), &env);
        assert_eq!(code(open(&d).await), RefusalCode::GatewayCredentialUnset);
    }
    assert_eq!(silent.connections(), 0);
}

#[tokio::test]
async fn the_environment_wins_over_the_configuration() {
    let configured = Silent::start();
    let gateway = Gateway::start(GRAPH_ID);
    let dir = tempfile::tempdir().unwrap();
    let d = deps(
        dir.path(),
        &[
            ("SYSTEMIRAGIAN_GATEWAY_URL", &gateway.url),
            ("SYSTEMIRAGIAN_GATEWAY_TOKEN", TOKEN),
        ],
    );
    configure(
        &d,
        &json!({ "gatewayUrl": configured.url(), "memnetGraphId": GRAPH_ID,
                 "memnetHostAllowlist": ["127.0.0.1"] }),
    );
    let client = open(&d).await.unwrap();
    assert_eq!(client.target(), gateway.url);
    let sent = gateway.take();
    assert_eq!(sent.len(), 1);
    assert_eq!(
        sent[0].authorization.as_deref(),
        Some(format!("Bearer {TOKEN}").as_str())
    );
    assert_eq!(configured.connections(), 0);
}

#[tokio::test]
async fn a_host_outside_the_allowlist_is_not_connected() {
    let silent = Silent::start();
    let dir = tempfile::tempdir().unwrap();
    let d = deps(dir.path(), &[("SYSTEMIRAGIAN_GATEWAY_TOKEN", TOKEN)]);
    configure(
        &d,
        &json!({ "gatewayUrl": silent.url(), "memnetGraphId": GRAPH_ID,
                 "memnetHostAllowlist": ["memnet.example.ts.net"] }),
    );
    assert_eq!(code(open(&d).await), RefusalCode::NonLoopbackHost);
    for list in [json!(null), json!([])] {
        configure(
            &d,
            &json!({ "gatewayUrl": silent.url(), "memnetGraphId": GRAPH_ID, "memnetHostAllowlist": list }),
        );
        assert_eq!(code(open(&d).await), RefusalCode::NonLoopbackHost);
    }
    for url in ["https://example.com/gateway", "http://example.com/gateway"] {
        configure(&d, &json!({ "gatewayUrl": url, "memnetGraphId": GRAPH_ID }));
        open(&d).await.map(|_| ()).unwrap_err();
    }
    assert_eq!(silent.connections(), 0);
}

#[tokio::test]
async fn another_graph_id_stops_before_any_read_or_write() {
    let gateway = Gateway::start("somebody-elses-graph");
    let dir = tempfile::tempdir().unwrap();
    let d = deps(dir.path(), &[("SYSTEMIRAGIAN_GATEWAY_TOKEN", TOKEN)]);
    configure(
        &d,
        &json!({ "gatewayUrl": gateway.url, "memnetGraphId": GRAPH_ID,
                 "memnetHostAllowlist": ["127.0.0.1"] }),
    );
    assert_eq!(code(open(&d).await), RefusalCode::MemnetUnavailable);
    let sent = gateway.take();
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].args, ["graph", "id"]);

    // With no expected graph id nothing is connected at all.
    configure(
        &d,
        &json!({ "gatewayUrl": gateway.url, "memnetHostAllowlist": ["127.0.0.1"] }),
    );
    assert_eq!(code(open(&d).await), RefusalCode::MemnetUnavailable);
    assert!(gateway.take().is_empty());
}
