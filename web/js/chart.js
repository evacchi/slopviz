// Draws a function's control flow as a flowchart: the same blocks as the
// summary level, with every jump made explicit.
//
//   [let text = read(file)? ⤴]
//              │
//      [for node in nodes] ◄──────────┐
//        each │      └─ done ─► (Ok(moved) ⏎)
//      <let Some(span) = …> ─ continue ┤
//           ok │                       │
//      [moved.push(id)] ───────────────┘
//
// A chart needs more room than the function's box has at the zoom where
// it would help, so it is drawn in a panel of its own, not in the diagram.

import ELK from "../vendor/elk.js";
import { el, text } from "./svg.js";

// Shapes.
const BOX = "box";
const DECISION = "decision";
const TERMINAL = "terminal";

// Chart units, before the chart is scaled into the box.
const CHAR_WIDTH = 7.3;
const STEP_HEIGHT = 28;
const STEP_PADDING = 20;
const DECISION_PADDING = 44;
const DECISION_INSET = 14;
const TERMINAL_RADIUS = 14;
const BOX_RADIUS = 4;
const FONT_SIZE = 12;
const LABEL_FONT_SIZE = 10;
const LABEL_OFFSET = 4;

// Longer labels are cut: wide steps make the whole chart small.
const MAX_LABEL = 36;
const MAX_FLOW_LABEL = 14;
const ELLIPSIS = "…";

// A chart smaller than its panel is not blown up past this.
const MAX_SCALE = 1.4;

// Set on each step's group, to find its block from a click.
const STEP_ATTRIBUTE = "data-step";

const EXIT_MARKS = { return: "⏎", break: "⇥", continue: "↻", fail: "⤴" };
const HEAD_PATH = "M 0 0 L -7 -3 L -7 3 z";

const LAYOUT = {
  "elk.algorithm": "layered",
  "elk.direction": "DOWN",
  "elk.edgeRouting": "ORTHOGONAL",
  "elk.spacing.nodeNode": "26",
  "elk.layered.spacing.nodeNodeBetweenLayers": "26",
  "elk.layered.spacing.edgeNodeBetweenLayers": "14",

  // Keep source order, and treat jumps back to a loop as the back edges.
  "elk.layered.cycleBreaking.strategy": "DEPTH_FIRST",
  "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
};

const elk = new ELK();

// Positions the chart of `blocks`:
//   { width, height, steps: [{ x, y, width, height, … }], flows: [{ points, label }] }
export async function layoutChart(blocks) {
  const { steps, flows } = toChart(blocks);
  const result = await elk.layout({
    id: "chart",
    layoutOptions: LAYOUT,
    children: steps.map(({ id, width }) => ({ id, width, height: STEP_HEIGHT })),
    edges: flows.map((flow, i) => ({ id: `f${i}`, sources: [flow.from], targets: [flow.to] })),
  });

  const placed = new Map(result.children.map((child) => [child.id, child]));

  return {
    width: result.width,
    height: result.height,
    steps: steps.map((step) => ({ ...step, x: placed.get(step.id).x, y: placed.get(step.id).y })),
    flows: (result.edges ?? []).map((edge, i) => ({
      label: flows[i].label,
      points: toPoints(edge.sections[0]),
    })),
  };
}

// Draws `chart` centered in `room` ({ width, height }), scaled down to fit.
// `diff` is the function's changed lines in a review, if any.
export function drawChart(parent, chart, room, diff) {
  const scale = Math.min(room.width / chart.width, room.height / chart.height, MAX_SCALE);
  const x = (room.width - chart.width * scale) / 2;
  const y = (room.height - chart.height * scale) / 2;
  const group = el("g", { class: "chart", transform: `translate(${x},${y}) scale(${scale})` });

  // Arrowheads keep their on-screen size: tell them the scale.
  group.style.setProperty("--s", scale);

  for (const flow of chart.flows) {
    drawFlow(group, flow);
  }

  for (const [i, step] of chart.steps.entries()) {
    const drawn = drawStep(step, diff);

    drawn.setAttribute(STEP_ATTRIBUTE, i);
    group.append(drawn);
  }

  parent.append(group);
}

// The block of the step drawn under a DOM element, if any.
export function blockAt(chart, element) {
  const step = element.closest(`[${STEP_ATTRIBUTE}]`);

  if (step === null) {
    return null;
  }

  return chart.steps[Number(step.getAttribute(STEP_ATTRIBUTE))].block;
}

// Turns the block tree into steps and the flows between them.
function toChart(blocks) {
  const steps = [];
  const flows = [];
  let end = null;

  const add = (block, shape) => {
    const mark = EXIT_MARKS[block.exit];
    // A described block has a title made for a box this size.
    const name = cut(block.title ?? block.label, MAX_LABEL);
    const label = mark === undefined ? name : `${name} ${mark}`;
    const padding = shape === DECISION ? DECISION_PADDING : STEP_PADDING;
    const id = `s${steps.length}`;

    steps.push({ id, label, shape, block, width: label.length * CHAR_WIDTH + padding });

    return id;
  };

  // A null target is the end of the function: nothing to draw.
  const link = (from, to, label = "") => {
    if (to !== null) {
      flows.push({ from, to, label });
    }
  };

  // One shared "return", made when the first early return needs it.
  const returns = () => {
    end ??= add({ kind: "step", label: "return", exit: "return", start: 0, end: 0 }, TERMINAL);

    return end;
  };

  // Where control goes after a block that leaves with `exit`.
  const target = (exit, next, loop) => {
    switch (exit) {
      case "return":
        return returns();
      case "break":
        return loop?.after ?? null;
      case "continue":
        return loop?.head ?? null;
      default:
        return next;
    }
  };

  // Chains `blocks` so the last one leads to `next`. Returns where
  // control enters: built backwards, since each needs its successor.
  const chain = (blocks, next, loop) => {
    let entry = next;

    for (const group of groupBranches(blocks).reverse()) {
      entry = place(group, entry, loop);
    }

    return entry;
  };

  const place = (group, next, loop) => {
    const [block] = group;

    switch (block.kind) {
      case "loop": {
        const head = add(block, BOX);

        link(head, chain(block.children ?? [], head, { head, after: next }), "each");
        link(head, next, "done");

        return head;
      }

      case "guard": {
        const check = add(block, DECISION);

        link(check, next, "ok");
        link(check, target(block.exit, next, loop), block.exit);

        return check;
      }

      case "branch":
        return isMatch(block) ? placeMatch(block, next, loop) : placeIfs(group, next, loop);

      default: {
        // A step that returns ends its path.
        if (block.exit === "return") {
          return add(block, TERMINAL);
        }

        const step = add(block, BOX);
        link(step, target(block.exit, next, loop));

        return step;
      }
    }
  };

  const placeMatch = (block, next, loop) => {
    const check = add(block, DECISION);

    for (const arm of block.children) {
      const after = target(arm.exit, next, loop);
      const entry = chain(arm.children ?? [], after, loop);

      link(check, entry, cut(arm.label, MAX_FLOW_LABEL));
    }

    return check;
  };

  // `if a … else if b … else …`: each check falls to the one after it.
  const placeIfs = (group, next, loop) => {
    let otherwise = next;

    for (const branch of [...group].reverse()) {
      const body = chain(branch.children ?? [], next, loop);

      if (branch.label === ELSE) {
        otherwise = body;
        continue;
      }

      const check = add(branch, DECISION);

      link(check, body, "yes");
      link(check, otherwise, "no");
      otherwise = check;
    }

    return otherwise;
  };

  chain(blocks, null, null);

  // Entry first: steps were made last to first.
  return { steps: steps.reverse(), flows: flows.reverse() };
}

const ELSE = "else";

function isMatch(block) {
  return (block.children ?? []).some((child) => child.kind === "arm");
}

// Groups an `if` with the `else` branches after it; the rest stay alone.
//
//   [step, if a, else if b, else, loop]  ──►  [[step], [if a, else if b, else], [loop]]
function groupBranches(blocks) {
  const groups = [];

  for (const block of blocks) {
    const continues = block.kind === "branch" && block.label.startsWith(ELSE);

    if (continues && groups.length > 0) {
      groups.at(-1).push(block);
      continue;
    }

    groups.push([block]);
  }

  return groups;
}

function toPoints({ startPoint, endPoint, bendPoints = [] }) {
  return [startPoint, ...bendPoints, endPoint];
}

function drawStep(step, diff) {
  const { x, y, width, block } = step;
  const group = el("g", { class: `block ${block.kind}` });

  if (block.exit !== undefined) {
    group.classList.add(`exit-${block.exit}`);
  }

  if (diff.some((lines) => lines.start <= block.end && block.start <= lines.end)) {
    group.classList.add("changed");
  }

  group.append(drawShape(step));
  group.append(
    text(step.label, {
      class: "label centered",
      x: x + width / 2,
      y: y + STEP_HEIGHT / 2,
      "font-size": FONT_SIZE,
    }),
  );

  return group;
}

// A decision is a hexagon: <  >. The rest are boxes.
function drawShape({ x, y, width, shape }) {
  if (shape !== DECISION) {
    const rx = shape === TERMINAL ? TERMINAL_RADIUS : BOX_RADIUS;

    return el("rect", { x, y, width, height: STEP_HEIGHT, rx });
  }

  const right = x + width;
  const middle = y + STEP_HEIGHT / 2;
  const bottom = y + STEP_HEIGHT;
  const points = [
    [x, middle],
    [x + DECISION_INSET, y],
    [right - DECISION_INSET, y],
    [right, middle],
    [right - DECISION_INSET, bottom],
    [x + DECISION_INSET, bottom],
  ];

  return el("polygon", { points: points.map((point) => point.join(",")).join(" ") });
}

function drawFlow(parent, { points, label }) {
  const d = points.map((point, i) => `${i === 0 ? "M" : "L"} ${point.x} ${point.y}`).join(" ");

  parent.append(el("path", { class: "edge", d }));

  // Aim the arrowhead along the last segment.
  const tip = points.at(-1);
  const before = points.at(-2);
  const angle = (Math.atan2(tip.y - before.y, tip.x - before.x) * 180) / Math.PI;
  const anchor = el("g", { transform: `translate(${tip.x},${tip.y}) rotate(${angle})` });

  anchor.append(el("path", { class: "head", d: HEAD_PATH }));
  parent.append(anchor);

  if (label === "" || label === undefined) {
    return;
  }

  const [start] = points;

  parent.append(
    text(label, {
      class: "flow-label",
      x: start.x + LABEL_OFFSET,
      y: start.y + 2 * LABEL_OFFSET,
      "font-size": LABEL_FONT_SIZE,
    }),
  );
}

// e.g. cut("let text = read(file)?;", 10) is "let text …"
function cut(label, length) {
  if (label.length <= length) {
    return label;
  }

  return `${label.slice(0, length - 1)}${ELLIPSIS}`;
}
