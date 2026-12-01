import { test } from "node:test";
import assert from "node:assert/strict";

import {
  deadMarkerRelevant,
  gradusFor,
  workerRows,
} from "../mod/herdr-status/lib/workers.js";

const NOW = Date.parse("2026-11-30T19:44:14+00:00");

const CONFIG = {
  tools: {
    agy: { gradus: "Antigravity" },
    copilot: { gradus: "Copilot" },
    vibe: { gradus: "Vibe Code" },
    mistral: { gradus: null },
    cursor: { gradus: "Cursor" },
    opencode: { gradus: "OpenCode Go" },
    claude: { gradus: null },
    codex: { gradus: null },
  },
};

const STATUS = {
  running: [
    {
      pid: 58367,
      started_unix: 1796066414.761305,
      id: "20261130-1420-dc7d9c",
      requested: "auto",
      repo: "/Users/example/repo",
      title: "Task example",
      session: "claude:example",
      tool: "opencode",
      log: "/Users/example/.agent/.logs/side-worker/20261130-1420-dc7d9c/opencode.log",
      progress: {
        event: "heartbeat",
        events: {
          subprocess_progress: 41,
          heartbeat: 88,
        },
        observed_at: "2026-11-30T19:42:14+00:00",
      },
      elapsed_s: 1328,
      log_bytes: 140780,
    },
  ],
  dead: [
    {
      pid: 44597,
      started_unix: 1795462795.345567,
      id: "20261123-1439-2a9e81",
      requested: "auto",
      repo: "/private/var/folders/5v/r81klg6s0_x13f75m58hkj3m0000gn/T/01a209eb-743c-76c3-be72-5fa1341a6012/tmp.9iyNzV/wt",
      title:
        "Implement launch and six-hour refresh while DueGood desktop is open. Use existin",
      session: "codex:01a209eb-743c-76c3-be72-5fa1341a6012",
      tool: "agy",
      log: "/Users/example/.agent/.logs/side-worker/20261123-1439-2a9e81/agy.log",
      progress: {
        event: "heartbeat",
        events: {
          provider_buffered: 1,
          heartbeat: 7,
        },
        observed_at: "2026-11-23T19:41:40+00:00",
      },
      elapsed_s: 604947,
      log_bytes: 19,
    },
  ],
};

test("worker rows use the real side-worker status shape", () => {
  const rows = workerRows(STATUS, CONFIG, NOW);

  assert.deepEqual(rows, [
    {
      id: "20261130-1420-dc7d9c",
      tool: "opencode",
      repo: "/Users/example/repo",
      title: "Task example",
      elapsedS: 1328,
      heartbeatAgeS: 120,
      gradus: "OpenCode Go",
    },
    {
      id: "20261123-1439-2a9e81",
      tool: "agy",
      repo: "/private/var/folders/5v/r81klg6s0_x13f75m58hkj3m0000gn/T/01a209eb-743c-76c3-be72-5fa1341a6012/tmp.9iyNzV/wt",
      title:
        "Implement launch and six-hour refresh while DueGood desktop is open. Use existin",
      elapsedS: 604947,
      heartbeatAgeS: 604954,
      gradus: "Antigravity",
      state: "dead",
    },
  ]);
});

test("missing heartbeats and elapsed times degrade to null or derived values", () => {
  const withoutHeartbeat = { ...STATUS.running[0], progress: undefined };
  let rows = workerRows({ running: [withoutHeartbeat] }, CONFIG, NOW);
  assert.equal(rows[0].heartbeatAgeS, null);
  assert.equal(rows[0].elapsedS, 1328);

  const badHeartbeat = {
    ...STATUS.running[0],
    progress: { event: "heartbeat", events: {}, observed_at: "not a timestamp" },
  };
  rows = workerRows({ running: [badHeartbeat] }, CONFIG, NOW);
  assert.equal(rows[0].heartbeatAgeS, null);

  const noElapsed = {
    ...STATUS.running[0],
    elapsed_s: undefined,
    started_unix: NOW / 1000 - 30.9,
  };
  rows = workerRows({ running: [noElapsed] }, CONFIG, NOW);
  assert.equal(rows[0].elapsedS, 30);

  const deadWithoutProgress = { ...STATUS.dead[0], progress: undefined };
  rows = workerRows({ dead: [deadWithoutProgress] }, CONFIG, NOW);
  assert.equal(rows[0].heartbeatAgeS, null);
  assert.equal(rows[0].state, "dead");
});

test("empty and malformed status payloads produce no rows", () => {
  assert.deepEqual(workerRows(null, CONFIG, NOW), []);
  assert.deepEqual(workerRows({}, CONFIG, NOW), []);
  assert.deepEqual(workerRows({ running: null, dead: [] }, CONFIG, NOW), []);
  assert.deepEqual(workerRows({ running: [null, 42], dead: ["x"] }, CONFIG, NOW), []);
});

test("gradusFor prefers config names and applies the fallback map", () => {
  assert.equal(gradusFor("agy", CONFIG), "Antigravity");
  assert.equal(gradusFor("copilot", CONFIG), "Copilot");
  assert.equal(gradusFor("vibe", CONFIG), "Vibe Code");
  assert.equal(gradusFor("cursor", CONFIG), "Cursor");
  assert.equal(gradusFor("opencode", CONFIG), "OpenCode Go");

  assert.equal(gradusFor("mistral", CONFIG), "Vibe");
  assert.equal(gradusFor("claude", CONFIG), "Claude");
  assert.equal(gradusFor("codex", CONFIG), "Codex");

  assert.equal(gradusFor("claude", null), "Claude");
  assert.equal(gradusFor("opencode", null), null);
  assert.equal(gradusFor("unknown", CONFIG), null);
  assert.equal(gradusFor("", CONFIG), null);
  assert.equal(gradusFor("opencode", CONFIG.tools), "OpenCode Go");
  assert.equal(gradusFor("vibe", { tools: { vibe: { gradus: "" } } }), null);
  assert.equal(gradusFor("vibe", { tools: { vibe: { gradus: "  " } } }), null);
  assert.equal(gradusFor("toString", CONFIG), null);
});

test("deadMarkerRelevant hides markers whose clone is gone or that are a day old", () => {
  assert.equal(deadMarkerRelevant({ heartbeatAgeS: 60, elapsedS: 600 }, true), true);
  assert.equal(deadMarkerRelevant({ heartbeatAgeS: 60, elapsedS: 600 }, false), false);
  assert.equal(deadMarkerRelevant({ heartbeatAgeS: 90000, elapsedS: 90000 }, true), false);
  assert.equal(deadMarkerRelevant({ heartbeatAgeS: null, elapsedS: 90000 }, true), false);
  assert.equal(deadMarkerRelevant({ heartbeatAgeS: null, elapsedS: null }, true), true);
});
