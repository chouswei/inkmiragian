//! systemiragian: the Rust port of the local desk client. Ported: errors, configuration, the rename fallbacks,
//! redaction, the key store, the stamp, account sign-in, the desk adapters, the MCP server, the CLI, the mechanism and
//! circuit digests, the graph and Atelier views and feedback. The schematic digest is still to come. Behaviour matches
//! the Node release except that MemNet is reached only through the owning desk's adapter (INK-R142, INK-R148, INK-R166)
//! and for the 256 KiB response cap.
#![deny(clippy::correctness)]

pub mod account;
pub mod adapters;
pub mod app;
pub mod atelier;
pub mod bridge;
pub mod child;
pub mod circuit;
pub mod cli;
pub mod config;
pub mod core;
pub mod errors;
pub mod feedback;
pub mod graph_view;
pub mod js;
pub mod lesson;
pub mod line_diff;
pub mod mcp;
pub mod mcp_client;
pub mod mechanism;
pub mod memnet;
pub mod paging;
pub mod redact;
pub mod relay;
pub mod rename;
pub mod stamp;
pub mod store;
pub mod version;
pub mod view;
pub mod zip;
