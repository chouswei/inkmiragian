//! Properties of INK-R127: an arbitrary registered secret never appears in redacted output, as it is, JSON-escaped or
//! URL-encoded.

use proptest::prelude::*;
use serde_json::Value;
use systemiragian::redact::{redact_text, redact_value};

fn json_text(s: &str) -> String {
    let quoted = Value::from(s).to_string();
    quoted[1..quoted.len() - 1].to_owned()
}

fn percent_encode(s: &str, keep: &str, upper: bool) -> String {
    s.bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || keep.as_bytes().contains(&b) {
                char::from(b).to_string()
            } else if upper {
                format!("%{b:02X}")
            } else {
                format!("%{b:02x}")
            }
        })
        .collect()
}

/// Every writing the properties look for.
fn writings(secret: &str) -> Vec<String> {
    let uri = percent_encode(secret, "-_.!~*'()", true);
    vec![
        secret.to_owned(),
        json_text(secret),
        json_text(&json_text(secret)),
        secret
            .encode_utf16()
            .map(|u| format!("\\u{u:04x}"))
            .collect(),
        uri.clone(),
        percent_encode(secret, "-_.!~*'()", false),
        percent_encode(&uri, "-_.!~*'()", true),
        percent_encode(secret, "", true),
        url::form_urlencoded::byte_serialize(secret.as_bytes()).collect(),
    ]
}

/// A secret long enough to be redacted and not part of the mark itself (`[redacted]` would then contain it).
fn secret() -> impl Strategy<Value = String> {
    prop_oneof![
        "[a-zA-Z0-9_.+/=-]{6,40}",
        // The characters that escaping and encoding treat specially.
        "[a-f0-9\\\\\"/%+ ux]{6,24}",
        "\\PC{6,16}",
    ]
    .prop_filter("overlaps the mark", |s| {
        s.encode_utf16().count() >= 6
            && !"[redacted]".contains(s.as_str())
            && !s.contains(['[', ']'])
    })
}

/// Text around a writing. It cannot complete a secret by itself: no secret is made of these alone.
fn around() -> impl Strategy<Value = String> {
    "[<>{}:,;|\n]{0,8}"
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(2000))]

    #[test]
    fn no_writing_of_a_secret_survives(
        secret in secret(),
        before in around(),
        between in around(),
        after in around(),
        which in any::<(prop::sample::Index, prop::sample::Index)>(),
    ) {
        let all = writings(&secret);
        let text = format!(
            "{before}{}{between}{}{after}",
            all[which.0.index(all.len())],
            all[which.1.index(all.len())],
        );
        let out = redact_text(&text, &[&secret]);
        for w in &all {
            // A writing shorter than what surrounds it cannot be told apart from that text.
            prop_assert!(!out.contains(w.as_str()), "{w:?} left in {out:?} from {text:?}");
        }
    }

    #[test]
    fn no_secret_survives_in_a_value(secret in secret(), which in any::<prop::sample::Index>()) {
        let all = writings(&secret);
        let w = &all[which.index(all.len())];
        let nested = serde_json::json!({ w.as_str(): [w, serde_json::json!({ "v": secret }).to_string()] });
        let out = redact_value(&nested, &[&secret]);
        let text = out.to_string();
        prop_assert!(!out_strings(&out).iter().any(|s| s.contains(&secret)), "{text:?}");
        for w in &all {
            prop_assert!(!out_strings(&out).iter().any(|s| s.contains(w.as_str())), "{w:?} in {text:?}");
        }
    }

    #[test]
    fn arbitrary_text_without_the_secret_keeps_redaction_total(
        secret in secret(),
        text in "[a-z0-9%\\\\\"/+ u]{0,200}",
    ) {
        // Never panics, and what it returns holds no literal secret.
        prop_assert!(!redact_text(&text, &[&secret]).contains(&secret));
    }
}

/// Every string and key of a value.
fn out_strings(value: &Value) -> Vec<String> {
    match value {
        Value::String(s) => vec![s.clone()],
        Value::Array(a) => a.iter().flat_map(out_strings).collect(),
        Value::Object(o) => o
            .iter()
            .flat_map(|(k, v)| std::iter::once(k.clone()).chain(out_strings(v)))
            .collect(),
        _ => Vec::new(),
    }
}
