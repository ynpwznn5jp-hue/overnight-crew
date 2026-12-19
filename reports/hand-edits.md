# Hand-edited files

| File | Change | Reason |
|---|---|---|
| `crew/orchestrator.js` | Unwrap Omega tool result `content` before stage execution. | The first real Omega run passed the wrapper envelope to planner; this fix preserves repo, triage data, and accumulated stage outputs. |
| `README.md` | Replaced the one-line placeholder with actual use/safety/provenance instructions. | Needed to explain build, scratch-only scope and truthful status. |
| `submission-checklist.md` | Drafted submission fields and current NO-GO gates. | Submission pack must clearly reflect incomplete evidence. |
| `scripts/pull_the_plug.sh` | Added scripted kill/restart helper. | Implementation only; has not been validated in a live in-flight recovery yet. |
