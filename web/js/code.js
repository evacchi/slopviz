// Draws a function's source inside its box: line numbers, highlighted
// tokens, and jump targets for names that refer to other nodes.
//
//   190  pub fn new(id: NodeId) -> Self {
//   191      Self::with_capacity(id, MAX)
//                  └─ data-target="swim::node::…with_capacity()."

import { CODE, lineRegion } from "./layout.js";
import { el, text } from "./svg.js";
import { tokenize } from "./syntax.js";

const REMOVED = "removed";

// Thickness of the rule that stands for removed lines.
const REMOVED_RULE = 3;

export function drawCode(parent, node, source) {
  const refs = refsByLine(node.refs ?? []);

  for (const lines of node.diff ?? []) {
    parent.append(drawDiff(node, lines));
  }

  if (node.lines !== undefined) {
    parent.append(drawChanged(node));
  }

  for (const lines of node.pointed ?? []) {
    parent.append(drawPointed(node, lines));
  }

  for (const [i, tokens] of tokenize(source).entries()) {
    const line = node.span.start + i;
    const y = CODE.header + (i + 0.5) * CODE.lineHeight;
    const number = String(line).padStart(CODE.gutter - 2);
    const row = el("text", {
      class: "code",
      x: CODE.padding + CODE.gutter * CODE.charWidth,
      y,
    });

    for (const segment of segments(tokens, refs.get(line) ?? [])) {
      row.append(drawSegment(segment));
    }

    parent.append(text(number, { class: "line-number", x: CODE.padding, y }));
    parent.append(row);
  }
}

// A band behind the lines an agent just edited.
function drawChanged(node) {
  const { y, height } = lineRegion(node, node.lines);

  return el("rect", { class: "changed-lines", x: 0, y, width: node.width, height });
}

// A band behind lines a tour stop or a step of an explanation points at.
function drawPointed(node, lines) {
  const { y, height } = lineRegion(node, lines);

  return el("rect", { class: "pointed-lines", x: 0, y, width: node.width, height });
}

// A band behind lines that differ from the revision under review.
// Removed lines are gone, so they show as a rule where they were:
//
//   12  let a = 1;     ░░ added
//   13  let b = 2;     ░░
//   14  call(a);
//   ───────────────    removed after line 14
function drawDiff(node, lines) {
  const { y, height } = lineRegion(node, lines);
  const band = { class: `diff-lines ${lines.kind}`, x: 0, y, width: node.width, height };

  if (lines.kind === REMOVED) {
    band.y = y + height - REMOVED_RULE / 2;
    band.height = REMOVED_RULE;
  }

  return el("rect", band);
}

// Line -> its refs, sorted by column.
function refsByLine(refs) {
  const byLine = new Map();

  for (const ref of refs) {
    if (!byLine.has(ref.line)) {
      byLine.set(ref.line, []);
    }

    byLine.get(ref.line).push(ref);
  }

  for (const list of byLine.values()) {
    list.sort((a, b) => a.start - b.start);
  }

  return byLine;
}

// Cuts the tokens wherever a ref starts or ends, so each piece has
// one highlight kind and at most one target.
//
//   tokens:  [self.][handler][.subscribe()]
//   refs:                      └────────┘
//   result:  [self.][handler][.][subscribe→target][()]
function segments(tokens, refs) {
  const result = [];
  let offset = 0;

  for (const token of tokens) {
    const end = offset + token.text.length;
    const piece = (from, to, target) => ({
      text: token.text.slice(from - offset, to - offset),
      kind: token.kind,
      target,
    });
    let cursor = offset;

    for (const ref of refs) {
      const from = Math.max(ref.start, cursor);
      const to = Math.min(ref.end, end);

      if (from >= to) {
        continue;
      }

      if (from > cursor) {
        result.push(piece(cursor, from, null));
      }

      result.push(piece(from, to, ref.to));
      cursor = to;
    }

    if (cursor < end) {
      result.push(piece(cursor, end, null));
    }

    offset = end;
  }

  return result;
}

function drawSegment(segment) {
  const span = text(segment.text, {}, "tspan");

  if (segment.kind !== "") {
    span.setAttribute("class", segment.kind);
  }

  if (segment.target !== null) {
    span.classList.add("ref");
    span.dataset.target = segment.target;
  }

  return span;
}
