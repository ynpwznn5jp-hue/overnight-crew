'use strict';
/**
 * Night Shift v2 fixer: applies ONLY explicitly-safe plan steps to a scratch copy.
 * Step shapes (step.classification must be exactly 'safe'):
 *   { classification:'safe', type:'dependency', name, version:'1.2.3', section? } exact, same-major, non-downgrade
 *   { classification:'safe', type:'readme-edit', file:'README.md', from, to }   exact, unique text replacement in README only
 *   { classification:'safe', type:'readme-path', file:'README.md', from, to }  `to` must exist in repo
 * Edits go through fs only; no shell, no interpolation. Tests run via callback runTests(repoPath).
 */
const fs = require('node:fs');
const path = require('node:path');
const { noopJournal } = require('./journal');

const MARKER = '.night-shift-scratch-copy';
const SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies'];
const EXACT = /^(\d+)\.(\d+)\.(\d+)$/;
const README = /^README(\.md)?$/i;
const LOCKFILE = 'package-lock.json';

function guardRepo(repoPath) {
  if (typeof repoPath !== 'string' || !repoPath) throw new Error('repoPath must be a non-empty string');
  const root = fs.realpathSync(path.join(process.cwd(), 'scratch'));
  const st = fs.lstatSync(repoPath);
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error('repoPath must be a real directory');
  const real = fs.realpathSync(repoPath);
  if (!real.startsWith(root + path.sep)) throw new Error('repoPath must be below process.cwd()/scratch');
  const m = fs.lstatSync(path.join(real, MARKER));
  if (!m.isFile()) throw new Error(`${MARKER} marker must be a regular file`);
  return real;
}

function normalize(r) {
  if (r === null || typeof r !== 'object') return { passed: r === true, output: String(r) };
  const code = r.exitCode !== undefined ? r.exitCode : r.code;
  const passed = typeof r.ok === 'boolean' ? r.ok : typeof r.passed === 'boolean' ? r.passed : code === 0;
  const output = r.output !== undefined ? String(r.output) : [r.stdout, r.stderr].filter(Boolean).join('\n');
  return { passed, output, exitCode: code };
}

function readText(file) {
  const st = fs.lstatSync(file);
  if (!st.isFile()) throw new Error(`not a regular file: ${path.basename(file)}`);
  return fs.readFileSync(file);
}

/** Returns { file, content } for a single step, or throws. Never touches disk. */
function prepare(repo, step, cache) {
  if (step.type === 'dependency') {
    const m = EXACT.exec(step.version);
    if (!m || typeof step.name !== 'string') throw new Error('dependency step needs name and exact x.y.z version');
    const file = path.join(repo, 'package.json');
    const raw = cache.get(file) || readText(file).toString('utf8');
    const pkg = JSON.parse(raw);
    const section = SECTIONS.find((s) => pkg[s] && Object.hasOwn(pkg[s], step.name));
    if (!section) {
      throw new Error(`dependency not found: ${step.name}`);
    }
    const cur = /^([~^]?)(\d+)\.(\d+)\.(\d+)$/.exec(pkg[section][step.name]);
    if (!cur) throw new Error(`current range not a simple semver: ${step.name}`);
    const [a, b] = [cur.slice(2).map(Number), m.slice(1).map(Number)];
    if (a[0] !== b[0]) throw new Error(`major change refused: ${step.name}`);
    if (b[1] < a[1] || (b[1] === a[1] && b[2] < a[2])) throw new Error(`downgrade refused: ${step.name}`);
    pkg[section][step.name] = cur[1] + step.version;
    const indent = /^\{\n( +|\t)/.exec(raw);
    return { file, content: JSON.stringify(pkg, null, indent ? indent[1] : 2) + (raw.endsWith('\n') ? '\n' : '') };
  }
  if (step.type === 'readme-edit') {
    if (step.file !== 'README.md') throw new Error('readme-edit is limited to README.md');
    if (typeof step.from !== 'string' || !step.from || typeof step.to !== 'string' || !step.to) {
      throw new Error('readme-edit needs non-empty exact from/to text');
    }
    const file = path.join(repo, 'README.md');
    const text = cache.get(file) || readText(file).toString('utf8');
    const first = text.indexOf(step.from);
    if (first < 0) throw new Error('exact source text not found in README.md');
    if (text.indexOf(step.from, first + step.from.length) >= 0) throw new Error('source text is not unique in README.md');
    return { file, content: text.slice(0, first) + step.to + text.slice(first + step.from.length) };
  }
  if (step.type === 'readme-path') {
    const { from, to } = step;
    const ok = (s) => typeof s === 'string' && s && !/[\0\r\n]/.test(s) && !path.isAbsolute(s) && !s.split('/').includes('..');
    if (!README.test(step.file || '') || !ok(from) || !ok(to)) throw new Error('invalid readme-path step');
    if (!fs.existsSync(path.join(repo, to))) throw new Error(`replacement path does not exist: ${to}`);
    const file = path.join(repo, step.file);
    const text = cache.get(file) || readText(file).toString('utf8');
    if (!text.includes(from)) throw new Error(`path not found in ${step.file}: ${from}`);
    return { file, content: text.split(from).join(to) };
  }
  throw new Error(`unsupported step type: ${step.type}`);
}

/** Map keyed by absolute path -> plain object keyed by repo-relative path. */
function toRelativeRecord(repo, map, encode = (value) => value) {
  return Object.fromEntries([...map].map(([file, value]) => [path.relative(repo, file), encode(value)]));
}

/** Inverse of toRelativeRecord. */
function fromRelativeRecord(repo, record, decode = (value) => value) {
  return new Map(Object.entries(record).map(([rel, value]) => [path.join(repo, rel), decode(value)]));
}

const encodeBytes = (buf) => buf.toString('base64');
const decodeBytes = (text) => Buffer.from(text, 'base64');

/** Pure planning loop: reads files, writes nothing. */
function planChanges(repo, steps) {
  const changes = [];
  const skipped = [];
  const originals = new Map(); // file -> Buffer
  const pending = new Map(); // file -> latest content
  steps.forEach((step, i) => {
    if (!step || step.classification !== 'safe') return skipped.push({ index: i, reason: 'not classified safe' });
    try {
      const { file, content } = prepare(repo, step, pending);
      if (!originals.has(file)) originals.set(file, readText(file));
      pending.set(file, content);
      changes.push({ index: i, type: step.type, file: path.relative(repo, file), detail: step.name || `${step.from} -> ${step.to}` });
    } catch (err) {
      skipped.push({ index: i, reason: err.message });
    }
  });
  return { changes, skipped, pending, originals };
}

/** Snapshot the lockfile in `prepare`, so a crash during lock-sync can still roll it back. */
function captureLockOriginal(repo, plan) {
  const lockFile = path.join(repo, LOCKFILE);
  if (plan.changes.some((change) => change.type === 'dependency') && fs.existsSync(lockFile) && !plan.originals.has(lockFile)) {
    plan.originals.set(lockFile, readText(lockFile));
  }
}

/** Write and fsync, so a recorded `write-files` sub-step survives power loss as well as kill -9. */
function writeDurable(file, content) {
  const fd = fs.openSync(file, 'w');
  try { fs.writeSync(fd, content); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

/** Journaled planning; returns absolute-path maps whether fresh or replayed. */
async function journaledPlan(repo, steps, journal) {
  const record = await journal.step('prepare', async () => {
    const plan = planChanges(repo, steps);
    captureLockOriginal(repo, plan);
    return {
      changes: plan.changes,
      skipped: plan.skipped,
      pending: toRelativeRecord(repo, plan.pending),
      originals: toRelativeRecord(repo, plan.originals, encodeBytes),
    };
  });
  return {
    changes: record.changes,
    skipped: record.skipped,
    pending: fromRelativeRecord(repo, record.pending),
    originals: fromRelativeRecord(repo, record.originals, decodeBytes),
  };
}

function restoreOriginals(out, originals) {
  for (const [file, buf] of originals) {
    try { fs.writeFileSync(file, buf); } catch (err) { out.errors.push(`restore failed ${file}: ${err.message}`); }
  }
  out.rolledBack = true;
  out.changes = [];
}

/** Journaled lockfile sync; returns false (after rolling back) when it failed. */
async function syncLockfile(repo, out, originals, syncDependencies, journal) {
  const lockFile = path.join(repo, LOCKFILE);
  if (!out.changes.some((change) => change.type === 'dependency') || !fs.existsSync(lockFile)) return true;
  const recorded = await journal.step('lock-sync', async () => {
    return syncDependencies ? normalize(await syncDependencies(repo)) : { passed: false, output: 'dependency lock sync callback missing' };
  });
  const sync = recorded;
  if (!sync.passed) {
    out.errors.push(`package-lock sync failed: ${sync.output || sync.exitCode || 'unknown error'}`);
    restoreOriginals(out, originals);
    return false;
  }
  out.changes.push({ type: 'dependency-lock', file: LOCKFILE, detail: 'lockfile synchronized' });
  return true;
}

/** Write, lock-sync and verify; throws are handled by the caller. */
async function applyPlan(repo, out, plan, runTests, syncDependencies, journal) {
  const { pending, originals } = plan;
  await journal.step('write-files', async () => {
    for (const [file, content] of pending) writeDurable(file, content);
    return { written: pending.size };
  });
  if (!(await syncLockfile(repo, out, originals, syncDependencies, journal))) return;
  if (pending.size) {
    out.after = await journal.step('after-tests', async () => normalize(await runTests(repo)));
    if (!out.after.passed) { out.errors.push('tests failed after changes; rolled back'); restoreOriginals(out, originals); }
  }
}

async function applySafeFixes(repoPath, plan, runTests, syncDependencies = null, journal = noopJournal) {
  if (typeof runTests !== 'function') throw new TypeError('runTests must be a function');
  const repo = guardRepo(repoPath);
  const steps = Array.isArray(plan) ? plan : plan && Array.isArray(plan.steps) ? plan.steps : null;
  if (!steps) throw new TypeError('plan must be an array or have a steps array');
  const out = { repoPath: repo, before: null, after: null, changes: [], skipped: [], rolledBack: false, errors: [] };

  out.before = await journal.step('baseline-tests', async () => normalize(await runTests(repo)));
  if (!out.before.passed) {
    out.errors.push('baseline tests failed; no changes applied');
    return out;
  }
  const prepared = await journaledPlan(repo, steps, journal);
  out.changes = prepared.changes;
  out.skipped = prepared.skipped;
  try {
    await applyPlan(repo, out, prepared, runTests, syncDependencies, journal);
  } catch (err) {
    out.errors.push(err.message);
    restoreOriginals(out, prepared.originals);
  }
  if (out.rolledBack) out.changes = [];
  return out;
}

module.exports = { applySafeFixes };
