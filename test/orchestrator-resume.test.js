'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Each test file runs in its own process, so the run dir can still be redirected before the module loads.
const RUN_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'orchestrator-resume-'));
process.env.NIGHT_SHIFT_RUN_DIR = RUN_DIR;
const orchestrator = require('../crew/orchestrator');
const { entriesFor, journalKey } = require('../crew/journal');

const REPOS = ['alpha', 'beta', 'gamma'];
const STAGE_NAMES = ['triage', 'planner', 'fixer', 'reviewer', 'reporter'];

test.after(() => fs.rmSync(RUN_DIR, { recursive: true, force: true }));

const checkpointFor = (repo, extra = {}) => ({ superstep: 2, phase: 'step', nextNodeIds: ['night_shift_fixer'], state: { input: { repo } }, ...extra });

function freshState(extra = {}) {
  return { repos: REPOS, cycle: 1, index: 0, checkpoint: null, nextAt: 0, ...extra };
}

async function waitFor(predicate, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test('resumePlan is resumable only for the repo the checkpoint belongs to', () => {
  const current = { cycle: 1, repo: 'alpha', step: 'fixer', sub: 'write-files' };
  const state = freshState({ checkpoint: checkpointFor('alpha'), current });
  assert.deepEqual(orchestrator.resumePlan(state, 'alpha'), { resumable: true, nextNodeIds: ['night_shift_fixer'], current });
  assert.equal(orchestrator.resumePlan(state, 'beta').resumable, false);
  assert.deepEqual(orchestrator.resumePlan(freshState(), 'alpha'), { resumable: false, nextNodeIds: null, current: null });
  assert.equal(orchestrator.resumePlan(freshState({ checkpoint: { state: {} } }), 'alpha').resumable, false);
});

test('state with journal entries and current.sub survives saveState/loadState', () => {
  const file = path.join(RUN_DIR, 'roundtrip-state.json');
  const state = freshState({
    checkpoint: checkpointFor('alpha'),
    current: { cycle: 1, repo: 'alpha', step: 'fixer', sub: 'write-files' },
  });
  entriesFor(state, journalKey(1, 'alpha', 'fixer'))['baseline-tests'] = { result: { passed: true }, at: '2026-01-01T00:00:00.000Z' };
  orchestrator.saveState(state, file);
  assert.deepEqual(orchestrator.loadState(REPOS, file), state);
  assert.equal(orchestrator.loadState(['x', 'y', 'z'], file), null);
});

test('parsePauseMs accepts non-negative integers and rejects everything else', () => {
  assert.equal(orchestrator.parsePauseMs({}), 0);
  assert.equal(orchestrator.parsePauseMs({ NIGHT_SHIFT_SUBSTEP_PAUSE_MS: '250' }), 250);
  for (const bad of ['-1', '1.5', 'abc', '1e3']) {
    assert.throws(() => orchestrator.parsePauseMs({ NIGHT_SHIFT_SUBSTEP_PAUSE_MS: bad }), /NIGHT_SHIFT_SUBSTEP_PAUSE_MS/);
  }
});

/** Fake stages that count every run; the fixer journals two sub-steps and may hang after the first. */
function makeFakeStages(counts, { hangAfterFirstSubstep }) {
  const stages = {};
  for (const name of STAGE_NAMES) {
    stages[name] = async () => { counts[name] += 1; return { ran: name }; };
  }
  stages.fixer = async (_c, journal) => {
    counts.fixer += 1;
    await journal.step('write-files', async () => { counts.writeFiles += 1; return { written: 1 }; });
    // Simulated kill -9: never settles and holds no timer, so it cannot keep the test process alive.
    if (hangAfterFirstSubstep) await new Promise(() => {});
    await journal.step('after-tests', async () => { counts.afterTests += 1; return { exitCode: 0 }; });
    return { changes: [] };
  };
  return stages;
}

test('a crash inside the fixer resumes without redoing finished steps or sub-steps', async () => {
  const core = await orchestrator.loadOmega();
  const counts = { triage: 0, planner: 0, fixer: 0, reviewer: 0, reporter: 0, writeFiles: 0, afterTests: 0 };
  const repo = 'alpha';

  // First run: dies (never settles) right after the fixer's first sub-step finished.
  const state = freshState();
  const crashed = orchestrator.runRepo(core, repo, state, { stages: makeFakeStages(counts, { hangAfterFirstSubstep: true }), pauseMs: 0 });
  crashed.catch(() => {});
  const key = journalKey(1, repo, 'fixer');
  await waitFor(() => state.journal && state.journal[key] && Object.hasOwn(state.journal[key], 'write-files'));
  const onDisk = JSON.parse(JSON.stringify(state));

  assert.equal(onDisk.current.step, 'fixer');
  assert.equal(onDisk.current.sub, 'write-files');
  assert.equal(onDisk.checkpoint.state.input.repo, repo);
  assert.deepEqual(Object.keys(onDisk.journal[key]), ['write-files']);
  assert.deepEqual(counts, { triage: 1, planner: 1, fixer: 1, reviewer: 0, reporter: 0, writeFiles: 1, afterTests: 0 });

  // Resume from exactly what was on disk at kill time.
  const resumed = JSON.parse(JSON.stringify(onDisk));
  assert.equal(orchestrator.resumePlan(resumed, repo).resumable, true);
  const out = await orchestrator.runRepo(core, repo, resumed, { stages: makeFakeStages(counts, { hangAfterFirstSubstep: false }), pauseMs: 0 });

  assert.equal(out.status, 'succeeded');
  assert.equal(counts.triage, 1);
  assert.equal(counts.planner, 1);
  assert.equal(counts.writeFiles, 1);
  assert.equal(counts.afterTests, 1);
  assert.equal(counts.fixer, 2);
  assert.equal(counts.reviewer, 1);
  assert.equal(counts.reporter, 1);
  assert.deepEqual(Object.keys(resumed.journal[key]), ['write-files', 'after-tests']);
});

test('runCycle drops the repo journal once the repo is finished', async (t) => {
  const core = await orchestrator.loadOmega();
  const cwd = process.cwd();
  process.chdir(RUN_DIR); // no ./scratch here, so nothing real is ever touched
  t.after(() => process.chdir(cwd));
  const state = freshState();
  entriesFor(state, journalKey(1, 'alpha', 'fixer'))['write-files'] = { result: {}, at: 'x' };
  entriesFor(state, journalKey(1, 'beta', 'fixer'))['write-files'] = { result: {}, at: 'x' };
  // Real stages cannot run on missing scratch copies: the repo fails, which must still drop its journal.
  await orchestrator.runCycle(core, ['alpha'], state);
  assert.equal(Object.keys(state.journal).some((k) => k.startsWith('1:alpha:')), false);
  assert.equal(Object.hasOwn(state.journal, journalKey(1, 'beta', 'fixer')), true);
  assert.equal(state.checkpoint, null);
  assert.equal(state.current, null);
});
