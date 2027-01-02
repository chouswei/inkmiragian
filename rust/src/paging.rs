//! INK-R104 and the response cap: no MCP tool response line is longer than 256 KiB. A longer result is held and handed
//! out in pages of whole characters; the pages' texts, joined, are the result exactly. A later page is asked for with
//! the same tool, the same arguments and the cursor, so the tool is not run again.

use std::collections::VecDeque;

use serde_json::{json, Map, Value};

use crate::stamp::sha256_hex;

/// The longest response line, its newline included.
pub const PAGE_LIMIT: usize = 256 * 1024;
/// How many paged results are held, and how much text in all.
const HELD: usize = 8;
const HELD_BYTES: usize = 16 * 1024 * 1024;
/// Room for the page numbers to be longer than in the measured envelope.
const SLACK: usize = 64;

struct Held {
    cursor: String,
    call: String,
    pages: Vec<String>,
    is_error: bool,
}

#[derive(Default)]
pub struct Pager {
    held: VecDeque<Held>,
}

/// One tool and its arguments, the cursor apart.
pub fn call_key(name: &str, args: &Map<String, Value>) -> String {
    let mut rest: Vec<(&String, &Value)> = args.iter().filter(|(k, _)| *k != "cursor").collect();
    rest.sort_by(|a, b| a.0.cmp(b.0));
    sha256_hex(json!([name, rest]).to_string().as_bytes())
}

/// The bytes one character takes inside a JSON string as serde_json writes it.
fn escaped(c: char) -> usize {
    match c {
        '"' | '\\' | '\n' | '\r' | '\t' | '\u{8}' | '\u{c}' => 2,
        c if c < ' ' => 6,
        c => c.len_utf8(),
    }
}

/// Cuts between characters so that no piece takes more than `room` bytes once escaped.
fn split(text: &str, room: usize) -> Vec<String> {
    let mut pages = Vec::new();
    let (mut start, mut used) = (0, 0);
    for (i, c) in text.char_indices() {
        if used + escaped(c) > room && i > start {
            pages.push(text[start..i].to_owned());
            start = i;
            used = 0;
        }
        used += escaped(c);
    }
    pages.push(text[start..].to_owned());
    pages
}

fn envelope(
    id: &Value,
    chunk: &str,
    cursor: &str,
    page: usize,
    pages: usize,
    error: bool,
) -> Value {
    let complete = page == pages;
    let mut about = json!({ "complete": complete, "page": page, "pages": pages });
    if !complete {
        about["nextCursor"] = format!("{cursor}:{}", page + 1).into();
        about["next"] =
            "call the same tool with the same arguments and cursor set to nextCursor".into();
    }
    let mut result = json!({ "content": [
        { "type": "text", "text": chunk },
        { "type": "text", "text": about.to_string() },
    ] });
    if error {
        result["isError"] = Value::Bool(true);
    }
    json!({ "result": result, "jsonrpc": "2.0", "id": id })
}

fn too_small(id: &Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": Value::Null, "error": {
        "code": -32600,
        "message": format!("the request id of {} bytes leaves no room for a response", id.to_string().len()),
    } })
}

impl Pager {
    /// The reply as it may be sent: unchanged when it fits, else its first page.
    pub fn bound(&mut self, call: &str, reply: Value) -> Value {
        if reply.to_string().len() < PAGE_LIMIT {
            return reply;
        }
        let id = reply["id"].clone();
        let is_error = reply["result"]["isError"] == true;
        let Some(text) = reply["result"]["content"][0]["text"].as_str() else {
            return too_small(&id);
        };
        let cursor = sha256_hex(format!("{call}\n{text}").as_bytes())[..32].to_owned();
        // The longest envelope: an unfinished page with page numbers, measured without its text.
        let around = envelope(&id, "", &cursor, 1, 2, true).to_string().len() + SLACK;
        if around > PAGE_LIMIT / 2 {
            return too_small(&id);
        }
        let held = Held {
            pages: split(text, PAGE_LIMIT - around),
            cursor,
            call: call.to_owned(),
            is_error,
        };
        let first = envelope(
            &id,
            &held.pages[0],
            &held.cursor,
            1,
            held.pages.len(),
            is_error,
        );
        self.keep(held);
        first
    }

    fn keep(&mut self, new: Held) {
        let size = |h: &Held| h.pages.iter().map(String::len).sum::<usize>();
        self.held.retain(|h| h.cursor != new.cursor);
        self.held.push_back(new);
        while self.held.len() > 1
            && (self.held.len() > HELD || self.held.iter().map(size).sum::<usize>() > HELD_BYTES)
        {
            self.held.pop_front();
        }
    }

    /// The page a cursor names, for the same call that made it.
    pub fn page(&self, id: &Value, call: &str, cursor: &str) -> Option<Value> {
        let (hash, page) = cursor.split_once(':')?;
        let page: usize = page.parse().ok()?;
        let held = self
            .held
            .iter()
            .find(|h| h.cursor == hash && h.call == call)?;
        let chunk = held.pages.get(page.checked_sub(1)?)?;
        let reply = envelope(id, chunk, hash, page, held.pages.len(), held.is_error);
        Some(if reply.to_string().len() < PAGE_LIMIT {
            reply
        } else {
            too_small(id)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reply(id: &Value, text: &str) -> Value {
        json!({ "result": { "content": [{ "type": "text", "text": text }] }, "jsonrpc": "2.0", "id": id })
    }

    fn joined(text: &str) -> (String, usize) {
        let id = json!(7);
        let mut pager = Pager::default();
        let mut page = pager.bound("call", reply(&id, text));
        let (mut all, mut count) = (String::new(), 0);
        loop {
            assert!(page.to_string().len() < PAGE_LIMIT);
            count += 1;
            all.push_str(page["result"]["content"][0]["text"].as_str().unwrap());
            let Some(about) = page["result"]["content"][1]["text"].as_str() else {
                return (all, count);
            };
            let about: Value = serde_json::from_str(about).unwrap();
            let Some(next) = about["nextCursor"].as_str() else {
                assert_eq!(about["complete"], true);
                return (all, count);
            };
            page = pager.page(&id, "call", next).unwrap();
        }
    }

    #[test]
    fn ink_r104_a_response_that_fits_exactly_is_sent_whole_and_one_byte_more_is_paged() {
        let around = reply(&json!(7), "").to_string().len() + 1;
        let fits = "a".repeat(PAGE_LIMIT - around);
        assert_eq!(joined(&fits), (fits.clone(), 1));
        let over = format!("{fits}a");
        assert_eq!(joined(&over), (over.clone(), 2));
    }

    #[test]
    fn ink_r104_pages_join_to_the_whole_text_whatever_it_holds() {
        let text = "é\"\\\n\u{1}漢🙂 plain".repeat(60_000);
        let (all, pages) = joined(&text);
        assert!(pages > 3, "{pages}");
        assert_eq!(all, text);
    }

    #[test]
    fn ink_r104_a_cursor_serves_only_the_call_that_made_it() {
        let mut pager = Pager::default();
        let first = pager.bound("call", reply(&json!(1), &"x".repeat(PAGE_LIMIT)));
        let about: Value =
            serde_json::from_str(first["result"]["content"][1]["text"].as_str().unwrap()).unwrap();
        let next = about["nextCursor"].as_str().unwrap();
        assert!(pager.page(&json!(2), "another", next).is_none());
        assert!(pager.page(&json!(2), "call", "nonsense").is_none());
        assert!(pager.page(&json!(2), "call", next).is_some());
    }
}
