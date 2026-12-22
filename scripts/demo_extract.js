'use strict';
/**
 * Builds video/data.json, the ONLY input of video/replay.html, from real artifacts:
 *   runs/2026-12-19/run2-6h/orchestrator.jsonl   (run 2 event log, replayed line by line)
 *   runs/2026-12-19/final-6h/orchestrator.jsonl  (run 1 event log)
 *   reports/manual-cycle.md, reports/hand-edits.md, PROVENANCE.md, package.json
 *   crew/*.js doc comments, checkpoints/report-*.md (cycle-18 reporter output), git log
 *   media/pull_the_plug.cast, logs/pull-the-plug.log  (pull-the-plug scene; committed, no runs/ needed)
 *   tirion-sessions/crash-safe-journal.{json,log}     (Tirion session scene; committed, no runs/ needed)
 * Every number is counted here from those files. Nothing is typed in by hand.
 *
 *   node scripts/demo_extract.js
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const RUN2 = 'runs/2026-12-19/run2-6h/orchestrator.jsonl';
const RUN1 = 'runs/2026-12-19/final-6h/orchestrator.jsonl';
// git is run from a fixed absolute path, never looked up through PATH.
const GIT = ['/usr/bin/git', '/opt/homebrew/bin/git', '/usr/local/bin/git'].find((p) => fs.existsSync(p));

function events(rel) {
  const out = [];
  let bad = 0;
  read(rel).split('\n').forEach((raw) => {
    if (!raw.trim()) return;
    try {
      const e = JSON.parse(raw);
      out.push({ t: Date.parse(e.ts), ev: e.event, repo: e.repo || null, raw, e });
    } catch { bad += 1; }
  });
  if (bad) throw new Error(`${rel}: ${bad} unparseable lines`);
  return out;
}

function runStats(evs) {
  const perRepo = {};
  const bump = (repo) => (perRepo[repo] = perRepo[repo] || { succeeded: 0, failed: 0, llmCalls: 0 });
  let cycles = 0; let commits = 0; let skipped = 0; let llm = 0; let reviewerFails = 0;
  let maxGap = { ms: 0, from: 0, to: 0, fromIdx: 0 };
  evs.forEach((x, i) => {
    if (x.ev === 'CYCLE_DONE') cycles += 1;
    if (x.ev === 'SCRATCH_COMMIT') commits += 1;
    if (x.ev === 'SCRATCH_COMMIT_SKIPPED') skipped += 1;
    if (x.ev === 'LLM_CALL') { llm += 1; bump(x.repo).llmCalls += 1; }
    if (x.ev === 'REPO_DONE') bump(x.repo)[x.e.status === 'succeeded' ? 'succeeded' : 'failed'] += 1;
    if (x.ev === 'REPO_FAILED' && (x.e.failedSteps || []).some((s) => s.nodeId === 'night_shift_reviewer')) reviewerFails += 1;
    if (i > 0 && x.t - evs[i - 1].t > maxGap.ms) maxGap = { ms: x.t - evs[i - 1].t, from: evs[i - 1].t, to: x.t, fromIdx: i - 1 };
  });
  return { cycles, commits, skipped, llm, reviewerFails, perRepo, maxGap, first: evs[0].t, last: evs[evs.length - 1].t, count: evs.length };
}

function mdTable(text, headerStart) {
  const lines = text.split('\n');
  const i = lines.findIndex((l) => l.startsWith(headerStart));
  if (i < 0) throw new Error(`table not found: ${headerStart}`);
  const rows = [];
  for (let j = i + 2; j < lines.length && lines[j].startsWith('|'); j += 1) {
    rows.push(lines[j].replace(/^\||\|$/g, '').split('|').map((c) => c.trim().replace(/`/g, '')));
  }
  return { header: lines[i].replace(/^\||\|$/g, '').split('|').map((c) => c.trim()), rows };
}

function crewDocs() {
  const picks = {
    triage: /Nothing is ever installed[^]*?documented arguments\./,
    planner: /turns triage findings into a prioritized, safe fix plan using a local Ollama model\./,
    fixer: /applies ONLY explicitly-safe plan steps to a scratch copy\./,
    reviewer: /asks local Ollama \(qwen2\.5-coder:7b\) whether to keep or revert a change made in a scratch copy\./,
    reporter: /renders one cycle's data as a markdown morning report\./,
    orchestrator: /Omega AgentWorkflowRunner workflow \(triage -> planner -> fixer -> reviewer -> reporter\) run per configured scratch repo, one cycle every N minutes\./,
  };
  return Object.entries(picks).map(([name, rx]) => {
    const src = read(`crew/${name}.js`);
    const doc = src.slice(src.indexOf('/**'), src.indexOf('*/')).split('\n').map((l) => l.replace(/^\s*\*? ?/, '')).join(' ').replace(/\s+/g, ' ');
    const m = doc.match(rx);
    if (!m) throw new Error(`doc comment pattern not found for crew/${name}.js`);
    return { name, file: `crew/${name}.js`, text: m[0] };
  });
}

function reportSection(file, title) {
  const t = read(file);
  const m = t.match(new RegExp(`## ${title}[^\\n]*\\n([^]*?)(?=\\n## |$)`));
  return m ? m[1].split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2)) : [];
}


const stripAnsi = (t) => t.replace(/\x1b\[[0-9;]*m/g, '');

// Pull-the-plug scene: the asciinema cast (left pane) and the event-journal excerpt printed by the test for run 1 (right pane).
function plugData() {
  const castLines = read('media/pull_the_plug.cast').split('\n').filter((l) => l.trim());
  const head = JSON.parse(castLines[0]);
  const cast = castLines.slice(1).map((l) => JSON.parse(l)).filter((x) => x[1] === 'o')
    .map(([t, , d]) => ({ t, text: stripAnsi(d).replace(/\r?\n$/, '').replace(/^\[\d\d:\d\d:\d\d\] /, '') }));
  const killAt = cast.find((x) => /^STEP kill -9/.test(x.text));
  if (!killAt) throw new Error('media/pull_the_plug.cast: no "STEP kill -9" line');
  const log = read('logs/pull-the-plug.log').split('\n').filter((l) => l.trim());
  const r1 = log.findIndex((l) => /INFO run 1 of 3/.test(l));
  const r2 = log.findIndex((l) => /INFO run 2 of 3/.test(l));
  if (r1 < 0 || r2 < 0) throw new Error('logs/pull-the-plug.log: run markers not found');
  const excerpt = log.slice(r1, r2).map((l) => l.match(/INFO excerpt \d{4}-\d\d-\d\dT(\S+) (.*)$/)).filter(Boolean).map((m) => `${m[1]} ${m[2]}`)
    .filter((l) => /repo=bravo/.test(l));
  const first = excerpt.findIndex((l) => /STEP_START repo=bravo step=fixer/.test(l));
  const lastWriteDone = excerpt.findIndex((l) => /SUBSTEP_DONE repo=bravo step=fixer sub=write-files/.test(l));
  const resume = excerpt.findIndex((l) => /REPO_RESUME/.test(l));
  if (first < 0 || lastWriteDone < 0 || resume !== lastWriteDone + 1) throw new Error('log excerpt layout changed; update demo_extract.plugData');
  const result = log.filter((l) => /RESULT:/.test(l)).pop().replace(/^\[\d\d:\d\d:\d\d\] PASS /, '');
  const killLine = log.slice(r1, r2).find((l) => /SIGKILL/.test(l)).replace(/^\[\d\d:\d\d:\d\d\] PASS /, '');
  return {
    title: head.title, castSeconds: cast[cast.length - 1].t, cast, killT: killAt.t,
    excerpt: { runLabel: 'run 1 of 3', lines: excerpt.slice(first), killIdx: lastWriteDone - first + 1, killLine },
    totals: { runs: log.filter((l) => /INFO run \d of 3/.test(l)).length, pass: log.filter((l) => /\] PASS /.test(l)).length, fail: log.filter((l) => /\] FAIL /.test(l)).length, result },
  };
}

// Tirion scene: one real session (crash-safe-journal, generated crew/journal.js) read from the session export.
function tirionData() {
  const d = JSON.parse(read('tirion-sessions/crash-safe-journal.json'));
  const logTxt = read('tirion-sessions/crash-safe-journal.log');
  const ev = d.events; const t0 = ev[0].ts_unix_ms;
  const off = (e) => (e.ts_unix_ms - t0) / 1000;
  const prompt = ev.find((e) => e.kind === 'user_message').payload.text;
  const started = ev.filter((e) => e.kind === 'tool_started').map((e) => ({ off: off(e), tool: e.payload.tool, id: e.payload.call_id }));
  const calls = new Map(ev.filter((e) => e.kind === 'tool_call').map((e) => [e.payload.call_id, e.payload]));
  const results = new Map(ev.filter((e) => e.kind === 'tool_result').map((e) => [e.payload.output.call_id, e.payload.output.output]));
  const timeline = started.map((s) => {
    const c = calls.get(s.id); const a = c ? c.arguments : {};
    let what = '';
    if (s.tool === 'decl_search') what = 'index lookup (preflight)';
    else if (s.tool === 'glob') what = a.pattern;
    else if (s.tool === 'read_slice') what = `${a.path}:${a.start_line}-${a.end_line}`;
    else if (s.tool === 'write_file') what = a.path;
    else if (s.tool === 'apply_patch') what = [...new Set(a.operations.map((o) => o.path))].join(', ');
    else if (s.tool === 'shell') what = a.command.length > 60 ? `${a.command.slice(0, 57)}...` : a.command;
    const out = results.get(s.id) || '';
    const exit = (out.match(/Exit code: (\d+)/) || [])[1];
    return { off: s.off, tool: s.tool, what, exit: s.tool === 'shell' && exit !== undefined ? Number(exit) : null };
  });
  const writes = ev.filter((e) => e.kind === 'tool_call' && e.payload.tool === 'write_file').map((e) => e.payload.arguments);
  const mod = writes.find((w) => w.path === 'crew/journal.js');
  const shellOuts = ev.filter((e) => e.kind === 'tool_result' && /Exit code: \d/.test(e.payload.output.output)).map((e) => e.payload.output.output);
  const clean = (t) => t.replace(/~\/Ventures\/projects\/night-shift\/repo\//g, '');
  const summarize = (out) => {
    const lines = clean(out).split('\n');
    const keep = lines.filter((l) => /^(✖|ℹ (tests|pass|fail))/.test(l) || /^\s+TypeError/.test(l) || /^\s+at validateOptions/.test(l));
    return { exit: Number(out.match(/Exit code: (\d+)/)[1]), lines: [...new Set(keep)] };
  };
  const patch = ev.find((e) => e.kind === 'tool_call' && e.payload.tool === 'apply_patch').payload.arguments.operations[0];
  const m = logTxt.match(/tirion: completed in (\d+)s, (\d+) tool calls, (\d+) files, (\S+), [\d,]+ input and [\d,]+ output tokens, \$[\d.]+, session (\S+)/);
  if (!m || !mod || shellOuts.length < 2) throw new Error('tirion session export layout changed; update demo_extract.tirionData');
  return {
    session: m[5], model: m[4], seconds: Number(m[1]), toolCalls: Number(m[2]), files: Number(m[3]),
    promptHead: prompt.slice(0, 640), promptChars: prompt.length,
    timeline, moduleHead: mod.content.split('\n').slice(0, 26), moduleBytes: Buffer.byteLength(mod.content), modulePath: mod.path,
    firstRun: summarize(shellOuts[0]), patch: { path: patch.path, search: patch.search, replace: patch.replace }, secondRun: summarize(shellOuts[shellOuts.length - 1]),
    finalSummary: ev.find((e) => e.kind === 'assistant_completed').payload.text.split('\n')[0],
  };
}

function main() {
  const ev2 = events(RUN2);
  const ev1 = events(RUN1);
  const s2 = runStats(ev2);
  const s1 = runStats(ev1);
  const manual = read('reports/manual-cycle.md');
  const mt = mdTable(manual, '| Scratch repo');
  const mStart = manual.match(/Start: `([^`]+?)`/)[1];
  const mEnd = manual.match(/End: `([^`]+?)`/)[1];
  const prov = mdTable(read('PROVENANCE.md'), '| Session export');
  // PROVENANCE.md shows "?" for the five Dec 20 sessions; fill outcome, tool calls and model from each session's own .log line.
  const provRows = prov.rows.map((r) => {
    if (r[3] !== '?') return r;
    const lg = fs.readFileSync(path.join(ROOT, 'tirion-sessions', `${r[0]}.log`), 'utf8').match(/tirion: (completed|failed)[^,\n]*, (\d+) tool calls, \d+ files, (\S+),/);
    if (!lg) throw new Error(`tirion-sessions/${r[0]}.log: no summary line`);
    return [r[0], r[1], lg[1], lg[2], lg[3], ...r.slice(5)];
  });
  const hand = mdTable(read('reports/hand-edits.md'), '| File');
  const pkg = JSON.parse(read('package.json'));
  const firstFail = ev1.find((x) => x.ev === 'REPO_FAILED' && x.e.failedSteps.some((s) => s.nodeId === 'night_shift_reviewer'));
  if (!GIT) throw new Error('git not found at /usr/bin/git, /opt/homebrew/bin/git or /usr/local/bin/git');
  const fixCommit = execFileSync(GIT, ['show', '-s', '--format=%h|%ad|%s', '--date=format:%Y-%m-%d %H:%M', '6d74e8d'], { cwd: ROOT, encoding: 'utf8' }).trim().split('|');
  const gapEnd = ev2[s2.maxGap.fromIdx + 1];
  const gapStart = ev2[s2.maxGap.fromIdx];
  const problem = {};
  ['study-line', 'fix-my-site', 'print-shop'].forEach((r) => {
    problem[r] = { findings: reportSection(`checkpoints/report-${r}.md`, 'Findings'), human: reportSection(`checkpoints/report-${r}.md`, 'Human needed') };
  });

  const data = {
    generatedFrom: [RUN2, RUN1, 'reports/manual-cycle.md', 'reports/hand-edits.md', 'PROVENANCE.md', 'crew/*.js', 'checkpoints/report-*.md', 'package.json', 'git log 6d74e8d', 'media/pull_the_plug.cast', 'logs/pull-the-plug.log', 'tirion-sessions/crash-safe-journal.json'],
    title: pkg.description,
    repoUrl: pkg.repository.url.replace(/^git\+/, '').replace(/\.git$/, ''),
    run2: { stats: s2, lines: ev2.map((x) => [x.t, x.ev, x.repo, x.raw]), gapStartIdx: s2.maxGap.fromIdx + 1, gapEndIdx: s2.maxGap.fromIdx + 1 + 2, gapStartRaw: gapStart.raw, gapEndRaw: gapEnd.raw },
    run1: { stats: s1, failLine: firstFail.raw, cycleDone: ev1.filter((x) => x.ev === 'CYCLE_DONE').map((x) => x.t) },
    run2CycleDone: ev2.filter((x) => x.ev === 'CYCLE_DONE').map((x) => x.t),
    run2Failed: ev2.filter((x) => x.ev === 'REPO_FAILED').map((x) => x.raw),
    crew: crewDocs(),
    manual: { header: mt.header, rows: mt.rows, start: mStart, end: mEnd, durationMs: Date.parse(mEnd) - Date.parse(mStart) },
    manualFix: manual.match(/The real run first failed[^\n]*/)[0],
    manualVerify: manual.split('\n').filter((l) => /^- `(npm test|python3 scripts\/pii_check)/.test(l)).map((l) => l.slice(2).replace(/`/g, '')),
    fixCommit: { hash: fixCommit[0], date: fixCommit[1], subject: fixCommit.slice(2).join('|') },
    problem,
    provenance: { header: prov.header, rows: provRows, toolCalls: provRows.reduce((a, r) => a + Number(r[3]), 0) },
    handEdits: hand.rows.map((r) => r[0]),
    gap: { fromT: gapStart.t, toT: gapEnd.t },
    plug: plugData(),
    tirion: tirionData(),
  };
  fs.mkdirSync(path.join(ROOT, 'video'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'video/data.json'), `${JSON.stringify(data)}\n`);
  console.log(`video/data.json: run2 ${s2.count} events, ${s2.cycles} cycles, run1 ${s1.count} events, ${s1.cycles} cycles`);
}

main();
