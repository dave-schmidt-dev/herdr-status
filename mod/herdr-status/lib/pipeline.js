/**
 * Deferral pipeline: turn transitions, the persisted job queue, the
 * single-flight model lock and the Send guard.
 *
 * Nothing here reads the clock; every function takes `nowMs`. State is plain
 * data so `store.js` can persist the queue and the mod can rebuild `seen`
 * across reloads.
 */

import { withOverrides } from "./config.js";

/** A lock older than this is stale (AJ-5). */
export const LOCK_STALE_MS = 300_000;
export const MAX_JOB_RETRIES = 3;
export const JOB_RETRY_DELAY_MS = 30_000;

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function normalizeTurn(value) {
  if (isFiniteNumber(value)) return value;
  if (typeof value === "string" && value.trim() !== "") return value.trim();
  return null;
}

function isJob(value) {
  return (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof value.address === "string" &&
    value.address !== ""
  );
}

function turnKey(address, turn) {
  return `${address}\u0000${turn ?? ""}`;
}

function cloneSeen(value) {
  const seen = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return seen;
  for (const [address, record] of Object.entries(value)) {
    if (record && typeof record === "object" && !Array.isArray(record)) {
      seen[address] = { ...record };
    }
  }
  return seen;
}

/**
 * Advance the seen map and enqueue finished turns.
 *
 * `agents` are `{address, status: {state, app}, turn, created_ms}` records.
 * A job is queued only when the previous status was `working` for at least
 * `cfg.minTurnMs` and the new status is `done` or `idle`. A job is
 * `{address, app, createdMs, turn, enqueuedMs}`; the same address and turn is
 * never queued twice. The input state is not mutated.
 *
 * @param {unknown} state `{seen, queue, ...other store fields}`
 * @param {unknown} agents live agent records
 * @param {number} nowMs current time in milliseconds
 * @param {unknown} [cfg] overrides merged over the defaults
 * @returns {{seen: Record<string, object>, queue: Array<object>}}
 */
export function onAgents(state, agents, nowMs, cfg) {
  const config = withOverrides(cfg);
  const now = isFiniteNumber(nowMs) ? nowMs : 0;
  const base =
    state && typeof state === "object" && !Array.isArray(state) ? state : {};
  const seen = cloneSeen(base.seen);
  const queue = Array.isArray(base.queue)
    ? base.queue.filter(isJob).map((job) => ({ ...job }))
    : [];
  const queued = new Set(queue.map((job) => turnKey(job.address, job.turn)));

  for (const agent of Array.isArray(agents) ? agents : []) {
    if (!agent || typeof agent !== "object" || Array.isArray(agent)) continue;

    const address =
      typeof agent.address === "string" ? agent.address.trim() : "";
    if (address === "") continue;

    const status =
      agent.status && typeof agent.status === "object" ? agent.status : null;
    const nextStatus =
      status && typeof status.state === "string" ? status.state : "";
    if (nextStatus === "") continue;

    const app =
      status && typeof status.app === "string" && status.app !== ""
        ? status.app
        : typeof agent.app === "string" && agent.app !== ""
          ? agent.app
          : null;
    const turn = normalizeTurn(agent.turn);
    const createdMs = isFiniteNumber(agent.created_ms)
      ? agent.created_ms
      : isFiniteNumber(agent.createdMs)
        ? agent.createdMs
        : null;
    const previous = seen[address];
    const key = turnKey(address, turn);

    const finished = nextStatus === "done" || nextStatus === "idle";
    if (
      finished &&
      previous &&
      previous.status === "working" &&
      isFiniteNumber(previous.sinceMs) &&
      now - previous.sinceMs >= config.minTurnMs &&
      !queued.has(key)
    ) {
      queue.push({
        address,
        app,
        createdMs,
        turn,
        enqueuedMs: now,
      });
      queued.add(key);
    }

    const sinceMs =
      previous &&
      previous.status === nextStatus &&
      isFiniteNumber(previous.sinceMs)
        ? previous.sinceMs
        : now;
    seen[address] = { status: nextStatus, sinceMs, turn, createdMs };
  }

  return { ...base, seen, queue };
}

/**
 * Take the oldest queued job when no model run is in flight.
 *
 * The lock is shared by every mod copy, so `lockHeld` is checked before any
 * job leaves the queue. The returned `state` no longer contains that job;
 * the input state is not mutated.
 *
 * @param {unknown} state `{queue, ...other store fields}`
 * @param {boolean} lockHeld true while the model lock exists and is fresh
 * @param {number} [nowMs] current time, used to honor retry backoff
 * @returns {{job: object, state: object}|null}
 */
export function nextJob(state, lockHeld, nowMs = 0) {
  if (lockHeld) return null;

  const base =
    state && typeof state === "object" && !Array.isArray(state) ? state : {};
  const queue = Array.isArray(base.queue) ? base.queue : [];

  const now = isFiniteNumber(nowMs) ? nowMs : 0;
  let index = -1;
  let oldest = Number.POSITIVE_INFINITY;
  for (let position = 0; position < queue.length; position += 1) {
    const job = queue[position];
    if (!isJob(job)) continue;
    if (isFiniteNumber(job.notBeforeMs) && job.notBeforeMs > now) continue;
    const at = isFiniteNumber(job.enqueuedMs)
      ? job.enqueuedMs
      : Number.POSITIVE_INFINITY;
    if (index === -1 || at < oldest) {
      index = position;
      oldest = at;
    }
  }
  if (index === -1) return null;

  const job = { ...queue[index] };
  const nextQueue = queue
    .filter((_job, position) => position !== index)
    .map((entry) => (entry && typeof entry === "object" ? { ...entry } : entry));

  return { job, state: { ...base, queue: nextQueue } };
}

/**
 * Put a failed job back in the queue with capped retries and exponential
 * backoff. An equivalent job already queued by another refresh is preserved.
 */
export function retryJob(state, job, nowMs) {
  const base =
    state && typeof state === "object" && !Array.isArray(state) ? state : {};
  const queue = Array.isArray(base.queue) ? base.queue : [];
  const retries = Number.isInteger(job?.retries) && job.retries >= 0
    ? job.retries
    : 0;
  if (
    !isJob(job) ||
    retries >= MAX_JOB_RETRIES ||
    queue.some((entry) => isJob(entry) && turnKey(entry.address, entry.turn) === turnKey(job?.address, job?.turn))
  ) {
    return base;
  }
  const nextRetries = retries + 1;
  const now = isFiniteNumber(nowMs) ? nowMs : 0;
  return {
    ...base,
    queue: [
      ...queue,
      {
        ...job,
        retries: nextRetries,
        notBeforeMs: now + JOB_RETRY_DELAY_MS * 2 ** (nextRetries - 1),
      },
    ],
  };
}

/**
 * True when the lock text is unusable or older than five minutes.
 *
 * The lock file is `{"pid": ..., "startedMs": ...}`. Missing or non-numeric
 * timestamps count as stale so a corrupt lock can never block model runs
 * forever.
 *
 * @param {unknown} lockText lock file text (an already-parsed object is also
 *   accepted)
 * @param {number} nowMs current time in milliseconds
 * @returns {boolean}
 */
export function lockIsStale(lockText, nowMs) {
  let lock = lockText;
  if (typeof lockText === "string") {
    try {
      lock = JSON.parse(lockText.replace(/^\uFEFF/, ""));
    } catch {
      return true;
    }
  }
  if (!lock || typeof lock !== "object" || Array.isArray(lock)) return true;
  if (!isFiniteNumber(nowMs)) return true;

  const startedMs = isFiniteNumber(lock.startedMs)
    ? lock.startedMs
    : lock.started_ms;
  if (!isFiniteNumber(startedMs)) return true;
  return nowMs - startedMs > LOCK_STALE_MS;
}

/** True only when the parsed lock carries the caller's ownership token. */
export function lockIsOwned(lockText, token) {
  let lock = lockText;
  if (typeof lockText === "string") {
    try {
      lock = JSON.parse(lockText.replace(/^\uFEFF/, ""));
    } catch {
      return false;
    }
  }
  return Boolean(
    lock &&
      typeof lock === "object" &&
      !Array.isArray(lock) &&
      typeof token === "string" &&
      token !== "" &&
      lock.token === token,
  );
}

/**
 * Whether a ledger item may be sent back to its agent (AJ-2).
 *
 * The address must still be live, its `created_ms` must equal the value
 * captured at analysis time (an app restart or replacement changes it), and
 * its status must be idle or done. Core's `hc send --if idle` (when idle) or
 * default blocked-refusal on `hc send` (when done) is the backstop.
 *
 * @param {unknown} item ledger item with `address` and `createdMs`
 * @param {unknown} detailNow parsed `hc get <address> --json` record
 * @returns {boolean}
 */
export function canSend(item, detailNow) {
  if (!item || typeof item !== "object" || Array.isArray(item)) return false;
  if (
    !detailNow ||
    typeof detailNow !== "object" ||
    Array.isArray(detailNow)
  ) {
    return false;
  }

  const address = typeof item.address === "string" ? item.address : "";
  if (address === "") return false;
  if (
    typeof detailNow.address === "string" &&
    detailNow.address !== address
  ) {
    return false;
  }
  if (detailNow.state !== "live") return false;

  const createdMs = isFiniteNumber(item.createdMs)
    ? item.createdMs
    : item.created_ms;
  if (!isFiniteNumber(createdMs)) return false;
  if (detailNow.created_ms !== createdMs) return false;

  const status = detailNow.status;
  if (!status || typeof status !== "object" || Array.isArray(status)) {
    return false;
  }
  return status.state === "idle" || status.state === "done";
}
