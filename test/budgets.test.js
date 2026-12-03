import { test } from "node:test";
import assert from "node:assert/strict";

import { budgetRows, resetLabel, splitExhausted } from "../mod/herdr-status/lib/budgets.js";
import { DEFAULTS, withOverrides } from "../mod/herdr-status/lib/config.js";

const UPDATED_AT = "2026-11-30T14:41:37.828550-05:00";
const UPDATED_MS = Date.parse(UPDATED_AT);
const NOW = UPDATED_MS + 60_000;

const SNAPSHOT = {
  updated_at: UPDATED_AT,
  providers: [
    {
      name: "Codex",
      ok: true,
      windows: [
        {
          id: "weekly",
          percent_left: 0.0,
          reset_iso: "2026-11-30T20:16:48-05:00",
          window_hours: 168.0,
          pace_delta: -0.033250944857804235,
        },
      ],
    },
    {
      name: "Claude",
      ok: true,
      windows: [
        {
          id: "weekly",
          percent_left: 68.0,
          reset_iso: "2026-12-01T20:59:59.793017-05:00",
          window_hours: 168.0,
          pace_delta: 0.49879711196759263,
        },
      ],
    },
    {
      name: "Antigravity",
      ok: true,
      windows: [
        {
          id: "five_hour",
          percent_left: 100.0,
          reset_iso: "2026-11-30T19:41:37-05:00",
          window_hours: 5.0,
          pace_delta: 0.00004603055555540969,
        },
        {
          id: "weekly",
          percent_left: 0.0,
          reset_iso: "2026-12-03T05:00:07-05:00",
          window_hours: 168.0,
          pace_delta: -0.3708815665509259,
        },
      ],
    },
    {
      name: "Antigravity (Claude)",
      ok: true,
      windows: [
        {
          id: "five_hour",
          percent_left: 100.0,
          reset_iso: "2026-11-30T19:41:37-05:00",
          window_hours: 5.0,
          pace_delta: 0.00004603055555540969,
        },
        {
          id: "weekly",
          percent_left: 0.0,
          reset_iso: "2026-12-01T14:09:30-05:00",
          window_hours: 168.0,
          pace_delta: -0.139669595651455,
        },
      ],
    },
    {
      name: "Copilot",
      ok: true,
      windows: [
        {
          id: "premium",
          percent_left: 0.0,
          reset_iso: "2026-11-30T19:00:00-05:00",
          window_hours: 715.0,
          pace_delta: -0.006022599630924631,
        },
      ],
    },
    {
      name: "Cursor",
      ok: true,
      windows: [
        {
          id: "ac",
          percent_left: 0.0,
          reset_iso: "2026-12-12T06:46:06-05:00",
          window_hours: 720.0,
          pace_delta: -0.3889923500964506,
        },
        {
          id: "ap",
          percent_left: 0.0,
          reset_iso: "2026-12-12T06:46:06-05:00",
          window_hours: 720.0,
          pace_delta: -0.3889923500964506,
        },
      ],
    },
    {
      name: "OpenCode Go",
      ok: true,
      windows: [
        {
          id: "five_hour",
          percent_left: 93.32,
          reset_iso: "2026-11-30T15:04:41-05:00",
          window_hours: 5.0,
          pace_delta: 0.8563571416666665,
        },
        {
          id: "weekly",
          percent_left: 95.49,
          reset_iso: "2026-12-06T19:00:00-05:00",
          window_hours: 168.0,
          pace_delta: 0.07212524561838618,
        },
        {
          id: "monthly",
          percent_left: 91.17,
          reset_iso: "2026-12-24T07:21:33-05:00",
          window_hours: 720.0,
          pace_delta: 0.12188704805169759,
        },
      ],
    },
    {
      name: "Vibe",
      ok: true,
      windows: [
        {
          id: "api_billing",
          percent_left: 86.0077,
          reset_iso: "2026-12-01T00:00:00+00:00",
          window_hours: 720.0,
          pace_delta: 0.8540962239776234,
        },
      ],
    },
    {
      name: "Vibe Code",
      ok: true,
      windows: [
        {
          id: "billing_cycle",
          percent_left: 0.0,
          reset_iso: "2026-12-01T00:00:00+00:00",
          window_hours: 720.0,
          pace_delta: -0.0059807760223765435,
        },
      ],
    },
  ],
};

function byName(rows, name) {
  return rows.find((row) => row.name === name);
}

test("budget rows follow gradus.py window and level rules", () => {
  const rows = budgetRows(SNAPSHOT, NOW);

  assert.equal(rows.length, 9);
  assert.deepEqual(byName(rows, "Codex"), {
    name: "Codex",
    percentLeft: 0,
    resetIso: "2026-11-30T20:16:48-05:00",
    level: "red",
    stale: false,
  });
  assert.deepEqual(byName(rows, "Claude"), {
    name: "Claude",
    percentLeft: 68,
    resetIso: "2026-12-01T20:59:59.793017-05:00",
    level: "ok",
    stale: false,
  });
  assert.deepEqual(byName(rows, "Antigravity"), {
    name: "Antigravity",
    percentLeft: 0,
    resetIso: "2026-12-03T05:00:07-05:00",
    level: "red",
    stale: false,
  });
  assert.deepEqual(byName(rows, "Copilot"), {
    name: "Copilot",
    percentLeft: 0,
    resetIso: "2026-11-30T19:00:00-05:00",
    level: "red",
    stale: false,
  });
  assert.deepEqual(byName(rows, "Cursor"), {
    name: "Cursor",
    percentLeft: 0,
    resetIso: "2026-12-12T06:46:06-05:00",
    level: "red",
    stale: false,
  });
  assert.deepEqual(byName(rows, "OpenCode Go"), {
    name: "OpenCode Go",
    percentLeft: 91.17,
    resetIso: "2026-12-24T07:21:33-05:00",
    level: "ok",
    stale: false,
  });
  assert.equal(byName(rows, "Vibe").percentLeft, 86.0077);
  assert.equal(byName(rows, "Vibe").level, "ok");
  assert.equal(byName(rows, "Vibe Code").level, "red");
  assert.ok(rows.every((row) => row.stale === false));
});

test("overrides change the thresholds without changing defaults", () => {
  const before = { ...DEFAULTS };
  const noPace = {
    updated_at: UPDATED_AT,
    providers: [
      { name: "Plain", ok: true, windows: [{ id: "w", percent_left: 68 }] },
    ],
  };
  assert.equal(
    budgetRows(noPace, NOW, { amberBelow: 70, redBelow: 5 })[0].level,
    "amber",
  );
  const rows = budgetRows(SNAPSHOT, NOW, { paceAmberBehind: 0, paceRedBehind: 50 });
  assert.equal(byName(rows, "Claude").level, "ok");
  assert.deepEqual(DEFAULTS, before);
});

function paced(name, windows) {
  return budgetRows({ updated_at: UPDATED_AT, providers: [{ name, ok: true, windows }] }, NOW)[0];
}

test("pace drives the color over the remaining percentage", () => {
  // Plenty left but burning fast: amber, then red.
  assert.equal(paced("A", [{ id: "w", percent_left: 60, pace_delta: -0.08 }]).level, "amber");
  assert.equal(paced("A", [{ id: "w", percent_left: 60, pace_delta: -0.17 }]).level, "red");
  // Little left but on pace: green.
  assert.equal(paced("A", [{ id: "w", percent_left: 4, pace_delta: 0.01 }]).level, "ok");
  // Exactly at a threshold stays on the milder side.
  assert.equal(paced("A", [{ id: "w", percent_left: 50, pace_delta: -0.05 }]).level, "ok");
  // Empty is always red, whatever the pace.
  assert.equal(paced("A", [{ id: "w", percent_left: 0, pace_delta: 0.2 }]).level, "red");
});

test("pace uses the worst window, except Cursor uses its picked pool", () => {
  const two = paced("Two", [
    { id: "five_hour", percent_left: 90, pace_delta: 0.3 },
    { id: "weekly", percent_left: 95, pace_delta: -0.2 },
  ]);
  assert.equal(two.level, "red");
  const cursor = paced("Cursor", [
    { id: "ac", percent_left: 40, pace_delta: 0.02 },
    { id: "ap", percent_left: 10, pace_delta: -0.4 },
  ]);
  assert.equal(cursor.percentLeft, 40);
  assert.equal(cursor.level, "ok");
});

test("a window without pace falls back to the remaining-percentage cutoffs", () => {
  const mixed = paced("Mixed", [
    { id: "a", percent_left: 20, pace_delta: null },
  ]);
  assert.equal(mixed.level, "amber");
});

test("Cursor uses max(ac, ap) while other providers use the smallest window", () => {
  const snapshot = {
    updated_at: UPDATED_AT,
    providers: [
      {
        name: "Cursor",
        ok: true,
        windows: [
          { id: "ac", percent_left: 20, reset_iso: "ac-reset" },
          { id: "ap", percent_left: 5, reset_iso: "ap-reset" },
        ],
      },
      {
        name: "Cursor",
        ok: true,
        windows: [{ id: "ap", percent_left: 30, reset_iso: "api-reset" }],
      },
      {
        name: "Cursor",
        ok: true,
        windows: [
          { id: "ac", percent_left: 0, reset_iso: "ac-reset" },
          { id: "ap", percent_left: 4, reset_iso: "ap-reset" },
        ],
      },
      {
        name: "Two windows",
        ok: true,
        windows: [
          { id: "five_hour", percent_left: 20, reset_iso: "short-reset" },
          { id: "weekly", percent_left: 5, reset_iso: "long-reset" },
        ],
      },
    ],
  };

  const rows = budgetRows(snapshot, NOW);
  assert.deepEqual(rows[0], {
    name: "Cursor",
    percentLeft: 20,
    resetIso: "ac-reset",
    level: "amber",
    stale: false,
  });
  assert.equal(rows[1].percentLeft, 30);
  assert.equal(rows[1].resetIso, "api-reset");
  assert.equal(rows[1].level, "ok");
  assert.equal(rows[2].percentLeft, 4);
  assert.equal(rows[2].level, "red");
  assert.deepEqual(byName(rows, "Two windows"), {
    name: "Two windows",
    percentLeft: 5,
    resetIso: "long-reset",
    level: "red",
    stale: false,
  });
});

test("missing, failed, and non-numeric windows are unknown", () => {
  const snapshot = {
    updated_at: UPDATED_AT,
    providers: [
      {
        name: "Broken",
        ok: false,
        windows: [{ id: "weekly", percent_left: 50, reset_iso: "x" }],
      },
      { name: "No windows", ok: true, windows: [] },
      {
        name: "Null window",
        ok: true,
        windows: [
          { id: "weekly", percent_left: null, reset_iso: "null-reset" },
        ],
      },
      {
        name: "Mixed",
        ok: true,
        windows: [
          { id: "weekly", percent_left: null, reset_iso: "null-reset" },
          { id: "monthly", percent_left: 12, reset_iso: "mixed-reset" },
        ],
      },
    ],
  };

  const rows = budgetRows(snapshot, NOW);
  assert.deepEqual(byName(rows, "Broken"), {
    name: "Broken",
    percentLeft: 50,
    resetIso: "x",
    level: "unknown",
    stale: false,
  });
  assert.deepEqual(byName(rows, "No windows"), {
    name: "No windows",
    percentLeft: null,
    resetIso: null,
    level: "unknown",
    stale: false,
  });
  assert.equal(byName(rows, "Null window").percentLeft, null);
  assert.equal(byName(rows, "Null window").level, "unknown");
  assert.deepEqual(byName(rows, "Mixed"), {
    name: "Mixed",
    percentLeft: 12,
    resetIso: "mixed-reset",
    level: "amber",
    stale: false,
  });
});

test("dict-shaped providers and missing entries still produce rows", () => {
  const snapshot = {
    updated_at: UPDATED_AT,
    providers: {
      Ghost: null,
      Cursor: {
        ok: true,
        windows: [
          { id: "ac", percent_left: 0, reset_iso: "ac-reset" },
          { id: "ap", percent_left: 30, reset_iso: "ap-reset" },
        ],
      },
      Claude: {
        name: "Claude",
        ok: true,
        windows: [{ id: "weekly", percent_left: 44, reset_iso: "claude-reset" }],
      },
    },
  };

  const rows = budgetRows(snapshot, NOW);
  assert.deepEqual(rows, [
    {
      name: "Ghost",
      percentLeft: null,
      resetIso: null,
      level: "unknown",
      stale: false,
    },
    {
      name: "Cursor",
      percentLeft: 30,
      resetIso: "ap-reset",
      level: "ok",
      stale: false,
    },
    {
      name: "Claude",
      percentLeft: 44,
      resetIso: "claude-reset",
      level: "ok",
      stale: false,
    },
  ]);
});

test("stale is snapshot-wide and tolerates missing or bad updated_at", () => {
  assert.equal(budgetRows({ providers: SNAPSHOT.providers }, NOW)[0].stale, true);
  assert.equal(
    budgetRows({ updated_at: "not a date", providers: SNAPSHOT.providers }, NOW)[0]
      .stale,
    true,
  );
  assert.equal(
    budgetRows(
      { updated_at: UPDATED_AT, providers: SNAPSHOT.providers },
      UPDATED_MS + DEFAULTS.staleMs,
    )[0].stale,
    false,
  );
  assert.equal(
    budgetRows(
      { updated_at: UPDATED_AT, providers: SNAPSHOT.providers },
      UPDATED_MS + DEFAULTS.staleMs + 1,
    )[0].stale,
    true,
  );
  assert.deepEqual(budgetRows(null, NOW), []);
  assert.deepEqual(budgetRows({}, NOW), []);
  assert.deepEqual(budgetRows({ updated_at: UPDATED_AT, providers: [] }, NOW), []);
});

test("withOverrides merges valid values and ignores bad ones", () => {
  assert.deepEqual(withOverrides(null), { ...DEFAULTS });
  assert.deepEqual(withOverrides("not json"), { ...DEFAULTS });
  assert.deepEqual(withOverrides([1, 2]), { ...DEFAULTS });
  assert.deepEqual(
    withOverrides({
      amberBelow: 30,
      redBelow: 5,
      paceAmberBehind: 3,
      paceRedBehind: 20,
      staleMs: 1000,
      blockedMs: 2000,
      unreadMs: 3000,
      minTurnMs: 4000,
    }),
    {
      amberBelow: 30,
      redBelow: 5,
      paceAmberBehind: 3,
      paceRedBehind: 20,
      staleMs: 1000,
      blockedMs: 2000,
      unreadMs: 3000,
      minTurnMs: 4000,
    },
  );
  assert.deepEqual(
    withOverrides({
      amberBelow: "30",
      redBelow: -1,
      staleMs: Number.NaN,
      blockedMs: null,
      unknown: 1,
    }),
    { ...DEFAULTS },
  );
  assert.deepEqual(withOverrides('{"amberBelow":40}'), {
    ...DEFAULTS,
    amberBelow: 40,
  });
});

test("splitExhausted groups 0% rows by soonest reset and drops unknown rows", () => {
  const rows = [
    { name: "Codex", percentLeft: 0, resetIso: "2026-11-30T20:16:00-05:00" },
    { name: "Claude", percentLeft: 66, resetIso: null },
    { name: "Cursor", percentLeft: 0, resetIso: null },
    { name: "Copilot", percentLeft: 0, resetIso: "2026-11-30T19:00:00-05:00" },
    { name: "Gemini", percentLeft: null, resetIso: null },
  ];
  const { available, exhausted } = splitExhausted(rows);
  assert.deepEqual(available.map((r) => r.name), ["Claude"]);
  assert.deepEqual(exhausted.map((r) => r.name), ["Copilot", "Codex", "Cursor"]);
  assert.deepEqual(splitExhausted(undefined), { available: [], exhausted: [] });
});

test("resetLabel shows the time today and the date otherwise", () => {
  const now = new Date(2026, 10, 30, 21, 37).getTime();
  assert.equal(resetLabel(new Date(2026, 10, 30, 22, 5).toISOString(), now), "22:05");
  assert.equal(resetLabel(new Date(2026, 11, 1, 5, 0).toISOString(), now), "12/1");
  assert.equal(resetLabel(new Date(2026, 11, 7, 6, 46).toISOString(), now), "12/7");
  assert.equal(resetLabel(null, now), "");
  assert.equal(resetLabel("nonsense", now), "");
});
