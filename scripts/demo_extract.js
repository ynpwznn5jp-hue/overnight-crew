'use strict';
/**
 * Builds video/data.json, the ONLY input of video/replay.html, from real artifacts:
 *   runs/2026-12-19/run2-6h/orchestrator.jsonl   (run 2 event log, replayed line by line)
 *   runs/2026-12-19/final-6h/orchestrator.jsonl  (run 1 event log)
 *   reports/manual-cycle.md, reports/hand-edits.md, PROVENANCE.md, package.json
 *   crew/*.js doc comments, checkpoints/report-*.md (cycle-18 reporter output), git log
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
  const hand = mdTable(read('reports/hand-edits.md'), '| File');
  const pkg = JSON.parse(read('package.json'));
  const firstFail = ev1.find((x) => x.ev === 'REPO_FAILED' && x.e.failedSteps.some((s) => s.nodeId === 'night_shift_reviewer'));
  const fixCommit = execFileSync('git', ['show', '-s', '--format=%h|%ad|%s', '--date=format:%Y-%m-%d %H:%M', '6d74e8d'], { cwd: ROOT, encoding: 'utf8' }).trim().split('|');
  const gapEnd = ev2[s2.maxGap.fromIdx + 1];
  const gapStart = ev2[s2.maxGap.fromIdx];
  const problem = {};
  ['study-line', 'fix-my-site', 'print-shop'].forEach((r) => {
    problem[r] = { findings: reportSection(`checkpoints/report-${r}.md`, 'Findings'), human: reportSection(`checkpoints/report-${r}.md`, 'Human needed') };
  });

  const data = {
    generatedFrom: [RUN2, RUN1, 'reports/manual-cycle.md', 'reports/hand-edits.md', 'PROVENANCE.md', 'crew/*.js', 'checkpoints/report-*.md', 'package.json', 'git log 6d74e8d'],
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
    provenance: { header: prov.header, rows: prov.rows, toolCalls: prov.rows.reduce((a, r) => a + Number(r[3]), 0) },
    handEdits: hand.rows.map((r) => r[0]),
    gap: { fromT: gapStart.t, toT: gapEnd.t },
  };
  fs.mkdirSync(path.join(ROOT, 'video'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'video/data.json'), `${JSON.stringify(data)}\n`);
  console.log(`video/data.json: run2 ${s2.count} events, ${s2.cycles} cycles, run1 ${s1.count} events, ${s1.cycles} cycles`);
}

main();
