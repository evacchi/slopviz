//! Extracts a zoomable code graph from a Rust workspace.
//!
//! ```text
//! cargo metadata ─────► cargo ─┐
//!                              ├─► Graph
//! rust-analyzer scip ─► scip ──┘
//!
//! git diff ───────────► git ─────► diff ──► Changes, by node of the Graph
//!
//! one function's source ► flow ──► Blocks: its control flow, summarized
//! ```

mod cargo;
mod diff;
mod flow;
mod git;
mod graph;
mod scip;
mod source;
mod symbol;
mod syntax;

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::process::ExitStatus;
use std::{env, io, process};

pub use diff::{Change, ChangedLines};
pub use flow::{Block, BlockKind, Exit};
pub use git::{ChangeKind, GitError};
pub use graph::{Edge, EdgeKind, Graph, Node, NodeKind, Reference, Span};

use graph::{ID_SEPARATOR, ROOT_ID};
use scip::ItemKind;
use source::Sources;

/// Directories and modules holding code that is not part of the design.
const NON_PRODUCTION: [&str; 3] = ["tests", "benches", "examples"];

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("cargo metadata failed: {0}")]
    Cargo(#[from] cargo_metadata::Error),

    #[error("cannot run rust-analyzer: {0}")]
    AnalyzerSpawn(io::Error),

    #[error("rust-analyzer scip failed: {0}")]
    AnalyzerFailed(ExitStatus),

    #[error("cannot read index: {0}")]
    IndexRead(io::Error),

    #[error("cannot parse index: {0}")]
    IndexParse(protobuf::Error),

    #[error("cannot read source: {0}")]
    SourceRead(io::Error),

    #[error("cannot parse source: {0}")]
    SourceParse(syn::Error),

    #[error(transparent)]
    Git(#[from] GitError),
}

/// Where the SCIP index comes from.
pub enum IndexSource {
    /// Run rust-analyzer on the repo. Slow: about 35s for 250 files.
    Generate,

    /// Reuse an index written by an earlier run.
    File(PathBuf),
}

/// Builds the graph for the workspace rooted at `repo`.
pub fn extract(repo: &Path, source: IndexSource) -> Result<Graph, Error> {
    let workspace = cargo::load(repo)?;
    let index = scip::load(&index_path(repo, source)?)?;

    let mut graph = Graph {
        nodes: vec![Node {
            id: ROOT_ID.to_string(),
            kind: NodeKind::Workspace,
            name: workspace.name,
            parent: None,
            span: None,
            refs: Vec::new(),
        }],
        edges: Vec::new(),
    };

    add_crates(&mut graph, workspace.crates);
    add_code(&mut graph, index, &mut Sources::new(repo));
    group_loose(&mut graph);

    Ok(graph)
}

/// The source text of `span`, for the code view.
pub fn read_source(repo: &Path, span: &Span) -> Result<String, Error> {
    source::read(repo, span).map_err(Error::SourceRead)
}

/// The control flow of the function at `span`, for the summary view.
/// Read from the file as it is now, so it needs no index.
pub fn outline(repo: &Path, span: &Span) -> Result<Vec<Block>, Error> {
    let text = source::read_file(repo, &span.file).map_err(Error::SourceRead)?;

    flow::outline(&text, (span.start, span.end)).map_err(Error::SourceParse)
}

/// The nodes that differ between the revision `base` and the working
/// tree, e.g. against `main` to review a branch.
pub fn diff(graph: &Graph, repo: &Path, base: &str) -> Result<Vec<Change>, Error> {
    let hunks = git::changes(repo, base)?;

    Ok(diff::locate(graph, &hunks))
}

/// Re-reads `file` after an edit and moves its functions and types to
/// where they are now. Returns the ids of the nodes that moved.
///
/// They are matched by name, in order, so the n-th `Foo::new` stays the
/// n-th `Foo::new`. Added and removed ones wait for a re-index.
pub fn refresh_file(graph: &mut Graph, repo: &Path, file: &str) -> Result<Vec<String>, Error> {
    let text = source::read_file(repo, file).map_err(Error::SourceRead)?;
    let found = syntax::items(&text, &NON_PRODUCTION).map_err(Error::SourceParse)?;

    let mut by_label: HashMap<String, VecDeque<syntax::Found>> = HashMap::new();

    for function in found {
        by_label
            .entry(compact(&function.label))
            .or_default()
            .push_back(function);
    }

    let mut in_file: Vec<&mut Node> = graph
        .nodes
        .iter_mut()
        .filter(|node| node.span.as_ref().is_some_and(|span| span.file == file))
        .collect();
    in_file.sort_by_key(|node| node.span.as_ref().map(|span| span.start));

    let mut moved = Vec::new();

    for node in in_file {
        let Some(span) = node.span.as_mut() else {
            continue;
        };

        let Some(now) = by_label.get_mut(&compact(&node.name)).and_then(VecDeque::pop_front) else {
            continue;
        };

        let before = span.clone();
        let shift = i64::from(now.start) - i64::from(span.start);

        span.start = now.start;
        span.end = now.end;
        span.cols = source::cols_in(&text, span);

        if *span == before {
            continue;
        }

        // Exact for a function that only moved; a best guess for an edited one.
        for reference in &mut node.refs {
            reference.line = u32::try_from(i64::from(reference.line) + shift).unwrap_or(0);
        }

        moved.push(node.id.clone());
    }

    Ok(moved)
}

/// Labels from the two parsers differ only in spacing, e.g. `Vec<T, A>`.
fn compact(label: &str) -> String {
    label.chars().filter(|c| !c.is_whitespace()).collect()
}

fn index_path(repo: &Path, source: IndexSource) -> Result<PathBuf, Error> {
    if let IndexSource::File(path) = source {
        return Ok(path);
    }

    let path = env::temp_dir().join(format!("viz-{}.scip", process::id()));

    eprintln!("indexing into {} (reuse it with --index)", path.display());
    scip::generate(repo, &path)?;

    Ok(path)
}

fn add_crates(graph: &mut Graph, crates: Vec<cargo::Crate>) {
    for krate in crates {
        for dep in krate.deps {
            graph.edges.push(Edge {
                from: krate.name.clone(),
                to: dep,
                kind: EdgeKind::Depends,
            });
        }

        graph.nodes.push(Node {
            id: krate.name.clone(),
            kind: NodeKind::Crate,
            name: krate.name,
            parent: Some(ROOT_ID.to_string()),
            span: None,
            refs: Vec::new(),
        });
    }
}

/// Hangs modules, functions and types under the crates, then links the
/// references.
fn add_code(graph: &mut Graph, index: scip::Index, sources: &mut Sources) {
    // Seeded with the crates: third-party functions have no parent here.
    let mut containers: HashSet<String> = graph.nodes.iter().map(|n| n.id.clone()).collect();
    // Symbol -> position of its node in `graph.nodes`.
    let mut positions: HashMap<String, usize> = HashMap::new();

    for item in index.items {
        let Some(path) = symbol::parse(&item.symbol) else {
            continue;
        };

        if !containers.contains(&path.krate) || is_non_production(&path, &item.span) {
            continue;
        }

        let parent = add_modules(graph, &mut containers, &path);
        let id = join(&parent, &path.item);
        let cols = sources.cols(&item.span);
        let (kind, name) = match item.kind {
            ItemKind::Function => (NodeKind::Function, label(&path.item, &item.name)),
            ItemKind::Type => (NodeKind::Type, item.name),
        };

        graph.nodes.push(Node {
            id,
            kind,
            name,
            parent: Some(parent),
            span: Some(Span { cols, ..item.span }),
            refs: Vec::new(),
        });
        positions.insert(item.symbol, graph.nodes.len() - 1);
    }

    let mut linked: HashSet<(usize, usize)> = HashSet::new();

    for reference in index.references {
        let (Some(&from), Some(&to)) = (
            positions.get(&reference.caller),
            positions.get(&reference.callee),
        ) else {
            continue;
        };

        let to_id = graph.nodes[to].id.clone();

        // Many references between two nodes still make one edge.
        if let Some(kind) = edge_kind(&graph.nodes[from].kind, &graph.nodes[to].kind)
            && linked.insert((from, to))
        {
            graph.edges.push(Edge {
                from: graph.nodes[from].id.clone(),
                to: to_id.clone(),
                kind,
            });
        }

        graph.nodes[from].refs.push(Reference {
            line: reference.line,
            start: reference.start,
            end: reference.end,
            to: to_id,
        });
    }
}

/// The edge a reference stands for, if any.
///
/// A function naming a type gets none: nearly every function names
/// several, and the arrows would bury the calls.
fn edge_kind(from: &NodeKind, to: &NodeKind) -> Option<EdgeKind> {
    match (from, to) {
        (NodeKind::Function, NodeKind::Function) => Some(EdgeKind::Calls),
        (NodeKind::Type, NodeKind::Type) => Some(EdgeKind::Uses),
        _ => None,
    }
}

/// Adds the missing modules on the way to `path`. Returns the innermost id.
///
/// e.g. `swim` + `[a, b]` adds `swim::a`, `swim::a::b` and returns the latter.
fn add_modules(graph: &mut Graph, containers: &mut HashSet<String>, path: &symbol::Path) -> String {
    let mut parent = path.krate.clone();

    for module in &path.modules {
        let id = join(&parent, module);

        if containers.insert(id.clone()) {
            graph.nodes.push(Node {
                id: id.clone(),
                kind: NodeKind::Module,
                name: module.clone(),
                parent: Some(parent),
                span: None,
                refs: Vec::new(),
            });
        }

        parent = id;
    }

    parent
}

/// Moves functions and types that sit next to modules into one node per file,
/// so a container holds either modules or functions, never a mix.
///
/// ```text
/// operator                 operator
/// ├── cli            ──►   ├── cli
/// ├── main()               └── main.rs
/// └── run()                    ├── main()
///                              └── run()
/// ```
fn group_loose(graph: &mut Graph) {
    let mut mixed: HashSet<String> = HashSet::new();

    for node in &graph.nodes {
        match (&node.kind, &node.parent) {
            // A crate root always counts: its files are separate targets.
            (NodeKind::Crate, _) => mixed.insert(node.id.clone()),
            (NodeKind::Module, Some(parent)) => mixed.insert(parent.clone()),
            _ => continue,
        };
    }

    // Ordered, so the graph is the same on every run.
    let mut files: BTreeMap<String, Node> = BTreeMap::new();

    for node in &mut graph.nodes {
        let (NodeKind::Function | NodeKind::Type, Some(parent), Some(span)) =
            (&node.kind, &node.parent, &node.span)
        else {
            continue;
        };

        if !mixed.contains(parent) {
            continue;
        }

        let Some(name) = Path::new(&span.file).file_name().and_then(|name| name.to_str()) else {
            continue;
        };

        let id = join(parent, name);

        files.entry(id.clone()).or_insert_with(|| Node {
            id: id.clone(),
            kind: NodeKind::File,
            name: name.to_string(),
            parent: Some(parent.clone()),
            span: None,
            refs: Vec::new(),
        });
        node.parent = Some(id);
    }

    graph.nodes.extend(files.into_values());
}

fn is_non_production(path: &symbol::Path, span: &Span) -> bool {
    let in_module = path.modules.iter().any(|m| NON_PRODUCTION.contains(&m.as_str()));
    let in_dir = Path::new(&span.file)
        .components()
        .filter_map(|component| component.as_os_str().to_str())
        .any(|dir| NON_PRODUCTION.contains(&dir));

    in_module || in_dir
}

/// e.g. `SwimNode::new` for a method, `grid_config` for a free function.
fn label(item: &str, name: &str) -> String {
    match symbol::owner(item) {
        Some(owner) => join(owner, name),
        None => name.to_string(),
    }
}

fn join(parent: &str, child: &str) -> String {
    format!("{parent}{ID_SEPARATOR}{child}")
}
