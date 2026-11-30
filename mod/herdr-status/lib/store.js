/**
 * Persisted notification state for the panel's `.logs/ledger.json`.
 *
 * Phase 1 stores only the notified set: notification key to the first time it
 * was reported. Parsing is deliberately tolerant so a missing, truncated, or
 * hand-edited file just starts the set empty.
 */

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

/** @returns {{version: 1, notified: Record<string, number>}} */
export function emptyStore() {
  return { version: 1, notified: {} };
}

function normalizeNotified(value) {
  const notified = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return notified;
  }
  for (const [key, timestamp] of Object.entries(value)) {
    if (isFiniteNumber(timestamp)) notified[key] = timestamp;
  }
  return notified;
}

/**
 * Parse the ledger text. Missing, empty, corrupt, or wrongly shaped files
 * produce an empty store instead of throwing.
 *
 * @param {unknown} text file contents
 * @returns {{version: 1, notified: Record<string, number>}}
 */
export function parseStore(text) {
  const store = emptyStore();
  if (typeof text !== "string") return store;
  const trimmed = text.replace(/^\uFEFF/, "").trim();
  if (trimmed === "") return store;

  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return store;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return store;
  }

  store.notified = normalizeNotified(parsed.notified);
  return store;
}

/**
 * Serialize the store as compact JSON with only `version` and `notified`.
 *
 * @param {unknown} store store-shaped object
 * @returns {string}
 */
export function serializeStore(store) {
  const notified =
    store && typeof store === "object" ? normalizeNotified(store.notified) : {};
  return JSON.stringify({ version: 1, notified });
}
