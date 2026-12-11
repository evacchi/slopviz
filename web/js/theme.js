// The viewer's look, and the effects that only one look has.
//
//   clean   calm, follows the system's light or dark setting
//   neon    80s wireframe: glowing outlines on black, typed captions
//
//   t ──► toggle() ──► <html data-theme="neon"> ──► style.css does the rest
//
// The choice is remembered across visits.

const CLEAN = "clean";
const NEON = "neon";
const STORAGE_KEY = "viz.theme";

// Delay between two characters of a typed caption, in ms.
const TYPING_MS = 14;

export function createTheme(root) {
  let current = localStorage.getItem(STORAGE_KEY) === NEON ? NEON : CLEAN;

  function apply() {
    root.dataset.theme = current;
    localStorage.setItem(STORAGE_KEY, current);
  }

  // Switches the look. Returns the name of the new one.
  function toggle() {
    current = current === NEON ? CLEAN : NEON;
    apply();

    return current;
  }

  // Whether captions appear one character at a time.
  function isTyped() {
    return current === NEON;
  }

  apply();

  return { toggle, isTyped };
}

// Writes text into `element`: at once, or typed out when `isTyped()`.
// A new text replaces one still being typed.
export function createCaption(element, isTyped) {
  let timer = null;

  function set(words) {
    clearInterval(timer);

    if (!isTyped() || words === "") {
      element.textContent = words;
      return;
    }

    let shown = 0;

    element.textContent = "";
    timer = setInterval(() => {
      shown++;
      element.textContent = words.slice(0, shown);

      if (shown >= words.length) {
        clearInterval(timer);
      }
    }, TYPING_MS);
  }

  return { set };
}
