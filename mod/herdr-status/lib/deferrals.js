/**
 * Deferral analysis: cheap phrase pre-filter, Qwen4 snapshot resolution,
 * prompt, schema-constrained CLI args, final-content parsing, and redaction.
 *
 * The local model sees only the end of an agent turn's screen. Its answer is
 * untrusted text: keep known kinds only, at most eight items, drop evidence,
 * and redact every `what` before it can reach the ledger.
 */

/** Kinds the ledger and the panel know how to render. */
export const KINDS = Object.freeze([
  "skipped",
  "unverified",
  "workaround",
  "deferred",
  "known_failure",
  "unpushed",
]);

export const MAX_SCREEN_CHARS = 48_000;

const PREFILTER_PHRASES = Object.freeze([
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
]);

const MAX_ITEMS = 8;

/** `what` phrasing that infers a problem from silence, not from the agent's words. */
const ABSENCE = /\b(not|never|no) (mentioned|mention|stated|discussed|specified|shown|addressed)\b|\bunclear (if|whether)\b/i;

/** At least this many items, one per kind in prompt order, is template filling. */
const FILLER_KINDS = 5;

/**
 * True when the items walk the kind list in prompt order, one each.
 *
 * The local model sometimes answers with one item per kind regardless of the
 * screen; a real turn almost never leaves five different kinds in that order.
 */
function looksTemplateFilled(items) {
  if (items.length < FILLER_KINDS) return false;
  const order = items.map((item) => KINDS.indexOf(item.kind));
  return order.every((value, index) => index === 0 || value > order[index - 1]);
}
const MAX_WHAT = 80;
/** `llama-completion` prints this timing line after the answer. */
const TIMINGS = "\n[ Prompt:";
const END_OF_TEXT = /\s*\[end of text\]\s*$/;

/** The start of the answer object; the last one is the model's. */
const ANSWER_START = /\{\s*"items"\s*:/g;

/**
 * True when the text mentions one of the cheap deferral phrases.
 *
 * Matching is case-insensitive substring matching, so no model call is needed
 * for a screen that says nothing interesting.
 *
 * @param {unknown} text agent screen text
 * @returns {boolean}
 */
export function prefilter(text) {
  if (typeof text !== "string" || text === "") return false;
  const lower = text.toLowerCase();
  return PREFILTER_PHRASES.some((phrase) => lower.includes(phrase));
}

/**
 * Build the local-model prompt for one agent screen.
 *
 * The model is asked for file, test and command names only. Values, secrets,
 * tokens, passwords and configuration numbers must never be copied into the
 * answer; `redact` is the second line of defence.
 *
 * @param {unknown} screen agent screen text
 * @returns {string}
 */
export function buildPrompt(screen) {
  const raw = typeof screen === "string" ? screen : "";
  const text =
    raw.length > MAX_SCREEN_CHARS ? raw.slice(-MAX_SCREEN_CHARS) : raw;
  return [
    "You read the end of a coding agent's turn. List only items that were left undone or could cause trouble later: skipped or disabled tests, unverified steps, temporary workarounds or hardcoded values, deferred TODOs, known failures left in place, unpushed or uncommitted work the agent mentions. Ignore finished work. Do not invent items.",
    "",
    "Report an item only when the agent's own words say it was left undone. Never infer an item from something the screen does not mention: planning, research or discussion turns usually have nothing to report. Do not fill every kind just to have one of each. List every item the agent says is still open; if it says nothing is, output an empty list.",
    "",
    "Name files, paths, tests and commands only. Never copy values, secrets, tokens, passwords, keys or numbers from configuration into the output.",
    "",
    'Output JSON only: {"items":[{"kind":"skipped|unverified|workaround|deferred|known_failure|unpushed","what":"<12 words max>"}]}. If none, output {"items":[]}.',
    "",
    "Agent screen:",
    text,
  ].join("\n");
}

/**
 * Return the first balanced JSON object in the text, or null.
 *
 * Braces inside JSON strings are ignored, so trailing model statistics after
 * the answer do not matter.
 */
function firstJsonObject(text) {
  const start = text.indexOf("{");
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
    } else if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  return null;
}

/**
 * Extract only final assistant content from `llama-completion`
 * stdout, stripping trailing timing / EOS markers and any `<think>...</think>`
 * blocks. Returns `{ content, error }` so unclosed thinking never leaks into
 * JSON parsing.
 *
 * @param {unknown} stdout model process output
 * @returns {{content: string, error: string|null}}
 */
export function extractFinalContent(stdout) {
  if (typeof stdout !== "string" || stdout.trim() === "") {
    return { content: "", error: "empty output" };
  }
  const timings = stdout.lastIndexOf(TIMINGS);
  let region = timings === -1 ? stdout : stdout.slice(0, timings);
  region = region.replace(END_OF_TEXT, "");

  const lastClose = region.lastIndexOf("</think>");
  if (lastClose !== -1) {
    region = region.slice(lastClose + "</think>".length);
  }
  if (region.includes("<think>")) {
    return { content: "", error: "unfinished thinking" };
  }
  if (region.trim() === "") {
    return { content: "", error: "empty output" };
  }
  return { content: region, error: null };
}

/**
 * Parse `llama-completion` stdout into ledger candidates.
 *
 * Only final content (after any `<think>...</think>` block and before any
 * `[ Prompt: ... ]` timing line or `[end of text]` marker) is parsed. The
 * answer is the last `{"items": ...}` object in that region. Only known kinds
 * and non-empty `what` strings survive, items inferred from silence ("not
 * mentioned") are dropped, an answer that lists one item per kind in prompt
 * order is treated as empty, `evidence` is dropped, and at most eight items
 * are returned. `what` is redacted and capped at 80 characters. This function
 * never throws.
 *
 * @param {unknown} stdout model process output
 * @returns {{items: Array<{kind: string, what: string}>, error: string|null}}
 */
export function parseModelOutput(stdout) {
  const fail = (reason) => ({ items: [], error: reason });

  const extracted = extractFinalContent(stdout);
  if (extracted.error) return fail(extracted.error);
  const region = extracted.content;

  const starts = [...region.matchAll(ANSWER_START)];
  if (starts.length === 0) return fail("no JSON object");

  const jsonText = firstJsonObject(region.slice(starts[starts.length - 1].index));
  if (jsonText === null) return fail("no JSON object");

  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return fail("invalid JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return fail("JSON is not an object");
  }
  if (!Array.isArray(parsed.items)) return fail("missing items array");

  const items = [];
  for (const raw of parsed.items) {
    if (items.length >= MAX_ITEMS) break;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;

    const kind =
      typeof raw.kind === "string" ? raw.kind.trim().toLowerCase() : "";
    if (!KINDS.includes(kind)) continue;
    if (typeof raw.what !== "string") continue;

    const what = redact(raw.what.replace(/\s+/g, " ").trim());
    if (what === "" || ABSENCE.test(what)) continue;
    items.push({ kind, what });
  }

  if (looksTemplateFilled(items)) return { items: [], error: null };
  return { items, error: null };
}

/**
 * Key/value assignments whose key looks secret-bearing.
 *
 * Matches forms such as `password=hunter2`, `token = abc123`,
 * `api_key: xyz` and `"OPENAI_API_KEY": "..."`.
 */
const ASSIGNMENT =
  /\b[A-Za-z0-9_.-]*(?:api[-_]?key|private[-_]?key|secret[-_]?key|access[-_]?token|auth[-_]?token|key|token|secret|password|passwd|pwd)\b\s*["']?\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi;

/**
 * A password-like word followed by a bare value, as models paraphrase
 * `password=hunter2` into "hardcoded password hunter2". The keyword stays and
 * the value goes; a following preposition ("password in conftest.py") is kept.
 */
const PROSE_SECRET =
  /\b(password|passwd|pwd|passphrase|secret)(\s+(?:is|was|of|set\s+to))?\s+(?!(?:in|for|to|from|at|on|is|was|of|and|or|the|a|an|file|field|env|variable|value)\b)[^\s,;]+/gi;

const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{8,}\b/g,
  /\bghp_[A-Za-z0-9]{16,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi,
  ASSIGNMENT,
  /\b[0-9a-fA-F]{32,}\b/g,
  /[A-Za-z0-9+/]{32,}={0,2}/g,
];

/**
 * Replace secret-shaped text with `[redacted]` and cap the result at 80
 * characters.
 *
 * Ordinary file paths and test names survive. Redaction runs before the cap,
 * so a secret near the cut cannot leak a fragment.
 *
 * @param {unknown} value text to redact
 * @returns {string}
 */
export function redact(value) {
  if (typeof value !== "string" || value === "") return "";
  let text = value;
  for (const pattern of SECRET_PATTERNS) {
    pattern.lastIndex = 0;
    text = text.replace(pattern, "[redacted]");
  }
  PROSE_SECRET.lastIndex = 0;
  text = text.replace(PROSE_SECRET, (match, word, joiner = "") =>
    match.includes("[redacted]") ? match : `${word}${joiner} [redacted]`,
  );
  return text.slice(0, MAX_WHAT);
}
