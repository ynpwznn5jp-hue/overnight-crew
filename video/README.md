# Night Shift demo video

`night-shift-demo.mp4` (1920x1080, H.264, 30 fps, 2:50) is built only from real artifacts. It is not a screen recording.

```sh
node scripts/build_demo_video.js              # extract data, capture frames in headless Chrome, stitch with ffmpeg, check duration
node scripts/build_demo_video.js --no-extract # reuse the committed video/data.json (no runs/ needed)
```

How it works:

1. `scripts/demo_extract.js` reads `runs/2026-12-19/run2-6h/orchestrator.jsonl` (run 2), `runs/2026-12-19/final-6h/orchestrator.jsonl` (run 1), `reports/manual-cycle.md`, `reports/hand-edits.md`, `PROVENANCE.md`, the doc comments in `crew/*.js`, `checkpoints/report-*.md` and `git show 6d74e8d`. It counts every number and writes `video/data.json`. `runs/` is not committed, so `data.json` is committed instead.
2. `video/replay.html` is a pure function of time, `renderAt(seconds)`. It only reads `data.json`. Open it through a local server (`python3 -m http.server`, then `/video/replay.html`) to watch it autoplay.
3. `scripts/build_demo_video.js` drives headless Chrome over the DevTools protocol (no npm dependencies), captures one PNG per 0.1 s, and runs ffmpeg. It then checks the duration is 180 s or less with ffprobe, or with `ffmpeg -i` if ffprobe is missing.

Env overrides: `CHROME`, `FFMPEG`, `FFPROBE`, `FPS`. Needs Node 22+.
