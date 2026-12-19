# overnight-crew

Night Shift 2026: a checkpointed Omega maintenance crew built with Tirion.

## Provenance

Tirion Build sessions (provider `claude_code`, model `claude-sonnet-5-5`) authored the crew modules under `crew/`: `triage.js`, `planner.js`, `fixer.js`, `reviewer.js`, `reporter.js`, and `orchestrator.js`. Their redacted real Tirion session exports are in `tirion-sessions/`. The `test/` files were also generated in those sessions. Subsequent manual corrections are documented in git history and the session exports; never represent a manual correction as Tirion-authored.

## Safety boundary

The crew reads only explicit copies under `scratch/`, made with `scripts/setup_scratch.sh`. It never changes the source repos. Fixes are limited to exact same-major dependency bumps and README path corrections, gated by passing before/after tests and a local-Ollama reviewer. It does not install dependencies or publish changes. The reviewer can revert tracked scratch-copy changes. Real source repo files and user data must never be committed to this repository.

## Setup and run

Requirements: Node.js 22+, npm, `@future-agi/omega-core` dependencies installed (`npm ci`), and local Ollama at `127.0.0.1:11434` with `qwen2.5-coder:7b` pulled.

Create copies from each permitted source repo (omit any that are unavailable). The setup script installs locked npm dependencies inside the scratch copy when a package lock is present, then creates an isolated Git baseline limited to `README.md`, `package.json`, and `package-lock.json` for review/revert tracking:

```sh
bash scripts/setup_scratch.sh ~/Projects/spatialdeck spatialdeck
bash scripts/setup_scratch.sh ~/Projects/fix-my-site fix-my-site
bash scripts/setup_scratch.sh ~/Projects/print-shop print-shop
python3 scripts/pii_check.py scratch/spatialdeck scratch/fix-my-site scratch/print-shop
```

Run one real cycle:

```sh
node crew/orchestrator.js --repos spatialdeck,fix-my-site,print-shop --interval-min 25 --once
```

For a persistent overnight run, set `NIGHT_SHIFT_RUN_DIR=runs/<YYYY-MM-DD>` and use `caffeinate -dimsu node crew/orchestrator.js --repos study-line,fix-my-site,print-shop --interval-min 25`; timestamped JSONL events and the atomic resumable state file are then written together under that run folder (without it, they go to `checkpoints/`). Restart with the same repo list and run directory to resume an interrupted workflow. `scripts/pull_the_plug.sh` exercises kill/restart recovery. `npm test` runs the unit suite. Do not commit scratch copies, checkpoint state, in-progress logs, or `node_modules`.

## Current execution evidence

A successful multi-repository live run, kill/restart demonstration, SonarCloud pass, and final video are not claimed by this README. See `submission-checklist.md` and committed run artifacts for verified status before submission.
