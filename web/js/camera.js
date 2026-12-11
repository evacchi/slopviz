// Owns pan/zoom. Wraps d3-zoom and adds moves to a given node.
//
//   wheel / drag ──► d3-zoom ──► onMove(transform, size)
//   refresh()              redraw at the current position
//   jumpTo(node)           instant
//   flyTo(node, region)    animated: zooms out, pans, zooms back in

import { interpolateZoom } from "https://esm.sh/d3-interpolate@3";
import { select } from "https://esm.sh/d3-selection@3";
import { zoom, zoomIdentity, zoomTransform } from "https://esm.sh/d3-zoom@3";

// How far out one can zoom, relative to the whole tree fitting.
const MIN_ZOOM_OUT = 0.5;

// How large the deepest leaf can get. Its label is ~13px at 1.
const MAX_LEAF_ZOOM = 4;

// Share of the window a focused node fills.
const FIT_RATIO = 0.94;

// Zoom at which a focused leaf stops growing, so its code stays readable.
const READING_ZOOM = 1.1;

const MAX_FLIGHT_MS = 1200;

export function createCamera(canvas, root, onMove) {
  // Bumped to cancel the flight in progress.
  let flight = 0;

  const behavior = zoom()
    .on("start", (event) => {
      // The user grabbed the view: let go of it.
      if (event.sourceEvent !== null) {
        flight++;
      }
    })
    .on("zoom", (event) => onMove(event.transform, size()));

  const selection = select(canvas).call(behavior).on("dblclick.zoom", null);
  const home = toTransform(viewOf(root, size()), size());

  behavior.scaleExtent([home.k * MIN_ZOOM_OUT, MAX_LEAF_ZOOM / smallestScale(root)]);

  function size() {
    const { width, height } = canvas.getBoundingClientRect();

    return { width, height };
  }

  function apply(view, window) {
    selection.call(behavior.transform, toTransform(view, window));
  }

  function jumpTo(node) {
    flight++;
    apply(viewOf(node, size()), size());
  }

  // `region` is an optional { y, height } inside the node to center on.
  function flyTo(node, region = null) {
    const window = size();
    const path = interpolateZoom(currentView(canvas, window), viewOf(node, window, region));
    const duration = Math.min(path.duration, MAX_FLIGHT_MS);
    const id = ++flight;
    const started = performance.now();

    function frame(now) {
      if (id !== flight) {
        return;
      }

      const progress = duration === 0 ? 1 : Math.min(1, (now - started) / duration);

      apply(path(progress), window);

      if (progress < 1) {
        requestAnimationFrame(frame);
      }
    }

    requestAnimationFrame(frame);
  }

  // Re-sends the current transform, e.g. after the scene was replaced.
  function refresh() {
    onMove(zoomTransform(canvas), size());
  }

  return { jumpTo, flyTo, refresh };
}

// A view is [centerX, centerY, width] in world units, as d3 expects.
function currentView(canvas, window) {
  const transform = zoomTransform(canvas);

  return [
    (window.width / 2 - transform.x) / transform.k,
    (window.height / 2 - transform.y) / transform.k,
    window.width / transform.k,
  ];
}

function toTransform([centerX, centerY, width], window) {
  const k = window.width / width;

  return zoomIdentity
    .translate(window.width / 2 - centerX * k, window.height / 2 - centerY * k)
    .scale(k);
}

// The view that shows `node`: fitted, or part of it when it is a long
// function: the given region, else its top.
function viewOf(node, window, region = null) {
  const width = node.width * node.absScale;
  const height = node.height * node.absScale;
  const fit = FIT_RATIO * Math.min(window.width / width, window.height / height);
  const isLeaf = node.children.length === 0;
  const k = isLeaf ? Math.min(fit, READING_ZOOM / node.absScale) : fit;

  const margin = ((1 - FIT_RATIO) / 2) * window.height;
  const overflows = height * k > window.height - 2 * margin;
  const centerY = !overflows
    ? node.absY + height / 2
    : region !== null
      ? node.absY + (region.y + region.height / 2) * node.absScale
      : node.absY + (window.height / 2 - margin) / k;

  return [node.absX + width / 2, centerY, window.width / k];
}

// Scale of the most deeply shrunk node.
function smallestScale(node) {
  return Math.min(node.absScale, ...node.children.map(smallestScale));
}
