//! A desk whose face the adapter cannot reach (INK-R154, R155, R158): every operation refuses with the desk's own code
//! and writes nothing.

use serde_json::{Map, Value};

use super::copperleaf_circuit::{CircuitBaseline, ProposalState};
use super::{AdapterSpec, CircuitDesk};
use crate::core::{DeskAdapter, Fut, RemoteStatus};
use crate::errors::{Error, Refusal, RefusalCode};
use crate::graph_view::DeskRead;

pub struct Unavailable(pub AdapterSpec);

pub fn face_refusal(desk: &str, code: RefusalCode) -> Refusal {
    Refusal::new(
        code,
        match code {
            RefusalCode::AtelierExportUnavailable
            | RefusalCode::DatumleafExportUnavailable
            | RefusalCode::EndleafExportUnavailable => format!("the {desk} desk has no export and no stamp; desk_status, desk_diff and desk_pull do not apply to it. Nothing was written"),
            _ => format!("the {desk} desk has no face this release can reach; nothing was read or written"),
        },
    )
}

impl Unavailable {
    fn nope<'a, T: Send + 'a>(&self) -> Fut<'a, T> {
        let code = self.0.call_refusal.unwrap_or(RefusalCode::AdapterStub);
        let error: Error = face_refusal(self.0.desk.as_str(), code).into();
        Box::pin(async move { Err(error) })
    }
}

impl DeskAdapter for Unavailable {
    fn id(&self) -> &'static str {
        self.0.desk.as_str()
    }
    fn stamp_path(&self) -> String {
        format!("{}/.desk-rev", self.id())
    }
    fn applied_path(&self, file: &str) -> String {
        format!("{}/{file}", self.id())
    }
    fn read_only_calls(&self) -> &'static [&'static str] {
        self.0.read_only
    }
    fn status<'a>(&'a self, _file: &'a str) -> Fut<'a, RemoteStatus> {
        self.nope()
    }
    fn export_file<'a>(&'a self, _file: &'a str) -> Fut<'a, Vec<u8>> {
        self.nope()
    }
    fn list_files(&self) -> Fut<'_, Vec<String>> {
        self.nope()
    }
    fn call_tool<'a>(&'a self, _name: &'a str, _args: Map<String, Value>) -> Fut<'a, Value> {
        self.nope()
    }
    fn read_graph<'a>(&'a self, _around: Option<(&'a str, i64)>) -> Fut<'a, DeskRead> {
        self.nope()
    }
    fn stage_proposal<'a>(&'a self, _proposal: &'a Value) -> Fut<'a, Value> {
        self.nope()
    }
    fn read_lessons(&self) -> Fut<'_, Vec<crate::lesson::Lesson>> {
        self.nope()
    }
}

impl CircuitDesk for Unavailable {
    fn read_baseline<'a>(&'a self, _project: &'a str, _doc: &'a str) -> Fut<'a, CircuitBaseline> {
        self.nope()
    }
    fn read_proposal<'a>(
        &'a self,
        _project: &'a str,
        _proposal: &'a str,
    ) -> Fut<'a, Option<ProposalState>> {
        self.nope()
    }
}
