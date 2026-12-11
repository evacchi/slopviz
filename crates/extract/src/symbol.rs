//! Parser for the symbol strings rust-analyzer writes into a SCIP index.
//!
//! ```text
//! rust-analyzer cargo swim 0.3.2 node/impl#[SwimNode]new().
//! └─ scheme ──┘ └mgr┘ └krate┘ └ver┘ └mods┘└──── item ─────┘
//! ```

const SCHEME: &str = "rust-analyzer";
const MANAGER: &str = "cargo";
const FIELD_COUNT: usize = 5;
const MODULE_END: char = '/';

const IMPL_PREFIX: &str = "impl#[";
const IMPL_END: char = ']';
const TYPE_END: char = '#';
const ESCAPE: char = '`';

pub(crate) struct Path {
    pub(crate) krate: String,
    pub(crate) modules: Vec<String>,

    /// What remains after the modules, e.g. `impl#[SwimNode]new().`
    pub(crate) item: String,
}

pub(crate) fn parse(symbol: &str) -> Option<Path> {
    let fields: Vec<&str> = symbol.splitn(FIELD_COUNT, ' ').collect();

    let [SCHEME, MANAGER, krate, _version, descriptors] = fields[..] else {
        return None;
    };

    let (modules, item) = split_modules(descriptors);

    Some(Path {
        krate: krate.to_string(),
        modules,
        item: item.to_string(),
    })
}

/// Peels leading `name/` segments, e.g. `a/b/f().` -> (`[a, b]`, `f().`).
fn split_modules(descriptors: &str) -> (Vec<String>, &str) {
    let mut modules = Vec::new();
    let mut rest = descriptors;

    while let Some((head, tail)) = rest.split_once(MODULE_END) {
        // Anything else belongs to an escaped type name, not a module.
        if !head.chars().all(is_ident_char) {
            break;
        }

        modules.push(head.to_string());
        rest = tail;
    }

    (modules, rest)
}

fn is_ident_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

/// The type or trait an item belongs to, if any.
///
/// ```text
/// impl#[SwimNode]new().         -> SwimNode
/// impl#[`Vec<T>`][Clone]clone() -> Vec<T>
/// Handler#handle().             -> Handler
/// grid_config().                -> None
/// ```
pub(crate) fn owner(item: &str) -> Option<&str> {
    let Some(rest) = item.strip_prefix(IMPL_PREFIX) else {
        return item.split_once(TYPE_END).map(|(owner, _)| owner);
    };

    if let Some(escaped) = rest.strip_prefix(ESCAPE) {
        return escaped.split_once(ESCAPE).map(|(owner, _)| owner);
    }

    rest.split_once(IMPL_END).map(|(owner, _)| owner)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_method() {
        let path = parse("rust-analyzer cargo swim 0.3.2 node/impl#[SwimNode]new().").unwrap();

        assert_eq!(path.krate, "swim");
        assert_eq!(path.modules, ["node"]);
        assert_eq!(path.item, "impl#[SwimNode]new().");
        assert_eq!(owner(&path.item), Some("SwimNode"));
    }

    #[test]
    fn parses_root_function() {
        let path = parse("rust-analyzer cargo certs 0.3.2 der().").unwrap();

        assert!(path.modules.is_empty());
        assert_eq!(owner(&path.item), None);
    }

    #[test]
    fn keeps_escaped_type_out_of_modules() {
        let path = parse("rust-analyzer cargo a 1.0 m/impl#[`X<a/b>`][`From<T, E>`]from().").unwrap();

        assert_eq!(path.modules, ["m"]);
        assert_eq!(owner(&path.item), Some("X<a/b>"));
    }

    #[test]
    fn rejects_local_symbol() {
        assert!(parse("local 42").is_none());
    }
}
