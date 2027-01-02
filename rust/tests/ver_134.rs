//! VER-134 (INK-R166): no MemNet gateway address, credential or private network anywhere in the program, its settings,
//! its environment names or its default URLs, and MemNet operations connect to no other host than a desk's face.

#[path = "common/desk.rs"]
mod support;

use std::path::Path;

use serde_json::json;
use support::*;
use systemiragian::errors::RefusalCode;

/// What only a gateway or a private network would bring in, in lower case.
const BANNED: &[&str] = &[
    "systemiragian_gateway",
    "gatewayurl",
    "gatewaytoken",
    "memnethostallowlist",
    "memnet gateway",
    "memnetendpoint",
    "tailnet",
    "tailscale",
    "ts.net",
    "100.64.",
    "fd7a:115c",
    "wireguard",
];

fn check(what: &str, bytes: &[u8]) {
    let lower = bytes.to_ascii_lowercase();
    for banned in BANNED {
        assert!(
            !lower.windows(banned.len()).any(|w| w == banned.as_bytes()),
            "{what} holds {banned}"
        );
    }
}

fn sources(dir: &Path) {
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            sources(&path);
        } else {
            let text = std::fs::read(&path).unwrap();
            check(&path.display().to_string(), &text);
            // Too short to look for in a binary, whose symbol names hold it by chance.
            assert!(
                !text.to_ascii_lowercase().windows(3).any(|w| w == b"vpn"),
                "{} holds vpn",
                path.display()
            );
        }
    }
}

#[test]
fn ver_134_the_binary_the_settings_and_the_refusal_codes_name_no_gateway() {
    // Everything compiled in: the code, the tool list, the usage text and the default URLs.
    sources(&Path::new(env!("CARGO_MANIFEST_DIR")).join("src"));
    let program = env!("CARGO_BIN_EXE_systemiragian");
    check("the binary", &std::fs::read(program).unwrap());
    for code in RefusalCode::ALL.iter().map(|c| c.as_str()) {
        check("a refusal code", code.as_bytes());
    }
}

#[tokio::test]
async fn ver_134_memnet_operations_open_no_connection_of_their_own() {
    let work = tempfile::tempdir().unwrap();
    // The old settings, were anything still to read them, would lead here.
    let old = Silent::start();
    let url = old.url();
    let d = deps(
        work.path(),
        &[
            ("SYSTEMIRAGIAN_GATEWAY_URL", url.as_str()),
            ("SYSTEMIRAGIAN_GATEWAY_TOKEN", "old-credential-0001"),
        ],
    );
    configure(&d, &json!({ "gatewayUrl": url, "memnetGraphId": GRAPH_ID }));
    let sysmledge = systemiragian::adapters::unavailable::Unavailable(
        *systemiragian::adapters::spec_of("sysmledge").unwrap(),
    );
    let refused = systemiragian::memnet::own_graph(&sysmledge, &d.account.dir)
        .await
        .unwrap_err();
    assert_eq!(
        refused.refusal_code(),
        Some(RefusalCode::SysmledgeFaceUnavailable)
    );
    let file = work.path().join("hinge.sc");
    std::fs::write(&file, r#"{"format":"solidcraft/107"}"#).unwrap();
    let write = systemiragian::mechanism::Input {
        file_path: file.to_string_lossy().into_owned(),
        doc_key: "hinge".to_owned(),
        ..Default::default()
    };
    let refused = systemiragian::mechanism::digest(&d, &write)
        .await
        .unwrap_err();
    assert_eq!(
        refused.refusal_code(),
        Some(RefusalCode::SolidleafFaceUnavailable)
    );
    assert_eq!(old.connections(), 0);
}
