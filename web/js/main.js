// fetch ──► tree ──► layout ──► render, then d3 drives pan/zoom.

import { select } from "https://esm.sh/d3-selection@3";
import { zoom, zoomIdentity } from "https://esm.sh/d3-zoom@3";

import { fetchGraph, fetchSource } from "./api.js";
import { layout } from "./layout.js";
import { createRenderer } from "./render.js";
import { buildTree } from "./tree.js";

const SVG_NS = "http://www.w3.org/2000/svg";

// How far out one can zoom, relative to the whole workspace fitting.
const MIN_ZOOM_OUT = 0.5;

// How large the deepest leaf can get. Its label is ~13px at 1.
const MAX_LEAF_ZOOM = 4;

// Share of the window a focused node fills.
const FIT_RATIO = 0.94;

async function main() {
  const canvas = document.getElementById("canvas");
  const status = document.getElementById("status");
  const viewport = document.createElementNS(SVG_NS, "g");
  canvas.append(viewport);

  status.textContent = "loading graph…";
  const tree = buildTree(await fetchGraph());

  const started = performance.now();
  await layout(tree, (done, total) => {
    status.textContent = `layout ${done}/${total}`;
  });
  status.textContent = `layout ${Math.round(performance.now() - started)} ms`;

  const renderer = createRenderer(viewport, tree, fetchSource);
  const refresh = (transform) => {
    const { width, height } = canvas.getBoundingClientRect();
    renderer.update(transform, width, height);
  };

  const home = fit(canvas, tree);
  const behavior = zoom()
    .scaleExtent([home.k * MIN_ZOOM_OUT, MAX_LEAF_ZOOM / smallestScale(tree)])
    .on("zoom", (event) => refresh(event.transform));

  // `#swim::node` opens the page focused on that node.
  const target = find(tree, decodeURIComponent(location.hash.slice(1))) ?? tree;

  select(canvas).call(behavior).call(behavior.transform, fit(canvas, target));
}

// The transform that centers `node` and scales it to fit the window.
function fit(canvas, node) {
  const { width, height } = canvas.getBoundingClientRect();
  const nodeWidth = node.width * node.absScale;
  const nodeHeight = node.height * node.absScale;
  const scale = FIT_RATIO * Math.min(width / nodeWidth, height / nodeHeight);
  const x = (width - nodeWidth * scale) / 2 - node.absX * scale;
  const y = (height - nodeHeight * scale) / 2 - node.absY * scale;

  return zoomIdentity.translate(x, y).scale(scale);
}

function find(node, id) {
  if (node.id === id) {
    return node;
  }

  for (const child of node.children) {
    const found = find(child, id);

    if (found !== null) {
      return found;
    }
  }

  return null;
}

// Scale of the most deeply shrunk node.
function smallestScale(node) {
  return Math.min(node.absScale, ...node.children.map(smallestScale));
}

main();
