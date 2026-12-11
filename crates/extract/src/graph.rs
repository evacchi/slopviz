//! The model shared by every zoom level.
//!
//! Nodes form a tree through `parent`; edges cross it.
//!
//! ```text
//! .                       workspace
//! ├── swim                crate ──depends──► crdt
//! │   ├── swim::lib.rs    file: functions written next to submodules
//! │   └── swim::node      module
//! │       └── …::new().   function ──calls──► …
//! └── crdt                crate
//! ```

use serde::{Deserialize, Serialize};

/// Id of the tree root. Not a valid crate name, so it cannot collide.
pub(crate) const ROOT_ID: &str = ".";

/// Joins the segments of an id, e.g. `swim::node`.
pub(crate) const ID_SEPARATOR: &str = "::";

#[derive(Debug, Serialize)]
pub struct Graph {
    pub nodes: Vec<Node>,
    pub edges: Vec<Edge>,
}

#[derive(Debug, Serialize)]
pub struct Node {
    /// Stable across revisions, so two graphs of the same repo line up.
    pub id: String,
    pub kind: NodeKind,
    pub name: String,
    pub parent: Option<String>,
    pub span: Option<Span>,

    /// Places in this node's code that name another node.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub refs: Vec<Reference>,
}

/// A jump target inside a node's code, e.g. the `bar` in `foo.bar()`.
#[derive(Debug, Serialize)]
pub struct Reference {
    /// 1-based line in the file.
    pub line: u32,

    /// 0-based columns of the name, end exclusive.
    pub start: u32,
    pub end: u32,

    /// Id of the node being named.
    pub to: String,
}

/// Where a node lives in the source. Lines are 1-based and inclusive.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Span {
    /// Relative to the repo root.
    pub file: String,
    pub start: u32,
    pub end: u32,

    /// Width of the widest line, in chars. Sizes the code view.
    #[serde(default)]
    pub cols: u32,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum NodeKind {
    Workspace,
    Crate,
    Module,
    File,
    Function,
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
    Calls,
}
