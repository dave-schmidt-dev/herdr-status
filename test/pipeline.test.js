import { test } from "node:test";
import assert from "node:assert/strict";

import {
  LOCK_STALE_MS,
  canSend,
  JOB_RETRY_DELAY_MS,
  lockIsStale,
  lockIsOwned,
  MAX_JOB_RETRIES,
  nextJob,
  onAgents,
  retryJob,
} from "../mod/herdr-status/lib/pipeline.js";

const MINUTE = 60_000;
const NOW = 1_800_000_000_000;

function agent(overrides = {}) {
  return {
    address: "t1",
    status: { state: "working", app: "claude-code" },
    turn: 1,
    created_ms: 111,
    ...overrides,
  };
}

function seenWorking(sinceMs = NOW - 6 * MINUTE, overrides = {}) {
  return {
    status: "working",
    sinceMs,
    turn: 1,
    createdMs: 111,
    ...overrides,
  };
}

test("onAgents queues a long working turn that finishes", () => {
  const before = {
    seen: { t1: seenWorking() },
    queue: [],
    notified: { "t1:blocked": 1 },
  };
  const after = onAgents(
    before,
    [agent({ status: { state: "done", app: "claude-code" } })],
    NOW,
    { minTurnMs: 5 * MINUTE },
  );

  assert.deepEqual(after.queue, [
    {
      address: "t1",
      app: "claude-code",
      createdMs: 111,
      turn: 1,
      enqueuedMs: NOW,
    },
  ]);
  assert.deepEqual(after.seen.t1, {
    status: "done",
    sinceMs: NOW,
    turn: 1,
    createdMs: 111,
  });
  assert.deepEqual(after.notified, before.notified);
  assert.deepEqual(before.seen.t1, seenWorking());
  assert.equal(after.queue !== before.queue, true);
});

test("onAgents also queues idle and respects the minimum turn length", () => {
  const before = { seen: { t1: seenWorking() }, queue: [] };

  const idle = onAgents(
    before,
    [agent({ status: { state: "idle", app: "claude-code" } })],
    NOW,
    { minTurnMs: 0 },
  );
  assert.equal(idle.queue.length, 1);

  const exactly = onAgents(
    { seen: { t1: seenWorking(NOW - 5 * MINUTE) }, queue: [] },
    [agent({ status: { state: "done", app: "claude-code" } })],
    NOW,
    { minTurnMs: 5 * MINUTE },
  );
  assert.equal(exactly.queue.length, 1);

  const short = onAgents(
    { seen: { t1: seenWorking(NOW - 4 * MINUTE) }, queue: [] },
    [agent({ status: { state: "done", app: "claude-code" } })],
    NOW,
    { minTurnMs: 5 * MINUTE },
  );
  assert.deepEqual(short.queue, []);

  const defaultThreshold = onAgents(
    { seen: { t1: seenWorking(NOW - 4 * MINUTE) }, queue: [] },
    [agent({ status: { state: "done", app: "claude-code" } })],
    NOW,
    undefined,
  );
  assert.deepEqual(defaultThreshold.queue, []);
});

test("onAgents only queues working-to-done or working-to-idle", () => {
  const noPrevious = onAgents(
    { seen: {}, queue: [] },
    [agent({ status: { state: "done", app: "claude-code" } })],
    NOW,
    { minTurnMs: 0 },
  );
  assert.deepEqual(noPrevious.queue, []);
  assert.deepEqual(noPrevious.seen.t1, {
    status: "done",
    sinceMs: NOW,
    turn: 1,
    createdMs: 111,
  });

  for (const previousStatus of ["done", "idle", "blocked"]) {
    const result = onAgents(
      {
        seen: {
          t1: seenWorking(NOW - 10 * MINUTE, { status: previousStatus }),
        },
        queue: [],
      },
      [agent({ status: { state: "done", app: "claude-code" } })],
      NOW,
      { minTurnMs: 0 },
    );
    assert.deepEqual(result.queue, [], previousStatus);
  }

  const noSince = onAgents(
    {
      seen: { t1: { status: "working", turn: 1, createdMs: 111 } },
      queue: [],
    },
    [agent({ status: { state: "done", app: "claude-code" } })],
    NOW,
    { minTurnMs: 0 },
  );
  assert.deepEqual(noSince.queue, []);
});

test("onAgents never queues the same address and turn twice", () => {
  const before = { seen: { t1: seenWorking() }, queue: [] };
  const first = onAgents(
    before,
    [agent({ status: { state: "done", app: "claude-code" } })],
    NOW,
    { minTurnMs: 0 },
  );
  const again = onAgents(
    first,
    [agent({ status: { state: "done", app: "claude-code" } })],
    NOW + 1000,
    { minTurnMs: 0 },
  );
  assert.equal(again.queue.length, 1);

  const flip = onAgents(
    {
      seen: { t1: seenWorking(NOW - 10 * MINUTE) },
      queue: first.queue,
    },
    [agent({ status: { state: "done", app: "claude-code" } })],
    NOW + 2000,
    { minTurnMs: 0 },
  );
  assert.equal(flip.queue.length, 1);

  const nextTurnWorking = onAgents(
    first,
    [agent({ turn: 2 })],
    NOW + 3000,
    { minTurnMs: 0 },
  );
  const nextTurnDone = onAgents(
    nextTurnWorking,
    [agent({ turn: 2, status: { state: "done", app: "claude-code" } })],
    NOW + 4000,
    { minTurnMs: 0 },
  );
  assert.equal(nextTurnDone.queue.length, 2);
});

test("onAgents falls back to a top-level app name", () => {
  const result = onAgents(
    { seen: { t1: seenWorking() }, queue: [] },
    [
      {
        address: "t1",
        app: "vibe",
        status: { state: "done" },
        turn: 1,
        created_ms: 111,
      },
    ],
    NOW,
    { minTurnMs: 0 },
  );

  assert.equal(result.queue[0].app, "vibe");
});

test("onAgents tolerates missing app names and malformed records", () => {
  const result = onAgents(
    { seen: { t1: seenWorking() }, queue: [] },
    [
      agent({ status: { state: "done" } }),
      null,
      42,
      { address: "" },
      { address: "t2" },
    ],
    NOW,
    { minTurnMs: 0 },
  );

  assert.deepEqual(result.queue, [
    {
      address: "t1",
      app: null,
      createdMs: 111,
      turn: 1,
      enqueuedMs: NOW,
    },
  ]);
  assert.deepEqual(onAgents(null, null, NOW, { minTurnMs: 0 }), {
    seen: {},
    queue: [],
  });
});

const jobA = {
  address: "a",
  app: "claude",
  createdMs: 1,
  turn: 1,
  enqueuedMs: NOW,
};
const jobB = {
  address: "b",
  app: "vibe",
  createdMs: 2,
  turn: 2,
  enqueuedMs: NOW + 1,
};

test("nextJob takes the oldest job and leaves the rest", () => {
  const state = { notified: { k: 1 }, seen: {}, queue: [jobB, jobA] };
  const first = nextJob(state, false);

  assert.deepEqual(first.job, jobA);
  assert.deepEqual(first.state.queue, [jobB]);
  assert.deepEqual(first.state.notified, { k: 1 });
  assert.equal(state.queue.length, 2);
  assert.deepEqual(state.queue, [jobB, jobA]);
});

test("two queued jobs never run at once", () => {
  const state = { seen: {}, queue: [jobA, jobB] };

  const first = nextJob(state, false);
  assert.deepEqual(first.job, jobA);
  assert.deepEqual(first.state.queue, [jobB]);

  assert.equal(nextJob(first.state, true), null);

  const second = nextJob(first.state, false);
  assert.deepEqual(second.job, jobB);
  assert.deepEqual(second.state.queue, []);
});

test("nextJob returns null for a held lock, an empty queue or bad state", () => {
  assert.equal(nextJob({ queue: [jobA] }, true), null);
  assert.equal(nextJob({ queue: [] }, false), null);
  assert.equal(nextJob({}, false), null);
  assert.equal(nextJob(null, false), null);
  assert.equal(nextJob({ queue: [null, { address: "" }] }, false), null);
});

test("nextJob skips jobs until their retry backoff expires", () => {
  const delayed = { ...jobA, retries: 1, notBeforeMs: NOW + JOB_RETRY_DELAY_MS };
  assert.equal(nextJob({ queue: [delayed] }, false, NOW), null);
  assert.deepEqual(nextJob({ queue: [delayed] }, false, delayed.notBeforeMs).job, delayed);
});

test("retryJob backs off, counts retries, and gives up after three retries", () => {
  let state = { queue: [] };
  let job = jobA;
  for (let retries = 1; retries <= MAX_JOB_RETRIES; retries += 1) {
    state = retryJob(state, job, NOW);
    job = state.queue[0];
    assert.equal(job.retries, retries);
    assert.equal(job.notBeforeMs, NOW + JOB_RETRY_DELAY_MS * 2 ** (retries - 1));
    state = { queue: [] };
  }
  assert.deepEqual(retryJob({ queue: [] }, job, NOW), { queue: [] });
});

test("lockIsStale uses a five-minute deadline and treats garbage as stale", () => {
  const stamp = (startedMs) => JSON.stringify({ pid: 123, startedMs });

  assert.equal(lockIsStale(stamp(NOW - LOCK_STALE_MS + 1000), NOW), false);
  assert.equal(lockIsStale(stamp(NOW - LOCK_STALE_MS), NOW), false);
  assert.equal(lockIsStale(stamp(NOW - LOCK_STALE_MS - 1), NOW), true);
  assert.equal(lockIsStale(stamp(NOW + 1000), NOW), false);

  assert.equal(lockIsStale("", NOW), true);
  assert.equal(lockIsStale("not json", NOW), true);
  assert.equal(lockIsStale("null", NOW), true);
  assert.equal(lockIsStale("[]", NOW), true);
  assert.equal(lockIsStale(JSON.stringify({ pid: 1 }), NOW), true);
  assert.equal(
    lockIsStale(JSON.stringify({ pid: 1, startedMs: "now" }), NOW),
    true,
  );
  assert.equal(lockIsStale(stamp(NOW - 1000), null), true);
  assert.equal(lockIsStale({ pid: 1, startedMs: NOW - 1000 }, NOW), false);
});

test("lockIsOwned only accepts the matching ownership token", () => {
  const lock = JSON.stringify({ startedMs: NOW, token: "copy-a" });
  assert.equal(lockIsOwned(lock, "copy-a"), true);
  assert.equal(lockIsOwned(lock, "copy-b"), false);
  assert.equal(lockIsOwned("not json", "copy-a"), false);
  assert.equal(lockIsOwned(lock, ""), false);
});

test("canSend requires a live address, the same created_ms, and idle or done", () => {
  const item = { address: "t1", createdMs: 111 };
  const detail = {
    address: "t1",
    created_ms: 111,
    state: "live",
    status: { app: "claude-code", state: "idle" },
  };

  assert.equal(canSend(item, detail), true);
  assert.equal(
    canSend(item, { ...detail, status: { app: "claude-code", state: "done" } }),
    true,
  );

  // An app restart or replacement changes created_ms.
  assert.equal(canSend(item, { ...detail, created_ms: 222 }), false);
  assert.equal(canSend(item, { ...detail, state: "exited" }), false);
  assert.equal(
    canSend(item, {
      ...detail,
      status: { app: "claude-code", state: "working" },
    }),
    false,
  );
  assert.equal(
    canSend(item, { ...detail, status: { app: "claude-code", state: "blocked" } }),
    false,
  );
  assert.equal(canSend(item, { ...detail, address: "t2" }), false);
  assert.equal(canSend(item, { ...detail, status: null }), false);
  assert.equal(canSend(item, null), false);
  assert.equal(canSend(null, detail), false);
  assert.equal(canSend({ address: "t1" }, detail), false);
});
