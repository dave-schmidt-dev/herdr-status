import { test } from "node:test";
import assert from "node:assert/strict";

import {
  emptyStore,
  parseStore,
  serializeStore,
} from "../mod/herdr-status/lib/store.js";

test("emptyStore has version 1 and an empty notified set", () => {
  assert.deepEqual(emptyStore(), { version: 1, notified: {} });
  assert.notEqual(emptyStore(), emptyStore());
});

test("parseStore tolerates missing, empty, and corrupt files", () => {
  assert.deepEqual(parseStore(undefined), { version: 1, notified: {} });
  assert.deepEqual(parseStore(null), { version: 1, notified: {} });
  assert.deepEqual(parseStore(""), { version: 1, notified: {} });
  assert.deepEqual(parseStore("   \n"), { version: 1, notified: {} });
  assert.deepEqual(parseStore("{"), { version: 1, notified: {} });
  assert.deepEqual(parseStore("not json"), { version: 1, notified: {} });
  assert.deepEqual(parseStore("null"), { version: 1, notified: {} });
  assert.deepEqual(parseStore("[]"), { version: 1, notified: {} });
  assert.deepEqual(parseStore("42"), { version: 1, notified: {} });
  assert.deepEqual(parseStore('{"notified":[]}'), { version: 1, notified: {} });
  assert.deepEqual(
    parseStore('{"notified":"nope"}'),
    { version: 1, notified: {} },
  );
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
  });
});

test("parseStore normalizes other versions and strips a byte-order mark", () => {
  assert.deepEqual(
    parseStore('\uFEFF{"version":9,"notified":{"a":1}}'),
    { version: 1, notified: { a: 1 } },
  );
});

test("serializeStore writes only version and the notified set", () => {
  const text = serializeStore({
    version: 99,
    notified: { "t1:blocked": 100, bad: "x", "t2:unread": 200 },
    extra: "dropped",
  });

  assert.deepEqual(JSON.parse(text), {
    version: 1,
    notified: { "t1:blocked": 100, "t2:unread": 200 },
  });
  assert.deepEqual(JSON.parse(serializeStore(null)), {
    version: 1,
    notified: {},
  });
  assert.deepEqual(JSON.parse(serializeStore({})), { version: 1, notified: {} });
});

test("serializeStore and parseStore round-trip", () => {
  const store = {
    version: 1,
    notified: {
      "t1:blocked": 1796053740500,
      "t2:unread": 1796053740600,
    },
  };
  assert.deepEqual(parseStore(serializeStore(store)), store);
});
