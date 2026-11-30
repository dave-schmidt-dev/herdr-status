# herdr

Local customizations for Herdr Desktop on this Mac: the Mistral Vibe launcher setup and the `herdr-status` panel. The panel shows running side-worker runs, provider allowances from Gradus, and loose ends: blocked or unread agents, unpushed or uncommitted git work, and dead side-worker markers.

## herdr-status panel

A docked panel that only reads other state. It polls local sources on fixed timers, keeps running while its window is hidden, and writes only inside the herdr repo's `.logs/` folder:

- **Workers** every 15 s from `side-worker status --json`, joined with `~/.agent/side-worker.json` for the Gradus provider each tool draws on.
- **Budgets** every 120 s from Gradus's `snapshot-v2.json`. Amber below 25% left, red below 10%, null stays unknown, and a snapshot older than 15 minutes is marked stale. Reset times show as local HH:MM.
- **Loose ends** from three sources: blocked agents over 10 minutes and unread results over 2 hours (from `hc get --json`'s `status_ms`, every 30 s), dead side-worker markers, and git repositories in live pane folders with uncommitted or unpushed work (every 120 s). Each new item posts a toast; blocked and unread items also post a macOS notification with only the agent name and minutes. The Dock badge shows the open count.

The panel reads `.logs/config.json` for threshold overrides and stores the notification keys it has already reported in `.logs/ledger.json`. The same file now also holds deferral items and the analysis queue; the deferral libraries are in place but the panel does not run them yet. `.logs/` is created 0700. The ledger is written only with `writeTextFile` and its last-read `expected` text, so a stale snapshot is refused rather than overwriting another copy's state.

### Install

```sh
ln -sfn "$HOME/Documents/Projects/herdr/mod/herdr-status" \
  "$HOME/.config/herdr-app/mods/herdr-status"
herdr-app check "$HOME/.config/herdr-app/mods/herdr-status"
```

Herdr hot-reloads the mod. `mod/herdr-status/mod.json` is `{"place":"none"}`, so the panel appears only where a layout places it.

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
| `mod/herdr-status/main.js` | The view, refresh timers, notifications and badge. |
| `mod/herdr-status/mod.json` | Placement (`none`: layout-owned only). |
| `mod/herdr-status/lib/budgets.js`, `workers.js`, `loose.js` | Budget, worker and loose-end logic, with unit tests. |
| `mod/herdr-status/lib/deferrals.js` | Phrase pre-filter, local-model prompt, output parsing and redaction. |
| `mod/herdr-status/lib/ledger.js` | Deferral identities, merge, Done/Snooze/Undo and due selection. |
| `mod/herdr-status/lib/pipeline.js` | Turn transitions, persisted analysis queue, lock staleness and Send guard. |
| `mod/herdr-status/lib/store.js` | Tolerant persistence for the notified set, deferral items and queue. |
| `<repo>/.logs/ledger.json` | Notification keys, deferral items and the pending analysis queue. |
| `<repo>/.logs/config.json` | Optional threshold overrides. |

Thresholds default to `amberBelow: 25`, `redBelow: 10`, `staleMs: 900000`, `blockedMs: 600000`, `unreadMs: 7200000` and `minTurnMs: 300000` (the deferral pipeline's minimum observed working turn). Override any of them in `<repo>/.logs/config.json`, for example `{"blockedMs": 300000}`. Bad or non-numeric values are ignored.

## Development

- `npm test` runs the unit tests (`node --test test/`).
- `npm run lint` runs ESLint. The pre-commit hook (`.githooks/pre-commit`) runs it.
- `spikes/` holds throwaway experiments. It is gitignored. See `HISTORY.md` for their findings.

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
