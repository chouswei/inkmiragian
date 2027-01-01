//! The desk stamp `sysml-models/.desk-rev` (INK-R18): `key: value` lines, one `file:` line per applied file. The legacy
//! single-file form has a `sha256:` line instead. Checking a stamp needs no key and no network.

use std::fmt::Write as _;
use std::sync::LazyLock;

use regex::Regex;
use sha2::{Digest, Sha256};

use crate::errors::Error;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StampFile {
    pub path: String,
    pub sha256: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DeskStamp {
    pub project_id: String,
    pub rev: String,
    /// Legacy single-file hash (old stamps). Absent in multi-file stamps.
    pub sha256: Option<String>,
    pub files: Vec<StampFile>,
    pub desk: Option<String>,
    pub stamp_version: Option<u64>,
    /// The release this pull was of, written Name@Letter.
    pub release: Option<String>,
}

pub const STAMP_PATH: &str = "sysml-models/.desk-rev";

fn re(p: &str) -> Regex {
    Regex::new(p).expect("a fixed pattern")
}

static HEX: LazyLock<Regex> = LazyLock::new(|| re(r"^[0-9a-f]{64}$"));
/// A release is a part def at one revision letter: Name@Letter, Name optionally qualified.
pub static RELEASE_RE: LazyLock<Regex> =
    LazyLock::new(|| re(r"^[A-Za-z_][A-Za-z0-9_]*(::[A-Za-z_][A-Za-z0-9_]*)*@[A-Z]$"));
/// A desk rev or project id as written into a stamp, a branch name and a commit.
pub static DESK_ID_RE: LazyLock<Regex> =
    LazyLock::new(|| re(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$"));
static KEY_LINE: LazyLock<Regex> =
    LazyLock::new(|| re(r"^(projectId|rev|sha256|desk|stampVersion|release):\s*(\S+)\s*$"));
static FILE_LINE: LazyLock<Regex> = LazyLock::new(|| re(r"^file:\s*(\S+)\s+([0-9a-f]{64})\s*$"));

pub fn sha256_hex(data: &[u8]) -> String {
    Sha256::digest(data).iter().fold(String::new(), |mut s, b| {
        let _ = write!(s, "{b:02x}");
        s
    })
}

pub fn format_stamp(s: &DeskStamp) -> Result<String, Error> {
    let mut files = s.files.clone();
    // Node compares UTF-16 code units.
    files.sort_by(|a, b| a.path.encode_utf16().cmp(b.path.encode_utf16()));
    for f in &files {
        if f.path.chars().any(char::is_whitespace) || !HEX.is_match(&f.sha256) {
            return Err(Error::Failed(format!(
                "cannot stamp {}: path has whitespace or sha256 is not 64 hex",
                serde_json::Value::from(f.path.as_str())
            )));
        }
    }
    let mut out = format!("projectId: {}\nrev: {}\n", s.project_id, s.rev);
    if let (Some(sha), true) = (&s.sha256, files.is_empty()) {
        let _ = writeln!(out, "sha256: {sha}");
    }
    if let Some(desk) = &s.desk {
        let _ = writeln!(out, "desk: {desk}");
    }
    if let Some(v) = s.stamp_version.filter(|v| *v != 0) {
        let _ = writeln!(out, "stampVersion: {v}");
    }
    if let Some(release) = &s.release {
        let _ = writeln!(out, "release: {release}");
    }
    for f in &files {
        let _ = writeln!(out, "file: {} {}", f.path, f.sha256);
    }
    Ok(out)
}

/// The stamp, or None when the text is not a complete stamp (needs projectId, rev and a legacy sha256 or a file).
pub fn parse_stamp(text: &str) -> Option<DeskStamp> {
    let mut out = DeskStamp::default();
    let (mut project_id, mut rev, mut sha256, mut version, mut release) =
        (None, None, None, None, None);
    for line in text.split('\n') {
        let line = line.strip_suffix('\r').unwrap_or(line);
        if let Some(m) = KEY_LINE.captures(line) {
            let value = Some(m[2].to_owned());
            match &m[1] {
                "projectId" => project_id = value,
                "rev" => rev = value,
                "sha256" => sha256 = value,
                "desk" => out.desk = value,
                "stampVersion" => version = value,
                _ => release = value,
            }
        }
        if let Some(f) = FILE_LINE.captures(line) {
            if !out.files.iter().any(|x| x.path == f[1]) {
                out.files.push(StampFile {
                    path: f[1].to_owned(),
                    sha256: f[2].to_owned(),
                });
            }
        }
    }
    let legacy = sha256.filter(|s| HEX.is_match(s));
    out.project_id = project_id?;
    out.rev = rev?;
    if out.files.is_empty() {
        out.sha256 = Some(legacy?);
    }
    out.stamp_version = version
        .filter(|v| v.bytes().all(|b| b.is_ascii_digit()))
        .and_then(|v| v.parse().ok());
    out.release = release.filter(|r| RELEASE_RE.is_match(r));
    Some(out)
}

/// The sha256 the stamp records for one repo path. A legacy stamp covers whichever file is asked.
pub fn stamp_sha_for<'a>(s: &'a DeskStamp, path: &str) -> Option<&'a str> {
    if s.files.is_empty() {
        s.sha256.as_deref()
    } else {
        s.files
            .iter()
            .find(|f| f.path == path)
            .map(|f| f.sha256.as_str())
    }
}
