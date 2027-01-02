//! Datumleaf (INK-R39, R40): the public face, read only. The allowlist is checked before this connects, and the
//! connection never carries an Authorization header or any credential.

use serde_json::{Map, Value};

use super::sysmledge::{call_json, map_transport_error};
use crate::account::ResolvedDesk;
use crate::config::assert_safe_url;
use crate::core::{DeskAdapter, Fut, RemoteStatus};
use crate::errors::{Error, Refusal, RefusalCode};
use crate::mcp_client::McpClient;

pub const DATUMLEAF_FACE_URL: &str = "https://datumleaf.inkmirage.xyz/mcp";

/// INK-R40: the public read tools desk_call may relay. prepare_write and submit_write are not on it.
pub const DATUMLEAF_READ_ONLY: &[&str] = &[
    "resolve_part",
    "get_specs",
    "compare_parts",
    "search_by_spec",
    "cite",
    "list_parameters",
    "get_source",
    "explain_discrepancy",
    "get_history",
    "neighbors",
    "traverse",
    "path",
    "guide",
];

/// INK-R40 noSync: no export and no stamp, so status, diff and pull refuse and write nothing.
pub fn no_sync() -> Refusal {
    Refusal::new(
        RefusalCode::DatumleafExportUnavailable,
        "Datumleaf has no export and no stamp; desk_status, desk_diff and desk_pull do not apply to it. Nothing was written",
    )
}

pub struct Datumleaf {
    client: McpClient,
}

pub async fn connect(r: &ResolvedDesk) -> Result<Datumleaf, Error> {
    let url = assert_safe_url(&r.link.face_url)?;
    let client = McpClient::connect(&url, None, true)
        .await
        .map_err(map_transport_error)?;
    Ok(Datumleaf { client })
}

fn nope<'a, T: Send + 'a>() -> Fut<'a, T> {
    Box::pin(async { Err(no_sync().into()) })
}

impl DeskAdapter for Datumleaf {
    fn id(&self) -> &'static str {
        "datumleaf"
    }
    fn stamp_path(&self) -> String {
        "datumleaf/.desk-rev".to_owned()
    }
    fn applied_path(&self, file: &str) -> String {
        format!("datumleaf/{file}")
    }
    fn read_only_calls(&self) -> &'static [&'static str] {
        DATUMLEAF_READ_ONLY
    }
    fn status<'a>(&'a self, _file: &'a str) -> Fut<'a, RemoteStatus> {
        nope()
    }
    fn export_file<'a>(&'a self, _file: &'a str) -> Fut<'a, Vec<u8>> {
        nope()
    }
    fn list_files(&self) -> Fut<'_, Vec<String>> {
        nope()
    }
    fn call_tool<'a>(&'a self, name: &'a str, args: Map<String, Value>) -> Fut<'a, Value> {
        Box::pin(call_json(&self.client, None, name, args))
    }
}
