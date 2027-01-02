//! INK-R127 (VER-92): the desk key is redacted however a reply or an error text writes it. The port of
//! test/redact.test.ts, without its circuit stage case (that adapter is not ported yet).

use std::time::{Duration, Instant};

use serde_json::{json, Value};
use systemiragian::redact::{redact_text, redact_value};

/// Quotes, a backslash, `/`, `+`, a space, Latin-1, a character outside it, one outside the BMP, `%`.
const KEY: &str = "k7\"q\\w/e+r t-é€😀%z";

fn unicode(s: &str) -> String {
    s.encode_utf16().map(|u| format!("\\u{u:04x}")).collect()
}

fn percent(s: &str) -> String {
    s.bytes().map(|b| format!("%{b:02x}")).collect()
}

fn json_text(s: &str) -> String {
    let quoted = Value::from(s).to_string();
    quoted[1..quoted.len() - 1].to_owned()
}

/// JavaScript's `encodeURIComponent`.
fn uri(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z'
            | b'a'..=b'z'
            | b'0'..=b'9'
            | b'-'
            | b'_'
            | b'.'
            | b'!'
            | b'~'
            | b'*'
            | b'\''
            | b'('
            | b')' => char::from(b).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

fn form(s: &str) -> String {
    url::form_urlencoded::byte_serialize(s.as_bytes()).collect()
}

/// A seeded generator, so that a failing mix can be run again.
fn random(seed: u32) -> impl FnMut(usize) -> usize {
    let mut s = seed;
    move |n| {
        s = s.wrapping_mul(1_103_515_245).wrapping_add(12345);
        (s >> 16) as usize % n
    }
}

/// `key` with every character written in one of its ways, picked one at a time.
fn mixed(key: &str, pick: &mut impl FnMut(usize) -> usize) -> String {
    key.chars()
        .map(|c| {
            let s = c.to_string();
            let upper_hex = unicode(&s)
                .split("\\u")
                .skip(1)
                .map(|h| format!("\\u{}", h.to_uppercase()))
                .collect();
            let mut ways = vec![
                s.clone(),
                json_text(&s),
                unicode(&s),
                upper_hex,
                percent(&s),
                percent(&s).to_uppercase(),
            ];
            if c == '/' {
                ways.push("\\/".to_owned());
            }
            if c == ' ' {
                ways.push("+".to_owned());
            }
            let i = pick(ways.len() + if c.len_utf16() == 2 { 2 } else { 0 });
            match ways.get(i) {
                Some(way) => way.clone(),
                // One half of a surrogate pair escaped, the other not: only text can hold the raw half, so the raw
                // half is written as its own escape in upper case.
                None => {
                    let mut buf = [0u16; 2];
                    let pair = c.encode_utf16(&mut buf);
                    if i == ways.len() {
                        format!("\\u{:04x}\\u{:04X}", pair[0], pair[1])
                    } else {
                        format!("\\u{:04X}\\u{:04x}", pair[0], pair[1])
                    }
                }
            }
        })
        .collect()
}

#[test]
fn redact_text_takes_out_every_writing_of_the_key_and_keeps_the_text_around_it() {
    let lower = {
        let mut out = String::new();
        for (i, part) in uri(KEY).split('%').enumerate() {
            if i == 0 {
                out.push_str(part);
            } else {
                out.push('%');
                out.push_str(&part[..2].to_lowercase());
                out.push_str(&part[2..]);
            }
        }
        out
    };
    let writings = [
        ("literal", KEY.to_owned()),
        ("json", json_text(KEY)),
        ("jsonTwice", json_text(&json_text(KEY))),
        ("unicode", unicode(KEY)),
        ("unicodeTwice", json_text(&unicode(KEY))),
        ("uri", uri(KEY)),
        ("uriLower", lower),
        ("uriTwice", uri(&uri(KEY))),
        ("form", form(KEY)),
    ];
    for (name, w) in writings {
        assert_eq!(
            redact_text(&format!("a {w} b {w}"), &[KEY]),
            "a [redacted] b [redacted]",
            "{name}"
        );
    }
    // A server that read the header as Latin-1 may percent-encode the single byte.
    assert_eq!(
        redact_text("a k%e9y-desk b", &["kéy-desk"]),
        "a [redacted] b"
    );
}

#[test]
fn redact_text_takes_out_3000_random_mixes_of_escaped_and_unescaped_characters() {
    let mut pick = random(92);
    for _ in 0..3000 {
        let w = mixed(KEY, &mut pick);
        assert_eq!(
            redact_text(&format!("<{w}>"), &[KEY]),
            "<[redacted]>",
            "{w}"
        );
    }
}

#[test]
fn redact_text_leaves_other_text_and_short_secrets_alone_and_does_not_slow_down_on_hostile_text() {
    let mut near = KEY.to_owned();
    near.pop();
    near.push_str("y \\u006b %6B7 + \\\\");
    assert_eq!(redact_text(&near, &[KEY]), near);
    assert_eq!(
        redact_text("abcde and abc%64e", &["abcde"]),
        "abcde and abc%64e"
    );
    let started = Instant::now();
    for hostile in [
        "\\".repeat(100_000),
        "%25".repeat(40_000),
        "a".repeat(100_000),
        "+".repeat(100_000),
    ] {
        for key in ["\\\\\\\\\\\\x", "%%%%%%x", "aaaaaaaaaaaax", "      x"] {
            assert_eq!(redact_text(&hostile, &[key]), hostile);
        }
    }
    assert!(
        started.elapsed() < Duration::from_secs(60),
        "{:?}",
        started.elapsed()
    );
}

#[test]
fn redact_value_covers_strings_object_keys_numbers_and_nested_json_text_which_stays_json() {
    let name = format!("name {KEY}");
    let inner =
        json!({ name: [KEY, uri(KEY)], "deeper": json!({ "v": KEY }).to_string() }).to_string();
    let out = redact_value(
        &json!({ "inner": inner, KEY: 1, uri(KEY): 2, "list": [null, true, 3, unicode(KEY)] }),
        &[KEY],
    );
    let inner: Value = serde_json::from_str(out["inner"].as_str().unwrap()).unwrap();
    assert_eq!(
        inner,
        json!({ "name [redacted]": ["[redacted]", "[redacted]"], "deeper": "{\"v\":\"[redacted]\"}" })
    );
    assert_eq!(out["[redacted]"], 1);
    assert_eq!(out["[redacted]#2"], 2);
    assert_eq!(out["list"], json!([null, true, 3, "[redacted]"]));
    assert_eq!(
        redact_value(&json!({ "n": 12345678, "m": 9 }), &["12345678"]),
        json!({ "n": "[redacted]", "m": 9 })
    );
    // A name that a later one replaces in the parsed value is still in the text.
    assert_eq!(
        redact_value(&json!("{\"a\":\"k7-hidden\",\"a\":1}"), &["k7-hidden"]),
        json!("{\"a\":\"[redacted]\",\"a\":1}")
    );
    let untouched = json!("{ \"a\": 1.50 }");
    assert_eq!(redact_value(&untouched, &[KEY]), untouched);
}

#[test]
fn json_text_is_redacted_value_by_value_where_the_text_scan_cannot() {
    // The number is written in a form that does not spell the secret.
    assert_eq!(
        redact_value(&json!("{\"n\":1.23456e5}"), &["123456"]),
        json!("{\"n\":\"[redacted]\"}")
    );
    // A number that only a correctly rounding parser reads as JavaScript does.
    assert_eq!(
        redact_value(
            &json!("{\"n\":123456789012345678901}"),
            &["12345678901234568"]
        ),
        json!("{\"n\":\"[redacted]\"}")
    );
}

#[test]
fn a_percent_sign_encoded_again_and_again_is_still_read() {
    for layers in 0..=5 {
        let w: String = "secret-key"
            .bytes()
            .map(|b| format!("%{}{b:02x}", "25".repeat(layers)))
            .collect();
        assert_eq!(redact_text(&w, &["secret-key"]), "[redacted]", "{layers}");
    }
}
