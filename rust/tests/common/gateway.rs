//! A loopback MemNet gateway that answers the graph id and then replays recorded replies, and stand-ins for the PC
//! applications built from the Node test stubs.
#![allow(dead_code)]

use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use systemiragian::account::{self, AccountDeps};
use systemiragian::app::{Deps, RepoFs, RepoRunner};
use systemiragian::rename::Env;
use systemiragian::store::FileSecretStore;

pub const TOKEN: &str = "gateway-credential-for-tests-0001";
pub const GRAPH_ID: &str = "graph-for-tests";

#[derive(Debug, Clone)]
pub struct Sent {
    pub authorization: Option<String>,
    pub args: Vec<String>,
    pub stdin: String,
}

pub struct Gateway {
    pub url: String,
    log: Arc<Mutex<Vec<Sent>>>,
    replies: Arc<Mutex<VecDeque<Value>>>,
}

impl Gateway {
    pub fn start(graph_id: &str) -> Gateway {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/gateway", listener.local_addr().unwrap());
        let log = Arc::new(Mutex::new(Vec::new()));
        let replies = Arc::new(Mutex::new(VecDeque::new()));
        let (seen, queue, graph) = (log.clone(), replies.clone(), graph_id.to_owned());
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let (seen, queue, graph) = (seen.clone(), queue.clone(), graph.clone());
                std::thread::spawn(move || serve(stream, &seen, &queue, &graph));
            }
        });
        Gateway { url, log, replies }
    }

    pub fn expect(&self, replies: impl IntoIterator<Item = Value>) {
        self.replies.lock().unwrap().extend(replies);
    }

    pub fn left(&self) -> usize {
        self.replies.lock().unwrap().len()
    }

    /// Everything sent since the last call.
    pub fn take(&self) -> Vec<Sent> {
        std::mem::take(&mut *self.log.lock().unwrap())
    }
}

fn serve(stream: TcpStream, log: &Mutex<Vec<Sent>>, queue: &Mutex<VecDeque<Value>>, graph: &str) {
    let mut reader = BufReader::new(stream.try_clone().unwrap());
    let mut stream = stream;
    loop {
        let mut length = 0;
        let mut authorization = None;
        let mut first = true;
        loop {
            let mut line = String::new();
            if reader.read_line(&mut line).unwrap_or(0) == 0 {
                return;
            }
            let line = line.trim_end();
            if line.is_empty() && !first {
                break;
            }
            first = false;
            if let Some((name, value)) = line.split_once(':') {
                match name.to_ascii_lowercase().as_str() {
                    "content-length" => length = value.trim().parse().unwrap(),
                    "authorization" => authorization = Some(value.trim().to_owned()),
                    _ => {}
                }
            }
        }
        let mut body = vec![0; length];
        reader.read_exact(&mut body).unwrap();
        let body: Value = serde_json::from_slice(&body).unwrap();
        let args: Vec<String> = serde_json::from_value(body["args"].clone()).unwrap();
        let reply = if args == ["graph", "id"] {
            json!({ "exit_code": 0, "stdout": format!("@GRAPH: {graph}|\n"), "stderr": "" })
        } else {
            queue.lock().unwrap().pop_front().unwrap_or_else(
                || json!({ "exit_code": 1, "stdout": "", "stderr": "@ERR: unexpected request" }),
            )
        };
        log.lock().unwrap().push(Sent {
            authorization,
            args,
            stdin: body["stdin"].as_str().unwrap_or_default().to_owned(),
        });
        let reply = reply.to_string();
        let head = format!(
            "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\n\r\n",
            reply.len()
        );
        if stream.write_all((head + &reply).as_bytes()).is_err() {
            return;
        }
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
        format!("http://{}/gateway", self.0.local_addr().unwrap())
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
