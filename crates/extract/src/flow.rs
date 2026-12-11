//! Driver for `syn`. Reads the body of one function into a tree of blocks:
//! its control flow with the straight-line code folded away.
//!
//! ```text
//! let text = read(file)?;            Step   "let text = read(file)?;"  fails
//!                                    
//! // Index by label.                 Loop   "for item in found"
//! for item in found {                └─ Step "by_label.insert(…)"
//!     by_label.insert(…);
//! }
//!
//! let Some(x) = y else { return };   Guard  "let Some(x) = y"  returns
//! Ok(text)                           Step   "Ok(text)"         returns
//! ```
//!
//! Blocks keep source order and their lines, so a view can lay them out
//! like the code and mark the changed ones.

use proc_macro2::LineColumn;
use serde::Serialize;
use syn::spanned::Spanned;
use syn::visit::{self, Visit};
use syn::{Expr, Stmt};

/// Longer labels are cut: a block is a summary, not the code.
const MAX_LABEL: usize = 72;
const ELLIPSIS: char = '…';
const COMMENT: &str = "//";
const DOC_COMMENT: &str = "///";
const ELSE: &str = "else";
const CHAIN: char = '.';

#[derive(Debug, Serialize)]
pub struct Block {
    pub kind: BlockKind,

    /// The comment above the code if there is one, else the code's start.
    pub label: String,

    /// 1-based inclusive lines.
    pub start: u32,
    pub end: u32,

    /// How control may leave the enclosing code from here.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exit: Option<Exit>,

    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub children: Vec<Block>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum BlockKind {
    /// Statements that run one after the other.
    Step,
    Loop,

    /// An `if`, an `else`, or a `match`.
    Branch,

    /// One arm of a `match`.
    Arm,

    /// A check that leaves when it fails, e.g. `let … else { continue }`.
    Guard,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Exit {
    Return,
    Break,
    Continue,

    /// A `?` that may return the error.
    Fail,
}

/// The blocks of the function spanning exactly `lines` in `text`.
/// Empty when there is no such function, e.g. for a type.
pub(crate) fn outline(text: &str, lines: (u32, u32)) -> Result<Vec<Block>, syn::Error> {
    let file = syn::parse_file(text)?;
    let mut finder = Finder { lines, body: None };

    finder.visit_file(&file);

    let Some(body) = finder.body else {
        return Ok(Vec::new());
    };

    let reader = Reader {
        lines: text.lines().collect(),
    };

    Ok(reader.blocks(&body.stmts, Tail::Returns))
}

/// Finds the body of the function at the wanted lines.
struct Finder<'ast> {
    lines: (u32, u32),
    body: Option<&'ast syn::Block>,
}

impl<'ast> Finder<'ast> {
    fn check(&mut self, item: &impl Spanned, body: &'ast syn::Block) {
        if lines_of(item) == self.lines {
            self.body = Some(body);
        }
    }
}

impl<'ast> Visit<'ast> for Finder<'ast> {
    fn visit_item_fn(&mut self, node: &'ast syn::ItemFn) {
        self.check(node, &node.block);
        visit::visit_item_fn(self, node);
    }

    fn visit_impl_item_fn(&mut self, node: &'ast syn::ImplItemFn) {
        self.check(node, &node.block);
        visit::visit_impl_item_fn(self, node);
    }

    fn visit_trait_item_fn(&mut self, node: &'ast syn::TraitItemFn) {
        if let Some(body) = &node.default {
            self.check(node, body);
        }

        visit::visit_trait_item_fn(self, node);
    }
}

/// Whether the last expression of a body is the function's result.
#[derive(Clone, Copy)]
enum Tail {
    Returns,
    Stays,
}

/// Turns statements into blocks, with the source at hand for labels.
struct Reader<'a> {
    lines: Vec<&'a str>,
}

impl Reader<'_> {
    fn blocks(&self, stmts: &[Stmt], tail: Tail) -> Vec<Block> {
        let mut blocks: Vec<Block> = Vec::new();

        // Plain statements not yet in a block. A blank line ends the run:
        // it is how the author separated one thought from the next.
        let mut run: Vec<&Stmt> = Vec::new();

        for stmt in stmts {
            if matches!(stmt, Stmt::Item(_)) {
                continue;
            }

            let apart = run.last().is_some_and(|last| lines_of(stmt).0 > lines_of(last).1 + 1);
            let shaped = self.shaped(stmt);

            if apart || shaped.is_some() {
                blocks.extend(self.step(&run));
                run.clear();
            }

            match shaped {
                Some(shaped) => blocks.extend(shaped),
                None => run.push(stmt),
            }
        }

        blocks.extend(self.step(&run));

        if let (Tail::Returns, Some(Stmt::Expr(_, None)), Some(last)) =
            (tail, stmts.last(), blocks.last_mut())
        {
            last.exit.get_or_insert(Exit::Return);
        }

        blocks
    }

    /// The blocks of a statement that shapes control flow. None for a plain one.
    fn shaped(&self, stmt: &Stmt) -> Option<Vec<Block>> {
        let start = stmt.span().start();

        match stmt {
            Stmt::Local(local) => {
                let init = local.init.as_ref()?;

                if let Some((otherwise, diverge)) = &init.diverge {
                    let exit = exit_of(diverge).unwrap_or(Exit::Return);

                    return Some(vec![self.guard(stmt, start, otherwise.span().start(), exit)]);
                }

                self.construct(&init.expr, start)
            }

            Stmt::Expr(expr, _) => self.construct(expr, start),
            _ => None,
        }
    }

    /// `start` is where the label begins: a `let x = match …` keeps its `let`.
    fn construct(&self, expr: &Expr, start: LineColumn) -> Option<Vec<Block>> {
        match expr {
            Expr::ForLoop(node) => Some(vec![self.container(BlockKind::Loop, expr, start, &node.body)]),
            Expr::While(node) => Some(vec![self.container(BlockKind::Loop, expr, start, &node.body)]),
            Expr::Loop(node) => Some(vec![self.container(BlockKind::Loop, expr, start, &node.body)]),
            Expr::If(node) => Some(self.branches(node, start)),
            Expr::Match(node) => Some(vec![self.matching(node, start)]),
            Expr::Assign(node) => self.construct(&node.right, start),
            _ => None,
        }
    }

    fn container(&self, kind: BlockKind, item: &impl Spanned, start: LineColumn, body: &syn::Block) -> Block {
        let (_, end) = lines_of(item);

        Block {
            kind,
            label: self.between(start, body.brace_token.span.open().start()),
            start: line(start),
            end,
            exit: None,
            children: self.blocks(&body.stmts, Tail::Stays),
        }
    }

    /// An `if` chain, one block per branch:
    ///
    /// ```text
    /// if a { … } else if b { … } else { … }  ──►  "if a", "else if b", "else"
    /// ```
    fn branches(&self, node: &syn::ExprIf, start: LineColumn) -> Vec<Block> {
        let then = &node.then_branch;

        // `if done { return; }` is a check, not a fork.
        if let (None, [only]) = (&node.else_branch, &then.stmts[..])
            && let Some(exit) = stmt_exit(only)
        {
            return vec![self.guard(node, start, then.brace_token.span.open().start(), exit)];
        }

        let mut first = self.container(BlockKind::Branch, then, start, then);
        first.start = line(start);

        let mut blocks = vec![first];

        match node.else_branch.as_ref().map(|(token, other)| (token, &**other)) {
            Some((token, Expr::If(other))) => {
                blocks.extend(self.branches(other, token.span().start()));
            }

            Some((token, Expr::Block(other))) => {
                let mut last = self.container(BlockKind::Branch, &other.block, token.span().start(), &other.block);
                last.label = ELSE.to_string();

                blocks.push(last);
            }

            _ => {}
        }

        blocks
    }

    fn matching(&self, node: &syn::ExprMatch, start: LineColumn) -> Block {
        let (_, end) = lines_of(node);

        Block {
            kind: BlockKind::Branch,
            label: self.between(start, node.brace_token.span.open().start()),
            start: line(start),
            end,
            exit: None,
            children: node.arms.iter().map(|arm| self.arm(arm)).collect(),
        }
    }

    fn arm(&self, arm: &syn::Arm) -> Block {
        let (start, end) = lines_of(arm);
        let children = match &*arm.body {
            Expr::Block(body) => self.blocks(&body.block.stmts, Tail::Stays),
            body => self.construct(body, body.span().start()).unwrap_or_default(),
        };

        Block {
            kind: BlockKind::Arm,
            label: self.between(arm.span().start(), arm.fat_arrow_token.span().start()),
            start,
            end,
            // An arm with blocks leaves it to them to say how they exit.
            exit: match children.is_empty() {
                true => exit_of(&arm.body).or_else(|| expr_fails(&arm.body).then_some(Exit::Fail)),
                false => None,
            },
            children,
        }
    }

    /// The label of a guard stops at `label_end`, before what leaves.
    fn guard(&self, item: &impl Spanned, start: LineColumn, label_end: LineColumn, exit: Exit) -> Block {
        let (_, end) = lines_of(item);

        Block {
            kind: BlockKind::Guard,
            label: self.between(start, label_end),
            start: line(start),
            end,
            exit: Some(exit),
            children: Vec::new(),
        }
    }

    /// One block for a run of plain statements. None for an empty run.
    fn step(&self, run: &[&Stmt]) -> Option<Block> {
        let (first, last) = (run.first()?, run.last()?);
        let (start, _) = lines_of(first);
        let (_, end) = lines_of(last);

        let exit = run
            .iter()
            .find_map(|stmt| stmt_exit(stmt))
            .or_else(|| run.iter().any(|stmt| stmt_fails(stmt)).then_some(Exit::Fail));

        Some(Block {
            kind: BlockKind::Step,
            label: self
                .comment_above(start)
                .unwrap_or_else(|| self.between(first.span().start(), first.span().end())),
            start,
            end,
            exit,
            children: Vec::new(),
        })
    }

    /// The `//` comment right above `line`, without its marker.
    fn comment_above(&self, line: u32) -> Option<String> {
        let above = self.lines.get(usize::try_from(line).ok()?.checked_sub(2)?)?.trim();

        if above.starts_with(DOC_COMMENT) {
            return None;
        }

        Some(shorten(above.strip_prefix(COMMENT)?.trim()))
    }

    /// The source from `start` up to `end`, on one line:
    ///
    /// ```text
    /// graph
    ///     .nodes      ──►  graph.nodes.iter()
    ///     .iter()
    /// ```
    fn between(&self, start: LineColumn, end: LineColumn) -> String {
        let mut text = String::new();

        for number in start.line..=end.line {
            let Some(source) = self.lines.get(number - 1) else {
                break;
            };

            let from = if number == start.line { start.column } else { 0 };
            let to = if number == end.line { end.column } else { usize::MAX };
            let part: String = source.chars().take(to).skip(from).collect();

            let part = part.trim();

            // A method chain continues the word before it.
            if !part.starts_with(CHAIN) && !text.is_empty() {
                text.push(' ');
            }

            text.push_str(part);
        }

        shorten(text.trim())
    }
}

fn shorten(label: &str) -> String {
    if label.chars().count() <= MAX_LABEL {
        return label.to_string();
    }

    let mut short: String = label.chars().take(MAX_LABEL - 1).collect();
    short.push(ELLIPSIS);

    short
}

fn lines_of(item: &impl Spanned) -> (u32, u32) {
    let span = item.span();

    (line(span.start()), line(span.end()))
}

fn line(position: LineColumn) -> u32 {
    u32::try_from(position.line).unwrap_or(u32::MAX)
}

fn stmt_exit(stmt: &Stmt) -> Option<Exit> {
    match stmt {
        Stmt::Expr(expr, _) => exit_of(expr),
        _ => None,
    }
}

/// How `expr` leaves, when leaving is all it does.
fn exit_of(expr: &Expr) -> Option<Exit> {
    match expr {
        Expr::Return(_) => Some(Exit::Return),
        Expr::Break(_) => Some(Exit::Break),
        Expr::Continue(_) => Some(Exit::Continue),

        // `else { continue; }`
        Expr::Block(body) => match &body.block.stmts[..] {
            [only] => stmt_exit(only),
            _ => None,
        },

        _ => None,
    }
}

/// Whether a `?` in the statement may return from the function.
fn stmt_fails(stmt: &Stmt) -> bool {
    let mut finder = TryFinder { found: false };

    finder.visit_stmt(stmt);

    finder.found
}

fn expr_fails(expr: &Expr) -> bool {
    let mut finder = TryFinder { found: false };

    finder.visit_expr(expr);

    finder.found
}

struct TryFinder {
    found: bool,
}

impl<'ast> Visit<'ast> for TryFinder {
    fn visit_expr_try(&mut self, _: &'ast syn::ExprTry) {
        self.found = true;
    }

    // A `?` in a closure or an async block leaves that, not the function.
    fn visit_expr_closure(&mut self, _: &'ast syn::ExprClosure) {}

    fn visit_expr_async(&mut self, _: &'ast syn::ExprAsync) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    const SOURCE: &str = "\
fn refresh(file: &str) -> Result<Vec<u32>, Error> {
    let text = read(file)?;
    let found = parse(&text)?;

    // Index the items by label.
    for item in found {
        by_label.insert(item.label, item);
    }

    let mut moved = Vec::new();

    for node in nodes {
        let Some(span) = node.span.as_mut() else {
            continue;
        };

        if span.start == 0 {
            continue;
        }

        match node.kind {
            Kind::A => moved.push(1),
            Kind::B if span.end > 3 => {
                return Err(Error::Bad);
            }
            _ => {}
        }

        if a {
            one();
        } else if b {
            two();
        } else {
            three();
        }
    }

    Ok(moved)
}
";

    fn summary(blocks: &[Block], depth: usize, out: &mut Vec<String>) {
        for block in blocks {
            let exit = block.exit.map(|exit| format!(" {exit:?}")).unwrap_or_default();

            out.push(format!(
                "{}{:?} {}-{} {}{exit}",
                "  ".repeat(depth),
                block.kind,
                block.start,
                block.end,
                block.label,
            ));
            summary(&block.children, depth + 1, out);
        }
    }

    #[test]
    fn reads_control_flow_into_blocks() {
        let blocks = outline(SOURCE, (1, 39)).unwrap();
        let mut found = Vec::new();
        summary(&blocks, 0, &mut found);

        assert_eq!(
            found,
            [
                "Step 2-3 let text = read(file)?; Fail",
                "Loop 6-8 for item in found",
                "  Step 7-7 by_label.insert(item.label, item);",
                "Step 10-10 let mut moved = Vec::new();",
                "Loop 12-36 for node in nodes",
                "  Guard 13-15 let Some(span) = node.span.as_mut() Continue",
                "  Guard 17-19 if span.start == 0 Continue",
                "  Branch 21-27 match node.kind",
                "    Arm 22-22 Kind::A",
                "    Arm 23-25 Kind::B if span.end > 3",
                "      Step 24-24 return Err(Error::Bad); Return",
                "    Arm 26-26 _",
                "  Branch 29-31 if a",
                "    Step 30-30 one();",
                "  Branch 31-33 else if b",
                "    Step 32-32 two();",
                "  Branch 33-35 else",
                "    Step 34-34 three();",
                "Step 38-38 Ok(moved) Return",
            ]
        );
    }

    #[test]
    fn labels_a_step_with_the_comment_above() {
        let source = "fn f() {\n    // Say hello.\n    hello();\n}\n";
        let blocks = outline(source, (1, 4)).unwrap();

        assert_eq!(blocks[0].label, "Say hello.");
    }

    #[test]
    fn labels_a_step_with_its_first_statement_on_one_line() {
        let source = "fn f() {\n    graph\n        .nodes\n        .iter();\n    more();\n}\n";
        let blocks = outline(source, (1, 6)).unwrap();

        assert_eq!(blocks[0].label, "graph.nodes.iter();");
    }

    #[test]
    fn finds_nothing_at_other_lines() {
        assert!(outline(SOURCE, (2, 3)).unwrap().is_empty());
    }
}
