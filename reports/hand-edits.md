# Hand-edited files

| File | Change | Reason |
|---|---|---|
| `crew/orchestrator.js` | Unwrap Omega tool result `content` before stage execution. | The first real Omega run passed the wrapper envelope to planner; this fix preserves repo, triage data, and accumulated stage outputs. |
| `README.md` | Replaced the one-line placeholder with actual use/safety/provenance instructions. | Needed to explain build, scratch-only scope and truthful status. |
| `submission-checklist.md` | Drafted submission fields and current NO-GO gates. | Submission pack must clearly reflect incomplete evidence. |
| `scripts/pull_the_plug.sh` | Added scripted kill/restart helper. | Implementation only; has not been validated in a live in-flight recovery yet. |
| `scripts/plug_check.js` | `checkModelCallsOnce`: count reviewer requests in total (3) instead of per repo. | The Tirion version assumed reviewer prompts name the repo; they do not, so the check failed on a correct run. Found by running the harness. |
| `crew/fixer.js` | Snapshot the lockfile inside the `prepare` sub-step (`captureLockOriginal`) and fsync written files (`writeDurable`); removed the lock original from the `lock-sync` record. | Tirion recorded the lockfile original only after the sync, so a crash during the sync could not be rolled back. |
| `test/fixer-journal.test.js` | One assertion now reads the lockfile original from the `prepare` record. | Follows the `crew/fixer.js` change above. |
| `scripts/pull-the-plug.sh` | With `--real-model`, content checks (README text, commit count) are relaxed to "at most one Night Shift commit". | A real model picks its own plan, so the fixture's expected text is not guaranteed; resume checks stay strict. |
| `README.md` | Added the Crash safety section. | Task acceptance criterion. |
| `crew/orchestrator.js` | Reviewer commit handling: run `git diff --cached --quiet` after `git add`, commit only on exit 1, throw on any other non-zero exit, otherwise log `SCRATCH_COMMIT_SKIPPED`. Commit `6d74e8d`. | Run 1 failed in the reviewer on 32 of 48 repo-runs (`nothing added to commit`) when the reviewed files had no content change. **Written by the builder agent (Hermes), not by Tirion.** No Tirion session export contains it. |
| `crew/reviewer.js` | Git subprocess `PATH` pinned to `/usr/bin:/bin:/usr/sbin:/sbin` instead of inheriting `process.env.PATH`. Commit `6d74e8d`. | SonarQube Cloud security finding (executable search path from the environment). **Written by the builder agent, not by Tirion.** |
| `scripts/pii_check.py` | Resolve each path and refuse files outside the repository (exit 2). Commit `6d74e8d`. | SonarQube Cloud security finding (path handling). **Written by the builder agent, not by Tirion.** |
| `scripts/redact_sessions.py` | Same path check as `pii_check.py`; the replacement for temp paths is `[temporary path]`, not `/tmp`. Commit `6d74e8d`. | SonarQube Cloud security finding (hard-coded temp directory, path handling). **Written by the builder agent, not by Tirion.** |

Note on `6d74e8d` ("Fix reviewer commit handling and Sonar security findings", 2026-12-19 12:20 CST): the git author is the shared GitHub identity, so `git log` cannot tell the builder agent from a Tirion session. The attribution comes from the studio's task record (builder agent). The Tirion exports agree: every Dec 19 session export ended by 10:15 CST, before this commit, and none contains these edits; the two Dec 20 sessions that mention the new code (`crash-safe-orchestrator`, `crash-safe-harness-helpers`) only read it. The fix was made after the run 1 failures were found and before run 2 started on that commit.
