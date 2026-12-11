// Turns the flat graph into a positioned tree, using ELK.
//
//   { nodes, edges }  ──►  { id, x, y, width, height, children, edges }

import ELK from "https://esm.sh/elkjs@0.9.3/lib/elk.bundled.js";

const CHAR_WIDTH = 8;
const LEAF_PADDING = 28;
const LEAF_HEIGHT = 36;

// Top padding leaves room for the container's own label.
const CONTAINER_PADDING = "[top=44,left=24,bottom=24,right=24]";

const ROOT_OPTIONS = {
  "elk.algorithm": "layered",
  "elk.direction": "DOWN",
  "elk.layered.spacing.nodeNodeBetweenLayers": "56",
  "elk.spacing.nodeNode": "28",
};

export async function layout(graph) {
  const root = graph.nodes.find((node) => node.parent === null);
  const tree = toElk(root, childrenByParent(graph.nodes));

  tree.layoutOptions = { ...tree.layoutOptions, ...ROOT_OPTIONS };
  tree.edges = graph.edges.map(toElkEdge);

  return new ELK().layout(tree);
}

// e.g. { ".": [swim, crdt] }
function childrenByParent(nodes) {
  const index = new Map();

  for (const node of nodes) {
    if (node.parent === null) {
      continue;
    }

    if (!index.has(node.parent)) {
      index.set(node.parent, []);
    }

    index.get(node.parent).push(node);
  }

  return index;
}

function toElk(node, index) {
  const children = index.get(node.id) ?? [];
  const base = { id: node.id, name: node.name, kind: node.kind };

  if (children.length === 0) {
    const width = node.name.length * CHAR_WIDTH + LEAF_PADDING;

    return { ...base, width, height: LEAF_HEIGHT };
  }

  return {
    ...base,
    layoutOptions: { "elk.padding": CONTAINER_PADDING },
    children: children.map((child) => toElk(child, index)),
  };
}

function toElkEdge(edge, i) {
  return { id: `e${i}`, sources: [edge.from], targets: [edge.to] };
}
