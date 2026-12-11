//! The model shared by every zoom level.
//!
//! Nodes form a tree through `parent`; edges cross it.
//!
//! ```text
//! .                 workspace
//! ├── swim          crate ──depends──► crdt
//! └── crdt          crate
//! ```

use serde::Serialize;

/// Id of the tree root. Not a valid crate name, so it cannot collide.
pub(crate) const ROOT_ID: &str = ".";

#[derive(Debug, Serialize)]
pub struct Graph {
    pub nodes: Vec<Node>,
    pub edges: Vec<Edge>,
}

#[derive(Debug, Serialize)]
pub struct Node {
    pub id: String,
    pub kind: NodeKind,
    pub name: String,
    pub parent: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum NodeKind {
    Workspace,
    Crate,
}

#[derive(Debug, Serialize)]
pub struct Edge {
    pub from: String,
    pub to: String,
    pub kind: EdgeKind,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum EdgeKind {
    Depends,
}
