// Turns the flat graph into a tree, and lifts every edge to the level
// where its two ends become siblings.
//
//   a::f ──► b::g        drawn inside the workspace as   a ──► b
//   a::f ──► a::h        drawn inside a             as   f ──► h

export function buildTree(graph) {
  const nodes = new Map();

  for (const node of graph.nodes) {
    nodes.set(node.id, { ...node, children: [], edges: [], parent: null });
  }

  let root = null;

  for (const raw of graph.nodes) {
    const node = nodes.get(raw.id);

    if (raw.parent === null) {
      root = node;
      continue;
    }

    node.parent = nodes.get(raw.parent);
    node.parent.children.push(node);
  }

  setDepth(root, 0);
  liftEdges(graph.edges, nodes);

  return root;
}

function setDepth(node, depth) {
  node.depth = depth;

  for (const child of node.children) {
    setDepth(child, depth + 1);
  }
}

function liftEdges(edges, nodes) {
  const seen = new Set();

  for (const edge of edges) {
    const siblings = toSiblings(nodes.get(edge.from), nodes.get(edge.to));

    if (siblings === null) {
      continue;
    }

    const [from, to] = siblings;
    const key = `${from.id}\n${to.id}`;

    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    from.parent.edges.push({ from: from.id, to: to.id });
  }
}

// Walks both ends up until they share a parent.
// Returns null when one end contains the other.
function toSiblings(a, b) {
  while (a.depth > b.depth) {
    a = a.parent;
  }

  while (b.depth > a.depth) {
    b = b.parent;
  }

  if (a === b) {
    return null;
  }

  while (a.parent !== b.parent) {
    a = a.parent;
    b = b.parent;
  }

  return [a, b];
}
