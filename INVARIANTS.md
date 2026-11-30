# Invariants — herdr

> System contract. The harvest tool reads `area:` globs to map HISTORY bug entries
> to invariants. Per-project convention (commit prefix, invariant refs) is declared
> in this project's CLAUDE.md/README, not globally.
>
> Optional per-invariant field: `always_active: true` — keeps this invariant's freeze
> gate active even while the project's `ledger.yaml` has `maturity.status: pre-mvp`
> (which otherwise suppresses freezing project-wide). Reserve for invariants too
> costly to ever relax, e.g. secret handling. Omit for everything else — default `false`.

## Standing invariants (seeded on every charter)
Kept by default; adapt `area:`/`gate_test` to this project. Drop a standing invariant only for a
project with no user-facing surface (pure library or headless daemon), and say so in the plan if you do.

### INV-1 — No silent blocking waits: user-facing blocking ops surface live progress
area: ["<globs for code that performs perceptible blocking ops: network / subprocess / browser / IO>"]
gate_test: tests/path/test_progress_visibility.py
threshold: 3
rationale: A blocking op (network, subprocess, browser, long compute, stall-prone IO) that gives the
  user no live feedback reads as a hang. Immediate bounded checks may be grouped under one update;
  a supposedly short check that stalls is surfaced when it stalls. Worker/library code emits status
  through a surface-agnostic channel; the entry point forwards it to its surface (CLI to stderr,
  TUI to status, web to a spinner). See AGENTS.md "Progress Visibility (No Silent Waits)".

## Project-specific invariants

### INV-2 — <one-line statement of the invariant>
area: ["path/glob/**/*.py"]
gate_test: tests/path/test_invariant.py
threshold: 3
rationale: <why this exists; what failure it prevents>
