// Deferral actions mixed into the herdr-status view: the single-flight model
// run, Done/Undo/Snooze, and the guarded Send. Methods run with `this` bound
// to the view (see the Object.assign at the end of main.js).

import {
  agents,
  exec,
  hc,
  home,
  notify,
  readTextFile,
  writeTextFile,
} from "herdr";

import { gitSendText, sendRefusal, sendText } from "./lib/deferral-view.js";
import { agentNames, displayAddress } from "./lib/format.js";
import {
  MODEL_PRIMARY_SHARD,
  buildModelArgs,
  classifyModelFailure,
  modelOverrides,
  pgrepPatternForModel,
  resolveModelRun,
} from "./lib/deferral-model.js";
import { buildPrompt, parseModelOutput, prefilter } from "./lib/deferrals.js";
import {
  merge,
  pruneEnded,
  setState,
  supersede,
  undo,
  SNOOZE_MS,
} from "./lib/ledger.js";
import {
  canSend,
  lockIsOwned,
  lockIsStale,
  nextJob,
  retryJob,
} from "./lib/pipeline.js";
import { LOGS } from "./paths.js";
import {
  errorText,
  firstLine,
  leaf,
  scriptText,
  withoutJob,
} from "./view.js";

const CONFIG = LOGS + "/config.json";
const LOCK = LOGS + "/model.lock";
const NOTIFY_MS = 8_000;
const MODEL_TIMEOUT_MS = 180000;
const UNDO_MS = 10_000;
const READ_TIMEOUT_MS = 60_000;

async function checkLocalPath(flag, target) {
  const result = await exec("/bin/test", [flag, target]).catch(() => null);
  return result?.code === 0;
}

async function readLocalText(path) {
  return readTextFile(path).catch(() => null);
}

function spaceName(address) {
  return displayAddress(address, agentNames(agents()));
}

async function runNudge(view, rowKey, address, name, text, checkDetail, cx) {
  if (view.sendBusy) return;
  view.sendBusy = true;
  view.sendBusyKey = rowKey;
  view.sendError = null;
  view.sendSuccess = null;
  cx.notify();

  let reason = null;
  let sent = false;
  try {
    let detail = null;
    try {
      const result = await hc(["get", address, "--json"]);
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
      reason = checkDetail(detail);
    }

    if (!reason) {
      const args =
        detail.status?.state === "idle"
          ? ["send", "--if", "idle", address, text]
          : ["send", address, text];
      let result;
      try {
        result = await hc(args);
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
  } finally {
    view.sendBusy = false;
    view.sendBusyKey = null;
    if (sent) {
      const stamp = { key: rowKey, text: `Sent to ${name}` };
      view.sendError = null;
      view.sendSuccess = stamp;
      try {
        notify({
          title: `Sent to ${name}`,
          level: "success",
          timeout: NOTIFY_MS,
        });
      } catch {
        /* the toast mod is optional */
      }
      cx.spawn(async (cx) => {
        await cx.sleep(NOTIFY_MS);
        if (view.sendSuccess !== stamp) return;
        view.sendSuccess = null;
        cx.notify();
      });
    } else {
      view.sendError = { key: rowKey, text: reason ?? "send refused" };
    }
    cx.notify();
  }
}

export const deferralActions = {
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
  },

  /** Take the shared model lock, stealing it only when it is stale. */
  async acquireModelLock(now) {
    const token = `${now}-${Math.random().toString(36).slice(2)}-${Math.random()
      .toString(36)
      .slice(2)}`;
    const text = JSON.stringify({ pid: 0, startedMs: now, token });
    try {
      await writeTextFile(LOCK, text, null);
      return { path: LOCK, token };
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
      return { path: LOCK, token };
    } catch {
      return null;
    }
  },

  /** After each loose refresh, run at most one queued analysis. */
  runJobs(cx) {
    if ((this.store.queue ?? []).length === 0) return;
    if (this.jobRunning) return;
    this.jobRunning = true;
    cx.spawn(async (cx) => {
      let lock = null;
      let claimedJob = null;
      try {
        const configText = await readLocalText(CONFIG);
        const overrides = modelOverrides(configText, home());
        const pattern = pgrepPatternForModel(
          overrides.modelPath ?? MODEL_PRIMARY_SHARD,
        );
        const survivor = await exec("/usr/bin/pgrep", ["-f", pattern]).catch(
          () => null,
        );
        if (survivor && survivor.code === 0) return;

        lock = await this.acquireModelLock(Date.now());
        if (!lock) return;

        const current = await this.commitStore((store) => store);
        if (!current) return;
        const picked = nextJob(current, false, Date.now());
        if (!picked) return;

        let claimed = false;
        const removed = await this.commitStore((store) => {
          const next = withoutJob(store, picked.job);
          claimed = next.queue.length < (store.queue ?? []).length;
          return claimed ? next : store;
        });
        if (!removed || !claimed) return;
        claimedJob = picked.job;
        if ((await this.runDeferralJob(picked.job, cx)) === "retry") {
          await this.commitStore((store) => retryJob(store, picked.job, Date.now()));
        }
      } catch (caught) {
        this.analysisError = `analysis: ${errorText(caught)}`;
        if (claimedJob) {
          await this.commitStore((store) =>
            retryJob(store, claimedJob, Date.now()),
          );
        }
      } finally {
        if (lock) {
          try {
            const current = await readTextFile(lock.path);
            if (lockIsOwned(current, lock.token)) {
              await exec("/bin/rm", ["-f", lock.path]).catch(() => null);
            }
          } catch {
            /* A missing or unreadable lock is not ours to remove. */
          }
        }
        this.jobRunning = false;
        this.analyzingAddress = null;
        cx.notify();
      }
    });
  },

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
      // hc() has no timeout option; bound the wait so a hung read cannot
      // hold the model lock and the "analyzing" state forever.
      // The timer resolves to null rather than rejecting, so a read that wins
      // the race leaves no unhandled rejection behind.
      read = await Promise.race([
        hc(["read", job.address, "--lines", "0"]),
        cx.sleep(READ_TIMEOUT_MS).then(() => null),
      ]);
      if (read === null) throw new Error("read timed out");
    } catch {
      this.analysisError = `read ${job.address}: failed`;
      return "retry";
    }
    if (read.code !== 0) {
      this.analysisError = `read ${job.address}: exit ${read.code}`;
      return "retry";
    }
    if (!prefilter(read.stdout)) return "final";

    const configText = await readLocalText(CONFIG);
    const resolved = await resolveModelRun({
      homeDir: home(),
      overrides: configText,
      readTextFile: readLocalText,
      checkPath: checkLocalPath,
    });
    if (!resolved.ok) {
      this.analysisError = resolved.error;
      return resolved.retry ? "retry" : "final";
    }

    const prompt = buildPrompt(read.stdout);
    const args = buildModelArgs({ modelPath: resolved.modelPath, prompt });
    let result;
    try {
      // Single turn, offline and schema-constrained; no network permissions.
      result = await exec(resolved.modelBin, args, { timeout: MODEL_TIMEOUT_MS });
    } catch {
      this.analysisError = "model: could not start";
      return "retry";
    }

    if (result.code !== 0) {
      const classified = classifyModelFailure(result.code, result.stderr);
      this.analysisError = classified.error;
      return classified.incompatible ? "final" : "retry";
    }

    const parsed = parseModelOutput(result.stdout);
    if (parsed.error) {
      this.analysisError = `model: ${parsed.error}`;
      return "final";
    }

    const now = Date.now();
    const liveAddresses = agents().map((agent) => agent.address);
    const saved = await this.commitStore((store) => {
      let items = supersede(store.items, job.address, job.turn);
      items = pruneEnded(items, liveAddresses);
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
    if (!saved) return "retry";
    await this.publish();
    return "final";
  },

  markDeferralDone(item, cx) {
    this.undoUntil.set(item.key, Date.now() + UNDO_MS);
    this.sendError = null;
    this.sendSuccess = null;
    cx.spawn(async (cx) => {
      const saved = await this.commitStore((store) => {
        if (!store.items.some((entry) => entry.key === item.key)) return store;
        return {
          ...store,
          items: setState(store.items, item.key, "done", Date.now()),
        };
      });
      if (!saved) {
        this.undoUntil.delete(item.key);
        cx.notify();
        return;
      }
      cx.notify();
    });
    const until = this.undoUntil.get(item.key);
    cx.spawn(async (cx) => {
      await cx.sleep(UNDO_MS);
      if (this.undoUntil.get(item.key) !== until) return;
      this.undoUntil.delete(item.key);
      cx.notify();
    });
  },

  undoDeferral(item, cx) {
    this.undoUntil.delete(item.key);
    this.sendError = null;
    this.sendSuccess = null;
    cx.spawn(async (cx) => {
      await this.commitStore((store) => ({
        ...store,
        items: undo(store.items, item.key),
      }));
      cx.notify();
    });
  },

  snoozeDeferral(item, cx) {
    this.sendError = null;
    this.sendSuccess = null;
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
  },

  /** Re-check canSend, then nudge an idle or done agent with one click. */
  nudge(item, cx) {
    if (this.sendBusy) return;
    const rowKey = `deferral:${item.key}`;
    const current = this.store.items.find((entry) => entry.key === item.key);
    if (!current) {
      this.sendError = { key: rowKey, text: "item is no longer in the ledger" };
      cx.notify();
      return;
    }
    const name = spaceName(current.address);
    const text = sendText(current.kind, current.what);
    // Async work needs the spawned context, not the click handler's.
    cx.spawn((cx) =>
      runNudge(
        this,
        rowKey,
        current.address,
        name,
        text,
        (detail) => (detail && canSend(current, detail) ? null : sendRefusal(current, detail)),
        cx,
      ),
    );
  },

  /** Nudge a responsible idle or done agent to commit and push a dirty/ahead repo. */
  nudgeGit(entry, agent, cx) {
    if (this.sendBusy || !agent?.address) return;
    const repo = entry.repo || leaf(entry.top);
    const text = gitSendText(repo, entry.dirty ?? 0, entry.ahead ?? 0);
    const name = agent.name || spaceName(agent.address);
    // Async work needs the spawned context, not the click handler's.
    cx.spawn((cx) =>
      runNudge(
        this,
        entry.key,
        agent.address,
        name,
        text,
        (detail) => {
          if (!detail || typeof detail !== "object") return "agent is no longer running";
          if (detail.state !== "live") return "agent is no longer live";
          const state = detail.status?.state;
          if (state !== "idle" && state !== "done") {
            return state ? `agent is ${state}` : "agent is not idle or done";
          }
          return null;
        },
        cx,
      ),
    );
  },
};
