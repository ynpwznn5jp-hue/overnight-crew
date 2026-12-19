'use strict';
/**
 * Night Shift v2 reporter: renders one cycle's data as a markdown morning report.
 * cycleData: { repo?, startedAt?, findings:[{ecosystem?,name?,message?}]|triageReport, drift:{key:boolean}|boolean,
 *   changes:[{description,reason}], reverts:[{description,reason}], humanNeeded:[{item,reason}],
 *   tests:{before:{passed},after:{passed}}, wallMs, llmCalls:[{model,promptEvalCount,evalCount,latencyMs}] }
 * Anything missing or invalid renders as "not recorded"; status never claims "up to date" without evidence.
 */
const fs = require('node:fs');
const path = require('node:path');

const NR = 'not recorded';
const PROJECT_ROOT = path.resolve(__dirname, '..');
const arr = (v) => (Array.isArray(v) ? v : null);
const num = (v) => (Number.isFinite(v) && v >= 0 ? v : null);
const txt = (v) => (v === undefined || v === null || v === '' ? NR : String(typeof v === 'object' ? JSON.stringify(v) : v).replace(/\s+/g, ' ').replace(/\|/g, '\\|').slice(0, 300));
const val = (v) => (num(v) === null ? NR : String(v));

/** Accepts a flat array or a triage report ({packageFindings:[{findings}]}); returns array or null. */
function flattenFindings(f) {
  if (arr(f)) return f;
  if (f && arr(f.packageFindings)) {
    const out = [];
    for (const p of f.packageFindings) for (const x of (p && arr(p.findings)) || []) out.push({ ecosystem: p.ecosystem, ...x });
    return out;
  }
  return null;
}

/** Drift booleans -> { known: [[name,bool]], unknown: [name] }. A triage readmeDrift summary is also accepted. */
function driftFlags(d) {
  if (typeof d === 'boolean') return { known: [['drift', d]], unknown: [] };
  if (!d || typeof d !== 'object') return { known: [], unknown: ['drift'] };
  const known = [], unknown = [];
  for (const [k, v] of Object.entries(d)) (typeof v === 'boolean' ? known : unknown).push(typeof v === 'boolean' ? [k, v] : k);
  return { known, unknown: unknown.length || known.length ? unknown : ['drift'] };
}

function testState(t) {
  if (!t || typeof t !== 'object') return NR;
  const p = typeof t.passed === 'boolean' ? t.passed : typeof t.ok === 'boolean' ? t.ok : null;
  return p === null ? NR : p ? 'pass' : 'fail';
}

function list(items, fmt) {
  const a = arr(items);
  if (!a) return [NR];
  return a.length ? a.map((x) => `- ${fmt(x && typeof x === 'object' ? x : { description: x })}`) : ['- none'];
}

function buildMorningReport(cycleData) {
  if (!cycleData || typeof cycleData !== 'object' || Array.isArray(cycleData)) throw new TypeError('cycleData must be an object');
  const c = cycleData;
  const findings = flattenFindings(c.findings);
  const { known, unknown } = driftFlags(c.drift);
  const drifted = known.filter(([, v]) => v).map(([k]) => k);
  const notes = [];
  if (findings && c.findingsCount !== undefined && c.findingsCount !== findings.length) {
    notes.push(`findingsCount ${txt(c.findingsCount)} disagrees with ${findings.length} listed findings; using listed findings`);
  }
  const changes = arr(c.changes), reverts = arr(c.reverts), human = arr(c.humanNeeded), calls = arr(c.llmCalls);
  const before = testState(c.tests && c.tests.before), after = testState(c.tests && c.tests.after);
  if (changes && changes.length && after === 'fail') notes.push('changes are listed but after-tests failed; they should have been reverted');
  if (changes && changes.length && after === NR) notes.push('changes were applied but after-tests are not recorded');

  let status;
  if ((findings && findings.length) || drifted.length) {
    status = `ATTENTION: ${findings ? findings.length : NR} finding(s); drift detected in ${drifted.length ? drifted.join(', ') : 'none recorded'}`;
    if (unknown.length) status += `; drift not recorded for ${unknown.join(', ')}`;
  } else if (!findings || unknown.length) {
    status = `UNKNOWN: ${!findings ? 'findings not recorded' : 'drift not recorded for ' + unknown.join(', ')}; cannot confirm up to date`;
  } else {
    status = 'No findings and no drift recorded this cycle';
  }

  const L = ['# Night Shift Morning Report', '', `- Repo: ${txt(c.repo)}`, `- Started: ${txt(c.startedAt)}`, `- Status: ${status}`, `- Wall time: ${num(c.wallMs) === null ? NR : `${c.wallMs} ms`}`, ''];
  L.push(`## Findings (${findings ? findings.length : NR})`, ...list(findings, (f) => [f.ecosystem, f.name || f.package, f.current && `${f.current} -> ${f.latest || f.wanted || NR}`, f.message].filter(Boolean).map(txt).join(' ') || txt(f.description)));
  L.push('', '## Drift', ...(known.length || unknown.length ? [...known.map(([k, v]) => `- ${txt(k)}: ${v ? 'DRIFT' : 'none'}`), ...unknown.map((k) => `- ${txt(k)}: ${NR}`)] : [NR]));
  L.push('', `## Changes (${changes ? changes.length : NR})`, ...list(changes, (x) => `${txt(x.description || x.detail)} - reason: ${txt(x.reason)}`));
  L.push('', `## Reverts (${reverts ? reverts.length : NR})`, ...list(reverts, (x) => `${txt(x.description || x.detail)} - reason: ${txt(x.reason)}`));
  L.push('', `## Human needed (${human ? human.length : NR})`, ...list(human, (x) => `${txt(x.item || x.description)} - reason: ${txt(x.reason)}`));
  L.push('', '## Tests', `- Before: ${before}`, `- After: ${after}`);
  L.push('', `## LLM calls (${calls ? calls.length : NR})`);
  if (calls && calls.length) {
    L.push('| Model | promptEvalCount | evalCount | latencyMs |', '|---|---|---|---|');
    for (const x of calls) { const k = x || {}; L.push(`| ${txt(k.model)} | ${val(k.promptEvalCount)} | ${val(k.evalCount)} | ${val(k.latencyMs)} |`); }
  } else L.push(calls ? '- none' : NR);
  if (notes.length) L.push('', '## Consistency notes', ...notes.map((n) => `- ${n}`));
  return `${L.join('\n')}\n`;
}

/** Writes the report; target must resolve under the project root and not inside scratch/. */
function writeMorningReport(outPath, cycleData) {
  if (typeof outPath !== 'string' || !outPath) throw new TypeError('path must be a non-empty string');
  const md = buildMorningReport(cycleData);
  const target = path.resolve(PROJECT_ROOT, outPath);
  const dir = path.dirname(target);
  let probe = dir;
  while (!fs.existsSync(probe)) probe = path.dirname(probe);
  const real = path.join(fs.realpathSync(probe), path.relative(probe, dir), path.basename(target));
  const root = fs.realpathSync(PROJECT_ROOT);
  const inside = (base, p) => p === base || p.startsWith(base + path.sep);
  if (!inside(root, real) || real === root) throw new Error('report path must be under the project root');
  if (inside(path.join(root, 'scratch'), real)) throw new Error('report path must not be inside scratch/');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(target, md);
  return target;
}

module.exports = { buildMorningReport, writeMorningReport };
