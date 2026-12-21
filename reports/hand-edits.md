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
