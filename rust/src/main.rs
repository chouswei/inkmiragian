#![deny(clippy::correctness)]

use std::process::ExitCode;

use clap::{CommandFactory, Parser};
use systemiragian::rename;

/// SysteMirage local desk client (Rust port in progress: no commands are ported yet; use the Node release).
#[derive(Parser)]
#[command(name = rename::NAME, version = systemiragian::version::VERSION)]
struct Cli {}

fn main() -> ExitCode {
    // INK-R113: the deprecated command name is told from how the process was started.
    rename::announce_alias(std::env::args_os().next().as_deref(), &rename::stderr_say());
    let Cli {} = Cli::parse();
    // Nothing to run yet. stderr only: stdout stays reserved for results.
    eprint!("{}", Cli::command().render_help());
    ExitCode::from(2)
}
