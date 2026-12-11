// Draws a function's control flow as nested blocks: the level between
// its name and its code. Blocks stack in source order; a row is one
// leaf block or one container header.
//
//   ┌ refresh_file ──────────────────┐
//   │ let text = read(file)?      ⤴  │   step that may fail
//   │ ┌ for node in in_file ───────┐ │   loop, open
//   │ │ let Some(span) = …      ↻  │ │   guard that skips
//   │ │ ▒▒ for reference in … ▒▒▒  │ │   loop, still closed
//   │ └────────────────────────────┘ │
//   │ Ok(moved)                   ⏎  │
//   └────────────────────────────────┘
//
// Rows are taller than code lines, since a block folds several lines,
// so the summary is readable before the code is. A container opens once
// its rows are; until then it is one box with one big label, like a
// closed module.

import { CODE } from "./layout.js";
import { el, text } from "./svg.js";

// A label is legible once its row is this tall on screen, in px.
const ROW_PX = 11;

// Sizes relative to a row's height.
const FONT_RATIO = 0.55;
const GAP_RATIO = 0.12;
const INDENT_RATIO = 0.6;
const PAD_RATIO = 0.35;

// Monospace glyphs are ~0.6em wide.
const GLYPH_RATIO = 0.6;

const ELLIPSIS = "…";
const EXIT_MARKS = { return: "⏎", break: "⇥", continue: "↻", fail: "⤴" };

// Set on a block holding lines that differ, in a review.
const CHANGED_CLASS = "changed";

// How to draw `blocks` at `scale` (screen px per unit of the node).
// Null when no label would be legible yet.
//
// `key` changes exactly when the drawing would: redraw only then.
export function planSummary(node, blocks, scale) {
  const rows = countRows(blocks);

  if (rows === 0) {
    return null;
  }

  const rowHeight = (node.height - CODE.header - CODE.padding) / rows;
  const rowPx = rowHeight * scale;
  const tallest = Math.max(...blocks.map(countRow));

  if (tallest * rowPx < ROW_PX) {
    return null;
  }

  const open = [];
  decide(blocks, rowPx, open);

  return { rowHeight, rowPx, key: open.join("") };
}

export function drawSummary(parent, node, blocks, plan) {
  const frame = {
    node,
    rowHeight: plan.rowHeight,
    rowPx: plan.rowPx,
  };

  drawBlocks(parent, blocks, frame, CODE.padding, CODE.header, node.width - 2 * CODE.padding);
}

function countRows(blocks) {
  return blocks.reduce((sum, block) => sum + countRow(block), 0);
}

// A container takes a header row, then its children's rows.
function countRow(block) {
  return 1 + countRows(block.children ?? []);
}

// A container is open when its tallest child has a legible label.
function isOpen(block, rowPx) {
  const children = block.children ?? [];

  if (children.length === 0) {
    return false;
  }

  return Math.max(...children.map(countRow)) * rowPx >= ROW_PX;
}

// Records, in drawing order, which containers are open.
function decide(blocks, rowPx, open) {
  for (const block of blocks) {
    if ((block.children ?? []).length === 0) {
      continue;
    }

    const opened = isOpen(block, rowPx);
    open.push(opened ? "1" : "0");

    if (opened) {
      decide(block.children, rowPx, open);
    }
  }
}

function drawBlocks(parent, blocks, frame, x, y, width) {
  const { rowHeight, rowPx } = frame;
  const gap = rowHeight * GAP_RATIO;
  let top = y;

  for (const block of blocks) {
    const height = countRow(block) * rowHeight;
    const group = el("g", { class: `block ${block.kind}` });

    if (block.exit !== undefined) {
      group.classList.add(`exit-${block.exit}`);
    }

    if (isChanged(block, frame.node)) {
      group.classList.add(CHANGED_CLASS);
    }

    group.append(el("rect", { x, y: top, width, height: height - gap, rx: rowHeight * GAP_RATIO }));
    parent.append(group);

    if (isOpen(block, rowPx)) {
      const indent = rowHeight * INDENT_RATIO;

      group.classList.add("open");
      group.append(drawLabel(block, x, top, width, rowHeight, rowHeight));
      drawBlocks(group, block.children, frame, x + indent, top + rowHeight, width - indent - gap);
    } else {
      group.append(drawLabel(block, x, top, width, height - gap, rowHeight));
    }

    top += height;
  }
}

// Left-aligned. A closed container's label grows with its box; a label
// too long for its row is cut, since shrinking it would make it unreadable.
function drawLabel(block, x, y, width, height, rowHeight) {
  const mark = EXIT_MARKS[block.exit] ?? "";
  const pad = rowHeight * PAD_RATIO;
  const room = width - 2 * pad;
  const rowFont = rowHeight * FONT_RATIO;
  const fitted = room / ((block.label.length + mark.length + 1) * GLYPH_RATIO);
  const fontSize = Math.max(rowFont, Math.min(height * FONT_RATIO, fitted));
  const fits = Math.floor(room / (fontSize * GLYPH_RATIO)) - mark.length - 1;

  return text(`${cut(block.label, fits)} ${mark}`, {
    class: "label",
    x: x + pad,
    y: y + height / 2,
    "font-size": fontSize,
  });
}

// e.g. cut("let text = read(file)?;", 10) is "let text …"
function cut(label, length) {
  if (label.length <= length) {
    return label;
  }

  return `${label.slice(0, Math.max(0, length - 1))}${ELLIPSIS}`;
}

function isChanged(block, node) {
  return (node.diff ?? []).some((lines) => lines.start <= block.end && block.start <= lines.end);
}
