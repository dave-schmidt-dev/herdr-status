/**
 * Plain-English explanations for every Loose ends row. Never imports herdr.
 */

import { displayAddress } from "./format.js";

/** Format `<n> <word>` with English singular/plural. */
export function plural(count, singular, pluralForm = `${singular}s`) {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function leaf(path) {
  if (typeof path !== "string" || path === "") return "";
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : path;
}

function explainDeferral(item, names) {
  const name = displayAddress(item.address, names);
  const what = typeof item.what === "string" ? item.what : "";
  const kind = typeof item.kind === "string" ? item.kind.trim().toLowerCase() : "";

  switch (kind) {
    case "skipped":
      return `${name} skipped a check, so this hasn't been tested: ${what}.`;
    case "unverified":
      return `${name} made this change but didn't confirm it works: ${what}.`;
    case "workaround":
      return `${name} used a temporary shortcut that should be replaced with a proper fix: ${what}.`;
    case "deferred":
      return `${name} left this for later: ${what}.`;
    case "known_failure":
      return `Something is still broken and ${name} left it that way: ${what}.`;
    case "unpushed":
      return `This work is only on this Mac, not on the remote yet: ${what}.`;
    default:
      return `${name} flagged this: ${what}.`;
  }
}

function explainGit(entry) {
  const repo =
    typeof entry.repo === "string" && entry.repo !== ""
      ? entry.repo
      : leaf(entry.top) || "This repo";
  const dirty = Number.isFinite(entry.dirty) ? entry.dirty : 0;
  const ahead = Number.isFinite(entry.ahead) ? entry.ahead : 0;

  const parts = [];
  if (dirty > 0) parts.push(`${plural(dirty, "uncommitted file")}`);
  if (ahead > 0) parts.push(`${plural(ahead, "unpushed commit")}`);

  if (parts.length === 0) {
    return `${repo} has uncommitted or unpushed work, so this work isn't backed up.`;
  }
  return `${repo} has ${parts.join(" and ")}, so this work isn't backed up.`;
}

function explainDead(entry) {
  const tool =
    typeof entry.tool === "string" && entry.tool !== "" ? entry.tool : "worker";
  const repo =
    typeof entry.repo === "string" && entry.repo !== "" ? entry.repo : "";
  const place = repo ? ` in ${repo}` : "";
  return `A ${tool} side-worker run${place} stopped without cleaning up its status marker. Nothing is lost; it is safe to clear.`;
}

/**
 * Return one plain-English sentence explaining a Loose ends entry.
 *
 * Accepts either a plain entry (`blocked`, `unread`, `git`, `dead`), a
 * deferral row (`{ item }`), or a raw deferral item.
 *
 * @param {object} entry
 * @param {Record<string, string>} [names]
 * @returns {string}
 */
export function explain(entry, names) {
  if (!entry || typeof entry !== "object") return "";
  if (entry.item && typeof entry.item === "object") {
    return explainDeferral(entry.item, names);
  }

  if (entry.kind === "blocked" || entry.kind === "unread") {
    const app = typeof entry.app === "string" && entry.app !== "" ? entry.app : "Agent";
    const rawWhere =
      typeof entry.where === "string" && entry.where !== ""
        ? entry.where
        : typeof entry.body === "string"
          ? entry.body
          : "";
    const where = rawWhere || displayAddress(entry.address, names);
    const minutes = Number.isFinite(entry.minutes) ? entry.minutes : 0;
    if (entry.kind === "blocked") {
      return `${app} in ${where} has been waiting for your answer for ${minutes} min.`;
    }
    return `${app} in ${where} finished ${minutes} min ago and you haven't read the result.`;
  }

  if (entry.kind === "git") return explainGit(entry);
  if (entry.kind === "dead") return explainDead(entry);

  return explainDeferral(entry, names);
}
