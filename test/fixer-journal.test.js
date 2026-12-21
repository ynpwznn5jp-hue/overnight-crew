'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { applySafeFixes } = require('../crew/fixer');
const { createJournal } = require('../crew/journal');

const README_ORIGINAL = '# Guide\nRun `old-command`.\n';
const README_EDITED = '# Guide\nRun `new-command`.\n';
const README_PLAN = [{ classification: 'safe', type: 'readme-edit', file: 'README.md', from: 'old-command', to: 'new-command' }];
const README_CHANGES = [{ index: 0, type: 'readme-edit', file: 'README.md', detail: 'old-command -> new-command' }];
const MANIFEST = '{\n  "dependencies": {\n    "pkg": "^1.2.3"\n  }\n}\n';
const LOCK = '{"lockfileVersion":3,"packages":{"node_modules/pkg":{"version":"1.2.3"}}}\n';

/** Creates temp/scratch/copy with the scratch marker, chdirs into temp, restores cwd afterwards. */
function makeRepo(t, files) {
  const cwd = process.cwd();
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'fixer-journal-'));
  const repo = path.join(temp, 'scratch', 'copy');
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(path.join(repo, '.night-shift-scratch-copy'), '');
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(repo, name), content);
  process.chdir(temp);
  t.after(() => { process.chdir(cwd); fs.rmSync(temp, { recursive: true, force: true }); });
  return repo;
}

const read = (repo, name) => fs.readFileSync(path.join(repo, name), 'utf8');

function countingTests(exitCodes) {
  const run = async () => ({ exitCode: exitCodes[Math.min(run.calls++, exitCodes.length - 1)] });
  run.calls = 0;
  return run;
}

/**
 * First run dies in after-tests (runTests throws on its 2nd call). The in-process catch would
 * roll the README back, so re-apply the edit to mirror a real kill that never reached restore().
 */
async function crashDuringAfterTests(t) {
  const repo = makeRepo(t, { 'README.md': README_ORIGINAL });
  const entries = {};
  let calls = 0;
  const dying = async () => { if (++calls === 2) throw new Error('killed'); return { exitCode: 0 }; };
  await applySafeFixes(repo, README_PLAN, dying, null, createJournal({ entries }));
  assert.deepEqual(Object.keys(entries), ['baseline-tests', 'prepare', 'write-files']);
  fs.writeFileSync(path.join(repo, 'README.md'), README_EDITED);
  return { repo, entries };
}

test('journal records README sub-steps in order with relative paths and base64 originals', async (t) => {
  const repo = makeRepo(t, { 'README.md': README_ORIGINAL });
  const entries = {};
  const journal = createJournal({ entries });
  const out = await applySafeFixes(repo, README_PLAN, async () => ({ exitCode: 0 }), null, journal);
  assert.deepEqual(journal.names(), ['baseline-tests', 'prepare', 'write-files', 'after-tests']);
  assert.deepEqual(out.changes, README_CHANGES);
  const { pending, originals } = entries.prepare.result;
  assert.deepEqual(pending, { 'README.md': README_EDITED });
  assert.deepEqual(originals, { 'README.md': Buffer.from(README_ORIGINAL).toString('base64') });
  assert.deepEqual(entries['write-files'].result, { written: 1 });
});

test('restarted run replays recorded sub-steps and edits README exactly once', async (t) => {
  const { repo, entries } = await crashDuringAfterTests(t);
  const tests = countingTests([0]);
  const out = await applySafeFixes(repo, README_PLAN, tests, null, createJournal({ entries }));
  assert.equal(tests.calls, 1);
  assert.deepEqual(out.changes, README_CHANGES);
  assert.equal(out.after.passed, true);
  assert.equal(out.before.passed, true);
  assert.deepEqual(out.errors, []);
  assert.equal(read(repo, 'README.md'), README_EDITED);
});

test('restarted run rolls back from journaled originals when after-tests fail', async (t) => {
  const { repo, entries } = await crashDuringAfterTests(t);
  const tests = countingTests([1]);
  const out = await applySafeFixes(repo, README_PLAN, tests, null, createJournal({ entries }));
  assert.equal(tests.calls, 1);
  assert.equal(out.rolledBack, true);
  assert.deepEqual(out.changes, []);
  assert.match(out.errors.join('\n'), /tests failed after changes; rolled back/);
  assert.equal(read(repo, 'README.md'), README_ORIGINAL);
});

test('failing lock sync restores manifest and lockfile and skips after-tests', async (t) => {
  const repo = makeRepo(t, { 'package.json': MANIFEST, 'package-lock.json': LOCK });
  const entries = {};
  const journal = createJournal({ entries });
  const plan = [{ classification: 'safe', type: 'dependency', name: 'pkg', version: '1.2.4' }];
  const failingSync = async (dir) => {
    fs.writeFileSync(path.join(dir, 'package-lock.json'), 'corrupted');
    return { exitCode: 1, output: 'offline' };
  };
  const out = await applySafeFixes(repo, plan, async () => ({ exitCode: 0 }), failingSync, journal);
  assert.equal(out.rolledBack, true);
  assert.deepEqual(out.changes, []);
  assert.match(out.errors.join('\n'), /package-lock sync failed: offline/);
  assert.equal(read(repo, 'package.json'), MANIFEST);
  assert.equal(read(repo, 'package-lock.json'), LOCK);
  assert.deepEqual(journal.names(), ['baseline-tests', 'prepare', 'write-files', 'lock-sync']);
  assert.equal(entries.prepare.result.originals['package-lock.json'], Buffer.from(LOCK).toString('base64'));
  assert.equal(journal.has('after-tests'), false);
});
