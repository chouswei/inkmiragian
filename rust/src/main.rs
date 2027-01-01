#![deny(clippy::correctness)]

use std::process::ExitCode;

use systemiragian::{cli, rename};

fn main() -> ExitCode {
    // INK-R113, INK-R126: the deprecated command name is told from how the process was started.
    rename::announce_alias(std::env::args_os().next().as_deref(), &rename::stderr_say());
    let argv: Vec<String> = std::env::args_os()
        .skip(1)
        .map(|a| a.to_string_lossy().into_owned())
        .collect();
    let runtime = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(r) => r,
        Err(e) => {
            eprintln!("{}: could not start: {e}", rename::NAME);
            return ExitCode::FAILURE;
        }
    };
    let code = runtime.block_on(cli::run(&argv, &rename::process_env()));
    // The stdin reader thread of `mcp` must not keep the process alive.
    runtime.shutdown_background();
    ExitCode::from(code)
}
