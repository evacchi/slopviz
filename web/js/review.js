// Puts a review's changes on the tree, so every level can show them.
//
//   review.changes: [{ id: "swim::node::…new().", lines: [{ start, end, kind }] }]
//
//   swim            diffCount 2      closed boxes and tree rows show
//   └── node        diffCount 2      that something below changed
//       ├── new()   diffCount 1, diff: [lines…]
//       └── run()   diffCount 1, diff: [lines…]

// Marks the changed nodes and their ancestors.
// Returns the changed nodes in tree order: the stops of a review.
export function markReview(root, nodes, review) {
  for (const node of nodes.values()) {
    node.diff = undefined;
    node.diffCount = 0;
  }

  for (const change of review.changes) {
    const node = nodes.get(change.id);

    if (node === undefined) {
      continue;
    }

    node.diff = change.lines;

    for (let above = node; above !== null; above = above.parent) {
      above.diffCount += 1;
    }
  }

  const stops = [];
  collect(root, stops);

  return stops;
}

function collect(node, stops) {
  if (node.diffCount === 0) {
    return;
  }

  if (node.diff !== undefined) {
    stops.push(node);
  }

  for (const child of node.children) {
    collect(child, stops);
  }
}

// e.g. "diff vs main · 3/12 · [ ] to step"
export function describeReview(review, stops, current) {
  if (review.base === null) {
    return "";
  }

  if (stops.length === 0) {
    return `diff vs ${review.base} · no changes`;
  }

  const position = current === -1 ? stops.length : `${current + 1}/${stops.length}`;

  return `diff vs ${review.base} · ${position} · [ ] to step`;
}
