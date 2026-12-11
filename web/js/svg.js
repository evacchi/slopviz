// Small helpers to build SVG elements.

const SVG_NS = "http://www.w3.org/2000/svg";

export function el(tag, attrs) {
  const element = document.createElementNS(SVG_NS, tag);

  for (const [name, value] of Object.entries(attrs)) {
    element.setAttribute(name, value);
  }

  return element;
}

export function text(content, attrs, tag = "text") {
  const element = el(tag, attrs);
  element.textContent = content;

  return element;
}
