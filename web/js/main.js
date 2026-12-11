// Wires the parts together.
//
//   fetch ──► tree ──► layout ──► renderer ◄── camera (pan/zoom)
//                                    ▲
//   sidebar click, diagram click, ───┘
//   cmd-click in code, back/forward,
//   updates pushed by an agent,
//   [ and ] through a review's changes
//   or a tour's stops, space to play them,
//   s to show functions as summaries or code,
//   t to switch between the clean and the neon look,
//   d to have the selected function or type explained
//   with either on, the selected function is described in words

import {
  fetchDescription,
  fetchDiff,
  fetchGraph,
  fetchSource,
  fetchTour,
  subscribe,
} from "./api.js";
import { createCamera } from "./camera.js";
import { layout, lineRegion, resize } from "./layout.js";
import { createExplainPanel } from "./explain.js";
import { createRenderer } from "./render.js";
import { describeStops, listStops, markReview } from "./review.js";
import { createSidebar } from "./sidebar.js";
import { el } from "./svg.js";
import { createCaption, createTheme } from "./theme.js";
import { buildTree } from "./tree.js";

// Set on <body> while the jump modifier is held, to style jump targets.
const JUMPING_CLASS = "jumping";

// Keys that step through the changes of a review, or a tour's stops.
const NEXT_KEY = "]";
const PREVIOUS_KEY = "[";
const PLAY_KEY = " ";

// Opens and closes the panel explaining the selected function or type.
const EXPLAIN_KEY = "d";

// Switches functions between their code and a summary of it.
const SUMMARY_KEY = "s";

// Switches between the clean look and the neon one.
const THEME_KEY = "t";

// While playing, a stop stays up long enough to read its caption.
const READ_MS = 2500;
const READ_MS_PER_CHAR = 55;

async function main() {
  const canvas = document.getElementById("canvas");
  const status = document.getElementById("status");
  const theme = createTheme(document.documentElement);
  const caption = createCaption(document.getElementById("caption"), theme.isTyped);
  const reviewLine = document.getElementById("review");
  const panel = document.getElementById("sidebar");
  const viewport = el("g", {});
  canvas.append(viewport);

  // A click on a step of the explanation shows its lines in the code.
  const explain = createExplainPanel(
    document.getElementById("explain"),
    fetchDescription,
    (node, ranges) => {
      const [first] = ranges;

      renderer.point(node, ranges);
      camera.flyTo(node, first === undefined ? null : lineRegion(node, first));
    },
  );

  // Replaced as a whole when the server rebuilds the graph.
  let tree = null;
  let nodes = new Map();
  let renderer = null;
  let sidebar = null;
  let selected = null;

  // What is under review, the tour being played, and the stops that
  // [ and ] step through. `position` is -1 before the first stop.
  let review = { base: null, changes: [] };
  let tour = null;
  let stops = [];
  let position = -1;

  // The timer of the next stop while playing, else null.
  let playing = null;

  // Fetches the graph and positions it.
  async function load() {
    status.textContent = "loading graph…";
    const next = buildTree(await fetchGraph());
    review = await fetchDiff();
    tour = await fetchTour();

    await layout(next, (done, total) => {
      status.textContent = `layout ${done}/${total}`;
    });
    status.textContent = "";

    return next;
  }

  // Describes the code at `span` for a summary, saying why when it fails.
  async function describeFor(span) {
    try {
      return await fetchDescription(span);
    } catch (error) {
      status.textContent = `no summary: ${error.message}`;
      throw error;
    }
  }

  // Shows `next` in place of the current tree, keeping the edit marks.
  function mount(next) {
    const previous = nodes;

    tree = next;
    nodes = indexById(tree);
    carryMarks(previous, nodes);
    plan();

    viewport.replaceChildren();
    renderer = createRenderer(viewport, tree, { source: fetchSource, description: describeFor });
    listTree();
  }

  // Marks the changes on the tree and lists the stops again.
  function plan() {
    stops = listStops(nodes, markReview(tree, nodes, review), tour);
    position = Math.min(position, stops.length - 1);
  }

  function listTree() {
    panel.replaceChildren();
    sidebar = createSidebar(panel, tree, goTo);
    describe();
  }

  function describe() {
    reviewLine.textContent = describeStops({
      review,
      tour,
      total: stops.length,
      position,
      playing: playing !== null,
    });
  }

  mount(await load());

  const camera = createCamera(canvas, tree, (transform, size) => {
    renderer.update(transform, size.width, size.height);
  });

  function show(node) {
    selected = node;
    renderer.select(node);
    sidebar.select(node);
    explain.follow(node);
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

  // Flies to the next or previous stop, wrapping around.
  function step(by) {
    if (stops.length === 0) {
      return;
    }

    // Before the first stop, backward goes to the last one.
    const from = position === -1 && by < 0 ? 0 : position;

    position = (from + by + stops.length) % stops.length;
    visit(stops[position]);
  }

  function visit({ node, lines, say }) {
    const isCode = node.children.length === 0 && node.span !== null;
    const region = isCode && lines !== null ? lineRegion(node, lines) : null;

    renderer.mark(node, { lines: null, changed: false });
    renderer.point(node, isCode && lines !== null ? [lines] : null);
    show(node);
    camera.flyTo(node, region);
    caption.set(say);
    describe();
    history.pushState(null, "", `#${encodeURIComponent(node.id)}`);
  }

  // Plays the stops one after the other, up to the last one.
  //
  //   space ──► step ──wait for the caption to be read──► step ──► … ──► stop
  function advance() {
    if (position >= stops.length - 1) {
      pause();
      return;
    }

    step(1);
    playing = setTimeout(advance, READ_MS + stops[position].say.length * READ_MS_PER_CHAR);
    describe();
  }

  function pause() {
    clearTimeout(playing);
    playing = null;
    describe();
  }

  function togglePlay() {
    if (playing !== null) {
      pause();
      return;
    }

    // At the end, play again from the start.
    if (position >= stops.length - 1) {
      position = -1;
    }

    advance();
  }

  window.addEventListener("keydown", (event) => {
    if (event.key === NEXT_KEY) {
      step(1);
    }

    if (event.key === PREVIOUS_KEY) {
      step(-1);
    }

    if (event.key === EXPLAIN_KEY) {
      explain.toggle(selected);
    }

    if (event.key === SUMMARY_KEY) {
      const showing = renderer.toggleSummary() ? "summaries" : "code";

      status.textContent = `functions show ${showing} · ${SUMMARY_KEY} to switch`;
    }

    if (event.key === THEME_KEY) {
      status.textContent = `${theme.toggle()} look · ${THEME_KEY} to switch`;
    }

    if (event.key === PLAY_KEY && stops.length > 0) {
      // Space would also scroll the tree view.
      event.preventDefault();
      togglePlay();
    }
  });

  // The review changed: mark the same tree again.
  async function applyDiff() {
    review = await fetchDiff();
    plan();

    renderer.rebuild();
    listTree();

    if (selected !== null) {
      show(selected);
    }
  }

  // A tour started or ended: open on its first stop.
  async function applyTour() {
    tour = await fetchTour();
    pause();
    plan();
    position = -1;
    caption.set("");
    describe();

    if (tour !== null) {
      step(1);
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

      Object.assign(node, {
        span,
        refs,
        source: undefined,
        description: undefined,
        undescribed: undefined,
      });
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
    caption.set(say ?? "");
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
      case "tour":
        return applyTour();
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
