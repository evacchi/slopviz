// The only module that knows the data comes over HTTP.
// Under Tauri, these become command invocations.

const GRAPH_URL = "/graph";
const SOURCE_URL = "/source";

export async function fetchGraph() {
  const response = await get(GRAPH_URL);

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

async function get(url) {
  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(`${url}: ${response.status}`);
  }

  return response;
}
