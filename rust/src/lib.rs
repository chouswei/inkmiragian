//! systemiragian: the Rust port of the local desk client. Slices 1 to 4 of the port: errors and refusal codes, version,
//! configuration, the rename fallbacks, redaction and the key store. Behaviour matches the Node release except for the
//! shared MemNet gateway (INK-R142).
#![deny(clippy::correctness)]

// Declared for the later slices of the port and not used yet.
use chrono as _;
use reqwest as _;
use zip as _;

pub mod config;
pub mod errors;
pub mod redact;
pub mod rename;
pub mod store;
pub mod version;
