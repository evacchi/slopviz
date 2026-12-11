//! The agent's side of the event channel: posts commands to the server.

use std::io::{self, Read};
use std::path::Path;
use std::time::Duration;
use std::{fs, net::Ipv4Addr};

use anyhow::bail;
use serde::Deserialize;

use crate::events::{Command, Lines};
use crate::serve::{EVENTS_ROUTE, PORT};

/// Short, so a stopped server never holds an agent up.
const TIMEOUT: Duration = Duration::from_secs(2);

pub(crate) fn send(command: &Command) -> anyhow::Result<()> {
    let url = format!("http://{}:{PORT}{EVENTS_ROUTE}", Ipv4Addr::LOCALHOST);

    match ureq::post(&url).timeout(TIMEOUT).send_json(command) {
        Ok(_) => Ok(()),

        // The server says why it refused, e.g. which tour step is wrong.
        Err(ureq::Error::Status(_, response)) => bail!("refused: {}", response.into_string()?),
        Err(error) => Err(error.into()),
    }
}

/// Starts the tour written in `file`, or ends the current one.
pub(crate) fn send_tour(file: Option<&Path>) -> anyhow::Result<()> {
    let tour = match file {
        Some(file) => Some(serde_json::from_str(&fs::read_to_string(file)?)?),
        None => None,
    };

    send(&Command::Tour { tour })
}

/// What Claude Code passes on stdin to a PostToolUse hook, trimmed to
/// the fields used here.
#[derive(Deserialize)]
struct HookPayload {
    tool_input: ToolInput,
}

#[derive(Deserialize)]
struct ToolInput {
    file_path: String,

    /// The replacement text of an Edit. Absent for a Write.
    new_string: Option<String>,
}

/// Reports the edit described by a hook payload on stdin.
pub(crate) fn send_hook() -> anyhow::Result<()> {
    let mut payload = String::new();
    io::stdin().read_to_string(&mut payload)?;

    let input = serde_json::from_str::<HookPayload>(&payload)?.tool_input;
    let lines = input
        .new_string
        .as_deref()
        .and_then(|text| find_lines(&input.file_path, text));

    send(&Command::Touch {
        file: input.file_path,
        lines,
        say: None,
    })
}

/// Where `text` now sits in the file: the hook runs after the edit.
fn find_lines(file: &str, text: &str) -> Option<Lines> {
    if text.is_empty() {
        return None;
    }

    let content = fs::read_to_string(file).ok()?;
    let offset = content.find(text)?;

    let start = count_lines(&content[..offset]) + 1;
    let end = start + count_lines(text.trim_end_matches('\n'));

    Some(Lines { start, end })
}

fn count_lines(text: &str) -> u32 {
    u32::try_from(text.matches('\n').count()).unwrap_or(u32::MAX)
}
