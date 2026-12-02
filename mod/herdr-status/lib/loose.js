/**
 * Plain loose ends: blocked agents and finished-but-unread results.
 *
 * Ages come from core's `status_ms` on `hc get <address> --json`; core keeps
 * that timestamp across app restarts, so the mod needs no since-map (AJ-1).
 */

import { withOverrides } from "./config.js";

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function minutes(ageMs) {
  return Math.floor(ageMs / 60000);
}

/**
 * Build blocked and done-unread items from live Herdr app records.
 *
 * An item is emitted only while the terminal is live: a blocked app after
 * `cfg.blockedMs`, or a done app after `cfg.unreadMs`. `done` means finished
 * while unseen and becomes `idle` once viewed, so it is the unread signal.
 *
 * @param {unknown} details parsed `hc get <address> --json` records
 * @param {unknown} cfg overrides merged over the defaults
 * @param {number} nowMs current time in milliseconds
 * @returns {Array<{kind: "blocked"|"unread", address: string,
 *   app: string|null, minutes: number}>}
 */
export function looseItems(details, cfg, nowMs) {
  if (!Array.isArray(details) || !Number.isFinite(nowMs)) return [];
  const config = withOverrides(cfg);
  const items = [];

  for (const detail of details) {
    if (!detail || typeof detail !== "object" || detail.state !== "live") {
      continue;
    }
    const status = detail.status;
    if (!status || typeof status !== "object") continue;
    if (typeof detail.address !== "string" || !detail.address) continue;
    if (!isFiniteNumber(detail.status_ms)) continue;

    const ageMs = nowMs - detail.status_ms;
    if (ageMs < 0) continue;
    const app = typeof status.app === "string" ? status.app : null;

    if (status.state === "blocked" && ageMs > config.blockedMs) {
      items.push({
        kind: "blocked",
        address: detail.address,
        app,
        minutes: minutes(ageMs),
      });
    } else if (status.state === "done" && ageMs > config.unreadMs) {
      items.push({
        kind: "unread",
        address: detail.address,
        app,
        minutes: minutes(ageMs),
      });
    }
  }

  return items;
}

/**
 * Parse `git --no-optional-locks status --porcelain=v2 --branch`.
 *
 * Every ordinary, renamed, unmerged, or untracked entry counts once toward
 * `dirty`; ignored entries and headers do not. `ahead` comes from the
 * upstream `# branch.ab` line and is 0 when there is no upstream.
 *
 * @param {unknown} text porcelain v2 output
 * @returns {{dirty: number, ahead: number}}
 */
export function parsePorcelainV2(text) {
  const result = { dirty: 0, ahead: 0 };
  if (typeof text !== "string" || text === "") return result;

  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("# branch.ab ")) {
      const match = /^# branch\.ab \+(\d+) -\d+$/.exec(line);
      if (match) result.ahead = Number(match[1]);
    } else if (/^[12u] /.test(line) || line.startsWith("? ")) {
      result.dirty += 1;
    }
  }

  return result;
}

/**
 * Live context for `isStillLoose`, built from `agents()` and `panes()`.
 *
 * @param {Array<{address: string, pane: string, status: string}>} agentsNow
 * @param {Array<{pane: string, cwd: string|null}>} panesNow
 * @returns {{status: Map<string, string>, workingCwds: string[]}}
 */
export function liveContext(agentsNow, panesNow) {
  const status = new Map();
  const cwdByPane = new Map();
  for (const pane of Array.isArray(panesNow) ? panesNow : []) {
    if (pane && typeof pane.cwd === "string") cwdByPane.set(pane.pane, pane.cwd);
  }
  const workingCwds = [];
  for (const agent of Array.isArray(agentsNow) ? agentsNow : []) {
    if (!agent || typeof agent.address !== "string") continue;
    status.set(agent.address, agent.status);
    const cwd = cwdByPane.get(agent.pane);
    if (agent.status === "working" && cwd) workingCwds.push(cwd);
  }
  return { status, workingCwds };
}

/**
 * Whether a loose end still needs attention right now.
 *
 * An agent that is working is not a loose end: blocked and unread rows hold
 * only while the agent is still blocked or done, deferral rows hold only when
 * their agent has a live non-working status, and a git row hides while any
 * agent works inside that repository. Everything else (dead markers) always shows.
 *
 * @param {{kind: string, address?: string, top?: string}} entry
 * @param {{status: Map<string, string>, workingCwds: string[]}} ctx
 * @returns {boolean}
 */
export function isStillLoose(entry, ctx) {
  const status = entry.address ? ctx.status.get(entry.address) : undefined;
  if (entry.kind === "blocked") return status === "blocked";
  if (entry.kind === "unread") return status === "done";
  if (entry.kind === "deferral") return status !== undefined && status !== "working";
  if (entry.kind === "git" && typeof entry.top === "string") {
    return !ctx.workingCwds.some(
      (cwd) => cwd === entry.top || cwd.startsWith(entry.top + "/"),
    );
  }
  return true;
}

/**
 * Find the first live idle or done agent whose pane cwd is `top` or inside `top/`.
 *
 * @param {string} top repository root path
 * @param {Array<{address: string, pane: string, status: string, space_name?: string, app?: string}>} agentsNow
 * @param {Array<{pane: string, cwd: string|null}>} panesNow
 * @returns {{address: string, name: string}|null}
 */
export function responsibleAgent(top, agentsNow, panesNow) {
  if (typeof top !== "string" || top === "") return null;
  const cleanTop = top === "/" ? "/" : top.replace(/\/+$/, "");
  const prefix = cleanTop === "/" ? "/" : `${cleanTop}/`;

  const cwdByPane = new Map();
  for (const pane of Array.isArray(panesNow) ? panesNow : []) {
    if (pane && typeof pane.cwd === "string" && pane.cwd !== "") {
      cwdByPane.set(pane.pane, pane.cwd);
    }
  }

  for (const agent of Array.isArray(agentsNow) ? agentsNow : []) {
    if (!agent || typeof agent.address !== "string" || agent.address === "") continue;
    if (agent.status !== "idle" && agent.status !== "done") continue;
    const cwd = cwdByPane.get(agent.pane);
    if (typeof cwd !== "string" || cwd === "") continue;
    if (cwd !== cleanTop && !cwd.startsWith(prefix)) continue;
    const name =
      typeof agent.space_name === "string" && agent.space_name !== ""
        ? agent.space_name
        : typeof agent.app === "string" && agent.app !== ""
          ? agent.app
          : agent.address;
    return { address: agent.address, name };
  }

  return null;
}

/**
 * The Herdr command that shows a loose end's session in the main work area.
 *
 * `pane.focus {terminal}` only focuses a terminal block already visible in the
 * layout, so a terminal with a pane is focused by pane id, which also selects
 * its space and tab (as the built-in agents list does). A live terminal with
 * no pane is peeked over the current tab. Pane targets pass through.
 *
 * @param {{terminal?: string, pane?: string}|null} target row focus target
 * @param {Array<{address: string, pane?: string|null}>} agentsNow live agents
 * @returns {{command: string, args: object}|null}
 */
export function focusCommand(target, agentsNow) {
  if (!target || typeof target !== "object") return null;
  if (typeof target.pane === "string" && target.pane !== "") {
    return { command: "pane.focus", args: { pane: target.pane } };
  }
  const address = target.terminal;
  if (typeof address !== "string" || address === "") return null;
  const agent = (Array.isArray(agentsNow) ? agentsNow : []).find(
    (entry) => entry && entry.address === address,
  );
  if (!agent) return null;
  if (typeof agent.pane === "string" && agent.pane !== "") {
    return { command: "pane.focus", args: { pane: agent.pane } };
  }
  return { command: "terminal.peek", args: { terminal: address } };
}
