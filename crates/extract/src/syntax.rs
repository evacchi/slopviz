//! Driver for `syn`. Finds the functions and types of one file in
//! milliseconds, to follow edits without waiting for a full index.
//!
//! ```text
//! struct SwimNode;                ──►   Found { label: "SwimNode", 1..=1 }
//! impl SwimNode { fn new() {} }   ──►   Found { label: "SwimNode::new", 2..=2 }
//! ```

use quote::ToTokens;
use syn::spanned::Spanned;
use syn::visit::{self, Visit};

pub(crate) struct Found {
    /// Same form as a node's name, e.g. `SwimNode::new` or `SwimNode`.
    pub(crate) label: String,

    /// 1-based inclusive lines, attributes and doc comments included.
    pub(crate) start: u32,
    pub(crate) end: u32,
}

/// Lists the functions and types in `text`, in source order.
/// Modules named in `skip` are not searched.
pub(crate) fn items(text: &str, skip: &[&str]) -> Result<Vec<Found>, syn::Error> {
    let file = syn::parse_file(text)?;
    let mut finder = Finder {
        skip,
        owners: Vec::new(),
        found: Vec::new(),
    };

    finder.visit_file(&file);

    Ok(finder.found)
}

struct Finder<'a> {
    skip: &'a [&'a str],

    /// Enclosing impls and traits, innermost last.
    owners: Vec<String>,
    found: Vec<Found>,
}

impl Finder<'_> {
    fn add(&mut self, name: &syn::Ident, item: &impl Spanned) {
        let label = match self.owners.last() {
            Some(owner) => format!("{owner}::{name}"),
            None => name.to_string(),
        };

        self.push(label, item);
    }

    /// A type is known by its bare name, wherever it is written.
    fn add_type(&mut self, name: &syn::Ident, item: &impl Spanned) {
        self.push(name.to_string(), item);
    }

    fn push(&mut self, label: String, item: &impl Spanned) {
        let span = item.span();

        self.found.push(Found {
            label,
            start: line(span.start()),
            end: line(span.end()),
        });
    }
}

fn line(position: proc_macro2::LineColumn) -> u32 {
    u32::try_from(position.line).unwrap_or(u32::MAX)
}

impl<'ast> Visit<'ast> for Finder<'_> {
    fn visit_item_mod(&mut self, node: &'ast syn::ItemMod) {
        if self.skip.contains(&node.ident.to_string().as_str()) {
            return;
        }

        visit::visit_item_mod(self, node);
    }

    fn visit_item_impl(&mut self, node: &'ast syn::ItemImpl) {
        self.owners.push(node.self_ty.to_token_stream().to_string());
        visit::visit_item_impl(self, node);
        self.owners.pop();
    }

    fn visit_item_struct(&mut self, node: &'ast syn::ItemStruct) {
        self.add_type(&node.ident, node);
    }

    fn visit_item_enum(&mut self, node: &'ast syn::ItemEnum) {
        self.add_type(&node.ident, node);
    }

    fn visit_item_union(&mut self, node: &'ast syn::ItemUnion) {
        self.add_type(&node.ident, node);
    }

    fn visit_item_type(&mut self, node: &'ast syn::ItemType) {
        self.add_type(&node.ident, node);
    }

    fn visit_item_trait(&mut self, node: &'ast syn::ItemTrait) {
        self.add_type(&node.ident, node);
        self.owners.push(node.ident.to_string());
        visit::visit_item_trait(self, node);
        self.owners.pop();
    }

    fn visit_item_fn(&mut self, node: &'ast syn::ItemFn) {
        self.add(&node.sig.ident, node);
        visit::visit_item_fn(self, node);
    }

    fn visit_impl_item_fn(&mut self, node: &'ast syn::ImplItemFn) {
        self.add(&node.sig.ident, node);
        visit::visit_impl_item_fn(self, node);
    }

    fn visit_trait_item_fn(&mut self, node: &'ast syn::TraitItemFn) {
        self.add(&node.sig.ident, node);
        visit::visit_trait_item_fn(self, node);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SOURCE: &str = "\
fn free() {}

struct Node;

impl Node {
    /// Docs count as part of the function.
    fn new() -> Self {
        Node
    }
}

trait Greet {
    fn hello(&self);
}

mod tests {
    fn ignored() {}
}
";

    #[test]
    fn finds_items_with_owner_and_lines() {
        let found = items(SOURCE, &["tests"]).unwrap();
        let summary: Vec<(&str, u32, u32)> = found
            .iter()
            .map(|f| (f.label.as_str(), f.start, f.end))
            .collect();

        assert_eq!(
            summary,
            [
                ("free", 1, 1),
                ("Node", 3, 3),
                ("Node::new", 6, 9),
                ("Greet", 12, 14),
                ("Greet::hello", 13, 13),
            ]
        );
    }

    #[test]
    fn rejects_broken_source() {
        assert!(items("fn (", &[]).is_err());
    }
}
