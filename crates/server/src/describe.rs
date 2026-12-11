//! Describes a function in words: the model labels the blocks of its
//! control flow, so a reviewer reads what happens, not the code.
//!
//! ```text
//! source + blocks ──► prompt ──► model ──► JSON ──► Description
//!
//! 0: step lines 2-3            { "purpose": "Updates … after an edit.",
//! 1: loop lines 6-8      ──►     "blocks": [
//! 2:   step lines 7-7              { "id": 0, "title": "Read and parse file",
//!                                    "says": "Reads the file …", "minor": false }, … ] }
//! ```
//!
//! The structure stays the parser's; the model only supplies the words.
//! An answer that does not cover every block, in order, is refused.

use std::fmt::Write;

use extract::Block;
use serde::{Deserialize, Serialize};

use crate::model::{Model, ModelError};

const INSTRUCTIONS: &str = "\
You label the blocks of a Rust function for a reviewer who wants to know what happens, in plain words, without reading code.
Give `purpose`: one sentence on what the function is for.
For every block id give `title` (2 to 5 words, for a flowchart box) and `says` (one short plain sentence).
Set `minor` to true for bookkeeping a reviewer can skip (declaring an empty list, etc).
No identifiers, no code, no Rust terms.";

const REPLY_FORMAT: &str = r#"Reply with JSON only, no fence: {"purpose": "...", "blocks": [{"id": 0, "title": "...", "says": "...", "minor": false}]} with one entry per block id, in order."#;

/// Room for the answer: a purpose, then a title and a sentence per block.
const PURPOSE_TOKENS: u32 = 120;
const TOKENS_PER_BLOCK: u32 = 70;

/// Room to think first: the model's reasoning counts against the same
/// limit, and an answer that runs out of it comes back empty.
const REASONING_TOKENS: u32 = 4000;

const INDENT: &str = "  ";

#[derive(Debug, thiserror::Error)]
pub(crate) enum DescribeError {
    #[error("nothing to describe")]
    NoBlocks,

    #[error(transparent)]
    Model(#[from] ModelError),

    #[error("model answer is not the JSON asked for: {0}")]
    BadAnswer(String),

    #[error("model described {got} blocks, the function has {want}")]
    WrongCount { got: usize, want: usize },
}

/// What a function does, in words.
#[derive(Debug, Serialize, Deserialize)]
pub(crate) struct Description {
    purpose: String,

    /// One per block, in the order a depth-first walk meets them.
    blocks: Vec<Words>,
}

#[derive(Debug, Serialize, Deserialize)]
struct Words {
    /// A few words, for a flowchart box.
    title: String,

    /// One sentence.
    says: String,

    /// Bookkeeping a reviewer can skip.
    #[serde(default)]
    minor: bool,
}

/// Asks the model to describe the function with this `source`, whose
/// first line is `first_line`, and these `blocks`. Blocks for a while.
pub(crate) fn describe(
    model: &Model,
    source: &str,
    first_line: u32,
    blocks: &[Block],
) -> Result<Description, DescribeError> {
    let mut listing = String::new();
    let count = list(blocks, 0, 0, &mut listing);

    if count == 0 {
        return Err(DescribeError::NoBlocks);
    }

    let prompt = format!(
        "{INSTRUCTIONS}\n\nBlocks (indented = nested):\n{listing}\nFunction:\n{}\n{REPLY_FORMAT}",
        numbered(source, first_line),
    );
    let answer_tokens = PURPOSE_TOKENS + TOKENS_PER_BLOCK * u32::try_from(count).unwrap_or(u32::MAX);
    let budget = REASONING_TOKENS + answer_tokens;
    let answer = model.ask(&prompt, budget)?;

    parse(&answer, count)
}

/// Writes one line per block, e.g. `3:   guard lines 13-15`.
/// Ids count up from `next`, depth first. Returns the next free id.
fn list(blocks: &[Block], depth: usize, mut next: usize, out: &mut String) -> usize {
    for block in blocks {
        let kind = format!("{:?}", block.kind).to_lowercase();

        // Writing to a String cannot fail.
        let _ = writeln!(
            out,
            "{next}: {}{kind} lines {}-{}",
            INDENT.repeat(depth),
            block.start,
            block.end,
        );

        next = list(&block.children, depth + 1, next + 1, out);
    }

    next
}

/// Prefixes each line with its number, so the model can match blocks to code.
fn numbered(source: &str, first_line: u32) -> String {
    let mut text = String::new();

    for (line, number) in source.lines().zip(first_line..) {
        let _ = writeln!(text, "{number}: {line}");
    }

    text
}

/// Reads the answer, tolerating text or a code fence around the JSON.
fn parse(answer: &str, want: usize) -> Result<Description, DescribeError> {
    let bad = || DescribeError::BadAnswer(answer.chars().take(200).collect());

    let start = answer.find('{').ok_or_else(bad)?;
    let end = answer.rfind('}').ok_or_else(bad)?;
    let description: Description = serde_json::from_str(&answer[start..=end]).map_err(|_| bad())?;

    if description.blocks.len() != want {
        return Err(DescribeError::WrongCount {
            got: description.blocks.len(),
            want,
        });
    }

    Ok(description)
}

#[cfg(test)]
mod tests {
    use extract::BlockKind;

    use super::*;

    fn block(kind: BlockKind, start: u32, end: u32, children: Vec<Block>) -> Block {
        Block {
            kind,
            label: String::new(),
            start,
            end,
            exit: None,
            children,
        }
    }

    #[test]
    fn lists_blocks_depth_first() {
        let blocks = vec![
            block(BlockKind::Step, 2, 3, Vec::new()),
            block(BlockKind::Loop, 6, 8, vec![block(BlockKind::Guard, 7, 7, Vec::new())]),
            block(BlockKind::Step, 9, 9, Vec::new()),
        ];
        let mut listing = String::new();

        assert_eq!(list(&blocks, 0, 0, &mut listing), 4);
        assert_eq!(
            listing,
            "0: step lines 2-3\n1: loop lines 6-8\n2:   guard lines 7-7\n3: step lines 9-9\n"
        );
    }

    #[test]
    fn reads_an_answer_wrapped_in_a_fence() {
        let answer = "```json\n{\"purpose\": \"p\", \"blocks\": [{\"id\": 0, \"title\": \"t\", \"says\": \"s\", \"minor\": true}]}\n```";
        let description = parse(answer, 1).unwrap();

        assert_eq!(description.purpose, "p");
        assert!(description.blocks[0].minor);
    }

    #[test]
    fn refuses_an_answer_missing_blocks() {
        let answer = r#"{"purpose": "p", "blocks": []}"#;

        assert!(matches!(parse(answer, 2), Err(DescribeError::WrongCount { got: 0, want: 2 })));
    }

    #[test]
    fn refuses_an_answer_that_is_not_json() {
        assert!(matches!(parse("I cannot help.", 1), Err(DescribeError::BadAnswer(_))));
    }
}
