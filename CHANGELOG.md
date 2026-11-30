# Changelog

Noteworthy changes to this project, curated for humans. Changelog format:
[Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/). Versioning:
[SemVer 2.0.0](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Deferral pipeline libraries: phrase pre-filter, local-model prompt and redacted output parsing, an identity-deduplicated ledger with Done/Snooze/Undo and due selection, and a single-flight analysis queue with a model-lock staleness check and a Send guard. The panel does not run the pipeline yet.
- The persisted store now carries deferral items and the pending analysis queue alongside the notified set.

## [0.1.0] - 2026-11-30

### Added

- Docked `herdr-status` panel for Herdr Desktop. It shows running side-worker runs, Gradus provider budgets, and loose ends (blocked or unread agents, dead side-worker markers, and uncommitted or unpushed git work in live pane folders).
- Refresh timers independent of window visibility: workers every 15 s, agents every 30 s, budgets and git every 120 s.
- Notification once per new loose-end key, with a macOS notification carrying only the agent name and minutes for blocked and unread agents. The Dock badge shows the open count.
- Persisted notification ledger at `<repo>/.logs/ledger.json`, written with `writeTextFile`'s stale-write check, and a 0700 `.logs/` folder.
- Threshold overrides from `<repo>/.logs/config.json`.
- Install and layout-block instructions in the README.
