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
  panes,
  readTextFile,
  run,
  setBadge,
  theme,
  writeTextFile,
} from "herdr";

import { budgetRows } from "./lib/budgets.js";
import { withOverrides } from "./lib/config.js";
import { agentNames } from "./lib/format.js";
import { due, pruneDone } from "./lib/ledger.js";
import { gitRows } from "./lib/git.js";
import {
  focusCommand,
  isStillLoose,
  liveContext,
  responsibleAgent,
} from "./lib/loose.js";
import { onAgents } from "./lib/pipeline.js";
import {
  emptyStore,
  parseStore,
  pruneLedgers,
  serializeStore,
} from "./lib/store.js";
import {
  deferralBadgeItems,
  deferralItemRow,
  deferralRows,
} from "./lib/deferral-view.js";
import { deadMarkerRelevant, workerRows } from "./lib/workers.js";
import {
  buildAgentItems,
  errorText,
  firstLine,
  hasOwn,
  leaf,
  renderPanel,
} from "./view.js";
import { LOGS } from "./paths.js";
import { deferralActions } from "./deferral-actions.js";

const CONFIG = LOGS + "/config.json";
const STORE = LOGS + "/ledger.json";
const SNAPSHOT =
  home() + "/Library/Application Support/Gradus/Installed/snapshot-v2.json";
const SIDE_WORKER = home() + "/.agent/bin/side-worker";
const SIDE_WORKER_CONFIG = home() + "/.agent/side-worker.json";


const WORKERS_MS = 15_000;
const AGENTS_MS = 30_000;
const SLOW_MS = 120_000;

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
    this.expandedKey = null;
    this.sendBusy = false;
    this.sendBusyKey = null;
    this.sendSuccess = null;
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

  /**
   * Loose ends that still need attention now. Herdr's live agent status
   * filters out anything whose agent is working again, between refreshes.
   */
  currentLoose() {
    const ctx = liveContext(agents(), panes());
    const dismissed = this.store.dismissed ?? {};
    const keep = (entry) => !hasOwn(dismissed, entry.key) && isStillLoose(entry, ctx);
    const plain = [...this.agentItems, ...this.gitItems, ...this.deadItems].filter(keep);
    const asDeferral = (item) => ({ kind: "deferral", address: item.address });
    return {
      plain,
      deferrals: deferralRows(this.store, this.undoUntil, Date.now()).filter((row) =>
        keep(asDeferral(row.item)),
      ),
      badgeDeferrals: deferralBadgeItems(this.store, Date.now()).filter((item) =>
        keep(asDeferral(item)),
      ),
    };
  }

  /** Hide a loose end with nothing to open, such as a dead worker marker. */
  async dismissLoose(item, cx) {
    await this.commitStore((store) => ({
      ...store,
      dismissed: { ...store.dismissed, [item.key]: Date.now() },
    }));
    cx?.notify();
  }

  toggleExpand(key, cx) {
    const next = this.expandedKey === key ? null : key;
    this.expandedKey = next;
    if (next === null && this.sendSuccess?.key === key) {
      this.sendSuccess = null;
    }
    cx?.notify();
  }

  updateBadge(loose = this.currentLoose()) {
    const count = loose.plain.length + loose.badgeDeferrals.length;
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
        // Drop dead markers that have nothing left to act on.
        const deadRows = [];
        for (const row of rows.filter((r) => r.state === "dead")) {
          let repoExists = false;
          if (typeof row.repo === "string" && row.repo !== "") {
            const probe = await exec("/bin/test", ["-d", row.repo]).catch(() => null);
            repoExists = probe?.code === 0;
          }
          if (deadMarkerRelevant(row, repoExists)) deadRows.push(row);
        }
        dead = deadRows.map((row) => {
          const tool = row.tool ?? "worker";
          const repo = leaf(row.repo);
          return {
            key: `dead:${row.id}`,
            kind: "dead",
            tool,
            repo,
            title: `Dead side-worker marker: ${row.id ?? "unknown"}`,
            body: [tool, repo].filter(Boolean).join(" in "),
            level: "warning",
            script: false,
            dismissible: true,
            line: [tool, "marker dead", repo, row.title].filter(Boolean).join(" · "),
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
        let failed = 0;
        for (const result of results) {
          if (result.error) failed += 1;
          else details.push(...result.details);
        }
        if (failed > 0) {
          error = `${failed} ${failed === 1 ? "agent" : "agents"} not checked`;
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
        const git = await gitRows(panes(), exec);
        items.push(...git.items);
        error = git.error;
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
        // writeTextFile has no mode option; keep the ledger owner-only.
        if (current === null) {
          exec("/bin/chmod", ["600", STORE]).catch(() => null);
        }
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
    const names = agentNames(agents());
    const deferrals = due(this.store.items, now).map((item) =>
      deferralItemRow(item, item.state, names),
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
    const saved = await this.commitStore((base) => {
      let next = typeof advance === "function" ? advance(base) : base;
      next.items = pruneDone(next.items, now);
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
      next = pruneLedgers(next, items, now);
      return next;
    });

    if (!saved) return;
    for (const key of this.announced.keys()) {
      if (!hasOwn(saved.notified, key)) this.announced.delete(key);
    }
    for (const item of fresh) {
      if (this.announced.has(item.key)) continue;
      this.announced.set(item.key, now);
      this.announce(item);
    }
  }

  render() {
    const loose = this.currentLoose();
    // render reruns on live agent changes, so the badge follows them too.
    if (!checking()) this.updateBadge(loose);
    const agentsNow = agents();
    const panesNow = panes();
    const gitAgents = Object.fromEntries(
      loose.plain
        .filter((item) => item.kind === "git")
        .map((item) => [item.key, responsibleAgent(item.top, agentsNow, panesNow)]),
    );
    return renderPanel(theme(), {
      running: this.running,
      budgets: this.budgets,
      budgetError: this.budgetError,
      budgetStale: this.budgets.some((row) => row.stale),
      workersError: this.workersError,
      plainLoose: loose.plain,
      agentNames: agentNames(agentsNow),
      deferrals: loose.deferrals,
      gitAgents,
      looseError: [this.agentsError, this.gitError, this.storeError, this.logsError]
        .filter(Boolean)
        .join(" · "),
      analyzing: this.analyzingAddress,
      analysisError: this.analysisError,
      expandedKey: this.expandedKey,
      sendBusy: this.sendBusy,
      sendBusyKey: this.sendBusyKey,
      sendSuccess: this.sendSuccess,
      sendError: this.sendError,
      actions: {
        toggleExpand: (key, cx) => this.toggleExpand(key, cx),
        done: (item, cx) => this.markDeferralDone(item, cx),
        undo: (item, cx) => this.undoDeferral(item, cx),
        snooze: (item, cx) => this.snoozeDeferral(item, cx),
        nudge: (item, cx) => this.nudge(item, cx),
        nudgeGit: (entry, agent, cx) => this.nudgeGit(entry, agent, cx),
        focus: (target) => {
          const step = focusCommand(target, agents());
          if (step) run(step.command, step.args);
        },
        dismiss: (item, cx) => this.dismissLoose(item, cx),
      },
    });
  }
}

// Deferral analysis, Done/Snooze/Undo and Send live in deferral-actions.js.
Object.assign(HerdrStatus.prototype, deferralActions);
