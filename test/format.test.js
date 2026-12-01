import { test } from "node:test";
import assert from "node:assert/strict";
import { displayAddress, formatExhaustedLine } from "../mod/herdr-status/lib/format.js";

const viewHelpers = { displayAddress, formatExhaustedLine };

test("displayAddress uses a display name and falls back to the address", () => {
  assert.equal(viewHelpers.displayAddress("t21", { t21: "Claude Code" }), "Claude Code");
  assert.equal(viewHelpers.displayAddress("t21", undefined), "t21");
  assert.equal(viewHelpers.displayAddress("t21", { t22: "Claude Code" }), "t21");
  assert.equal(viewHelpers.displayAddress("t21", { t21: "" }), "t21");
});

test("formatExhaustedLine groups providers and parenthesizes reset labels", () => {
  const now = new Date(2026, 11, 1, 12);
  const todayAtSeven = new Date(2026, 11, 1, 19).toISOString();
  const laterDate = new Date(2026, 11, 12, 12).toISOString();

  assert.equal(
    viewHelpers.formatExhaustedLine(
      [
        { name: "Codex", resetIso: todayAtSeven },
        { name: "Copilot", resetIso: todayAtSeven },
        { name: "Cursor", resetIso: laterDate },
      ],
      now.getTime(),
    ),
    "Out: Codex, Copilot (19:00) · Cursor (Dec 12)",
  );
});
