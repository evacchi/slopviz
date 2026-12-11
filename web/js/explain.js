// The explain panel: what the selected function or type does, in the
// language model's words, beside the diagram.
//
//   d ──► toggle(node) ──► description ──► purpose + steps
//   selecting another node while open explains that one
//   click on a step ──► onPick(node, lines)
//
//   ┌ main ─────────────────────────────────┐
//   │ Routes a command-line request.        │
//   │ 1. serve: run the server.      76–89  │
//   │ 2. focus, touch: send it on.   91–95  │
//   └───────────────────────────────────────┘
//
// Only the selected node is explained: the model takes seconds each time.

const OPEN_CLASS = "open";
const ACTIVE_CLASS = "active";

// On a step covering lines that differ, in a review.
const CHANGED_CLASS = "changed";

const NOTHING = "select a function or a type to have it explained";
const WAITING = "asking the model…";
const HINT = "d to close · click a step to see its lines";

// `loadDescription(span)` resolves to { purpose, steps: [{ says, lines }] }.
export function createExplainPanel(element, loadDescription, onPick) {
  const heading = document.createElement("div");
  const body = document.createElement("div");

  heading.className = "heading";
  body.className = "body";
  element.append(heading, body);

  // Bumped on every request, so a late answer for an earlier node is dropped.
  let request = 0;

  function isOpen() {
    return element.classList.contains(OPEN_CLASS);
  }

  function toggle(node) {
    if (isOpen()) {
      element.classList.remove(OPEN_CLASS);
      return;
    }

    element.classList.add(OPEN_CLASS);
    follow(node);
  }

  // Explains `node` if the panel is open and the node has code.
  async function follow(node) {
    if (!isOpen()) {
      return;
    }

    const id = ++request;

    if (node === null || node.span === null) {
      heading.textContent = HINT;
      body.replaceChildren(note(NOTHING));
      return;
    }

    heading.textContent = `${node.name} · ${HINT}`;
    body.replaceChildren(note(WAITING));

    try {
      node.description ??= await loadDescription(node.span);
    } catch (error) {
      if (id === request) {
        body.replaceChildren(note(error.message));
      }

      return;
    }

    if (id === request) {
      body.replaceChildren(...draw(node));
    }
  }

  function draw(node) {
    const purpose = document.createElement("p");
    const steps = document.createElement("ol");

    purpose.className = "purpose";
    purpose.textContent = node.description.purpose;

    for (const step of node.description.steps) {
      steps.append(drawStep(node, step, steps));
    }

    return [purpose, steps];
  }

  function drawStep(node, step, list) {
    const item = document.createElement("li");
    const where = document.createElement("span");

    where.className = "where";
    where.textContent = step.lines.map(({ start, end }) => `${start}–${end}`).join(", ");
    item.append(step.says, " ", where);

    if (isChanged(step, node)) {
      item.classList.add(CHANGED_CLASS);
    }

    item.addEventListener("click", () => {
      list.querySelector(`.${ACTIVE_CLASS}`)?.classList.remove(ACTIVE_CLASS);
      item.classList.add(ACTIVE_CLASS);
      onPick(node, step.lines);
    });

    return item;
  }

  return { toggle, follow };
}

function note(message) {
  const paragraph = document.createElement("p");

  paragraph.className = "note";
  paragraph.textContent = message;

  return paragraph;
}

function isChanged(step, node) {
  return step.lines.some((lines) =>
    (node.diff ?? []).some((changed) => changed.start <= lines.end && lines.start <= changed.end),
  );
}
