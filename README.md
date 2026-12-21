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

For a persistent overnight run, set `NIGHT_SHIFT_RUN_DIR=runs/<YYYY-MM-DD>` and use `caffeinate -dimsu node crew/orchestrator.js --repos study-line,fix-my-site,print-shop --interval-min 25`; timestamped JSONL events and the atomic resumable state file are then written together under that run folder (without it, they go to `checkpoints/`). Restart with the same repo list and run directory to resume an interrupted workflow. `scripts/pull-the-plug.sh` exercises kill/restart recovery (see Crash safety). `npm test` runs the unit suite. Do not commit scratch copies, checkpoint state, in-progress logs, or `node_modules`.

## Crash safety

The crew survives `kill -9`, a power cut or a closed laptop lid without redoing finished work. State is saved at two levels, in one atomic file (`orchestrator-state.json`: temp file, fsync, rename, so a half-written state can never be read):

- Step boundaries (triage, planner, fixer, reviewer, reporter): the Omega `AgentWorkflowRunner` checkpoint. After a crash, `resume` re-enters only the step that was in flight.
- Sub-steps inside a long step: `crew/journal.js`. The planner model call (`llm-plan`), the reviewer verdict (`llm-verdict`), the scratch commit, and the fixer's `baseline-tests`, `prepare`, `write-files`, `lock-sync`, `after-tests` are each recorded the moment they finish. On resume they are replayed from the journal instead of being run again, so a model is not asked twice, a fix is not applied twice, and the original file bytes needed for rollback survive the crash.

Prove it yourself (about 20 seconds, no network, no model needed):

    scripts/pull-the-plug.sh                  # one run
    scripts/pull-the-plug.sh --runs 3 --log-out logs/pull-the-plug.log
    scripts/pull-the-plug.sh --real-model     # same, with the local Ollama model

The script builds a throwaway sandbox with three scratch repos, starts the real crew, waits (by watching the event log, not a sleep) until the fixer has written its fix to disk for the second repo but not verified it, runs `kill -9`, restarts the same command, and checks: it resumed at the same repo, step and sub-step; triage and planner were not redone; the journaled sub-steps were replayed rather than re-run; each model was called once per repo; the fix landed exactly once; every repo finished and the checkpoint was cleared. It prints timestamped PASS/FAIL lines and exits non-zero on any FAIL. `scripts/fake_ollama.js` is a deterministic stand-in model used by default so the test is repeatable; `--real-model` uses the local Ollama and then checks the resume behaviour only, because a real model chooses its own plan. Two environment variables support testing: `NIGHT_SHIFT_SUBSTEP_PAUSE_MS` widens the window after each sub-step, and `NIGHT_SHIFT_OLLAMA_URL` points the crew at another loopback model server. The committed transcript is `logs/pull-the-plug.log` and the recording is `media/pull_the_plug.cast` (`asciinema play media/pull_the_plug.cast`). Resume logic is covered by `test/journal.test.js`, `test/fixer-journal.test.js`, `test/orchestrator-resume.test.js` and `test/plug-check.test.js`.

## Current execution evidence

A successful multi-repository live run, kill/restart demonstration, SonarCloud pass, and final video are not claimed by this README. See `submission-checklist.md` and committed run artifacts for verified status before submission.
