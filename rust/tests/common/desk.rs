//! A desk whose adapter answers the MemNet operations from recorded replies, and stand-ins for the PC applications
//! built from the Node test stubs.
#![allow(dead_code)]

use std::collections::VecDeque;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde_json::{json, Map, Value};
use systemiragian::account::{self, AccountDeps};
use systemiragian::app::{Deps, RepoFs, RepoRunner};
use systemiragian::core::{DeskAdapter, Fut, MemnetReply, RemoteStatus};
use systemiragian::errors::{Refusal, RefusalCode};
use systemiragian::rename::Env;
use systemiragian::store::FileSecretStore;

pub const GRAPH_ID: &str = "graph-for-tests";

/// One MemNet verb the adapter was asked for.
#[derive(Debug, Clone)]
pub struct Sent {
    pub args: Vec<String>,
    pub stdin: String,
}

/// A desk with a MemNet face, which no real face models yet.
#[derive(Clone)]
pub struct MockDesk {
    id: &'static str,
    graph_id: Arc<Mutex<String>>,
    log: Arc<Mutex<Vec<Sent>>>,
    replies: Arc<Mutex<VecDeque<Value>>>,
    pub staged: Arc<Mutex<Vec<Value>>>,
    /// The refusal of a stage, when the desk refuses it.
    pub refuse_stage: Arc<Mutex<Option<RefusalCode>>>,
}

impl MockDesk {
    pub fn new(id: &'static str) -> MockDesk {
        MockDesk {
            id,
            graph_id: Arc::new(Mutex::new(GRAPH_ID.to_owned())),
            log: Arc::default(),
            replies: Arc::default(),
            staged: Arc::default(),
            refuse_stage: Arc::default(),
        }
    }

    pub fn serve_graph(&self, id: &str) {
        *self.graph_id.lock().unwrap() = id.to_owned();
    }

    pub fn expect(&self, replies: impl IntoIterator<Item = Value>) {
        self.replies.lock().unwrap().extend(replies);
    }

    pub fn left(&self) -> usize {
        self.replies.lock().unwrap().len()
    }

    /// Every verb asked since the last call, the graph id apart.
    pub fn take(&self) -> Vec<Sent> {
        std::mem::take(&mut *self.log.lock().unwrap())
    }

    fn answer<'a>(&'a self, args: &[String], stdin: &str) -> Fut<'a, MemnetReply> {
        self.log.lock().unwrap().push(Sent {
            args: args.to_vec(),
            stdin: stdin.to_owned(),
        });
        let reply = self.replies.lock().unwrap().pop_front().unwrap_or_else(
            || json!({ "exit_code": 1, "stdout": "", "stderr": "@ERR: unexpected request" }),
        );
        Box::pin(async move {
            let text = |k: &str| reply[k].as_str().unwrap_or_default().to_owned();
            Ok(MemnetReply {
                exit_code: reply["exit_code"].as_i64().unwrap_or(-1),
                stdout: text("stdout"),
                stderr: text("stderr"),
            })
        })
    }
}

impl DeskAdapter for MockDesk {
    fn id(&self) -> &'static str {
        self.id
    }
    fn stamp_path(&self) -> String {
        unreachable!()
    }
    fn applied_path(&self, _: &str) -> String {
        unreachable!()
    }
    fn read_only_calls(&self) -> &'static [&'static str] {
        unreachable!()
    }
    fn status<'a>(&'a self, _: &'a str) -> Fut<'a, RemoteStatus> {
        unreachable!()
    }
    fn export_file<'a>(&'a self, _: &'a str) -> Fut<'a, Vec<u8>> {
        unreachable!()
    }
    fn list_files(&self) -> Fut<'_, Vec<String>> {
        unreachable!()
    }
    fn call_tool<'a>(&'a self, _: &'a str, _: Map<String, Value>) -> Fut<'a, Value> {
        unreachable!()
    }
    fn graph_id(&self) -> Fut<'_, MemnetReply> {
        let stdout = format!("@GRAPH: {}|\n", self.graph_id.lock().unwrap());
        Box::pin(async move {
            Ok(MemnetReply {
                exit_code: 0,
                stdout,
                stderr: String::new(),
            })
        })
    }
    fn read_memnet<'a>(&'a self, args: &'a [String]) -> Fut<'a, MemnetReply> {
        assert_eq!(args[0], "query", "a write verb on the read operation");
        self.answer(args, "")
    }
    fn write_working_graph<'a>(
        &'a self,
        args: &'a [String],
        stdin: &'a str,
    ) -> Fut<'a, MemnetReply> {
        assert_ne!(args[0], "query", "a read verb on the write operation");
        self.answer(args, stdin)
    }
    fn stage_proposal<'a>(&'a self, proposal: &'a Value) -> Fut<'a, Value> {
        let refused = *self.refuse_stage.lock().unwrap();
        if refused.is_none() {
            self.staged.lock().unwrap().push(proposal.clone());
        }
        Box::pin(async move {
            match refused {
                Some(code) => Err(Refusal::new(code, "refused by the desk").into()),
                None => Ok(json!({ "proposalId": "p1" })),
            }
        })
    }
}

/// A listener that only counts who connects.
pub struct Silent(TcpListener);

impl Silent {
    pub fn start() -> Silent {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        Silent(listener)
    }

    pub fn url(&self) -> String {
        format!("http://{}/", self.0.local_addr().unwrap())
    }

    pub fn connections(&self) -> usize {
        std::iter::from_fn(|| self.0.accept().ok()).count()
    }
}

/// An executable that runs one of the Node release's stub applications with a config file.
pub fn stub(dir: &Path, name: &str, config: &Path) -> PathBuf {
    let script = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../test")
        .join(name);
    let path = dir.join(name.trim_end_matches(".mjs"));
    let text = format!(
        "#!/bin/sh\nexec node '{}' '{}' \"$@\"\n",
        script.display(),
        config.display()
    );
    std::fs::write(&path, text).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
    }
    path
}

/// Deps with their configuration under `root/cfg` and the given environment on top of PATH.
pub fn deps(root: &Path, env: &[(&str, &str)]) -> Deps {
    let dir = root.join("cfg");
    std::fs::create_dir_all(&dir).unwrap();
    let mut all: Env = [("PATH".to_owned(), std::env::var("PATH").unwrap())].into();
    all.extend(env.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())));
    Deps {
        fs: RepoFs {
            root: root.to_owned(),
        },
        run: RepoRunner {
            root: root.to_owned(),
        },
        account: AccountDeps {
            dir: dir.clone(),
            store: Box::new(FileSecretStore::new(dir.join("secrets"))),
            http: account::http_client().unwrap(),
            say: Arc::new(|_| {}),
        },
        env: all,
    }
}

pub fn configure(deps: &Deps, config: &Value) {
    std::fs::write(deps.account.dir.join("config.json"), config.to_string()).unwrap();
}

/// A key store that fails the test when anything reads or writes it.
pub struct Untouchable;

impl systemiragian::store::SecretStore for Untouchable {
    fn kind(&self) -> systemiragian::store::StoreKind {
        systemiragian::store::StoreKind::File
    }
    fn get(&self, key: &str) -> Result<Option<String>, systemiragian::errors::Error> {
        panic!("the key store was read: {key}")
    }
    fn set(&self, key: &str, _: &str) -> Result<(), systemiragian::errors::Error> {
        panic!("the key store was written: {key}")
    }
    fn delete(&self, key: &str) -> Result<(), systemiragian::errors::Error> {
        panic!("the key store was written: {key}")
    }
}
