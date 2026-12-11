// Puts the model's words on a function's blocks.
//
//   blocks (from the parser)        words (from the model, depth first)
//   step  "let text = read(…)?"     0: "Reads the file and parses it."
//   loop  "for item in found"       1: "Groups the items by name."
//   └ step "by_label.insert(…)"     2: minor
//
// The result has the same shape, labelled in sentences, without the
// bookkeeping the model marked as minor.

// `words` holds one { title, says, minor } per block, in depth-first order.
export function applyWords(blocks, words) {
  let next = 0;

  const tell = (list) =>
    list
      .map((block) => {
        const { title, says, minor } = words[next++];

        return { ...block, label: says, title, minor, children: tell(block.children ?? []) };
      })
      // A minor container stays: what it holds may matter.
      .filter((block) => !block.minor || block.children.length > 0);

  return tell(blocks);
}

// The blocks to draw for `node`: in words once it is described, led by
// its purpose; in code until then.
export function blocksOf(node) {
  if (node.told === undefined) {
    return node.outline;
  }

  return [{ kind: "purpose", label: node.purpose, start: 0, end: 0, children: [] }, ...node.told];
}
