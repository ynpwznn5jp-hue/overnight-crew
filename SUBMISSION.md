# Night Shift 2026 submission answers: overnight-crew

Ready-to-paste answers for the WeMakeDevs Night Shift submission, in the order the form asks (project, team, description, tools, results, links, video, feedback). Every number below was counted from a file in this repo or from a public API call, and the source is named next to it. Where something is missing or weaker than the rules want, it is said plainly in "Known gaps" and marked `TODO(CEO)`.

The contest pages state no character limits for any field (checked 2026-12-20: `wemakedevs.org/hackathons/nightshift`, Rules tab, FAQ). The long answers are written so the short version comes first; cut from the bottom of each answer if the form enforces a limit.

Facts were last verified on 2026-12-20. Re-run the commands in "How to re-check" before submitting.

## 1. Project name

overnight-crew (Night Shift 2026)

## 2. One-liner

A checkpointed Omega crew of five agents that checks small repos for stale dependencies and README drift overnight, applies only provably safe fixes on scratch copies, and survives `kill -9` without redoing finished work. Built with Tirion.

## 3. Team

Solo. GitHub account: `ynpwznn5jp-hue`. `TODO(CEO)`: enter the registered name and email on the form from the private profile (kept out of this public file on purpose).

## 4. Description (short)

Small repos drift while nobody is watching: dependencies fall behind and README commands and paths stop matching the code. The crew runs every 25 minutes over three of our own repos. It works only on copies under `scratch/`, never on the originals.

Five agents run as steps of one Omega workflow, per repo:

1. triage: runs `npm outdated --json`, `pip list --outdated`, and checks every command and file path the README mentions.
2. planner: the local model `qwen2.5-coder:7b` (Ollama) ranks the findings and writes a fix plan.
3. fixer: applies only steps classified safe (exact same-major dependency bumps and README path fixes), running the repo's tests before and after, and rolls back if the after-tests fail.
4. reviewer: the local model reads the diff and test output and decides keep or revert.
5. reporter: writes a morning report with what changed, what was reverted, what needs a human, tests before and after, and LLM time and tokens.

State is checkpointed after every step and every sub-step, so a crash resumes mid-step.

Source: `README.md` (Safety boundary, Crash safety), `crew/*.js`.

## 5. How it works (long)

- Workflow: `crew/orchestrator.js` builds an Omega `AgentWorkflowRunner` workflow (package `@future-agi/omega-core`) with the five steps above, run once per repo per cycle, repeating every `--interval-min` minutes (25 in both unattended runs).
- Step-level checkpoint: the Omega checkpoint is saved atomically (temp file, fsync, rename) into `orchestrator-state.json`. After a crash, `resume` re-enters only the step that was in flight.
- Sub-step journal: `crew/journal.js` records finished sub-steps inside a long step (planner model call `llm-plan`; fixer `baseline-tests`, `prepare`, `write-files`, `lock-sync`, `after-tests`; reviewer `llm-verdict`, `scratch-commit`). On restart they are replayed from the journal, not run again, so a model is not asked twice and a fix is not applied twice. The fixer also records the original file bytes before writing, so a rollback still works after a crash.
- Safety boundary: reads and writes only `scratch/<name>` copies that carry a `.night-shift-scratch-copy` marker. It does not install dependencies or publish anything. The reviewer can revert changes inside the scratch copy.
- Logs: one JSON event per line (`REPO_START`, `STEP_START`, `LLM_CALL` with model and token counts and latency, `SUBSTEP_*`, `REPO_RESUME`, `SCRATCH_COMMIT`, `CYCLE_DONE`, ...).
- Models: all agent LLM calls go to local Ollama at `127.0.0.1:11434`, model `qwen2.5-coder:7b`. No cloud model is called by the crew at runtime.

## 6. AI tools used, and how

Tirion (the main build tool): every module under `crew/` and the crash-safety scripts and tests were generated in headless Tirion Build sessions, started with `TIRION_BUILD_PROVIDER_PROFILE=claude_code`. The Tirion model for all of these was `claude-sonnet-5-5`. Tirion was run from the command line with a written prompt per module. The session exports (redacted of personal paths) are in `tirion-sessions/`, and `PROVENANCE.md` lists which session wrote which file.

- Dec 19 sessions: planner `sess_d5a89bc5251a3a49`, reporter `sess_e00978552098bf39`, reviewer `sess_ea5fa491210a2215`, fixer `sess_ff8d798bfe48128c`, triage `sess_132756cee043c46d`, and the three orchestrator sessions (`sess_599148f90da41207`, `sess_5d52a3c1e13ef18d`, `sess_133196cf4ee91d9f`).
- Dec 20 crash-safety sessions: journal `sess_11dbffd4577d8dd7`, fixer `sess_b338129f91e4ea0f`, harness helpers `sess_ffb37442c73786dd`, orchestrator wiring `sess_aa7774b3496b6ffa`, pull-the-plug script `sess_9675d8c598e97e53`. `tirion sessions list` shows all five as `completed`, each 11 to 18 minutes.
- Two sessions ended as `failed`: `triage` (`sess_132756cee043c46d`) and the first `orchestrator` session (`sess_599148f90da41207`). They wrote files before ending. The orchestrator was completed by the two later orchestrator sessions. The triage failure is recorded in `PROVENANCE.md`.
- 67 tool calls are recorded across the 8 sessions for which `PROVENANCE.md` has a count. The five Dec 20 sessions have no count there (the table shows `?`).

Other tools, as the rules ask to list them:

- Omega (`@future-agi/omega-core`): the workflow runtime and checkpointing.
- Ollama with `qwen2.5-coder:7b`: the planner and reviewer models at runtime.
- SonarQube Cloud: code analysis and quality gate (section 9).
- Node.js 22 with `node --test`: the test suite. Python 3: `scripts/pii_check.py`, `scripts/redact_sessions.py`, `scripts/provenance.py`. ffmpeg and headless Chrome: build the demo video.
- Other AI agents in the studio's workflow (not Tirion) did part of the surrounding work: monitoring the unattended runs, the morning report, the demo video build and this file. The project is AI-assisted throughout.

## 7. Provenance: what Tirion wrote and what was hand-edited

Tirion wrote the crew modules and the crash-safety scripts and tests (`PROVENANCE.md`). Edits made outside Tirion are listed in `reports/hand-edits.md`. Examples:

- `crew/orchestrator.js`: unwrap the Omega tool-result envelope before running a stage. The first real cycle failed at the planner without it (`reports/manual-cycle.md`).
- `crew/fixer.js`: snapshot the lockfile in the `prepare` sub-step and fsync written files. The Tirion version recorded the lockfile original only after the sync, so a crash during the sync could not be rolled back.
- `scripts/plug_check.js`: one check counted model calls per repo, but reviewer prompts do not name the repo. Found by running the harness.

Commit `6d74e8d` ("Fix reviewer commit handling and Sonar security findings", 2026-12-19 12:20 CST) is listed in `reports/hand-edits.md`. It changed `crew/orchestrator.js`, `crew/reviewer.js`, `scripts/pii_check.py` and `scripts/redact_sessions.py`. It was written by the builder agent, not by Tirion; no session export in `tirion-sessions/` contains it, and the git author is the shared GitHub identity, so git alone cannot show that.

An earlier first prototype (a fixed-script demo, no model calls) was rejected internally on 2026-12-19 as not meeting the rules and was replaced. It is not in the submitted history (`archive-v1/` is gitignored) and none of its output is used here. Source: `projects/hackathons/STATUS.md` (internal), `.gitignore`.

## 8. Results from the unattended run (6 hours)

Two unattended runs were done on 2026-12-19 and 2026-12-20, both with `caffeinate -dimsu node crew/orchestrator.js --repos study-line,fix-my-site,print-shop --interval-min 25`. The three repos are our own: study-line, fix-my-site, print-shop. Source for every number: `reports/morning-report.md`, which was counted from the run logs. The numbers marked (recount) were re-counted for this file from `orchestrator.jsonl` on 2026-12-20.

### Run 2 (main run, code at commit `6d74e8d`)

- Log: `runs/2026-12-19/run2-6h/orchestrator.jsonl` (identical event lines also in `nohup.out`): 1530 events, 0 unparseable lines.
- First event 2026-12-19 18:02:02.686 CST, last event 2026-12-20 08:13:00.797 CST. Logged span 14h 10m 58s.
- 15 cycles ran back to back from 18:02:02 to the end of cycle 15 at 00:19:53 CST: 6h 17m 51s of continuous work (recount). That alone is more than 6 hours.
- Cycle 16 then stalled: the study-line planner call began at 00:44:54 CST, nothing was logged for 6h 34m, and it failed with `read ETIMEDOUT` at 07:18:58 CST. The cause is not determined from the logs. Cycles 16 to 18 then finished (cycle 18 at 08:13:00 CST). Total: 18 cycles, 54 repo-runs, 53 succeeded, 1 failed.
- Per repo: fix-my-site 18/18, print-shop 18/18, study-line 17/18. An earlier "17/19" figure was a double count of one failure and is corrected in the morning report.
- 88 `LLM_CALL` events, all `qwen2.5-coder:7b`: 163,839 prompt tokens and 39,887 generated tokens, 1482 s total latency (recount). Planner calls: fix-my-site 18 (avg 6458 ms), print-shop 18 (avg 39490 ms), study-line 17 (avg 33375 ms). Reviewer calls: print-shop 18, study-line 17, fix-my-site 0 (nothing to review).
- Restarts: none. One process (PID 57039), no `REPO_RESUME` event in the log. The operator stopped the run at about 08:40 CST. That stop is not in the logs.

### What the run did not do (said plainly)

- Run 2 committed no fixes: 0 `SCRATCH_COMMIT` events. 35 reviews ended in `SCRATCH_COMMIT_SKIPPED` ("reviewed files have no staged content changes"). The logs do not say why the fixer's changes matched the baseline.
- "Succeeded" means the five steps finished without error, not that a change landed.
- The cycle-18 reports show attempted changes (study-line: `@types/node`, `typescript`, `ws`, lockfile sync; print-shop: README commands). One needs a human check: `@types/node` 22 to 26 is a cross-major gap, and the README's safety boundary says same-major only. The report does not show which version was written.
- Run 2 ran the code at `6d74e8d`, before the crash-safety work. It had step-level Omega checkpoints but not the sub-step journal, and Omega logged "no durable tool journal is configured".

### Run 1 (the debugging story, code at commit `b5100a5`)

- `runs/2026-12-19/final-6h/`: 2026-12-19 11:03:42 to 17:42:53 CST, 6h 39m 11s, 16 cycles, 1152 events.
- fix-my-site 16/16 succeeded. study-line 0/16 and print-shop 0/16 failed in the reviewer: a `git commit` with nothing staged exited non-zero. That is 32 failures (`nothing added to commit`).
- The fix (`6d74e8d`) landed about an hour in, but the running process kept the old code, so the run was stopped at 6h 39m and run 2 was started on the fixed code.

## 9. SonarQube Cloud

- Project: https://sonarcloud.io/project/overview?id=ynpwznn5jp-hue_overnight-crew (HTTP 200, 2026-12-20).
- Quality gate on `main`: `OK` (API `https://sonarcloud.io/api/qualitygates/project_status?projectKey=ynpwznn5jp-hue_overnight-crew`, 2026-12-20 18:46 CST). Conditions: new reliability rating 1, new security rating 1, new maintainability rating 1, new duplicated lines 0.0 (limit 3), security hotspots reviewed 100.0.
- Analysed: `main` at `6d74e8dfb5fbf82652690797c4490d4ba0bc352c`, 2026-12-19T18:22:43+0000, automatic analysis.
- Measures: bugs 0, vulnerabilities 0, security hotspots 0, code smells 21 (open, for example `shell:S7688` in `scripts/setup_scratch.sh`), duplicated lines 0.0%, all three ratings 1.0, 1571 lines of code.
- Sonar finding fixed: commit `6d74e8d` fixed security findings that Sonar reported in `crew/orchestrator.js`, `crew/reviewer.js`, `scripts/pii_check.py` and `scripts/redact_sessions.py`. That fix was made by the builder agent, not in a Tirion session (section 7).
- The gate was not changed or weakened by us. We did not edit it. `TODO(CEO)`: confirm in the Sonar UI that the project's gate is the event's gate.
- Shown in the demo video (scene 9): a real headless-Chrome screenshot of `https://sonarcloud.io/summary/new_code?id=ynpwznn5jp-hue_overnight-crew` (gate "Passed") and the gate JSON, saved in `video/assets/` on 2026-12-20. Only the cookie banner was hidden.
- Not yet analysed: the local commits after `6d74e8d` (morning report, demo video, crash safety) are not pushed. Re-check the gate after the push (section 12).

## 10. Pull-the-plug test

- Command: `scripts/pull-the-plug.sh --runs 3 --log-out logs/pull-the-plug.log` (about 20 seconds per run, no network, no model needed).
- What it does: builds a sandbox with 3 fixture repos (alpha, bravo, charlie), starts the real crew (`crew/orchestrator.js`), waits (by watching the event log) until the fixer for bravo has written its fix to disk but not yet verified it, runs `kill -9`, restarts the same command, then checks the logs and state.
- Committed transcript `logs/pull-the-plug.log` (18:42 to 18:43 CST, 2026-12-20): `RESULT: 3/3 runs PASS`. In each run the crew was killed with SIGKILL (exit status 137) and the restart finished with exit status 0. Checks that passed: resumed at bravo / fixer / write-files; triage and planner not redone; sub-steps `baseline-tests`, `prepare`, `write-files` replayed, not re-run; each repo started once; one model call per repo; bravo's README fixed exactly once; exactly one Night Shift commit in bravo's history; morning reports exist.
- Recording: `media/pull_the_plug.cast` (asciinema, `asciinema play media/pull_the_plug.cast`).
- Tests for the resume logic: `test/journal.test.js`, `test/fixer-journal.test.js`, `test/orchestrator-resume.test.js`, `test/plug-check.test.js`. `npm test`: 70 tests, 70 pass, 0 fail (2026-12-20).
- Limits: the test uses fixture repos and a deterministic stand-in model server (`scripts/fake_ollama.js`), so it is repeatable. It does not kill the real three repos mid-run. `--real-model` runs the same kill against the local Ollama model, but the committed log does not include such a run. No real resume happened in either unattended run (0 `REPO_RESUME` events in both logs).
- Judges can run it themselves with the command above. It needs Node 22+, Python 3 and `npm ci`. `TODO(CEO)`: run it once on the pushed `main` as a final check.

## 11. Demo video

- File: `video/night-shift-demo.mp4`. 2:55 (00:02:55.00), H.264, 1920x1080, 30 fps, 14,346,412 bytes (`ffmpeg -i`, 2026-12-20).
- What it is: a replay rendered by headless Chrome from `video/replay.html` and `video/data.json`, which were extracted from the real run logs, then encoded with ffmpeg. It is not a screen recording, and its first caption says: "Replayed from real run logs, a recorded cast and a Tirion session export, rendered by script. Only the Sonar scene is a real screenshot (public page). This is not a screen recording." Rebuild: `node scripts/build_demo_video.js` (`video/README.md`).
- Scenes (from `video/replay.html`, 175 s): title, problem, the crew, a Tirion session, the first real cycle that failed, run 1 and the reviewer bug, run 2 replay, results, the pull-the-plug test, SonarQube Cloud, provenance, end.
- Tirion scene (22 s): session `crash-safe-journal` (`tirion-sessions/crash-safe-journal.json`) replayed from its export: prompt head, tool timeline, the generated `crew/journal.js`, a first test run with 21 of 22 passing, a one-line patch, then 22 of 22. It is a replay of the export, not a live session.
- Pull-the-plug scene (32 s): `media/pull_the_plug.cast` on the left (kill -9 at 17.1 s on the cast clock, restart with the same command, `RESULT: 1/1 runs PASS`), and on the right the journal events of the stricken step from run 1 of `logs/pull-the-plug.log`, showing `SUBSTEP_REPLAYED` for the finished sub-steps. The right pane is another run of the same test, not the cast's own run, and the video says so. Totals shown: `RESULT: 3/3 runs PASS`, 52 PASS lines, 0 FAIL.
- Hosted URL: `TODO(CEO)`: not uploaded anywhere yet. Needs Chris's account (YouTube or similar). Paste the public URL here and on the form.
- Rule 07: the video now shows Tirion (session replay plus the provenance table), the agents running (run 2 replay) and the pull-the-plug test. Remaining: no public URL yet (`TODO(CEO)`).

## 12. Links and paths

- Repository: https://github.com/ynpwznn5jp-hue/overnight-crew (public, HTTP 200, MIT license per the GitHub API, 2026-12-20). First commit `56aad2c` is dated 2026-12-18 22:54 CST, inside the hackathon window.
- Branch state: `origin/main` is at `6d74e8d`. Three commits exist only locally: `d2a8661` (morning report), `86fbad8` (demo video), `9c451fd` (crash-safe journal, pull-the-plug test), plus this file. `TODO(CEO)`: merge `feat/crash-safe-checkpointing` into `main` and push. Until then the public repo has no pull-the-plug script and no video.
- SonarQube Cloud: https://sonarcloud.io/project/overview?id=ynpwznn5jp-hue_overnight-crew
- Run logs: `runs/2026-12-19/run2-6h/` and `runs/2026-12-19/final-6h/` (`orchestrator.jsonl`, `nohup.out`, `orchestrator-state.json`), `runs/2026-12-19/RUN_INFO.md`. `runs/2026-12-19/` (776 KB, 20 files) is committed on `feat/crash-safe-checkpointing`; `scripts/redact_sessions.py` made 0 redactions and `scripts/pii_check.py` reports 0 hits on every file. It reaches GitHub when the branch is pushed (`TODO(CEO)`). Note: `RUN_INFO.md` is out of date on run 1's end time and outcome and does not describe run 2; the morning report has the corrected numbers.
- Morning report: `reports/morning-report.md` (also covers what went wrong).
- Tirion sessions: `tirion-sessions/`; provenance: `PROVENANCE.md`; hand edits: `reports/hand-edits.md`.
- Pull-the-plug: `scripts/pull-the-plug.sh`, `logs/pull-the-plug.log`, `media/pull_the_plug.cast`.
- Video: `video/night-shift-demo.mp4` (plus public URL, `TODO(CEO)`).
- X post: `TODO(CEO)` (draft in section 14). LinkedIn post: `TODO(CEO)` (draft in section 14).

## 13. Feedback-form answers (drafts)

- What did you build? A checkpointed Omega workflow of five agents (triage, planner, fixer, reviewer, reporter) that checks three of our own repos every 25 minutes for stale dependencies and README drift, makes only safe, tested, reversible fixes on scratch copies, and writes a morning report. It resumes after `kill -9` at the exact sub-step it died in. It ran for 14h 10m 58s logged (18 cycles) with a local `qwen2.5-coder:7b` model.
- What was the hardest part? Making an unattended run honest and recoverable. The first real cycle failed because Omega wraps tool results in an envelope the first draft did not unwrap. Run 1 then spent 6h 39m failing 32 repo-runs in the reviewer on a `git commit` with nothing staged. The fix landed an hour in, but the running process kept the old code. Run 2 also hung for 6h 34m on one model call with no timeout firing. Crash safety needed a second level of journaling inside a step, because the Omega checkpoint alone would have redone a half-finished fix.
- What would you improve? Find out why the 180 s planner timeout did not fire in run 2. Find out why the fixer's changes matched the baseline in all 35 reviews (so the crew landed 0 fixes). Enforce the same-major rule in code for `@types/node`. Log the operator stop in the run folder. Run the pull-the-plug test against the real repos, not only fixtures.
- Feedback on Tirion and Omega: Tirion with a local 7B model made 0 tool calls and wrote no code in our first try, so we used the `claude_code` provider, which needed the Claude CLI upgraded before it would work headless. Omega logged "no durable tool journal is configured", which is why we added our own sub-step journal. `TODO(CEO)`: add any other feedback you want to give.

## 14. Social posts (drafts for CEO review, not posted)

X (280 characters with the two links counted as 23 each):

> Built a 5-agent crew for @WeMakeDevs Night Shift. It checks 3 of my repos every 25 min, makes only safe, tested fixes on copies, and resumes after kill -9. 18 cycles, 14h logged. Honest report: 0 fixes landed and one call hung 6.5h. <repo URL> <video URL>

LinkedIn:

> For the WeMakeDevs Night Shift hackathon I built overnight-crew: five agents on an Omega workflow, written with Tirion, that check three of my own repos every 25 minutes for stale dependencies and README drift. They work only on scratch copies, run tests before and after every change, and write a morning report.
>
> What the logs show: 18 cycles, 54 repo-runs, 53 succeeded. 15 cycles ran back to back for 6h 17m. What they also show: the run landed 0 fixes, and one planner call hung for 6h 34m. I put both in the report. A kill -9 test resumes at the exact sub-step and finishes 3 out of 3 times on fixtures.
>
> Repo: <repo URL>

`TODO(CEO)`: Chris posts these himself (public, his identity), then pastes the post URLs into the form. Do not post before the repo is pushed and the video is public.

## 15. Known gaps (read before submitting)

1. **RESOLVED (2026-12-20): video vs rule 07.** Re-cut to 2:55 with a Tirion session scene, a pull-the-plug scene and a Sonar scene (section 11). Still open: upload and public URL (`TODO(CEO)`).
2. **RESOLVED (2026-12-20): `runs/`** is committed on the branch (rule 06). It is public only after the push (gap 3).
3. **`main` on GitHub is behind.** Crash safety, pull-the-plug, the video and the morning report are on `feat/crash-safe-checkpointing` only. After the push, check that the Sonar gate is still `OK` on the new `main`.
4. **Run 2 landed 0 fixes**, and 6.5 h of the logged span is a hung call. Both are in the morning report and in answers 8 and 13.
5. **The pull-the-plug test is on fixtures with a stand-in model**, and the 6 h runs did not include the sub-step journal.
6. **Demo video is a replay**, not a recording. It says so on the first slide.
7. **`@types/node` 22 to 26** may break the same-major rule; unverified.
8. **Team and identity fields** on the form need Chris's details (not in this file).
9. **`PROVENANCE.md` is stale** for the five Dec 20 sessions (outcome and tool calls show `?`) and marks their files "not tracked / scratch" although they are committed. `submission-checklist.md` is stale too (it still says the Sonar gate is not passing and the video is not produced).

## 16. Checklist: contest rule to artifact

Status: MET = verified this session. PARTIAL / OPEN = see the note.

| Rule or required item | Artifact | Status |
|---|---|---|
| 01 Solo or team up to 4 | Solo, GitHub `ynpwznn5jp-hue` | MET (name on form: TODO(CEO)) |
| 02 Code, agents and Sonar project created during the hackathon (Dec 17 12:01 AM IST to Dec 23 11:59 PM IST) | First commit `56aad2c` 2026-12-18 22:54 CST; runs on 2026-12-19 and 2026-12-20; Sonar project live 2026-12-18 23:45 (internal STATUS note) | MET |
| 03 Built with Tirion, agents run on Omega | `tirion-sessions/`, `PROVENANCE.md`; `crew/orchestrator.js` uses `@future-agi/omega-core` `AgentWorkflowRunner` | MET (hand edits listed in `reports/hand-edits.md`, including `6d74e8d`) |
| 04 Public repo, open-source license, README, no secrets | GitHub API: `private: false`, MIT; `LICENSE`; `README.md`; `pii_check.py`: 0 hits; regex scan for common key formats over all 17 commits: no match | MET |
| 05 Main passes the event's Sonar gate, gate not weakened | Sonar API: `OK` on `main` at `6d74e8d` | MET for `6d74e8d`; PARTIAL until the later commits are pushed and analysed |
| 06 Agents run unattended at least 6 h, with a log | `runs/2026-12-19/run2-6h/orchestrator.jsonl` (6h 17m 51s of continuous cycles, 14h 10m 58s logged); `final-6h/` (6h 39m 11s); `reports/morning-report.md` | MET: `runs/2026-12-19/` committed on the branch (on GitHub after the push) |
| 07 Demo video of 3 min or less showing Tirion, agents running and the pull-the-plug test | `video/night-shift-demo.mp4`, 2:55; scenes 3 (Tirion), 8 (pull the plug), 9 (Sonar) | MET on content; PARTIAL until it is uploaded (no public URL yet) |
| 07 Feedback form | Section 13 drafts | OPEN: submit on the form (`TODO(CEO)`) |
| 08 No employer code, data or secrets | Crew works only on three of our own repos (study-line, fix-my-site, print-shop); personal-data check `scripts/pii_check.py` | MET |
| 09 No faked logs, staged demos or recycled projects | Logs are the raw `orchestrator.jsonl`; morning report recounts them and corrects earlier wrong numbers; video says it is a replay; the rejected first prototype is not submitted | MET to the best of our checks; the video is a replay, not a recording |
| Pull-the-plug test | `scripts/pull-the-plug.sh`, `logs/pull-the-plug.log` (3/3 PASS), `media/pull_the_plug.cast`; unit tests 70/70 | MET on fixtures (on `feat/crash-safe-checkpointing`, not on GitHub `main` yet) |
| Morning report (bonus) | `reports/morning-report.md` | MET |
| Social posts (bonus) | Section 14 drafts | OPEN: Chris posts, then adds the URLs |

## 17. How to re-check

```sh
cd ~/Ventures/projects/night-shift/repo
npm test                                  # 70 tests, 70 pass
python3 scripts/pii_check.py              # pii_check: 0 hit(s)
scripts/pull-the-plug.sh --runs 3         # RESULT: 3/3 runs PASS
curl -s "https://sonarcloud.io/api/qualitygates/project_status?projectKey=ynpwznn5jp-hue_overnight-crew"   # "status":"OK"
curl -s -o /dev/null -w "%{http_code}\n" https://github.com/ynpwznn5jp-hue/overnight-crew               # 200
ffmpeg -i video/night-shift-demo.mp4 2>&1 | grep Duration                                                 # 00:02:55.00
python3 - <<'E'
import json
ev = [json.loads(l) for l in open('runs/2026-12-19/run2-6h/orchestrator.jsonl') if l.startswith('{')]
print(len(ev), sum(e['event'] == 'CYCLE_DONE' for e in ev), sum(e['event'] == 'LLM_CALL' for e in ev),
      sum(e['event'] == 'SCRATCH_COMMIT' for e in ev))   # 1530 18 88 0
E
```
