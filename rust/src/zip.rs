//! Store-method zip helpers (INK-R23, INK-R34). The SysMLEdge adapter reads the desk export (exportDesk) with these.

use crate::errors::Error;

const LOCAL: u32 = 0x0403_4b50;
const CENTRAL: u32 = 0x0201_4b50;
const END: u32 = 0x0605_4b50;
/// Fixed entry time (1980-01-01 00:00), so the same files always give the same zip bytes.
const TIME: u16 = 0;
const DATE: u16 = (1 << 5) | 1;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ZipEntry {
    pub name: String,
    pub data: Vec<u8>,
}

fn crc32(buf: &[u8]) -> u32 {
    let mut c = !0u32;
    for b in buf {
        c ^= u32::from(*b);
        for _ in 0..8 {
            c = if c & 1 == 1 {
                (c >> 1) ^ 0xedb8_8320
            } else {
                c >> 1
            };
        }
    }
    !c
}

fn put16(b: &mut [u8], at: usize, v: u16) {
    b[at..at + 2].copy_from_slice(&v.to_le_bytes());
}
fn put32(b: &mut [u8], at: usize, v: u32) {
    b[at..at + 4].copy_from_slice(&v.to_le_bytes());
}
fn get16(b: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([b[at], b[at + 1]])
}
fn get32(b: &[u8], at: usize) -> u32 {
    u32::from_le_bytes([b[at], b[at + 1], b[at + 2], b[at + 3]])
}

pub fn zip_store(files: &[ZipEntry]) -> Vec<u8> {
    let mut locals = Vec::new();
    let mut centrals = Vec::new();
    for f in files {
        let offset = locals.len() as u32;
        let name = f.name.as_bytes();
        let mut local = [0u8; 30];
        put32(&mut local, 0, LOCAL);
        put16(&mut local, 4, 20);
        put16(&mut local, 10, TIME);
        put16(&mut local, 12, DATE);
        put32(&mut local, 14, crc32(&f.data));
        put32(&mut local, 18, f.data.len() as u32);
        put32(&mut local, 22, f.data.len() as u32);
        put16(&mut local, 26, name.len() as u16);
        locals.extend_from_slice(&local);
        locals.extend_from_slice(name);
        locals.extend_from_slice(&f.data);
        let mut central = [0u8; 46];
        put32(&mut central, 0, CENTRAL);
        put16(&mut central, 4, 20);
        central[6..32].copy_from_slice(&local[4..30]);
        put32(&mut central, 42, offset);
        centrals.extend_from_slice(&central);
        centrals.extend_from_slice(name);
    }
    let mut end = [0u8; 22];
    put32(&mut end, 0, END);
    put16(&mut end, 8, files.len() as u16);
    put16(&mut end, 10, files.len() as u16);
    put32(&mut end, 12, centrals.len() as u32);
    put32(&mut end, 16, locals.len() as u32);
    locals.extend_from_slice(&centrals);
    locals.extend_from_slice(&end);
    locals
}

pub fn is_zip_buffer(buf: &[u8]) -> bool {
    buf.len() >= 22 && get32(buf, buf.len() - 22) == END
}

fn fail(message: impl Into<String>) -> Error {
    Error::Failed(message.into())
}

/// Unpack a store-method zip. Rejects compressed or path-escaping entries. Empty zip returns no entries.
pub fn unzip_store(buf: &[u8]) -> Result<Vec<ZipEntry>, Error> {
    if !is_zip_buffer(buf) {
        return Err(fail("not a zip (missing EOCD)"));
    }
    let mut files = Vec::new();
    let mut offset = 0usize;
    while offset + 30 <= buf.len() {
        let sig = get32(buf, offset);
        if sig == CENTRAL || sig == END {
            break;
        }
        if sig != LOCAL {
            return Err(fail("zip local header missing; not a store zip"));
        }
        if get16(buf, offset + 8) != 0 {
            return Err(fail("zip is compressed; only store-method zips are read"));
        }
        let size = get32(buf, offset + 18) as usize;
        let name_len = usize::from(get16(buf, offset + 26));
        let extra_len = usize::from(get16(buf, offset + 28));
        let name_start = offset + 30;
        let data_start = name_start + name_len + extra_len;
        let data_end = data_start
            .checked_add(size)
            .filter(|end| *end <= buf.len())
            .ok_or_else(|| fail("zip entry truncated"))?;
        let name = String::from_utf8_lossy(&buf[name_start..name_start + name_len]).into_owned();
        if name.is_empty()
            || name.starts_with('/')
            || name.contains('\\')
            || name.split('/').any(|s| s == "..")
        {
            return Err(fail(format!(
                "zip entry name is not a safe relative path: {name}"
            )));
        }
        files.push(ZipEntry {
            name,
            data: buf[data_start..data_end].to_vec(),
        });
        offset = data_end;
    }
    Ok(files)
}
