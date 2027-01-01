//! The four ends, the paths between them and the one generic remote-app port (INK-R159, INK-R160, INK-R164, INK-R165).
//! The port runs what the PC applications' control surfaces can do today, through the two digests. What they cannot do
//! is refused; no operation here saves a desk.

use serde_json::{json, Value};

use crate::adapters::DeskId;
use crate::app::Deps;
use crate::circuit;
use crate::errors::{Error, Refusal, RefusalCode};
use crate::mechanism;

/// The purpose of the root part, word for word.
pub const PURPOSE: &str = "systemiragian is the bridge between the human, the AI agents, the online desks, and the applications in the user's PC.";

pub const ENDS: [&str; 4] = [
    "humanEnd",
    "agentEnd",
    "onlineDesksEnd",
    "pcApplicationsEnd",
];

/// One path of the root part, as the model connects it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Path {
    pub name: &'static str,
    pub from: &'static str,
    pub to: &'static str,
}

const fn path(name: &'static str, from: &'static str, to: &'static str) -> Path {
    Path { name, from, to }
}

pub const PATHS: [Path; 8] = [
    path(
        "appToDesk",
        "pcApplicationsEnd.toDesk",
        "onlineDesksEnd.fromApp",
    ),
    path(
        "deskToApp",
        "onlineDesksEnd.toApp",
        "pcApplicationsEnd.fromDesk",
    ),
    path("agentToDesk", "agentEnd.toDesk", "onlineDesksEnd.fromAgent"),
    path(
        "agentToApp",
        "agentEnd.toApp",
        "pcApplicationsEnd.fromAgent",
    ),
    path(
        "humanToApp",
        "humanEnd.toApp",
        "pcApplicationsEnd.fromHuman",
    ),
    path("deskToHuman", "onlineDesksEnd.toHuman", "humanEnd.fromDesk"),
    path("humanToSave", "humanEnd.toSave", "onlineDesksEnd.fromHuman"),
    path(
        "appToDatumleafParts",
        "pcApplicationsEnd.toParts",
        "onlineDesksEnd.parts",
    ),
];

/// What a human or an agent may ask a PC application to do.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AppOp {
    Read,
    LoadSavedDeskState,
    Render,
    Check,
    NetlistCompare,
    PreviewUpdate,
    ApplyUpdate,
    ExportForReview,
    Edit,
    ChangeDeskRecord,
}

impl AppOp {
    pub const ALL: [AppOp; 10] = [
        AppOp::Read,
        AppOp::LoadSavedDeskState,
        AppOp::Render,
        AppOp::Check,
        AppOp::NetlistCompare,
        AppOp::PreviewUpdate,
        AppOp::ApplyUpdate,
        AppOp::ExportForReview,
        AppOp::Edit,
        AppOp::ChangeDeskRecord,
    ];
}

/// One request. Fields an operation does not use are ignored.
#[derive(Debug, Clone, Default)]
pub struct AppRequest {
    /// The SolidCraft document or the PCBCraft project on this PC.
    pub file_path: String,
    pub doc_key: String,
    /// A new directory outside the project, for an export.
    pub export_to: Option<String>,
    /// The saved proposal an update applies.
    pub proposal_id: Option<String>,
    pub copperleaf_project: Option<String>,
    pub session: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RemoteAppPort {
    SolidCraft,
    PcbCraft,
}

impl RemoteAppPort {
    pub const ALL: [RemoteAppPort; 2] = [RemoteAppPort::SolidCraft, RemoteAppPort::PcbCraft];

    pub fn host_desk(self) -> DeskId {
        match self {
            RemoteAppPort::SolidCraft => DeskId::Solidleaf,
            RemoteAppPort::PcbCraft => DeskId::Copperleaf,
        }
    }

    /// Why this application cannot be asked to do `op`, or None when it can.
    pub fn refusal(self, op: AppOp) -> Option<Refusal> {
        use AppOp::*;
        let supported = match self {
            RemoteAppPort::SolidCraft => matches!(op, Read | Check | ExportForReview),
            RemoteAppPort::PcbCraft => !matches!(op, LoadSavedDeskState | Edit | ChangeDeskRecord),
        };
        if supported {
            return None;
        }
        if op == ChangeDeskRecord {
            return Some(Refusal::new(
                RefusalCode::SaveForbidden,
                "only a human changes a desk record, by saving a proposal; nothing was written",
            ));
        }
        // The model names no code for an operation a control surface cannot do. The host desk's own code says what is
        // missing: without its face there is no saved state to load and nowhere to stage an edit.
        let (desk, code) = match self {
            RemoteAppPort::SolidCraft => ("solidleaf", RefusalCode::SolidleafFaceUnavailable),
            RemoteAppPort::PcbCraft => ("copperleaf", RefusalCode::CopperleafFaceUnavailable),
        };
        Some(Refusal::new(
            code,
            format!("this operation is not supported yet: it needs the {desk} desk face or a control command the application does not have; nothing was read or written"),
        ))
    }

    /// Runs one operation. None of them saves a desk.
    pub async fn run(
        self,
        deps: &Deps,
        forwards: &mut circuit::Forwards,
        op: AppOp,
        request: &AppRequest,
    ) -> Result<Value, Error> {
        if let Some(refused) = self.refusal(op) {
            return Err(refused.into());
        }
        match self {
            RemoteAppPort::SolidCraft => solidcraft(deps, op, request).await,
            RemoteAppPort::PcbCraft => pcbcraft(deps, forwards, op, request).await,
        }
    }
}

fn export_target(request: &AppRequest) -> Result<&str, Error> {
    request
        .export_to
        .as_deref()
        .filter(|t| !t.is_empty())
        .ok_or_else(|| Refusal::new(RefusalCode::Usage, "an export needs a new directory").into())
}

async fn solidcraft(deps: &Deps, op: AppOp, request: &AppRequest) -> Result<Value, Error> {
    if op == AppOp::ExportForReview {
        let urdf = mechanism::export_for_review(deps, &request.file_path, export_target(request)?);
        return Ok(json!({ "export": urdf.await?, "requiresHumanReview": true }));
    }
    let input = mechanism::Input {
        file_path: request.file_path.clone(),
        doc_key: request.doc_key.clone(),
        session_key: request.session.clone(),
        dry_run: true,
        prune: false,
        cross_check_urdf: op == AppOp::Check,
        stage_to_solidleaf: false,
        solidleaf_project: None,
    };
    mechanism::digest(deps, &input).await
}

async fn pcbcraft(
    deps: &Deps,
    forwards: &mut circuit::Forwards,
    op: AppOp,
    request: &AppRequest,
) -> Result<Value, Error> {
    let export = match op {
        AppOp::ExportForReview => Some(export_target(request)?.to_owned()),
        _ => None,
    };
    let operation = match op {
        AppOp::NetlistCompare => "readBack",
        AppOp::PreviewUpdate => "previewForwardUpdate",
        AppOp::ApplyUpdate => "applyForwardUpdate",
        _ => "digest",
    };
    let input = circuit::Input {
        file_path: request.file_path.clone(),
        doc_key: request.doc_key.clone(),
        operation: Some(operation.to_owned()),
        session: request.session.clone(),
        // The circuit digest writes files only outside a dry run.
        dry_run: Some(!matches!(op, AppOp::ApplyUpdate | AppOp::ExportForReview)),
        prune: false,
        include_step: false,
        include_renders: op == AppOp::Render,
        stage_to_copperleaf: false,
        copperleaf_project: request.copperleaf_project.clone(),
        forward_proposal_id: request.proposal_id.clone(),
        export_fabrication_to: export,
    };
    circuit::digest(deps, &input, forwards).await
}
