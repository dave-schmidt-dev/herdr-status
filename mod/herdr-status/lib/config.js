/**
 * Panel thresholds and their `.logs/config.json` overrides.
 *
 * All durations are milliseconds. The panel always passes a `nowMs` into the
 * other modules so nothing here reads the clock.
 */

/** Default thresholds; overridden per repo by `.logs/config.json`. */
export const DEFAULTS = Object.freeze({
  amberBelow: 25,
  redBelow: 10,
  // Pace thresholds, in percentage points behind the even-spend line.
  paceAmberBehind: 5,
  paceRedBehind: 15,
  staleMs: 15 * 60 * 1000,
  blockedMs: 10 * 60 * 1000,
  unreadMs: 2 * 60 * 60 * 1000,
  minTurnMs: 5 * 60 * 1000,
});

const NUMERIC_KEYS = [
  "amberBelow",
  "redBelow",
  "paceAmberBehind",
  "paceRedBehind",
  "staleMs",
  "blockedMs",
  "unreadMs",
  "minTurnMs",
];

/**
 * Merge a parsed override file over the defaults.
 *
 * `overrides` may be a parsed object or the raw JSON text. Unknown keys,
 * non-numeric values, negative values, and unparseable text are ignored so a
 * bad override file can never stop the panel from rendering.
 *
 * @param {unknown} overrides parsed JSON or JSON text from `.logs/config.json`
 * @returns {{amberBelow: number, redBelow: number, paceAmberBehind: number,
 *   paceRedBehind: number, staleMs: number,
 *   blockedMs: number, unreadMs: number, minTurnMs: number}}
 */
export function withOverrides(overrides) {
  const config = { ...DEFAULTS };
  let data = overrides;
  if (typeof data === "string") {
    try {
      data = JSON.parse(data.replace(/^\uFEFF/, ""));
    } catch {
      return config;
    }
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return config;
  for (const key of NUMERIC_KEYS) {
    const value = data[key];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      config[key] = value;
    }
  }
  return config;
}
