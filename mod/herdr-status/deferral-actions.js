// Deferral actions mixed into the herdr-status view: the single-flight model
// run, Done/Undo/Snooze, and the guarded Send. Methods run with `this` bound
// to the view (see the Object.assign at the end of main.js).

import { exec, hc, home, notify, readTextFile, writeTextFile } from "herdr";

import { buildPrompt, parseModelOutput, prefilter } from "./lib/deferrals.js";
import { merge, setState, undo, SNOOZE_MS } from "./lib/ledger.js";
import { canSend, lockIsStale, nextJob } from "./lib/pipeline.js";
import { LOGS } from "./paths.js";
import { errorText, firstLine, sendRefusal, sendText, withoutJob } from "./view.js";

const LOCK = LOGS + "/model.lock";
const NOTIFY_MS = 8_000;
const MODEL_BIN = home() + "/.venvs/speech/bin/mlx_lm.generate";
const MODEL_ID = "lmstudio-community/NVIDIA-Nemotron-3-Nano-30B-A3B-MLX-6bit";
const MODEL_TEMPLATE = '{"enable_thinking": false}';
const MODEL_TIMEOUT_MS = 180000;
const CACHE_MISS = ["LocalEntryNotFoundError", "offline", "not found in cache"];
const UNDO_MS = 10_000;

export const deferralActions = {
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
  },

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
  },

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
  },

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
  },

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
  },

  openSend(item, cx) {
    this.sendConfirm = { key: item.key };
    this.sendError = null;
    cx.notify();
  },

  cancelSend(_item, cx) {
    this.sendConfirm = null;
    this.sendError = null;
    cx.notify();
  },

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
  },
};
