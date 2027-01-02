//! Refusal codes (INK-R27, RefusalCode in interfaces-inkmiragian.sysml), errors, and `scrub` (INK-R17).

use std::sync::LazyLock;

use regex::Regex;
use serde::Serialize;

macro_rules! refusal_codes {
    ($($variant:ident => $code:literal,)+) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq)]
        pub enum RefusalCode {
            $($variant,)+
        }

        impl RefusalCode {
            pub const ALL: &'static [RefusalCode] = &[$(RefusalCode::$variant,)+];

            pub const fn as_str(self) -> &'static str {
                match self {
                    $(RefusalCode::$variant => $code,)+
                }
            }
        }
    };
}

refusal_codes! {
    NotLoggedIn => "notLoggedIn",
    TokenExpired => "tokenExpired",
    EntitlementDenied => "entitlementDenied",
    DirtyTree => "dirtyTree",
    LocalEditPresent => "localEditPresent",
    EmptyExport => "emptyExport",
    InsecureUrl => "insecureUrl",
    NoSuchDesk => "noSuchDesk",
    NotReadOnly => "notReadOnly",
    Usage => "usage",
    AdapterStub => "adapterStub",
    GitFailed => "gitFailed",
    StampMismatch => "stampMismatch",
    NoKeychain => "noKeychain",
    InvalidArguments => "invalidArguments",
    NotXml => "notXml",
    SessionRequired => "sessionRequired",
    SchemaMissing => "schemaMissing",
    MemnetUnavailable => "memnetUnavailable",
    NonLoopbackHost => "nonLoopbackHost", // INK-R48, INK-R49
    GraphExceedsCap => "graphExceedsCap",
    MemnetNotFound => "memnetNotFound",
    MemnetNotRunning => "memnetNotRunning", // INK-R55, INK-R58
    SolidcraftNotFound => "solidcraftNotFound",
    UnpinnedSolidcraft => "unpinnedSolidcraft",
    UnknownFormatVersion => "unknownFormatVersion",
    SolidcraftFailed => "solidcraftFailed",
    UrdfNotPrimary => "urdfNotPrimary", // INK-R79, INK-R82
    StaleDeskBase => "staleDeskBase",
    ConcurrentDeskConflict => "concurrentDeskConflict",
    SaveForbidden => "saveForbidden", // INK-R84, INK-R85
    PcbcraftNotFound => "pcbcraftNotFound",
    UnpinnedPcbcraft => "unpinnedPcbcraft",
    UnsupportedFormat => "unsupportedFormat",
    PcbcraftFailed => "pcbcraftFailed",
    SourceChanged => "sourceChanged", // INK-R87, INK-R88, INK-R89
    DocKeyConflict => "docKeyConflict",
    PendingProposalConflict => "pendingProposalConflict",
    ForwardUpdateNotSaved => "forwardUpdateNotSaved", // INK-R91, INK-R92, INK-R95
    GraphSourceMissing => "graphSourceMissing",
    StampMissing => "stampMissing",
    LegacyStamp => "legacyStamp",
    StalePull => "stalePull",
    DeskRevMoved => "deskRevMoved",
    GraphRevUnknown => "graphRevUnknown", // INK-R102, INK-R108
    NodeNotFound => "nodeNotFound",
    UnsupportedView => "unsupportedView",
    UnknownKindFilter => "unknownKindFilter",
    ViewOutputExists => "viewOutputExists", // INK-R101, INK-R105
    // The Rust build only (INK-R58, INK-R83, INK-R142, INK-R144 to R158).
    DeskAdapterMissing => "deskAdapterMissing",
    AtelierExportUnavailable => "atelierExportUnavailable",
    SolidleafFaceUnavailable => "solidleafFaceUnavailable",
    CopperleafFaceUnavailable => "copperleafFaceUnavailable",
    DatumleafExportUnavailable => "datumleafExportUnavailable",
    EndleafExportUnavailable => "endleafExportUnavailable",
    SyngraphFaceUnavailable => "syngraphFaceUnavailable",
    SysmledgeFaceUnavailable => "sysmledgeFaceUnavailable",
    NotYetPorted => "notYetPorted",
}

impl std::fmt::Display for RefusalCode {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

/// A refusal: nothing was written (INK-R31). Surfaces render it as compact JSON `{ok:false, code, message}`.
#[derive(Debug, Clone, thiserror::Error)]
#[error("{message}")]
pub struct Refusal {
    pub code: RefusalCode,
    pub message: String,
    /// INK-R105: set by a graph view refusal, which then also carries `detail` (and the kinds, when there are any).
    pub supported_kinds: Option<Vec<String>>,
}

impl Refusal {
    pub fn new(code: RefusalCode, message: impl Into<String>) -> Self {
        Refusal {
            code,
            message: message.into(),
            supported_kinds: None,
        }
    }
}

/// INK-R68: a refusal envelope from Atelier. Its texts are scrubbed by the adapter before they get here.
#[derive(Debug, Clone, thiserror::Error)]
#[error("{message}")]
pub struct AtelierError {
    pub code: String,
    pub message: String,
    pub reason: Option<String>,
    pub next_action: Option<String>,
}

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error(transparent)]
    Refusal(#[from] Refusal),
    #[error(transparent)]
    Atelier(#[from] AtelierError),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error("{0}")]
    Failed(String),
}

impl Error {
    /// The refusal code, when this error is a refusal.
    pub fn refusal_code(&self) -> Option<RefusalCode> {
        match self {
            Error::Refusal(r) => Some(r.code),
            _ => None,
        }
    }
}

// The classes mirror the JavaScript expressions: `(?-u:\b)` is its ASCII word boundary, and the space class is its `\s`.
macro_rules! space {
    () => {
        r"\t\n\x0B\x0C\r \xA0\u{1680}\u{2000}-\u{200A}\u{2028}\u{2029}\u{202F}\u{205F}\u{3000}\u{FEFF}"
    };
}

fn pattern(p: &str) -> Regex {
    Regex::new(p).expect("a fixed pattern")
}

static SECRET_SHAPE: LazyLock<Regex> = LazyLock::new(|| {
    pattern(
        r"(?-u:\b)(ghp_|gho_|ghs_|ghu_|github_pat_|glpat-|atb_|ato_|atc_|atk_|se_live_|sk-)[A-Za-z0-9_-]{8,}",
    )
});
/// `Authorization: <anything to line end>` (git and gh echo these on failure).
static AUTH_HEADER: LazyLock<Regex> = LazyLock::new(|| {
    pattern(concat!(
        r"(?-u:\b)((?i-u:authorization|x-access-token|private-token))[",
        space!(),
        r"]*[:=][",
        space!(),
        r#"]*[^\r\n",}]+"#
    ))
});
/// `Bearer <token>`.
static BEARER: LazyLock<Regex> = LazyLock::new(|| {
    pattern(concat!(
        r"(?-u:\b)((?i-u:Bearer|Basic))[",
        space!(),
        r"]+[A-Za-z0-9._~+/=-]{12,}"
    ))
});
/// `user:password@` in a URL.
static URL_USERINFO: LazyLock<Regex> = LazyLock::new(|| {
    pattern(concat!(
        r"((?-u:\b)[A-Za-z][A-Za-z0-9+.-]*://)[^",
        space!(),
        r"/@]+@"
    ))
});

/// Replaces every given secret in a text (INK-R17: no token in replies, logs or error text).
pub fn scrub(text: &str, secrets: &[&str]) -> String {
    let mut s = text.to_owned();
    for secret in secrets {
        if secret.encode_utf16().count() >= 6 {
            s = s.replace(secret, "[redacted]");
        }
    }
    let s = SECRET_SHAPE.replace_all(&s, "[redacted]");
    let s = AUTH_HEADER.replace_all(&s, "${1}: [redacted]");
    let s = BEARER.replace_all(&s, "${1} [redacted]");
    URL_USERINFO.replace_all(&s, "${1}[redacted]@").into_owned()
}

/// The compact JSON body of a refusal or failure. Field order is the order on the wire.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ErrorBody {
    pub ok: bool,
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_action: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub supported_kinds: Option<Vec<String>>,
}

pub fn error_body(e: &Error, secrets: &[&str]) -> ErrorBody {
    let message = scrub(&e.to_string(), secrets);
    let mut body = ErrorBody {
        ok: false,
        code: "error".to_owned(),
        message,
        reason: None,
        next_action: None,
        detail: None,
        supported_kinds: None,
    };
    match e {
        Error::Atelier(a) => {
            body.code = scrub(&a.code, secrets);
            body.reason = a.reason.as_deref().map(|t| scrub(t, secrets));
            body.next_action = a.next_action.as_deref().map(|t| scrub(t, secrets));
        }
        Error::Refusal(r) => {
            body.code = r.code.as_str().to_owned();
            if let Some(kinds) = &r.supported_kinds {
                body.detail = Some(body.message.clone());
                body.supported_kinds = (!kinds.is_empty()).then(|| kinds.clone());
            }
        }
        Error::Io(_) | Error::Failed(_) => {}
    }
    body
}

#[cfg(test)]
mod tests {
    use super::*;

    fn node_codes() -> Vec<String> {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../src/errors.ts");
        let src = std::fs::read_to_string(path).unwrap();
        let list = &src[src.find("REFUSAL_CODES = [").unwrap()..src.find("] as const;").unwrap()];
        Regex::new(r#""([A-Za-z]+)""#)
            .unwrap()
            .captures_iter(list)
            .map(|c| c[1].to_owned())
            .collect()
    }

    #[test]
    fn codes_are_the_node_codes_then_the_rust_only_ones() {
        // INK-R166: the Node release's codes for its MemNet connection have no use here.
        let dropped = |c: &str| {
            c.starts_with("gate") || c.starts_with("nonTail") || c == "unauthenticatedEndpoint"
        };
        let mut want = node_codes();
        want.retain(|c| !dropped(c));
        want.extend(
            [
                "deskAdapterMissing",
                "atelierExportUnavailable",
                "solidleafFaceUnavailable",
                "copperleafFaceUnavailable",
                "datumleafExportUnavailable",
                "endleafExportUnavailable",
                "syngraphFaceUnavailable",
                "sysmledgeFaceUnavailable",
                "notYetPorted",
            ]
            .map(String::from),
        );
        let have: Vec<_> = RefusalCode::ALL.iter().map(|c| c.as_str()).collect();
        assert_eq!(have, want);
    }

    #[test]
    fn scrub_removes_bearer_tokens_auth_headers_and_url_credentials() {
        let s = scrub(
            "fatal: https://user:hunter2pw@github.com/x.git; Authorization: Bearer abcdef123456; header Bearer zzzzzz999999",
            &[],
        );
        for gone in ["hunter2pw", "abcdef123456", "zzzzzz999999"] {
            assert!(!s.contains(gone), "{s}");
        }
    }

    #[test]
    fn scrub_matches_the_node_replacements() {
        assert_eq!(
            scrub("authorization = abc, next", &[]),
            "authorization: [redacted], next"
        );
        assert_eq!(scrub("BASIC abcdefghijkl=", &[]), "BASIC [redacted]");
        assert_eq!(
            scrub("see ssh://u@host/p", &[]),
            "see ssh://[redacted]@host/p"
        );
        assert_eq!(scrub("key se_live_abcdefgh.", &[]), "key [redacted].");
        assert_eq!(scrub("xsk-abcdefghij", &[]), "xsk-abcdefghij");
        assert_eq!(
            scrub("a abcde abcdef", &["abcde", "abcdef"]),
            "a abcde [redacted]"
        );
    }

    #[test]
    fn bodies_keep_the_node_shape() {
        let json = |e: Error| serde_json::to_string(&error_body(&e, &["held-secret"])).unwrap();
        assert_eq!(
            json(Refusal::new(RefusalCode::Usage, "no held-secret").into()),
            r#"{"ok":false,"code":"usage","message":"no [redacted]"}"#
        );
        assert_eq!(
            json(Error::Failed("boom".into())),
            r#"{"ok":false,"code":"error","message":"boom"}"#
        );
        let atelier = AtelierError {
            code: "c".into(),
            message: "m".into(),
            reason: Some("held-secret".into()),
            next_action: Some("n".into()),
        };
        assert_eq!(
            json(atelier.into()),
            r#"{"ok":false,"code":"c","message":"m","reason":"[redacted]","nextAction":"n"}"#
        );
        let mut view = Refusal::new(RefusalCode::UnsupportedView, "m");
        view.supported_kinds = Some(vec![]);
        assert_eq!(
            json(view.clone().into()),
            r#"{"ok":false,"code":"unsupportedView","message":"m","detail":"m"}"#
        );
        view.supported_kinds = Some(vec!["a".into()]);
        assert_eq!(
            json(view.into()),
            r#"{"ok":false,"code":"unsupportedView","message":"m","detail":"m","supportedKinds":["a"]}"#
        );
    }
}
