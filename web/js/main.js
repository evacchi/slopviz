// Wires the parts together.
//
//   fetch ──► tree ──► layout ──► renderer ◄── camera (pan/zoom)
//                                    ▲
//   sidebar click, diagram click, ───┘
//   cmd-click in code, back/forward,
//   updates pushed by an agent

import { fetchGraph, fetchSource, subscribe } from "./api.js";
import { createCamera } from "./camera.js";
import { layout, lineRegion, resize } from "./layout.js";
import { createRenderer } from "./render.js";
import { createSidebar } from "./sidebar.js";
import { el } from "./svg.js";
import { buildTree } from "./tree.js";

// Set on <body> while the jump modifier is held, to style jump targets.
const JUMPING_CLASS = "jumping";

async function main() {
  const canvas = document.getElementById("canvas");
  const status = document.getElementById("status");
  const caption = document.getElementById("caption");
  const panel = document.getElementById("sidebar");
  const viewport = el("g", {});
  canvas.append(viewport);

  // Replaced as a whole when the server rebuilds the graph.
  let tree = null;
  let nodes = new Map();
  let renderer = null;
  let sidebar = null;
  let selected = null;

  // Fetches the graph and positions it.
  async function load() {
    status.textContent = "loading graph…";
    const next = buildTree(await fetchGraph());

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

    viewport.replaceChildren();
    panel.replaceChildren();
    renderer = createRenderer(viewport, tree, fetchSource);
    sidebar = createSidebar(panel, tree, goTo);
  }

  mount(await load());

  const camera = createCamera(canvas, tree, (transform, size) => {
    renderer.update(transform, size.width, size.height);
  });

  function show(node) {
    selected = node;
    renderer.select(node);
    sidebar.select(node);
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
