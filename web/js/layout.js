// Positions the whole tree once, bottom-up, so zooming never moves a box.
//
//   1. size the leaves: functions to fit their code, the rest their label
//   2. lay out each container's children with ELK
//   3. shrink the result into a box of comparable size, one level up
//
// Step 3 keeps a 300-function module and a 3-function one both readable
// as siblings; the big one just needs more zoom to open.
//
// Every node ends with x/y relative to its parent, plus width/height.
// Containers also get `scale`, the factor their content is drawn at.

import ELK from "../vendor/elk.js";

const CHAR_WIDTH = 8;
const LEAF_PADDING = 28;
const LEAF_HEIGHT = 36;

// Geometry of the code view, shared with the renderer.
export const CODE = {
  fontSize: 13,
  charWidth: 7.8,
  lineHeight: 18,
  header: 30,
  padding: 12,

  // Columns reserved for line numbers, e.g. "1234  ".
  gutter: 6,
};

// A container's header and margins grow with its content,
// so its label stays readable from the zoom level where it opens.
const HEADER_RATIO = 0.07;
const MIN_HEADER = 30;
const MARGIN_RATIO = 0.4;

// Boxes larger than BOX_SIZE are pulled toward it.
// COMPRESSION: 0 keeps true sizes, 1 makes every container the same size.
const BOX_SIZE = 400;
const COMPRESSION = 0.8;

// Gaps are relative to the children, which differ by orders of magnitude.
const NODE_GAP = 0.5;
const LAYER_GAP = 1.2;
const EDGE_GAP = 0.25;

const elk = new ELK();

export async function layout(root, onProgress) {
  const total = countContainers(root);
  let done = 0;

  await place(root, () => onProgress(++done, total));

  return root;
}

function countContainers(node) {
  if (node.children.length === 0) {
    return 0;
  }

  return 1 + node.children.reduce((sum, child) => sum + countContainers(child), 0);
}

async function place(node, tick) {
  if (node.children.length === 0) {
    sizeLeaf(node);
    return;
  }

  for (const child of node.children) {
    await place(child, tick);
  }

  await arrange(node);
  tick();
}

// Re-fits leaves whose code changed, then every container above them.
// The rest of the tree keeps its internal layout.
export async function resize(leaves) {
  const stale = new Set();

  for (const leaf of leaves) {
    sizeLeaf(leaf);

    for (let node = leaf.parent; node !== null; node = node.parent) {
      stale.add(node);
    }
  }

  // Deepest first: a container needs its children's new sizes.
  for (const node of [...stale].sort((a, b) => b.depth - a.depth)) {
    await arrange(node);
  }
}

// Where lines `start..end` of a function sit inside its box.
export function lineRegion(node, lines) {
  const first = Math.max(lines.start, node.span.start);
  const last = Math.min(lines.end, node.span.end);

  return {
    y: CODE.header + (first - node.span.start) * CODE.lineHeight,
    height: Math.max(1, last - first + 1) * CODE.lineHeight,
  };
}

// Lays out one container, given its children's sizes.
async function arrange(node) {
  const result = await elk.layout(toElk(node));
  const header = Math.max(MIN_HEADER, result.height * HEADER_RATIO);
  const margin = header * MARGIN_RATIO;
  const byId = new Map(result.children.map((child) => [child.id, child]));

  for (const child of node.children) {
    child.x = byId.get(child.id).x + margin;
    child.y = byId.get(child.id).y + header;
  }

  const contentWidth = result.width + 2 * margin;
  const contentHeight = result.height + header + margin;
  const largest = Math.max(contentWidth, contentHeight);

  node.scale = Math.min(1, (BOX_SIZE / largest) ** COMPRESSION);
  node.header = header;
  node.width = contentWidth * node.scale;
  node.height = contentHeight * node.scale;
  node.routes = (result.edges ?? []).flatMap((edge) => toRoutes(edge, margin, header));
}

function sizeLeaf(node) {
  const labelWidth = node.name.length * CHAR_WIDTH + LEAF_PADDING;

  if (node.span === null) {
    node.width = labelWidth;
    node.height = LEAF_HEIGHT;
    return;
  }

  const lines = node.span.end - node.span.start + 1;
  const codeWidth = (CODE.gutter + node.span.cols) * CODE.charWidth + 2 * CODE.padding;

  node.header = CODE.header;
  node.width = Math.max(labelWidth, codeWidth);
  node.height = CODE.header + lines * CODE.lineHeight + CODE.padding;
}

function toElk(node) {
  const unit = median(node.children.map((child) => child.height));

  return {
    id: node.id,
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "DOWN",
      "elk.padding": "[top=0,left=0,bottom=0,right=0]",
      "elk.spacing.nodeNode": String(unit * NODE_GAP),
      "elk.spacing.componentComponent": String(unit * NODE_GAP),
      "elk.layered.spacing.nodeNodeBetweenLayers": String(unit * LAYER_GAP),
      "elk.spacing.edgeNode": String(unit * EDGE_GAP),
      "elk.spacing.edgeEdge": String(unit * EDGE_GAP),
      "elk.layered.spacing.edgeNodeBetweenLayers": String(unit * EDGE_GAP),
      "elk.layered.spacing.edgeEdgeBetweenLayers": String(unit * EDGE_GAP),
    },
    children: node.children.map(({ id, width, height }) => ({ id, width, height })),
    edges: node.edges.map((edge, i) => ({
      id: `${node.id}#${i}`,
      sources: [edge.from],
      targets: [edge.to],
    })),
  };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);

  return sorted[Math.floor(sorted.length / 2)];
}

// One polyline per edge section, shifted into the container's frame,
// with the ids of the children it joins:
//   { from: "viz::serve", to: "viz::model", points: [{ x, y }, …] }
function toRoutes(edge, dx, dy) {
  const [from] = edge.sources;
  const [to] = edge.targets;

  return (edge.sections ?? []).map((section) => ({
    from,
    to,
    points: [section.startPoint, ...(section.bendPoints ?? []), section.endPoint].map(
      (point) => ({ x: point.x + dx, y: point.y + dy }),
    ),
  }));
}
