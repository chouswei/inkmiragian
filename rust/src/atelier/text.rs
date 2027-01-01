//! INK-R70, INK-R76: a row's text as one short human line.

use std::sync::LazyLock;

use regex::Regex;

pub(crate) fn re(pattern: &str) -> Regex {
    Regex::new(pattern).expect("a fixed pattern")
}

static EDGE: LazyLock<Regex> = LazyLock::new(|| {
    re(r"(?i)^(part-of|dep|depends-on|cites|replaces|task)\s*:\s*(r[0-9]{8}[\s,]*)+$")
});
static DROPPED: LazyLock<Regex> = LazyLock::new(|| {
    re(
        r"(?i)^(symphony|solo|movement|task|node|node id|part|part id|part-of|dep|depends-on|cites|replaces|by|scope)$",
    )
});
static BARE: LazyLock<Regex> =
    LazyLock::new(|| re(r"(?i)^(title|goal|name|label|says|open|reason)$"));
static KEY_VALUE: LazyLock<Regex> =
    LazyLock::new(|| re(r"^([A-Za-z][A-Za-z ._-]{0,24}?)\s*:\s*(.*)$"));
static MOVEMENT: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)^\s*M?([0-9]{1,3})(?-u:\b)"));
static PART: LazyLock<Regex> = LazyLock::new(|| re(r"^P[0-9]{1,3}$"));
static PART_START: LazyLock<Regex> = LazyLock::new(|| re(r"^(P[0-9]{1,3})(?-u:\b)"));
static MOVEMENT_ONLY: LazyLock<Regex> =
    LazyLock::new(|| re(r"(?i)^movement\s*:?\s*M?[0-9]+(\s+of\s+[0-9]+)?$"));

pub(crate) fn segments(text: &str) -> Vec<&str> {
    text.split('\n')
        .next()
        .unwrap_or_default()
        .split('|')
        .map(str::trim)
        .filter(|s| !s.is_empty() && !EDGE.is_match(s))
        .collect()
}

pub(crate) fn clip(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_owned();
    }
    let cut: String = s.chars().take(max - 1).collect();
    format!("{}…", cut.trim_end())
}

pub(crate) fn movement_in(value: Option<&str>) -> Option<u64> {
    MOVEMENT.captures(value?)?[1].parse().ok()
}

fn key_value(s: &str) -> Option<(String, &str)> {
    let m = KEY_VALUE.captures(s)?;
    Some((m[1].to_lowercase(), m.get(2)?.as_str()))
}

pub(crate) fn segment_value<'a>(text: &'a str, names: &[&str]) -> Option<&'a str> {
    segments(text)
        .into_iter()
        .filter_map(key_value)
        .find(|(k, v)| !v.is_empty() && names.contains(&k.as_str()))
        .map(|(_, v)| v)
}

pub(crate) fn part_ref(text: &str) -> Option<String> {
    let named = segment_value(text, &["task", "node", "part", "part id"])
        .and_then(|v| PART_START.captures(v))
        .map(|m| m[1].to_owned());
    named.or_else(|| {
        segments(text)
            .into_iter()
            .find(|s| PART.is_match(s))
            .map(str::to_owned)
    })
}

pub(crate) fn summarize(kind: &str, text: &str) -> String {
    let symphony = segment_value(text, &["symphony"]).map(str::to_lowercase);
    let second_names_it = text
        .split_once('|')
        .is_some_and(|(head, _)| head.trim_end().eq_ignore_ascii_case("symphony"));
    let mut said: Vec<String> = Vec::new();
    let (mut from, mut to) = (None, None);
    for (i, s) in segments(text).into_iter().enumerate() {
        let word = s.to_lowercase();
        if i == 0 && (word == kind.to_lowercase() || word == "brief" || word == "symphony") {
            continue;
        }
        if Some(&word) == symphony.as_ref() || PART.is_match(s) || MOVEMENT_ONLY.is_match(s) {
            continue;
        }
        if i == 1 && second_names_it {
            continue;
        }
        let Some((key, value)) = key_value(s) else {
            said.push(s.to_owned());
            continue;
        };
        let value = value.trim();
        if DROPPED.is_match(&key) || value.is_empty() {
            continue;
        }
        if kind == "move" && key == "from" {
            from = Some(value.to_owned());
        } else if kind == "move" && key == "to" {
            to = Some(value.to_owned());
        } else if BARE.is_match(&key) && !value.eq_ignore_ascii_case("none") {
            said.push(value.to_owned());
        } else {
            said.push(format!("{key} {value}"));
        }
    }
    if from.is_some() || to.is_some() {
        let side = |v: Option<String>| v.unwrap_or_else(|| "?".to_owned());
        said.insert(0, format!("{} → {}", side(from), side(to)));
    }
    let mut line = said.join(", ");
    if line.is_empty() && kind != "plan" {
        // A row whose words are all on later lines: the first plain one.
        line = text
            .split('\n')
            .skip(1)
            .map(str::trim)
            .find(|l| !l.is_empty() && !l.contains('|') && !KEY_VALUE.is_match(l))
            .unwrap_or_default()
            .to_owned();
    }
    clip(&line.split_whitespace().collect::<Vec<_>>().join(" "), 100)
}

static SCHEME: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)(^|\s)https?$"));
static OUTCOME_KEY: LazyLock<Regex> =
    LazyLock::new(|| re(r"(?i)^(pr|status|state|outcome|result|merge)$"));
static PR_NAMED: LazyLock<Regex> = LazyLock::new(|| re(r"(?i)^pr\s+((#[0-9]+|https?://\S+)\s+)?"));
static AWAITING: LazyLock<Regex> = LazyLock::new(|| {
    re(r"(?i)^(pending(?-u:\b)|ready (to|for) merge|awaiting(?-u:\b).{0,20}(?-u:\b)merge)")
});
static CLOSED: LazyLock<Regex> =
    LazyLock::new(|| re(r"(?i)^(merged|closed|killed|shipped|abandoned)(?-u:\b)"));

/// INK-R72: pending or ready to merge wins over a merged or closed word; a row that states neither is left open.
pub(crate) fn close_outcome(text: &str) -> &'static str {
    let said: Vec<String> = segments(text)
        .into_iter()
        .map(|s| {
            let value = match KEY_VALUE.captures(s) {
                Some(m) if !SCHEME.is_match(m[1].trim()) => {
                    if OUTCOME_KEY.is_match(&m[1]) {
                        m.get(2).map_or("", |v| v.as_str())
                    } else {
                        ""
                    }
                }
                _ => s,
            };
            PR_NAMED.replace(value, "").into_owned()
        })
        .collect();
    if said.iter().any(|v| AWAITING.is_match(v)) {
        "awaitingMerge"
    } else if said.iter().any(|v| CLOSED.is_match(v)) {
        "closed"
    } else {
        "open"
    }
}
