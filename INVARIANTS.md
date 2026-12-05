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

### INV-1 — Long-running work shows progress in the panel
area: ["mod/herdr-status/**"]
gate_test: test/pipeline.test.js
threshold: 3
rationale: The local model analysis can run for up to 180 seconds. A panel that
  silently waits reads as a hang. While a job runs, the Loose ends section shows
  "analyzing <address>…"; a failed read or model run leaves an error line (for
  example "model not cached") instead of failing silently. See AGENTS.md
  "Progress Visibility (No Silent Waits)".

## Project-specific invariants

### INV-2 — Deferral analysis stays local and stores only redacted text
area: ["mod/herdr-status/**"]
gate_test: test/deferrals.test.js; test/deferrals-model.test.js
threshold: 3
rationale: Deferral analysis runs `llama-completion` (`--offline` on a local
  GGUF shard via `-m`, never `-hf`, and no local HTTP server), so screen text
  never leaves the machine and the model can never trigger a download or require
  new network permissions. Stored `what` is redacted and capped at 80
  characters; screen text and raw model stdout are never persisted or logged.
  `.logs` is created 0700. This prevents a secret-shaped value on an agent's
  screen from reaching the ledger.
