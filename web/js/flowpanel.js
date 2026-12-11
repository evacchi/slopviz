// The flowchart panel: the control flow of the selected function, drawn
// beside the diagram at a readable size.
//
//   f ──► toggle(node) ──► outline ──► chart ──► panel
//   selecting another function while open redraws it
//   click on a step ──► onPick(node, block)

import { blockAt, drawChart, layoutChart } from "./chart.js";
import { el } from "./svg.js";

const OPEN_CLASS = "open";
const HINT = "f to close · click a step to see its code";
const NOTHING = "select a function to chart it";
const EMPTY = "nothing to chart";

// `loadOutline(span)` resolves to a function's blocks.
export function createFlowPanel(element, loadOutline, onPick) {
  const heading = document.createElement("div");
  const canvas = el("svg", {});

  heading.className = "heading";
  element.append(heading, canvas);

  // What is drawn: the node and its laid-out chart.
  let shown = null;

  function isOpen() {
    return element.classList.contains(OPEN_CLASS);
  }

  function toggle(node) {
    if (isOpen()) {
      element.classList.remove(OPEN_CLASS);
      return;
    }

    element.classList.add(OPEN_CLASS);
    follow(node);
  }

  // Charts `node` if the panel is open; anything but a function clears it.
  async function follow(node) {
    if (!isOpen()) {
      return;
    }

    canvas.replaceChildren();
    shown = null;

    if (node === null || node.kind !== "function") {
      heading.textContent = NOTHING;
      return;
    }

    heading.textContent = node.name;
    node.outline ??= await loadOutline(node.span);

    if (node.outline.length === 0) {
      heading.textContent = `${node.name} · ${EMPTY}`;
      return;
    }

    node.chart ??= await layoutChart(node.told ?? node.outline);
    heading.textContent = `${node.name} · ${node.purpose ?? HINT}`;

    // Another node may have been selected while this one was laid out.
    canvas.replaceChildren();
    shown = { node, chart: node.chart };

    const room = canvas.getBoundingClientRect();
    drawChart(canvas, node.chart, room, node.diff ?? []);
  }

  canvas.addEventListener("click", (event) => {
    if (shown === null) {
      return;
    }

    const block = blockAt(shown.chart, event.target);

    if (block !== null) {
      onPick(shown.node, block);
    }
  });

  return { toggle, follow, isOpen };
}
