/**
 * Worker rows from `side-worker status --json`.
 *
 * Rows carry the Gradus provider name (not a budget row) so the panel can
 * join them to `budgets.js` output.
 */

const FALLBACK_GRADUS = {
  mistral: "Vibe",
  claude: "Claude",
  codex: "Codex",
};

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

/**
 * Resolve the Gradus provider a side-worker tool draws on.
 *
 * Reads `tools[tool].gradus` from the parsed `side-worker.json`; falls back to
 * the small map for tools whose config has no Gradus name. A bare `tools` map
 * is also accepted so callers can pass either shape.
 *
 * @param {string} tool side-worker tool id, for example `opencode`
 * @param {unknown} sideWorkerConfig parsed `side-worker.json` (or its tools map)
 * @returns {string|null} Gradus provider name, or null when there is none
 */
export function gradusFor(tool, sideWorkerConfig) {
  if (typeof tool !== "string") return null;

  let tools = sideWorkerConfig;
  if (
    sideWorkerConfig &&
    typeof sideWorkerConfig === "object" &&
    hasOwn(sideWorkerConfig, "tools") &&
    sideWorkerConfig.tools &&
    typeof sideWorkerConfig.tools === "object"
  ) {
    tools = sideWorkerConfig.tools;
  }

  const entry =
    tools && typeof tools === "object" && hasOwn(tools, tool)
      ? tools[tool]
      : null;
  const configured =
    entry && typeof entry === "object" ? entry.gradus : null;
  if (typeof configured === "string" && configured.trim() !== "") {
    return configured;
  }

  return hasOwn(FALLBACK_GRADUS, tool) ? FALLBACK_GRADUS[tool] : null;
}

/** Age of the last heartbeat in whole seconds, or null when unreadable. */
function heartbeatAgeS(entry, nowMs) {
  const observedAt = entry?.progress?.observed_at;
  if (typeof observedAt !== "string" || !Number.isFinite(nowMs)) return null;
  const observedMs = Date.parse(observedAt);
  if (!Number.isFinite(observedMs)) return null;
  return Math.max(0, Math.floor((nowMs - observedMs) / 1000));
}

/**
 * Elapsed run time. Prefer side-worker's own `elapsed_s`; derive it from
 * `started_unix` when an older marker omits it.
 */
function elapsedS(entry, nowMs) {
  if (isFiniteNumber(entry?.elapsed_s)) return entry.elapsed_s;
  if (isFiniteNumber(entry?.started_unix) && Number.isFinite(nowMs)) {
    return Math.max(
      0,
      Math.floor((nowMs - entry.started_unix * 1000) / 1000),
    );
  }
  return null;
}

function baseRow(entry, sideWorkerConfig, nowMs) {
  return {
    id: entry.id ?? null,
    tool: entry.tool ?? null,
    repo: entry.repo ?? null,
    title: entry.title ?? null,
    elapsedS: elapsedS(entry, nowMs),
    heartbeatAgeS: heartbeatAgeS(entry, nowMs),
    gradus: gradusFor(entry.tool, sideWorkerConfig),
  };
}

/**
 * Build running rows followed by dead rows.
 *
 * Running rows have no `state`; dead rows carry `state: "dead"` so the panel
 * can mark stale side-worker markers.
 *
 * @param {unknown} statusJson parsed `side-worker status --json`
 * @param {unknown} sideWorkerConfig parsed `side-worker.json`
 * @param {number} nowMs current time in milliseconds
 * @returns {Array<{id: unknown, tool: unknown, repo: unknown, title: unknown,
 *   elapsedS: number|null, heartbeatAgeS: number|null, gradus: string|null,
 *   state?: "dead"}>}
 */
export function workerRows(statusJson, sideWorkerConfig, nowMs) {
  const running = Array.isArray(statusJson?.running) ? statusJson.running : [];
  const dead = Array.isArray(statusJson?.dead) ? statusJson.dead : [];
  const rows = [];

  for (const entry of running) {
    if (entry && typeof entry === "object") {
      rows.push(baseRow(entry, sideWorkerConfig, nowMs));
    }
  }
  for (const entry of dead) {
    if (entry && typeof entry === "object") {
      rows.push({ ...baseRow(entry, sideWorkerConfig, nowMs), state: "dead" });
    }
  }

  return rows;
}

/** A dead marker older than this has nothing left to act on. */
export const DEAD_MARKER_MAX_AGE_S = 24 * 60 * 60;

/**
 * Whether a dead side-worker marker is still worth showing. It is not once
 * its throwaway clone is gone (the session closed it out) or once its last
 * sign of life is more than a day old.
 *
 * @param {{heartbeatAgeS: number|null, elapsedS: number|null}} row dead row
 * @param {boolean} repoExists whether the run's clone folder still exists
 * @returns {boolean}
 */
export function deadMarkerRelevant(row, repoExists) {
  if (!repoExists) return false;
  const age = row?.heartbeatAgeS ?? row?.elapsedS;
  return !(typeof age === "number" && age > DEAD_MARKER_MAX_AGE_S);
}
