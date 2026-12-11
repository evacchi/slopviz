//! The local server: one graph, one event channel, any number of viewers.
//!
//! ```text
//! GET  /graph                      nodes + edges (JSON)
//! GET  /source?file=&start=&end=   source lines of a span (text)
//! POST /events                     a Command from an agent
//! GET  /events                     Updates, as server-sent events
//! GET  /*                          viewer files from web/
//! ```

use std::convert::Infallible;
use std::net::{Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};

use axum::extract::{Query, State};
use axum::http::{StatusCode, header};
use axum::response::IntoResponse;
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::routing::get;
use axum::{Json, Router};
use extract::{Graph, IndexSource, Span};
use tokio::net::TcpListener;
use tokio::sync::broadcast;
use tokio_stream::wrappers::BroadcastStream;
use tokio_stream::{Stream, StreamExt};
use tower_http::services::ServeDir;

use crate::events::{Command, Moved, Update};

pub(crate) const PORT: u16 = 7878;
pub(crate) const EVENTS_ROUTE: &str = "/events";

const GRAPH_ROUTE: &str = "/graph";
const SOURCE_ROUTE: &str = "/source";
const JSON: &str = "application/json";

/// Updates a slow viewer may fall behind by before it skips some.
const BACKLOG: usize = 64;

/// Served from the source tree, so viewer edits need no rebuild.
const WEB_DIR: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../web");

struct App {
    repo: PathBuf,
    graph: RwLock<Graph>,

    /// Updates, already serialized.
    updates: broadcast::Sender<String>,
}

pub(crate) async fn run(repo: PathBuf, source: IndexSource) -> anyhow::Result<()> {
    // Canonical, so absolute paths sent by agents can be made relative.
    let repo = repo.canonicalize()?;
    let graph = extract::extract(&repo, source)?;
    let (updates, _) = broadcast::channel(BACKLOG);

    let app = Router::new()
        .route(GRAPH_ROUTE, get(graph_json))
        .route(SOURCE_ROUTE, get(source_text))
        .route(EVENTS_ROUTE, get(subscribe).post(publish))
        .fallback_service(ServeDir::new(WEB_DIR))
        .with_state(Arc::new(App {
            repo,
            graph: RwLock::new(graph),
            updates,
        }));

    // Loopback only: the server exposes the repo's code.
    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, PORT));
    let listener = TcpListener::bind(addr).await?;

    println!("http://{addr}");
    axum::serve(listener, app).await?;

    Ok(())
}

async fn graph_json(State(app): State<Arc<App>>) -> Result<impl IntoResponse, StatusCode> {
    let graph = app.graph.read().map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let body = serde_json::to_string(&*graph).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    Ok(([(header::CONTENT_TYPE, JSON)], body))
}

async fn source_text(
    State(app): State<Arc<App>>,
    Query(span): Query<Span>,
) -> Result<String, StatusCode> {
    extract::read_source(&app.repo, &span).map_err(|_| StatusCode::NOT_FOUND)
}

async fn subscribe(
    State(app): State<Arc<App>>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    // A viewer that lagged just misses updates; it must not be dropped.
    let stream = BroadcastStream::new(app.updates.subscribe())
        .filter_map(Result::ok)
        .map(|update| Ok(Event::default().data(update)));

    Sse::new(stream).keep_alive(KeepAlive::default())
}

async fn publish(State(app): State<Arc<App>>, Json(command): Json<Command>) -> StatusCode {
    let Some(updates) = resolve(&app, command) else {
        return StatusCode::NOT_FOUND;
    };

    for update in updates {
        let Ok(message) = serde_json::to_string(&update) else {
            continue;
        };

        // Fails only when no viewer is open, which is fine.
        let _ = app.updates.send(message);
    }

    StatusCode::ACCEPTED
}

/// Turns a command into updates. None when it names nothing in the graph.
fn resolve(app: &App, command: Command) -> Option<Vec<Update>> {
    match command {
        Command::Focus { id, say } => {
            app.graph.read().ok()?.node(&id)?;

            Some(vec![Update::Focus {
                id,
                lines: None,
                say,
                changed: false,
            }])
        }

        Command::Touch { file, lines, say } => {
            let file = relative(&app.repo, &file);
            let mut graph = app.graph.write().ok()?;
            let mut updates = Vec::new();

            // A file that does not parse mid-edit keeps its old spans.
            let moved = extract::refresh_file(&mut graph, &app.repo, &file).unwrap_or_default();

            if !moved.is_empty() {
                updates.push(Update::Spans {
                    nodes: moved.iter().filter_map(|id| to_moved(&graph, id)).collect(),
                });
            }

            let node = graph.locate(&file, lines.map(|lines| (lines.start, lines.end)))?;

            updates.push(Update::Focus {
                id: node.id.clone(),
                lines,
                say,
                changed: true,
            });

            Some(updates)
        }
    }
}

fn to_moved(graph: &Graph, id: &str) -> Option<Moved> {
    let node = graph.node(id)?;

    Some(Moved {
        id: node.id.clone(),
        span: node.span.clone()?,
        refs: node.refs.clone(),
    })
}

/// Agents report absolute paths; the graph uses paths relative to the repo.
fn relative(repo: &Path, file: &str) -> String {
    let path = Path::new(file);
    let canonical = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());

    canonical
        .strip_prefix(repo)
        .unwrap_or(path)
        .to_string_lossy()
        .into_owned()
}
