# Submission checklist: Night Shift v2 (updated 2026-12-20)

Form answers: `SUBMISSION.md`. Deadline: Dec 23 2026, 12:29 CST.

| Item | Status | Evidence |
|---|---|---|
| Repository | DONE | https://github.com/ynpwznn5jp-hue/overnight-crew |
| Crew modules built in Tirion | DONE | `tirion-sessions/`, `PROVENANCE.md`; hand edits in `reports/hand-edits.md` |
| Unattended run of 6 h or more | DONE | `runs/2026-12-19/` (14h11m span, 18 cycles); `reports/morning-report.md` |
| Pull-the-plug (kill -9) resume | DONE | `logs/pull-the-plug.log`, `media/pull_the_plug.cast` (3/3 runs, 52 PASS, 0 FAIL) |
| Tests | DONE | `npm run test`: 70/70 |
| PII check | DONE | `scripts/pii_check.py`: 0 hits |
| Demo video, 3 min or less | DONE | `video/night-shift-demo.mp4` (2:59); unlisted at https://youtu.be/b6bSJRbHwYQ |
| Push to main | OPEN | CEO merges `feat/crash-safe-checkpointing` and pushes (attended turn) |
| Sonar quality gate on the new main | OPEN | recheck after the push (it read OK for 6d74e8d) |
| Social posts (bonus) | OPTIONAL | drafts in `SUBMISSION.md` section 14; Chris decides |
| Form submitted | OPEN | CEO, through Chris's Chrome |

Honest limits are stated in `SUBMISSION.md`. Run 2 committed 0 fixes. One planner call hung for 6h34m. The fix-applied-once check was exercised only with the deterministic stand-in model.

Feedback answers (kept from the earlier draft):
- What did you build? A checkpointed Omega workflow for package/README triage, local LLM planning/review, safe reversible fixes, and a factual morning report over isolated copies of three studio repositories.
- What was the hardest part? Verifying that real workflow state and repository scope survive checkpoint/resume, and proving that all actions stay inside scratch copies.
- What would you improve? Add model-provider-independent workflow contract tests and a signed provenance bundle linking each run log to its source repo commit and model-call telemetry.
