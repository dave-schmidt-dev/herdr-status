# herdr

Local customizations for Herdr Desktop on this Mac: the Mistral Vibe launcher setup and the `herdr-status` panel. The panel is in development. It shows running side-worker runs, provider allowances from Gradus, and loose ends: blocked or unread agents, unpushed or uncommitted git work, and deferrals in agent output.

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
