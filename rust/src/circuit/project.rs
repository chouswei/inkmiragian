//! INK-R87, INK-R88, INK-R90, INK-R91: reads a native PCBCraft project (folder, project.json or packed .pc) as data.
//! It never writes, never follows a path out of the project, and hashes everything it reads.

use std::collections::{BTreeSet, HashSet};
use std::path::{Component, Path, PathBuf};

use regex::Regex;
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};

use crate::errors::{Error, Refusal, RefusalCode};
use crate::js;
use crate::zip;

const MAX_FILES: usize = 5000;
const MAX_BYTES: u64 = 256 * 1024 * 1024;
const MAX_JSON: usize = 32 * 1024 * 1024;
/// The folders that hold registered documents and project-owned assets.
const OWNED_DIRS: [&str; 4] = ["sheets", "boards", "library", "assets"];
const FORMAT_MIN: u32 = 68;
const FORMAT_MAX: u32 = 87;
const FORMATS_SKIPPED: [u32; 1] = [77];

pub struct Board {
    pub id: String,
    pub document: Option<Value>,
}

pub struct Project {
    /// What is handed to PCBCraft: the folder, or the .pc file. Never put into a result (INK-R91).
    pub path: PathBuf,
    pub is_archive: bool,
    pub sha256: String,
    pub id: String,
    pub name: String,
    pub format: String,
    /// `component-N` to the authored fields of project.json.
    pub components: Map<String, Value>,
    /// (id, name)
    pub sheets: Vec<(String, String)>,
    pub board: Option<Board>,
}

pub fn sha256(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}

fn unsupported(why: &str) -> Error {
    Refusal::new(
        RefusalCode::UnsupportedFormat,
        format!("{why}; circuit_digest reads a native PCBCraft project folder, its project.json or a packed .pc archive"),
    )
    .into()
}

fn cannot_open(why: &str) -> Error {
    Refusal::new(
        RefusalCode::PcbcraftFailed,
        format!("the project cannot be opened: {why}"),
    )
    .into()
}

fn unreadable() -> Error {
    cannot_open("a file cannot be read")
}

/// An absolute path with "." and ".." taken out, as Node's `path.resolve` does.
pub fn resolve(path: &Path) -> PathBuf {
    let absolute = std::path::absolute(path).unwrap_or_else(|_| path.to_owned());
    let mut out = PathBuf::new();
    for part in absolute.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out
}

/// A relative name inside a project: no absolute path, drive letter, backslash or "..".
fn safe_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    let drive = bytes.len() > 1 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':';
    !(name.is_empty() || name.contains(['\\', '\0']) || name.starts_with('/') || drive)
        && !name.split('/').any(|p| p == "..")
}

fn parse_json(data: &[u8], what: &str) -> Result<Value, Error> {
    if data.len() > MAX_JSON {
        return Err(cannot_open(&format!("{what} is too large")));
    }
    let v: Value = serde_json::from_str(&String::from_utf8_lossy(data))
        .map_err(|_| cannot_open(&format!("{what} is not JSON")))?;
    if !v.is_object() {
        return Err(cannot_open(&format!("{what} is not a JSON object")));
    }
    Ok(v)
}

fn assert_format(format: &Value) -> Result<String, Error> {
    let unknown =
        |m: String| -> Error { Refusal::new(RefusalCode::UnknownFormatVersion, m).into() };
    let n = Regex::new(r"^pcbcraft-project/([0-9]{1,6})$")
        .ok()
        .and_then(|re| {
            let text = js::raw_string(format);
            re.captures(&text).and_then(|c| c[1].parse::<u32>().ok())
        })
        .ok_or_else(|| unknown("the project names no PCBCraft project format".to_owned()))?;
    if n < FORMAT_MIN {
        return Err(unknown(format!("project format pcbcraft-project/{n} is older than the tested ones; save the project with PCBCraft 0.4.0 and try again")));
    }
    if n > FORMAT_MAX || FORMATS_SKIPPED.contains(&n) {
        return Err(unknown(format!("project format pcbcraft-project/{n} is not on the tested list of this systemiragian release")));
    }
    Ok(format!("pcbcraft-project/{n}"))
}

fn describe(manifest: &Value) -> Result<(Project, Vec<Value>), Error> {
    let format = assert_format(js::get(manifest, "format"))?;
    let id = js::string(js::get(manifest, "id"));
    let uuid = Regex::new(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
        .map_err(|e| Error::Failed(e.to_string()))?;
    if !uuid.is_match(&id) {
        return Err(cannot_open("project.json names no project UUID"));
    }
    let leaves = |v: &Value, key: &str| js::get(v, key).as_str().is_some_and(|s| !safe_name(s));
    let sheets = js::array(js::get(manifest, "sheets"));
    if sheets.iter().any(|s| leaves(s, "file")) {
        return Err(unsupported("a registered sheet leaves the project folder"));
    }
    let boards = js::array(js::get(manifest, "boards")).to_vec();
    if boards.len() > 1 {
        return Err(Refusal::new(
            RefusalCode::UnsupportedFormat,
            "the project has more than one board; circuit_digest supports zero or one board",
        )
        .into());
    }
    if boards.iter().any(|b| leaves(b, "folder")) {
        return Err(unsupported("a registered board leaves the project folder"));
    }
    let mut components = Map::new();
    for c in js::array(js::get(manifest, "components")) {
        let key = format!("component-{}", js::raw_string(js::get(c, "id")));
        components.insert(key, c.clone());
    }
    let project = Project {
        path: PathBuf::new(),
        is_archive: false,
        sha256: String::new(),
        id,
        name: js::string(js::get(manifest, "name")),
        format,
        components,
        sheets: sheets
            .iter()
            .map(|s| {
                (
                    js::raw_string(js::get(s, "id")),
                    js::string(js::get(s, "name")),
                )
            })
            .collect(),
        board: None,
    };
    Ok((project, boards))
}

/// Every owned file of a project folder, as sorted relative names with "/" separators. Links out of the folder refuse.
fn list_owned(root: &Path) -> Result<Vec<String>, Error> {
    fn visit(
        root: &Path,
        real: &Path,
        rel: &str,
        seen: &mut HashSet<PathBuf>,
        out: &mut BTreeSet<String>,
    ) -> Result<(), Error> {
        let abs = root.join(rel);
        let link = std::fs::symlink_metadata(&abs).map_err(|_| unreadable())?;
        let mut meta = link.clone();
        if link.file_type().is_symlink() {
            let target = std::fs::canonicalize(&abs).map_err(|_| unreadable())?;
            if !target.starts_with(real) {
                return Err(unsupported(
                    "the project holds a link that leaves its folder",
                ));
            }
            meta = std::fs::metadata(&abs).map_err(|_| unreadable())?;
        }
        if meta.is_dir() {
            let key = std::fs::canonicalize(&abs).map_err(|_| unreadable())?;
            if !seen.insert(key) {
                return Ok(());
            }
            let mut names = Vec::new();
            for entry in std::fs::read_dir(&abs).map_err(|_| unreadable())? {
                let name = entry.map_err(|_| unreadable())?.file_name();
                names.push(name.to_string_lossy().into_owned());
            }
            names.sort();
            for name in names.iter().filter(|n| !n.starts_with('.')) {
                visit(root, real, &format!("{rel}/{name}"), seen, out)?;
            }
        } else if meta.is_file() {
            out.insert(rel.to_owned());
            if out.len() > MAX_FILES {
                return Err(cannot_open("the project holds too many files"));
            }
        }
        Ok(())
    }
    let real = std::fs::canonicalize(root).map_err(|_| unreadable())?;
    let (mut seen, mut out) = (HashSet::new(), BTreeSet::new());
    visit(root, &real, "project.json", &mut seen, &mut out)?;
    for d in OWNED_DIRS {
        if std::fs::symlink_metadata(root.join(d)).is_ok() {
            visit(root, &real, d, &mut seen, &mut out)?;
        }
    }
    Ok(out.into_iter().collect())
}

/// The entries of a .pc archive, by name. Unsafe names and links refuse.
fn archive_entries(data: &[u8]) -> Result<Vec<zip::Entry>, Error> {
    let entries = zip::entries(data).ok_or_else(|| cannot_open("the .pc archive is damaged"))?;
    let mut total = 0u64;
    for e in &entries {
        if !safe_name(&e.name) || e.mode & 0o170000 == 0o120000 {
            return Err(unsupported(
                "the .pc archive holds a path or link that leaves the project",
            ));
        }
        total += e.size;
        if total > MAX_BYTES {
            return Err(cannot_open("the .pc archive is too large"));
        }
    }
    Ok(entries)
}

fn read_archive(given: PathBuf) -> Result<Project, Error> {
    let data = std::fs::read(&given).map_err(|_| unreadable())?;
    let entries = archive_entries(&data)?;
    // A later entry of the same name wins.
    let find = |name: &str| entries.iter().rev().find(|e| e.name == name);
    let read = |e: &zip::Entry| {
        zip::content(&data, e, MAX_JSON).ok_or_else(|| cannot_open("the .pc archive is damaged"))
    };
    let manifest = entries
        .iter()
        .map(|e| e.name.as_str())
        .filter(|n| *n == "project.json" || n.ends_with("/project.json"))
        .min_by_key(|n| n.chars().count())
        .ok_or_else(|| unsupported("the archive holds no project.json"))?;
    let prefix = &manifest[..manifest.len() - "project.json".len()];
    let entry = find(manifest).ok_or_else(unreadable)?;
    let (mut project, boards) = describe(&parse_json(&read(entry)?, "project.json")?)?;
    if let Some(b) = boards.first() {
        let folder = js::raw_string(js::get(b, "folder"));
        let document = match find(&format!("{prefix}boards/{folder}/board.json")) {
            Some(e) => Some(parse_json(&read(e)?, "board.json")?),
            None => None,
        };
        project.board = Some(Board {
            id: js::raw_string(js::get(b, "id")),
            document,
        });
    }
    project.sha256 = sha256(&data);
    project.path = given;
    project.is_archive = true;
    Ok(project)
}

pub fn read_project(file_path: &str) -> Result<Project, Error> {
    let given = resolve(Path::new(file_path));
    let meta = std::fs::metadata(&given)
        .map_err(|_| cannot_open("no file or folder is at the given path"))?;
    let name = given
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let archive = meta.is_file() && name.to_lowercase().ends_with(".pc");
    if meta.is_file() && !archive && name != "project.json" {
        return Err(unsupported("this file is not a native PCBCraft project"));
    }
    if archive {
        if meta.len() > MAX_BYTES {
            return Err(cannot_open("the .pc archive is too large"));
        }
        return read_archive(given);
    }
    let root = if meta.is_dir() {
        given
    } else {
        given.parent().map(Path::to_owned).unwrap_or(given)
    };
    if !root.join("project.json").exists() {
        return Err(unsupported("the folder holds no project.json"));
    }
    let mut lines = String::new();
    let mut documents = std::collections::HashMap::new();
    let mut total = 0;
    for rel in list_owned(&root)? {
        let path = root.join(&rel);
        total += std::fs::metadata(&path).map_err(|_| unreadable())?.len();
        if total > MAX_BYTES {
            return Err(cannot_open("the project is too large"));
        }
        let data = std::fs::read(&path).map_err(|_| unreadable())?;
        lines.push_str(&format!("{rel}\0{}\n", sha256(&data)));
        if rel == "project.json" || rel.ends_with("/board.json") {
            documents.insert(rel, data);
        }
    }
    let manifest = documents.get("project.json").ok_or_else(unreadable)?;
    let (mut project, boards) = describe(&parse_json(manifest, "project.json")?)?;
    if let Some(b) = boards.first() {
        let folder = js::raw_string(js::get(b, "folder"));
        let document = match documents.get(&format!("boards/{folder}/board.json")) {
            Some(d) => Some(parse_json(d, "board.json")?),
            None => None,
        };
        project.board = Some(Board {
            id: js::raw_string(js::get(b, "id")),
            document,
        });
    }
    project.sha256 = sha256(lines.as_bytes());
    project.path = root;
    Ok(project)
}
