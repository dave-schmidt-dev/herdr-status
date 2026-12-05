/** Local Qwen4 snapshot selection and offline llama.cpp invocation settings. */

import { KINDS } from "./deferrals.js";

export const MODEL_REPO = "ggml-org/Qwen4-35B-A3B-GGUF";
export const MODEL_ALIAS = "qwen4-35b";
export const MODEL_CACHE_DIR = "models--ggml-org--Qwen4-35B-A3B-GGUF";
export const MODEL_SHARD_FILES = Object.freeze([
  "Qwen4-35B-A3B-Q8_0-00001-of-00003.gguf",
  "Qwen4-35B-A3B-Q8_0-00002-of-00003.gguf",
  "Qwen4-35B-A3B-Q8_0-00003-of-00003.gguf",
]);
export const MODEL_PRIMARY_SHARD = MODEL_SHARD_FILES[0];
export const DEFERRAL_SCHEMA = Object.freeze({
  type: "object",
  properties: {
    items: {
      type: "array",
      maxItems: 8,
      items: {
        type: "object",
        properties: {
          kind: { type: "string", enum: [...KINDS] },
          what: { type: "string" },
        },
        required: ["kind", "what"],
        additionalProperties: false,
      },
    },
  },
  required: ["items"],
  additionalProperties: false,
});
export const DEFERRAL_SCHEMA_JSON = JSON.stringify(DEFERRAL_SCHEMA);

const SHA1_HEX = /^[0-9a-f]{40}$/;
const MODEL_MISSING_NEEDLES = [
  "failed to load model",
  "failed to open",
  "no such file",
];
const INCOMPATIBLE_ARCH_NEEDLES = [
  "unknown model architecture",
  "arch not supported",
  "unsupported model",
];

/** Read only local-path model overrides from the existing config file. */
export function modelOverrides(overrides, homeDir = "") {
  let data = overrides;
  if (typeof data === "string") {
    try {
      data = JSON.parse(data.replace(/^\uFEFF/, ""));
    } catch {
      data = {};
    }
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) data = {};

  const home = typeof homeDir === "string" ? homeDir.replace(/\/+$/, "") : "";
  const local = (key, raw, mustMatch = null) => {
    if (raw === undefined || raw === null || raw === "") {
      return { path: null, error: null };
    }
    if (typeof raw !== "string") return { path: null, error: key };
    let path = raw.trim();
    if (path === "") return { path: null, error: null };
    if (path.startsWith("~/")) {
      if (!home.startsWith("/")) return { path: null, error: key };
      path = home + path.slice(1);
    }
    if (
      !path.startsWith("/") ||
      path.split("/").includes("..") ||
      /[\0\r\n]/.test(path) ||
      (mustMatch && !mustMatch.test(path))
    ) {
      return { path: null, error: key };
    }
    return { path: path.length > 1 ? path.replace(/\/+$/, "") : path, error: null };
  };

  const model = local("modelPath", data.modelPath, /qwen4.*\.gguf$/i);
  const bin = local("modelBin", data.modelBin, /(?:^|\/)llama-completion$/);
  const cache = local("hfHubCache", data.hfHubCache);
  return {
    modelPath: model.path,
    modelBin: bin.path,
    hfHubCache: cache.path,
    invalidField: model.error || bin.error || cache.error || null,
  };
}

/** Default llama.cpp binary candidates, newest local build first. */
export function defaultModelBins(homeDir = "") {
  const cleanHome =
    typeof homeDir === "string" ? homeDir.trim().replace(/\/+$/, "") : "";
  const bins = [];
  if (cleanHome.startsWith("/")) {
    bins.push(
      `${cleanHome}/Documents/Projects/LLM/.build/llama.cpp/build/bin/llama-completion`,
    );
  }
  bins.push("/opt/homebrew/bin/llama-completion");
  return bins;
}

/** Escape regex metacharacters in the model basename for BSD `pgrep -f`. */
export function pgrepPatternForModel(modelPath) {
  const raw =
    typeof modelPath === "string" && modelPath !== ""
      ? modelPath
      : MODEL_PRIMARY_SHARD;
  const base = raw.split(/[\\/]/).filter(Boolean).pop() ?? MODEL_PRIMARY_SHARD;
  return base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Resolve the local model shard and compatible llama.cpp binary offline.
 *
 * Honors explicit `modelPath`, `modelBin`, and `hfHubCache` overrides from
 * `.logs/config.json`, validates the HF `refs/main` 40-char SHA, and
 * verifies all 3 Qwen4 GGUF shards exist on disk without downloading anything.
 *
 * @param {object} options
 * @param {string} options.homeDir user home directory
 * @param {unknown} [options.overrides] parsed or raw `.logs/config.json`
 * @param {(path: string) => Promise<string|null>|string|null} options.readTextFile
 * @param {(flag: "-f"|"-x", path: string) => Promise<boolean>|boolean} options.checkPath
 */
export async function resolveModelRun({
  homeDir,
  overrides,
  readTextFile,
  checkPath,
}) {
  const parsed = modelOverrides(overrides, homeDir);
  if (parsed.invalidField !== null) {
    return { ok: false, error: `invalid ${parsed.invalidField} override`, retry: false };
  }

  let modelPath;
  if (parsed.modelPath) {
    if (!(await Promise.resolve(checkPath("-f", parsed.modelPath)))) {
      return { ok: false, error: "model file missing", retry: true };
    }
    modelPath = parsed.modelPath;
  } else {
    const cleanHome = typeof homeDir === "string" ? homeDir.trim().replace(/\/+$/, "") : "";
    const hubDir = parsed.hfHubCache ?? (cleanHome !== "" ? `${cleanHome}/.cache/huggingface/hub` : "");
    if (!hubDir.startsWith("/")) return { ok: false, error: "model file missing", retry: true };
    const repoDir = `${hubDir}/${MODEL_CACHE_DIR}`;
    const refRaw = await Promise.resolve(readTextFile(`${repoDir}/refs/main`)).catch(() => null);
    if (typeof refRaw !== "string" || refRaw.trim() === "") {
      return { ok: false, error: "model file missing", retry: true };
    }
    const revision = refRaw.trim();
    if (!SHA1_HEX.test(revision)) {
      return { ok: false, error: "invalid model snapshot ref", retry: false };
    }
    const shardPaths = MODEL_SHARD_FILES.map((file) => `${repoDir}/snapshots/${revision}/${file}`);
    const shardChecks = await Promise.all(shardPaths.map((p) => Promise.resolve(checkPath("-f", p))));
    if (shardChecks.some((ok) => !ok)) return { ok: false, error: "model file missing", retry: true };
    modelPath = shardPaths[0];
  }

  let modelBin = parsed.modelBin;
  if (parsed.modelBin) {
    if (!(await Promise.resolve(checkPath("-x", modelBin)))) {
      return { ok: false, error: "model binary missing", retry: true };
    }
  } else {
    for (const candidate of defaultModelBins(homeDir)) {
      if (await Promise.resolve(checkPath("-x", candidate))) {
        modelBin = candidate;
        break;
      }
    }
    if (!modelBin) return { ok: false, error: "model binary missing", retry: true };
  }

  return { ok: true, modelPath, modelBin, pgrepPattern: pgrepPatternForModel(modelPath) };
}

/**
 * Build single-shot offline CLI arguments for `llama-completion`.
 *
 * @param {object} options
 * @param {string} options.modelPath local GGUF path (shard 1 for split models)
 * @param {string} options.prompt user prompt text
 * @returns {string[]}
 */
export function buildModelArgs({ modelPath, prompt }) {
  return [
    "--offline",
    "-m", modelPath,
    "--jinja",
    "-st",
    "--simple-io",
    "--no-display-prompt",
    "--no-escape",
    "--no-warmup",
    "--reasoning", "off",
    "--reasoning-budget", "0",
    "-ngl", "99",
    "-c", "16384",
    "-n", "600",
    "--temp", "0.7",
    "--top-k", "20",
    "--top-p", "0.8",
    "--min-p", "0",
    "--presence-penalty", "1.5",
    "--repeat-penalty", "1",
    "-j", DEFERRAL_SCHEMA_JSON,
    "-p", prompt,
  ];
}

/** Classify a non-zero llama.cpp exit status from stderr. */
export function classifyModelFailure(code, stderr) {
  const text = typeof stderr === "string" ? stderr.toLowerCase() : "";
  if (MODEL_MISSING_NEEDLES.some((needle) => text.includes(needle))) {
    return { error: "model file missing", incompatible: false };
  }
  if (INCOMPATIBLE_ARCH_NEEDLES.some((needle) => text.includes(needle))) {
    return { error: "incompatible llama.cpp build", incompatible: true };
  }
  return { error: `model: exit ${code}`, incompatible: false };
}

