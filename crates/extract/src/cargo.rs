//! Driver for `cargo metadata`. Hides its types from the rest of the crate.

use std::collections::HashMap;
use std::path::Path;

use cargo_metadata::{DependencyKind, Metadata, MetadataCommand, NodeDep, PackageId};

const MANIFEST: &str = "Cargo.toml";
const UNNAMED: &str = "workspace";

pub(crate) struct Workspace {
    pub(crate) name: String,
    pub(crate) crates: Vec<Crate>,
}

pub(crate) struct Crate {
    pub(crate) name: String,

    /// Names of the workspace crates this one depends on.
    pub(crate) deps: Vec<String>,
}

pub(crate) fn load(repo: &Path) -> Result<Workspace, cargo_metadata::Error> {
    let metadata = MetadataCommand::new()
        .manifest_path(repo.join(MANIFEST))
        .exec()?;

    let name = metadata.workspace_root.file_name().unwrap_or(UNNAMED);

    Ok(Workspace {
        name: name.to_string(),
        crates: crates(&metadata),
    })
}

fn crates(metadata: &Metadata) -> Vec<Crate> {
    // Only members get a name here, which filters out third-party crates.
    let members: HashMap<&PackageId, String> = metadata
        .workspace_packages()
        .into_iter()
        .map(|package| (&package.id, package.name.to_string()))
        .collect();

    let Some(resolve) = &metadata.resolve else {
        return Vec::new();
    };

    let mut crates = Vec::new();

    for node in &resolve.nodes {
        let Some(name) = members.get(&node.id) else {
            continue;
        };

        let deps = node
            .deps
            .iter()
            .filter(|dep| is_normal(dep))
            .filter_map(|dep| members.get(&dep.pkg).cloned())
            .collect();

        crates.push(Crate {
            name: name.clone(),
            deps,
        });
    }

    crates
}

/// Dev and build dependencies are not architecture, and may form cycles.
fn is_normal(dep: &NodeDep) -> bool {
    dep.dep_kinds
        .iter()
        .any(|info| info.kind == DependencyKind::Normal)
}
