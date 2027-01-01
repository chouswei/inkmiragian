//! INK-R78 to INK-R84, INK-R98, INK-R100: the one core behind the mechanism_digest tool and
//! `systemiragian mechanism digest`. Hash the files, check the tested versions, query headless SolidCraft, optionally
//! cross-check against URDF, build the graph, write MemNet, then stage through the Solidleaf adapter when asked. A dry run (the
//! default) writes nowhere and contacts neither MemNet nor Solidleaf.

mod graph;
mod solidcraft;
mod write;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use regex::Regex;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use crate::adapters;
use crate::adapters::solidleaf::SolidleafDigestProposal;
use crate::app::{self, Deps};
use crate::core::DeskAdapter;
use crate::errors::{Error, Refusal, RefusalCode};
use crate::gateway::Gateway;
use crate::js;
use crate::memnet;
use graph::{Graph, Replies};

const SESSIONS_FILE: &str = "mechanism-sessions.json";

#[derive(Default)]
pub struct Input {
    pub file_path: String,
    pub doc_key: String,
    pub session_key: Option<String>,
    pub dry_run: bool,
    pub prune: bool,
    pub cross_check_urdf: bool,
    pub stage_to_solidleaf: bool,
    pub solidleaf_project: Option<String>,
}

fn refuse(code: RefusalCode, message: impl Into<String>) -> Error {
    Refusal::new(code, message).into()
}

fn sha_hex(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}

fn read_source(path: &Path) -> Result<Vec<u8>, Error> {
    let unreadable = || {
        refuse(
            RefusalCode::Usage,
            format!("cannot read the CAD file {}", path.display()),
        )
    };
    if !path.is_file() {
        return Err(unreadable());
    }
    std::fs::read(path).map_err(|_| unreadable())
}

/// INK-R79, INK-R80: every linked file must be there and of a tested format.
async fn linked_files(cad: &mut solidcraft::Session) -> Result<BTreeMap<PathBuf, String>, Error> {
    let reply = cad.execute("component.links", json!({})).await?;
    let links = reply["links"].as_array().ok_or_else(|| {
        refuse(
            RefusalCode::SolidcraftFailed,
            "SolidCraft returned an unexpected component.links reply",
        )
    })?;
    let mut out = BTreeMap::new();
    let cad_file =
        Regex::new(r"(?i)\.(sc|solidcraft)$").map_err(|e| Error::Failed(e.to_string()))?;
    for link in links {
        let file = js::get(link, "file");
        let path = file.as_str().map(Path::new).filter(|p| p.is_absolute());
        let Some(path) = path.filter(|_| js::get(link, "found") != &Value::Bool(false)) else {
            let named = if file.is_null() {
                "(unnamed)".to_owned()
            } else {
                js::string(file)
            };
            let named: String = named.chars().take(200).collect();
            return Err(refuse(
                RefusalCode::SolidcraftFailed,
                format!("a linked file is missing: {named}"),
            ));
        };
        let bytes = read_source(path)?;
        if cad_file.is_match(&path.to_string_lossy()) {
            solidcraft::tested_format(&bytes)?;
        }
        out.insert(path.to_path_buf(), sha_hex(&bytes));
    }
    Ok(out)
}

struct Urdf {
    /// None when SolidCraft gave no URDF file.
    moving: Option<Vec<String>>,
}

impl Urdf {
    /// INK-R82: a difference is a warning; URDF never changes the graph.
    fn compare(&self, graph: &Graph) -> (String, Vec<String>) {
        let Some(moving) = &self.moving else {
            return (
                "URDF cross-check did not run".to_owned(),
                vec!["URDF cross-check did not run: SolidCraft gave no URDF file".to_owned()],
            );
        };
        let joints: Vec<&str> = graph
            .nodes
            .iter()
            .filter(|n| {
                n.label == "MechJoint"
                    && n.prop("jointKind") != "rigid"
                    && n.prop("suppressed") != "true"
            })
            .map(|n| n.prop("name"))
            .collect();
        let missing: Vec<&str> = joints
            .iter()
            .copied()
            .filter(|n| !moving.iter().any(|m| m == n))
            .collect();
        let extra: Vec<&str> = moving
            .iter()
            .map(String::as_str)
            .filter(|n| !joints.contains(n))
            .collect();
        let summary = format!(
            "URDF has {} moving joints, SolidCraft {}",
            moving.len(),
            joints.len()
        );
        let mut warnings = Vec::new();
        if !missing.is_empty() {
            warnings.push(format!(
                "URDF cross-check: not in URDF (loop-closing joints are expected here): {}",
                missing.join(", ")
            ));
        }
        if !extra.is_empty() {
            let joined: String = extra.join(", ").chars().take(300).collect();
            warnings.push(format!("URDF cross-check: only in URDF: {joined}"));
        }
        (summary, warnings)
    }
}

async fn export_urdf(cad: &mut solidcraft::Session, dir: &Path) -> Result<Urdf, Error> {
    let path = dir.join("crosscheck.urdf");
    let exported = cad
        .execute("file.export", json!({ "path": path.to_string_lossy() }))
        .await;
    let text = exported.ok().and_then(|_| std::fs::read(&path).ok());
    let joint = Regex::new(r#"<joint\s+name="([^"]*)"\s+type="([^"]*)""#)
        .map_err(|e| Error::Failed(e.to_string()))?;
    let moving = text.map(|bytes| {
        let text = String::from_utf8_lossy(&bytes);
        let mut names: Vec<String> = Vec::new();
        for m in joint.captures_iter(&text) {
            if &m[2] != "fixed" && !names.iter().any(|n| n == &m[1]) {
                names.push(m[1].to_owned());
            }
        }
        names
    });
    Ok(Urdf { moving })
}

struct Extracted {
    replies: Replies,
    version: String,
    format: String,
    source_sha256: String,
    urdf: Option<Urdf>,
}

async fn query(
    cad: &mut solidcraft::Session,
    file: &Path,
    main: &[u8],
    urdf_dir: Option<&Path>,
    format: String,
) -> Result<Extracted, Error> {
    let linked = linked_files(cad).await?;
    let replies = Replies {
        joints: cad.execute("joint.list", json!({})).await?,
        mass: cad.execute("assembly.mass_properties", json!({})).await?,
        bom: cad.execute("assembly.bom", json!({})).await?,
        document: cad.execute("document.inspect", json!({})).await?,
    };
    let urdf = match urdf_dir {
        Some(dir) => Some(export_urdf(cad, dir).await?),
        None => None,
    };
    let main_sha = sha_hex(main);
    for (path, sha) in
        std::iter::once((file, &main_sha)).chain(linked.iter().map(|(p, s)| (p.as_path(), s)))
    {
        if &sha_hex(&read_source(path)?) != sha {
            return Err(refuse(
                RefusalCode::SolidcraftFailed,
                "a CAD file changed while it was read; run the digest again",
            ));
        }
    }
    // Content only, so the same files give the same hash in any folder.
    let source_sha256 = if linked.is_empty() {
        main_sha
    } else {
        let mut shas: Vec<&String> = linked.values().collect();
        shas.sort();
        let mut all = vec![&main_sha];
        all.extend(shas);
        sha_hex(json!(all).to_string().as_bytes())
    };
    Ok(Extracted {
        replies,
        version: cad.version().to_owned(),
        format,
        source_sha256,
        urdf,
    })
}

async fn extract(input: &Input, deps: &Deps) -> Result<Extracted, Error> {
    let file = std::path::absolute(&input.file_path)?;
    if file
        .to_string_lossy()
        .to_ascii_lowercase()
        .ends_with(".urdf")
    {
        return Err(refuse(
            RefusalCode::UrdfNotPrimary,
            "URDF is only a cross-check; give the SolidCraft .sc file",
        ));
    }
    let main = read_source(&file)?;
    let format = solidcraft::tested_format(&main)?;
    let program = solidcraft::find(&deps.env)?;
    // Removed when dropped.
    let temp = if input.cross_check_urdf {
        Some(
            tempfile::Builder::new()
                .prefix("systemiragian-urdf-")
                .tempdir()?,
        )
    } else {
        None
    };
    // Resolved so that SolidCraft sees the same path.
    let urdf_dir = temp
        .as_ref()
        .map(|t| std::fs::canonicalize(t.path()))
        .transpose()?;
    let mut cad = solidcraft::open(&program, &file, urdf_dir.as_deref()).await?;
    let done = query(&mut cad, &file, &main, urdf_dir.as_deref(), format).await;
    cad.close().await;
    done
}

/// INK-R165 exportForReview: the URDF of a tested document, written to a new directory the caller names. The document
/// is not changed.
pub async fn export_for_review(deps: &Deps, file_path: &str, to: &str) -> Result<String, Error> {
    let file = std::path::absolute(file_path)?;
    let main = read_source(&file)?;
    solidcraft::tested_format(&main)?;
    let program = solidcraft::find(&deps.env)?;
    let dir = std::path::absolute(to)?;
    std::fs::create_dir(&dir)
        .map_err(|_| refuse(RefusalCode::Usage, "an export needs a new directory"))?;
    let dir = std::fs::canonicalize(dir)?;
    let project = std::fs::canonicalize(&file)?;
    if project.parent().is_some_and(|p| dir.starts_with(p)) {
        let _ = std::fs::remove_dir(&dir);
        return Err(refuse(
            RefusalCode::Usage,
            "an export goes outside the project",
        ));
    }
    let target = dir.join("review.urdf");
    let done = async {
        let mut cad = solidcraft::open(&program, &file, Some(&dir)).await?;
        let sent = cad
            .execute("file.export", json!({ "path": target.to_string_lossy() }))
            .await;
        cad.close().await;
        sent.map(|_| ())
    }
    .await;
    match done {
        Ok(()) if target.is_file() => Ok("review.urdf".to_owned()),
        other => {
            let _ = std::fs::remove_dir_all(&dir);
            other?;
            Err(refuse(
                RefusalCode::SolidcraftFailed,
                "SolidCraft wrote no export",
            ))
        }
    }
}

/// `Label=n`, sorted as the Node release sorts them.
fn counts<'a>(names: impl Iterator<Item = &'a str>) -> Vec<String> {
    let mut all: BTreeMap<&str, usize> = BTreeMap::new();
    for name in names {
        *all.entry(name).or_default() += 1;
    }
    let mut all: Vec<(&str, usize)> = all.into_iter().collect();
    all.sort_by(|a, b| js::locale_cmp(a.0, b.0));
    all.into_iter().map(|(n, c)| format!("{n}={c}")).collect()
}

/// The session given, else the one kept for this document and target, else a new one.
async fn session(
    g: &Gateway,
    input: &Input,
    dir: &Path,
) -> Result<(String, memnet::Limits), Error> {
    let kind = write::kind();
    let required = |m: &str| refuse(RefusalCode::SessionRequired, m);
    if let Some(id) = &input.session_key {
        let limits = memnet::session_rows(g, id, &kind)
            .await?
            .ok_or_else(|| required("MemNet does not have that session; nothing was written"))?;
        return Ok((id.clone(), limits));
    }
    let slot = format!("{} {}", g.target(), input.doc_key);
    if let Some(id) = memnet::kept_session(dir, SESSIONS_FILE, &slot) {
        if let Some(limits) = memnet::session_rows(g, &id, &kind).await? {
            return Ok((id, limits));
        }
    }
    let id = memnet::open_session(g, &kind).await?;
    memnet::keep_session(dir, SESSIONS_FILE, &slot, &id)?;
    let limits = memnet::session_rows(g, &id, &kind)
        .await?
        .ok_or_else(|| required("MemNet lost the new session; nothing was written"))?;
    Ok((id, limits))
}

fn word(value: &str, max: usize, extra: &str) -> bool {
    (1..=max).contains(&value.len())
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || extra.contains(c))
}

pub async fn digest(deps: &Deps, input: &Input) -> Result<Value, Error> {
    digest_through(deps, input, &adapters::solidleaf_adapter()).await
}

/// `digest` with the Solidleaf adapter given.
pub async fn digest_through(
    deps: &Deps,
    input: &Input,
    solidleaf: &dyn DeskAdapter,
) -> Result<Value, Error> {
    let usage = |m: &str| refuse(RefusalCode::Usage, m);
    if input.file_path.is_empty() {
        return Err(usage("filePath is required"));
    }
    if !word(&input.doc_key, 64, "_.-") {
        return Err(usage("docKey uses 1-64 chars of A-Z a-z 0-9 _ . -"));
    }
    if input
        .session_key
        .as_deref()
        .is_some_and(|s| !word(s, 128, "._:-"))
    {
        return Err(usage("sessionKey is not a valid MemNet session id"));
    }
    let project = input.solidleaf_project.as_deref().filter(|p| !p.is_empty());
    if input.stage_to_solidleaf && project.is_none() {
        return Err(usage("stageToSolidleaf needs solidleafProject"));
    }

    // A refused target or a missing credential stops before SolidCraft starts and before anything is written.
    let gateway = if input.dry_run {
        None
    } else {
        Some(Gateway::open(&deps.env, &deps.account.dir).await?)
    };
    let x = extract(input, deps).await?;
    let graph = graph::build(&input.doc_key, &x.replies)?;
    let hash = graph::graph_hash(&graph);
    let check = x.urdf.as_ref().map(|u| u.compare(&graph));
    let mut warnings = graph.warnings.clone();
    if let Some((_, more)) = &check {
        warnings.extend(more.iter().cloned());
    }
    if input.dry_run && input.stage_to_solidleaf {
        warnings.push("dry run: nothing was staged on Solidleaf".to_owned());
    }

    let mut result = Map::new();
    let mut set = |k: &str, v: Value| {
        result.insert(k.to_owned(), v);
    };
    set("dryRun", input.dry_run.into());
    set("sourceSha256", x.source_sha256.clone().into());
    set("canonicalGraphHash", hash.clone().into());
    set("solidcraftVersion", x.version.clone().into());
    set("cadFormatVersion", x.format.clone().into());
    set("noop", false.into());
    set(
        "nodeCounts",
        counts(graph.nodes.iter().map(|n| n.label)).into(),
    );
    set(
        "edgeCounts",
        counts(graph.edges.iter().map(|e| e.kind)).into(),
    );
    set("totalDof", graph.total_dof.into());
    set("totalMass", js::number(graph.total_mass));
    set("warnings", warnings.into());
    if let Some((summary, _)) = check {
        set("urdfCrossCheckSummary", summary.into());
    }
    for k in ["created", "updated", "unchanged", "stale", "pruned"] {
        set(k, 0.into());
    }
    let Some(gateway) = gateway else {
        return Ok(Value::Object(result));
    };

    // INK-R98: staging, which goes only through the desk's adapter, comes before any MemNet change, so a refused stage
    // changes nothing. Only a face this release cannot reach lets the MemNet write go on, and is answered after it.
    let mut unreachable_face = None;
    if let Some(project) = project.filter(|_| input.stage_to_solidleaf) {
        let proposal = SolidleafDigestProposal {
            project_id: project.to_owned(),
            // The adapter reads the desk revision it stages against and returns it.
            base_rev: String::new(),
            doc_key: input.doc_key.clone(),
            source_sha256: x.source_sha256.clone(),
            canonical_graph_hash: hash.clone(),
            solidcraft_version: x.version.clone(),
            cad_format_version: x.format.clone(),
            digest_schema_version: "1",
            human_save_required: true,
        };
        let mut payload =
            serde_json::to_value(&proposal).map_err(|e| Error::Failed(e.to_string()))?;
        payload["nodes"] = graph.nodes.iter().map(graph::Node::json).collect();
        payload["edges"] = graph.edges.iter().map(graph::Edge::json).collect();
        match solidleaf.stage_proposal(&payload).await {
            Ok(staged) => {
                for (to, from) in [
                    ("stagedProposalId", "proposalId"),
                    ("stagedBaseRev", "baseRev"),
                ] {
                    result.insert(to.to_owned(), js::get(&staged, from).clone());
                }
            }
            Err(e) if e.refusal_code() == Some(RefusalCode::SolidleafFaceUnavailable) => {
                unreachable_face = Some(e);
            }
            Err(e) => return Err(e),
        }
    }
    let written = async {
        let (id, limits) = session(&gateway, input, &deps.account.dir).await?;
        let provenance = write::Provenance {
            source_sha256: &x.source_sha256,
            graph_hash: &hash,
            solidcraft_version: &x.version,
            cad_format_version: &x.format,
        };
        write::write(
            &gateway,
            &id,
            limits,
            &graph,
            &input.doc_key,
            &provenance,
            input.prune,
        )
        .await
    }
    .await;
    let counts = written?;
    for (k, v) in [
        ("noop", Value::from(counts.noop)),
        ("created", counts.created.into()),
        ("updated", counts.updated.into()),
        ("unchanged", counts.unchanged.into()),
        ("stale", counts.stale.into()),
        ("pruned", counts.pruned.into()),
    ] {
        result.insert(k.to_owned(), v);
    }

    if let Some(refused) = unreachable_face {
        return Err(app::after_memnet(refused));
    }
    Ok(Value::Object(result))
}
