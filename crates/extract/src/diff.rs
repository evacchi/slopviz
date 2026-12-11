//! Maps changed lines onto the graph, for the review overlay.
//!
//! ```text
//! hunk 10..=14 ─┬─► fn a (8..=12)   lines 10..=12
//!               └─► fn b (13..=20)  lines 13..=14
//! hunk 3..=3 (a `use`, in no function) ──► the file's container, no lines
//! ```

use std::collections::HashMap;

use serde::Serialize;

use crate::git::{ChangeKind, Hunk};
use crate::graph::Graph;

/// A node the diff touches.
#[derive(Debug, Serialize)]
pub struct Change {
    pub id: String,

    /// The changed lines inside a function. Empty for a container.
    pub lines: Vec<ChangedLines>,
}

/// 1-based inclusive lines.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct ChangedLines {
    pub start: u32,
    pub end: u32,
    pub kind: ChangeKind,
}

pub(crate) fn locate(graph: &Graph, hunks: &[Hunk]) -> Vec<Change> {
    let mut changes: Vec<Change> = Vec::new();
    // Node id -> position in `changes`, which keeps the diff's order.
    let mut positions: HashMap<String, usize> = HashMap::new();

    let mut add = |id: &str, lines: Option<ChangedLines>| {
        let position = *positions.entry(id.to_string()).or_insert_with(|| {
            changes.push(Change {
                id: id.to_string(),
                lines: Vec::new(),
            });

            changes.len() - 1
        });

        changes[position].lines.extend(lines);
    };

    for hunk in hunks {
        let functions = graph.overlapping(&hunk.file, (hunk.start, hunk.end));

        for (node, (start, end)) in &functions {
            let lines = ChangedLines {
                start: *start,
                end: *end,
                kind: hunk.kind,
            };

            add(&node.id, Some(lines));
        }

        if !functions.is_empty() {
            continue;
        }

        // Files without functions, e.g. docs, are not in the graph.
        let Some(container) = graph.locate(&hunk.file, None) else {
            continue;
        };

        add(&container.id, None);
    }

    changes
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::graph::{Node, NodeKind, Span};

    const FILE: &str = "src/lib.rs";

    fn node(id: &str, kind: NodeKind, lines: Option<(u32, u32)>) -> Node {
        Node {
            id: id.to_string(),
            kind,
            name: id.to_string(),
            parent: Some("m".to_string()),
            span: lines.map(|(start, end)| Span {
                file: FILE.to_string(),
                start,
                end,
                cols: 0,
            }),
            refs: Vec::new(),
        }
    }

    fn hunk(start: u32, end: u32) -> Hunk {
        Hunk {
            file: FILE.to_string(),
            start,
            end,
            kind: ChangeKind::Modified,
        }
    }

    fn graph() -> Graph {
        Graph {
            nodes: vec![
                node("m", NodeKind::Module, None),
                node("a", NodeKind::Function, Some((8, 12))),
                node("b", NodeKind::Function, Some((13, 20))),
            ],
            edges: Vec::new(),
        }
    }

    #[test]
    fn splits_a_hunk_across_functions() {
        let changes = locate(&graph(), &[hunk(10, 14)]);
        let found: Vec<_> = changes
            .iter()
            .map(|change| (change.id.as_str(), change.lines[0].start, change.lines[0].end))
            .collect();

        assert_eq!(found, vec![("a", 10, 12), ("b", 13, 14)]);
    }

    #[test]
    fn blames_the_container_outside_functions() {
        let changes = locate(&graph(), &[hunk(3, 3)]);

        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].id, "m");
        assert!(changes[0].lines.is_empty());
    }

    #[test]
    fn merges_hunks_of_one_function() {
        let changes = locate(&graph(), &[hunk(8, 8), hunk(11, 11)]);

        assert_eq!(changes.len(), 1);
        assert_eq!(changes[0].lines.len(), 2);
    }

    #[test]
    fn skips_files_outside_the_graph() {
        let stray = Hunk {
            file: "README.md".to_string(),
            ..hunk(1, 2)
        };

        assert!(locate(&graph(), &[stray]).is_empty());
    }
}
