import { test } from "node:test";
import assert from "node:assert/strict";

import { gitRows } from "../mod/herdr-status/lib/git.js";

test("gitRows keeps the first pane per repository while polling in parallel", async () => {
  const calls = [];
  const rows = await gitRows(
    [
      { cwd: "/repo/sub", pane: "first" },
      { cwd: "/repo/sub", pane: "duplicate-cwd" },
      { cwd: "/repo", pane: "second" },
    ],
    async (_command, args, options) => {
      calls.push({ args, cwd: options.cwd });
      if (args[0] === "rev-parse") {
        return { code: 0, stdout: "/repo\n", stderr: "" };
      }
      return {
        code: 0,
        stdout: "? new-file\n# branch.ab +2 -0\n",
        stderr: "",
      };
    },
  );

  assert.equal(calls.filter(({ args }) => args[0] === "rev-parse").length, 2);
  assert.equal(calls.filter(({ args }) => args[0] === "--no-optional-locks").length, 1);
  assert.deepEqual(rows.items.map((item) => item.key), ["git:/repo"]);
  assert.deepEqual(rows.items[0].focus, { pane: "first" });
});
