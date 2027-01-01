//! One core, one adapter per desk (INK-R01, R23, R24). SysMLEdge and Datumleaf (read only) are real; Endleaf and
//! Copperleaf are stubs. Solidleaf takes mechanism digest proposals only (INK-R84).

pub mod atelier;
pub mod copperleaf_circuit;
pub mod datumleaf;
pub mod solidleaf;
pub mod stubs;
pub mod sysmledge;

pub use atelier::{ATELIER_KEY_NAME, ATELIER_TICKET_NAME};
pub use datumleaf::{DATUMLEAF_FACE_URL, DATUMLEAF_READ_ONLY};
pub use sysmledge::SYSMLEDGE_READ_ONLY;

use crate::account::ResolvedDesk;
use crate::core::DeskAdapter;
use crate::errors::{Error, Refusal, RefusalCode};

pub const ADAPTERS: &[&str] = &[
    "sysmledge",
    "endleaf",
    "copperleaf",
    "datumleaf",
    "solidleaf",
];

/// INK-R38: each adapter's read-only allowlist, known without a connection. The stubs relay nothing.
pub fn read_only_for(adapter: &str) -> &'static [&'static str] {
    match adapter {
        "sysmledge" => SYSMLEDGE_READ_ONLY,
        "datumleaf" => DATUMLEAF_READ_ONLY,
        _ => &[],
    }
}

/// Picks the adapter named by the desk link.
pub async fn connect(r: &ResolvedDesk) -> Result<Box<dyn DeskAdapter>, Error> {
    Ok(match r.link.adapter.as_str() {
        "sysmledge" => Box::new(sysmledge::connect(r).await?),
        "endleaf" => Box::new(stubs::Stub("endleaf")),
        "copperleaf" => Box::new(stubs::Stub("copperleaf")),
        "datumleaf" => Box::new(datumleaf::connect(r).await?),
        "solidleaf" => {
            return Err(Refusal::new(
                RefusalCode::Usage,
                "a Solidleaf desk takes only mechanism digest proposals (mechanism_digest with stageToSolidleaf)",
            )
            .into())
        }
        other => {
            return Err(Refusal::new(
                RefusalCode::NoSuchDesk,
                format!("unknown adapter {other}"),
            )
            .into())
        }
    })
}
