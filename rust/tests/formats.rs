//! The desk stamp, the store-method zip and the relay checks.

use serde_json::{json, Value};
use systemiragian::adapters::{read_only_for, DATUMLEAF_READ_ONLY, SYSMLEDGE_READ_ONLY};
use systemiragian::errors::RefusalCode;
use systemiragian::relay::{assert_relay_allowed, redact};
use systemiragian::stamp::{format_stamp, parse_stamp, stamp_sha_for, DeskStamp, StampFile};
use systemiragian::zip::{unzip_store, zip_store, ZipEntry};

fn stamp() -> DeskStamp {
    let file = |path: &str, c: &str| StampFile {
        path: path.to_owned(),
        sha256: c.repeat(64),
    };
    DeskStamp {
        project_id: "proj1".to_owned(),
        rev: "rev1".to_owned(),
        files: vec![file("b.sysml", "b"), file("a.sysml", "a")],
        desk: Some("sysmledge".to_owned()),
        stamp_version: Some(2),
        release: Some("Drone@C".to_owned()),
        ..DeskStamp::default()
    }
}

#[test]
fn a_stamp_is_written_sorted_and_read_back() {
    let text = format_stamp(&stamp()).unwrap();
    assert_eq!(
        text,
        format!(
            "projectId: proj1\nrev: rev1\ndesk: sysmledge\nstampVersion: 2\nrelease: Drone@C\nfile: a.sysml {}\nfile: b.sysml {}\n",
            "a".repeat(64),
            "b".repeat(64)
        )
    );
    let read = parse_stamp(&text.replace('\n', "\r\n")).unwrap();
    assert_eq!(
        stamp_sha_for(&read, "b.sysml"),
        Some("b".repeat(64).as_str())
    );
    assert_eq!(stamp_sha_for(&read, "c.sysml"), None);
    assert_eq!(read.release.as_deref(), Some("Drone@C"));
    assert!(parse_stamp("projectId: p\nrev: r\n").is_none());
    let mut bad = stamp();
    bad.files[0].path = "two words".to_owned();
    assert!(format_stamp(&bad).is_err());
}

#[test]
fn a_zip_round_trips_and_unsafe_entries_are_refused() {
    let entry = |name: &str| ZipEntry {
        name: name.to_owned(),
        data: b"x".to_vec(),
    };
    let files = vec![entry("a/b.sysml"), entry("c")];
    assert_eq!(unzip_store(&zip_store(&files)).unwrap(), files);
    assert!(unzip_store(&zip_store(&[])).unwrap().is_empty());
    assert!(unzip_store(b"not a zip").is_err());
    for name in ["../x", "/x", "a\\b"] {
        assert!(unzip_store(&zip_store(&[entry(name)])).is_err(), "{name}");
    }
    let mut compressed = zip_store(&files);
    compressed[8] = 8;
    assert!(unzip_store(&compressed).is_err());
    let mut truncated = zip_store(&files);
    truncated[18] = 0xff;
    assert!(unzip_store(&truncated).is_err());
}

#[test]
fn the_relay_allows_only_read_tools_and_clean_arguments() {
    let check = |adapter: &str, tool: &str, args: Value| {
        assert_relay_allowed(
            adapter,
            read_only_for(adapter),
            tool,
            args.as_object().unwrap(),
        )
        .map_err(|r| r.code)
    };
    assert_eq!(SYSMLEDGE_READ_ONLY.len(), 5);
    for tool in DATUMLEAF_READ_ONLY {
        assert_eq!(check("datumleaf", tool, json!({})), Ok(()), "{tool}");
    }
    for tool in ["prepare_write", "submit_write", "unknown"] {
        assert_eq!(
            check("datumleaf", tool, json!({})),
            Err(RefusalCode::NotReadOnly)
        );
    }
    assert_eq!(
        check("syngraph", "readProject", json!({})),
        Err(RefusalCode::AdapterStub)
    );
    for args in [
        json!({"apiKey": 1}),
        json!({"a": [{"gitUrl": 1}]}),
        json!({"q": "see github.com/x/y"}),
        json!({"q": "ghp_abcdefgh12345"}),
    ] {
        assert_eq!(
            check("sysmledge", "gql", args.clone()),
            Err(RefusalCode::Usage),
            "{args}"
        );
    }
    let out = redact(
        &json!({"a": ["Bearer held-secret-value"]}),
        &["held-secret-value"],
    )
    .unwrap();
    assert!(!out.to_string().contains("held-secret-value"), "{out}");
}
