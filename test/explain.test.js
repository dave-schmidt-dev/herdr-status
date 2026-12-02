import { test } from "node:test";
import assert from "node:assert/strict";

import { explain, plural } from "../mod/herdr-status/lib/explain.js";

test("plural formats singular and plural counts", () => {
  assert.equal(plural(1, "uncommitted file"), "1 uncommitted file");
  assert.equal(plural(2, "uncommitted file"), "2 uncommitted files");
  assert.equal(plural(0, "unpushed commit"), "0 unpushed commits");
});

test("explain formats every deferral kind and the other-kind fallback", () => {
  const names = { t1: "herdr" };

  assert.equal(
    explain({ kind: "skipped", address: "t1", what: "integration tests" }, names),
    "herdr skipped a check, so this hasn't been tested: integration tests.",
  );
  assert.equal(
    explain({ item: { kind: "unverified", address: "t1", what: "new modal" } }, names),
    "herdr made this change but didn't confirm it works: new modal.",
  );
  assert.equal(
    explain({ kind: "workaround", address: "t1", what: "hardcoded timeout" }, names),
    "herdr used a temporary shortcut that should be replaced with a proper fix: hardcoded timeout.",
  );
  assert.equal(
    explain({ kind: "deferred", address: "t1", what: "cleanup helper" }, names),
    "herdr left this for later: cleanup helper.",
  );
  assert.equal(
    explain({ kind: "known_failure", address: "t1", what: "lint on view.js" }, names),
    "Something is still broken and herdr left it that way: lint on view.js.",
  );
  assert.equal(
    explain({ kind: "unpushed", address: "t1", what: "2 commits on main" }, names),
    "This work is only on this Mac, not on the remote yet: 2 commits on main.",
  );
  assert.equal(
    explain({ kind: "other_kind", address: "t1", what: "manual check needed" }, names),
    "herdr flagged this: manual check needed.",
  );
});

test("explain formats blocked and unread rows with where fallback", () => {
  const names = { t1: "herdr" };

  assert.equal(
    explain(
      { kind: "blocked", address: "t1", app: "claude-code", where: "herdr / tab 1", minutes: 15 },
      names,
    ),
    "claude-code in herdr / tab 1 has been waiting for your answer for 15 min.",
  );
  assert.equal(
    explain(
      { kind: "unread", address: "t1", app: "vibe", where: "", minutes: 130 },
      names,
    ),
    "vibe in herdr finished 130 min ago and you haven't read the result.",
  );
});

test("explain formats git rows with zero halves omitted and singular/plural", () => {
  assert.equal(
    explain({ kind: "git", repo: "herdr", dirty: 1, ahead: 1 }),
    "herdr has 1 uncommitted file and 1 unpushed commit, so this work isn't backed up.",
  );
  assert.equal(
    explain({ kind: "git", repo: "herdr", dirty: 3, ahead: 2 }),
    "herdr has 3 uncommitted files and 2 unpushed commits, so this work isn't backed up.",
  );
  assert.equal(
    explain({ kind: "git", repo: "herdr", dirty: 2, ahead: 0 }),
    "herdr has 2 uncommitted files, so this work isn't backed up.",
  );
  assert.equal(
    explain({ kind: "git", repo: "herdr", dirty: 0, ahead: 1 }),
    "herdr has 1 unpushed commit, so this work isn't backed up.",
  );
});

test("explain formats dead worker markers", () => {
  assert.equal(
    explain({ kind: "dead", tool: "codex", repo: "herdr" }),
    "A codex side-worker run in herdr stopped without cleaning up its status marker. Nothing is lost; it is safe to clear.",
  );
});
