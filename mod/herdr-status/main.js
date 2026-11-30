// Docked herdr-status panel: running side-worker runs, Gradus budgets, loose
// ends and local deferral analysis. Host calls live here; parsing, thresholds,
// ledger, queue and guards live in ./lib, and presentation in ./view.js.

import { View } from "gpui-kit";
import {
  agents,
  checking,
  exec,
  hc,
  home,
  notify,
  panes,
  readTextFile,
  run,
  setBadge,
  theme,
  writeTextFile,
} from "herdr";

import { budgetRows } from "./lib/budgets.js";
import { withOverrides } from "./lib/config.js";
import {
  buildPrompt,
  parseModelOutput,
  prefilter,
} from "./lib/deferrals.js";
import { due, merge, setState, undo, SNOOZE_MS } from "./lib/ledger.js";
import { parsePorcelainV2 } from "./lib/loose.js";
import { canSend, lockIsStale, nextJob, onAgents } from "./lib/pipeline.js";
import { emptyStore, parseStore, serializeStore } from "./lib/store.js";
import { workerRows } from "./lib/workers.js";
import {
  buildAgentItems,
  deferralBadgeItems,
  deferralItemRow,
  deferralRows,
  errorText,
  firstLine,
  hasOwn,
  leaf,
  renderPanel,
  scriptText,
  sendRefusal,
  sendText,
  withoutJob,
} from "./view.js";

const REPO = home() + "/Documents/Projects/herdr";
const LOGS = REPO + "/.logs";
const CONFIG = LOGS + "/config.json";
const STORE = LOGS + "/ledger.json";
const LOCK = LOGS + "/model.lock";
const SNAPSHOT =
  home() + "/Library/Application Support/Gradus/Installed/snapshot-v2.json";
const SIDE_WORKER = "/Users/example/.agent/bin/side-worker";
const SIDE_WORKER_CONFIG = home() + "/.agent/side-worker.json";

const MODEL_BIN = "/Users/example/.venvs/speech/bin/mlx_lm.generate";
const MODEL_ID = "lmstudio-community/NVIDIA-Nemotron-3-Nano-30B-A3B-MLX-6bit";
const MODEL_TEMPLATE = '{"enable_thinking": false}';
const MODEL_TIMEOUT_MS = 180000;
const CACHE_MISS = ["LocalEntryNotFoundError", "offline", "not found in cache"];
const UNDO_MS = 10_000;

const WORKERS_MS = 15_000;
const AGENTS_MS = 30_000;
const SLOW_MS = 120_000;
const NOTIFY_MS = 8_000;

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
    this.store = { ...emptyStore(), seen: {} };
    this.storeText = null;
    this.storeError = null;
    this.announced = new Map();
    this.logsError = null;
    this.mkdirTask = null;
    this.badge = undefined;
    this.busy = { budgets: false, workers: false, loose: false, git: false };
    this.undoUntil = new Map();
    this.sendConfirm = null;
    this.sendBusy = false;
    this.sendError = null;
    this.jobRunning = false;
    this.analyzingAddress = null;
    this.analysisError = null;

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

  updateBadge() {
    const count =
      this.agentItems.length +
      this.gitItems.length +
      this.deadItems.length +
      deferralBadgeItems(this.store, Date.now()).length;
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
          error = `side-worker status exited ${status.code}${detail ? `: ${errorText(detail)}` : ""}`;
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
          .map((row) => {
            const tool = row.tool ?? "worker";
            return {
              key: `dead:${row.id}`,
              kind: "dead",
              title: `Dead side-worker marker: ${row.id ?? "unknown"}`,
              body: [tool, leaf(row.repo)].filter(Boolean).join(" in "),
              level: "warning",
              script: false,
              line: [tool, "marker dead", leaf(row.repo), row.title]
                .filter(Boolean)
                .join(" · "),
            };
          });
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
        this.agentItems = buildAgentItems(details, this.config, Date.now());
        this.updateBadge();
        const now = Date.now();
        const before = this.store.seen;
        // The persisted copy has no `seen`, so re-run against the pre-refresh
        // state; otherwise the fetched store would miss the working→done edge.
        this.store = onAgents(this.store, details, now, this.config);
        await this.publish(now, (store) =>
          onAgents({ ...store, seen: before }, details, now, this.config),
        );
      } finally {
        this.busy.loose = false;
        cx.notify();
        this.runJobs(cx);
      }
    });
  }

  refreshGit(cx) {
    if (this.busy.git) return;
    this.busy.git = true;
    cx.spawn(async (cx) => {
      let error = null;
      const items = [];
      try {
        // First pane seen in each folder, so a git row can focus it.
        const paneByCwd = new Map();
        for (const pane of panes()) {
          if (typeof pane.cwd !== "string" || pane.cwd === "") continue;
          if (!paneByCwd.has(pane.cwd)) paneByCwd.set(pane.cwd, pane.pane);
        }
        const tops = new Map();
        for (const [cwd, paneId] of paneByCwd) {
          try {
            const result = await exec("git", ["rev-parse", "--show-toplevel"], { cwd });
            if (result.code !== 0) continue;
            const top = result.stdout.trim();
            if (top !== "" && !tops.has(top)) tops.set(top, paneId);
          } catch {
            /* not a repository, or the folder went away */
          }
        }

        for (const [top, paneId] of tops) {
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
              focus: paneId ? { pane: paneId } : null,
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

  /**
   * Read the store, apply `mutate`, and write it only when the persisted text
   * changes. A stale-write refusal re-reads once and applies the mutation to
   * the fresh store before retrying (the existing write path).
   *
   * @param {(store: object) => object} mutate store mutation
   * @returns {Promise<object|null>} the saved store, or null on failure
   */
  async commitStore(mutate) {
    await this.ensureLogs();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let current;
      try {
        current = await readTextFile(STORE);
      } catch (caught) {
        this.storeError = `ledger read: ${errorText(caught)}`;
        return null;
      }

      const base = parseStore(current);
      base.seen = this.store?.seen ?? {};
      let next;
      try {
        next = (typeof mutate === "function" ? mutate(base) : base) ?? base;
      } catch (caught) {
        this.storeError = `ledger: ${errorText(caught)}`;
        return null;
      }
      if (!next.seen) next.seen = base.seen;

      this.storeText = current;
      this.store = next;
      this.updateBadge();

      const text = serializeStore(next);
      if (current !== null && text === serializeStore(base)) {
        this.storeError = null;
        return next;
      }

      try {
        await writeTextFile(STORE, text, this.storeText);
        this.storeText = text;
        this.storeError = null;
        return next;
      } catch (caught) {
        if (attempt === 0) continue;
        this.storeError = `ledger write: ${errorText(caught)}`;
        return null;
      }
    }
    return null;
  }

  /**
   * Persist turn transitions and announce new items once.
   *
   * Deferrals are announced only while `due` selects them, under a
   * `deferral:` key. Everything else follows Phase 1: one toast per key, plus
   * a macOS notification for blocked and unread agents.
   *
   * @param {number} [nowMs] current time
   * @param {(store: object) => object} [advance] turn-tracking mutation
   */
  async publish(nowMs, advance) {
    const now = Number.isFinite(nowMs) ? nowMs : Date.now();
    const deferrals = due(this.store.items, now).map((item) =>
      deferralItemRow(item, item.state),
    );
    const items = [
      ...this.agentItems,
      ...this.gitItems,
      ...this.deadItems,
      ...deferrals,
    ].filter((item) => item && item.key);
    if (items.length === 0 && typeof advance !== "function") return;

    await this.ensureLogs();
    let fresh = [];
    await this.commitStore((base) => {
      const next = typeof advance === "function" ? advance(base) : base;
      if (!next.notified || typeof next.notified !== "object") {
        next.notified = {};
      }
      for (const [key, at] of this.announced) {
        if (!hasOwn(next.notified, key)) next.notified[key] = at;
      }
      fresh = [];
      for (const item of items) {
        if (hasOwn(next.notified, item.key)) continue;
        if (this.announced.has(item.key)) continue;
        next.notified[item.key] = now;
        fresh.push(item);
      }
      return next;
    });

    for (const item of fresh) {
      if (this.announced.has(item.key)) continue;
      this.announced.set(item.key, now);
      this.announce(item);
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

  /** Take the shared model lock, stealing it only when it is stale. */
  async acquireModelLock(now) {
    const text = JSON.stringify({ pid: 0, startedMs: now });
    try {
      await writeTextFile(LOCK, text, null);
      return LOCK;
    } catch {
      /* already exists: read it and decide whether it is stale */
    }

    let current;
    try {
      current = await readTextFile(LOCK);
    } catch {
      return null;
    }
    if (!lockIsStale(current, now)) return null;

    try {
      await writeTextFile(LOCK, text, current);
      return LOCK;
    } catch {
      return null;
    }
  }

  /** After each loose refresh, run at most one queued analysis. */
  runJobs(cx) {
    if (this.jobRunning) return;
    this.jobRunning = true;
    cx.spawn(async (cx) => {
      let lock = null;
      try {
        const survivor = await exec("/usr/bin/pgrep", ["-f", "mlx_lm.generate"]).catch(() => null);
        if (survivor && survivor.code === 0) return;

        lock = await this.acquireModelLock(Date.now());
        if (!lock) return;

        const current = await this.commitStore((store) => store);
        if (!current) return;
        const picked = nextJob(current, false);
        if (!picked) return;

        const removed = await this.commitStore((store) =>
          withoutJob(store, picked.job),
        );
        if (!removed) return;
        await this.runDeferralJob(picked.job, cx);
      } catch (caught) {
        this.analysisError = `analysis: ${errorText(caught)}`;
      } finally {
        if (lock) await exec("/bin/rm", ["-f", lock]).catch(() => null);
        this.jobRunning = false;
        this.analyzingAddress = null;
        cx.notify();
      }
    });
  }

  /**
   * Analyze one agent turn locally.
   *
   * The screen and raw model stdout stay in local variables: only redacted
   * ledger items are persisted.
   */
  async runDeferralJob(job, cx) {
    this.analyzingAddress = job.address;
    this.analysisError = null;
    cx.notify();

    let read;
    try {
      read = await hc(["read", job.address, "--lines", "0"]);
    } catch {
      this.analysisError = `read ${job.address}: failed`;
      return;
    }
    if (read.code !== 0) {
      this.analysisError = `read ${job.address}: exit ${read.code}`;
      return;
    }
    if (!prefilter(read.stdout)) return;

    const prompt = buildPrompt(read.stdout);
    let result;
    try {
      result = await exec(
        "/usr/bin/env",
        [
          "HF_HUB_OFFLINE=1",
          MODEL_BIN,
          "--model", MODEL_ID,
          "--chat-template-config", MODEL_TEMPLATE,
          "--max-tokens", "600",
          "--temp", "0.1",
          "--prompt", prompt,
        ],
        { timeout: MODEL_TIMEOUT_MS },
      );
    } catch {
      this.analysisError = "model: could not start";
      return;
    }

    if (result.code !== 0) {
      const stderr =
        typeof result.stderr === "string" ? result.stderr.toLowerCase() : "";
      const notCached = CACHE_MISS.some((needle) => stderr.includes(needle.toLowerCase()));
      this.analysisError = notCached ? "model not cached" : `model: exit ${result.code}`;
      return;
    }

    const parsed = parseModelOutput(result.stdout);
    if (parsed.error) {
      this.analysisError = `model: ${parsed.error}`;
      return;
    }
    if (parsed.items.length === 0) return;

    const now = Date.now();
    const saved = await this.commitStore((store) => {
      let items = store.items;
      for (const entry of parsed.items) {
        items = merge(
          items,
          {
            address: job.address,
            turn: job.turn,
            kind: entry.kind,
            what: entry.what,
            createdMs: job.createdMs,
          },
          now,
        );
      }
      return { ...store, items };
    });
    if (saved) await this.publish();
  }

  markDeferralDone(item, cx) {
    this.undoUntil.set(item.key, Date.now() + UNDO_MS);
    this.sendConfirm = null;
    this.sendError = null;
    cx.spawn(async (cx) => {
      await this.commitStore((store) => {
        if (!store.items.some((entry) => entry.key === item.key)) return store;
        return {
          ...store,
          items: setState(store.items, item.key, "done", Date.now()),
        };
      });
      cx.notify();
    });
  }

  undoDeferral(item, cx) {
    this.undoUntil.delete(item.key);
    this.sendConfirm = null;
    this.sendError = null;
    cx.spawn(async (cx) => {
      await this.commitStore((store) => ({
        ...store,
        items: undo(store.items, item.key),
      }));
      cx.notify();
    });
  }

  snoozeDeferral(item, cx) {
    this.sendConfirm = null;
    this.sendError = null;
    cx.spawn(async (cx) => {
      await this.commitStore((store) => {
        const now = Date.now();
        const current = store.items.find((entry) => entry.key === item.key);
        if (!current) return store;
        if (
          current.state === "snoozed" &&
          typeof current.untilMs === "number" &&
          current.untilMs > now
        ) {
          return store;
        }
        return {
          ...store,
          items: setState(store.items, item.key, "snoozed", now, now + SNOOZE_MS),
        };
      });
      cx.notify();
    });
  }

  openSend(item, cx) {
    this.sendConfirm = { key: item.key };
    this.sendError = null;
    cx.notify();
  }

  cancelSend(_item, cx) {
    this.sendConfirm = null;
    this.sendError = null;
    cx.notify();
  }

  /** Re-check canSend, then let core refuse non-idle agents atomically. */
  confirmSend(item, cx) {
    if (this.sendBusy) return;
    this.sendBusy = true;
    this.sendError = null;
    cx.spawn(async (cx) => {
      let reason = null;
      let sent = false;
      try {
        const current = this.store.items.find((entry) => entry.key === item.key);
        if (!current) {
          reason = "item is no longer in the ledger";
        } else {
          let detail = null;
          try {
            const result = await hc(["get", current.address, "--json"]);
            if (result.code !== 0) {
              reason = `agent check: exit ${result.code}`;
            } else {
              try {
                const parsed = JSON.parse(result.stdout);
                detail = Array.isArray(parsed) ? parsed[0] : parsed;
              } catch {
                reason = "agent check: invalid JSON";
              }
            }
          } catch {
            reason = "agent check: failed";
          }

          if (!reason) {
            if (!detail || !canSend(current, detail)) {
              reason = sendRefusal(current, detail);
            } else {
              let result;
              try {
                result = await hc(["send", "--if", "idle", current.address, sendText(current.what)]);
              } catch {
                reason = "send: failed";
              }
              if (result && result.code !== 0) {
                const detailText = firstLine(result.stderr) || firstLine(result.stdout);
                reason = `send refused${
                  detailText ? `: ${errorText(detailText)}` : ` (exit ${result.code})`
                }`;
              } else if (result) {
                sent = true;
              }
            }
          }
        }
      } finally {
        this.sendBusy = false;
        if (sent) {
          this.sendConfirm = null;
          this.sendError = null;
          try {
            notify({
              title: `Sent to ${item.address}`,
              level: "success",
              timeout: NOTIFY_MS,
            });
          } catch {
            /* the toast mod is optional */
          }
        } else {
          this.sendError = { key: item.key, text: reason ?? "send refused" };
        }
        cx.notify();
      }
    });
  }

  render() {
    return renderPanel(theme(), {
      running: this.running,
      budgets: this.budgets,
      budgetError: this.budgetError,
      budgetStale: this.budgets.some((row) => row.stale),
      workersError: this.workersError,
      plainLoose: [...this.agentItems, ...this.gitItems, ...this.deadItems],
      deferrals: deferralRows(this.store, this.undoUntil, Date.now()),
      looseError: [
        this.agentsError,
        this.gitError,
        this.storeError,
        this.logsError,
      ]
        .filter((value) => value)
        .join(" · "),
      analyzing: this.analyzingAddress,
      analysisError: this.analysisError,
      sendConfirm: this.sendConfirm,
      sendBusy: this.sendBusy,
      sendError: this.sendError,
      actions: {
        done: (item, cx) => this.markDeferralDone(item, cx),
        undo: (item, cx) => this.undoDeferral(item, cx),
        snooze: (item, cx) => this.snoozeDeferral(item, cx),
        send: (item, cx) => this.openSend(item, cx),
        confirm: (item, cx) => this.confirmSend(item, cx),
        cancel: (item, cx) => this.cancelSend(item, cx),
        focus: (target) => run("pane.focus", target),
      },
    });
  }
}
