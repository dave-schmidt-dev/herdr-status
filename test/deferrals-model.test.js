import { test } from "node:test";
import assert from "node:assert/strict";

import {
  DEFERRAL_SCHEMA_JSON,
  MODEL_ALIAS,
  MODEL_PRIMARY_SHARD,
  MODEL_REPO,
  MODEL_SHARD_FILES,
  buildModelArgs,
  classifyModelFailure,
  modelOverrides,
  pgrepPatternForModel,
  resolveModelRun,
} from "../mod/herdr-status/lib/deferral-model.js";
import {
  MAX_SCREEN_CHARS,
  buildPrompt,
  extractFinalContent,
  parseModelOutput,
} from "../mod/herdr-status/lib/deferrals.js";

const SHA = "06c1bf24df22f0045948928730f4ac8169a81f30";
const HOME = "/Users/example";
const HUB = `${HOME}/.cache/huggingface/hub`;
const REPO_DIR = `${HUB}/models--ggml-org--Qwen4-35B-A3B-GGUF`;
const SNAP_DIR = `${REPO_DIR}/snapshots/${SHA}`;
const BREW_BIN = "/opt/homebrew/bin/llama-completion";
const LOCAL_BUILD_BIN = `${HOME}/Documents/Projects/LLM/.build/llama.cpp/build/bin/llama-completion`;

test("Qwen4 model constants match installed ggml-org/Qwen4-35B-A3B-GGUF Q8_0", () => {
  assert.equal(MODEL_REPO, "ggml-org/Qwen4-35B-A3B-GGUF");
  assert.equal(MODEL_ALIAS, "qwen4-35b");
  assert.deepEqual(MODEL_SHARD_FILES, [
    "Qwen4-35B-A3B-Q8_0-00001-of-00003.gguf",
    "Qwen4-35B-A3B-Q8_0-00002-of-00003.gguf",
    "Qwen4-35B-A3B-Q8_0-00003-of-00003.gguf",
  ]);
  assert.equal(MODEL_PRIMARY_SHARD, MODEL_SHARD_FILES[0]);
});

test("parseModelOutput parses llama-completion output and ignores thinking blocks", () => {
  const withThinking = [
    '<think>{"items":[{"kind":"skipped","what":"from thinking"}]}</think>',
    '{"items":[{"kind":"unverified","what":"staging migration 0042 not run"}]} [end of text]',
    "",
  ].join("\n");

  assert.deepEqual(parseModelOutput(withThinking), {
    items: [{ kind: "unverified", what: "staging migration 0042 not run" }],
    error: null,
  });

  const unclosedThinking = '<think>{"items":[{"kind":"skipped","what":"truncated"}]}';
  assert.deepEqual(parseModelOutput(unclosedThinking), {
    items: [],
    error: "unfinished thinking",
  });
  assert.equal(extractFinalContent("<think></think>   ").error, "empty output");
});

test("buildPrompt bounds extreme screens to the trailing window", () => {
  const head = "HEAD_MARKER_SHOULD_BE_DROPPED ";
  const tail = "TAIL_MARKER_KEPT";
  const huge = `${head}${"x".repeat(MAX_SCREEN_CHARS + 500)}${tail}`;
  const prompt = buildPrompt(huge);

  assert.equal(prompt.includes("HEAD_MARKER_SHOULD_BE_DROPPED"), false);
  assert.equal(prompt.includes(tail), true);
});

test("resolveModelRun resolves the local snapshot and prefers the project build", async () => {
  const files = new Set(MODEL_SHARD_FILES.map((file) => `${SNAP_DIR}/${file}`));
  const bins = new Set([LOCAL_BUILD_BIN]);

  const resolved = await resolveModelRun({
    homeDir: HOME,
    overrides: null,
    readTextFile: async (path) => (path === `${REPO_DIR}/refs/main` ? `${SHA}\n` : null),
    checkPath: async (flag, path) => (flag === "-f" ? files.has(path) : bins.has(path)),
  });

  assert.equal(resolved.ok, true);
  assert.equal(resolved.modelPath, `${SNAP_DIR}/${MODEL_PRIMARY_SHARD}`);
  assert.equal(resolved.modelBin, LOCAL_BUILD_BIN);
  assert.equal(
    resolved.pgrepPattern,
    "Qwen4-35B-A3B-Q8_0-00001-of-00003\\.gguf",
  );
});

test("resolveModelRun fails when any of the 3 shards or binary is missing", async () => {
  const twoShards = new Set(
    MODEL_SHARD_FILES.slice(0, 2).map((file) => `${SNAP_DIR}/${file}`),
  );
  const missingShard = await resolveModelRun({
    homeDir: HOME,
    overrides: null,
    readTextFile: async () => SHA,
    checkPath: async (flag, path) =>
      flag === "-f" ? twoShards.has(path) : path === BREW_BIN,
  });
  assert.deepEqual(missingShard, {
    ok: false,
    error: "model file missing",
    retry: true,
  });

  const allShards = new Set(MODEL_SHARD_FILES.map((file) => `${SNAP_DIR}/${file}`));
  const missingBin = await resolveModelRun({
    homeDir: HOME,
    overrides: null,
    readTextFile: async () => SHA,
    checkPath: async (flag, path) => (flag === "-f" ? allShards.has(path) : false),
  });
  assert.deepEqual(missingBin, {
    ok: false,
    error: "model binary missing",
    retry: true,
  });
});

test("resolveModelRun rejects invalid snapshot refs and unsafe overrides", async () => {
  const traversalRef = await resolveModelRun({
    homeDir: HOME,
    overrides: null,
    readTextFile: async () => "../../etc/passwd",
    checkPath: async () => true,
  });
  assert.deepEqual(traversalRef, {
    ok: false,
    error: "invalid model snapshot ref",
    retry: false,
  });

  for (const [overrides, expected] of [
    [{ modelPath: "https://example.com/model.gguf" }, "invalid modelPath override"],
    [{ modelPath: "/tmp/../evil.gguf" }, "invalid modelPath override"],
    [{ modelPath: "/models/gemma-4.gguf" }, "invalid modelPath override"],
    [{ modelPath: "/models/not-gguf.bin" }, "invalid modelPath override"],
    [{ modelBin: "relative/llama-completion" }, "invalid modelBin override"],
    [{ modelBin: "/opt/homebrew/bin/llama-cli" }, "invalid modelBin override"],
    [{ hfHubCache: "hf://ggml-org/Qwen4-35B-A3B-GGUF" }, "invalid hfHubCache override"],
  ]) {
    const res = await resolveModelRun({
      homeDir: HOME,
      overrides,
      readTextFile: async () => SHA,
      checkPath: async () => true,
    });
    assert.deepEqual(res, { ok: false, error: expected, retry: false });
  }
});

test("resolveModelRun honors explicit local config overrides without silent fallback", async () => {
  const customModel = `${HOME}/models/custom-qwen4.gguf`;
  const customBin = `${HOME}/bin/llama-completion`;
  const files = new Set([customModel]);
  const bins = new Set([customBin, BREW_BIN]);

  const resolved = await resolveModelRun({
    homeDir: HOME,
    overrides: JSON.stringify({
      modelPath: "~/models/custom-qwen4.gguf",
      modelBin: "~/bin/llama-completion",
    }),
    readTextFile: async () => null,
    checkPath: async (flag, path) => (flag === "-f" ? files.has(path) : bins.has(path)),
  });
  assert.equal(resolved.ok, true);
  assert.equal(resolved.modelPath, customModel);
  assert.equal(resolved.modelBin, customBin);

  const missingExplicit = await resolveModelRun({
    homeDir: HOME,
    overrides: { modelBin: "/missing/llama-completion" },
    readTextFile: async () => SHA,
    checkPath: async (flag, path) =>
      flag === "-f" ? MODEL_SHARD_FILES.some((f) => path.endsWith(f)) : path === BREW_BIN,
  });
  assert.deepEqual(missingExplicit, {
    ok: false,
    error: "model binary missing",
    retry: true,
  });

  const parsed = modelOverrides({
    hfHubCache: "~/hf-cache/hub",
    modelBin: "/opt/homebrew/bin/llama-completion",
  }, HOME);
  assert.equal(parsed.hfHubCache, `${HOME}/hf-cache/hub`);
  assert.equal(parsed.modelBin, "/opt/homebrew/bin/llama-completion");
  assert.equal(parsed.invalidField, null);
  assert.equal(
    modelOverrides({ modelPath: "hf://ggml-org/qwen.gguf" }, HOME).invalidField,
    "modelPath",
  );
});

test("buildModelArgs constrains output offline and never uses download flags", () => {
  const args = buildModelArgs({
    modelPath: `${SNAP_DIR}/${MODEL_PRIMARY_SHARD}`,
    prompt: "Prompt text",
  });

  assert.ok(args.includes("--offline"));
  assert.ok(args.includes("-st"));
  assert.ok(args.includes("--jinja"));
  assert.ok(args.includes("--no-display-prompt"));
  assert.ok(args.includes("--no-escape"));
  assert.ok(args.includes("--no-warmup"));
  assert.equal(args[args.indexOf("--reasoning") + 1], "off");
  assert.equal(args[args.indexOf("--reasoning-budget") + 1], "0");
  assert.equal(args[args.indexOf("-c") + 1], "16384");
  assert.equal(args[args.indexOf("-n") + 1], "600");
  assert.equal(args[args.indexOf("--temp") + 1], "0.7");
  assert.equal(args[args.indexOf("--top-k") + 1], "20");
  assert.equal(args[args.indexOf("--top-p") + 1], "0.8");
  assert.equal(args[args.indexOf("--min-p") + 1], "0");
  assert.equal(args[args.indexOf("--presence-penalty") + 1], "1.5");
  assert.equal(args[args.indexOf("--repeat-penalty") + 1], "1");
  assert.equal(args[args.indexOf("-j") + 1], DEFERRAL_SCHEMA_JSON);
  assert.equal(args[args.indexOf("-p") + 1], "Prompt text");
  assert.equal(args.includes("-hf"), false);
  assert.equal(args.includes("-mu"), false);
  assert.equal(args.includes("--no-mmproj"), false);

});

test("classifyModelFailure and pgrepPatternForModel handle error classes and escaping", () => {
  assert.deepEqual(classifyModelFailure(1, "failed to open model file"), {
    error: "model file missing",
    incompatible: false,
  });
  assert.deepEqual(classifyModelFailure(1, "error loading model: unknown model architecture 'qwen4exp'"), {
    error: "incompatible llama.cpp build",
    incompatible: true,
  });
  assert.deepEqual(classifyModelFailure(2, "oom"), {
    error: "model: exit 2",
    incompatible: false,
  });
  assert.equal(
    pgrepPatternForModel("/tmp/my+model[1].gguf"),
    "my\\+model\\[1\\]\\.gguf",
  );
});
