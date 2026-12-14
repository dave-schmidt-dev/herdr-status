# Changelog

Noteworthy changes to this project, curated for humans. Changelog format:
[Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/). Versioning:
[SemVer 2.0.0](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Removed

- Cursor Agent is no longer a supported provider: the Cursor budget-row window picking (`ac`/`ap` pools) and its pace handling are gone, so every provider uses its smallest window.

### Changed

- Loose ends now uses Gemma 4 12B through `llama-cli` instead of Nemotron 3 Nano 30B (MLX). It finds more real loose ends, invents fewer, runs in about 2 s, and needs about 11 GB instead of 29 GB. The prompt no longer pushes the model toward zero or one item.
- Budget dot colors follow spending pace instead of the amount left: amber when more than 5 points behind pace, red when more than 15 behind or empty.
- Budget percentages show as a bare number (`42%`) without the word "left", and reset dates use short numeric month/day (`12/1`).
- Clicking a Loose ends row also brings that session up in the main work area, switching to its space and tab; the separate Open buttons are gone.
- Every Loose ends row now collapses to one line; clicking it expands a plain-English explanation and its actions (one row at a time).
- Deferral and git rows offer a one-click nudge to ask an idle or finished agent to fix or commit and push, replacing the two-step Send/Confirm flow.
- Deferral loose ends are grouped under each agent's space name with plain-English labels instead of raw slugs and repeated addresses.
- A new deferral analysis replaces that agent's earlier open loose ends, and open items from exited agents are hidden and pruned.

### Fixed

- Loose ends no longer appear for things an agent simply didn't mention (for example "tests not mentioned" on a planning turn), or when the local model lists one item for every category.
- Nudging an agent no longer refuses every finished-but-unviewed agent (`done` state).

## [0.4.0] - 2026-11-30

### Added

- Dead side-worker markers hide themselves once their clone folder is gone or
  they are more than a day old. Newer ones get a Clear button, since they have
  no terminal to open.
- Hover text on cut-off rows, and screen-reader labels on every button and
  clickable row.

### Changed

- Loose ends show the agent's space name instead of a terminal id, and
  "analyzing" moved from the section header to the note line.
- The "Out:" budget line puts reset times in parentheses; worker rows say
  "last seen" and only after a minute without a heartbeat.
- Git checks run in parallel; the ledger is made owner-only once at creation.
- Loose ends from an agent that has exited start with "Ended" and have no
  Send button. A Done row is struck through during its 10-second Undo window.

### Fixed

- The model lock is released only by the copy that holds it, and a hung
  transcript read times out after 60 seconds.
- Failed analyses are retried up to three times with backoff instead of lost.
- The ledger no longer grows without limit: git loose ends keep one key per
  repository, and old notification, dismissal and Done entries are pruned.
- A Done that fails to save no longer shows as Done; Undo disappears on time.
- Several failed agent checks report a count instead of only the last error.

## [0.3.0] - 2026-11-30

### Added

- MIT license, a pre-push hook (lint and tests), and public README sections.

### Changed

- Budgets moved to the bottom of the panel. Providers at 0% share one "Out:" line, grouped by reset time, soonest first.
- Loose-end rows are clickable: agent and deferral rows focus that agent's pane, and git rows focus a pane open in that repository. Dead side-worker markers stay plain text.
- Loose ends follow live agent status: a row disappears as soon as its agent starts working again (deferral rows return when it goes idle), and a git row hides while an agent works in that repository.
- Providers with unknown usage are hidden and reappear when Gradus reports them again.
- Budget resets show the time when they fall today and the date ("Dec 1") otherwise.
- `.logs/ledger.json` is set to 0600 after every write.
- The deferral run, Done/Undo/Snooze and Send moved from `main.js` into `deferral-actions.js`, with shared paths in `paths.js`. No behavior change.

## [0.2.0] - 2026-11-30

### Added

- The panel now runs the deferral pipeline: after a working turn of at least 5 minutes ends, it reads the screen once, pre-filters cheap deferral phrases, and runs the local Nemotron model under a single-flight lock with `HF_HUB_OFFLINE=1`. Progress shows as "analyzing <address>…"; a missing cached model shows "model not cached".
- Deferral rows with Done (10-second Undo), Snooze 1 day, and a two-step Send confirmation that re-checks the live idle agent and then lets `hc send --if idle` refuse atomically. New due items post an in-app toast only and count toward the Dock badge.
- Deferral pipeline libraries: phrase pre-filter, local-model prompt and redacted output parsing, an identity-deduplicated ledger with Done/Snooze/Undo and due selection, and a single-flight analysis queue with a model-lock staleness check and a Send guard.
- The persisted store now carries deferral items and the pending analysis queue alongside the notified set.

### Changed

- Install by copy with `npm run install-mod`; a symlinked mod folder never hot-reloads.

### Security

- Redaction now also removes a password written as prose ("password hunter2"), not only `password=`.

## [0.1.0] - 2026-11-30

### Added

- Docked `herdr-status` panel for Herdr Desktop. It shows running side-worker runs, Gradus provider budgets, and loose ends (blocked or unread agents, dead side-worker markers, and uncommitted or unpushed git work in live pane folders).
- Refresh timers independent of window visibility: workers every 15 s, agents every 30 s, budgets and git every 120 s.
- Notification once per new loose-end key, with a macOS notification carrying only the agent name and minutes for blocked and unread agents. The Dock badge shows the open count.
- Persisted notification ledger at `<repo>/.logs/ledger.json`, written with `writeTextFile`'s stale-write check, and a 0700 `.logs/` folder.
- Threshold overrides from `<repo>/.logs/config.json`.
- Install and layout-block instructions in the README.
