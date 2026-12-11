// fetch ──► layout ──► render, then hand pan/zoom to d3.

import { select } from "https://esm.sh/d3-selection@3";
import { zoom, zoomIdentity } from "https://esm.sh/d3-zoom@3";

import { fetchGraph } from "./api.js";
import { layout } from "./layout.js";
import { render } from "./render.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const MIN_SCALE = 0.1;
const MAX_SCALE = 8;

// Share of the viewport the graph fills on load.
const FIT_RATIO = 0.9;

async function main() {
  const canvas = document.getElementById("canvas");
  const viewport = document.createElementNS(SVG_NS, "g");
  canvas.append(viewport);

  const tree = await layout(await fetchGraph());
  render(viewport, tree);

  const behavior = zoom()
    .scaleExtent([MIN_SCALE, MAX_SCALE])
    .on("zoom", (event) => viewport.setAttribute("transform", event.transform));

  select(canvas).call(behavior).call(behavior.transform, fit(canvas, tree));
}

// Centers the tree and scales it to fit the window.
function fit(canvas, tree) {
  const { width, height } = canvas.getBoundingClientRect();
  const scale = FIT_RATIO * Math.min(width / tree.width, height / tree.height);
  const x = (width - tree.width * scale) / 2;
  const y = (height - tree.height * scale) / 2;

  return zoomIdentity.translate(x, y).scale(scale);
}

main();
