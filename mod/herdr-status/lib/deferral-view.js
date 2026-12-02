/**
 * Pure presentation helpers for deferral rows: plain kind labels, row
 * formatting, due/badge filtering and grouping by agent. Never imports herdr.
 */

import { displayAddress } from "./format.js";

/** Plain-English labels for deferral kinds emitted by the local model. */
export const KIND_LABELS = Object.freeze({
  skipped: "Skipped",
  unverified: "Not verified",
  workaround: "Workaround",
  deferred: "Left for later",
  known_failure: "Known failure",
  unpushed: "Not pushed",
});

/** Map a deferral kind slug to a plain label, falling back cleanly. */
export function kindLabel(kind) {
  if (typeof kind !== "string") return "";
  const trimmed = kind.trim();
  if (trimmed === "") return "";
  const lower = trimmed.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(KIND_LABELS, lower)) {
    return KIND_LABELS[lower];
  }
  const spaced = trimmed.replace(/_/g, " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** A panel row for one deferral ledger item. */
export function deferralItemRow(item, state, names) {
  const name = displayAddress(item.address, names);
  const label = kindLabel(item.kind);
  return {
    key: `deferral:${item.key}`,
    item,
    state,
    title: `${name}: ${label}: ${item.what}`,
    body: name,
    level: "warning",
    script: false,
    focus: { terminal: item.address },
    line: `${label}: ${item.what}`,
  };
}

/** Rows visible now; Done rows only while their Undo window is live. */
export function deferralRows(store, undoUntil, now) {
  const rows = [];
  for (const item of store.items ?? []) {
    if (!item || typeof item.key !== "string") continue;
    if (item.state === "done") {
      const until = undoUntil.get(item.key);
      if (typeof until === "number" && until > now) {
        rows.push(deferralItemRow(item, "done"));
      } else {
        undoUntil.delete(item.key);
      }
      continue;
    }
    if (
      item.state === "snoozed" &&
      !(typeof item.untilMs === "number" && item.untilMs <= now)
    ) {
      continue;
    }
    rows.push(deferralItemRow(item, item.state));
  }
  return rows;
}

/** Deferrals counted by the badge: open, or snoozed past its deadline. */
export function deferralBadgeItems(store, now) {
  return (store.items ?? []).filter(
    (item) =>
      item &&
      typeof item.key === "string" &&
      (item.state === "open" ||
        (item.state === "snoozed" &&
          typeof item.untilMs === "number" &&
          item.untilMs <= now)),
  );
}

/** Group deferral rows by agent address in first-seen order. */
export function groupDeferralRows(rows, names) {
  if (!Array.isArray(rows)) return [];
  const groups = [];
  const byAddress = new Map();
  for (const row of rows) {
    const address = row?.item?.address;
    if (typeof address !== "string" || address === "") continue;
    let group = byAddress.get(address);
    if (!group) {
      group = {
        address,
        name: displayAddress(address, names),
        rows: [],
      };
      byAddress.set(address, group);
      groups.push(group);
    }
    group.rows.push(row);
  }
  return groups;
}

/** The fixed Send template around a deferral kind label and redacted `what`. */
export function sendText(kind, what) {
  const label = kindLabel(kind).toLowerCase();
  const tag = label ? ` (${label})` : "";
  return `Loose end from your last turn${tag}: ${what}. Please fix it now, or tell me in one line why it can stay.`;
}

/** The fixed Send template for uncommitted or unpushed repository work. */
export function gitSendText(repo, dirty, ahead) {
  return `This repo has uncommitted or unpushed work (${repo}: ${dirty} uncommitted, ${ahead} unpushed). Commit and push it following the project's rules, or tell me in one line why it should wait.`;
}

/** Explain a failed `canSend` pre-check with the field that failed. */
export function sendRefusal(item, detail) {
  if (!detail || typeof detail !== "object") return "agent is no longer running";
  if (typeof detail.address === "string" && detail.address !== item.address) {
    return "agent address changed";
  }
  if (detail.state !== "live") return "agent is no longer live";
  if (detail.created_ms !== item.createdMs) {
    return "agent restarted since analysis";
  }
  const state = detail.status?.state;
  if (state !== "idle" && state !== "done") {
    return state ? `agent is ${state}` : "agent is not idle or done";
  }
  return "agent is no longer idle or done";
}
