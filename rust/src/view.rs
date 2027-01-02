//! What the view commands share (INK-R43, INK-R101): the graph view over the app's own desks, a loopback
//! read-only page server and the browser opener.

use std::future::Future;
use std::pin::Pin;
use std::task::Poll;
use std::time::Duration;

use serde_json::{json, Map, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use crate::account::{self, resolve_desk};
use crate::adapters::{self, atelier::AtelierReader};
use crate::app::{self, Deps, DeskOp, RepoFs};
use crate::atelier::{Reply, Sources};
use crate::core::{ClientFs, DeskAdapter};
use crate::errors::Error;
use crate::graph_view::{
    build_graph_view, desk_error, GraphViewInput, GraphViewResult, LinkedDesk, ViewDeps,
};
use crate::memnet;

struct AppView<'a>(&'a Deps);

impl ViewDeps for AppView<'_> {
    fn fs_for(&self, root: &str) -> Box<dyn ClientFs> {
        Box::new(RepoFs {
            root: self.0.fs.root.join(root),
        })
    }

    fn desks(&self) -> Result<Vec<LinkedDesk>, Error> {
        Ok(account::known_desks(&self.0.account)?
            .into_iter()
            .map(|d| LinkedDesk {
                desk: d.link.desk,
                adapter: d.link.adapter,
                project_id: d.link.project_id,
            })
            .collect())
    }

    async fn desk_call(
        &self,
        desk: &str,
        tool: &str,
        args: Map<String, Value>,
    ) -> Result<Value, Error> {
        let op = DeskOp::Call {
            tool: tool.to_owned(),
            args_json: Value::Object(args).to_string(),
        };
        app::desk_op(self.0, desk, op).await
    }

    async fn memnet(&self, desk: &str) -> Result<Box<dyn DeskAdapter>, Error> {
        let account = &self.0.account;
        let resolved = resolve_desk(account, desk, false).await?;
        let adapter = adapters::connect(&resolved, account.store.as_ref())
            .await
            .map_err(desk_error)?;
        memnet::own_graph(adapter.as_ref(), &account.dir).await?;
        Ok(adapter)
    }

    fn secrets(&self) -> Result<Vec<String>, Error> {
        app::held(self.0)
    }
}

pub async fn graph_view(deps: &Deps, input: &GraphViewInput) -> Result<GraphViewResult, Error> {
    build_graph_view(input, &AppView(deps)).await
}

pub struct Page {
    pub status: u16,
    pub content_type: &'static str,
    pub body: String,
}

impl Page {
    pub fn html(body: impl Into<String>) -> Page {
        Page {
            status: 200,
            content_type: "text/html; charset=utf-8",
            body: body.into(),
        }
    }

    pub fn json(status: u16, body: &Value) -> Page {
        Page {
            status,
            content_type: "application/json",
            body: body.to_string(),
        }
    }

    pub fn refusal(status: u16, code: &str, message: &str) -> Page {
        Page::json(
            status,
            &json!({ "ok": false, "code": code, "message": message }),
        )
    }

    pub fn not_found() -> Page {
        Page::refusal(404, "usage", "not found")
    }
}

/// The longest request head read.
const HEAD_LIMIT: usize = 16 * 1024;

/// A server on 127.0.0.1 only.
pub async fn bind(port: u16) -> Result<(TcpListener, u16, String), Error> {
    let listener = TcpListener::bind(("127.0.0.1", port)).await?;
    let bound = listener.local_addr()?.port();
    Ok((listener, bound, format!("http://127.0.0.1:{bound}/")))
}

fn loopback_host(host: &str) -> bool {
    let (name, port) = match host.split_once(':') {
        Some((n, p)) => (n, Some(p)),
        None => (host, None),
    };
    matches!(name, "127.0.0.1" | "localhost")
        && port.is_none_or(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
}

async fn answer<F, Fut>(mut stream: TcpStream, route: &F)
where
    F: Fn(String) -> Fut,
    Fut: Future<Output = Page>,
{
    let mut head = Vec::new();
    let read = async {
        let mut chunk = [0u8; 2048];
        while !head.windows(4).any(|w| w == b"\r\n\r\n") && head.len() < HEAD_LIMIT {
            match stream.read(&mut chunk).await {
                Ok(0) | Err(_) => return false,
                Ok(n) => head.extend_from_slice(&chunk[..n]),
            }
        }
        true
    };
    if !matches!(
        tokio::time::timeout(Duration::from_secs(10), read).await,
        Ok(true)
    ) {
        return;
    }
    let head = String::from_utf8_lossy(&head);
    let mut lines = head.split("\r\n");
    let mut first = lines.next().unwrap_or_default().split(' ');
    let method = first.next().unwrap_or_default();
    let path = first.next().unwrap_or("/");
    let path = path.split('?').next().unwrap_or("/").to_owned();
    let host = lines
        .take_while(|l| !l.is_empty())
        .filter_map(|l| l.split_once(':'))
        .find(|(name, _)| name.eq_ignore_ascii_case("host"))
        .map_or("", |(_, v)| v.trim());
    let mut allow = "";
    let page = if method != "GET" {
        allow = "allow: GET\r\n";
        Page::refusal(405, "usage", "read only: GET only")
    } else if !loopback_host(host) {
        Page::refusal(403, "usage", "loopback host only")
    } else {
        route(path).await
    };
    let reason = match page.status {
        200 => "OK",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        _ => "Bad Gateway",
    };
    let reply = format!(
        "HTTP/1.1 {} {reason}\r\ncontent-type: {}\r\ncache-control: no-store\r\nx-content-type-options: nosniff\r\n\
         content-security-policy: default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; \
         connect-src 'self'; img-src 'self'\r\n{allow}content-length: {}\r\nconnection: close\r\n\r\n{}",
        page.status,
        page.content_type,
        page.body.len(),
        page.body
    );
    // A client that never reads does not hold its place for ever.
    let _ = tokio::time::timeout(Duration::from_secs(30), async {
        let _ = stream.write_all(reply.as_bytes()).await;
        let _ = stream.shutdown().await;
    })
    .await;
}

/// Answers requests, several at a time, until `stop` ends.
pub async fn serve<F, Fut>(listener: TcpListener, route: F, stop: impl Future<Output = ()>)
where
    F: Fn(String) -> Fut,
    Fut: Future<Output = Page>,
{
    let mut open: Vec<Pin<Box<dyn Future<Output = ()> + '_>>> = Vec::new();
    let mut stop = std::pin::pin!(stop);
    // Set after a failed accept, so a lasting failure does not spin.
    let mut pause: Option<Pin<Box<tokio::time::Sleep>>> = None;
    std::future::poll_fn(|cx| {
        if stop.as_mut().poll(cx).is_ready() {
            return Poll::Ready(());
        }
        // A bounded number of open requests; more wait in the listen queue.
        if pause
            .as_mut()
            .is_some_and(|p| p.as_mut().poll(cx).is_ready())
        {
            pause = None;
        }
        while pause.is_none() && open.len() < 32 {
            match listener.poll_accept(cx) {
                Poll::Ready(Ok((stream, _))) => open.push(Box::pin(answer(stream, &route))),
                Poll::Ready(Err(_)) => {
                    let mut wait = Box::pin(tokio::time::sleep(Duration::from_millis(100)));
                    let _ = wait.as_mut().poll(cx);
                    pause = Some(wait);
                }
                Poll::Pending => break,
            }
        }
        let before = open.len();
        open.retain_mut(|f| f.as_mut().poll(cx).is_pending());
        if open.len() < before {
            cx.waker().wake_by_ref();
        }
        Poll::Pending
    })
    .await;
}

/// Until Ctrl-C or, on Unix, SIGTERM.
pub async fn stop_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        if let Ok(mut term) = signal(SignalKind::terminate()) {
            tokio::select! {
                _ = tokio::signal::ctrl_c() => {}
                _ = term.recv() => {}
            }
            return;
        }
    }
    let _ = tokio::signal::ctrl_c().await;
}

/// The platform opener. Without one the printed URL is enough.
pub fn open_url(url: &str) {
    let (cmd, args): (&str, &[&str]) = if cfg!(target_os = "macos") {
        ("open", &[])
    } else if cfg!(windows) {
        ("cmd", &["/c", "start", ""])
    } else {
        ("xdg-open", &[])
    };
    let null = std::process::Stdio::null;
    let _ = std::process::Command::new(cmd)
        .args(args)
        .arg(url)
        .stdin(null())
        .stdout(null())
        .stderr(null())
        .spawn();
}

/// What `atelier view` reads from: Atelier, the linked SysMLEdge desk and the public Datumleaf desk.
pub struct AtelierSources<'a> {
    pub deps: &'a Deps,
    pub reader: AtelierReader,
}

impl Sources for AtelierSources<'_> {
    fn atelier<'a>(&'a self, tool: &'a str, args: Map<String, Value>) -> Reply<'a> {
        Box::pin(self.reader.call(tool, args))
    }

    fn desk_rev<'a>(&'a self, project_id: &'a str) -> Reply<'a> {
        Box::pin(async move {
            let row = app::desks_list(self.deps)?
                .into_iter()
                .find(|d| d.adapter == "sysmledge" && d.project_id.as_deref() == Some(project_id));
            let Some(row) = row else {
                return Ok(Value::Null);
            };
            let op = DeskOp::Call {
                tool: "rev_status".into(),
                args_json: "{}".into(),
            };
            let reply = app::desk_op(self.deps, &row.desk, op).await?;
            Ok(reply["rev.sha"].clone())
        })
    }

    fn datumleaf<'a>(&'a self, tool: &'a str, args: Map<String, Value>) -> Reply<'a> {
        Box::pin(async move {
            let op = DeskOp::Call {
                tool: tool.to_owned(),
                args_json: Value::Object(args).to_string(),
            };
            app::desk_op(self.deps, "datumleaf", op).await
        })
    }
}
