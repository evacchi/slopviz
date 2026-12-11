//! `viz`: a zoomable view of a Rust workspace, and a remote for it.
//!
//! ```text
//! viz serve <repo>          start the viewer
//! viz focus <id>            fly the viewer to a node
//! viz touch <file>          report an edit; the viewer follows it
//! viz hook                  same, from a Claude Code hook payload
//! ```

mod client;
mod events;
mod serve;

use std::path::PathBuf;

use clap::{Parser, Subcommand};
use extract::IndexSource;

use events::{Command, Lines};

const LINES_SEPARATOR: char = '-';

#[derive(Parser)]
struct Cli {
    #[command(subcommand)]
    action: Action,
}

#[derive(Subcommand)]
enum Action {
    /// Serve the viewer for a Rust workspace.
    Serve {
        repo: PathBuf,

        /// Reuse a SCIP index instead of running rust-analyzer.
        #[arg(long)]
        index: Option<PathBuf>,
    },

    /// Fly the viewer to a node, e.g. `swim::node`.
    Focus {
        id: String,

        /// Caption to show.
        #[arg(long)]
        say: Option<String>,
    },

    /// Report an edited file; the viewer flies to it and marks it.
    Touch {
        file: String,

        /// Edited lines, e.g. `10-20` or `10`.
        #[arg(long, value_parser = parse_lines)]
        lines: Option<Lines>,

        /// Caption to show.
        #[arg(long)]
        say: Option<String>,
    },

    /// Report the edit of a Claude Code PostToolUse payload on stdin.
    Hook,
}

fn main() -> anyhow::Result<()> {
    match Cli::parse().action {
        Action::Serve { repo, index } => {
            let source = match index {
                Some(path) => IndexSource::File(path),
                None => IndexSource::Generate,
            };

            tokio::runtime::Runtime::new()?.block_on(serve::run(repo, source))
        }

        Action::Focus { id, say } => client::send(&Command::Focus { id, say }),

        Action::Touch { file, lines, say } => client::send(&Command::Touch { file, lines, say }),

        Action::Hook => {
            // A hook must never fail the agent's edit, e.g. when no server runs.
            let _ = client::send_hook();

            Ok(())
        }
    }
}

/// Parses `10-20` or `10`.
fn parse_lines(text: &str) -> Result<Lines, String> {
    let (start, end) = text.split_once(LINES_SEPARATOR).unwrap_or((text, text));
    let parse = |part: &str| part.trim().parse::<u32>().map_err(|error| error.to_string());

    Ok(Lines {
        start: parse(start)?,
        end: parse(end)?,
    })
}
