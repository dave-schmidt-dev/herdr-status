import { test } from "node:test";
import assert from "node:assert/strict";

import {
  KIND_LABELS,
  deferralItemRow,
  groupDeferralRows,
  kindLabel,
} from "../mod/herdr-status/lib/deferral-view.js";

test("kindLabel maps every known kind and falls back for unknown kinds", () => {
  assert.equal(kindLabel("skipped"), "Skipped");
  assert.equal(kindLabel("unverified"), "Not verified");
  assert.equal(kindLabel("workaround"), "Workaround");
  assert.equal(kindLabel("deferred"), "Left for later");
  assert.equal(kindLabel("known_failure"), "Known failure");
  assert.equal(kindLabel("unpushed"), "Not pushed");
  assert.equal(Object.keys(KIND_LABELS).length, 6);

  assert.equal(kindLabel("custom_issue"), "Custom issue");
  assert.equal(kindLabel("other"), "Other");
  assert.equal(kindLabel(""), "");
  assert.equal(kindLabel(null), "");
});

test("deferralItemRow omits the address from line and puts space name in title", () => {
  const item = {
    key: "t1:4:known_failure:lint",
    address: "t1",
    kind: "known_failure",
    what: "lint fails on view.js",
  };
  const row = deferralItemRow(item, "open", { t1: "herdr" });
  assert.equal(row.line, "Known failure: lint fails on view.js");
  assert.equal(row.line.includes("t1"), false);
  assert.equal(row.line.includes("herdr"), false);
  assert.equal(row.title, "herdr: Known failure: lint fails on view.js");
  assert.equal(row.body, "herdr");
  assert.deepEqual(row.focus, { terminal: "t1" });
});

test("groupDeferralRows groups by address in first-seen order with display names", () => {
  const r1 = deferralItemRow(
    { key: "k1", address: "t1", kind: "skipped", what: "unit tests" },
    "open",
  );
  const r2 = deferralItemRow(
    { key: "k2", address: "t2", kind: "unpushed", what: "2 commits ahead" },
    "open",
  );
  const r3 = deferralItemRow(
    { key: "k3", address: "t1", kind: "workaround", what: "temp flag" },
    "open",
  );

  const groups = groupDeferralRows([r1, r2, r3], { t1: "herdr" });
  assert.deepEqual(
    groups.map((g) => ({ address: g.address, name: g.name, keys: g.rows.map((r) => r.key) })),
    [
      { address: "t1", name: "herdr", keys: ["deferral:k1", "deferral:k3"] },
      { address: "t2", name: "t2", keys: ["deferral:k2"] },
    ],
  );
  assert.deepEqual(groupDeferralRows(null, {}), []);
});
