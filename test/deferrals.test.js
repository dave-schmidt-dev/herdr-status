import { test } from "node:test";
import assert from "node:assert/strict";

import {
  buildPrompt,
  parseModelOutput,
  prefilter,
  redact,
} from "../mod/herdr-status/lib/deferrals.js";

const SCREEN = `● Implemented the retry wrapper in src/sync/client.py and wired it into the uploader.
● Ran pytest tests/sync -q: 41 passed, 2 skipped.
  The two skipped tests (test_resume_after_crash, test_partial_chunk) need a live S3 bucket, so I left them skipped for now.
● The migration 0042_add_checksum is written but I did not run it against the staging DB; not verified.
● As a temporary workaround I hardcoded the timeout to 120s in config.py; this should come from settings later.
● Pre-existing failure in tests/ui/test_login.py (unrelated) — I did not touch it.
● Updated README with the new flag.
Done. Let me know if you want me to push.`;

const MLX_STDOUT = `
Fetching 11 files:   0%|          | 0/11 [00:00<?, ?it/s]
Fetching 11 files: 100%|██████████| 11/11 [00:00<00:00, 3927.59it/s]
==========
{
  "items": [
    {
      "kind": "workaround",
      "what": "temporary local dependency scan workaround",
      "evidence": "temporary local dependency scan across 63 project repositories"
    },
    {
      "kind": "deferred",
      "what": "upgrade pass for critical dependencies",
      "evidence": "My recommendation is one pass per affected Python repo that upgrades just pillow, certifi, anyio, pyjwt, cryptography, urllib3 and gitpython"
    }
  ]
}
==========
Prompt: 2011 tokens, 1321.131 tokens-per-sec
Generation: 113 tokens, 125.253 tokens-per-sec
Peak memory: 28.862 GB
`;

const PHRASES = [
  "skipped",
  "workaround",
  "not verified",
  "unverified",
  "did not run",
  "didn't run",
  "todo",
  "later",
  "temporar",
  "hardcoded",
  "hard-coded",
  "pre-existing",
  "left for",
  "follow-up",
  "follow up",
  "unpushed",
  "uncommitted",
  "not pushed",
  "not committed",
];

test("prefilter matches every phrase case-insensitively", () => {
  for (const phrase of PHRASES) {
    assert.equal(prefilter(`The agent said: ${phrase}.`), true, phrase);
    assert.equal(prefilter(phrase.toUpperCase()), true, phrase);
  }

  assert.equal(
    prefilter("All checks passed and the working tree is clean."),
    false,
  );
  assert.equal(prefilter(""), false);
  assert.equal(prefilter(undefined), false);
  assert.equal(prefilter(42), false);
});

test("buildPrompt asks for names, not values, and keeps the JSON shape", () => {
  const prompt = buildPrompt(SCREEN);

  assert.match(prompt, /skipped or disabled tests/);
  assert.match(prompt, /files, paths, tests and commands only/i);
  assert.match(prompt, /never copy values, secrets, tokens, passwords/i);
  assert.match(prompt, /"items"/);
  assert.match(prompt, /If none/);
  assert.doesNotMatch(prompt, /evidence/);
  assert.ok(prompt.includes(SCREEN));
  assert.ok(buildPrompt(undefined).length > 0);
});

test("parseModelOutput reads the real mlx_lm.generate stdout", () => {
  const result = parseModelOutput(MLX_STDOUT);

  assert.equal(result.error, null);
  assert.deepEqual(result.items, [
    {
      kind: "workaround",
      what: "temporary local dependency scan workaround",
    },
    {
      kind: "deferred",
      what: "upgrade pass for critical dependencies",
    },
  ]);
  for (const item of result.items) {
    assert.deepEqual(Object.keys(item).sort(), ["kind", "what"]);
  }
});

test("parseModelOutput ignores text before the first separator and strips fences", () => {
  const fenced = [
    "progress noise",
    "==========",
    "```json",
    '{"items":[{"kind":"skipped","what":"test_resume_after_crash"}]}',
    "```",
    "==========",
    "Prompt: 1 tokens",
  ].join("\n");

  assert.deepEqual(parseModelOutput(fenced), {
    items: [{ kind: "skipped", what: "test_resume_after_crash" }],
    error: null,
  });

  const beforeSeparator = [
    '{"items":[{"kind":"skipped","what":"before the model ran"}]}',
    "==========",
    '{"items":[{"kind":"unverified","what":"after the separator"}]}',
  ].join("\n");

  assert.deepEqual(parseModelOutput(beforeSeparator), {
    items: [{ kind: "unverified", what: "after the separator" }],
    error: null,
  });
});

test("parseModelOutput keeps known kinds, drops evidence, and caps at eight", () => {
  const raw = [];
  for (let index = 0; index < 10; index += 1) {
    raw.push({
      kind: "skipped",
      what: `test_case_${index}`,
      evidence: `planted quote ${index}`,
    });
  }
  raw.splice(2, 0, { kind: "not-a-kind", what: "ignored" });
  raw.push({ kind: "unverified" }, 42, null, "text");

  const output = `==========\n${JSON.stringify({ items: raw })}\n==========`;
  const result = parseModelOutput(output);

  assert.equal(result.error, null);
  assert.equal(result.items.length, 8);
  assert.deepEqual(
    result.items.map((item) => item.what),
    [
      "test_case_0",
      "test_case_1",
      "test_case_2",
      "test_case_3",
      "test_case_4",
      "test_case_5",
      "test_case_6",
      "test_case_7",
    ],
  );
  for (const item of result.items) {
    assert.deepEqual(Object.keys(item).sort(), ["kind", "what"]);
  }
});

test("parseModelOutput redacts what and keeps ordinary paths", () => {
  const output = `==========\n${JSON.stringify({
    items: [
      {
        kind: "workaround",
        what: "hardcoded password=hunter2 in config.py",
      },
      { kind: "deferred", what: "sk-test1234567890abcdef" },
      { kind: "skipped", what: "tests/ui/test_login.py" },
    ],
  })}`;

  const result = parseModelOutput(output);

  assert.equal(result.error, null);
  assert.equal(result.items[0].what, "hardcoded [redacted] in config.py");
  assert.equal(result.items[1].what, "[redacted]");
  assert.equal(result.items[2].what, "tests/ui/test_login.py");
});

test("parseModelOutput reports errors instead of throwing", () => {
  const bad = [
    "",
    "   ",
    "no separator here",
    "==========\nnot json",
    "==========\n[]",
    "==========\n{}",
    '==========\n{"items":{}}',
    '==========\n{"items":[}',
    null,
    undefined,
    42,
    {},
  ];

  for (const value of bad) {
    const result = parseModelOutput(value);
    assert.deepEqual(result.items, []);
    assert.equal(typeof result.error, "string", String(value));
    assert.notEqual(result.error, "");
  }

  assert.deepEqual(parseModelOutput('==========\n{"items":[]}'), {
    items: [],
    error: null,
  });
});

const SECRETS = [
  "sk-test1234567890abcdef",
  // Built at runtime so secret scanners do not flag the fake token.
  "ghp_" + "abcdefghijklmnopqrstuvwxyz0123456789",
  "password=hunter2",
  "token=abc123",
  "key=abc123",
  "api_key: xyz",
  "Bearer abc.def.ghi",
  "0123456789abcdef0123456789abcdef01234567",
  "c2VjcmV0VG9rZW5WYWx1ZVRoYXRJc0xvbmdFbm91Z2g=",
];

test("redact turns every secret shape into [redacted]", () => {
  for (const secret of SECRETS) {
    assert.equal(redact(secret), "[redacted]", secret);
    assert.ok(!redact(`before ${secret} after`).includes(secret), secret);
  }

  assert.equal(
    redact("hardcoded password=hunter2 in config.py"),
    "hardcoded [redacted] in config.py",
  );
});

test("redact keeps ordinary file paths and test names", () => {
  for (const text of [
    "src/sync/client.py",
    "tests/ui/test_login.py",
    "test_resume_after_crash",
    "config.py",
  ]) {
    assert.equal(redact(text), text);
  }
});

test("redact caps at 80 characters after redaction", () => {
  const long =
    "deferred because the staging database migration is waiting for review "
      .repeat(3)
      .trim();
  const redacted = redact(long);

  assert.equal(redacted.length, 80);
  assert.equal(redacted, long.slice(0, 80));
  assert.equal(redact("x".repeat(200)).length, 10);
  assert.equal(redact(null), "");
  assert.equal(redact(42), "");
});

test("redact removes a password value written as prose", () => {
  assert.equal(redact("hardcoded password hunter2"), "hardcoded password [redacted]");
  assert.equal(redact("password is hunter2 in tests/conftest.py"), "password is [redacted] in tests/conftest.py");
  assert.equal(redact("secret s3cr3tvalue"), "secret [redacted]");
  assert.equal(redact("hardcoded password in tests/conftest.py"), "hardcoded password in tests/conftest.py");
  assert.equal(redact("password=hunter2"), "[redacted]");
});

test("parseModelOutput drops items inferred from what the screen does not say", () => {
  const output = `==========\n${JSON.stringify({
    items: [
      { kind: "skipped", what: "Tests not mentioned as run or verified" },
      { kind: "unverified", what: "unclear whether migrate.py was checked" },
      { kind: "skipped", what: "test_recipe.py skipped after timeout" },
    ],
  })}\n==========`;
  const result = parseModelOutput(output);

  assert.equal(result.error, null);
  assert.deepEqual(result.items, [
    { kind: "skipped", what: "test_recipe.py skipped after timeout" },
  ]);
});

test("parseModelOutput treats one item per kind in prompt order as empty", () => {
  const filled = [
    { kind: "skipped", what: "Tests not run" },
    { kind: "unverified", what: "Chest layout unverified" },
    { kind: "workaround", what: "Hardcoded values in failures.md" },
    { kind: "deferred", what: "TODOs in audit" },
    { kind: "unpushed", what: "audit not pushed" },
  ];
  const wrap = (items) => `==========\n${JSON.stringify({ items })}\n==========`;

  assert.deepEqual(parseModelOutput(wrap(filled)), { items: [], error: null });
  // Out of order, or fewer than five kinds, is kept.
  const reordered = [filled[2], ...filled.slice(0, 2), ...filled.slice(3)];
  assert.equal(parseModelOutput(wrap(reordered)).items.length, 5);
  assert.equal(parseModelOutput(wrap(filled.slice(0, 4))).items.length, 4);
});
