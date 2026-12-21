#!/usr/bin/env node
'use strict';
/**
 * Reproducible demo video build: real logs -> video/data.json -> headless Chrome frames -> ffmpeg mp4.
 *
 *   node scripts/build_demo_video.js            # extract (if runs/ exists), capture, stitch, verify
 *   node scripts/build_demo_video.js --no-extract   # reuse the committed video/data.json
 *
 * Needs: Node 22+ (global WebSocket/fetch), Google Chrome, ffmpeg. ffprobe is used for the duration check
 * when found (env FFPROBE, or PATH); otherwise the duration is read from `ffmpeg -i`.
 * Env overrides: CHROME, FFMPEG, FFPROBE, FPS (default 10).
 * Output: video/night-shift-demo.mp4 (H.264, 1920x1080, yuv420p, 30 fps). Frames go to video/frames/ (gitignored).
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync, execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const VIDEO = path.join(ROOT, 'video');
const FRAMES = path.join(VIDEO, 'frames');
const OUT = path.join(VIDEO, 'night-shift-demo.mp4');
const FPS = Number(process.env.FPS || 10);
const W = 1920; const H = 1080;
const MAX_SECONDS = 180;

function which(cands, args = ['-version']) {
  for (const c of cands.filter(Boolean)) {
    const r = spawnSync(c, args, { encoding: 'utf8' });
    if (!r.error && /version/i.test((r.stdout || '') + (r.stderr || ''))) return c;
  }
  return null;
}
const CHROME = process.env.CHROME || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'google-chrome', 'chromium']
  .find((c) => (c.includes('/') ? fs.existsSync(c) : spawnSync('which', [c]).status === 0));
const FFMPEG = which([process.env.FFMPEG, 'ffmpeg', '/Applications/Hermes Agent.app/Contents/Resources/agent-payload/tools/ffmpeg-9.0.1-darwin-arm64/ffmpeg']);
const FFPROBE = which([process.env.FFPROBE, 'ffprobe']);
if (!CHROME) throw new Error('Chrome not found (set CHROME=/path/to/chrome)');
if (!FFMPEG) throw new Error('ffmpeg not found (set FFMPEG=/path/to/ffmpeg)');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cdpSession(port) {
  let list;
  for (let i = 0; i < 100; i += 1) {
    try { list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); if (list.some((t) => t.type === 'page')) break; } catch { /* chrome still starting */ }
    await sleep(100);
  }
  const page = (list || []).find((t) => t.type === 'page');
  if (!page) throw new Error('Chrome DevTools endpoint never came up');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0; const pending = new Map();
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pending.has(d.id)) { const { res, rej } = pending.get(d.id); pending.delete(d.id); if (d.error) rej(new Error(JSON.stringify(d.error))); else res(d.result); }
  };
  const send = (method, params = {}) => new Promise((res, rej) => { id += 1; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
  return { send, close: () => ws.close() };
}

async function capture(previewTimes) {
  fs.rmSync(FRAMES, { recursive: true, force: true });
  fs.mkdirSync(FRAMES, { recursive: true });
  const port = 9400 + Math.floor(Math.random() * 300);
  const profile = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'ns-chrome-'));
  const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--allow-file-access-from-files',
    '--hide-scrollbars', '--force-device-scale-factor=1', '--no-first-run', `--window-size=${W},${H}`, 'about:blank'], { stdio: 'ignore' });
  try {
    const c = await cdpSession(port);
    await c.send('Page.enable'); await c.send('Runtime.enable');
    await c.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
    await c.send('Page.navigate', { url: `file://${path.join(VIDEO, 'replay.html')}?capture=1` });
    const ev = (expression) => c.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    await sleep(800);
    const tot = (await ev('window.ready')).result.value;
    const times = previewTimes || Array.from({ length: Math.floor(tot * FPS) }, (_, f) => f / FPS);
    const frames = times.length;
    console.log(`capturing ${frames} frames (${tot}s at ${FPS} fps)`);
    for (let f = 0; f < frames; f += 1) {
      const r = await ev(`(window.renderAt(${times[f].toFixed(4)}), 1)`);
      if (r.exceptionDetails) throw new Error(`renderAt failed at frame ${f}: ${JSON.stringify(r.exceptionDetails)}`);
      const shot = await c.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(FRAMES, `f${String(f).padStart(5, '0')}.png`), Buffer.from(shot.data, 'base64'));
      if (f % 200 === 0) console.log(`  frame ${f}/${frames}`);
    }
    c.close();
    return frames;
  } finally {
    chrome.kill('SIGKILL');
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

function stitch() {
  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-framerate', String(FPS), '-i', path.join(FRAMES, 'f%05d.png'),
    '-vf', `fps=30,scale=${W}:${H},format=yuv420p`, '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-movflags', '+faststart', '-an', OUT];
  const r = spawnSync(FFMPEG, args, { stdio: 'inherit' });
  if (r.status !== 0) throw new Error('ffmpeg failed');
}

function verify() {
  let dur; let desc;
  if (FFPROBE) {
    const j = JSON.parse(execFileSync(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration:stream=codec_name,width,height,pix_fmt,r_frame_rate', '-of', 'json', OUT], { encoding: 'utf8' }));
    dur = Number(j.format.duration); desc = JSON.stringify(j.streams[0]);
  } else {
    const r = spawnSync(FFMPEG, ['-hide_banner', '-i', OUT], { encoding: 'utf8' });
    const m = r.stderr.match(/Duration: (\d+):(\d+):([\d.]+)/);
    dur = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]); desc = (r.stderr.match(/Video: [^\n]+/) || [''])[0];
  }
  const size = fs.statSync(OUT).size;
  console.log(`VERIFY ${path.relative(ROOT, OUT)}: duration ${dur.toFixed(3)}s (limit ${MAX_SECONDS}s), ${(size / 1e6).toFixed(2)} MB, ${desc}`);
  if (!(dur > 0 && dur <= MAX_SECONDS)) throw new Error(`duration ${dur}s exceeds ${MAX_SECONDS}s`);
  if (size >= 100e6) console.log('NOTE: mp4 is >= 100 MB; do not commit it.');
}

(async () => {
  if (!process.argv.includes('--no-extract')) {
    if (fs.existsSync(path.join(ROOT, 'runs/2026-12-19/run2-6h/orchestrator.jsonl'))) execFileSync('node', [path.join(__dirname, 'demo_extract.js')], { stdio: 'inherit' });
    else console.log('runs/ not present: reusing committed video/data.json');
  }
  const pv = process.argv.find((a) => a.startsWith('--preview='));
  if (pv) { await capture(pv.slice(10).split(',').map(Number)); console.log(`preview frames in ${FRAMES}`); return; }
  const frames = await capture();
  stitch();
  verify();
  if (!process.argv.includes('--keep-frames')) fs.rmSync(FRAMES, { recursive: true, force: true });
  console.log(`done: ${frames} frames -> ${OUT}`);
})().catch((e) => { console.error(e); process.exit(1); });
