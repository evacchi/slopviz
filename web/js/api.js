// The only module that knows the data comes over HTTP.
// Under Tauri, these become command invocations.

const GRAPH_URL = "/graph";

export async function fetchGraph() {
  const response = await fetch(GRAPH_URL);

  if (!response.ok) {
    throw new Error(`${GRAPH_URL}: ${response.status}`);
  }

  return response.json();
}
