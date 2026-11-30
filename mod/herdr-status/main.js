// Docked herdr-status panel: running side-worker runs, Gradus budgets, and
// loose ends. This view only wires host calls; parsing, thresholds and the
// notification store live in ./lib.

import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import {
  agents,
  checking,
  exec,
  hc,
  home,
  notify,
  panes,
  readTextFile,
  setBadge,
  theme,
  writeTextFile,
} from "herdr";

import { budgetRows } from "./lib/budgets.js";
import { withOverrides } from "./lib/config.js";
import { looseItems, parsePorcelainV2 } from "./lib/loose.js";
import { emptyStore, parseStore, serializeStore } from "./lib/store.js";
import { workerRows } from "./lib/workers.js";

const REPO = home() + "/Documents/Projects/herdr";
const LOGS = REPO + "/.logs";
const CONFIG = LOGS + "/config.json";
const STORE = LOGS + "/ledger.json";
const SNAPSHOT =
  home() + "/Library/Application Support/Gradus/Installed/snapshot-v2.json";
const SIDE_WORKER = "/Users/example/.agent/bin/side-worker";
const SIDE_WORKER_CONFIG = home() + "/.agent/side-worker.json";

const WORKERS_MS = 15_000;
const AGENTS_MS = 30_000;
const SLOW_MS = 120_000;
const NOTIFY_MS = 8_000;

const LEVEL_COLOR = {
  red: "blocked",
  amber: "working",
  ok: "done",
  unknown: "unknown",
};

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function errorText(error) {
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

function firstLine(text) {
  if (typeof text !== "string") return "";
  return (
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line !== "") ?? ""
  );
}

function leaf(path) {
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

/** Local HH:MM for a Gradus reset timestamp. */
function hhmm(iso) {
  if (typeof iso !== "string" || iso === "") return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
}

function whereOf(detail) {
  if (typeof detail?.where === "string" && detail.where !== "") {
    return detail.where;
  }
  const label = detail?.labels?.where;
  return typeof label === "string" ? label : "";
}

/** AppleScript string escaping: backslashes, quotes and line breaks. */
function scriptText(value) {
  return String(value)
    .replace(/[\r\n]+/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"');
}

function workerText(row) {
  const parts = [row.tool ?? "worker", row.title ?? "(untitled)", leaf(row.repo)];
  if (typeof row.elapsedS === "number") parts.push(duration(row.elapsedS));
  if (typeof row.heartbeatAgeS === "number") {
    parts.push(`hb ${duration(row.heartbeatAgeS)}`);
  }
  if (row.gradus) parts.push(row.gradus);
  return parts.filter((part) => part !== "").join(" · ");
}

function mutedRow(t, text) {
  return div().truncate().text_size(12).text_color(t.muted).child(text);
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
  const reset = hhmm(row.resetIso);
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

function section(t, id, title, count, rows, empty, error) {
  const children = [headerRow(t, title, count)];
  if (error) {
    children.push(div().text_size(11).text_color(t.blocked).child(error));
  }
  if (rows.length > 0) {
    children.push(v_flex().gap(2).children(rows));
  } else if (!error) {
    children.push(div().text_size(12).text_color(t.dim).child(empty));
  }
  return v_flex().id(id).gap(4).children(children);
}

export default class HerdrStatus extends View {
  init(_props, cx) {
    this.config = withOverrides(undefined);
    this.budgets = [];
    this.budgetError = null;
    this.running = [];
    this.deadItems = [];
    this.workersError = null;
    this.agentItems = [];
    this.gitItems = [];
    this.agentsError = null;
    this.gitError = null;
    this.store = emptyStore();
    this.storeText = null;
    this.storeError = null;
    this.announced = new Map();
    this.logsError = null;
    this.mkdirTask = null;
    this.badge = undefined;
    this.busy = { budgets: false, workers: false, loose: false, git: false };

    if (checking()) return;

    cx.timer.every(WORKERS_MS, (cx) => this.refreshWorkers(cx));
    cx.timer.every(AGENTS_MS, (cx) => this.refreshLoose(cx));
    cx.timer.every(SLOW_MS, (cx) => this.refreshBudgets(cx));
    cx.timer.every(SLOW_MS, (cx) => this.refreshGit(cx));

    cx.spawn(async () => {
      await this.ensureLogs();
    });

    this.refreshBudgets(cx);
    this.refreshWorkers(cx);
    this.refreshLoose(cx);
    this.refreshGit(cx);
  }

  allLooseItems() {
    return [...this.agentItems, ...this.gitItems, ...this.deadItems];
  }

  updateBadge() {
    const count = this.allLooseItems().length;
    const next = count > 0 ? String(count) : null;
    if (next === this.badge) return;
    this.badge = next;
    setBadge(next);
  }

  ensureLogs() {
    if (!this.mkdirTask) {
      this.mkdirTask = exec("/bin/mkdir", ["-p", "-m", "700", LOGS]).then(
        () => {
          this.logsError = null;
        },
        (error) => {
          this.logsError = `logs folder: ${errorText(error)}`;
          this.mkdirTask = null;
        },
      );
    }
    return this.mkdirTask;
  }

  refreshBudgets(cx) {
    if (this.busy.budgets) return;
    this.busy.budgets = true;
    cx.spawn(async (cx) => {
      let error = null;
      let rows = this.budgets;
      try {
        const [snapshotText, configText] = await Promise.all([
          readTextFile(SNAPSHOT),
          readTextFile(CONFIG).catch(() => null),
        ]);
        this.config = withOverrides(configText);
        if (snapshotText === null) {
          rows = [];
        } else {
          const snapshot = JSON.parse(snapshotText);
          rows = budgetRows(snapshot, Date.now(), this.config);
        }
      } catch (caught) {
        error = `budgets: ${errorText(caught)}`;
        rows = [];
      } finally {
        this.budgets = rows;
        this.budgetError = error;
        this.busy.budgets = false;
        cx.notify();
      }
    });
  }

  refreshWorkers(cx) {
    if (this.busy.workers) return;
    this.busy.workers = true;
    cx.spawn(async (cx) => {
      let error = null;
      let running = this.running;
      let dead = this.deadItems;
      try {
        const [status, configText] = await Promise.all([
          exec(SIDE_WORKER, ["status", "--json"]),
          readTextFile(SIDE_WORKER_CONFIG).catch(() => null),
        ]);
        if (status.code !== 0) {
          const detail = firstLine(status.stderr);
          error = `side-worker status exited ${status.code}${
            detail ? `: ${errorText(detail)}` : ""
          }`;
        }

        let parsed = null;
        try {
          parsed = JSON.parse(status.stdout);
        } catch (caught) {
          error = error ?? `side-worker status: ${errorText(caught)}`;
        }

        let sideWorkerConfig = null;
        if (configText !== null) {
          try {
            sideWorkerConfig = JSON.parse(configText);
          } catch {
            /* fall back to the tool-name map in lib/workers.js */
          }
        }

        const rows = workerRows(parsed, sideWorkerConfig, Date.now());
        running = rows.filter((row) => row.state !== "dead");
        dead = rows
          .filter((row) => row.state === "dead")
          .map((row) => ({
            key: `dead:${row.id}`,
            kind: "dead",
            title: `Dead side-worker marker: ${row.id ?? "unknown"}`,
            body: [row.tool ?? "worker", leaf(row.repo)]
              .filter((part) => part !== "")
              .join(" in "),
            level: "warning",
            script: false,
            line: [
              row.tool ?? "worker",
              "marker dead",
              leaf(row.repo),
              row.title,
            ]
              .filter((part) => part)
              .join(" · "),
          }));
      } catch (caught) {
        error = `workers: ${errorText(caught)}`;
        running = [];
        dead = [];
      } finally {
        this.running = running;
        this.deadItems = dead;
        this.workersError = error;
        this.updateBadge();
        this.busy.workers = false;
        cx.notify();
      }
    });
  }

  refreshLoose(cx) {
    if (this.busy.loose) return;
    this.busy.loose = true;
    cx.spawn(async (cx) => {
      let error = null;
      const details = [];
      try {
        const listed = agents();
        const results = await Promise.all(
          listed.map(async (agent) => {
            try {
              const result = await hc(["get", agent.address, "--json"]);
              if (result.code !== 0) {
                return {
                  error: `hc get ${agent.address}: exit ${result.code}`,
                };
              }
              const parsed = JSON.parse(result.stdout);
              return { details: Array.isArray(parsed) ? parsed : [parsed] };
            } catch (caught) {
              return {
                error: `hc get ${agent.address}: ${errorText(caught)}`,
              };
            }
          }),
        );
        for (const result of results) {
          if (result.error) error = result.error;
          else details.push(...result.details);
        }
      } catch (caught) {
        error = `agent details: ${errorText(caught)}`;
      }

      try {
        this.agentsError = error;
        this.agentItems = this.buildAgentItems(details);
        this.updateBadge();
        await this.publish();
      } finally {
        this.busy.loose = false;
        cx.notify();
      }
    });
  }

  buildAgentItems(details) {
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

    return looseItems(details, this.config, Date.now()).map((item) => {
      const detail = byAddress.get(item.address);
      const name = item.app || "Agent";
      const where = whereOf(detail);
      const blocked = item.kind === "blocked";
      return {
        key: `${item.kind}:${item.address}:${detail?.status_ms ?? 0}`,
        kind: item.kind,
        app: name,
        minutes: item.minutes,
        title: blocked
          ? `${name} waiting ${item.minutes}m`
          : `${name} result unread ${item.minutes}m`,
        body: where,
        level: blocked ? "error" : "warning",
        script: true,
        line: `${name} ${blocked ? "waiting" : "result unread"} ${
          item.minutes
        }m${where ? ` · ${where}` : ""}`,
      };
    });
  }

  refreshGit(cx) {
    if (this.busy.git) return;
    this.busy.git = true;
    cx.spawn(async (cx) => {
      let error = null;
      const items = [];
      try {
        const cwds = [
          ...new Set(
            panes()
              .map((pane) => pane.cwd)
              .filter((cwd) => typeof cwd === "string" && cwd !== ""),
          ),
        ];
        const tops = new Set();
        for (const cwd of cwds) {
          try {
            const result = await exec(
              "git",
              ["rev-parse", "--show-toplevel"],
              { cwd },
            );
            if (result.code !== 0) continue;
            const top = result.stdout.trim();
            if (top !== "") tops.add(top);
          } catch {
            /* not a repository, or the folder went away */
          }
        }

        for (const top of tops) {
          try {
            const result = await exec(
              "git",
              ["--no-optional-locks", "status", "--porcelain=v2", "--branch"],
              { cwd: top },
            );
            if (result.code !== 0) {
              error = `git status: ${leaf(top)} exited ${result.code}`;
              continue;
            }
            const { dirty, ahead } = parsePorcelainV2(result.stdout);
            if (dirty === 0 && ahead === 0) continue;
            const repo = leaf(top);
            items.push({
              key: `git:${top}:${dirty}:${ahead}`,
              kind: "git",
              title: `${repo}: ${dirty} uncommitted, ${ahead} unpushed`,
              body: top,
              level: "info",
              script: false,
              line: `${repo}: ${dirty} uncommitted, ${ahead} unpushed`,
            });
          } catch (caught) {
            error = `git status: ${leaf(top)}: ${errorText(caught)}`;
          }
        }
      } catch (caught) {
        error = `git: ${errorText(caught)}`;
      } finally {
        this.gitItems = items;
        this.gitError = error;
        this.updateBadge();
        this.busy.git = false;
        cx.notify();
      }
    });
  }

  /** Record and announce items whose keys are not in the ledger yet. */
  async publish() {
    const items = this.allLooseItems().filter((item) => item?.key);
    if (items.length === 0) return;

    await this.ensureLogs();

    let current;
    try {
      current = await readTextFile(STORE);
    } catch (caught) {
      this.storeError = `ledger read: ${errorText(caught)}`;
      return;
    }

    this.storeText = current;
    this.store = parseStore(current);
    this.storeError = null;

    const now = Date.now();
    let pendingWrite = false;
    for (const [key, at] of this.announced) {
      if (!hasOwn(this.store.notified, key)) {
        this.store.notified[key] = at;
        pendingWrite = true;
      }
    }

    const fresh = [];
    for (const item of items) {
      if (hasOwn(this.store.notified, item.key)) continue;
      if (this.announced.has(item.key)) continue;
      this.store.notified[item.key] = now;
      this.announced.set(item.key, now);
      fresh.push(item);
    }
    if (fresh.length === 0 && !pendingWrite) return;
    const superseded = await this.saveStore();
    if (superseded === null) {
      // Persistence is unavailable: still alert once per session.
      for (const item of fresh) this.announce(item);
      return;
    }
    for (const item of fresh) {
      if (!superseded.has(item.key)) this.announce(item);
    }
  }

  /**
   * Write the ledger with the last-read text as `expected`.
   *
   * @returns {Promise<Set<string>|null>} keys another copy recorded first, or
   *   null when the write failed.
   */
  async saveStore() {
    const text = serializeStore(this.store);
    try {
      await writeTextFile(STORE, text, this.storeText);
      this.storeText = text;
      this.storeError = null;
      return new Set();
    } catch {
      /* another copy wrote first: re-read, merge our keys, and try once more */
    }

    let current;
    try {
      current = await readTextFile(STORE);
    } catch (caught) {
      this.storeError = `ledger read: ${errorText(caught)}`;
      return null;
    }
    this.storeText = current;
    const parsed = parseStore(current);
    const superseded = new Set();
    for (const [key, at] of Object.entries(this.store.notified)) {
      if (hasOwn(parsed.notified, key)) superseded.add(key);
      else parsed.notified[key] = at;
    }
    this.store = parsed;

    const retry = serializeStore(this.store);
    try {
      await writeTextFile(STORE, retry, current);
      this.storeText = retry;
      this.storeError = null;
      return superseded;
    } catch (caught) {
      this.storeError = `ledger write: ${errorText(caught)}`;
      return null;
    }
  }

  /** Toast every new item; blocked and unread also get a macOS notification. */
  announce(item) {
    const toast = {
      title: item.title,
      level: item.level,
      timeout: NOTIFY_MS,
    };
    if (item.body) toast.body = item.body;
    try {
      notify(toast);
    } catch {
      /* the panel keeps working when the toast mod is unavailable */
    }
    if (!item.script) return;
    const script = `display notification "${scriptText(
      item.app || "Agent",
    )} waiting ${item.minutes}m" with title "Herdr"`;
    exec("/usr/bin/osascript", ["-e", script]).catch(() => null);
  }

  render() {
    const t = theme();
    const workingRows = this.running.map((row) => mutedRow(t, workerText(row)));
    const budgetList = this.budgets.map((row) => budgetRow(t, row));
    const loose = this.allLooseItems();
    const looseRows = loose.map((item) => mutedRow(t, item.line));
    const looseError = [
      this.agentsError,
      this.gitError,
      this.storeError,
      this.logsError,
    ]
      .filter((value) => value)
      .join(" · ");
    const stale = this.budgets.some((row) => row.stale);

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
              this.running.length,
              workingRows,
              "No running workers",
              this.workersError,
            ),
            section(
              t,
              "budgets",
              stale ? "Budgets (stale)" : "Budgets",
              this.budgets.length,
              budgetList,
              "No budget data",
              this.budgetError,
            ),
            section(
              t,
              "loose-ends",
              "Loose ends",
              loose.length,
              looseRows,
              "Nothing pending",
              looseError,
            ),
          ]),
      );
  }
}
