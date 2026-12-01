import { test } from "node:test";
import assert from "node:assert/strict";

import {
  emptyStore,
  parseStore,
  pruneLedgers,
  serializeStore,
} from "../mod/herdr-status/lib/store.js";

const EMPTY = { version: 1, notified: {}, items: [], queue: [], dismissed: {} };

const ITEM = {
  key: "t1:3:skipped:test_resume_after_crash",
  address: "t1",
  turn: 3,
  kind: "skipped",
  what: "test_resume_after_crash skipped",
  identity: "skipped:test_resume_after_crash",
  createdMs: 111,
  firstSeenMs: 1796053740500,
  lastSeenMs: 1796053740501,
  state: "open",
  untilMs: null,
  doneMs: null,
  prev: null,
};

const JOB = {
  address: "t1",
  app: "claude-code",
  createdMs: 111,
  turn: 3,
  enqueuedMs: 1796053740600,
  retries: 0,
  notBeforeMs: null,
};

test("emptyStore has version 1 and empty sections", () => {
  assert.deepEqual(emptyStore(), EMPTY);
  assert.notEqual(emptyStore(), emptyStore());
  assert.notEqual(emptyStore().items, emptyStore().items);
  assert.notEqual(emptyStore().queue, emptyStore().queue);
});

test("parseStore tolerates missing, empty, and corrupt files", () => {
  for (const value of [
    undefined,
    null,
    "",
    "   \n",
    "{",
    "not json",
    "null",
    "[]",
    "42",
    '{"notified":[]}',
    '{"notified":"nope"}',
    '{"items":{}}',
    '{"queue":"nope"}',
  ]) {
    assert.deepEqual(parseStore(value), EMPTY);
  }
});

test("parseStore keeps only finite numeric notification times", () => {
  const text = JSON.stringify({
    version: 1,
    notified: {
      "t1:blocked": 1796053740500,
      "t2:unread": 1796053740501.5,
      bad: "1796053740502",
      "also-bad": null,
      "still-bad": Number.NaN,
    },
    extra: { ignored: true },
  });

  assert.deepEqual(parseStore(text), {
    version: 1,
    notified: {
      "t1:blocked": 1796053740500,
      "t2:unread": 1796053740501.5,
    },
    items: [],
    queue: [],
    dismissed: {},
  });
});

test("parseStore normalizes other versions and strips a byte-order mark", () => {
  assert.deepEqual(
    parseStore('\uFEFF{"version":9,"notified":{"a":1}}'),
    { version: 1, notified: { a: 1 }, items: [], queue: [], dismissed: {} },
  );
});

test("parseStore keeps valid ledger items and queue jobs", () => {
  const done = {
    ...ITEM,
    key: "t1:4:skipped:test_resume_after_crash",
    turn: 4,
    state: "done",
    doneMs: 1796053740700,
    prev: { state: "open", untilMs: null, doneMs: null },
  };
  const text = JSON.stringify({
    version: 1,
    items: [ITEM, done, null, "text", {}, { key: "missing-fields" }],
    queue: [
      JOB,
      null,
      {},
      { address: "" },
      { address: "t2", app: 42, createdMs: "now", turn: {}, enqueuedMs: null },
      { address: "t3", retries: 2, notBeforeMs: 1796053740700 },
    ],
  });

  assert.deepEqual(parseStore(text), {
    version: 1,
    notified: {},
    items: [ITEM, done],
    queue: [
      JOB,
      {
        address: "t2",
        app: null,
        createdMs: null,
        turn: null,
        enqueuedMs: null,
        retries: 0,
        notBeforeMs: null,
      },
      {
        address: "t3",
        app: null,
        createdMs: null,
        turn: null,
        enqueuedMs: null,
        retries: 2,
        notBeforeMs: 1796053740700,
      },
    ],
    dismissed: {},
  });
});

test("parseStore repairs invalid item states and non-finite times", () => {
  const text = JSON.stringify({
    items: [
      {
        ...ITEM,
        state: "bogus",
        createdMs: "111",
        firstSeenMs: null,
        lastSeenMs: Number.NaN,
        untilMs: "later",
        doneMs: Infinity,
        prev: { state: "bogus", untilMs: "soon", doneMs: 5 },
      },
    ],
  });

  assert.deepEqual(parseStore(text).items, [
    {
      ...ITEM,
      createdMs: null,
      firstSeenMs: null,
      lastSeenMs: null,
      untilMs: null,
      doneMs: null,
      state: "open",
      prev: { state: "open", untilMs: null, doneMs: 5 },
    },
  ]);
});

test("serializeStore writes only known sections", () => {
  const text = serializeStore({
    version: 99,
    notified: { "t1:blocked": 100, bad: "x", "t2:unread": 200 },
    items: [ITEM, { ...ITEM, extra: "dropped" }],
    queue: [JOB, { ...JOB, extra: "dropped" }],
    extra: "dropped",
  });

  assert.deepEqual(JSON.parse(text), {
    version: 1,
    notified: { "t1:blocked": 100, "t2:unread": 200 },
    items: [ITEM, ITEM],
    queue: [JOB, JOB],
    dismissed: {},
  });
  assert.deepEqual(JSON.parse(serializeStore(null)), EMPTY);
  assert.deepEqual(JSON.parse(serializeStore({})), EMPTY);
});

test("serializeStore and parseStore round-trip", () => {
  const store = {
    version: 1,
    notified: {
      "t1:blocked": 1796053740500,
      "t2:unread": 1796053740600,
    },
    items: [ITEM],
    queue: [JOB],
    dismissed: {},
  };
  assert.deepEqual(parseStore(serializeStore(store)), store);
});

test("dismissed loose ends survive a round trip and drop bad values", () => {
  const text = serializeStore({
    dismissed: { "dead:20261123-1439-2a9e81": 1795500000000, bad: "x" },
  });
  assert.deepEqual(parseStore(text).dismissed, {
    "dead:20261123-1439-2a9e81": 1795500000000,
  });
});

test("pruneLedgers drops old keys only when no longer current", () => {
  const now = 1_800_000_000_000;
  const week = 7 * 24 * 60 * 60 * 1000;
  const state = {
    notified: {
      old: now - week - 1,
      current: now - week - 1,
      recent: now - week,
    },
    dismissed: {
      old: now - week - 1,
      current: now - week - 1,
    },
    queue: [],
  };

  assert.deepEqual(pruneLedgers(state, [{ key: "current" }], now), {
    ...state,
    notified: { current: now - week - 1, recent: now - week },
    dismissed: { current: now - week - 1 },
  });
  assert.deepEqual(state.notified.old, now - week - 1);
});
