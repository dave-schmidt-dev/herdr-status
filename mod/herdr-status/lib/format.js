/** Pure text formatting for panel rows. Never imports herdr. */

import { resetLabel } from "./budgets.js";

/** Prefer a display name for an agent address when one is available. */
export function displayAddress(address, names) {
  if (!names || typeof names !== "object" || !Object.prototype.hasOwnProperty.call(names, address)) {
    return address;
  }
  const name = names[address];
  return typeof name === "string" && name.trim() !== "" ? name : address;
}

/** Map terminal address to space name (or app name) for readable labels. */
export function agentNames(list) {
  const names = {};
  for (const agent of Array.isArray(list) ? list : []) {
    if (!agent || typeof agent.address !== "string" || agent.address === "") continue;
    const name = agent.space_name || agent.app;
    if (typeof name === "string" && name !== "") names[agent.address] = name;
  }
  return names;
}

/** The "Out:" line: providers at 0%, grouped by reset, soonest first. */
export function formatExhaustedLine(rows, nowMs) {
  // Rows arrive sorted by reset, so providers sharing a reset are adjacent.
  const groups = [];
  for (const row of rows) {
    const reset = resetLabel(row.resetIso, nowMs);
    const last = groups[groups.length - 1];
    if (last && last.reset === reset) last.names.push(row.name);
    else groups.push({ reset, names: [row.name] });
  }
  const names = groups
    .map((g) => `${g.names.join(", ")}${g.reset ? ` (${g.reset})` : ""}`)
    .join(" · ");
  return `Out: ${names}`;
}
