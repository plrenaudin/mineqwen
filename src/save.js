// World persistence via localStorage: block edits + player state.

// v2: the world got twice as tall (and the sea twice as deep), so every saved
// position and edit from v1 would now be buried in a mountain or floating over
// the sea. Old saves are simply not read.
const KEY = 'mineqwhen-save-v2';

const EDIT_KEY_RE = /^-?\d+,-?\d+,-?\d+$/;

/**
 * Normalise the edits payload of a save into [key, id] pairs.
 * Saves store edits as an array of pairs; tolerate plain objects too, and
 * drop malformed entries so one corrupt row can never wipe the whole save.
 */
export function parseEdits(raw) {
  const out = [];
  const entries = Array.isArray(raw) ? raw : Object.entries(raw || {});
  for (const entry of entries) {
    if (!Array.isArray(entry) || entry.length !== 2) continue;
    const [k, v] = entry;
    if (typeof k !== 'string' || !EDIT_KEY_RE.test(k)) continue;
    if (!Number.isInteger(v) || v < 0 || v > 255) continue;
    out.push([k, v]);
  }
  return out;
}

export function loadSave() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const save = JSON.parse(raw);
    if (typeof save.seed !== 'number' || typeof save.edits !== 'object') return null;
    return save;
  } catch (e) {
    return null;
  }
}

export function writeSave(save) {
  try {
    localStorage.setItem(KEY, JSON.stringify(save));
    return true;
  } catch (e) {
    return false;
  }
}

export function clearSave() {
  try {
    localStorage.removeItem(KEY);
  } catch (e) { /* ignore */ }
}