//! Endleaf (INK-R157): read calls only, with the desk's own credential. It has no export, so status, diff and pull
//! refuse endleafExportUnavailable.

use serde_json::{Map, Value};

use super::sysmledge::{call_json, map_transport_error};
use crate::account::ResolvedDesk;
use crate::config::assert_safe_url;
use crate::core::{DeskAdapter, Fut, RemoteStatus};
use crate::errors::{Error, Refusal, RefusalCode};
use crate::mcp_client::McpClient;

pub const ENDLEAF_READ_ONLY: &[&str] = &[
    "guide",
    "getQuota",
    "readDocument",
    "checkDocument",
    "diffDocument",
];

pub fn no_export() -> Refusal {
    Refusal::new(
        RefusalCode::EndleafExportUnavailable,
        "Endleaf has no export and no stamp; desk_status, desk_diff and desk_pull do not apply to it. Nothing was written",
    )
}

pub struct Endleaf {
    client: McpClient,
}

pub async fn connect(r: &ResolvedDesk) -> Result<Endleaf, Error> {
    let url = assert_safe_url(&r.link.face_url)?;
    let client = McpClient::connect(&url, Some(&r.bearer), true)
        .await
        .map_err(map_transport_error)?;
    Ok(Endleaf { client })
}

fn nope<'a, T: Send + 'a>() -> Fut<'a, T> {
    Box::pin(async { Err(no_export().into()) })
}

impl DeskAdapter for Endleaf {
    fn id(&self) -> &'static str {
        "endleaf"
    }
    fn stamp_path(&self) -> String {
        "endleaf/.desk-rev".to_owned()
    }
    fn applied_path(&self, file: &str) -> String {
        format!("endleaf/{file}")
    }
    fn read_only_calls(&self) -> &'static [&'static str] {
        ENDLEAF_READ_ONLY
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
