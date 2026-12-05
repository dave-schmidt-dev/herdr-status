# herdr-status

A docked panel for [Herdr Desktop](https://herdr.dev) that shows what is running, what each AI provider allowance has left, and the loose ends that could bite you later: blocked or unread agents, uncommitted or unpushed git work, and deferrals ("left skipped", "not verified", "temporary workaround") that a local model extracts from long agent turns. The repo also holds the setup notes for launching Mistral Vibe from Herdr.

## Priorities (in order)

1. Nothing leaves the Mac: deferral analysis runs on a local model, and stored text is redacted.
2. Correctness of what the panel reports, so a loose end is never shown for an agent that is busy.
3. Low overhead: cheap polling, one model run at a time.

## Requirements

- Herdr Desktop with mod support (tested with herdr-app 0.1.18).
- Optional sources. Each section shows an empty or error state when its source is missing:
  - A `side-worker` dispatcher at `~/.agent/bin/side-worker` whose `status --json` lists running workers, for the Workers section.
  - Gradus's `snapshot-v2.json` for the Budgets section.
  - A Qwen4-capable `llama-completion` binary and the local `ggml-org/Qwen4-35B-A3B-GGUF` (`Q8_0`, launcher alias `qwen4-35b`) snapshot in `~/.cache/huggingface/hub`, for deferrals. Herdr prefers `$HOME/Documents/Projects/LLM/.build/llama.cpp/build/bin/llama-completion`, then Homebrew. The model has three local shards (~46 GB total).

## herdr-status panel

A docked panel that polls local sources on fixed timers, keeps running while its window is hidden, and writes only inside the herdr repo's `.logs/` folder, except for a guarded `hc send` you trigger with one click:

- **Workers** every 15 s from `side-worker status --json`, joined with `~/.agent/side-worker.json` for the Gradus provider each tool draws on.
- **Budgets** every 120 s from Gradus's `snapshot-v2.json`. Dot color follows pace (Gradus `pace_delta`, worst window; Cursor uses its picked pool): amber more than 5 points behind the even-spend line, red more than 15 behind, and an empty window is always red. Without pace it falls back to amber below 25% left and red below 10%. Override with `paceAmberBehind`/`paceRedBehind` in `.logs/config.json`; null stays unknown, and a snapshot older than 15 minutes is marked stale. Reset times show as local HH:MM.
- **Loose ends** from four sources: blocked agents over 10 minutes and unread results over 2 hours (from `hc get --json`'s `status_ms`, every 30 s), dead side-worker markers, git repositories in live pane folders with uncommitted or unpushed work (every 120 s), and deferrals (see below). Each new item posts a toast; blocked and unread items also post a macOS notification with only the agent name and minutes. The Dock badge shows the open count.

The panel reads `.logs/config.json` for threshold and local-model path overrides and stores notification keys, deferral items and the analysis queue in `.logs/ledger.json`. `.logs/` is created 0700. The ledger is written only with `writeTextFile` and its last-read `expected` text, so a stale snapshot is refused rather than overwriting another copy's state; a refusal re-reads once and retries.

### Deferrals

After an agent has been working for at least `minTurnMs` (default 5 minutes) and its turn ends `done` or `idle`, the panel reads the screen once with `hc read --lines 0`. A cheap case-insensitive phrase filter (skipped, workaround, todo, unverified, unpushed and similar) decides whether the local model runs; a screen with none of those phrases is dropped without a model call. The queue persists in the ledger, and one model run at a time is guarded by `.logs/model.lock` (stale after 300 s) plus a `pgrep` check for a survivor from a reload.

The model is `ggml-org/Qwen4-35B-A3B-GGUF` (`Q8_0`, alias `qwen4-35b`) run by a local `llama-completion` binary in `--offline` single-turn mode (`-st`), with reasoning off, JSON-schema constrained output, a 16,384-token context, and a 600-token output limit. Sampling follows Qwen4's non-thinking settings: temperature `0.7`, top-p `0.8`, top-k `20`, min-p `0`, presence penalty `1.5`, and repeat penalty `1`. Herdr resolves shard 1 of 3 (`Qwen4-35B-A3B-Q8_0-00001-of-00003.gguf`) from the local Hugging Face snapshot after confirming all three shards exist. It starts no server and makes no model downloads. A missing snapshot or shard shows "model file missing", a missing binary shows "model binary missing", and an incompatible build shows "incompatible llama.cpp build". Only final assistant content (after any `</think>` tag and before `[end of text]` or timing lines) is parsed. Prior benchmark results are preserved: Gemma 4 12B replaced Nemotron 3 Nano 30B on 2026-12-04 after a 23-screen benchmark (12 vs 5 of 26 real items, 0 vs 4 invented; evidence in `.logs/model-bench-2026-12-04/`). While it runs, Loose ends shows "analyzing <address>…"; failures leave an error line. Only redacted `what` text (capped at 80 characters) reaches the ledger, never the screen or raw model output.

A new analysis of an agent replaces its earlier open loose ends, and open rows from exited agents are dropped. Every Loose ends row (blocked, unread, git, dead marker, and grouped deferral) collapses to one muted line with a disclosure glyph; clicking a row shows that session in the main work area (selecting its space and tab, or peeking a terminal with no pane) and expands a plain-English explanation and its actions (one row expanded at a time):

- **One-click nudge** (**Ask `<name>` to fix** on deferrals, **Ask `<name>` to commit and push** on git rows when an idle or finished agent is inside the repo) runs a fresh `hc get` check and sends only to an idle or finished (`done`) agent, never a busy or blocked one. It uses `hc send --if idle` when idle and `hc send` without `--force` when finished.
- **Clear** marks a deferral done (with a 10-second **Undo**, suppressing the same identity for seven days) or dismisses a plain row.
- **Snooze 1 day** hides a deferral for one day.

New due items post an in-app toast only and count toward the Dock badge. Rollback: remove the panel's layout block and the `~/.config/herdr-app/mods/herdr-status` folder (or delete `.logs/ledger.json` and a stale `.logs/model.lock`).

### Install

```sh
npm run install-mod
herdr-app check "$HOME/.config/herdr-app/mods/herdr-status"
```

`install-mod` copies `mod/herdr-status/` into `~/.config/herdr-app/mods/herdr-status/` with rsync. Run it after every change. Herdr hot-reloads the copy. Do not use a symlink: Herdr's watcher never sees edits made through one, so the old build keeps running. `mod/herdr-status/mod.json` is `{"place":"none"}`, so the panel appears only where a layout places it.

### Add it to a layout

Clone a layout before editing it; shipped layouts are replaced on every start.

```sh
herdr-app do layout.clone '{"name":"main","as":"main-status"}'
```

Then add a block to a column in `~/.config/herdr-app/layouts/main-status.json`, for example:

```json
{ "id": "herdr-status", "type": "block", "size": { "px": 300 },
  "content": { "mod": "herdr-status" } }
```

Use a fixed `px` width for a sidebar, or `"size": { "weight": 1 }` to share space. Check `~/.config/herdr-app/layout.error` for layout errors and `herdr-app status` for panel errors.

### Files and data

| Path | Purpose |
| --- | --- |
| `mod/herdr-status/main.js` | The view wiring: refresh timers, notifications, badge, deferral jobs and actions. |
| `mod/herdr-status/view.js` | Pure presentation helpers and section builders; no `herdr` imports. |
| `mod/herdr-status/loose-view.js` | Expandable Loose ends row builder; no `herdr` imports. |
| `mod/herdr-status/mod.json` | Placement (`none`: layout-owned only). |
| `mod/herdr-status/lib/budgets.js`, `workers.js`, `loose.js`, `explain.js` | Budget, worker, loose-end and plain-English explanation logic, with unit tests. |
| `mod/herdr-status/lib/deferral-model.js` | Offline Qwen4 snapshot lookup, CLI settings and failure classification. |
| `mod/herdr-status/lib/deferrals.js` | Phrase pre-filter, prompt, output parsing and redaction. |
| `mod/herdr-status/lib/deferral-view.js` | Plain kind labels, deferral row formatting, grouping and send text. |
| `mod/herdr-status/lib/ledger.js` | Deferral identities, merge, Done/Snooze/Undo and due selection. |
| `mod/herdr-status/lib/pipeline.js` | Turn transitions, persisted analysis queue, lock staleness and Send guard. |
| `mod/herdr-status/lib/store.js` | Tolerant persistence for the notified set, deferral items and queue. |
| `<repo>/.logs/ledger.json` | Notification keys, deferral items and the pending analysis queue. |
| `<repo>/.logs/config.json` | Optional threshold and local-model path overrides. |

Thresholds default to `amberBelow: 25`, `redBelow: 10`, `staleMs: 900000`, `blockedMs: 600000`, `unreadMs: 7200000` and `minTurnMs: 300000` (the deferral pipeline's minimum observed working turn). Override any of them in `<repo>/.logs/config.json`, for example `{"blockedMs": 300000}`. Bad or non-numeric threshold values are ignored. The same file accepts optional local Qwen4 `modelPath`, compatible `llama-completion` `modelBin`, and `hfHubCache` overrides; paths must be absolute or start with `~/`, and remote paths are rejected.

## Development

- `npm test` runs the unit tests (`node --test test/`). Logic lives in `mod/herdr-status/lib/`, which never imports Herdr, so it runs under plain Node.
- `npm run lint` runs ESLint. The pre-commit hook runs lint; the pre-push hook runs lint and the tests (`git config core.hooksPath .githooks`).
- `npm run install-mod` copies the mod into Herdr; `herdr-app check mod/herdr-status` loads it in Herdr's checker.

## Versioning

User-facing changes live in `CHANGELOG.md` (Keep a Changelog 1.1.0). Versions follow [SemVer 2.0.0](https://semver.org/spec/v2.0.0.html).

- **Compatibility contract:** the `.logs/config.json` override keys, the `.logs/ledger.json` format (`version: 1`), and the layout block `{"mod": "herdr-status"}`.
- **Version source:** `package.json` `version`, matched by a git tag `v<version>`.
- **Cadence:** one version per tested milestone.

## Conventions

- Pure logic in `lib/` with unit tests; `main.js`, `view.js` and `deferral-actions.js` only wire Herdr calls and UI.
- Theme tokens only, no hard-coded colours. Every interactive element has a unique `.id()`.
- The scrollbar sits on the inner list, never the `size_full` root (on the root it hangs `herdr-app check`).
- Install by copy, never by symlink: Herdr's watcher does not see edits through a symlink.
- Secrets are never committed. Test fixtures that look like tokens are built at runtime.

## License

MIT. See `LICENSE`.

## Mistral Vibe in Herdr Desktop

Open the target Herdr space, open the **+** menu, and choose **Start an agent → Mistral Vibe**. Herdr opens a tab in that space using the local Vibe CLI.

### Local configuration

| File | Purpose |
| --- | --- |
| `~/.config/herdr-app/programs.json` | Registers the Mistral Vibe menu entry and launches `~/.local/bin/vibe`. |
| `~/.vibe/hooks.toml` | Registers Vibe hooks for tool activity, explicit questions, and turn completion. |
| `~/.vibe/herdr-status/report.sh` | Sends status via OSC 7501 to the Herdr terminal. |

The launcher opened Vibe in Herdr. A disposable test confirmed Herdr displays the reporter's status. Live Vibe hook transitions after the upgrade remain unverified. The hooks report working once a tool runs, blocked on explicit questions, and done at turn end. Tool approval prompts and the start of tool-free turns lack a status report.

### Update Vibe

Run `uv tool upgrade mistral-vibe`. If uv reports an exact version pin and skips the upgrade, run `uv tool install mistral-vibe@latest` to replace the pinned installation. Verify with `~/.local/bin/vibe --version`, then open a fresh Mistral Vibe tab from Herdr. This recovered the upgrade from 2.25.0 to 3.1.5.

See [HISTORY.md](HISTORY.md) for the original status experiment.
