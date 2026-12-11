// The only module that knows the data comes over HTTP.
// Under Tauri, these become command invocations.

const GRAPH_URL = "/graph";
const SOURCE_URL = "/source";
const DESCRIBE_URL = "/describe";
const EVENTS_URL = "/events";
const DIFF_URL = "/diff";
const TOUR_URL = "/tour";

// Calls `onUpdate` for every update the server pushes, e.g.
//   { type: "focus", id: "swim::node", lines: null, say: "…", changed: false }
export function subscribe(onUpdate) {
  const stream = new EventSource(EVENTS_URL);

  stream.addEventListener("message", (event) => onUpdate(JSON.parse(event.data)));
}

export async function fetchGraph() {
  const response = await get(GRAPH_URL);

  return response.json();
}

// What changed since the revision under review, e.g.
//   { base: "main", changes: [{ id: "swim::node", lines: [] }] }
export async function fetchDiff() {
  const response = await get(DIFF_URL);

  return response.json();
}

// The tour being played, or null, e.g.
//   { title: "Add retries", stops: [{ id: "swim::node", lines: null, say: "…" }] }
export async function fetchTour() {
  const response = await get(TOUR_URL);

  return response.json();
}

// The source lines covered by `span`, as one string.
export async function fetchSource(span) {
  const query = new URLSearchParams({
    file: span.file,
    start: span.start,
    end: span.end,
  });
  const response = await get(`${SOURCE_URL}?${query}`);

  return response.text();
}

// The code at `span` in words, from the language model, e.g.
//   { purpose: "Routes a command-line request.",
//     steps: [{ says: "serve: run the server.", lines: [{ start: 76, end: 89 }] }] }
//
// The model takes seconds, so the same code is asked about once, and
// few questions are out at a time:
//
//   fetchDescription ──► asked before? ──yes──► the same promise
//                             └─no──► wait for a free slot ──► GET
export function fetchDescription(span) {
  const key = `${span.file}:${span.start}:${span.end}`;

  if (!asked.has(key)) {
    const answer = whenFree(() => describe(span));

    // A failure is not remembered: the next look asks again.
    answer.catch(() => asked.delete(key));
    asked.set(key, answer);
  }

  return asked.get(key);
}

// Descriptions asked for, answered or not, by span.
const asked = new Map();

// Questions to the model at a time, and those waiting for a slot.
const MAX_ASKING = 3;
const waiting = [];
let asking = 0;

// Runs `ask` once fewer than MAX_ASKING questions are out.
async function whenFree(ask) {
  if (asking >= MAX_ASKING) {
    await new Promise((free) => waiting.push(free));
  }

  asking++;

  try {
    return await ask();
  } finally {
    asking--;
    waiting.shift()?.();
  }
}

async function describe(span) {
  const query = new URLSearchParams({
    file: span.file,
    start: span.start,
    end: span.end,
  });
  const response = await fetch(`${DESCRIBE_URL}?${query}`);

  // The body says why, e.g. that the API key is not set.
  if (!response.ok) {
    throw new Error(await response.text());
  }

  return response.json();
}

async function get(url) {
  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(`${url}: ${response.status}`);
  }

  return response;
}
