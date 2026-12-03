/**
 * Budget rows from Gradus's `snapshot-v2.json`.
 *
 * The window picking and Cursor handling mirror `verdict()` in
 * `~/.agent/sideworker/gradus.py`, adapted to the panel's three levels.
 */

import { withOverrides } from "./config.js";

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

/** @returns {Array<{fallbackName: string|null, entry: unknown}>} */
function providerItems(snapshot) {
  const providers = snapshot?.providers;
  if (Array.isArray(providers)) {
    return providers
      .filter((entry) => entry && typeof entry === "object")
      .map((entry) => ({ fallbackName: null, entry }));
  }
  if (providers && typeof providers === "object") {
    return Object.entries(providers).map(([name, entry]) => ({
      fallbackName: name,
      entry,
    }));
  }
  return [];
}

function windowId(window) {
  const id = window.id || window.name;
  return typeof id === "string" || typeof id === "number" ? String(id) : "";
}

/** Numeric windows only; null and non-numeric `percent_left` are unknown. */
function numericWindows(entry) {
  const windows = entry?.windows;
  if (!Array.isArray(windows)) return [];
  return windows.filter(
    (window) =>
      window &&
      typeof window === "object" &&
      isFiniteNumber(window.percent_left),
  );
}

/**
 * Pick the window whose percentage drives the row.
 *
 * Cursor's `ac` and `ap` are two credit pools for the same allowance, so use
 * the larger one (missing side counts as 0), matching gradus.py. Every other
 * provider uses its smallest window.
 */
function pickWindow(entry, name) {
  const windows = numericWindows(entry);
  if (windows.length === 0) return null;

  if (name === "Cursor") {
    const ac = windows.find((window) => windowId(window) === "ac");
    const ap = windows.find((window) => windowId(window) === "ap");
    if (ac || ap) {
      const acValue = ac ? ac.percent_left : 0;
      const apValue = ap ? ap.percent_left : 0;
      if (ac && acValue >= apValue) return ac;
      if (ap && apValue > acValue) return ap;
      return ac ?? ap;
    }
  }

  let smallest = windows[0];
  for (const window of windows.slice(1)) {
    if (window.percent_left < smallest.percent_left) smallest = window;
  }
  return smallest;
}

/**
 * The pace that colors the row: the picked Cursor pool, otherwise the worst
 * (lowest) finite `pace_delta` across the provider's windows.
 *
 * Gradus defines `pace_delta` as remaining fraction minus time-remaining
 * fraction, so 0 is on pace and -0.10 is 10 points behind.
 */
function paceFor(entry, name, picked) {
  if (name === "Cursor") {
    return picked && isFiniteNumber(picked.pace_delta) ? picked.pace_delta : null;
  }
  const paces = numericWindows(entry)
    .map((window) => window.pace_delta)
    .filter(isFiniteNumber);
  return paces.length > 0 ? Math.min(...paces) : null;
}

/**
 * Pace drives the color when Gradus reports it; an empty window is always
 * red. Without pace, the remaining percentage falls back to the old cutoffs.
 */
function levelFor(percentLeft, pace, ok, config) {
  if (ok !== true || percentLeft === null) return "unknown";
  if (percentLeft <= 0) return "red";
  if (pace !== null) {
    const behind = -pace * 100;
    if (behind > config.paceRedBehind) return "red";
    if (behind > config.paceAmberBehind) return "amber";
    return "ok";
  }
  if (percentLeft < config.redBelow) return "red";
  if (percentLeft < config.amberBelow) return "amber";
  return "ok";
}

function snapshotStale(snapshot, nowMs, staleMs) {
  const updatedAt =
    typeof snapshot?.updated_at === "string"
      ? Date.parse(snapshot.updated_at)
      : Number.NaN;
  if (!Number.isFinite(updatedAt) || !Number.isFinite(nowMs)) return true;
  return nowMs - updatedAt > staleMs;
}

/**
 * Build one row per provider in a Gradus snapshot.
 *
 * `stale` is snapshot-wide: it is true when `updated_at` is missing, invalid,
 * or older than `cfg.staleMs`. It is reported separately from `level` so the
 * panel can show a snapshot warning while still displaying the last values.
 *
 * @param {unknown} snapshot parsed `snapshot-v2.json`
 * @param {number} nowMs current time in milliseconds
 * @param {unknown} [cfg] overrides merged over the defaults
 * @returns {Array<{name: string, percentLeft: number|null,
 *   resetIso: string|null, level: "ok"|"amber"|"red"|"unknown",
 *   stale: boolean}>}
 */
export function budgetRows(snapshot, nowMs, cfg) {
  const config = withOverrides(cfg);
  const stale = snapshotStale(snapshot, nowMs, config.staleMs);
  const rows = [];

  for (const { fallbackName, entry } of providerItems(snapshot)) {
    const entryName =
      entry && typeof entry === "object" ? entry.name : undefined;
    const name =
      typeof entryName === "string" && entryName ? entryName : fallbackName;
    if (!name) continue;

    const window =
      entry && typeof entry === "object" ? pickWindow(entry, name) : null;
    const percentLeft = window ? window.percent_left : null;
    const resetIso =
      window && typeof window.reset_iso === "string" ? window.reset_iso : null;

    rows.push({
      name,
      percentLeft,
      resetIso,
      level: levelFor(
        percentLeft,
        window ? paceFor(entry, name, window) : null,
        entry?.ok,
        config,
      ),
      stale,
    });
  }

  return rows;
}

/**
 * Split budget rows into those with allowance left and those at 0%.
 *
 * Exhausted rows are sorted by reset time, soonest first (unknown resets
 * last), so the panel can show them on one line. Rows with an unknown
 * percentage are dropped: a provider whose data disappears hides itself and
 * comes back on its own once Gradus reports it again.
 *
 * @param {Array<{percentLeft: number|null, resetIso: string|null}>} rows
 * @returns {{available: Array<object>, exhausted: Array<object>}}
 */
export function splitExhausted(rows) {
  const available = [];
  const exhausted = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!isFiniteNumber(row?.percentLeft)) continue;
    if (row.percentLeft <= 0) {
      exhausted.push(row);
    } else {
      available.push(row);
    }
  }
  const resetMs = (row) => {
    const ms = typeof row.resetIso === "string" ? Date.parse(row.resetIso) : NaN;
    return Number.isFinite(ms) ? ms : Infinity;
  };
  exhausted.sort((a, b) => resetMs(a) - resetMs(b));
  return { available, exhausted };
}

/**
 * Short local label for a reset time: "HH:MM" when it falls today, otherwise
 * the numeric month/day ("12/1").
 *
 * @param {string|null} iso reset timestamp
 * @param {number} nowMs current time in milliseconds
 * @returns {string} label, or "" when the timestamp is missing or invalid
 */
export function resetLabel(iso, nowMs) {
  if (typeof iso !== "string" || iso === "") return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date(nowMs);
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (!sameDay) return `${date.getMonth() + 1}/${date.getDate()}`;
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
}
