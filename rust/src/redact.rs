//! INK-R127 (VER-92), shared with feedback (INK-R131, VER-96): removes a desk key from text a server sent, however the
//! key is written there: literally, with JSON escapes (`\"`, `\\`, `\/`, `\uXXXX`, also escaped again in nested JSON
//! text), percent-encoded (any hex case, also encoded again) or with `+` for a space, in any mix from one character to
//! the next. It is a plain scan, not a regular expression, so a long or hostile reply cannot make it backtrack.
//!
//! Text is scanned as UTF-16 code units, as the Node release does, so that a `\uXXXX` escape of one half of a surrogate
//! pair reads the same way.

use serde_json::{Map, Value};

const MAX_DECODES: usize = 8;
const MARK: &str = "[redacted]";
/// As in `scrub`: a shorter secret would blank ordinary text.
const MIN_LENGTH: usize = 6;
/// The longest run of backslashes, and of repeated `%25`, read as one escape: five layers of nesting.
const MAX_RUN: usize = 32;
const MAX_REENCODED: usize = 5;

/// A range of UTF-16 code units.
pub type Span = (usize, usize);

const BACKSLASH: u16 = b'\\' as u16;
const PERCENT: u16 = b'%' as u16;
const PLUS: u16 = b'+' as u16;
const SPACE: u16 = b' ' as u16;

fn units(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

/// The letter that follows a backslash in the short JSON escape of `c`.
fn short_escape(c: u16) -> Option<u16> {
    let letter = match c {
        0x22 => b'"',
        0x2f => b'/',
        0x08 => b'b',
        0x0c => b'f',
        0x0a => b'n',
        0x0d => b'r',
        0x09 => b't',
        _ => return None,
    };
    Some(u16::from(letter))
}

fn hex_digit(u: u16) -> Option<u16> {
    char::from_u32(u32::from(u))?.to_digit(16).map(|d| d as u16)
}

/// The value of exactly `len` hex digits at `at`.
fn hex(text: &[u16], at: usize, len: usize) -> Option<u16> {
    text.get(at..at + len)?
        .iter()
        .try_fold(0u16, |v, &u| Some(v * 16 + hex_digit(u)?))
}

/// Where the percent-encoded `byte` that starts at `p` ends, for each way of reading it.
fn percent_byte(text: &[u16], p: usize, byte: u8, ends: &mut Vec<usize>) {
    if text.get(p) != Some(&PERCENT) {
        return;
    }
    let mut at = p + 1;
    for _ in 0..=MAX_REENCODED {
        let value = hex(text, at, 2);
        if value == Some(u16::from(byte)) {
            ends.push(at + 2);
        }
        if text.get(at..at + 2) != Some(&[u16::from(b'2'), u16::from(b'5')][..]) {
            break;
        }
        at += 2;
    }
}

fn percent_bytes(text: &[u16], p: usize, bytes: &[u8]) -> Vec<usize> {
    let mut at = vec![p];
    for &byte in bytes {
        let mut next = Vec::new();
        for &q in &at {
            percent_byte(text, q, byte, &mut next);
        }
        next.sort_unstable();
        next.dedup();
        at = next;
    }
    at
}

fn add(set: &mut Vec<usize>, end: usize) {
    if !set.contains(&end) {
        set.push(end);
    }
}

/// The code point that starts at unit `j` of `key`.
fn code_point(key: &[u16], j: usize) -> u32 {
    match char::decode_utf16(key[j..].iter().copied()).next() {
        Some(Ok(c)) => u32::from(c),
        _ => u32::from(key[j]),
    }
}

/// Where a writing of `key` that starts at `start` ends (the longest one). `at` is scratch of `key.len() + 1` sets.
fn match_end(text: &[u16], start: usize, key: &[u16], at: &mut [Vec<usize>]) -> Option<usize> {
    at.iter_mut().for_each(Vec::clear);
    at[0].push(start);
    for j in 0..key.len() {
        let c = key[j];
        let (head, tail) = at.split_at_mut(j + 1);
        let here = &head[j];
        if here.is_empty() {
            // Only the second half of a code point can still be ahead, after a percent-encoded whole.
            continue;
        }
        for &p in here {
            let unit = text.get(p).copied();
            if unit == Some(c) || (c == SPACE && unit == Some(PLUS)) {
                add(&mut tail[0], p + 1);
            }
            if unit == Some(BACKSLASH) {
                let mut run = 1;
                while run < MAX_RUN && text.get(p + run) == Some(&BACKSLASH) {
                    run += 1;
                }
                if c == BACKSLASH {
                    for n in 1..=run {
                        add(&mut tail[0], p + n);
                    }
                }
                let q = p + run;
                if text.get(q) == Some(&u16::from(b'u')) && hex(text, q + 1, 4) == Some(c) {
                    add(&mut tail[0], q + 5);
                } else if text.get(q).is_some() && text.get(q).copied() == short_escape(c) {
                    add(&mut tail[0], q + 1);
                }
            }
            if unit == Some(PERCENT) {
                // Percent-encoding works on a whole code point, which is two units of the key outside the BMP.
                let cp = code_point(key, j);
                let after = usize::from(cp > 0xffff);
                let mut buf = [0; 4];
                let bytes = char::from_u32(cp)
                    .unwrap_or(char::REPLACEMENT_CHARACTER)
                    .encode_utf8(&mut buf)
                    .as_bytes();
                for q in percent_bytes(text, p, bytes) {
                    add(&mut tail[after], q);
                }
                // A server that read the header as Latin-1 may encode the one byte.
                if (0x80..=0xff).contains(&cp) {
                    let mut ends = Vec::new();
                    percent_byte(text, p, cp as u8, &mut ends);
                    for q in ends {
                        add(&mut tail[after], q);
                    }
                }
            }
        }
    }
    at[key.len()].iter().copied().max()
}

/// Ranges of every writing of one secret.
fn secret_spans(s: &[u16], key: &[u16]) -> Vec<Span> {
    let mut spans = Vec::new();
    if key.is_empty() {
        return spans;
    }
    let mut at = vec![Vec::new(); key.len() + 1];
    let mut i = 0;
    while i < s.len() {
        let c = s[i];
        if c != key[0] && c != BACKSLASH && c != PERCENT && !(c == PLUS && key[0] == SPACE) {
            i += 1;
            continue;
        }
        let mut start = i;
        let mut last = i;
        if c == BACKSLASH {
            // One try for a whole run of backslashes: a later start in it matches nothing that this one does not.
            while s.get(last + 1) == Some(&BACKSLASH) {
                last += 1;
            }
            start = i.max((last + 1).saturating_sub(MAX_RUN));
        }
        match match_end(s, start, key, &mut at) {
            Some(end) => {
                spans.push((start, end));
                i = end;
            }
            None => i = last + 1,
        }
    }
    spans
}

fn replace_spans(text: &[u16], spans: &[Span]) -> Vec<u16> {
    let mark = units(MARK);
    let mut out = Vec::with_capacity(text.len());
    let mut kept = 0;
    for &(start, end) in spans {
        // A start can reach back into the previous match when both lie in one run of backslashes.
        if start > kept {
            out.extend_from_slice(&text[kept..start]);
        }
        out.extend_from_slice(&mark);
        kept = end;
    }
    out.extend_from_slice(&text[kept..]);
    out
}

/// `text` with every writing of every secret replaced by `[redacted]`.
pub fn redact_text<S: AsRef<str>>(text: &str, secrets: &[S]) -> String {
    let mut s = units(text);
    for secret in secrets {
        let key = units(secret.as_ref());
        if key.len() < MIN_LENGTH {
            continue;
        }
        let spans = secret_spans(&s, &key);
        if !spans.is_empty() {
            s = replace_spans(&s, &spans);
        }
    }
    String::from_utf16_lossy(&s)
}

/// A text decoded from the sentence; unit `i` came from `sentence[from[i]..to[i]]`.
struct Layer {
    text: Vec<u16>,
    from: Vec<usize>,
    to: Vec<usize>,
}

/// The JavaScript `\s`, or an ASCII letter or digit: a backslash before one of these is not a literal escape.
fn not_literal(u: u16) -> bool {
    matches!(
        u,
        0x09..=0x0d | 0x20 | 0xa0 | 0x1680 | 0x2000..=0x200a | 0x2028 | 0x2029 | 0x202f | 0x205f | 0x3000 | 0xfeff
    ) || u8::try_from(u).is_ok_and(|b| b.is_ascii_alphanumeric())
}

/// The units one backslash escape at `p` stands for, and its length.
fn backslash_escape(text: &[u16], p: usize) -> Option<(u16, usize)> {
    let next = *text.get(p + 1)?;
    let coded = match u8::try_from(next) {
        Ok(b'u') => hex(text, p + 2, 4).map(|v| (v, 6)),
        Ok(b'x') => hex(text, p + 2, 2).map(|v| (v, 4)),
        Ok(b'n') => Some((0x0a, 2)),
        Ok(b'r') => Some((0x0d, 2)),
        Ok(b't') => Some((0x09, 2)),
        Ok(b'b') => Some((0x08, 2)),
        Ok(b'f') => Some((0x0c, 2)),
        _ => None,
    };
    coded.or_else(|| (!not_literal(next)).then_some((next, 2)))
}

/// The bytes of a run of `%hh` starting at `p`.
fn percent_run(text: &[u16], p: usize) -> Vec<u8> {
    let mut bytes = Vec::new();
    let mut at = p;
    while text.get(at) == Some(&PERCENT) {
        let Some(byte) = hex(text, at + 1, 2) else {
            break;
        };
        bytes.push(byte as u8);
        at += 3;
    }
    bytes
}

/// One round of JSON-style unescaping and percent-decoding; `None` when nothing is left to decode.
fn decode(layer: &Layer) -> Option<Layer> {
    let mut out = Layer {
        text: Vec::new(),
        from: Vec::new(),
        to: Vec::new(),
    };
    let mut changed = false;
    let mut put = |chars: &[u16], start: usize, end: usize| {
        for &u in chars {
            out.text.push(u);
            out.from.push(layer.from[start]);
            out.to.push(layer.to[end - 1]);
        }
    };
    let text = &layer.text;
    let mut i = 0;
    while i < text.len() {
        if text[i] == BACKSLASH {
            if let Some((unit, len)) = backslash_escape(text, i) {
                put(&[unit], i, i + len);
                changed = true;
                i += len;
                continue;
            }
        }
        let bytes = percent_run(text, i);
        if bytes.is_empty() {
            put(&text[i..=i], i, i + 1);
            i += 1;
            continue;
        }
        changed = true;
        let mut b = 0;
        while b < bytes.len() {
            let n = match bytes[b] {
                0..=0x7f => 1,
                0xf0.. => 4,
                0xe0.. => 3,
                _ => 2,
            };
            // An invalid UTF-8 sequence becomes one replacement character per byte; the ASCII around it still decodes.
            let slice = &bytes[b..bytes.len().min(b + n)];
            let valid = std::str::from_utf8(slice)
                .ok()
                .filter(|s| !s.contains(char::REPLACEMENT_CHARACTER));
            let (chars, used) = match valid {
                Some(s) => (units(s), n),
                None => (vec![0xfffd], 1),
            };
            put(&chars, i + b * 3, i + (b + used) * 3);
            b += used;
        }
        i += bytes.len() * 3;
    }
    changed.then_some(out)
}

/// INK-R131: known secrets in literal, JSON-escaped, percent-encoded and form-encoded writing, plus the caller's
/// patterns. Finds in every decoding of `text` and replaces the matching ranges of `text` itself. `find` returns ranges
/// of UTF-16 code units of the text it is given.
pub fn redact_encoded<S: AsRef<str>>(
    text: &str,
    secrets: &[S],
    find: impl Fn(&[u16]) -> Vec<Span>,
) -> String {
    let original = units(text);
    let keys: Vec<Vec<u16>> = secrets.iter().map(|s| units(s.as_ref())).collect();
    let mut layer = Some(Layer {
        from: (0..original.len()).collect(),
        to: (1..=original.len()).collect(),
        text: original.clone(),
    });
    let mut spans: Vec<Span> = Vec::new();
    let mut round = 0;
    while let Some(current) = layer {
        // Encoded deeper than we read: none of it can be trusted.
        if round > MAX_DECODES {
            return MARK.to_owned();
        }
        let mut found = find(&current.text);
        for key in &keys {
            found.extend(secret_spans(&current.text, key));
        }
        // Form-encoded text writes spaces as +. Keep the original layer as well, since + may be part of a secret.
        if current.text.contains(&PLUS) {
            let spaced: Vec<u16> = current
                .text
                .iter()
                .map(|&u| if u == PLUS { SPACE } else { u })
                .collect();
            found.extend(find(&spaced));
        }
        for (s, e) in found {
            if s < e && e <= current.text.len() {
                spans.push((current.from[s], current.to[e - 1]));
            }
        }
        layer = decode(&current);
        round += 1;
    }
    spans.sort_by_key(|s| s.0);
    let mut merged: Vec<Span> = Vec::new();
    for (start, end) in spans {
        match merged.last_mut() {
            Some(last) if start <= last.1 => last.1 = last.1.max(end),
            _ => merged.push((start, end)),
        }
    }
    String::from_utf16_lossy(&replace_spans(&original, &merged))
}

/// A number as JavaScript writes it.
pub(crate) fn js_number(x: f64) -> String {
    if !x.is_finite() {
        return "null".to_owned();
    }
    if x == 0.0 {
        return "0".to_owned();
    }
    let sci = format!("{:e}", x.abs());
    let (mantissa, exponent) = sci.split_once('e').expect("scientific notation");
    let digits: String = mantissa.chars().filter(|&c| c != '.').collect();
    let k = digits.len() as i32;
    let n = exponent.parse::<i32>().expect("an exponent") + 1;
    let body = if k <= n && n <= 21 {
        format!("{digits}{}", "0".repeat((n - k) as usize))
    } else if 0 < n && n <= 21 {
        format!("{}.{}", &digits[..n as usize], &digits[n as usize..])
    } else if -6 < n && n <= 0 {
        format!("0.{}{digits}", "0".repeat((-n) as usize))
    } else {
        let point = if k > 1 { "." } else { "" };
        let sign = if n > 0 { "+" } else { "" };
        format!("{}{point}{}e{sign}{}", &digits[..1], &digits[1..], n - 1)
    };
    if x < 0.0 {
        format!("-{body}")
    } else {
        body
    }
}

fn number_text(n: &serde_json::Number) -> String {
    js_number(n.as_f64().unwrap_or(f64::NAN))
}

/// An object key that JavaScript orders as an array index.
fn array_index(key: &str) -> Option<u32> {
    let n: u32 = key.parse().ok()?;
    (n != u32::MAX && n.to_string() == key).then_some(n)
}

/// `value` as `JSON.stringify` writes it: its number forms, and index-like keys first in ascending order.
pub fn js_stringify(value: &Value) -> String {
    match value {
        Value::Null | Value::Bool(_) | Value::String(_) => value.to_string(),
        Value::Number(n) => number_text(n),
        Value::Array(items) => {
            let items: Vec<String> = items.iter().map(js_stringify).collect();
            format!("[{}]", items.join(","))
        }
        Value::Object(map) => {
            let mut entries: Vec<(&String, &Value)> = map.iter().collect();
            entries.sort_by_key(|(k, _)| array_index(k).map_or((1, 0), |n| (0, n)));
            let entries: Vec<String> = entries
                .into_iter()
                .map(|(k, v)| format!("{}:{}", Value::from(k.as_str()), js_stringify(v)))
                .collect();
            format!("{{{}}}", entries.join(","))
        }
    }
}

/// A string that is itself JSON text is redacted value by value, so that it stays JSON.
fn redact_string<S: AsRef<str>>(s: &str, secrets: &[S]) -> String {
    let mut text = None;
    let start = s.trim_start_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
    if start.starts_with(['[', '{', '"']) {
        // Not JSON: the text scan below covers it.
        if let Ok(inner) = serde_json::from_str::<Value>(s) {
            let clean = js_stringify(&redact_value(&inner, secrets));
            if clean != js_stringify(&inner) {
                text = Some(clean);
            }
        }
    }
    redact_text(text.as_deref().unwrap_or(s), secrets)
}

/// A parsed JSON value with every string, object key and number that writes a secret redacted.
pub fn redact_value<S: AsRef<str>>(value: &Value, secrets: &[S]) -> Value {
    match value {
        Value::String(s) => Value::String(redact_string(s, secrets)),
        Value::Number(n) => {
            let text = number_text(n);
            if redact_text(&text, secrets) == text {
                value.clone()
            } else {
                Value::String(MARK.to_owned())
            }
        }
        Value::Array(items) => {
            Value::Array(items.iter().map(|v| redact_value(v, secrets)).collect())
        }
        Value::Object(map) => {
            let mut entries = Map::new();
            for (k, v) in map {
                let name = redact_string(k, secrets);
                let mut unique = name.clone();
                // Two names that redact to the same text both stay.
                let mut n = 2;
                while entries.contains_key(&unique) {
                    unique = format!("{name}#{n}");
                    n += 1;
                }
                entries.insert(unique, redact_value(v, secrets));
            }
            Value::Object(entries)
        }
        Value::Null | Value::Bool(_) => value.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_as_javascript_writes_them() {
        for (x, want) in [
            (0.0, "0"),
            (-0.0, "0"),
            (1.0, "1"),
            (1.5, "1.5"),
            (-12345678.0, "-12345678"),
            (1e20, "100000000000000000000"),
            (1e21, "1e+21"),
            (1.25e22, "1.25e+22"),
            (1e-6, "0.000001"),
            (1e-7, "1e-7"),
            (0.1 + 0.2, "0.30000000000000004"),
        ] {
            assert_eq!(js_number(x), want);
        }
    }

    #[test]
    fn stringify_orders_index_keys_first() {
        let v: Value = serde_json::from_str(r#"{"b":1.0,"10":2,"2":3,"01":4}"#).unwrap();
        assert_eq!(js_stringify(&v), r#"{"2":3,"10":2,"b":1,"01":4}"#);
    }

    #[test]
    fn encoded_text_is_redacted_in_place_and_patterns_see_every_decoding() {
        let none = |_: &[u16]| Vec::new();
        assert_eq!(
            redact_encoded("a se%63ret\\u002dkey b", &["secret-key"], none),
            "a [redacted] b"
        );
        assert_eq!(
            redact_encoded("x one+two y", &["one two"], none),
            "x [redacted] y"
        );
        let needle = units("pin 42");
        let find = |t: &[u16]| {
            t.windows(needle.len())
                .position(|w| w == needle)
                .map(|p| vec![(p, p + needle.len())])
                .unwrap_or_default()
        };
        assert_eq!(
            redact_encoded("a pin+%34%32 b", &[""; 0], find),
            "a [redacted] b"
        );
        let mut deep = "%".to_owned();
        for _ in 0..12 {
            deep = format!("{deep}25").replacen('%', "%25", 1);
        }
        assert_eq!(redact_encoded(&deep, &["secret-key"], none), MARK);
        assert_eq!(
            redact_encoded("plain \\ text", &[""], none),
            "plain \\ text"
        );
    }
}
