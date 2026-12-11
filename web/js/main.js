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
//   f for the flowchart of the selected function;
//   with either on, the selected function is described in words

import {
  fetchDescription,
  fetchDiff,
  fetchGraph,
  fetchOutline,
  fetchSource,
  fetchTour,
  subscribe,
} from "./api.js";
import { createCamera } from "./camera.js";
import { layout, lineRegion, resize } from "./layout.js";
import { createFlowPanel } from "./flowpanel.js";
import { createRenderer } from "./render.js";
import { describeStops, listStops, markReview } from "./review.js";
import { createSidebar } from "./sidebar.js";
import { el } from "./svg.js";
import { buildTree } from "./tree.js";
import { applyWords } from "./words.js";

// Set on <body> while the jump modifier is held, to style jump targets.
const JUMPING_CLASS = "jumping";

const FUNCTION_KIND = "function";

// Keys that step through the changes of a review, or a tour's stops.
const NEXT_KEY = "]";
const PREVIOUS_KEY = "[";
const PLAY_KEY = " ";

// Opens and closes the flowchart of the selected function.
const CHART_KEY = "f";

// Switches functions between their code and a summary of it.
const SUMMARY_KEY = "s";

// While playing, a stop stays up long enough to read its caption.
const READ_MS = 2500;
const READ_MS_PER_CHAR = 55;

async function main() {
  const canvas = document.getElementById("canvas");
  const status = document.getElementById("status");
  const caption = document.getElementById("caption");
  const reviewLine = document.getElementById("review");
  const panel = document.getElementById("sidebar");
  const viewport = el("g", {});
  canvas.append(viewport);

  // A click on a step of the flowchart flies to its lines in the code.
  const flow = createFlowPanel(document.getElementById("flow"), fetchOutline, (node, block) => {
    renderer.point(node, block);
    camera.flyTo(node, lineRegion(node, block));
  });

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

  // Shows `next` in place of the current tree, keeping the edit marks.
  function mount(next) {
    const previous = nodes;

    tree = next;
    nodes = indexById(tree);
    carryMarks(previous, nodes);
    plan();

    viewport.replaceChildren();
    renderer = createRenderer(viewport, tree, { source: fetchSource, outline: fetchOutline });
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
    flow.follow(node);
    tell(node);
  }

  // Whether functions show their summary in place of their code.
  let summarizing = false;

  // Gets `node` described in words, once, if a view that shows words is on.
  // Only for the node being looked at: the model takes seconds per function.
  //
  //   select ──► outline ──► model ──► words on the blocks and the flowchart
  async function tell(node) {
    const wanted = summarizing || flow.isOpen();

    if (!wanted || node.kind !== FUNCTION_KIND || node.told !== undefined || node.telling) {
      return;
    }

    node.telling = true;
    node.outline ??= await fetchOutline(node.span);

    if (node.outline.length > 0) {
      status.textContent = `describing ${node.name}…`;
      await putInWords(node);
    }

    node.telling = false;
  }

  async function putInWords(node) {
    try {
      const { purpose, blocks } = await fetchDescription(node.span);

      Object.assign(node, {
        purpose,
        told: applyWords(node.outline, blocks),
        chart: undefined,
      });
      status.textContent = "";
    } catch (error) {
      status.textContent = `no description of ${node.name}: ${error.message}`;
      return;
    }

    renderer.refresh(node);

    if (node === selected) {
      flow.follow(node);
    }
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
    renderer.point(node, isCode ? lines : null);
    show(node);
    camera.flyTo(node, region);
    caption.textContent = say;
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

    if (event.key === CHART_KEY) {
      flow.toggle(selected);
    }

    if (event.key === SUMMARY_KEY) {
      summarizing = renderer.toggleSummary();

      const showing = summarizing ? "summaries" : "code";

      status.textContent = `functions show ${showing} · ${SUMMARY_KEY} to switch`;
    }

    // Either view just came on: put the selected function in words.
    if ((event.key === CHART_KEY || event.key === SUMMARY_KEY) && selected !== null) {
      tell(selected);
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
    caption.textContent = "";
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
        outline: undefined,
        chart: undefined,
        told: undefined,
        purpose: undefined,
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
