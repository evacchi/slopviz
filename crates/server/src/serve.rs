//! The local server: one graph, one event channel, any number of viewers.
//!
//! ```text
//! GET  /graph                      nodes + edges (JSON)
//! GET  /source?file=&start=&end=   source lines of a span (text)
//! GET  /outline?file=&start=&end=  control flow of a function (JSON)
//! GET  /describe?file=&start=&end= the same, in words, from the model (JSON)
//! GET  /diff                       nodes changed since the base (JSON)
//! GET  /tour                       the tour being played, or null (JSON)
//! POST /events                     a Command from an agent
//! GET  /events                     Updates, as server-sent events
//! GET  /*                          viewer files from web/
//! ```

use std::collections::HashMap;
use std::convert::Infallible;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::net::{Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

use axum::extract::{Query, State};
use axum::http::{StatusCode, header};
use axum::response::IntoResponse;
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::routing::get;
use axum::{Json, Router};
use extract::{Block, Change, Graph, IndexSource, Span};
use serde::Serialize;
use tokio::net::TcpListener;
use tokio::sync::{Notify, broadcast};
use tokio::time::timeout;
use tokio_stream::wrappers::BroadcastStream;
use tokio_stream::{Stream, StreamExt};
use tower_http::services::ServeDir;

use crate::describe;
use crate::events::{Command, Moved, Update};
use crate::model::Model;
use crate::tour::{Playlist, Tour};

pub(crate) const PORT: u16 = 7878;
pub(crate) const EVENTS_ROUTE: &str = "/events";

const GRAPH_ROUTE: &str = "/graph";
const SOURCE_ROUTE: &str = "/source";
const OUTLINE_ROUTE: &str = "/outline";
const DESCRIBE_ROUTE: &str = "/describe";
const DIFF_ROUTE: &str = "/diff";
const TOUR_ROUTE: &str = "/tour";

/// Sent back when a command names nothing in the graph.
const NO_MATCH: &str = "nothing in the graph matches";

/// Sent back when a lock is poisoned: a request panicked while holding it.
const LOST: &str = "server state lost";
const JSON: &str = "application/json";

/// Updates a slow viewer may fall behind by before it skips some.
const BACKLOG: usize = 64;

/// How long edits must pause before a re-index starts.
const QUIET: Duration = Duration::from_secs(3);

/// Served from the source tree, so viewer edits need no rebuild.
const WEB_DIR: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../web");

struct App {
    repo: PathBuf,
    graph: RwLock<Graph>,

    /// The revision under review, if any.
    base: RwLock<Option<String>>,

    /// The tour being played, if any.
    tour: RwLock<Option<Tour>>,

    /// Describes functions in words.
    model: Model,

    /// Descriptions already made, as JSON, by `description_key`.
    /// Asking the model takes seconds; a function is asked about once.
    descriptions: Mutex<HashMap<u64, String>>,

    /// Updates, already serialized.
    updates: broadcast::Sender<String>,

    /// Signalled on every edit: the index no longer matches the code.
    stale: Notify,
}

/// The overlay of a review. Without a base, there are no changes.
#[derive(Serialize)]
struct Review {
    base: Option<String>,
    changes: Vec<Change>,
}

pub(crate) async fn run(
    repo: PathBuf,
    source: IndexSource,
    base: Option<String>,
    model: Model,
) -> anyhow::Result<()> {
    // Canonical, so absolute paths sent by agents can be made relative.
    let repo = repo.canonicalize()?;
    let graph = extract::extract(&repo, source)?;

    // Fail now on an unknown revision, not on the viewer's first fetch.
    if let Some(base) = &base {
        extract::diff(&graph, &repo, base)?;
    }

    let (updates, _) = broadcast::channel(BACKLOG);

    let state = Arc::new(App {
        repo,
        graph: RwLock::new(graph),
        base: RwLock::new(base),
        tour: RwLock::new(None),
        model,
        descriptions: Mutex::new(HashMap::new()),
        updates,
        stale: Notify::new(),
    });

    tokio::spawn(reindex_when_stale(state.clone()));

    let app = Router::new()
        .route(GRAPH_ROUTE, get(graph_json))
        .route(SOURCE_ROUTE, get(source_text))
        .route(OUTLINE_ROUTE, get(outline_json))
        .route(DESCRIBE_ROUTE, get(describe_json))
        .route(DIFF_ROUTE, get(diff_json))
        .route(TOUR_ROUTE, get(tour_json))
        .route(EVENTS_ROUTE, get(subscribe).post(publish))
        .fallback_service(ServeDir::new(WEB_DIR))
        .with_state(state);

    // Loopback only: the server exposes the repo's code.
    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, PORT));
    let listener = TcpListener::bind(addr).await?;

    println!("http://{addr}");
    axum::serve(listener, app).await?;

    Ok(())
}

/// Rebuilds the graph after edits, once they pause.
///
/// ```text
/// touch touch touch ──quiet──► index (slow) ──► swap graph ──► Reload
///                                  ▲ edits meanwhile queue one more run
/// ```
async fn reindex_when_stale(app: Arc<App>) {
    loop {
        app.stale.notified().await;

        // An agent edits in bursts: wait for the burst to end.
        while timeout(QUIET, app.stale.notified()).await.is_ok() {}

        // Mid-edit code may not index; the next edit tries again.
        let Some(graph) = index(app.repo.clone()).await else {
            continue;
        };

        let Ok(mut current) = app.graph.write() else {
            continue;
        };
        *current = graph;

        send(&app, &Update::Reload);
    }
}

/// Indexes off the async threads: rust-analyzer runs for a long time.
/// None, with the cause logged, when the code cannot be indexed.
async fn index(repo: PathBuf) -> Option<Graph> {
    let indexing = move || extract::extract(&repo, IndexSource::Generate);

    match tokio::task::spawn_blocking(indexing).await {
        Ok(Ok(graph)) => Some(graph),
        Ok(Err(error)) => {
            eprintln!("re-index failed, keeping the previous graph: {error}");
            None
        }
        Err(error) => {
            eprintln!("re-index crashed, keeping the previous graph: {error}");
            None
        }
    }
}

fn send(app: &App, update: &Update) {
    let Ok(message) = serde_json::to_string(update) else {
        return;
    };

    // Fails only when no viewer is open, which is fine.
    let _ = app.updates.send(message);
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

async fn outline_json(
    State(app): State<Arc<App>>,
    Query(span): Query<Span>,
) -> Result<Json<Vec<Block>>, StatusCode> {
    extract::outline(&app.repo, &span)
        .map(Json)
        .map_err(|_| StatusCode::NOT_FOUND)
}

async fn describe_json(
    State(app): State<Arc<App>>,
    Query(span): Query<Span>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    // Off the async threads: the model takes seconds to answer.
    let described = tokio::task::spawn_blocking(move || described(&app, &span))
        .await
        .map_err(|error| (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;

    match described {
        Ok(body) => Ok(([(header::CONTENT_TYPE, JSON)], body)),
        Err(error) => Err((StatusCode::BAD_GATEWAY, error.to_string())),
    }
}

/// The description of the function at `span`, as JSON: remembered, or
/// asked of the model.
///
/// ```text
/// source ──► key ──► known? ──yes──► JSON
///                      └─no──► model ──► remember ──► JSON
/// ```
fn described(app: &App, span: &Span) -> anyhow::Result<String> {
    let source = extract::read_source(&app.repo, span)?;
    let key = description_key(app.model.name(), &source);

    if let Some(known) = app.descriptions.lock().ok().and_then(|known| known.get(&key).cloned()) {
        return Ok(known);
    }

    let blocks = extract::outline(&app.repo, span)?;
    let description = describe::describe(&app.model, &source, span.start, &blocks)?;
    let body = serde_json::to_string(&description)?;

    if let Ok(mut known) = app.descriptions.lock() {
        known.insert(key, body.clone());
    }

    Ok(body)
}

/// Changes when the code or the model does, and only then: a function
/// that merely moved keeps its description.
fn description_key(model: &str, source: &str) -> u64 {
    let mut hasher = DefaultHasher::new();

    (model, source).hash(&mut hasher);

    hasher.finish()
}

async fn diff_json(State(app): State<Arc<App>>) -> Result<Json<Review>, StatusCode> {
    let base = app.base.read().map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?.clone();

    review(&app, base).map(Json).ok_or(StatusCode::INTERNAL_SERVER_ERROR)
}

/// None when git cannot diff against `base`.
fn review(app: &App, base: Option<String>) -> Option<Review> {
    let changes = match &base {
        Some(base) => extract::diff(&*app.graph.read().ok()?, &app.repo, base).ok()?,
        None => Vec::new(),
    };

    Some(Review { base, changes })
}

async fn tour_json(State(app): State<Arc<App>>) -> Result<Json<Option<Playlist>>, StatusCode> {
    let tour = app.tour.read().map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let graph = app.graph.read().map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    // A step that no longer resolves, e.g. after a rename, ends the tour.
    Ok(Json(tour.as_ref().and_then(|tour| tour.resolve(&graph).ok())))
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

async fn publish(
    State(app): State<Arc<App>>,
    Json(command): Json<Command>,
) -> Result<StatusCode, (StatusCode, String)> {
    let updates = match command {
        Command::Tour { tour } => start_tour(&app, tour),
        command => resolve(&app, command).ok_or_else(|| NO_MATCH.to_string()),
    };

    for update in updates.map_err(|cause| (StatusCode::NOT_FOUND, cause))? {
        send(&app, &update);
    }

    Ok(StatusCode::ACCEPTED)
}

/// Keeps `tour` for the viewers, along with the revision it reviews.
/// Fails, saying why, when a step or the revision names nothing.
fn start_tour(app: &App, tour: Option<Tour>) -> Result<Vec<Update>, String> {
    let mut updates = Vec::new();

    if let Some(tour) = &tour {
        let graph = app.graph.read().map_err(|_| LOST.to_string())?;

        tour.resolve(&graph)?;

        if let Some(base) = &tour.base {
            extract::diff(&graph, &app.repo, base).map_err(|error| error.to_string())?;

            *app.base.write().map_err(|_| LOST.to_string())? = Some(base.clone());
            updates.push(Update::Diff);
        }
    }

    *app.tour.write().map_err(|_| LOST.to_string())? = tour;
    updates.push(Update::Tour);

    Ok(updates)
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

            app.stale.notify_one();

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

            // An edit changes what differs from the base.
            if app.base.read().ok()?.is_some() {
                updates.push(Update::Diff);
            }

            Some(updates)
        }

        Command::Diff { base } => {
            // Fails on an unknown revision, before it is kept.
            review(app, base.clone())?;

            *app.base.write().ok()? = base;

            Some(vec![Update::Diff])
        }

        // Handled by `start_tour`, which can say why it failed.
        Command::Tour { .. } => None,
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
