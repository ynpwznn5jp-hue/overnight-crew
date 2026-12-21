'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const { parsePlan } = require('../crew/planner');
const { parseVerdict } = require('../crew/reviewer');

const SCRIPTS = path.join(__dirname, '..', 'scripts');
const PLUG = path.join(SCRIPTS, 'plug_check.js');
const FAKE = path.join(SCRIPTS, 'fake_ollama.js');

const REPOS = ['alpha', 'beta', 'gamma'];
const KILLED = { repo: 'beta', step: 'fixer', sub: 'write-files' };
const FIXER_SUBS = ['prepare', 'baseline-tests', 'write-files'];

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'plug-check-'));
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

/* ---------- synthetic log builders ---------- */

let clock = 0;
const ev = (event, fields = {}) => ({ ts: new Date(Date.UTC(2026, 0, 1, 0, 0, clock++)).toISOString(), event, ...fields });
const stepEvents = (repo, step) => [ev('STEP_START', { repo, step }), ev('STEP_DONE', { repo, step })];
const subStart = (repo, step, sub) => ev('SUBSTEP_START', { repo, step, sub });
const subDone = (repo, step, sub) => ev('SUBSTEP_DONE', { repo, step, sub });
const subRun = (repo, step, sub) => [subStart(repo, step, sub), subDone(repo, step, sub)];

function cleanRepo(repo) {
  return [
    ev('REPO_START', { repo }),
    ...stepEvents(repo, 'triage'),
    ev('STEP_START', { repo, step: 'planner' }), ...subRun(repo, 'planner', 'llm-plan'), ev('STEP_DONE', { repo, step: 'planner' }),
    ev('STEP_START', { repo, step: 'fixer' }), ...FIXER_SUBS.flatMap((s) => subRun(repo, 'fixer', s)), ev('STEP_DONE', { repo, step: 'fixer' }),
    ev('STEP_START', { repo, step: 'reviewer' }), ...subRun(repo, 'reviewer', 'llm-verdict'), ev('STEP_DONE', { repo, step: 'reviewer' }),
    ...stepEvents(repo, 'reporter'),
    ev('REPO_DONE', { repo, status: 'succeeded' }),
  ];
}

/** Full passing log: alpha finishes, beta is killed in fixer after write-files, resumes, gamma runs clean. */
function passingLog() {
  const { repo } = KILLED;
  return [
    ...cleanRepo('alpha'),
    ev('REPO_START', { repo }),
    ...stepEvents(repo, 'triage'),
    ev('STEP_START', { repo, step: 'planner' }), ...subRun(repo, 'planner', 'llm-plan'), ev('STEP_DONE', { repo, step: 'planner' }),
    ev('STEP_START', { repo, step: 'fixer' }), ...FIXER_SUBS.flatMap((s) => subRun(repo, 'fixer', s)),
    ev('REPO_RESUME', { cycle: 1, repo, nextNodeIds: ['night_shift_fixer'], current: { cycle: 1, repo, step: 'fixer', sub: 'write-files' } }),
    ev('STEP_INPUT', { repo, step: 'fixer' }),
    ev('STEP_START', { repo, step: 'fixer' }),
    ...FIXER_SUBS.map((sub) => ev('SUBSTEP_REPLAYED', { repo, step: 'fixer', sub })),
    ...subRun(repo, 'fixer', 'after-tests'),
    ev('STEP_DONE', { repo, step: 'fixer' }),
    ev('CHECKPOINT', { repo, superstep: 4 }),
    ev('STEP_START', { repo, step: 'reviewer' }), ...subRun(repo, 'reviewer', 'llm-verdict'), ev('STEP_DONE', { repo, step: 'reviewer' }),
    ...stepEvents(repo, 'reporter'),
    ev('REPO_DONE', { repo, status: 'succeeded' }),
    ...cleanRepo('gamma'),
    ev('CYCLE_DONE', { cycle: 1 }),
  ];
}

const passingFake = () => REPOS.flatMap((repo) => [{ kind: 'planner', repo }, { kind: 'reviewer', repo }]);
const cleanState = () => ({ repos: REPOS, cycle: 2, index: 0, checkpoint: null, nextAt: 1 });

let fileCounter = 0;
function writeLines(entries) {
  const file = path.join(TMP, `file-${fileCounter++}.jsonl`);
  fs.writeFileSync(file, entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
  return file;
}

function writeJson(value) {
  const file = path.join(TMP, `file-${fileCounter++}.json`);
  fs.writeFileSync(file, JSON.stringify(value));
  return file;
}

function runPlug(args) {
  const r = spawnSync(process.execPath, [PLUG, ...args], { encoding: 'utf8', timeout: 20000 });
  return { code: r.status, lines: r.stdout.split('\n').filter(Boolean), stderr: r.stderr };
}

function verify({ events = passingLog(), state = cleanState(), fake = passingFake() } = {}) {
  const r = runPlug(['verify', writeLines(events), writeJson(state), fake ? writeLines(fake) : '-', REPOS.join(','), KILLED.repo, KILLED.step, KILLED.sub]);
  const byName = Object.fromEntries(r.lines.map((l) => { const [, status, name] = /^(PASS|FAIL) ([\w-]+):/.exec(l); return [name, status]; }));
  return { ...r, byName };
}

function assertOnlyFails(r, name) {
  assert.equal(r.byName[name], 'FAIL', `${name} should fail`);
  assert.deepEqual(Object.keys(r.byName).filter((n) => r.byName[n] === 'FAIL'), [name]);
  assert.equal(r.code, 1);
}

const indexOfEvent = (events, event, repo) => events.findIndex((e) => e.event === event && e.repo === repo);

/* ---------- verify ---------- */

test('verify: a full passing log passes every check', () => {
  const r = verify();
  assert.equal(r.code, 0, r.lines.join('\n'));
  assert.equal(r.lines.length, 7);
  assert.ok(r.lines.every((l) => l.startsWith('PASS ')));
  assert.ok(!r.lines.join('\n').includes(TMP), 'no absolute paths in output');
});

test('verify: the fake-ollama log may be omitted with "-"', () => {
  const r = verify({ fake: null });
  assert.equal(r.code, 0, r.lines.join('\n'));
});

test('verify: triage re-run after resume fails no-completed-step-redone', () => {
  const events = passingLog();
  const at = indexOfEvent(events, 'REPO_RESUME', KILLED.repo);
  events.splice(at + 1, 0, ...stepEvents(KILLED.repo, 'triage'));
  const r = verify({ events });
  assert.equal(r.byName['no-completed-step-redone'], 'FAIL');
  assert.equal(r.byName['resumed-at-same-step'], 'FAIL');
  assert.equal(r.code, 1);
});

test('verify: a repeated SUBSTEP_START of a finished sub-step fails substeps-replayed-not-rerun', () => {
  const events = passingLog();
  const at = events.findIndex((e) => e.event === 'SUBSTEP_REPLAYED' && e.sub === 'write-files');
  events.splice(at + 1, 0, subStart(KILLED.repo, KILLED.step, 'write-files'));
  assertOnlyFails(verify({ events }), 'substeps-replayed-not-rerun');
});

test('verify: a missing SUBSTEP_REPLAYED fails substeps-replayed-not-rerun', () => {
  const events = passingLog().filter((e) => !(e.event === 'SUBSTEP_REPLAYED' && e.sub === 'baseline-tests'));
  assertOnlyFails(verify({ events }), 'substeps-replayed-not-rerun');
});

test('verify: REPO_RESUME at a different step fails resume-point', () => {
  const events = passingLog();
  const resume = events[indexOfEvent(events, 'REPO_RESUME', KILLED.repo)];
  resume.current = { ...resume.current, step: 'planner', sub: 'llm-plan' };
  resume.nextNodeIds = ['night_shift_planner'];
  assert.equal(verify({ events }).byName['resume-point'], 'FAIL');
});

test('verify: a second planner call in the fake-ollama log fails model-calls-once', () => {
  const fake = [...passingFake(), { kind: 'planner', repo: KILLED.repo }];
  assertOnlyFails(verify({ fake }), 'model-calls-once');
});

test('verify: a second llm-plan SUBSTEP_START fails model-calls-once without a fake log', () => {
  const events = passingLog();
  events.splice(indexOfEvent(events, 'REPO_RESUME', KILLED.repo) + 1, 0, subStart(KILLED.repo, 'planner', 'llm-plan'));
  assert.equal(verify({ events, fake: null }).byName['model-calls-once'], 'FAIL');
});

test('verify: no CYCLE_DONE fails completed', () => {
  const events = passingLog().filter((e) => e.event !== 'CYCLE_DONE');
  assertOnlyFails(verify({ events }), 'completed');
});

test('verify: leftover checkpoint, current or journal in the state file fails completed', () => {
  for (const extra of [{ checkpoint: { superstep: 1 } }, { current: { repo: 'beta' } }, { journal: { '1:beta:fixer': { prepare: {} } } }]) {
    assertOnlyFails(verify({ state: { ...cleanState(), ...extra } }), 'completed');
  }
});

test('verify: a second REPO_START for a repo fails each-repo-started-once', () => {
  const events = passingLog();
  events.splice(indexOfEvent(events, 'REPO_START', 'gamma'), 0, ev('REPO_START', { repo: 'gamma' }));
  assertOnlyFails(verify({ events }), 'each-repo-started-once');
});

test('verify: restarting a finished repo fails no-completed-step-redone', () => {
  const events = passingLog();
  events.splice(indexOfEvent(events, 'REPO_RESUME', KILLED.repo) + 1, 0, ev('STEP_START', { repo: 'alpha', step: 'triage' }));
  assert.equal(verify({ events }).byName['no-completed-step-redone'], 'FAIL');
});

test('verify: a torn last line and a missing file do not crash', () => {
  const file = writeLines(passingLog());
  fs.appendFileSync(file, '{"ts":"2026-01-01T00:00');
  const r = runPlug(['verify', file, writeJson(cleanState()), '-', REPOS.join(','), KILLED.repo, KILLED.step, KILLED.sub]);
  assert.equal(r.code, 0, r.lines.join('\n'));
  const missing = runPlug(['verify', path.join(TMP, 'absent.jsonl'), path.join(TMP, 'absent.json'), '-', REPOS.join(','), KILLED.repo, KILLED.step, KILLED.sub]);
  assert.equal(missing.code, 1);
  assert.ok(!missing.lines.join('\n').includes(TMP));
});

/* ---------- wait-substep / inflight / excerpt ---------- */

test('wait-substep prints FOUND when the event already exists', () => {
  const r = runPlug(['wait-substep', writeLines(passingLog()), KILLED.repo, KILLED.step, KILLED.sub, '5']);
  assert.deepEqual(r.lines, ['FOUND']);
  assert.equal(r.code, 0);
});

test('wait-substep prints TIMEOUT and exits 3 when the event never appears (missing file too)', () => {
  const present = runPlug(['wait-substep', writeLines(passingLog()), KILLED.repo, 'reviewer', 'nonexistent', '1']);
  assert.deepEqual(present.lines, ['TIMEOUT']);
  assert.equal(present.code, 3);
  const missing = runPlug(['wait-substep', path.join(TMP, 'absent.jsonl'), KILLED.repo, KILLED.step, KILLED.sub, '1']);
  assert.deepEqual(missing.lines, ['TIMEOUT']);
  assert.equal(missing.code, 3);
});

test('wait-substep sees an event appended after it started polling', async () => {
  const file = path.join(TMP, 'late.jsonl');
  fs.writeFileSync(file, '{"event":"SUBSTEP_START"');
  const child = spawn(process.execPath, [PLUG, 'wait-substep', file, 'beta', 'fixer', 'prepare', '10'], { stdio: ['ignore', 'pipe', 'ignore'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  const exit = new Promise((resolve) => child.on('exit', resolve));
  await new Promise((resolve) => setTimeout(resolve, 200));
  fs.writeFileSync(file, `${JSON.stringify(subDone('beta', 'fixer', 'prepare'))}\n`);
  assert.equal(await exit, 0);
  assert.equal(out.trim(), 'FOUND');
});

test('inflight prints the recorded sub-steps, or NO_INFLIGHT with exit 4', () => {
  const state = { cycle: 1, current: { cycle: 1, repo: 'beta', step: 'fixer', sub: 'write-files' }, journal: { '1:beta:fixer': { prepare: {}, 'baseline-tests': {} }, '1:beta:planner': { 'llm-plan': {} } } };
  const r = runPlug(['inflight', writeJson(state)]);
  assert.deepEqual(r.lines, ['repo=beta step=fixer sub=write-files journal=prepare,baseline-tests']);
  assert.equal(r.code, 0);
  const none = runPlug(['inflight', writeJson(cleanState())]);
  assert.deepEqual(none.lines, ['NO_INFLIGHT']);
  assert.equal(none.code, 4);
});

test('excerpt prints compact lines from the first STEP_START through REPO_DONE, skipping noise', () => {
  const r = runPlug(['excerpt', writeLines(passingLog()), KILLED.repo]);
  assert.equal(r.code, 0);
  assert.match(r.lines[0], /^\S+ STEP_START repo=beta step=triage$/);
  assert.match(r.lines[r.lines.length - 1], /^\S+ REPO_DONE repo=beta$/);
  assert.ok(r.lines.some((l) => / REPO_RESUME repo=beta$/.test(l)));
  assert.ok(r.lines.some((l) => / SUBSTEP_REPLAYED repo=beta step=fixer sub=write-files$/.test(l)));
  assert.ok(!r.lines.some((l) => /STEP_INPUT|CHECKPOINT|alpha|gamma/.test(l)));
});

test('unknown commands print usage and exit 2', () => {
  const r = runPlug(['bogus']);
  assert.equal(r.code, 2);
  assert.ok(r.lines[0].startsWith('usage:'));
});

/* ---------- fake_ollama ---------- */

function startFake(logFile) {
  const child = spawn(process.execPath, [FAKE, '--log', logFile, '--port', '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const port = new Promise((resolve, reject) => {
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d;
      const m = /^PORT=(\d+)\n/.exec(buf);
      if (m) resolve({ port: Number(m[1]), stdout: buf });
    });
    child.on('error', reject);
    child.on('exit', () => reject(new Error('fake_ollama exited early')));
  });
  return { child, port };
}

const generate = (port, body) => fetch(`http://127.0.0.1:${port}/api/generate`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

test('fake_ollama serves planner and reviewer replies, logs each request, and exits on SIGTERM', async () => {
  const logFile = path.join(TMP, 'fake.log');
  const { child, port: portPromise } = startFake(logFile);
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  try {
    const { port, stdout } = await portPromise;
    assert.equal(stdout, `PORT=${port}\n`);

    const plannerRes = await generate(port, { model: 'm-plan', prompt: 'You are a careful maintenance planner. path scratch/alpha-1/README.md', stream: false });
    assert.equal(plannerRes.status, 200);
    const plannerBody = await plannerRes.json();
    assert.equal(plannerBody.model, 'm-plan');
    assert.equal(plannerBody.prompt_eval_count, 10);
    assert.equal(plannerBody.eval_count, 10);
    assert.equal(plannerBody.done, true);
    const plan = parsePlan(plannerBody.response);
    assert.equal(plan.summary, 'fix stale README path');
    assert.deepEqual(plan.steps, [{ classification: 'safe', type: 'readme-path', file: 'README.md', from: 'src/old_tool.py', to: 'src/tool.py' }]);

    const reviewerRes = await generate(port, { model: 'm-rev', prompt: 'You are a strict code reviewer. nothing about repos here' });
    const verdict = parseVerdict(await reviewerRes.json());
    assert.deepEqual(verdict, { decision: 'keep', reason: 'README path fix matches the plan and tests pass' });

    assert.equal((await generate(port, { model: 'm', prompt: 'something else' })).status, 400);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/tags`)).status, 404);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/generate`)).status, 404);

    const lines = fs.readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines.length, 2);
    assert.deepEqual(lines.map(({ kind, repo }) => ({ kind, repo })), [{ kind: 'planner', repo: 'alpha-1' }, { kind: 'reviewer', repo: null }]);
    assert.ok(lines.every((l) => !Number.isNaN(Date.parse(l.ts))));
  } finally {
    child.kill('SIGTERM');
  }
  assert.deepEqual(await exited, { code: 0, signal: null });
});

test('fake_ollama rejects missing --log with exit 2', () => {
  const r = spawnSync(process.execPath, [FAKE], { encoding: 'utf8', timeout: 10000 });
  assert.equal(r.status, 2);
  assert.equal(r.stdout, '');
});
