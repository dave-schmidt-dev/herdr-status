/**
 * Expandable row rendering for Loose ends (plain items and deferrals).
 *
 * Pure GPUI element builder: no `herdr` imports.
 */

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";

import { explain } from "./lib/explain.js";
import { displayAddress } from "./lib/format.js";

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

function rowButtons(t, id, entry, state) {
  const isDeferral = Boolean(entry.item && typeof entry.item === "object");
  if (isDeferral) {
    const item = entry.item;
    if (entry.state === "done") {
      return [
        actionButton(
          t,
          `${id}-undo`,
          "Undo",
          (cx) => state.actions.undo(item, cx),
          false,
          `Undo Clear: ${item.what}`,
        ),
      ];
    }
    const name = displayAddress(item.address, state.agentNames);
    const buttons = [
      actionButton(
        t,
        `${id}-nudge`,
        `Ask ${name} to fix`,
        (cx) => state.actions.nudge(item, cx),
        true,
        `Ask ${name} to fix: ${item.what}`,
      ),
      actionButton(
        t,
        `${id}-clear`,
        "Clear",
        (cx) => state.actions.done(item, cx),
        false,
        `Clear: ${item.what}`,
      ),
      actionButton(
        t,
        `${id}-snooze`,
        "Snooze 1 day",
        (cx) => state.actions.snooze(item, cx),
        false,
        `Snooze 1 day: ${item.what}`,
      ),
    ];
    if (entry.focus) {
      buttons.push(
        actionButton(
          t,
          `${id}-open`,
          "Open",
          () => state.actions.focus(entry.focus),
          false,
          `Open ${name}`,
        ),
      );
    }
    return buttons;
  }

  if (entry.kind === "blocked") {
    if (!entry.focus) return [];
    return [
      actionButton(
        t,
        `${id}-open`,
        "Open",
        () => state.actions.focus(entry.focus),
        true,
        `Open ${entry.line}`,
      ),
    ];
  }

  if (entry.kind === "unread") {
    const buttons = [];
    if (entry.focus) {
      buttons.push(
        actionButton(
          t,
          `${id}-open`,
          "Open",
          () => state.actions.focus(entry.focus),
          true,
          `Open ${entry.line}`,
        ),
      );
    }
    buttons.push(
      actionButton(
        t,
        `${id}-clear`,
        "Clear",
        (cx) => state.actions.dismiss(entry, cx),
        buttons.length === 0,
        `Clear: ${entry.line}`,
      ),
    );
    return buttons;
  }

  if (entry.kind === "git") {
    const agent = state.gitAgents?.[entry.key] ?? null;
    const buttons = [];
    if (agent) {
      buttons.push(
        actionButton(
          t,
          `${id}-nudge`,
          `Ask ${agent.name} to commit and push`,
          (cx) => state.actions.nudgeGit(entry, agent, cx),
          true,
          `Ask ${agent.name} to commit and push`,
        ),
      );
    }
    if (entry.focus) {
      buttons.push(
        actionButton(
          t,
          `${id}-open`,
          "Open",
          () => state.actions.focus(entry.focus),
          !agent,
          `Open ${entry.line}`,
        ),
      );
    }
    buttons.push(
      actionButton(
        t,
        `${id}-clear`,
        "Clear",
        (cx) => state.actions.dismiss(entry, cx),
        buttons.length === 0,
        `Clear: ${entry.line}`,
      ),
    );
    return buttons;
  }

  return [
    actionButton(
      t,
      `${id}-clear`,
      "Clear",
      (cx) => state.actions.dismiss(entry, cx),
      true,
      `Clear: ${entry.line}`,
    ),
  ];
}

/**
 * Render one Loose ends row (plain or deferral), collapsed or expanded.
 *
 * @param {Record<string, string>} t theme tokens
 * @param {object} entry plain item or deferral row
 * @param {object} state panel UI state and action callbacks
 */
export function looseEntryRow(t, entry, state) {
  const isDeferral = Boolean(entry.item && typeof entry.item === "object");
  const key = entry.key;
  const id = isDeferral ? `deferral-${entry.item.key}` : `loose-${key}`;
  const expanded = state.expandedKey === key;
  const done = isDeferral && entry.state === "done";
  const text = done ? `Done · ${entry.line}` : entry.line;

  const header = h_flex()
    .id(`${id}-toggle`)
    .gap(6)
    .items_center()
    .cursor_pointer()
    .hover((style) => style.text_color(t.foreground))
    .accessibility_label(`${expanded ? "Collapse" : "Expand"} ${entry.line}`)
    .on_click((_event, cx) => state.actions.toggleExpand(key, cx))
    .child(
      div()
        .flex_none()
        .text_size(12)
        .text_color(t.dim)
        .child(expanded ? "⌄" : "›"),
    )
    .child(
      div()
        .flex_1()
        .min_w(0)
        .truncate()
        .tooltip(text)
        .text_size(12)
        .text_color(t.muted)
        .when(done, (el) => el.line_through().opacity(0.6))
        .child(text),
    );

  if (!expanded) {
    return v_flex().id(id).child(header);
  }

  const busy = Boolean(state.sendBusy && state.sendBusyKey === key);
  const sentText = state.sendSuccess?.key === key ? state.sendSuccess.text : null;
  const sendError = state.sendError?.key === key ? state.sendError.text : null;

  const details = [
    div()
      .id(`${id}-explain`)
      .text_size(11)
      .text_color(t.muted)
      .child(explain(entry, state.agentNames)),
  ];

  if (busy) {
    details.push(
      div().id(`${id}-sending`).text_size(11).text_color(t.muted).child("Sending…"),
    );
  } else {
    const buttons = rowButtons(t, id, entry, state);
    if (buttons.length > 0) {
      details.push(h_flex().gap(4).flex_wrap().children(buttons));
    }
    if (sentText) {
      details.push(
        div().id(`${id}-sent`).text_size(11).text_color(t.muted).child(sentText),
      );
    }
    if (sendError) {
      details.push(
        div().id(`${id}-error`).text_size(11).text_color(t.blocked).child(sendError),
      );
    }
  }

  return v_flex()
    .id(id)
    .gap(2)
    .children([header, v_flex().pl(12).gap(4).children(details)]);
}
