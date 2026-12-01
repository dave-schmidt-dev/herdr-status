/**
 * Pure presentation helpers for the herdr-status panel.
 *
 * Nothing here imports `herdr`: the caller passes theme tokens and click
 * callbacks in, so this file only builds elements.
 */

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";

import { resetLabel, splitExhausted } from "./lib/budgets.js";
import { displayAddress, formatExhaustedLine } from "./lib/format.js";
import { looseItems } from "./lib/loose.js";

const LEVEL_COLOR = {
  red: "blocked",
  amber: "working",
  ok: "done",
  unknown: "unknown",
};

/** True when `key` is an own property of `object`. */
export function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

/** Cap an error message for one-line panel display. */
export function errorText(error) {
  let text;
  if (typeof error === "string") {
    text = error;
  } else if (
    error &&
    typeof error === "object" &&
    typeof error.message === "string"
  ) {
    text = error.message;
  } else {
    text = String(error ?? "");
  }
  return text.length > 160 ? `${text.slice(0, 157)}...` : text;
}

/** First non-empty line, trimmed. */
export function firstLine(text) {
  if (typeof text !== "string") return "";
  return (
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line !== "") ?? ""
  );
}

/** AppleScript string escaping: backslashes, quotes and line breaks. */
export function scriptText(value) {
  return String(value)
    .replace(/[\r\n]+/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"');
}

/** The fixed Send template around a redacted `what`. */
export function sendText(what) {
  return `Loose end from your last turn: ${what}. Please finish it or tell me why it can stay.`;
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
  if (state !== "idle") return `agent is ${state ?? "not idle"}`;
  return "agent is no longer idle";
}

/** Remove one queued job without touching the rest of the store. */
export function withoutJob(store, job) {
  return {
    ...store,
    queue: (store.queue ?? []).filter(
      (entry) =>
        !(entry && entry.address === job.address && entry.turn === job.turn),
    ),
  };
}

/** Last path segment, for compact worker and repository labels. */
export function leaf(path) {
  if (typeof path !== "string" || path === "") return "";
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : path;
}

function duration(seconds) {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) {
    return "";
  }
  const whole = Math.floor(seconds);
  if (whole < 60) return `${whole}s`;
  const minutes = Math.floor(whole / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

function percentText(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "unknown";
  const rounded = Number.isInteger(value) ? String(value) : value.toFixed(1);
  return `${rounded}% left`;
}

/** The place label an `hc get` record carries. */
export function whereOf(detail) {
  if (typeof detail?.where === "string" && detail.where !== "") {
    return detail.where;
  }
  const label = detail?.labels?.where;
  return typeof label === "string" ? label : "";
}

/**
 * Build blocked and unread rows from live agent details.
 *
 * @param {unknown} details parsed `hc get --json` records
 * @param {unknown} config panel thresholds
 * @param {number} nowMs current time
 */
export function buildAgentItems(details, config, nowMs) {
  const byAddress = new Map();
  for (const detail of details) {
    if (
      detail &&
      typeof detail === "object" &&
      typeof detail.address === "string"
    ) {
      byAddress.set(detail.address, detail);
    }
  }

  return looseItems(details, config, nowMs).map((item) => {
    const detail = byAddress.get(item.address);
    const name = item.app || "Agent";
    const where = whereOf(detail);
    const blocked = item.kind === "blocked";
    return {
      key: `${item.kind}:${item.address}:${detail?.status_ms ?? 0}`,
      kind: item.kind,
      address: item.address,
      app: name,
      minutes: item.minutes,
      title: blocked
        ? `${name} waiting ${item.minutes}m`
        : `${name} result unread ${item.minutes}m`,
      body: where,
      level: blocked ? "error" : "warning",
      script: true,
      focus: { terminal: item.address },
      line: `${name} ${blocked ? "waiting" : "result unread"} ${
        item.minutes
      }m${where ? ` · ${where}` : ""}`,
    };
  });
}

/** A panel row for one deferral ledger item. */
export function deferralItemRow(item, state, names) {
  const address = displayAddress(item.address, names);
  return {
    key: `deferral:${item.key}`,
    item,
    state,
    title: `Deferral ${item.kind}: ${item.what}`,
    body: address,
    level: "warning",
    script: false,
    focus: { terminal: item.address },
    line: `${item.kind}: ${item.what} · ${address}`,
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

function workerText(row) {
  const parts = [row.tool ?? "worker", row.title ?? "(untitled)", leaf(row.repo)];
  if (typeof row.elapsedS === "number") parts.push(duration(row.elapsedS));
  if (typeof row.heartbeatAgeS === "number" && row.heartbeatAgeS >= 60) {
    parts.push(`last seen ${duration(row.heartbeatAgeS)}`);
  }
  if (row.gradus) parts.push(row.gradus);
  return parts.filter((part) => part !== "").join(" · ");
}

function mutedRow(t, text) {
  return div()
    .truncate()
    .tooltip(text)
    .text_size(12)
    .text_color(t.muted)
    .child(text);
}

/**
 * A loose-end line. Rows with a `focus` target ({terminal} or {pane}) are
 * clickable and jump to that agent or repository pane. Dismissible rows
 * (dead worker markers, which have nothing to open) get a Clear button.
 */
function looseRow(t, item, state) {
  const row = mutedRow(t, item.line);
  if (item.dismissible) {
    return h_flex()
      .gap(6)
      .items_center()
      .child(row.flex_1().min_w(0))
      .child(
        actionButton(t, `loose-${item.key}-clear`, "Clear", (cx) =>
          state.actions.dismiss(item, cx),
          false,
          `Clear: ${item.line}`,
        ),
      );
  }
  if (!item.focus) return row;
  return row
    .id(`loose-${item.key}`)
    .accessibility_label(`Open ${item.line}`)
    .cursor_pointer()
    .hover((style) => style.text_color(t.foreground))
    .on_click(() => state.actions.focus(item.focus));
}

function headerRow(t, title, count) {
  return h_flex()
    .gap(6)
    .items_center()
    .font_semibold()
    .text_color(t.foreground)
    .child(`${title} (${count})`);
}

function budgetRow(t, row) {
  const color = t[LEVEL_COLOR[row.level] ?? "unknown"];
  const reset = resetLabel(row.resetIso, Date.now());
  const text = `${row.name} · ${percentText(row.percentLeft)}${
    reset ? ` · reset ${reset}` : ""
  }`;
  return h_flex()
    .gap(6)
    .items_center()
    .text_size(12)
    .text_color(t.muted)
    .child(div().size(6).rounded(3).flex_none().bg(color))
    .child(div().flex_1().min_w(0).truncate().child(text));
}

/** One wrapping line for every provider at 0%, soonest reset first. */
function exhaustedRow(t, rows) {
  return h_flex()
    .gap(6)
    .items_start()
    .text_size(12)
    .text_color(t.muted)
    .child(div().mt(5).size(6).rounded(3).flex_none().bg(t.blocked))
    .child(div().flex_1().min_w(0).child(formatExhaustedLine(rows, Date.now())));
}

function actionButton(
  t,
  id,
  label,
  onClick,
  primary = false,
  accessibleLabel = label,
) {
  return h_flex()
    .id(id)
    .h(22)
    .px(6)
    .rounded(5)
    .flex_none()
    .items_center()
    .text_size(11)
    .bg(primary ? t.solid : t.raised)
    .text_color(primary ? t.solid_foreground : t.muted)
    .accessibility_label(accessibleLabel)
    .cursor_pointer()
    .hover((style) => style.opacity(0.85))
    .on_click((_event, cx) => onClick(cx))
    .child(label);
}

function deferralRow(t, row, state) {
  const item = row.item;
  const id = `deferral-${item.key}`;
  const confirming = state.sendConfirm?.key === item.key;
  const busy = confirming && state.sendBusy;
  const sendError = state.sendError?.key === item.key ? state.sendError.text : null;
  const done = row.state === "done";
  // The agent that left this loose end has exited: Send cannot reach it.
  const ended = Array.isArray(state.liveAgents) && !state.liveAgents.includes(item.address);
  const base = deferralItemRow(item, row.state, state.agentNames).line;
  const line = ended ? `Ended · ${base}` : base;
  const text = done ? `Done · ${line}` : line;

  const children = [
    h_flex()
      .gap(6)
      .items_center()
      .child(
        div()
          .id(`${id}-text`)
          .flex_1()
          .min_w(0)
          .truncate()
          .tooltip(text)
          .text_size(12)
          .text_color(t.muted)
          .when(done, (el) => el.line_through().opacity(0.6))
          .accessibility_label(`Open ${line}`)
          .cursor_pointer()
          .hover((style) => style.text_color(t.foreground))
          .on_click(() => state.actions.focus(row.focus))
          .child(text),
      )
      .when(!confirming && row.state !== "done", (el) =>
        el.child(
          h_flex()
            .gap(4)
            .flex_none()
            .children([
              actionButton(t, `${id}-done`, "Done", (cx) =>
                state.actions.done(item, cx),
                false,
                `Done: ${item.what}`,
              ),
              actionButton(t, `${id}-snooze`, "Snooze", (cx) =>
                state.actions.snooze(item, cx),
                false,
                `Snooze: ${item.what}`,
              ),
              ended
                ? null
                : actionButton(t, `${id}-send`, "Send", (cx) =>
                    state.actions.send(item, cx),
                    false,
                    `Send: ${item.what}`,
                  ),
            ].filter(Boolean)),
        ),
      )
      .when(row.state === "done", (el) =>
        el.child(
          actionButton(t, `${id}-undo`, "Undo", (cx) =>
            state.actions.undo(item, cx),
            false,
            `Undo Done: ${item.what}`,
          ),
        ),
      ),
  ];

  if (confirming) {
    const ask = h_flex()
      .id(`${id}-confirm`)
      .gap(6)
      .items_center()
      .child(
        div()
          .text_size(11)
          .text_color(t.muted)
          .child(`Send to ${displayAddress(item.address, state.agentNames)}?`),
      );
    if (busy) {
      ask.child(
        div().id(`${id}-sending`).text_size(11).text_color(t.dim).child("Sending…"),
      );
    } else {
      ask
        .child(
          actionButton(t, `${id}-yes`, "Confirm", (cx) =>
            state.actions.confirm(item, cx),
            true,
            `Confirm send: ${item.what}`,
          ),
        )
        .child(
          actionButton(t, `${id}-cancel`, "Cancel", (cx) =>
            state.actions.cancel(item, cx),
            false,
            `Cancel send: ${item.what}`,
          ),
        );
    }
    children.push(ask);
  }

  if (sendError) {
    children.push(
      div().id(`${id}-error`).text_size(11).text_color(t.blocked).child(sendError),
    );
  }

  return v_flex().id(id).gap(2).children(children);
}

function section(t, id, title, count, rows, empty, error, note) {
  const children = [headerRow(t, title, count)];
  if (note) {
    children.push(
      div()
        .id(`${id}-note`)
        .text_size(11)
        .text_color(note.color)
        .child(note.text),
    );
  }
  if (error) {
    children.push(
      div().id(`${id}-error`).text_size(11).text_color(t.blocked).child(error),
    );
  }
  if (rows.length > 0) {
    children.push(v_flex().gap(2).children(rows));
  } else if (!error) {
    children.push(div().text_size(12).text_color(t.dim).child(empty));
  }
  return v_flex().id(id).gap(4).children(children);
}

/**
 * Build the whole panel from plain state and callbacks.
 *
 * @param {Record<string, string>} t theme tokens
 * @param {object} state panel state collected by main.js
 */
export function renderPanel(t, state) {
  const workingRows = state.running.map((row) => mutedRow(t, workerText(row)));
  const { available, exhausted } = splitExhausted(state.budgets);
  const budgetList = available.map((row) => budgetRow(t, row));
  if (exhausted.length > 0) budgetList.push(exhaustedRow(t, exhausted));
  const looseRows = state.plainLoose.map((item) => looseRow(t, item, state));
  for (const row of state.deferrals) looseRows.push(deferralRow(t, row, state));

  const note = state.analysisError
    ? { text: state.analysisError, color: t.blocked }
    : state.analyzing
      ? {
          text: `analyzing ${displayAddress(state.analyzing, state.agentNames)}…`,
          color: t.muted,
        }
      : null;

  // The scrollbar sits on an inner flex_1/min_h(0) list, as in the built-in
  // agents mod; on the size_full root it hangs `herdr-app check`.
  return v_flex()
    .id("herdr-status")
    .size_full()
    .bg(t.surface)
    .text_size(12)
    .text_color(t.foreground)
    .child(
      v_flex()
        .id("herdr-status-body")
        .flex_1()
        .min_h(0)
        .p(10)
        .gap(12)
        .overflow_y_scrollbar()
        .children([
          section(
            t,
            "workers",
            "Workers",
            state.running.length,
            workingRows,
            "No running workers",
            state.workersError,
          ),
          section(
            t,
            "loose-ends",
            "Loose ends",
            looseRows.length,
            looseRows,
            "Nothing pending",
            state.looseError,
            note,
          ),
          section(
            t,
            "budgets",
            state.budgetStale ? "Budgets (stale)" : "Budgets",
            available.length + exhausted.length,
            budgetList,
            "No budget data",
            state.budgetError,
          ),
        ]),
    );
}
