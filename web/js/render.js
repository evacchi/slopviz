// Level-of-detail renderer. The layout is fixed; zooming only decides
// which containers are open, i.e. have their children in the DOM.
//
//   closed:  ┌─────────┐      open:  ┌ swim ───────┐
//            │  swim   │             │ ┌──┐  ┌──┐  │
//            └─────────┘             │ └──┘─►└──┘  │
//                                    └─────────────┘

const SVG_NS = "http://www.w3.org/2000/svg";

// A container opens once it is this big on screen (sqrt of its area, px).
const OPEN_PX = 420;

// Label sizing, relative to the box. Monospace glyphs are ~0.6em wide.
const GLYPH_RATIO = 0.6;
const TITLE_HEIGHT_RATIO = 0.45;
const TITLE_WIDTH_RATIO = 0.8;
const HEADER_FONT_RATIO = 0.5;
const CORNER_RATIO = 0.04;
const MAX_CORNER = 6;

// Arrowhead, in screen px, pointing at the origin along +x.
const HEAD_PATH = "M 0 0 L -7 -3 L -7 3 z";

export function createRenderer(viewport, root) {
  setAbsolute(root, 0, 0, 1);
  root.x = 0;
  root.y = 0;
  viewport.append(drawNode(root));

  // Opens and closes containers for the given zoom transform and window.
  function update(transform, width, height) {
    viewport.setAttribute("transform", transform);
    viewport.style.setProperty("--k", transform.k);

    const view = {
      k: transform.k,
      left: -transform.x / transform.k,
      top: -transform.y / transform.k,
      right: (width - transform.x) / transform.k,
      bottom: (height - transform.y) / transform.k,
    };

    visit(root, view);
  }

  return { update };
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

function visit(node, view) {
  if (node.children.length === 0) {
    return;
  }

  const wanted = isVisible(node, view) && screenSize(node, view) >= OPEN_PX;

  if (wanted && !node.open) {
    open(node);
  }

  if (!wanted && node.open) {
    close(node);
  }

  if (!node.open) {
    return;
  }

  for (const child of node.children) {
    visit(child, view);
  }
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

function open(node) {
  const content = el("g", { class: "content", transform: `scale(${node.scale})` });
  content.style.setProperty("--s", node.absScale * node.scale);

  for (const route of node.routes) {
    drawRoute(content, route);
  }

  for (const child of node.children) {
    content.append(drawNode(child));
  }

  node.group.append(content);
  node.group.classList.add("open");
  node.content = content;
  node.open = true;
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

function drawNode(node) {
  const group = el("g", {
    class: `node ${node.kind}`,
    transform: `translate(${node.x},${node.y})`,
  });
  const corner = Math.min(MAX_CORNER, Math.min(node.width, node.height) * CORNER_RATIO);

  group.append(el("rect", { width: node.width, height: node.height, rx: corner }));
  group.append(drawTitle(node));

  if (node.children.length > 0) {
    group.append(drawHeader(node));
  }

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
  const header = node.header * node.scale;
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

function text(content, attrs) {
  const element = el("text", attrs);
  element.textContent = content;

  return element;
}

function el(tag, attrs) {
  const element = document.createElementNS(SVG_NS, tag);

  for (const [name, value] of Object.entries(attrs)) {
    element.setAttribute(name, value);
  }

  return element;
}
