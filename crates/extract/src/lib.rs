//! Extracts a zoomable code graph from a Rust workspace.
//!
//! ```text
//! cargo metadata ──► cargo ──► Graph
//! ```

mod cargo;
mod graph;

use std::path::Path;

pub use graph::{Edge, EdgeKind, Graph, Node, NodeKind};

use graph::ROOT_ID;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("cargo metadata failed: {0}")]
    Cargo(#[from] cargo_metadata::Error),
}

/// Builds the graph for the workspace rooted at `repo`.
pub fn extract(repo: &Path) -> Result<Graph, Error> {
    let workspace = cargo::load(repo)?;

    let mut nodes = vec![Node {
        id: ROOT_ID.to_string(),
        kind: NodeKind::Workspace,
        name: workspace.name,
        parent: None,
    }];
    let mut edges = Vec::new();

    for krate in workspace.crates {
        for dep in krate.deps {
            edges.push(Edge {
                from: krate.name.clone(),
                to: dep,
                kind: EdgeKind::Depends,
            });
        }

        nodes.push(Node {
            id: krate.name.clone(),
            kind: NodeKind::Crate,
            name: krate.name,
            parent: Some(ROOT_ID.to_string()),
        });
    }

    Ok(Graph { nodes, edges })
}
