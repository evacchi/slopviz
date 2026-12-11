//! The model shared by every zoom level.
//!
//! Nodes form a tree through `parent`; edges cross it.
//!
//! ```text
//! .                       workspace
//! ├── swim                crate ──depends──► crdt
//! │   ├── swim::lib.rs    file: functions written next to submodules
//! │   └── swim::node      module
//! │       ├── …::new().   function ──calls──► …
//! │       └── …::Node#    type ──uses──► …
//! └── crdt                crate
//! ```

use std::cmp::Reverse;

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

impl Graph {
    pub fn node(&self, id: &str) -> Option<&Node> {
        self.nodes.iter().find(|node| node.id == id)
    }

    /// The node to look at for a place in a file.
    ///
    /// With lines: the function or type sharing the most lines with them.
    /// Without, or when no function matches: what contains the file's functions.
    pub fn locate(&self, file: &str, lines: Option<(u32, u32)>) -> Option<&Node> {
        let in_file = || {
            self.nodes
                .iter()
                .filter(move |node| node.span.as_ref().is_some_and(|span| span.file == file))
        };

        let hit = lines.and_then(|lines| {
            in_file()
                .filter(|node| node.span.as_ref().is_some_and(|span| span.overlap(lines) > 0))
                // On a tie the shorter wins: a method, not the trait around it.
                .max_by_key(|node| {
                    node.span
                        .as_ref()
                        .map(|span| (span.overlap(lines), Reverse(span.end - span.start)))
                })
        });

        if hit.is_some() {
            return hit;
        }

        self.node(in_file().next()?.parent.as_deref()?)
    }

    /// The functions sharing lines with `lines`, each with the shared part.
    ///
    /// e.g. lines 10..=14 over `fn a` at 8..=12 gives (a, (10, 12)).
    pub(crate) fn overlapping(&self, file: &str, lines: (u32, u32)) -> Vec<(&Node, (u32, u32))> {
        self.nodes
            .iter()
            .filter_map(|node| {
                let span = node.span.as_ref().filter(|span| span.file == file)?;

                Some((node, span.clip(lines)?))
            })
            .collect()
    }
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

impl Span {
    /// How many lines the span shares with `start..=end`.
    fn overlap(&self, (start, end): (u32, u32)) -> u32 {
        let first = self.start.max(start);
        let last = self.end.min(end);

        (last + 1).saturating_sub(first)
    }

    /// The part of `start..=end` inside the span, if any.
    fn clip(&self, (start, end): (u32, u32)) -> Option<(u32, u32)> {
        let first = self.start.max(start);
        let last = self.end.min(end);

        (first <= last).then_some((first, last))
    }
}

/// A jump target inside a node's code, e.g. the `bar` in `foo.bar()`.
#[derive(Debug, Clone, Serialize)]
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
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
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

    /// A struct, enum, union, trait or type alias.
    Type,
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

    /// A type names another, e.g. as the type of a field.
    Uses,
}
