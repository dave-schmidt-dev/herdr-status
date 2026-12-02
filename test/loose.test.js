import { test } from "node:test";
import assert from "node:assert/strict";

import {
  focusCommand,
  isStillLoose,
  liveContext,
  looseItems,
  parsePorcelainV2,
  responsibleAgent,
} from "../mod/herdr-status/lib/loose.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const STATUS_MS = 1796053740500;

const BASE = {
  address: "t1",
  cols: 120,
  created_ms: 1795883047933,
  cwd: "/Users/example",
  die_with_parent: false,
  exit_code: null,
  finished_ms: null,
  foreground: {
    argv: ["claude"],
    cwd: "/Users/example/repo",
    name: "claude",
    pid: 5141,
  },
  keep: true,
  name: null,
  notify: true,
  parent: null,
  pid: 88652,
  reason: null,
  rm: false,
  rows: 70,
  signal: null,
  state: "live",
  status: {
    app: "claude-code",
    state: "done",
  },
  status_ms: STATUS_MS,
  template: null,
  title: "claude",
  turn: 19,
  where: "Space / tab",
};

function live(overrides = {}) {
  return { ...BASE, ...overrides };
}

test("blocked and done-unread items use status_ms and the default thresholds", () => {
  const blocked = live({
    status: { app: "claude-code", state: "blocked" },
  });
  const unread = live({
    address: "t2",
    status: { app: "vibe", state: "done" },
  });

  const blockedNow = STATUS_MS + 11 * MINUTE;
  assert.deepEqual(looseItems([blocked], undefined, blockedNow), [
    {
      kind: "blocked",
      address: "t1",
      app: "claude-code",
      minutes: 11,
    },
  ]);

  const unreadNow = STATUS_MS + 2 * HOUR + 1;
  assert.deepEqual(looseItems([unread], undefined, unreadNow), [
    { kind: "unread", address: "t2", app: "vibe", minutes: 120 },
  ]);
});

test("ages exactly at a threshold do not emit", () => {
  const blocked = live({
    status: { app: "claude-code", state: "blocked" },
  });
  const done = live({
    status: { app: "claude-code", state: "done" },
  });

  assert.deepEqual(
    looseItems([blocked], undefined, STATUS_MS + 10 * MINUTE),
    [],
  );
  assert.deepEqual(
    looseItems([done], undefined, STATUS_MS + 2 * HOUR),
    [],
  );
});

test("only live terminals with a usable status_ms are considered", () => {
  const blocked = { app: "claude-code", state: "blocked" };
  const now = STATUS_MS + 3 * HOUR;

  assert.deepEqual(looseItems([], undefined, now), []);
  assert.deepEqual(looseItems(null, undefined, now), []);
  assert.deepEqual(
    looseItems([live({ state: "exited", status: blocked })], undefined, now),
    [],
  );
  assert.deepEqual(
    looseItems([live({ state: "dead", status: blocked })], undefined, now),
    [],
  );
  assert.deepEqual(
    looseItems(
      [live({ status: { app: "claude-code", state: "idle" } })],
      undefined,
      now,
    ),
    [],
  );
  assert.deepEqual(
    looseItems([live({ status: undefined })], undefined, now),
    [],
  );
  assert.deepEqual(
    looseItems([live({ status_ms: null, status: blocked })], undefined, now),
    [],
  );
  assert.deepEqual(
    looseItems([live({ status_ms: "1796053740500", status: blocked })], undefined, now),
    [],
  );
  assert.deepEqual(
    looseItems([live({ address: "", status: blocked })], undefined, now),
    [],
  );
  assert.deepEqual(
    looseItems([null, 42, "x"], undefined, now),
    [],
  );
});

test("future status timestamps and missing app names are handled", () => {
  const now = STATUS_MS;
  assert.deepEqual(
    looseItems(
      [
        live({
          status_ms: STATUS_MS + MINUTE,
          status: { app: "claude-code", state: "blocked" },
        }),
      ],
      undefined,
      now,
    ),
    [],
  );

  const [item] = looseItems(
    [live({ status: { state: "blocked" } })],
    undefined,
    STATUS_MS + 12 * MINUTE,
  );
  assert.equal(item.app, null);
  assert.equal(item.minutes, 12);
});

test("configuration overrides shorten the thresholds", () => {
  const now = STATUS_MS + 6 * MINUTE;
  const blocked = live({
    status: { app: "claude-code", state: "blocked" },
  });
  assert.deepEqual(looseItems([blocked], { blockedMs: 5 * MINUTE }, now), [
    { kind: "blocked", address: "t1", app: "claude-code", minutes: 6 },
  ]);

  const done = live({
    status: { app: "claude-code", state: "done" },
  });
  const doneNow = STATUS_MS + 45 * MINUTE;
  assert.deepEqual(looseItems([done], { unreadMs: 30 * MINUTE }, doneNow), [
    { kind: "unread", address: "t1", app: "claude-code", minutes: 45 },
  ]);
});

test("multiple details keep input order", () => {
  const now = STATUS_MS + 5 * HOUR;
  const first = live({
    address: "a",
    status_ms: now - 11 * MINUTE,
    status: { app: "claude-code", state: "blocked" },
  });
  const second = live({
    address: "b",
    status_ms: now - 3 * HOUR,
    status: { app: "vibe", state: "done" },
  });
  assert.deepEqual(looseItems([first, second], undefined, now), [
    { kind: "blocked", address: "a", app: "claude-code", minutes: 11 },
    { kind: "unread", address: "b", app: "vibe", minutes: 180 },
  ]);
});

test("parsePorcelainV2 counts changes and branch ahead", () => {
  const sample = [
    "# branch.oid 1111111111111111111111111111111111111111",
    "# branch.head main",
    "# branch.upstream origin/main",
    "# branch.ab +2 -0",
    "1 .M N... 100644 100644 100644 aaaaaaa aaaaaaa src/app.py",
    "? notes.txt",
    "",
  ].join("\n");

  assert.deepEqual(parsePorcelainV2(sample), { dirty: 2, ahead: 2 });
});

test("parsePorcelainV2 defaults ahead to zero without an upstream line", () => {
  const text = [
    "# branch.oid 1111111111111111111111111111111111111111",
    "# branch.head main",
    "1 .M N... 100644 100644 100644 aaaaaaa aaaaaaa src/app.py",
    "",
  ].join("\n");

  assert.deepEqual(parsePorcelainV2(text), { dirty: 1, ahead: 0 });
});

test("parsePorcelainV2 handles clean, renamed, unmerged, ignored, and CRLF output", () => {
  const clean = [
    "# branch.oid 1111111111111111111111111111111111111111",
    "# branch.head main",
    "# branch.upstream origin/main",
    "# branch.ab +0 -0",
    "",
  ].join("\n");
  assert.deepEqual(parsePorcelainV2(clean), { dirty: 0, ahead: 0 });

  const mixed = [
    "# branch.ab +12 -4",
    "! node_modules/",
    "2 R. N... 100644 100644 100644 aaaaaaa bbbbbbb R100 new name.txt\told name.txt",
    "u UU N... 100644 100644 100644 100644 aaaaaaa bbbbbbb ccccccc ddddddd conflict.txt",
    "",
  ].join("\r\n");
  assert.deepEqual(parsePorcelainV2(mixed), { dirty: 2, ahead: 12 });

  assert.deepEqual(parsePorcelainV2(""), { dirty: 0, ahead: 0 });
  assert.deepEqual(parsePorcelainV2(null), { dirty: 0, ahead: 0 });
});

test("isStillLoose drops entries whose agent is working again", () => {
  const ctx = liveContext(
    [
      { address: "t1", pane: "p1", status: "working" },
      { address: "t2", pane: "p2", status: "done" },
      { address: "t3", pane: "p3", status: "blocked" },
      { address: "t4", pane: "p4", status: "idle" },
    ],
    [
      { pane: "p1", cwd: "/repo/a/src" },
      { pane: "p2", cwd: "/repo/b" },
    ],
  );
  assert.equal(isStillLoose({ kind: "unread", address: "t1" }, ctx), false);
  assert.equal(isStillLoose({ kind: "unread", address: "t2" }, ctx), true);
  assert.equal(isStillLoose({ kind: "unread", address: "t4" }, ctx), false);
  assert.equal(isStillLoose({ kind: "blocked", address: "t3" }, ctx), true);
  assert.equal(isStillLoose({ kind: "blocked", address: "t1" }, ctx), false);
  assert.equal(isStillLoose({ kind: "deferral", address: "t1" }, ctx), false);
  assert.equal(isStillLoose({ kind: "deferral", address: "t2" }, ctx), true);
  assert.equal(isStillLoose({ kind: "deferral", address: "t4" }, ctx), true);
  assert.equal(isStillLoose({ kind: "deferral", address: "gone" }, ctx), false);
  assert.equal(isStillLoose({ kind: "git", top: "/repo/a" }, ctx), false);
  assert.equal(isStillLoose({ kind: "git", top: "/repo/ab" }, ctx), true);
  assert.equal(isStillLoose({ kind: "git", top: "/repo/b" }, ctx), true);
  assert.equal(isStillLoose({ kind: "dead" }, ctx), true);
});

test("responsibleAgent picks first idle or done agent inside top", () => {
  const panes = [
    { pane: "p1", cwd: "/other/place" },
    { pane: "p2", cwd: "/repo/top2" },
    { pane: "p3", cwd: "/repo/top/sub" },
    { pane: "p4", cwd: "/repo/top" },
  ];
  const agents = [
    { address: "t1", pane: "p1", status: "idle", space_name: "Other" },
    { address: "t2", pane: "p2", status: "idle", space_name: "Prefix" },
    { address: "t3", pane: "p3", status: "working", space_name: "Busy" },
    { address: "t4", pane: "p4", status: "done", space_name: "Main" },
  ];

  assert.deepEqual(responsibleAgent("/repo/top", agents, panes), {
    address: "t4",
    name: "Main",
  });
  assert.equal(
    responsibleAgent("/repo/top", agents.slice(0, 3), panes),
    null,
  );
  assert.equal(
    responsibleAgent("/repo/top", [{ address: "t5", pane: "p4", status: "blocked" }], panes),
    null,
  );
});

test("focusCommand shows a session by pane so its space and tab are selected", () => {
  const agentsNow = [
    { address: "t1", pane: "p1" },
    { address: "t2", pane: null },
  ];
  assert.deepEqual(focusCommand({ terminal: "t1" }, agentsNow), {
    command: "pane.focus",
    args: { pane: "p1" },
  });
  assert.deepEqual(focusCommand({ terminal: "t2" }, agentsNow), {
    command: "terminal.peek",
    args: { terminal: "t2" },
  });
  assert.deepEqual(focusCommand({ pane: "p9" }, agentsNow), {
    command: "pane.focus",
    args: { pane: "p9" },
  });
  assert.equal(focusCommand({ terminal: "gone" }, agentsNow), null);
  assert.equal(focusCommand(null, agentsNow), null);
});
