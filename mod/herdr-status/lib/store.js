/**
 * Persisted panel state for `.logs/ledger.json`.
 *
 * The store holds the notification set (notification key to the first time it
 * was reported), the deferral ledger items, the pending analysis queue and
 * the loose ends the person cleared (key to the time they cleared it).
 * Parsing is deliberately tolerant so a missing, truncated, or hand-edited
 * file just starts each section empty.
 */

const STATES = new Set(["open", "done", "snoozed"]);

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function finiteOrNull(value) {
  return isFiniteNumber(value) ? value : null;
}

function normalizeTurn(value) {
  if (isFiniteNumber(value)) return value;
  if (typeof value === "string" && value.trim() !== "") return value.trim();
  return null;
}

/** @returns {{version: 1, notified: Record<string, number>, items: Array<object>, queue: Array<object>, dismissed: Record<string, number>}} */
export function emptyStore() {
  return { version: 1, notified: {}, items: [], queue: [], dismissed: {} };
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

function normalizePrev(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return {
    state: STATES.has(value.state) ? value.state : "open",
    untilMs: finiteOrNull(value.untilMs),
    doneMs: finiteOrNull(value.doneMs),
  };
}

function normalizeItem(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;

  const key = typeof value.key === "string" ? value.key : "";
  const address = typeof value.address === "string" ? value.address : "";
  const identity = typeof value.identity === "string" ? value.identity : "";
  if (key === "" || address === "" || identity === "") return null;

  return {
    key,
    address,
    turn: normalizeTurn(value.turn),
    kind: typeof value.kind === "string" ? value.kind : "",
    what: typeof value.what === "string" ? value.what : "",
    identity,
    createdMs: finiteOrNull(value.createdMs),
    firstSeenMs: finiteOrNull(value.firstSeenMs),
    lastSeenMs: finiteOrNull(value.lastSeenMs),
    state: STATES.has(value.state) ? value.state : "open",
    untilMs: finiteOrNull(value.untilMs),
    doneMs: finiteOrNull(value.doneMs),
    prev: normalizePrev(value.prev),
  };
}

function normalizeItems(value) {
  if (!Array.isArray(value)) return [];
  return value.map(normalizeItem).filter((item) => item !== null);
}

function normalizeQueueJob(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;

  const address =
    typeof value.address === "string" ? value.address.trim() : "";
  if (address === "") return null;

  return {
    address,
    app: typeof value.app === "string" ? value.app : null,
    createdMs: finiteOrNull(value.createdMs),
    turn: normalizeTurn(value.turn),
    enqueuedMs: finiteOrNull(value.enqueuedMs),
  };
}

function normalizeQueue(value) {
  if (!Array.isArray(value)) return [];
  return value.map(normalizeQueueJob).filter((job) => job !== null);
}

/**
 * Parse the ledger text. Missing, empty, corrupt, or wrongly shaped files
 * produce an empty store instead of throwing.
 *
 * @param {unknown} text file contents
 * @returns {{version: 1, notified: Record<string, number>, items: Array<object>, queue: Array<object>, dismissed: Record<string, number>}}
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
  store.items = normalizeItems(parsed.items);
  store.queue = normalizeQueue(parsed.queue);
  store.dismissed = normalizeNotified(parsed.dismissed);
  return store;
}

/**
 * Serialize the store as compact JSON with version, the notified set, ledger
 * items and the pending queue. Unknown fields are dropped.
 *
 * @param {unknown} store store-shaped object
 * @returns {string}
 */
export function serializeStore(store) {
  const base = store && typeof store === "object" ? store : {};
  return JSON.stringify({
    version: 1,
    notified: normalizeNotified(base.notified),
    items: normalizeItems(base.items),
    queue: normalizeQueue(base.queue),
    dismissed: normalizeNotified(base.dismissed),
  });
}
