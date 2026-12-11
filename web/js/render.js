// Draws a positioned tree as nested SVG groups.
// Each group is translated to its node, so children use local coordinates.

const SVG_NS = "http://www.w3.org/2000/svg";
const LABEL_INSET = 14;
const CONTAINER_LABEL_Y = 22;

export function render(parent, tree) {
  const group = drawNode(parent, tree);

  // Edges are owned by the root, so they share its coordinate space.
  for (const edge of tree.edges ?? []) {
    drawEdge(group, edge);
  }
}

function drawNode(parent, node) {
  const group = el("g", {
    class: `node ${node.kind}`,
    transform: `translate(${node.x},${node.y})`,
  });
  const children = node.children ?? [];
  const isLeaf = children.length === 0;

  group.append(el("rect", { width: node.width, height: node.height }));

  const label = el("text", {
    x: LABEL_INSET,
    y: isLeaf ? node.height / 2 : CONTAINER_LABEL_Y,
  });
  label.textContent = node.name;
  group.append(label);

  for (const child of children) {
    drawNode(group, child);
  }

  parent.append(group);

  return group;
}

function drawEdge(parent, edge) {
  for (const section of edge.sections ?? []) {
    const points = [
      section.startPoint,
      ...(section.bendPoints ?? []),
      section.endPoint,
    ];
    const d = points
      .map((point, i) => `${i === 0 ? "M" : "L"} ${point.x} ${point.y}`)
      .join(" ");

    parent.append(el("path", { class: "edge", d }));
  }
}

function el(tag, attrs) {
  const element = document.createElementNS(SVG_NS, tag);

  for (const [name, value] of Object.entries(attrs)) {
    element.setAttribute(name, value);
  }

  return element;
}
