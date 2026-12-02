import { test } from "node:test";
import assert from "node:assert/strict";

import {
  DONE_SUPPRESS_MS,
  due,
  identity,
  merge,
  pruneDone,
  pruneEnded,
  setState,
  supersede,
  undo,
} from "../mod/herdr-status/lib/ledger.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = 1_800_000_000_000;

function candidate(overrides = {}) {
  return {
    address: "t1",
    turn: 3,
    kind: "skipped",
    what: "test_resume_after_crash skipped",
    createdMs: 111,
    ...overrides,
  };
}

test("identity collapses paraphrases that name the same tests", () => {
  assert.equal(
    identity(
      "skipped",
      "skipped test_resume_after_crash and test_partial_chunk",
    ),
    identity(
      "skipped",
      "test_partial_chunk and test_resume_after_crash were skipped",
    ),
  );
  assert.equal(
    identity("skipped", "skipped test_resume_after_crash"),
    "skipped:test_resume_after_crash",
  );
});

test("identity uses paths and files and ignores their order and case", () => {
  assert.equal(
    identity("deferred", "src/sync/client.py retry later"),
    identity("deferred", "later retry in src/sync/client.py."),
  );
  assert.equal(
    identity("deferred", "fix src\\sync\\client.py"),
    identity("deferred", "fix src/sync/client.py"),
  );
  assert.notEqual(
    identity("deferred", "src/sync/client.py"),
    identity("deferred", "src/sync/upload.py"),
  );
  assert.notEqual(
    identity("skipped", "test_resume_after_crash"),
    identity("unverified", "test_resume_after_crash"),
  );
});

test("identity falls back to sorted normalized words", () => {
  assert.equal(
    identity("deferred", "Fix the later cleanup"),
    identity("deferred", "the later cleanup fix"),
  );
  assert.equal(
    identity("deferred", "SAME words HERE"),
    identity("deferred", "same here words"),
  );
  assert.notEqual(
    identity("deferred", "cleanup the cache"),
    identity("deferred", "cleanup the database"),
  );
});

test("merge creates an item with the documented shape", () => {
  const items = merge([], candidate(), NOW);

  assert.equal(items.length, 1);
  const item = items[0];
  assert.deepEqual(item, {
    key: "t1:3:skipped:test_resume_after_crash",
    address: "t1",
    turn: 3,
    kind: "skipped",
    what: "test_resume_after_crash skipped",
    identity: "skipped:test_resume_after_crash",
    createdMs: 111,
    firstSeenMs: NOW,
    lastSeenMs: NOW,
    state: "open",
    untilMs: null,
    doneMs: null,
    prev: null,
  });
});

test("merge folds a new turn into an open item without mutating the input", () => {
  const first = merge([], candidate(), NOW);
  const snapshot = JSON.parse(JSON.stringify(first));

  const folded = merge(
    first,
    candidate({
      turn: 4,
      what: "test_resume_after_crash still skipped",
      createdMs: 222,
    }),
    NOW + HOUR,
  );

  assert.equal(folded.length, 1);
  assert.equal(folded[0].turn, 4);
  assert.equal(
    folded[0].key,
    "t1:4:skipped:test_resume_after_crash",
  );
  assert.equal(folded[0].what, "test_resume_after_crash still skipped");
  assert.equal(folded[0].createdMs, 222);
  assert.equal(folded[0].firstSeenMs, NOW);
  assert.equal(folded[0].lastSeenMs, NOW + HOUR);
  assert.equal(folded[0].state, "open");
  assert.deepEqual(first, snapshot);

  const otherAddress = merge(
    folded,
    candidate({ address: "t2", turn: 1 }),
    NOW + 2 * HOUR,
  );
  assert.equal(otherAddress.length, 2);
});

test("a Done item suppresses the same identity for seven days only", () => {
  const open = merge([], candidate(), NOW);
  const done = setState(open, open[0].key, "done", NOW + 2 * HOUR);

  assert.equal(done[0].state, "done");
  assert.equal(done[0].doneMs, NOW + 2 * HOUR);

  const within = merge(
    done,
    candidate({ turn: 5, what: "test_resume_after_crash skipped again" }),
    NOW + 3 * HOUR,
  );
  assert.equal(within.length, 1);
  assert.equal(within[0].state, "done");

  const different = merge(
    done,
    candidate({ turn: 5, what: "test_partial_chunk skipped" }),
    NOW + 3 * HOUR,
  );
  assert.equal(different.length, 2);
  assert.equal(different[1].state, "open");

  const after = merge(
    done,
    candidate({ turn: 6 }),
    NOW + 2 * HOUR + DONE_SUPPRESS_MS + 1,
  );
  assert.equal(after.length, 1);
  assert.equal(after[0].state, "open");
  assert.equal(after[0].turn, 6);
});

test("merge drops Done entries after their suppression window", () => {
  const first = merge([], candidate(), NOW);
  const done = setState(first, first[0].key, "done", NOW);
  const after = merge(
    done,
    candidate({ what: "test_partial_chunk skipped" }),
    NOW + DONE_SUPPRESS_MS + 1,
  );
  assert.equal(after.length, 1);
  assert.equal(after[0].identity, "skipped:test_partial_chunk");
  assert.equal(pruneDone(done, NOW + DONE_SUPPRESS_MS).length, 1);
  assert.equal(pruneDone(done, NOW + DONE_SUPPRESS_MS + 1).length, 0);
});

test("an active snooze absorbs a new turn but keeps its deadline", () => {
  const open = merge([], candidate(), NOW);
  const snoozed = setState(open, open[0].key, "snoozed", NOW, NOW + HOUR);

  const folded = merge(
    snoozed,
    candidate({ turn: 4, what: "test_resume_after_crash skipped later" }),
    NOW + 30 * MINUTE,
  );

  assert.equal(folded.length, 1);
  assert.equal(folded[0].state, "snoozed");
  assert.equal(folded[0].untilMs, NOW + HOUR);
  assert.equal(folded[0].key, snoozed[0].key);
  assert.equal(folded[0].turn, 3);
  assert.equal(folded[0].lastSeenMs, NOW + 30 * MINUTE);
  assert.equal(folded[0].what, "test_resume_after_crash skipped later");
});

test("an expired snooze reopens when the same deferral reappears", () => {
  const open = merge([], candidate(), NOW);
  const snoozed = setState(open, open[0].key, "snoozed", NOW, NOW + HOUR);

  const revived = merge(
    snoozed,
    candidate({ turn: 5 }),
    NOW + 2 * HOUR,
  );

  assert.equal(revived.length, 1);
  assert.equal(revived[0].state, "open");
  assert.equal(revived[0].untilMs, null);
  assert.equal(revived[0].doneMs, null);
  assert.equal(revived[0].turn, 5);
  assert.equal(revived[0].prev, null);
});

test("setState records done and snoozed state plus a one-step undo", () => {
  const open = merge([], candidate(), NOW);
  const key = open[0].key;

  const done = setState(open, key, "done", NOW + MINUTE);
  assert.equal(done[0].state, "done");
  assert.equal(done[0].doneMs, NOW + MINUTE);
  assert.equal(done[0].untilMs, null);
  assert.deepEqual(done[0].prev, {
    state: "open",
    untilMs: null,
    doneMs: null,
  });

  const undone = undo(done, key);
  assert.equal(undone[0].state, "open");
  assert.equal(undone[0].doneMs, null);
  assert.equal(undone[0].prev, null);

  const snoozed = setState(open, key, "snoozed", NOW);
  assert.equal(snoozed[0].state, "snoozed");
  assert.equal(snoozed[0].untilMs, NOW + DAY);
  assert.equal(snoozed[0].doneMs, null);

  const until = setState(open, key, "snoozed", NOW, NOW + 2 * HOUR);
  assert.equal(until[0].untilMs, NOW + 2 * HOUR);

  const back = undo(snoozed, key);
  assert.equal(back[0].state, "open");
  assert.equal(back[0].untilMs, null);

  assert.deepEqual(setState(open, "missing", "done", NOW), open);
  assert.deepEqual(setState(open, key, "invalid", NOW), open);
  assert.deepEqual(undo(open, key), open);
  assert.deepEqual(open[0].state, "open");
});

test("due contains new items and open items after 24 hours", () => {
  const fresh = merge([], candidate(), NOW);
  assert.equal(due(fresh, NOW).length, 1);

  const seen = merge(fresh, candidate({ turn: 4 }), NOW + HOUR);
  assert.equal(seen[0].lastSeenMs, NOW + HOUR);
  assert.deepEqual(due(seen, NOW + HOUR), []);
  assert.deepEqual(due(seen, NOW + 23 * HOUR), []);
  assert.equal(due(seen, NOW + 24 * HOUR).length, 1);
  assert.equal(due(seen, NOW + 30 * HOUR).length, 1);

  const reseen = merge(seen, candidate({ turn: 5 }), NOW + 20 * HOUR);
  assert.equal(reseen[0].lastSeenMs, NOW + 20 * HOUR);
  assert.deepEqual(due(reseen, NOW + 20 * HOUR), []);
  assert.equal(due(reseen, NOW + 24 * HOUR).length, 1);

  const snoozed = setState(
    seen,
    seen[0].key,
    "snoozed",
    NOW + 24 * HOUR,
    NOW + 2 * DAY,
  );
  assert.deepEqual(due(snoozed, NOW + 25 * HOUR), []);
  assert.equal(due(snoozed, NOW + 2 * DAY).length, 1);

  const done = setState(seen, seen[0].key, "done", NOW + HOUR);
  assert.deepEqual(due(done, NOW + 10 * DAY), []);
  assert.deepEqual(due(null, NOW), []);
});

test("supersede removes older-turn open and snoozed items for that address only", () => {
  let items = merge([], candidate({ address: "t1", turn: 3, what: "test_a skipped" }), NOW);
  items = merge(items, candidate({ address: "t1", turn: 3, what: "test_b skipped" }), NOW);
  items = merge(items, candidate({ address: "t1", turn: 3, what: "test_c skipped" }), NOW);
  items = merge(items, candidate({ address: "t1", turn: 5, what: "test_d skipped" }), NOW);
  items = merge(items, candidate({ address: "t2", turn: 3, what: "test_e skipped" }), NOW);

  items = setState(items, "t1:3:skipped:test_b", "snoozed", NOW, NOW + HOUR);
  items = setState(items, "t1:3:skipped:test_c", "done", NOW);

  const next = supersede(items, "t1", 5);
  assert.deepEqual(
    next.map((item) => item.key),
    [
      "t1:3:skipped:test_c",
      "t1:5:skipped:test_d",
      "t2:3:skipped:test_e",
    ],
  );
  assert.equal(items.length, 5);
});

test("pruneEnded removes non-live open and snoozed items, keeps done, and no-ops on empty", () => {
  let items = merge([], candidate({ address: "t1", turn: 1, what: "test_a skipped" }), NOW);
  items = merge(items, candidate({ address: "t2", turn: 1, what: "test_b skipped" }), NOW);
  items = merge(items, candidate({ address: "t2", turn: 2, what: "test_c skipped" }), NOW);
  items = merge(items, candidate({ address: "t3", turn: 1, what: "test_d skipped" }), NOW);

  items = setState(items, "t2:1:skipped:test_b", "snoozed", NOW, NOW + HOUR);
  items = setState(items, "t2:2:skipped:test_c", "done", NOW);

  assert.equal(pruneEnded(items, []).length, 4);
  assert.equal(pruneEnded(items, null).length, 4);

  const pruned = pruneEnded(items, ["t1"]);
  assert.deepEqual(
    pruned.map((item) => item.key),
    ["t1:1:skipped:test_a", "t2:2:skipped:test_c"],
  );
});
