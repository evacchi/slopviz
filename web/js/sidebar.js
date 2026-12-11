// The tree view. Lists the same nodes as the diagram, built lazily:
// a branch gets its rows the first time it is expanded.
//
//   ▾ grid
//     ▾ swim
//       ▸ node
//       ▸ crypto

const KIND_ORDER = ["workspace", "crate", "module", "file", "type", "function"];

// `onPick(node)` runs when the user clicks a row.
export function createSidebar(element, root, onPick) {
  const items = new Map();
  let selected = null;

  function createItem(node) {
    const item = document.createElement("li");
    const row = document.createElement("div");
    const caret = document.createElement("span");
    const name = document.createElement("span");
    const list = document.createElement("ul");

    row.className = `row ${node.kind}`;
    caret.className = "caret";
    name.className = "name";
    name.textContent = node.name;
    row.title = node.id;

    if (node.children.length === 0) {
      item.classList.add("leaf");
    }

    caret.addEventListener("click", (event) => {
      event.stopPropagation();
      toggle(node);
    });
    row.addEventListener("click", () => {
      expand(node);
      onPick(node);
    });

    row.append(caret, name);

    if (node.diffCount > 0) {
      row.append(createBadge(node));
    }

    item.append(row, list);
    items.set(node, { item, row, list, filled: false });

    return item;
  }

  function expand(node) {
    const entry = items.get(node);

    if (!entry.filled) {
      entry.list.append(...sorted(node.children).map(createItem));
      entry.filled = true;
    }

    entry.item.classList.add("expanded");
  }

  function toggle(node) {
    if (items.get(node).item.classList.contains("expanded")) {
      items.get(node).item.classList.remove("expanded");
      return;
    }

    expand(node);
  }

  // Expands every ancestor, so the node's row exists.
  function reveal(node) {
    if (node.parent === null) {
      return;
    }

    reveal(node.parent);
    expand(node.parent);
  }

  function select(node) {
    reveal(node);
    selected?.classList.remove("selected");
    selected = items.get(node).row;
    selected.classList.add("selected");
    selected.scrollIntoView({ block: "nearest" });
  }

  const list = document.createElement("ul");
  list.append(createItem(root));
  element.append(list);
  expand(root);

  return { select };
}

// How many nodes changed at or below `node`, in a review.
function createBadge(node) {
  const badge = document.createElement("span");

  badge.className = "badge";
  badge.textContent = node.diffCount;

  return badge;
}

// Containers first, then by name.
function sorted(nodes) {
  return [...nodes].sort(
    (a, b) =>
      KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
      a.name.localeCompare(b.name),
  );
}
