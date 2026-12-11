// Puts a review's changes on the tree, so every level can show them,
// and lists the stops to step through.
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

// The places [ and ] step through: a tour's stops, else the changes.
//
//   { node, lines: { start, end } | null, say: "caption" }
export function listStops(nodes, changed, tour) {
  if (tour === null) {
    return changed.map((node) => ({ node, lines: node.diff[0] ?? null, say: "" }));
  }

  return tour.stops
    .filter((stop) => nodes.has(stop.id))
    .map((stop) => ({ node: nodes.get(stop.id), lines: stop.lines, say: stop.say }));
}

// e.g. "diff vs main · 3/12 · [ ] step · space play"
export function describeStops({ review, tour, total, position, playing }) {
  const label = tour?.title ?? (review.base === null ? "" : `diff vs ${review.base}`);

  if (label === "") {
    return "";
  }

  if (total === 0) {
    return `${label} · no changes`;
  }

  const place = position === -1 ? total : `${position + 1}/${total}`;
  const keys = playing ? "space pause" : "[ ] step · space play";

  return `${label} · ${place} · ${keys}`;
}
