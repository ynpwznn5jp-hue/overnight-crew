# Night Shift demo video

`night-shift-demo.mp4` (1920x1080, H.264, 30 fps, 2:55) is built only from real artifacts. It is not a screen recording.

```sh
node scripts/build_demo_video.js              # extract data, capture frames in headless Chrome, stitch with ffmpeg, check duration
node scripts/build_demo_video.js --no-extract # reuse the committed video/data.json (no runs/ needed)
```

How it works:

1. `scripts/demo_extract.js` reads `runs/2026-12-19/run2-6h/orchestrator.jsonl` (run 2), `runs/2026-12-19/final-6h/orchestrator.jsonl` (run 1), `reports/manual-cycle.md`, `reports/hand-edits.md`, `PROVENANCE.md`, the doc comments in `crew/*.js`, `checkpoints/report-*.md` and `git show 6d74e8d`. It counts every number and writes `video/data.json`. `data.json` is committed so the video can be rebuilt without re-reading `runs/`. The same script also reads `media/pull_the_plug.cast` and `logs/pull-the-plug.log` (pull-the-plug scene) and `tirion-sessions/crash-safe-journal.{json,log}` (Tirion scene: prompt head, tool timeline, the failed first test run, the one-line patch, the passing second run).
2. `video/replay.html` is a pure function of time, `renderAt(seconds)`. It only reads `data.json` and `video/assets/sonar-*`. Open it through a local server (`python3 -m http.server`, then `/video/replay.html`) to watch it autoplay.
3. `scripts/build_demo_video.js` first captures the Sonar scene: it fetches the quality gate and main-branch status from the public SonarQube Cloud API, screenshots `https://sonarcloud.io/summary/new_code?id=ynpwznn5jp-hue_overnight-crew` in headless Chrome (removing only the cookie banner, `#onetrust-consent-sdk`; the gate content is untouched) and saves both to `video/assets/` (committed, reused offline if the fetch fails; it refuses a page that does not show "Passed"). `--sonar-only` runs just this step. It then drives headless Chrome over the DevTools protocol (no npm dependencies), captures one PNG per 0.1 s, and runs ffmpeg. It then checks the duration is 180 s or less with ffprobe, or with `ffmpeg -i` if ffprobe is missing.

Scenes (175 s): title, problem, crew, Tirion session, first real cycle, run 1, run 2 replay, results, pull the plug, SonarQube Cloud, provenance, end.

Env overrides: `CHROME`, `FFMPEG`, `FFPROBE` (absolute paths only), `FPS`. Needs Node 22+. Binaries are not searched on `PATH`: the scripts try fixed absolute locations (`/opt/homebrew/bin`, `/usr/local/bin`, `/usr/bin`, the Chrome app bundle), so set the override if yours is elsewhere. Chrome's throwaway profiles go to `video/.tmp/` (gitignored), not the system temp directory.
