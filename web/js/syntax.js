// Driver for highlight.js. Turns Rust source into tokens per line,
// so callers never see its HTML output.
//
//   "let x = 1;"  ──►  [[{ text: "let", kind: "hljs-keyword" }, …]]

import hljs from "https://esm.sh/highlight.js@11.10.0/lib/core";
import rust from "https://esm.sh/highlight.js@11.10.0/lib/languages/rust";

const LANGUAGE = "rust";

hljs.registerLanguage(LANGUAGE, rust);

// One list of { text, kind } per source line. `kind` is "" for plain text.
export function tokenize(source) {
  const template = document.createElement("template");
  template.innerHTML = hljs.highlight(source, { language: LANGUAGE }).value;

  const lines = [[]];
  collect(template.content, "", lines);

  return lines;
}

// Flattens nested <span>s: the innermost class wins.
function collect(parent, kind, lines) {
  for (const child of parent.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) {
      append(child.data, kind, lines);
      continue;
    }

    collect(child, child.className, lines);
  }
}

// A token may span lines, e.g. a block comment: split it at each newline.
function append(text, kind, lines) {
  for (const [i, part] of text.split("\n").entries()) {
    if (i > 0) {
      lines.push([]);
    }

    if (part !== "") {
      lines.at(-1).push({ text: part, kind });
    }
  }
}
