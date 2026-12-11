#!/bin/sh
# Rebuilds the bundles in this directory, so the viewer works offline.
# Run after changing a version below; needs npm and network access.
#
#   npm packages ──► esbuild ──► elk.js, d3.js, highlight.js (ESM)
#
# Licences: elkjs EPL-2.0, d3-* ISC, highlight.js BSD-3-Clause.
set -eu

OUT=$(cd "$(dirname "$0")" && pwd)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

cd "$WORK"
echo '{"private": true, "type": "module"}' > package.json

npm install --silent --no-audit --no-fund \
  elkjs@0.9.3 \
  d3-interpolate@3.0.2 d3-selection@3.0.1 d3-zoom@3.0.1 \
  highlight.js@11.10.0 \
  esbuild@0.28.2

cat > elk.js <<'JS'
export { default } from "elkjs/lib/elk.bundled.js";
JS

cat > d3.js <<'JS'
export { interpolateZoom } from "d3-interpolate";
export { select } from "d3-selection";
export { zoom, zoomIdentity, zoomTransform } from "d3-zoom";
JS

cat > highlight.js <<'JS'
export { default } from "highlight.js/lib/core";
export { default as rust } from "highlight.js/lib/languages/rust";
JS

# elkjs only needs `web-worker` under Node.
npx esbuild elk.js d3.js highlight.js \
  --bundle --format=esm --minify \
  --external:web-worker \
  --outdir="$OUT"
