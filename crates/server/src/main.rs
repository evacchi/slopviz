//! `viz serve <repo>`: extracts the graph once, then serves it with the viewer.
//!
//! ```text
//! GET /graph                       nodes + edges (JSON)
//! GET /source?file=&start=&end=    source lines of a span (text)
//! GET /*                           viewer files from web/
//! ```

use std::net::{Ipv4Addr, SocketAddr};
use std::path::PathBuf;
use std::sync::Arc;

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::routing::get;
use axum::{Json, Router};
use clap::{Parser, Subcommand};
use extract::{Graph, IndexSource, Span};
use tokio::net::TcpListener;
use tower_http::services::ServeDir;

const PORT: u16 = 7878;
const GRAPH_ROUTE: &str = "/graph";
const SOURCE_ROUTE: &str = "/source";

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

struct App {
    repo: PathBuf,
    graph: Arc<Graph>,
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
        .route(SOURCE_ROUTE, get(source_text))
        .fallback_service(ServeDir::new(WEB_DIR))
        .with_state(Arc::new(App { repo, graph }));

    // Loopback only: the server exposes the repo's code.
    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, PORT));
    let listener = TcpListener::bind(addr).await?;

    println!("http://{addr}");
    axum::serve(listener, app).await?;

    Ok(())
}

async fn graph_json(State(app): State<Arc<App>>) -> Json<Arc<Graph>> {
    Json(app.graph.clone())
}

async fn source_text(
    State(app): State<Arc<App>>,
    Query(span): Query<Span>,
) -> Result<String, StatusCode> {
    extract::read_source(&app.repo, &span).map_err(|_| StatusCode::NOT_FOUND)
}
