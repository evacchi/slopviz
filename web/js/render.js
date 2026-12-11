// Level-of-detail renderer. The layout is fixed; zooming only decides
// which nodes are open, i.e. have their content in the DOM.
// A container's content is its children; a function's is its code.
//
//   closed:  ┌─────────┐      open:  ┌ swim ───────┐
//            │  swim   │             │ ┌──┐  ┌──┐  │
//            └─────────┘             │ └──┘─►└──┘  │
//                                    └─────────────┘

import { drawCode } from "./code.js";
import { CODE } from "./layout.js";
import { el, text } from "./svg.js";

// Classes an agent's updates put on a node.
const TOUCHED_CLASS = "touched";
const FLASH_CLASS = "flash";

// On a node that differs, or holds one that does, in a review.
const DIFF_CLASS = "diff";

// SVG group -> the node it draws, to resolve clicks.
const owners = new WeakMap();

// A container opens once it is this big on screen (sqrt of its area, px).
const OPEN_PX = 420;

// A function shows its code once a line is this tall on screen, in px.
const CODE_LINE_PX = 7;

// Label sizing, relative to the box. Monospace glyphs are ~0.6em wide.
const GLYPH_RATIO = 0.6;
const TITLE_HEIGHT_RATIO = 0.45;
const TITLE_WIDTH_RATIO = 0.8;
const HEADER_FONT_RATIO = 0.5;
const CORNER_RATIO = 0.04;
const MAX_CORNER = 6;

// Arrowhead, in screen px, pointing at the origin along +x.
const HEAD_PATH = "M 0 0 L -7 -3 L -7 3 z";

// `loadSource(span)` resolves to the text of a function's body.
export function createRenderer(viewport, root, loadSource) {
  setAbsolute(root, 0, 0, 1);
  root.x = 0;
  root.y = 0;
  viewport.append(drawNode(root));

  let view = null;

  // Opens and closes containers for the given zoom transform and window.
  function update(transform, width, height) {
    viewport.setAttribute("transform", transform);
    viewport.style.setProperty("--k", transform.k);

    view = {
      k: transform.k,
      left: -transform.x / transform.k,
      top: -transform.y / transform.k,
      right: (width - transform.x) / transform.k,
      bottom: (height - transform.y) / transform.k,
    };

    visit(root, view, loadSource);
  }

  let selected = null;

  // Outlines `node`. Survives the node being redrawn.
  function select(node) {
    if (selected !== null) {
      selected.selected = false;
      selected.group?.classList.remove("selected");
    }

    selected = node;
    node.selected = true;
    node.group?.classList.add("selected");
  }

  // The innermost node drawn under a DOM element, if any.
  function nodeAt(element) {
    return owners.get(element.closest(".node")) ?? null;
  }

  // Draws attention to `node`. With `changed`, it and its ancestors stay
  // tinted, so edits remain visible when zoomed out.
  function mark(node, { lines, changed }) {
    if (changed) {
      for (let touched = node; touched !== null; touched = touched.parent) {
        touched.touched = true;
        touched.group?.classList.add(TOUCHED_CLASS);
      }
    }

    if (lines !== null) {
      node.lines = lines;
    }

    node.flashed = true;
    restartFlash(node);

    // Redraw its code, so the edited lines show.
    if (node.open && hasCode(node)) {
      close(node);
      visit(root, view, loadSource);
    }
  }

  // Redraws everything after the layout changed.
  function rebuild() {
    root.group.remove();
    forget(root);
    setAbsolute(root, 0, 0, 1);
    viewport.append(drawNode(root));
    visit(root, view, loadSource);
  }

  return { update, select, nodeAt, mark, rebuild };
}

// Replays the flash animation, even when the node already has it.
function restartFlash(node) {
  if (node.group === null || node.group === undefined) {
    return;
  }

  node.group.classList.remove(FLASH_CLASS);
  node.group.getBBox();
  node.group.classList.add(FLASH_CLASS);
}

// Absolute positions let visibility checks skip the DOM.
// `scale` is the product of the ancestors' content scales.
function setAbsolute(node, x, y, scale) {
  node.absX = x;
  node.absY = y;
  node.absScale = scale;

  const inner = scale * (node.scale ?? 1);

  for (const child of node.children) {
    setAbsolute(child, x + child.x * inner, y + child.y * inner, inner);
  }
}

function visit(node, view, loadSource) {
  const wanted = isVisible(node, view) && isLargeEnough(node, view);

  if (wanted && !node.open) {
    open(node, loadSource);
  }

  if (!wanted && node.open) {
    close(node);
  }

  if (!node.open) {
    return;
  }

  for (const child of node.children) {
    visit(child, view, loadSource);
  }
}

function isLargeEnough(node, view) {
  if (node.children.length > 0) {
    return screenSize(node, view) >= OPEN_PX;
  }

  if (hasCode(node)) {
    return CODE.lineHeight * node.absScale * view.k >= CODE_LINE_PX;
  }

  return false;
}

function hasCode(node) {
  return node.children.length === 0 && node.span !== null;
}

function isVisible(node, view) {
  return (
    node.absX < view.right &&
    node.absX + node.width * node.absScale > view.left &&
    node.absY < view.bottom &&
    node.absY + node.height * node.absScale > view.top
  );
}

function screenSize(node, view) {
  return Math.sqrt(node.width * node.height) * node.absScale * view.k;
}

function open(node, loadSource) {
  const scale = node.scale ?? 1;
  const content = el("g", { class: "content", transform: `scale(${scale})` });
  content.style.setProperty("--s", node.absScale * scale);

  for (const route of node.routes ?? []) {
    drawRoute(content, route);
  }

  for (const child of node.children) {
    content.append(drawNode(child));
  }

  node.group.append(content);
  node.group.classList.add("open");
  node.content = content;
  node.open = true;

  // After `node.content` is set: showCode compares against it.
  if (hasCode(node)) {
    showCode(node, content, loadSource);
  }
}

function close(node) {
  node.content.remove();
  node.group.classList.remove("open");
  forget(node);
}

// Drops the DOM references of a whole subtree.
function forget(node) {
  node.open = false;
  node.content = null;

  for (const child of node.children) {
    child.group = null;
    forget(child);
  }
}

// Fetches the code once, then draws it if the node is still open.
async function showCode(node, content, loadSource) {
  node.source ??= await loadSource(node.span);

  if (node.content !== content) {
    return;
  }

  drawCode(content, node, node.source);
}

function drawNode(node) {
  const group = el("g", {
    class: `node ${node.kind}`,
    transform: `translate(${node.x},${node.y})`,
  });
  const corner = Math.min(MAX_CORNER, Math.min(node.width, node.height) * CORNER_RATIO);

  group.append(el("rect", { width: node.width, height: node.height, rx: corner }));
  group.append(drawTitle(node));

  if (node.header !== undefined) {
    group.append(drawHeader(node));
  }

  if (node.selected) {
    group.classList.add("selected");
  }

  if (node.touched) {
    group.classList.add(TOUCHED_CLASS);
  }

  if (node.diffCount > 0) {
    group.classList.add(DIFF_CLASS);
  }

  // Once per flash: the node may first be drawn when the camera arrives.
  if (node.flashed) {
    group.classList.add(FLASH_CLASS);
    node.flashed = false;
  }

  owners.set(group, node);
  node.group = group;

  return group;
}

// The centered label of a closed node, as large as the box allows.
function drawTitle(node) {
  const fontSize = Math.min(
    node.height * TITLE_HEIGHT_RATIO,
    fitWidth(node.name, node.width * TITLE_WIDTH_RATIO),
  );

  return text(node.name, {
    class: "title",
    x: node.width / 2,
    y: node.height / 2,
    "font-size": fontSize,
  });
}

// The top-left label of an open container.
function drawHeader(node) {
  const header = node.header * (node.scale ?? 1);
  const fontSize = Math.min(
    header * HEADER_FONT_RATIO,
    fitWidth(node.name, node.width * TITLE_WIDTH_RATIO),
  );

  return text(node.name, {
    class: "header",
    x: header * HEADER_FONT_RATIO,
    y: header / 2,
    "font-size": fontSize,
  });
}

// Largest font size at which `label` is at most `width` wide.
function fitWidth(label, width) {
  return width / (label.length * GLYPH_RATIO);
}

function drawRoute(parent, points) {
  const d = points
    .map((point, i) => `${i === 0 ? "M" : "L"} ${point.x} ${point.y}`)
    .join(" ");

  parent.append(el("path", { class: "edge", d }));

  // Aim the arrowhead along the last segment.
  const tip = points.at(-1);
  const before = points.at(-2);
  const angle = (Math.atan2(tip.y - before.y, tip.x - before.x) * 180) / Math.PI;
  const anchor = el("g", { transform: `translate(${tip.x},${tip.y}) rotate(${angle})` });

  anchor.append(el("path", { class: "head", d: HEAD_PATH }));
  parent.append(anchor);
}

