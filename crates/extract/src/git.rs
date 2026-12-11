//! Driver for `git diff`. Turns its output into changed line ranges.
//!
//! ```text
//! +++ b/src/node.rs
//! @@ -10,2 +10,3 @@     ──►  Hunk { file: "src/node.rs", 10..=12, Modified }
//! @@ -40,0 +42,5 @@     ──►  Hunk { file: "src/node.rs", 42..=46, Added }
//! @@ -60,4 +65,0 @@     ──►  Hunk { file: "src/node.rs", 65..=65, Removed }
//! ```
//!
//! `git diff` skips files git does not track yet, so those are listed
//! separately and count as added from the first line to the last.

use std::path::Path;
use std::process::Command;
use std::{fs, io};

use serde::Serialize;

const FILE_PREFIX: &str = "+++ b/";
const HUNK_PREFIX: &str = "@@ ";
const NEW_SIDE: char = '+';
const OLD_SIDE: char = '-';
const COUNT_SEPARATOR: char = ',';

/// Lines a range covers when git leaves the count out, e.g. `+12`.
const DEFAULT_COUNT: u32 = 1;

/// A flag where a revision is expected would change what git does.
const FLAG_PREFIX: char = '-';

#[derive(Debug, thiserror::Error)]
pub enum GitError {
    #[error("not a revision: {0}")]
    BadRevision(String),

    #[error("cannot run git: {0}")]
    Spawn(io::Error),

    #[error("git failed: {0}")]
    Failed(String),
}

/// A run of changed lines, as they are in the working tree.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Hunk {
    /// Relative to the repo root.
    pub(crate) file: String,

    /// 1-based, inclusive. A removal sits on the line it followed.
    pub(crate) start: u32,
    pub(crate) end: u32,
    pub(crate) kind: ChangeKind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ChangeKind {
    Added,
    Modified,
    Removed,
}

/// What differs between `base` and the working tree.
pub(crate) fn changes(repo: &Path, base: &str) -> Result<Vec<Hunk>, GitError> {
    if base.is_empty() || base.starts_with(FLAG_PREFIX) {
        return Err(GitError::BadRevision(base.to_string()));
    }

    // No context lines: a hunk is then exactly the changed lines.
    let diff = git(repo, &["diff", "--unified=0", "--no-color", "--no-ext-diff", base, "--"])?;
    let untracked = git(repo, &["ls-files", "--others", "--exclude-standard"])?;

    let mut hunks = parse(&diff);

    for file in untracked.lines() {
        // Unreadable as text, e.g. an image: nothing to show.
        let Ok(text) = fs::read_to_string(repo.join(file)) else {
            continue;
        };

        hunks.extend(whole_file(file, &text));
    }

    Ok(hunks)
}

/// Runs git in `repo` and returns what it printed.
fn git(repo: &Path, args: &[&str]) -> Result<String, GitError> {
    let output = Command::new("git")
        .current_dir(repo)
        .args(args)
        .output()
        .map_err(GitError::Spawn)?;

    if !output.status.success() {
        let cause = String::from_utf8_lossy(&output.stderr);

        return Err(GitError::Failed(cause.trim().to_string()));
    }

    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

/// A new file is one added hunk. None when it is empty.
fn whole_file(file: &str, text: &str) -> Option<Hunk> {
    let end = u32::try_from(text.lines().count()).ok().filter(|&count| count > 0)?;

    Some(Hunk {
        file: file.to_string(),
        start: 1,
        end,
        kind: ChangeKind::Added,
    })
}

fn parse(diff: &str) -> Vec<Hunk> {
    let mut hunks = Vec::new();

    // None while inside a deleted file, whose new side is `/dev/null`.
    let mut file: Option<&str> = None;

    for line in diff.lines() {
        if line.starts_with("+++ ") {
            file = line.strip_prefix(FILE_PREFIX);
            continue;
        }

        let (Some(file), Some(header)) = (file, line.strip_prefix(HUNK_PREFIX)) else {
            continue;
        };

        if let Some(hunk) = parse_hunk(file, header) {
            hunks.push(hunk);
        }
    }

    hunks
}

/// Parses the `-10,2 +10,3 @@ fn name()` of a hunk header.
fn parse_hunk(file: &str, header: &str) -> Option<Hunk> {
    let mut ranges = header.split(' ');
    let (_, old_count) = parse_range(ranges.next()?, OLD_SIDE)?;
    let (start, count) = parse_range(ranges.next()?, NEW_SIDE)?;

    let kind = match (old_count, count) {
        (0, _) => ChangeKind::Added,
        (_, 0) => ChangeKind::Removed,
        _ => ChangeKind::Modified,
    };

    // A removal has no lines of its own; at the top of a file, `start` is 0.
    let start = start.max(1);
    let end = start + count.saturating_sub(1);

    Some(Hunk {
        file: file.to_string(),
        start,
        end,
        kind,
    })
}

/// `+10,3` is (10, 3); `+10` is (10, 1).
fn parse_range(range: &str, side: char) -> Option<(u32, u32)> {
    let range = range.strip_prefix(side)?;
    let (start, count) = match range.split_once(COUNT_SEPARATOR) {
        Some((start, count)) => (start, count.parse().ok()?),
        None => (range, DEFAULT_COUNT),
    };

    Some((start.parse().ok()?, count))
}

#[cfg(test)]
mod tests {
    use super::*;

    const DIFF: &str = "\
diff --git a/src/node.rs b/src/node.rs
index 1111111..2222222 100644
--- a/src/node.rs
+++ b/src/node.rs
@@ -10,2 +10,3 @@ fn new()
-old
-old
+new
+new
+new
@@ -40,0 +42,5 @@
+added
@@ -60,4 +65,0 @@ impl Node
-removed
@@ -80 +81 @@
-one
+line
diff --git a/src/gone.rs b/src/gone.rs
deleted file mode 100644
--- a/src/gone.rs
+++ /dev/null
@@ -1,3 +0,0 @@
-gone
";

    fn hunk(start: u32, end: u32, kind: ChangeKind) -> Hunk {
        Hunk {
            file: "src/node.rs".to_string(),
            start,
            end,
            kind,
        }
    }

    #[test]
    fn parses_each_kind_of_hunk() {
        assert_eq!(
            parse(DIFF),
            vec![
                hunk(10, 12, ChangeKind::Modified),
                hunk(42, 46, ChangeKind::Added),
                hunk(65, 65, ChangeKind::Removed),
                hunk(81, 81, ChangeKind::Modified),
            ]
        );
    }

    #[test]
    fn adds_every_line_of_a_new_file() {
        let found = whole_file("src/node.rs", "one\ntwo\nthree\n");

        assert_eq!(found, Some(hunk(1, 3, ChangeKind::Added)));
        assert_eq!(whole_file("src/node.rs", ""), None);
    }

    #[test]
    fn rejects_a_flag_as_revision() {
        let result = changes(Path::new("."), "--output=/tmp/x");

        assert!(matches!(result, Err(GitError::BadRevision(_))));
    }
}
