/**
 * Persisted deferral ledger: stable identities, merging, Done/Snooze/Undo and
 * due selection.
 *
 * An item is keyed by `address:turn:identity`. `identity` is the kind plus the
 * sorted file, path and test identifiers in `what`, so paraphrases of the same
 * deferral collapse into one row (AJ-4). `merge` folds a new turn into an
 * existing open item; a Done item suppresses the same identity for seven days.
 */

import { redact } from "./deferrals.js";

/** A Done item hides the same identity for this long, then it may return. */
export const DONE_SUPPRESS_MS = 7 * 24 * 60 * 60 * 1000;

/** An open item is due again this long after it was first seen. */
export const DUE_AFTER_MS = 24 * 60 * 60 * 1000;

/** Default Snooze 1 day. */
export const SNOOZE_MS = 24 * 60 * 60 * 1000;

export const STATES = Object.freeze(["open", "done", "snoozed"]);

const MAX_WHAT = 80;

const TOKEN = /[A-Za-z0-9_./\\-]+/g;
const FILE = /\.[A-Za-z][A-Za-z0-9]{0,7}$/;
const TEST_START = /^test[_-]/i;
const TEST_END = /[_-]test$/i;

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function isState(value) {
  return value === "open" || value === "done" || value === "snoozed";
}

function finiteOrNull(value) {
  return isFiniteNumber(value) ? value : null;
}

function normalizeTurn(value) {
  if (isFiniteNumber(value)) return value;
  if (typeof value === "string" && value.trim() !== "") return value.trim();
  return null;
}

/** One-line, redacted, capped `what`. */
function normalizeWhat(value) {
  if (typeof value !== "string") return "";
  return redact(value.replace(/\s+/g, " ").trim()).slice(0, MAX_WHAT);
}

function cleanToken(raw) {
  let token = raw.replace(/\\/g, "/");
  token = token.replace(/^\.\//, "");
  token = token.replace(/\/+/g, "/");
  token = token.replace(/\/+$/, "");
  token = token.replace(/[.,;:!?]+$/, "");
  return token;
}

/**
 * File, path and test identifiers mentioned in `what`.
 *
 * A token counts when it contains a slash, looks like a file name with a
 * letter extension, or looks like a test name (`test_*`, `*_test`).
 */
function identifiersIn(what) {
  const found = new Set();
  for (const raw of what.match(TOKEN) ?? []) {
    const token = cleanToken(raw);
    if (token === "") continue;
    const looksPath = token.includes("/");
    const looksFile = FILE.test(token);
    const looksTest = TEST_START.test(token) || TEST_END.test(token);
    if (looksPath || looksFile || looksTest) {
      found.add(token.toLowerCase());
    }
  }
  return [...found].sort();
}

/** Sorted unique lowercase words, used when no identifier is present. */
function normalizedWords(what) {
  const words =
    what
      .toLowerCase()
      .replace(/\[redacted\]/g, " ")
      .match(/[a-z0-9]+/g) ?? [];
  return [...new Set(words.filter((word) => word.length >= 2))].sort();
}

/**
 * Stable identity for a deferral: kind plus its sorted identifiers.
 *
 * Varied paraphrases that name the same files, paths or tests produce the same
 * identity. Without identifiers, sorted normalized words are the fallback.
 *
 * @param {unknown} kind known deferral kind
 * @param {unknown} what one-line description
 * @returns {string}
 */
export function identity(kind, what) {
  const normalizedKind =
    typeof kind === "string" ? kind.trim().toLowerCase() : "";
  const text = normalizeWhat(what);
  const identifiers = identifiersIn(text);
  const parts = identifiers.length > 0 ? identifiers : normalizedWords(text);
  return `${normalizedKind}:${parts.join(",")}`;
}

function makeKey(address, turn, identityText) {
  return `${address}:${turn ?? ""}:${identityText}`;
}

function clonePrev(prev) {
  if (!prev || typeof prev !== "object" || Array.isArray(prev)) return null;
  return {
    state: isState(prev.state) ? prev.state : "open",
    untilMs: finiteOrNull(prev.untilMs),
    doneMs: finiteOrNull(prev.doneMs),
  };
}

function cloneItem(item) {
  return { ...item, prev: clonePrev(item.prev) };
}

function cloneItems(items) {
  if (!Array.isArray(items)) return [];
  return items
    .filter((item) => item && typeof item === "object" && !Array.isArray(item))
    .map(cloneItem);
}

/** Remove Done entries whose identity suppression window has expired. */
export function pruneDone(items, nowMs) {
  const now = isFiniteNumber(nowMs) ? nowMs : 0;
  return cloneItems(items).filter(
    (item) =>
      item.state !== "done" ||
      !isFiniteNumber(item.doneMs) ||
      now - item.doneMs <= DONE_SUPPRESS_MS,
  );
}

/**
 * Remove open and snoozed items for `address` from earlier turns.
 *
 * Done items stay so their identity suppression window continues to apply.
 *
 * @param {unknown} items current ledger items
 * @param {unknown} address agent address
 * @param {unknown} turn current turn identifier
 * @returns {Array<object>} new ledger items
 */
export function supersede(items, address, turn) {
  const list = cloneItems(items);
  const targetAddress = typeof address === "string" ? address.trim() : "";
  if (targetAddress === "") return list;
  const targetTurn = normalizeTurn(turn);

  return list.filter(
    (item) =>
      item.address !== targetAddress ||
      (item.state !== "open" && item.state !== "snoozed") ||
      item.turn === targetTurn,
  );
}

/**
 * Remove open and snoozed items whose agent is no longer live.
 *
 * Done items stay for identity suppression. Returns the list unchanged when
 * `liveAddresses` is empty or not an array so startup before agents load
 * cannot wipe the ledger.
 *
 * @param {unknown} items current ledger items
 * @param {unknown} liveAddresses currently live agent addresses
 * @returns {Array<object>} new ledger items
 */
export function pruneEnded(items, liveAddresses) {
  const list = cloneItems(items);
  if (!Array.isArray(liveAddresses) || liveAddresses.length === 0) return list;
  const live = new Set(liveAddresses);

  return list.filter(
    (item) =>
      (item.state !== "open" && item.state !== "snoozed") ||
      live.has(item.address),
  );
}

/**
 * Fold one model result into the ledger.
 *
 * A candidate is `{address, turn, kind, what, createdMs, seenMs?}`. An open
 * item with the same address and identity absorbs the new turn (new turn and
 * key, updated wording and timestamps, same first-seen time). An unexpired
 * snooze keeps its state and deadline but refreshes its last-seen time. A Done
 * item suppresses the same identity for `DONE_SUPPRESS_MS`, after which a new
 * item may appear. The input array is never mutated.
 *
 * @param {unknown} items current ledger items
 * @param {unknown} candidate new model result with address, turn and createdMs
 * @param {number} nowMs current time in milliseconds
 * @returns {Array<object>} new ledger items
 */
export function merge(items, candidate, nowMs) {
  const now = isFiniteNumber(nowMs) ? nowMs : 0;
  const list = pruneDone(items, now);
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return list;
  }

  const address =
    typeof candidate.address === "string" ? candidate.address.trim() : "";
  const kind =
    typeof candidate.kind === "string"
      ? candidate.kind.trim().toLowerCase()
      : "";
  const what = normalizeWhat(candidate.what);
  if (address === "" || kind === "" || what === "") return list;

  const identityText = identity(kind, what);
  const turn = normalizeTurn(candidate.turn);
  const createdMs = finiteOrNull(
    isFiniteNumber(candidate.createdMs)
      ? candidate.createdMs
      : candidate.created_ms,
  );
  const seenMs = isFiniteNumber(candidate.seenMs) ? candidate.seenMs : now;

  let index = list.findIndex(
    (item) =>
      item.address === address &&
      item.identity === identityText &&
      item.state === "open",
  );
  if (index === -1) {
    index = list.findIndex(
      (item) =>
        item.address === address &&
        item.identity === identityText &&
        item.state === "snoozed",
    );
  }

  if (index === -1) {
    const suppressed = list.some(
      (item) =>
        item.identity === identityText &&
        item.state === "done" &&
        isFiniteNumber(item.doneMs) &&
        now - item.doneMs < DONE_SUPPRESS_MS,
    );
    if (suppressed) return list;
  }

  if (index !== -1) {
    const previous = list[index];
    if (previous.state === "snoozed") {
      const untilMs = finiteOrNull(previous.untilMs) ?? 0;
      if (untilMs > now) {
        list[index] = {
          ...previous,
          kind,
          what,
          createdMs: createdMs ?? previous.createdMs,
          lastSeenMs: seenMs,
        };
        return list;
      }
    }

    list[index] = {
      ...previous,
      key: makeKey(address, turn, identityText),
      turn,
      kind,
      what,
      createdMs: createdMs ?? previous.createdMs,
      lastSeenMs: seenMs,
      state: "open",
      untilMs: null,
      doneMs: null,
      prev: previous.state === "snoozed" ? null : previous.prev,
    };
    return list;
  }

  const key = makeKey(address, turn, identityText);
  const fresh = {
    key,
    address,
    turn,
    kind,
    what,
    identity: identityText,
    createdMs,
    firstSeenMs: seenMs,
    lastSeenMs: seenMs,
    state: "open",
    untilMs: null,
    doneMs: null,
    prev: null,
  };

  const collision = list.findIndex((item) => item.key === key);
  if (collision !== -1) list[collision] = fresh;
  else list.push(fresh);
  return list;
}

/**
 * Set an item's state.
 *
 * `done` records `doneMs`; `snoozed` needs a future `untilMs` and otherwise
 * defaults to one day; `open` clears both. The previous state is kept in
 * `prev` so `undo` can restore it. The input array is never mutated.
 *
 * @param {unknown} items current ledger items
 * @param {string} key item key
 * @param {"open"|"done"|"snoozed"} state next state
 * @param {number} nowMs current time in milliseconds
 * @param {number} [untilMs] snooze deadline
 * @returns {Array<object>} new ledger items
 */
export function setState(items, key, state, nowMs, untilMs) {
  const list = cloneItems(items);
  if (typeof key !== "string" || !isState(state)) return list;

  const index = list.findIndex((item) => item.key === key);
  if (index === -1) return list;

  const item = list[index];
  const now = isFiniteNumber(nowMs) ? nowMs : 0;
  const prev = {
    state: isState(item.state) ? item.state : "open",
    untilMs: finiteOrNull(item.untilMs),
    doneMs: finiteOrNull(item.doneMs),
  };

  if (state === "done") {
    list[index] = { ...item, state, doneMs: now, untilMs: null, prev };
  } else if (state === "snoozed") {
    const until =
      isFiniteNumber(untilMs) && untilMs > now ? untilMs : now + SNOOZE_MS;
    list[index] = { ...item, state, untilMs: until, doneMs: null, prev };
  } else {
    list[index] = {
      ...item,
      state: "open",
      untilMs: null,
      doneMs: null,
      prev,
    };
  }
  return list;
}

/**
 * Restore the state saved by the last `setState`.
 *
 * One level only: after undo, `prev` is cleared. Unknown keys and items with
 * no previous state are left alone.
 *
 * @param {unknown} items current ledger items
 * @param {string} key item key
 * @returns {Array<object>} new ledger items
 */
export function undo(items, key) {
  const list = cloneItems(items);
  if (typeof key !== "string") return list;

  const index = list.findIndex((item) => item.key === key);
  if (index === -1) return list;

  const item = list[index];
  if (!item.prev) return list;

  list[index] = {
    ...item,
    state: isState(item.prev.state) ? item.prev.state : "open",
    untilMs: finiteOrNull(item.prev.untilMs),
    doneMs: finiteOrNull(item.prev.doneMs),
    prev: null,
  };
  return list;
}

/**
 * Items that need attention now.
 *
 * An open item is due when it is new (`firstSeenMs === lastSeenMs`) or when it
 * has been open for 24 hours (the age is measured from `firstSeenMs`, so
 * re-seeing it does not reset the reminder). A snoozed item is due once its
 * deadline has passed. Done items are never due.
 *
 * @param {unknown} items ledger items
 * @param {number} nowMs current time in milliseconds
 * @returns {Array<object>} due items in input order
 */
export function due(items, nowMs) {
  if (!Array.isArray(items)) return [];
  const now = isFiniteNumber(nowMs) ? nowMs : 0;

  return items.filter((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return false;
    if (item.state === "open") {
      const first = finiteOrNull(item.firstSeenMs);
      const last = finiteOrNull(item.lastSeenMs);
      if (first === null || last === null) return false;
      return first === last || now - first >= DUE_AFTER_MS;
    }
    if (item.state === "snoozed") {
      return isFiniteNumber(item.untilMs) && item.untilMs <= now;
    }
    return false;
  });
}
