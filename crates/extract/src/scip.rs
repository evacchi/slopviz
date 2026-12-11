//! Driver for the SCIP index. Runs rust-analyzer and decodes its output,
//! so the rest of the crate sees items and references, not protobuf.
//!
//! ```text
//! rust-analyzer scip ──► index.scip ──► Index { items, references }
//! ```

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;
use std::process::Command;

use protobuf::Message;
use scip::types::symbol_information::Kind;
use scip::types::{Document, Index as RawIndex, Occurrence, SymbolRole};

use crate::Error;
use crate::graph::Span;

const ANALYZER: &str = "rust-analyzer";
const FUNCTION_KINDS: [Kind; 3] = [Kind::Function, Kind::Method, Kind::StaticMethod];
const TYPE_KINDS: [Kind; 5] = [
    Kind::Struct,
    Kind::Enum,
    Kind::Union,
    Kind::Trait,
    Kind::TypeAlias,
];

pub(crate) struct Index {
    /// Functions and types.
    pub(crate) items: Vec<Item>,
    /// In source order.
    pub(crate) references: Vec<Reference>,
}

pub(crate) struct Item {
    pub(crate) symbol: String,
    pub(crate) kind: ItemKind,

    /// Bare name, e.g. `new`.
    pub(crate) name: String,
    pub(crate) span: Span,
}

#[derive(Clone, Copy)]
pub(crate) enum ItemKind {
    Function,

    /// A struct, enum, union, trait or type alias.
    Type,
}

/// A mention of `callee` inside the body of `caller`.
pub(crate) struct Reference {
    pub(crate) caller: String,
    pub(crate) callee: String,

    /// 1-based line, then 0-based columns of the name, end exclusive.
    pub(crate) line: u32,
    pub(crate) start: u32,
    pub(crate) end: u32,
}

/// Indexes `repo` into `out`.
pub(crate) fn generate(repo: &Path, out: &Path) -> Result<(), Error> {
    // Run inside the repo, so rustup honors its pinned toolchain.
    let status = Command::new(ANALYZER)
        .current_dir(repo)
        .args(["scip", "."])
        .arg("--output")
        .arg(out)
        .status()
        .map_err(Error::AnalyzerSpawn)?;

    if !status.success() {
        return Err(Error::AnalyzerFailed(status));
    }

    Ok(())
}

pub(crate) fn load(path: &Path) -> Result<Index, Error> {
    let bytes = fs::read(path).map_err(Error::IndexRead)?;
    let raw = RawIndex::parse_from_bytes(&bytes).map_err(Error::IndexParse)?;

    let items = items(&raw.documents);
    let known: HashSet<&str> = items.iter().map(|item| item.symbol.as_str()).collect();

    let mut references = Vec::new();

    for document in &raw.documents {
        collect_references(document, &known, &mut references);
    }

    Ok(Index {
        references,
        items,
    })
}

fn items(documents: &[Document]) -> Vec<Item> {
    let known = item_names(documents);

    // A file compiled into several targets defines its symbols repeatedly.
    let mut seen = HashSet::new();
    let mut items = Vec::new();

    for document in documents {
        for occurrence in &document.occurrences {
            if !is_definition(occurrence) {
                continue;
            }

            let Some(&(name, kind)) = known.get(occurrence.symbol.as_str()) else {
                continue;
            };

            let Some(span) = body_span(document, occurrence) else {
                continue;
            };

            if !seen.insert(occurrence.symbol.as_str()) {
                continue;
            }

            items.push(Item {
                symbol: occurrence.symbol.clone(),
                kind,
                name: name.to_string(),
                span,
            });
        }
    }

    items
}

/// Symbol -> bare name and kind, for every function and type.
fn item_names(documents: &[Document]) -> HashMap<&str, (&str, ItemKind)> {
    documents
        .iter()
        .flat_map(|document| &document.symbols)
        .filter_map(|info| {
            let kind = item_kind(info.kind.enum_value().ok()?)?;

            Some((info.symbol.as_str(), (info.display_name.as_str(), kind)))
        })
        .collect()
}

/// None for what is not a node: fields, constants, modules, …
fn item_kind(kind: Kind) -> Option<ItemKind> {
    if FUNCTION_KINDS.contains(&kind) {
        return Some(ItemKind::Function);
    }

    TYPE_KINDS.contains(&kind).then_some(ItemKind::Type)
}

fn collect_references(document: &Document, known: &HashSet<&str>, references: &mut Vec<Reference>) {
    let bodies: Vec<(Span, &str)> = document
        .occurrences
        .iter()
        .filter(|occurrence| is_definition(occurrence))
        .filter(|occurrence| known.contains(occurrence.symbol.as_str()))
        .filter_map(|occurrence| Some((body_span(document, occurrence)?, occurrence.symbol.as_str())))
        .collect();

    for occurrence in &document.occurrences {
        if is_definition(occurrence) || !known.contains(occurrence.symbol.as_str()) {
            continue;
        }

        // A name sits on one line; anything else is not a jump target.
        let [line, start, end] = occurrence.range[..] else {
            continue;
        };

        let (Ok(line), Ok(start), Ok(end)) =
            (u32::try_from(line), u32::try_from(start), u32::try_from(end))
        else {
            continue;
        };

        let line = line + 1;

        let Some(caller) = enclosing(&bodies, line) else {
            continue;
        };

        if caller == occurrence.symbol {
            continue;
        }

        references.push(Reference {
            caller: caller.to_string(),
            callee: occurrence.symbol.clone(),
            line,
            start,
            end,
        });
    }
}

/// The innermost body containing `line`: nested items start later.
fn enclosing<'a>(bodies: &[(Span, &'a str)], line: u32) -> Option<&'a str> {
    bodies
        .iter()
        .filter(|(span, _)| span.start <= line && line <= span.end)
        .max_by_key(|(span, _)| span.start)
        .map(|(_, symbol)| *symbol)
}

fn is_definition(occurrence: &Occurrence) -> bool {
    occurrence.symbol_roles & SymbolRole::Definition as i32 != 0
}

/// Span of the whole item. Falls back to the name when the body is unknown.
fn body_span(document: &Document, occurrence: &Occurrence) -> Option<Span> {
    let (start, end) = lines(&occurrence.enclosing_range).or_else(|| lines(&occurrence.range))?;

    Some(Span {
        file: document.relative_path.clone(),
        start,
        end,

        // Unknown to the index; measured from the source later.
        cols: 0,
    })
}

/// Decodes a SCIP range into 1-based inclusive lines.
///
/// ```text
/// [line, startChar, endChar]             single line
/// [startLine, startChar, endLine, endChar]
/// ```
fn lines(range: &[i32]) -> Option<(u32, u32)> {
    let (start, end) = match *range {
        [line, _, _] => (line, line),
        [start, _, end, _] => (start, end),
        _ => return None,
    };

    Some((u32::try_from(start).ok()? + 1, u32::try_from(end).ok()? + 1))
}
