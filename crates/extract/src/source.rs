//! Driver for the repo's source files. The only place that reads them.

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::{fs, io};

use crate::graph::Span;

/// Measures spans, reading each file once.
pub(crate) struct Sources {
    repo: PathBuf,

    /// File -> width of each line, in chars.
    widths: HashMap<String, Vec<u32>>,
}

impl Sources {
    pub(crate) fn new(repo: &Path) -> Self {
        Self {
            repo: repo.to_path_buf(),
            widths: HashMap::new(),
        }
    }

    /// Width of the widest line in `span`. Zero when the file is unreadable.
    pub(crate) fn cols(&mut self, span: &Span) -> u32 {
        let widths = self
            .widths
            .entry(span.file.clone())
            .or_insert_with(|| line_widths(&self.repo, &span.file));

        line_range(widths, span).iter().copied().max().unwrap_or(0)
    }
}

fn line_widths(repo: &Path, file: &str) -> Vec<u32> {
    let Ok(text) = read_file(repo, file) else {
        return Vec::new();
    };

    widths(&text)
}

fn widths(text: &str) -> Vec<u32> {
    text.lines()
        .map(|line| u32::try_from(line.chars().count()).unwrap_or(u32::MAX))
        .collect()
}

/// Width of the widest line of `span` within `text`.
pub(crate) fn cols_in(text: &str, span: &Span) -> u32 {
    line_range(&widths(text), span).iter().copied().max().unwrap_or(0)
}

/// The text of `span`, without the trailing newline.
pub(crate) fn read(repo: &Path, span: &Span) -> io::Result<String> {
    let text = read_file(repo, &span.file)?;
    let lines: Vec<&str> = text.lines().collect();

    Ok(line_range(&lines, span).join("\n"))
}

/// Slices 1-based inclusive lines, clamped to what exists.
fn line_range<'a, T>(lines: &'a [T], span: &Span) -> &'a [T] {
    let end = (span.end as usize).min(lines.len());
    let start = (span.start as usize).saturating_sub(1).min(end);

    &lines[start..end]
}

pub(crate) fn read_file(repo: &Path, file: &str) -> io::Result<String> {
    // Refuse `..` and absolute paths: the file must stay inside the repo.
    let inside = Path::new(file)
        .components()
        .all(|component| matches!(component, Component::Normal(_)));

    if !inside {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "path leaves the repo",
        ));
    }

    fs::read_to_string(repo.join(file))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn span(file: &str, start: u32, end: u32) -> Span {
        Span {
            file: file.to_string(),
            start,
            end,
            cols: 0,
        }
    }

    #[test]
    fn slices_inclusive_lines() {
        let lines = ["a", "b", "c", "d"];

        assert_eq!(line_range(&lines, &span("f", 2, 3)), ["b", "c"]);
    }

    #[test]
    fn clamps_past_the_end() {
        let lines = ["a", "b"];

        assert_eq!(line_range(&lines, &span("f", 2, 9)), ["b"]);
        assert!(line_range(&lines, &span("f", 5, 9)).is_empty());
    }

    #[test]
    fn refuses_to_leave_the_repo() {
        let repo = Path::new(env!("CARGO_MANIFEST_DIR"));

        assert!(read(repo, &span("../Cargo.toml", 1, 1)).is_err());
        assert!(read(repo, &span("/etc/hosts", 1, 1)).is_err());
        assert!(read(repo, &span("Cargo.toml", 1, 1)).is_ok());
    }
}
