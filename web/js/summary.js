// Draws what a function does, in the language model's words, in place
// of its code: its purpose, then its steps.
//
//   ┌ refresh_file ──────────────────────┐
//   │ Refreshes a file's items after an  │   purpose, bold
//   │ edit and reports which moved.      │
//   │ ┌────────────────────────────────┐ │
//   │ │ 1. Read the file and group its │ │   a step, wrapped
//   │ │    items by name.              │ │
//   │ └────────────────────────────────┘ │
//   │ ┌────────────────────────────────┐ │
//   │ │ 2. Match each node to an item. │ │
//   │ └────────────────────────────────┘ │
//   └────────────────────────────────────┘
//
// The box keeps the size of the code it replaces. The words take the
// largest font that fits it, so a few sentences read from much further
// out than the lines they stand for.

import { CODE } from "./layout.js";
import { el, text } from "./svg.js";

// The words are legible once their font is this tall on screen, in px.
const FONT_PX = 7;

// Sizes relative to the font size. Monospace glyphs are ~0.6em wide.
const GLYPH_RATIO = 0.6;
const LINE_RATIO = 1.35;
const GAP_RATIO = 0.5;
const PAD_RATIO = 0.45;
const CORNER_RATIO = 0.3;

// Narrower than this, wrapping leaves a word or two per line.
const MIN_COLUMNS = 16;

// Halvings of the font size range when fitting: plenty for sub-pixel.
const FIT_ROUNDS = 16;

// Set on a step covering lines that differ, in a review.
const CHANGED_CLASS = "changed";

// How to draw `description` in `node`'s box, or null when its words
// would not be legible at `scale` (screen px per unit of the node).
export function planSummary(node, description, scale) {
  const plan = fit(node, description);

  return plan.fontSize * scale >= FONT_PX ? plan : null;
}

export function drawSummary(parent, node, plan) {
  const { fontSize, width, purpose, steps } = plan;
  const lineHeight = fontSize * LINE_RATIO;
  const pad = fontSize * PAD_RATIO;
  const x = CODE.padding;
  let y = CODE.header;

  y = drawLines(parent, purpose, x, y, fontSize, "purpose");

  for (const step of steps) {
    y += fontSize * GAP_RATIO;

    const group = el("g", { class: "block step" });
    const height = step.lines.length * lineHeight + 2 * pad;

    if (isChanged(step.of, node)) {
      group.classList.add(CHANGED_CLASS);
    }

    group.append(el("rect", { x, y, width, height, rx: fontSize * CORNER_RATIO }));
    drawLines(group, step.lines, x + pad, y + pad, fontSize, "label");
    parent.append(group);

    y += height;
  }
}

// The largest font at which the words fit the box, by bisection:
// a larger font always needs more room.
function fit(node, description) {
  const width = node.width - 2 * CODE.padding;
  const height = node.height - CODE.header - CODE.padding;
  let small = 0;
  let large = height;
  let best = wrapAll(description, width, Number.EPSILON);

  for (let round = 0; round < FIT_ROUNDS; round++) {
    const fontSize = (small + large) / 2;
    const plan = wrapAll(description, width, fontSize);

    if (plan !== null && plan.height <= height) {
      best = plan;
      small = fontSize;
    } else {
      large = fontSize;
    }
  }

  return best;
}

// The words wrapped at `fontSize`, and the height they take. Null when
// the box is too narrow for that font.
function wrapAll(description, width, fontSize) {
  const pad = fontSize * PAD_RATIO;
  const columns = Math.floor(width / (fontSize * GLYPH_RATIO));
  const stepColumns = Math.floor((width - 2 * pad) / (fontSize * GLYPH_RATIO));

  if (stepColumns < MIN_COLUMNS) {
    return null;
  }

  const lineHeight = fontSize * LINE_RATIO;
  const purpose = wrap(description.purpose, columns, "");
  const steps = description.steps.map((step, index) => ({
    of: step,
    lines: wrap(step.says, stepColumns, `${index + 1}. `),
  }));
  const stepsHeight = steps.reduce(
    (sum, step) => sum + fontSize * GAP_RATIO + step.lines.length * lineHeight + 2 * pad,
    0,
  );

  return { fontSize, width, purpose, steps, height: purpose.length * lineHeight + stepsHeight };
}

// Breaks `words` into lines of at most `columns` characters. `lead`
// starts the first line; the others are indented by its width.
//   wrap("Read the file and parse it.", 14, "1. ")
//   is ["1. Read the", "   file and", "   parse it."]
function wrap(words, columns, lead) {
  const indent = " ".repeat(lead.length);
  const lines = [];
  let line = lead;

  for (const word of words.split(/\s+/)) {
    const isEmpty = line.length === lead.length;

    if (!isEmpty && line.length + 1 + word.length > columns) {
      lines.push(line);
      line = indent;
    }

    line += line.length === lead.length ? word : ` ${word}`;
  }

  lines.push(line);

  return lines;
}

// Draws `lines` downwards from `y`. Returns where the next thing goes.
function drawLines(parent, lines, x, y, fontSize, className) {
  const lineHeight = fontSize * LINE_RATIO;

  lines.forEach((line, index) => {
    const attrs = {
      class: className,
      x,
      y: y + (index + 0.5) * lineHeight,
      "font-size": fontSize,
      "xml:space": "preserve",
    };

    parent.append(text(line, attrs));
  });

  return y + lines.length * lineHeight;
}

function isChanged(step, node) {
  return step.lines.some((lines) =>
    (node.diff ?? []).some((changed) => changed.start <= lines.end && lines.start <= changed.end),
  );
}
