//! A tour: ordered stops with captions, to walk someone through a change.
//!
//! ```text
//! tour.json ──viz tour──► server ──GET /tour──► viewer steps with [ ]
//!
//! { "title": "Add retries",
//!   "base": "main",
//!   "steps": [
//!     { "id": "swim::node", "say": "Retries live here." },
//!     { "file": "swim/src/node.rs", "lines": { "start": 10, "end": 20 },
//!       "say": "The new loop." } ] }
//! ```
//!
//! Steps name places the way an author knows them. They are resolved to
//! nodes on every read, so a tour survives a re-index.

use extract::Graph;
use serde::{Deserialize, Serialize};

use crate::events::Lines;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct Tour {
    pub(crate) title: String,

    /// Revision to review against while the tour plays.
    pub(crate) base: Option<String>,
    steps: Vec<Step>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Step {
    #[serde(flatten)]
    place: Place,
    lines: Option<Lines>,
    say: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(untagged)]
enum Place {
    Node { id: String },
    File { file: String },
}

/// A tour as the viewer plays it.
#[derive(Debug, Serialize)]
pub(crate) struct Playlist {
    title: String,
    stops: Vec<Stop>,
}

#[derive(Debug, Serialize)]
struct Stop {
    id: String,
    lines: Option<Lines>,
    say: String,
}

impl Tour {
    /// Finds the node of every step. Fails naming the first step without one.
    pub(crate) fn resolve(&self, graph: &Graph) -> Result<Playlist, String> {
        let mut stops = Vec::new();

        for (index, step) in self.steps.iter().enumerate() {
            let Some(id) = step.locate(graph) else {
                return Err(format!("step {}: nothing matches {:?}", index + 1, step.place));
            };

            stops.push(Stop {
                id,
                lines: step.lines,
                say: step.say.clone(),
            });
        }

        Ok(Playlist {
            title: self.title.clone(),
            stops,
        })
    }
}

impl Step {
    fn locate(&self, graph: &Graph) -> Option<String> {
        let lines = self.lines.map(|lines| (lines.start, lines.end));
        let node = match &self.place {
            Place::Node { id } => graph.node(id),
            Place::File { file } => graph.locate(file, lines),
        };

        node.map(|node| node.id.clone())
    }
}

#[cfg(test)]
mod tests {
    use extract::{Node, NodeKind, Span};

    use super::*;

    const TOUR: &str = r#"{
        "title": "t",
        "steps": [
            { "id": "m", "say": "the module" },
            { "file": "src/lib.rs", "lines": { "start": 9, "end": 9 }, "say": "the function" }
        ]
    }"#;

    fn node(id: &str, kind: NodeKind, parent: Option<&str>, span: Option<Span>) -> Node {
        Node {
            id: id.to_string(),
            kind,
            name: id.to_string(),
            parent: parent.map(str::to_string),
            span,
            refs: Vec::new(),
        }
    }

    fn graph() -> Graph {
        let span = Span {
            file: "src/lib.rs".to_string(),
            start: 8,
            end: 12,
            cols: 0,
        };

        Graph {
            nodes: vec![
                node("m", NodeKind::Module, None, None),
                node("m::f", NodeKind::Function, Some("m"), Some(span)),
            ],
            edges: Vec::new(),
        }
    }

    #[test]
    fn resolves_ids_and_files() {
        let tour: Tour = serde_json::from_str(TOUR).unwrap();
        let playlist = tour.resolve(&graph()).unwrap();
        let ids: Vec<_> = playlist.stops.iter().map(|stop| stop.id.as_str()).collect();

        assert_eq!(ids, vec!["m", "m::f"]);
    }

    #[test]
    fn names_the_step_that_matches_nothing() {
        let tour: Tour = serde_json::from_str(&TOUR.replace("\"m\"", "\"gone\"")).unwrap();
        let error = tour.resolve(&graph()).unwrap_err();

        assert!(error.starts_with("step 1:"), "{error}");
    }
}
