//! INK-R101 to INK-R110: the desk working-graph view (`inkmiragian-graph-view/1`).

mod engine;
mod layout;
mod render;
mod sources;
mod types;
mod views;

pub use engine::{build_graph_view, GraphViewResult, LinkedDesk, ViewDeps};
pub use sources::{
    around_query, desk_error, graph_query, parse_desk_reply, DESK_MAX_DEPTH, DESK_MAX_ROWS,
    MEMNET_RECORD_LABEL,
};
pub use types::*;
