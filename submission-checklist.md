# Submission checklist — Night Shift v2

- Repository: https://github.com/ynpwznn5jp-hue/overnight-crew
- SonarCloud project: https://sonarcloud.io/project/overview?id=ynpwznn5jp-hue_overnight-crew
- Sonar quality gate: **Not yet passing/verified** (last API response: `{"projectStatus":{"status":"NONE","conditions":[],"periods":[]}}`; run analysis after pushing eligible commits).
- Tirion session exports: `tirion-sessions/` (real exported, redacted sessions; list exact module mapping in README).
- Six-hour run log: **Not yet produced**; intended final path `logs/six-hour-run.jsonl`.
- Pull-the-plug proof: **Not yet demonstrated against a successful live cycle**.
- Video (<= 3 min): **Not yet produced**; intended path `submission/night-shift-demo.mp4`; duration must be verified with `ffprobe`.
- Feedback form answers drafted:
  - What did you build? A checkpointed Omega workflow for package/README triage, local LLM planning/review, safe reversible fixes, and a factual morning report over isolated copies of three studio repositories.
  - What was the hardest part? Verifying that real workflow state and repository scope survive checkpoint/resume, and proving that all actions stay inside scratch copies.
  - What would you improve? Add model-provider-independent workflow contract tests and a signed provenance bundle linking each run log to its source repo commit and model-call telemetry.
- Submission readiness: **NO-GO** until successful live cycles, six-hour run, actual restart recovery, early push, passing Sonar gate JSON, and duration-verified video exist.
