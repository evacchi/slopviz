// Level-of-detail renderer. The layout is fixed; zooming only decides
// which nodes are open, i.e. have their content in the DOM.
// A container's content is its children. A function's is its code or,
// when summaries are on, what it does in the language model's words.
//
//   closed:  ┌─────────┐      open:  ┌ swim ───────┐
//            │  swim   │             │ ┌──┐  ┌──┐  │
//            └─────────┘             │ └──┘─►└──┘  │
//                                    └─────────────┘

import { drawCode } from "./code.js";
import { CODE } from "./layout.js";
import { drawSummary, planSummary } from "./summary.js";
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

// What an open function shows.
const FUNCTION_KIND = "function";
const CODE_DETAIL = "code";
const SUMMARY_DETAIL = "summary";

// A function is asked for its summary once it is this tall on screen, in px.
// The model takes seconds per function: do not ask for specks.
const SUMMARY_PX = 80;

// Shorter functions read faster as code than as a summary.
const SUMMARY_LINES = 6;

const WAITING = "…";
const WAITING_RATIO = 3;

// Whether functions show their summary in place of their code.
// Shared by every renderer, so it survives a reload of the graph.
let summarizing = false;

// Label sizing, relative to the box. Monospace glyphs are ~0.6em wide.
const GLYPH_RATIO = 0.6;
const TITLE_HEIGHT_RATIO = 0.45;
const TITLE_WIDTH_RATIO = 0.8;
const HEADER_FONT_RATIO = 0.5;
const CORNER_RATIO = 0.04;
const MAX_CORNER = 6;

// On an edge leaving or reaching the selected node or one of its
// ancestors: where the selection calls, and what calls it.
const OUT_CLASS = "out";
const IN_CLASS = "in";

// Ids of the selected node and its ancestors.
// Shared by every renderer, like `summarizing`.
let trail = new Set();

// The backdrop grid drifts slower than the diagram, so the diagram
// seems to float above it.
const PARALLAX = 0.35;
const GRID_PX = 44;

// Arrowhead, in screen px, pointing at the origin along +x.
const HEAD_PATH = "M 0 0 L -7 -3 L -7 3 z";

// `load.source(span)` resolves to the text of a function's body,
// `load.description(span)` to what it does, in words.
export function createRenderer(viewport, root, load) {
  setAbsolute(root, 0, 0, 1);
  root.x = 0;
  root.y = 0;
  viewport.append(drawNode(root));

  let view = null;

  // Opens and closes containers for the given zoom transform and window.
  function update(transform, width, height) {
    viewport.setAttribute("transform", transform);
    viewport.style.setProperty("--k", transform.k);
    moveBackdrop(viewport.ownerSVGElement.parentElement, transform);

    view = {
      k: transform.k,
      left: -transform.x / transform.k,
      top: -transform.y / transform.k,
      right: (width - transform.x) / transform.k,
      bottom: (height - transform.y) / transform.k,
    };

    visit(root, view, load);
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

    trail = new Set();

    for (let on = node; on !== null; on = on.parent) {
      trail.add(on.id);
    }

    for (const route of viewport.querySelectorAll(".route")) {
      light(route);
    }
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
      visit(root, view, load);
    }
  }

  // Redraws everything after the layout changed.
  function rebuild() {
    root.group.remove();
    forget(root);
    setAbsolute(root, 0, 0, 1);
    viewport.append(drawNode(root));
    visit(root, view, load);
  }

  let pointed = null;

  // Highlights line ranges of `node` until the next call. Null only
  // clears the previous highlight.
  function point(node, ranges) {
    const previous = pointed;

    pointed = ranges === null ? null : node;

    if (previous !== null) {
      previous.pointed = undefined;
      redraw(previous);
    }

    if (pointed !== null) {
      node.pointed = ranges;
      redraw(node);
    }
  }

  // Draws an open function again, after what it shows changed.
  function redraw(node) {
    if (!node.open || !hasCode(node)) {
      return;
    }

    close(node);
    visit(root, view, load);
  }

  // Switches functions between code and summary. Returns whether
  // summaries are now on.
  function toggleSummary() {
    summarizing = !summarizing;
    visit(root, view, load);

    return summarizing;
  }

  return { update, select, nodeAt, mark, point, rebuild, toggleSummary };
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

function visit(node, view, load) {
  const detail = isVisible(node, view) ? detailOf(node, view) : null;

  // A function switching between summary and code is drawn again.
  if (node.open && node.detail !== detail) {
    close(node);
  }

  if (detail !== null && !node.open) {
    open(node, detail, view, load);
  }

  if (!node.open) {
    return;
  }

  for (const child of node.children) {
    visit(child, view, load);
  }
}

// What `node` shows at this zoom: null keeps it closed.
//
//   zoom ──►        title   │   code
//   summaries on:   title   │   summary   (code, if there is none)
function detailOf(node, view) {
  if (node.children.length > 0) {
    return screenSize(node, view) >= OPEN_PX ? "children" : null;
  }

  if (!hasCode(node)) {
    return null;
  }

  const scale = node.absScale * view.k;

  if (summarizing && hasSummary(node, scale)) {
    return SUMMARY_DETAIL;
  }

  return CODE.lineHeight * scale >= CODE_LINE_PX ? CODE_DETAIL : null;
}

// Until its description is known, a function is assumed to have a summary.
function hasSummary(node, scale) {
  const lines = node.span.end - node.span.start + 1;

  if (node.kind !== FUNCTION_KIND || lines < SUMMARY_LINES || node.undescribed) {
    return false;
  }

  if (node.height * scale < SUMMARY_PX) {
    return false;
  }

  return node.description === undefined || planSummary(node, node.description, scale) !== null;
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

function open(node, detail, view, load) {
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
  node.detail = detail;

  // After `node.content` is set: both compare against it.
  if (detail === CODE_DETAIL) {
    showCode(node, content, load.source);
  }

  if (detail === SUMMARY_DETAIL) {
    showSummary(node, content, view, load);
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
  node.detail = null;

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

// Asks for the description once, then draws it if the node is still open.
async function showSummary(node, content, view, load) {
  content.append(drawWaiting(node));

  try {
    node.description ??= await load.description(node.span);
  } catch {
    // The loader reports why. Its code or title instead.
    node.undescribed = true;
  }

  if (node.content !== content) {
    return;
  }

  const plan = node.undescribed ? null : planSummary(node, node.description, node.absScale * view.k);

  // No words, or not legible in this box: its code or title instead.
  if (plan === null) {
    close(node);
    visit(node, view, load);
    return;
  }

  content.replaceChildren();
  drawSummary(content, node, plan);
}

// Shown in a function's box while the model is asked about it.
function drawWaiting(node) {
  return text(WAITING, {
    class: "waiting",
    x: node.width / 2,
    y: node.height / 2,
    "font-size": Math.min(node.height * TITLE_HEIGHT_RATIO, CODE.fontSize * WAITING_RATIO),
  });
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

// Sets the backdrop's cell size and offset for this zoom transform.
// The cell size cycles between GRID_PX and twice that as one zooms,
// so the grid never gets too fine or too coarse to see.
function moveBackdrop(backdrop, transform) {
  const cycle = Math.log2(transform.k) * PARALLAX;
  const cell = GRID_PX * 2 ** (cycle - Math.floor(cycle));

  backdrop.style.setProperty("--grid-cell", `${cell}px`);
  backdrop.style.setProperty("--grid-x", `${transform.x * PARALLAX}px`);
  backdrop.style.setProperty("--grid-y", `${transform.y * PARALLAX}px`);
}

// Marks a drawn route as leaving or reaching the selection's trail.
function light(route) {
  route.classList.toggle(OUT_CLASS, trail.has(route.dataset.from));
  route.classList.toggle(IN_CLASS, trail.has(route.dataset.to));
}

// An edge is its line, a pulse that can run along it, and its arrowhead.
function drawRoute(container, { from, to, points }) {
  const d = points
    .map((point, i) => `${i === 0 ? "M" : "L"} ${point.x} ${point.y}`)
    .join(" ");
  const parent = el("g", { class: "route", "data-from": from, "data-to": to });

  parent.append(el("path", { class: "edge", d }));
  parent.append(el("path", { class: "pulse", d }));
  light(parent);
  container.append(parent);

  // Aim the arrowhead along the last segment.
  const tip = points.at(-1);
  const before = points.at(-2);
  const angle = (Math.atan2(tip.y - before.y, tip.x - before.x) * 180) / Math.PI;
  const anchor = el("g", { transform: `translate(${tip.x},${tip.y}) rotate(${angle})` });

  anchor.append(el("path", { class: "head", d: HEAD_PATH }));
  parent.append(anchor);
}

