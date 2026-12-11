//! `viz serve <repo>`: extracts the graph once, then serves it with the viewer.
//!
//! ```text
//! GET /graph   nodes + edges (JSON)
//! GET /*       viewer files from web/
//! ```

use std::net::{Ipv4Addr, SocketAddr};
use std::path::PathBuf;
use std::sync::Arc;

use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use clap::{Parser, Subcommand};
use extract::{Graph, IndexSource};
use tokio::net::TcpListener;
use tower_http::services::ServeDir;

const PORT: u16 = 7878;
const GRAPH_ROUTE: &str = "/graph";

/// Served from the source tree, so viewer edits need no rebuild.
const WEB_DIR: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../web");

#[derive(Parser)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Serve the viewer for a Rust workspace.
    Serve {
        repo: PathBuf,

        /// Reuse a SCIP index instead of running rust-analyzer.
        #[arg(long)]
        index: Option<PathBuf>,
    },
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let Command::Serve { repo, index } = Cli::parse().command;

    let source = match index {
        Some(path) => IndexSource::File(path),
        None => IndexSource::Generate,
    };
    let graph = Arc::new(extract::extract(&repo, source)?);

    let app = Router::new()
        .route(GRAPH_ROUTE, get(graph_json))
        .fallback_service(ServeDir::new(WEB_DIR))
        .with_state(graph);

    // Loopback only: the server exposes the repo's structure.
    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, PORT));
    let listener = TcpListener::bind(addr).await?;

    println!("http://{addr}");
    axum::serve(listener, app).await?;

    Ok(())
}

async fn graph_json(State(graph): State<Arc<Graph>>) -> Json<Arc<Graph>> {
    Json(graph)
}
