// Wires the parts together.
//
//   fetch ──► tree ──► layout ──► renderer ◄── camera (pan/zoom)
//                                    ▲
//   sidebar click, diagram click, ───┘
//   cmd-click in code, back/forward,
//   updates pushed by an agent,
//   [ and ] through a review's changes

import { fetchDiff, fetchGraph, fetchSource, subscribe } from "./api.js";
import { createCamera } from "./camera.js";
import { layout, lineRegion, resize } from "./layout.js";
import { createRenderer } from "./render.js";
import { describeReview, markReview } from "./review.js";
import { createSidebar } from "./sidebar.js";
import { el } from "./svg.js";
import { buildTree } from "./tree.js";

// Set on <body> while the jump modifier is held, to style jump targets.
const JUMPING_CLASS = "jumping";

// Keys that step through the changes of a review.
const NEXT_KEY = "]";
const PREVIOUS_KEY = "[";

async function main() {
  const canvas = document.getElementById("canvas");
  const status = document.getElementById("status");
  const caption = document.getElementById("caption");
  const reviewLine = document.getElementById("review");
  const panel = document.getElementById("sidebar");
  const viewport = el("g", {});
  canvas.append(viewport);

  // Replaced as a whole when the server rebuilds the graph.
  let tree = null;
  let nodes = new Map();
  let renderer = null;
  let sidebar = null;
  let selected = null;

  // What is under review, and its changed nodes in tree order.
  let review = { base: null, changes: [] };
  let stops = [];

  // Fetches the graph and positions it.
  async function load() {
    status.textContent = "loading graph…";
    const next = buildTree(await fetchGraph());
    review = await fetchDiff();

    await layout(next, (done, total) => {
      status.textContent = `layout ${done}/${total}`;
    });
    status.textContent = "";

    return next;
  }

  // Shows `next` in place of the current tree, keeping the edit marks.
  function mount(next) {
    const previous = nodes;

    tree = next;
    nodes = indexById(tree);
    carryMarks(previous, nodes);
    stops = markReview(tree, nodes, review);

    viewport.replaceChildren();
    renderer = createRenderer(viewport, tree, fetchSource);
    listTree();
  }

  function listTree() {
    panel.replaceChildren();
    sidebar = createSidebar(panel, tree, goTo);
    reviewLine.textContent = describeReview(review, stops, stops.indexOf(selected));
  }

  mount(await load());

  const camera = createCamera(canvas, tree, (transform, size) => {
    renderer.update(transform, size.width, size.height);
  });

  function show(node) {
    selected = node;
    renderer.select(node);
    sidebar.select(node);
    reviewLine.textContent = describeReview(review, stops, stops.indexOf(node));
  }

  // Selects `node`, flies to it, and records it for back/forward.
  function goTo(node) {
    show(node);
    camera.flyTo(node);
    history.pushState(null, "", `#${encodeURIComponent(node.id)}`);
  }

  canvas.addEventListener("click", (event) => {
    const ref = event.target.closest("[data-target]");

    if (ref !== null && isJump(event)) {
      goTo(nodes.get(ref.dataset.target));
      return;
    }

    const node = renderer.nodeAt(event.target);

    if (node === null) {
      return;
    }

    // An open node is already in view: just select it.
    if (node.open) {
      show(node);
      return;
    }

    goTo(node);
  });

  window.addEventListener("popstate", () => {
    const node = fromHash(nodes) ?? tree;

    show(node);
    camera.flyTo(node);
  });

  trackJumpKey();

  // Flies to the next or previous change, wrapping around.
  function step(by) {
    if (stops.length === 0) {
      return;
    }

    // From outside the review, forward starts at the first change.
    const current = stops.indexOf(selected);
    const from = current === -1 && by < 0 ? 0 : current;
    const node = stops[(from + by + stops.length) % stops.length];
    const first = node.diff[0];

    show(node);
    camera.flyTo(node, first === undefined ? null : lineRegion(node, first));
    history.pushState(null, "", `#${encodeURIComponent(node.id)}`);
  }

  window.addEventListener("keydown", (event) => {
    if (event.key === NEXT_KEY) {
      step(1);
    }

    if (event.key === PREVIOUS_KEY) {
      step(-1);
    }
  });

  // The review changed: mark the same tree again.
  async function applyDiff() {
    review = await fetchDiff();
    stops = markReview(tree, nodes, review);

    renderer.rebuild();
    listTree();

    if (selected !== null) {
      show(selected);
    }
  }

  // Functions moved in their file: re-fit their boxes.
  async function applySpans(moved) {
    const leaves = [];

    for (const { id, span, refs } of moved) {
      const node = nodes.get(id);

      if (node === undefined) {
        continue;
      }

      Object.assign(node, { span, refs, source: undefined });
      leaves.push(node);
    }

    await resize(leaves);
    renderer.rebuild();
  }

  function applyFocus({ id, lines, say, changed }) {
    const node = nodes.get(id);

    if (node === undefined) {
      return;
    }

    const isCode = node.children.length === 0 && node.span !== null;
    const region = isCode && lines !== null ? lineRegion(node, lines) : null;

    renderer.mark(node, { lines: isCode ? lines : null, changed });
    show(node);
    camera.flyTo(node, region);
    caption.textContent = say ?? "";
  }

  // The server re-indexed: swap the whole graph, stay on the same node.
  async function applyReload() {
    const id = selected?.id;

    mount(await load());
    camera.refresh();

    const node = nodes.get(id);

    if (node === undefined) {
      return;
    }

    show(node);
    camera.flyTo(node);
  }

  function apply(update) {
    switch (update.type) {
      case "spans":
        return applySpans(update.nodes);
      case "reload":
        return applyReload();
      case "diff":
        return applyDiff();
      default:
        return applyFocus(update);
    }
  }

  // One at a time: a focus must wait for the spans update before it.
  let queue = Promise.resolve();

  subscribe((update) => {
    queue = queue.then(() => apply(update)).catch((error) => console.error(error));
  });

  // `#swim::node` opens the page focused on that node.
  const start = fromHash(nodes);

  if (start !== null) {
    show(start);
  }

  camera.jumpTo(start ?? tree);
}

// Ids are stable across re-indexing, so marks survive by id.
function carryMarks(from, to) {
  for (const [id, old] of from) {
    const node = to.get(id);

    if (node === undefined) {
      continue;
    }

    node.touched = old.touched;
    node.lines = old.lines;
  }
}

function indexById(root) {
  const nodes = new Map();
  const add = (node) => {
    nodes.set(node.id, node);
    node.children.forEach(add);
  };

  add(root);

  return nodes;
}

function fromHash(nodes) {
  return nodes.get(decodeURIComponent(location.hash.slice(1))) ?? null;
}

// Cmd on macOS, Ctrl elsewhere.
function isJump(event) {
  return event.metaKey || event.ctrlKey;
}

function trackJumpKey() {
  const update = (event) => {
    document.body.classList.toggle(JUMPING_CLASS, isJump(event));
  };

  window.addEventListener("keydown", update);
  window.addEventListener("keyup", update);
  window.addEventListener("blur", () => document.body.classList.remove(JUMPING_CLASS));
}

main();
