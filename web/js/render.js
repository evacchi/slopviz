// Level-of-detail renderer. The layout is fixed; zooming only decides
// which nodes are open, i.e. have their content in the DOM.
// A container's content is its children. A function's is its code or,
// when summaries are on, its control flow as nested blocks.
//
//   closed:  ┌─────────┐      open:  ┌ swim ───────┐
//            │  swim   │             │ ┌──┐  ┌──┐  │
//            └─────────┘             │ └──┘─►└──┘  │
//                                    └─────────────┘

import { drawCode } from "./code.js";
import { CODE } from "./layout.js";
import { drawSummary, planSummary } from "./summary.js";
import { blocksOf } from "./words.js";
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

// What a summary's labels are, as a prefix of the key of what is drawn.
const CODE_LABELS = "c";
const WORD_LABELS = "w";

// A function is asked for its summary once it is this tall on screen, in px.
const SUMMARY_PX = 40;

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

// Arrowhead, in screen px, pointing at the origin along +x.
const HEAD_PATH = "M 0 0 L -7 -3 L -7 3 z";

// `load.source(span)` resolves to the text of a function's body,
// `load.outline(span)` to its control flow as nested blocks.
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

  // Highlights `lines` of `node` until the next call. Null lines only
  // clear the previous highlight.
  function point(node, lines) {
    const previous = pointed;

    pointed = lines === null ? null : node;

    if (previous !== null) {
      previous.pointed = undefined;
      redraw(previous);
    }

    if (pointed !== null) {
      node.pointed = lines;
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

  // Draws `node`'s summary again, after its description arrived.
  function refresh(node) {
    if (node.open && node.detail === SUMMARY_DETAIL) {
      refreshSummary(node, view);
    }
  }

  return { update, select, nodeAt, mark, point, rebuild, toggleSummary, refresh };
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

  if (detail === SUMMARY_DETAIL) {
    refreshSummary(node, view);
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

// Until its outline is known, a function is assumed to have a summary.
function hasSummary(node, scale) {
  if (node.kind !== FUNCTION_KIND || node.height * scale < SUMMARY_PX) {
    return false;
  }

  return node.outline === undefined || planSummary(node, blocksOf(node), scale) !== null;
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
  node.summaryKey = null;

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

// Fetches the outline once, then draws it if the node is still open.
async function showSummary(node, content, view, load) {
  node.outline ??= await load.outline(node.span);

  if (node.content !== content) {
    return;
  }

  // Nothing to summarize, e.g. an empty function: its code or title instead.
  if (planSummary(node, blocksOf(node), node.absScale * view.k) === null) {
    close(node);
    visit(node, view, load);
    return;
  }

  refreshSummary(node, view);
}

// Draws the summary again when zooming opened or closed one of its blocks.
function refreshSummary(node, view) {
  if (node.outline === undefined) {
    return;
  }

  const blocks = blocksOf(node);
  const plan = planSummary(node, blocks, node.absScale * view.k);

  // Nothing legible anymore: the next visit closes it.
  if (plan === null) {
    return;
  }

  // Words replace code labels without opening or closing a block.
  const key = `${node.told === undefined ? CODE_LABELS : WORD_LABELS}${plan.key}`;

  if (key === node.summaryKey) {
    return;
  }

  node.summaryKey = key;
  node.content.replaceChildren();
  drawSummary(node.content, node, blocks, plan);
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

