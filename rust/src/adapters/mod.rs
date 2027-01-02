//! One core, one adapter per product desk (INK-R01, R23, R143 to R165). Every [`DeskId`] has exactly one registry entry
//! in [`ADAPTERS`], and every adapter sits behind the [`DeskAdapter`] port. None of them can save, commit or merge.

pub mod atelier;
pub mod copperleaf_circuit;
pub mod datumleaf;
pub mod endleaf;
pub mod solidleaf;
pub mod sysmledge;
pub mod unavailable;

pub use atelier::{ATELIER_KEY_NAME, ATELIER_TICKET_NAME};
pub use datumleaf::{DATUMLEAF_FACE_URL, DATUMLEAF_READ_ONLY};
pub use sysmledge::SYSMLEDGE_READ_ONLY;

use crate::account::ResolvedDesk;
use crate::adapters::copperleaf_circuit::{CircuitBaseline, ProposalState};
use crate::core::{DeskAdapter, Fut};
use crate::errors::{Error, Refusal, RefusalCode};
use crate::store::SecretStore;

/// INK-R143: the product desks (`DeskId` in the model).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeskId {
    Sysmledge,
    Atelier,
    Solidleaf,
    Copperleaf,
    Datumleaf,
    Endleaf,
    Syngraph,
}

impl DeskId {
    pub const ALL: &'static [DeskId] = &[
        DeskId::Sysmledge,
        DeskId::Atelier,
        DeskId::Solidleaf,
        DeskId::Copperleaf,
        DeskId::Datumleaf,
        DeskId::Endleaf,
        DeskId::Syngraph,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            DeskId::Sysmledge => "sysmledge",
            DeskId::Atelier => "atelier",
            DeskId::Solidleaf => "solidleaf",
            DeskId::Copperleaf => "copperleaf",
            DeskId::Datumleaf => "datumleaf",
            DeskId::Endleaf => "endleaf",
            DeskId::Syngraph => "syngraph",
        }
    }

    pub fn parse(s: &str) -> Option<DeskId> {
        DeskId::ALL.iter().copied().find(|d| d.as_str() == s)
    }
}

/// What a desk's adapter can do in this release.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Availability {
    /// Status, diff, pull and read calls.
    Supported,
    /// Read calls only: the desk has no export.
    ReadOnly,
    /// No face the adapter can reach: every operation refuses.
    FaceUnavailable,
}

impl Availability {
    pub const fn as_str(self) -> &'static str {
        match self {
            Availability::Supported => "supported",
            Availability::ReadOnly => "readOnly",
            Availability::FaceUnavailable => "faceUnavailable",
        }
    }
}

/// One registry entry.
#[derive(Debug, Clone, Copy)]
pub struct AdapterSpec {
    pub desk: DeskId,
    pub availability: Availability,
    /// INK-R149: the tools desk_call may relay, known without a connection.
    pub read_only: &'static [&'static str],
    /// The refusal of desk_status, desk_diff and desk_pull.
    pub sync_refusal: Option<RefusalCode>,
    /// The refusal of desk_call.
    pub call_refusal: Option<RefusalCode>,
}

const fn face_unavailable(desk: DeskId, code: RefusalCode) -> AdapterSpec {
    AdapterSpec {
        desk,
        availability: Availability::FaceUnavailable,
        read_only: &[],
        sync_refusal: Some(code),
        call_refusal: Some(code),
    }
}

const fn read_only(
    desk: DeskId,
    tools: &'static [&'static str],
    no_export: RefusalCode,
) -> AdapterSpec {
    AdapterSpec {
        desk,
        availability: Availability::ReadOnly,
        read_only: tools,
        sync_refusal: Some(no_export),
        call_refusal: None,
    }
}

/// INK-R144: the adapter registry.
pub const ADAPTERS: &[AdapterSpec] = &[
    AdapterSpec {
        desk: DeskId::Sysmledge,
        availability: Availability::Supported,
        read_only: SYSMLEDGE_READ_ONLY,
        sync_refusal: None,
        call_refusal: None,
    },
    read_only(
        DeskId::Atelier,
        atelier::ATELIER_DESK_READ_ONLY,
        RefusalCode::AtelierExportUnavailable,
    ),
    face_unavailable(DeskId::Solidleaf, RefusalCode::SolidleafFaceUnavailable),
    face_unavailable(DeskId::Copperleaf, RefusalCode::CopperleafFaceUnavailable),
    read_only(
        DeskId::Datumleaf,
        DATUMLEAF_READ_ONLY,
        RefusalCode::DatumleafExportUnavailable,
    ),
    read_only(
        DeskId::Endleaf,
        endleaf::ENDLEAF_READ_ONLY,
        RefusalCode::EndleafExportUnavailable,
    ),
    face_unavailable(DeskId::Syngraph, RefusalCode::SyngraphFaceUnavailable),
];

/// VER-120: each desk has exactly one adapter and each adapter a registered desk. The failures name the desk.
pub fn check_registry(desks: &[&str], adapters: &[&str]) -> Result<(), Vec<String>> {
    let mut bad = Vec::new();
    for d in desks {
        match adapters.iter().filter(|a| *a == d).count() {
            1 => {}
            0 => bad.push(format!("desk \"{d}\" has no adapter")),
            _ => bad.push(format!("desk \"{d}\" has more than one adapter")),
        }
    }
    for a in adapters.iter().filter(|a| !desks.contains(a)) {
        bad.push(format!("adapter \"{a}\" has no registered desk"));
    }
    if bad.is_empty() {
        Ok(())
    } else {
        Err(bad)
    }
}

/// INK-R144: the entry of a registered desk; a registered desk without one refuses deskAdapterMissing.
pub fn adapter_in<'a>(adapters: &'a [AdapterSpec], desk: &str) -> Result<&'a AdapterSpec, Refusal> {
    adapters
        .iter()
        .find(|a| a.desk.as_str() == desk)
        .ok_or_else(|| {
            Refusal::new(
                RefusalCode::DeskAdapterMissing,
                format!("desk \"{desk}\" has no adapter; nothing was written"),
            )
        })
}

/// The entry for an adapter name, when it names a product desk.
pub fn spec_of(adapter: &str) -> Option<&'static AdapterSpec> {
    ADAPTERS.iter().find(|a| a.desk.as_str() == adapter)
}

/// INK-R148: the refusal of a MemNet read or write on a desk whose face offers none: the desk's own code.
pub fn memnet_refusal(desk: &str) -> Refusal {
    let code = match spec_of(desk) {
        Some(s) if s.desk == DeskId::Sysmledge => RefusalCode::SysmledgeFaceUnavailable,
        Some(s) => s.sync_refusal.unwrap_or(RefusalCode::AdapterStub),
        None => RefusalCode::AdapterStub,
    };
    Refusal::new(
        code,
        format!("the {desk} desk's face offers no MemNet access to this release; nothing was read or written"),
    )
}

/// INK-R38: each adapter's read-only allowlist.
pub fn read_only_for(adapter: &str) -> &'static [&'static str] {
    spec_of(adapter).map_or(&[], |s| s.read_only)
}

/// What circuit_digest asks of the Copperleaf adapter besides `stage_proposal` (INK-R92, R95).
pub trait CircuitDesk: DeskAdapter {
    fn read_baseline<'a>(
        &'a self,
        project_id: &'a str,
        doc_key: &'a str,
    ) -> Fut<'a, CircuitBaseline>;
    fn read_proposal<'a>(
        &'a self,
        project_id: &'a str,
        proposal_id: &'a str,
    ) -> Fut<'a, Option<ProposalState>>;
}

/// The adapter mechanism_digest stages through (INK-R84). Its face is unavailable in this release.
pub fn solidleaf_adapter() -> unavailable::Unavailable {
    unavailable::Unavailable(face_unavailable(
        DeskId::Solidleaf,
        RefusalCode::SolidleafFaceUnavailable,
    ))
}

/// The adapter circuit_digest stages through (INK-R94). Its face is unavailable in this release.
pub fn copperleaf_adapter() -> unavailable::Unavailable {
    unavailable::Unavailable(face_unavailable(
        DeskId::Copperleaf,
        RefusalCode::CopperleafFaceUnavailable,
    ))
}

/// Picks the adapter named by the desk link. A face-unavailable adapter sends nothing.
pub async fn connect(
    r: &ResolvedDesk,
    store: &dyn SecretStore,
) -> Result<Box<dyn DeskAdapter>, Error> {
    let Some(desk) = DeskId::parse(&r.link.adapter) else {
        return Err(Refusal::new(
            RefusalCode::NoSuchDesk,
            format!("unknown adapter {}", r.link.adapter),
        )
        .into());
    };
    let spec = adapter_in(ADAPTERS, desk.as_str())?;
    Ok(match desk {
        DeskId::Sysmledge => Box::new(sysmledge::connect(r).await?),
        DeskId::Datumleaf => Box::new(datumleaf::connect(r).await?),
        DeskId::Endleaf => Box::new(endleaf::connect(r).await?),
        DeskId::Atelier => Box::new(atelier::connect_desk(r, store).await?),
        DeskId::Solidleaf | DeskId::Copperleaf | DeskId::Syngraph => {
            Box::new(unavailable::Unavailable(*spec))
        }
    })
}
