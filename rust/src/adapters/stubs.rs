//! Interface stubs (INK-R24): they refuse with adapterStub and write nothing (INK-R31).

use serde_json::{Map, Value};

use crate::core::{DeskAdapter, Fut, RemoteStatus};
use crate::errors::{Error, Refusal, RefusalCode};

/// The stub of one adapter id (`endleaf` or `copperleaf`).
pub struct Stub(pub &'static str);

impl Stub {
    fn nope<T: Send>(&self) -> Fut<'_, T> {
        let error: Error = Refusal::new(
            RefusalCode::AdapterStub,
            format!("the {} adapter is an interface stub in v1", self.0),
        )
        .into();
        Box::pin(async move { Err(error) })
    }
}

impl DeskAdapter for Stub {
    fn id(&self) -> &'static str {
        self.0
    }
    fn stamp_path(&self) -> String {
        format!("{}/.desk-rev", self.0)
    }
    fn applied_path(&self, file: &str) -> String {
        format!("{}/{file}", self.0)
    }
    fn read_only_calls(&self) -> &'static [&'static str] {
        &[]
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
}
