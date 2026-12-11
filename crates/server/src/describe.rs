//! Describes a piece of code in words, for a reviewer who wants to know
//! what happens without reading it.
//!
//! ```text
//! numbered source ──► prompt ──► model ──► JSON ──► Description
//!
//! 74: fn main() {              { "purpose": "Routes a command-line request.",
//! 75:     match action {         "steps": [
//! 76:         Serve => …           { "says": "serve: run the server.",
//! 91:         Focus => …             "lines": [[76, 89]] },
//! 97:         Hook => …            { "says": "focus, touch: send it on.",
//! …                                  "lines": [[91, 95]] } ] }
//! ```
//!
//! The model chooses what to group and what to skip: a step per syntax
//! node would only paraphrase the code. Its steps are tied back to the
//! code by line ranges, which are checked against the code's own lines.

use std::fmt::Write;

use serde::{Deserialize, Serialize};

use crate::events::Lines;
use crate::model::{Model, ModelError};

const INSTRUCTIONS: &str = "\
Explain this Rust code to a reviewer who wants to know what happens without reading it.
`purpose`: one sentence, under 20 words, on what it is for.
`steps`: 2 to 5 steps, in the order things happen. Fewer is better: group related code into one step and leave out bookkeeping. \
Cases that do the same kind of thing are one step that names them; never one step per case.
Each step has `says` and `lines`.
`says`: under 15 words, starting with a verb. Say what happens, not how: no parameters, no types, no data structures.
`lines`: the line ranges the step covers as [[first, last], ...], using the line numbers shown.
Use plain words. Use a name from the code only when a user would type or see it, such as a command name.";

const REPLY_FORMAT: &str = r#"Reply with JSON only, no fence: {"purpose": "...", "steps": [{"says": "...", "lines": [[1, 2]]}]}"#;

/// Room for the answer: a purpose and a handful of sentences.
const ANSWER_TOKENS: u32 = 700;

/// Room to think first: the model's reasoning counts against the same
/// limit, and an answer that runs out of it comes back empty.
const REASONING_TOKENS: u32 = 4000;

/// How much of a bad answer an error quotes.
const QUOTED_CHARS: usize = 200;

#[derive(Debug, thiserror::Error)]
pub(crate) enum DescribeError {
    #[error(transparent)]
    Model(#[from] ModelError),

    #[error("model answer is not the JSON asked for: {0}")]
    BadAnswer(String),

    #[error("model gave no steps")]
    NoSteps,
}

/// What a piece of code does, in words.
#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct Description {
    purpose: String,
    steps: Vec<Step>,
}

#[derive(Debug, PartialEq, Serialize)]
struct Step {
    says: String,

    /// Where in the file this happens. Empty when the model named no
    /// lines inside the code.
    lines: Vec<Lines>,
}

/// The answer as the model writes it, before its lines are checked.
#[derive(Deserialize)]
struct Answer {
    purpose: String,
    steps: Vec<AnswerStep>,
}

#[derive(Deserialize)]
struct AnswerStep {
    says: String,

    #[serde(default)]
    lines: Vec<(u32, u32)>,
}

/// Asks the model to describe `source`, whose first line in its file is
/// `first_line`. Blocks for a while.
pub(crate) fn describe(model: &Model, source: &str, first_line: u32) -> Result<Description, DescribeError> {
    let (numbered, last_line) = numbered(source, first_line);
    let prompt = format!("{INSTRUCTIONS}\n\n{numbered}\n{REPLY_FORMAT}");
    let answer = model.ask(&prompt, REASONING_TOKENS + ANSWER_TOKENS)?;

    parse(&answer, Lines {
        start: first_line,
        end: last_line,
    })
}

/// Prefixes each line with its number in the file, so the model can
/// say where a step happens. Also returns the last line's number.
fn numbered(source: &str, first_line: u32) -> (String, u32) {
    let mut text = String::new();
    let mut last = first_line;

    for (line, number) in source.lines().zip(first_line..) {
        // Writing to a String cannot fail.
        let _ = writeln!(text, "{number}: {line}");
        last = number;
    }

    (text, last)
}

/// Reads the answer, tolerating text or a code fence around the JSON,
/// and keeps only the lines inside `span`.
fn parse(answer: &str, span: Lines) -> Result<Description, DescribeError> {
    let bad = || DescribeError::BadAnswer(answer.chars().take(QUOTED_CHARS).collect());

    let start = answer.find('{').ok_or_else(bad)?;
    let end = answer.rfind('}').ok_or_else(bad)?;
    let answer: Answer = serde_json::from_str(&answer[start..=end]).map_err(|_| bad())?;

    if answer.steps.is_empty() {
        return Err(DescribeError::NoSteps);
    }

    let steps = answer
        .steps
        .into_iter()
        .map(|step| Step {
            says: step.says,
            lines: step.lines.into_iter().filter_map(|range| clip(range, span)).collect(),
        })
        .collect();

    Ok(Description {
        purpose: answer.purpose,
        steps,
    })
}

/// The part of a range the model named that lies inside the code.
///
/// e.g. 70..=80 in code spanning 74..=98 is 74..=80; 10..=20 is nothing.
fn clip((first, last): (u32, u32), span: Lines) -> Option<Lines> {
    let start = first.max(span.start);
    let end = last.min(span.end);

    (start <= end).then_some(Lines { start, end })
}

#[cfg(test)]
mod tests {
    use super::*;

    const SPAN: Lines = Lines { start: 74, end: 98 };

    #[test]
    fn numbers_lines_from_the_first() {
        assert_eq!(numbered("a\nb\n", 7), ("7: a\n8: b\n".to_string(), 8));
    }

    #[test]
    fn reads_an_answer_wrapped_in_a_fence() {
        let answer = "```json\n{\"purpose\": \"p\", \"steps\": [{\"says\": \"s\", \"lines\": [[76, 89], [91, 95]]}]}\n```";
        let description = parse(answer, SPAN).unwrap();

        assert_eq!(description.purpose, "p");
        assert_eq!(description.steps[0].lines.len(), 2);
        assert_eq!(description.steps[0].lines[1].end, 95);
    }

    #[test]
    fn keeps_only_lines_inside_the_code() {
        let answer = r#"{"purpose": "p", "steps": [{"says": "s", "lines": [[70, 80], [10, 20], [99, 120]]}]}"#;
        let description = parse(answer, SPAN).unwrap();
        let lines = &description.steps[0].lines;

        assert_eq!(lines.len(), 1);
        assert_eq!((lines[0].start, lines[0].end), (74, 80));
    }

    #[test]
    fn refuses_an_answer_without_steps() {
        let answer = r#"{"purpose": "p", "steps": []}"#;

        assert!(matches!(parse(answer, SPAN), Err(DescribeError::NoSteps)));
    }

    #[test]
    fn refuses_an_answer_that_is_not_json() {
        assert!(matches!(parse("I cannot help.", SPAN), Err(DescribeError::BadAnswer(_))));
    }
}
