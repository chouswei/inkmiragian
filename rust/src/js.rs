//! The few JavaScript behaviours the digests depend on for output identical to the Node release.

use std::cmp::Ordering;

use base64::engine::general_purpose::{GeneralPurpose, GeneralPurposeConfig};
use base64::engine::DecodePaddingMode;
use base64::{alphabet, Engine};
use serde_json::{Map, Value};

use crate::redact::{js_number, js_stringify};

static EMPTY: Value = Value::Null;

/// `v[key]`, or null.
pub fn get<'a>(v: &'a Value, key: &str) -> &'a Value {
    v.get(key).unwrap_or(&EMPTY)
}

pub fn array(v: &Value) -> &[Value] {
    v.as_array().map_or(&[], Vec::as_slice)
}

/// The value when it is an object, else an empty one.
pub fn object(v: &Value) -> Value {
    if v.is_object() {
        v.clone()
    } else {
        Value::Object(Map::new())
    }
}

/// `JSON.stringify` with every object's keys sorted.
pub fn stable(v: &Value) -> String {
    match v {
        Value::Array(a) => format!("[{}]", a.iter().map(stable).collect::<Vec<_>>().join(",")),
        Value::Object(m) => {
            let mut keys: Vec<&String> = m.keys().collect();
            keys.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
            let parts: Vec<String> = keys
                .into_iter()
                .map(|k| format!("{}:{}", Value::from(k.as_str()), stable(&m[k])))
                .collect();
            format!("{{{}}}", parts.join(","))
        }
        other => js_stringify(other),
    }
}

/// `String(v)`, with objects written as stable JSON and null as empty.
pub fn string(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => js_number(n.as_f64().unwrap_or(f64::NAN)),
        other => stable(other),
    }
}

/// A number as JavaScript would serialize it: whole numbers carry no fraction.
pub fn number(x: f64) -> Value {
    if x.is_finite() && x.fract() == 0.0 && x.abs() < 9_007_199_254_740_992.0 {
        Value::from(x as i64)
    } else {
        serde_json::Number::from_f64(x).map_or(Value::Null, Value::Number)
    }
}

/// Every number of a reply rewritten by [`number`].
pub fn normal(v: &Value) -> Value {
    match v {
        Value::Number(n) if n.is_f64() => number(n.as_f64().unwrap_or(f64::NAN)),
        Value::Array(a) => Value::Array(a.iter().map(normal).collect()),
        Value::Object(m) => Value::Object(m.iter().map(|(k, v)| (k.clone(), normal(v))).collect()),
        other => other.clone(),
    }
}

/// ASCII in the order of the Unicode collation root: punctuation, symbols, digits, then letters.
const ORDER: &str =
    "\t\n\u{b}\u{c}\r _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$0123456789abcdefghijklmnopqrstuvwxyz";

fn primary(c: char) -> Option<u32> {
    if c.is_control() && !c.is_whitespace() {
        return None;
    }
    Some(
        ORDER
            .find(c.to_ascii_lowercase())
            .map_or(0x100 + c as u32, |i| i as u32),
    )
}

/// `a.localeCompare(b)` for ASCII text: letters compare without case first, then lower case before upper case.
/// Other characters keep code point order after the letters.
pub fn locale_cmp(a: &str, b: &str) -> Ordering {
    let weights = |s: &str| s.chars().filter_map(primary).collect::<Vec<_>>();
    weights(a).cmp(&weights(b)).then_with(|| {
        let case = |s: &str| {
            s.chars()
                .map(|c| u8::from(c.is_uppercase()))
                .collect::<Vec<_>>()
        };
        case(a).cmp(&case(b)).then_with(|| a.cmp(b))
    })
}

/// `String(v)` for a value that may be missing or null, which JavaScript spells out.
pub fn raw_string(v: &Value) -> String {
    match v {
        Value::Null => "null".to_owned(),
        other => string(other),
    }
}

/// JavaScript truthiness.
pub fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|n| n != 0.0),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

/// `s.slice(0, n)`: the first `n` UTF-16 units.
pub fn clip(s: &str, n: usize) -> String {
    let mut used = 0;
    s.chars()
        .take_while(|c| {
            used += c.len_utf16();
            used <= n
        })
        .collect()
}

/// `Number(v)`; a missing value is `None` and gives NaN.
pub fn to_number(v: Option<&Value>) -> f64 {
    match v {
        None => f64::NAN,
        Some(Value::Null) => 0.0,
        Some(Value::Bool(b)) => f64::from(u8::from(*b)),
        Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
        Some(Value::String(s)) => match s.trim() {
            "" => 0.0,
            t => t.parse().unwrap_or(f64::NAN),
        },
        Some(_) => f64::NAN,
    }
}

/// `Buffer.from(s, "base64")`: other characters are skipped, padding ends the data and may be absent.
pub fn base64(s: &str) -> Vec<u8> {
    let config = GeneralPurposeConfig::new()
        .with_decode_padding_mode(DecodePaddingMode::RequireNone)
        .with_decode_allow_trailing_bits(true);
    let mut clean: String = s
        .chars()
        .take_while(|c| *c != '=')
        .filter_map(|c| match c {
            '-' => Some('+'),
            '_' => Some('/'),
            c => (c.is_ascii_alphanumeric() || c == '+' || c == '/').then_some(c),
        })
        .collect();
    // One character on its own carries no whole byte.
    if clean.len() % 4 == 1 {
        clean.pop();
    }
    GeneralPurpose::new(&alphabet::STANDARD, config)
        .decode(clean)
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn base64_is_as_lenient_as_node() {
        for text in ["aGk=", "aGk", "aG\nk=\n", " aGk=tail", "aGl"] {
            assert_eq!(base64(text), b"hi", "{text:?}");
        }
        assert_eq!(base64("aGkaG"), [0x68, 0x69, 0x1a]);
        assert!(base64("a").is_empty() && base64("").is_empty());
    }

    #[test]
    fn to_number_follows_javascript() {
        for (value, expected) in [
            (json!("3"), 3.0),
            (json!(null), 0.0),
            (json!(" "), 0.0),
            (json!(true), 1.0),
        ] {
            assert_eq!(to_number(Some(&value)), expected, "{value}");
        }
        assert!(to_number(None).is_nan() && to_number(Some(&json!("x"))).is_nan());
    }
}
