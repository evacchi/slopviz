//! Messages of the event channel.
//!
//! ```text
//! agent ──Command──► server ──Update──► viewer
//! ```

use extract::{Reference, Span};
use serde::{Deserialize, Serialize};

use crate::tour::Tour;

/// What an agent asks the viewer to show.
#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub(crate) enum Command {
    /// Look at a node.
    Focus { id: String, say: Option<String> },

    /// A file was edited, optionally at the given lines.
    Touch {
        file: String,
        lines: Option<Lines>,
        say: Option<String>,
    },

    /// Review the changes since a revision, e.g. `main`. None stops.
    Diff { base: Option<String> },

    /// Play a tour. None ends it.
    Tour { tour: Option<Tour> },
}

/// 1-based inclusive lines.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Lines {
    pub(crate) start: u32,
    pub(crate) end: u32,
}

/// What the viewer is told, with places already resolved to node ids.
#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub(crate) enum Update {
    /// Functions moved within their file.
    Spans { nodes: Vec<Moved> },

    /// The graph was rebuilt: fetch it again.
    Reload,

    /// Fly to a node. `changed` marks it as edited.
    Focus {
        id: String,
        lines: Option<Lines>,
        say: Option<String>,
        changed: bool,
    },

    /// What is under review changed: fetch the diff again.
    Diff,

    /// The tour changed: fetch it again.
    Tour,
}

#[derive(Debug, Serialize)]
pub(crate) struct Moved {
    pub(crate) id: String,
    pub(crate) span: Span,
    pub(crate) refs: Vec<Reference>,
}
