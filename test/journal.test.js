'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createJournal, noopJournal, journalKey, entriesFor, dropJournal } = require('../crew/journal');

function counter(result) {
  const fn = async () => { fn.calls += 1; return result; };
  fn.calls = 0;
  return fn;
}

test('first run executes fn and records the result', async () => {
  const entries = {};
  const journal = createJournal({ entries });
  const fn = counter({ a: 1 });
  assert.deepEqual(await journal.step('plan', fn), { a: 1 });
  assert.equal(fn.calls, 1);
  assert.deepEqual(entries.plan.result, { a: 1 });
  assert.match(entries.plan.at, /^\d{4}-\d\d-\d\dT/);
  assert.equal(journal.has('plan'), true);
  assert.deepEqual(journal.names(), ['plan']);
});

test('a second journal over the same entries replays without calling fn', async () => {
  const entries = {};
  await createJournal({ entries }).step('plan', counter({ a: 1 }));
  const fn = counter({ a: 2 });
  assert.deepEqual(await createJournal({ entries }).step('plan', fn), { a: 1 });
  assert.equal(fn.calls, 0);
});

test('results are deep-cloned on fresh and replayed returns', async () => {
  const entries = {};
  const journal = createJournal({ entries });
  const fresh = await journal.step('s', async () => ({ list: [1] }));
  fresh.list.push(2);
  assert.deepEqual(entries.s.result, { list: [1] });
  const replayed = await journal.step('s', counter(null));
  replayed.list.push(3);
  assert.deepEqual(entries.s.result, { list: [1] });
});

test('a throwing fn records nothing and runs again next time', async () => {
  const entries = {};
  const journal = createJournal({ entries, onChange: () => { throw new Error('must not be called'); } });
  const boom = new Error('boom');
  await assert.rejects(journal.step('s', async () => { throw boom; }), (err) => err === boom);
  assert.deepEqual(entries, {});
  assert.equal(journal.has('s'), false);
  const fn = counter('ok');
  const again = createJournal({ entries });
  assert.equal(await again.step('s', fn), 'ok');
  assert.equal(fn.calls, 1);
});

test('a synchronously throwing fn also records nothing', async () => {
  const entries = {};
  await assert.rejects(createJournal({ entries }).step('s', () => { throw new RangeError('sync'); }), RangeError);
  assert.deepEqual(entries, {});
});

test('onChange fires once per fresh sub-step and never on replay', async () => {
  const entries = {};
  let changes = 0;
  const onChange = () => { changes += 1; };
  const journal = createJournal({ entries, onChange });
  await journal.step('a', counter(1));
  await journal.step('b', counter(2));
  assert.equal(changes, 2);
  await createJournal({ entries, onChange }).step('a', counter(9));
  await journal.step('b', counter(9));
  assert.equal(changes, 2);
});

test('onChange sees the recorded entry before SUBSTEP_DONE', async () => {
  const entries = {};
  const seen = [];
  const journal = createJournal({
    entries,
    onChange: () => seen.push(['change', Object.hasOwn(entries, 's')]),
    onEvent: (name) => seen.push([name]),
  });
  await journal.step('s', counter(1));
  assert.deepEqual(seen, [['SUBSTEP_START'], ['change', true], ['SUBSTEP_DONE']]);
});

test('events: START then DONE when fresh, REPLAYED on replay', async () => {
  const entries = {};
  const events = [];
  const onEvent = (name, data) => events.push({ name, data });
  await createJournal({ entries, onEvent }).step('s', counter(1));
  assert.deepEqual(events.map((e) => e.name), ['SUBSTEP_START', 'SUBSTEP_DONE']);
  assert.deepEqual(events[0].data, { sub: 's' });
  assert.equal(events[1].data.sub, 's');
  assert.ok(Number.isFinite(events[1].data.ms) && events[1].data.ms >= 0);

  events.length = 0;
  await createJournal({ entries, onEvent }).step('s', counter(1));
  assert.deepEqual(events, [{ name: 'SUBSTEP_REPLAYED', data: { sub: 's', at: entries.s.at } }]);
});

test('an undefined result is recorded as null and JSON-normalised', async () => {
  const entries = {};
  const journal = createJournal({ entries });
  assert.equal(await journal.step('none', async () => undefined), null);
  assert.equal(entries.none.result, null);
  const result = await journal.step('json', async () => ({ d: new Date(0), skip: undefined }));
  assert.deepEqual(result, { d: '1970-01-01T00:00:00.000Z' });
});

test('invalid sub-step names are rejected, including __proto__', async () => {
  const entries = {};
  const journal = createJournal({ entries });
  const fn = counter(1);
  for (const bad of ['', '__proto__', 'a\nb', 'a\u0000b', 'a\u007fb', 42, null, undefined, {}]) {
    await assert.rejects(journal.step(bad, fn), TypeError, `name ${String(bad)}`);
  }
  assert.equal(fn.calls, 0);
  assert.deepEqual(Object.keys(entries), []);
});

test('names like constructor and toString are safe', async () => {
  const entries = {};
  const journal = createJournal({ entries });
  assert.equal(journal.has('constructor'), false);
  const fn = counter('x');
  await journal.step('constructor', fn);
  await journal.step('toString', fn);
  assert.equal(fn.calls, 2);
  assert.deepEqual(journal.names(), ['constructor', 'toString']);
  assert.equal(await journal.step('constructor', fn), 'x');
  assert.equal(fn.calls, 2);
});

test('names() keeps insertion order', async () => {
  const journal = createJournal();
  for (const name of ['c', 'a', 'b']) await journal.step(name, counter(name));
  assert.deepEqual(journal.names(), ['c', 'a', 'b']);
});

test('invalid options are rejected', () => {
  assert.throws(() => createJournal({ entries: [] }), TypeError);
  assert.throws(() => createJournal({ onChange: 'x' }), TypeError);
  assert.throws(() => createJournal({ pauseMs: -1 }), TypeError);
  assert.throws(() => createJournal({ pauseMs: Number.NaN }), TypeError);
});

test('pauseMs only delays fresh sub-steps', async () => {
  const entries = {};
  const journal = createJournal({ entries, pauseMs: 30 });
  const t0 = process.hrtime.bigint();
  await journal.step('s', counter(1));
  const freshMs = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.ok(freshMs >= 25, `fresh took ${freshMs}ms`);

  const t1 = process.hrtime.bigint();
  await journal.step('s', counter(1));
  const replayMs = Number(process.hrtime.bigint() - t1) / 1e6;
  assert.ok(replayMs < freshMs && replayMs < 25, `replay took ${replayMs}ms`);
});

test('pause happens after the result is recorded and DONE is emitted', async () => {
  const entries = {};
  let done = 0;
  const journal = createJournal({ entries, pauseMs: 30, onEvent: (name) => { if (name === 'SUBSTEP_DONE') done = Date.now(); } });
  await journal.step('s', counter(1));
  assert.ok(Date.now() - done >= 25);
});

test('noopJournal just runs fn', async () => {
  const fn = counter({ v: 1 });
  assert.deepEqual(await noopJournal.step('s', fn), { v: 1 });
  assert.deepEqual(await noopJournal.step('s', fn), { v: 1 });
  assert.equal(fn.calls, 2);
  assert.equal(noopJournal.has('s'), false);
  assert.deepEqual(noopJournal.names(), []);
});

test('crash and restart replays finished sub-steps and runs the unfinished one', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state.json');

  const entries = {};
  const journal = createJournal({ entries, onChange: () => fs.writeFileSync(file, JSON.stringify(entries)) });
  await journal.step('plan', counter({ plan: ['a', 'b'] }));
  await journal.step('write-a', counter({ wrote: 'a' }));
  // Simulated kill -9 here: "write-b" never finished, so it was never persisted.

  const restored = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(Object.keys(restored), ['plan', 'write-a']);
  const events = [];
  const resumed = createJournal({ entries: restored, onEvent: (name, data) => events.push(`${name}:${data.sub}`) });
  const fns = { plan: counter(null), 'write-a': counter(null), 'write-b': counter({ wrote: 'b' }) };
  const results = [];
  for (const name of ['plan', 'write-a', 'write-b']) results.push(await resumed.step(name, fns[name]));

  assert.deepEqual(results, [{ plan: ['a', 'b'] }, { wrote: 'a' }, { wrote: 'b' }]);
  assert.deepEqual([fns.plan.calls, fns['write-a'].calls, fns['write-b'].calls], [0, 0, 1]);
  assert.deepEqual(events, [
    'SUBSTEP_REPLAYED:plan',
    'SUBSTEP_REPLAYED:write-a',
    'SUBSTEP_START:write-b',
    'SUBSTEP_DONE:write-b',
  ]);
  assert.deepEqual(resumed.names(), ['plan', 'write-a', 'write-b']);
});

test('journalKey joins cycle, repo and stage and validates input', () => {
  assert.equal(journalKey(3, 'org/repo', 'fix'), '3:org/repo:fix');
  for (const cycle of [0, -1, 1.5, '1', null, undefined]) {
    assert.throws(() => journalKey(cycle, 'r', 's'), TypeError);
  }
  for (const bad of ['', null, 5, undefined]) {
    assert.throws(() => journalKey(1, bad, 's'), TypeError);
    assert.throws(() => journalKey(1, 'r', bad), TypeError);
  }
});

test('entriesFor creates and returns the per-key plain object', () => {
  const state = {};
  const entries = entriesFor(state, '1:r:s');
  assert.deepEqual(state, { journal: { '1:r:s': {} } });
  entries.x = 1;
  assert.equal(entriesFor(state, '1:r:s'), entries);
  assert.notEqual(entriesFor(state, '1:r:t'), entries);
});

test('entriesFor repairs non-object journals and rejects unsafe keys', () => {
  const state = { journal: 'broken' };
  assert.deepEqual(entriesFor(state, 'k'), {});
  assert.equal(Object.getPrototypeOf(state.journal), Object.prototype);
  state.journal.k = [];
  assert.deepEqual(entriesFor(state, 'k'), {});
  assert.throws(() => entriesFor({}, '__proto__'), TypeError);
  assert.throws(() => entriesFor({}, ''), TypeError);
  const constructorEntries = entriesFor({}, 'constructor');
  assert.deepEqual(constructorEntries, {});
});

test('dropJournal removes only keys of the given cycle and repo', () => {
  const state = { journal: { '1:a:x': {}, '1:a:y': {}, '1:ab:x': {}, '2:a:x': {}, '11:a:x': {} } };
  dropJournal(state, 1, 'a');
  assert.deepEqual(Object.keys(state.journal), ['1:ab:x', '2:a:x', '11:a:x']);
});

test('dropJournal is a no-op without a journal', () => {
  const state = { other: 1 };
  dropJournal(state, 1, 'a');
  assert.deepEqual(state, { other: 1 });
});
