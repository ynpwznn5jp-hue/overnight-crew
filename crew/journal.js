'use strict';

// Crash-safe sub-step journal: records finished sub-steps of one long workflow
// step so a restarted run replays them instead of redoing the side effects.

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertSafeName(name, label) {
  if (typeof name !== 'string' || name === '' || CONTROL_CHARS.test(name)) {
    throw new TypeError(`${label} must be a non-empty string without control characters`);
  }
  // "__proto__" would hit the prototype setter instead of creating an own key.
  if (name === '__proto__') throw new TypeError(`${label} must not be "__proto__"`);
}

function assertNonEmptyString(value, label) {
  if (typeof value !== 'string' || value === '') throw new TypeError(`${label} must be a non-empty string`);
}

function normalise(result) {
  return JSON.parse(JSON.stringify(result ?? null));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function validateOptions({ entries = {}, onChange, onEvent, pauseMs }) {
  if (!isPlainObject(entries)) throw new TypeError('entries must be a plain object');
  for (const [label, fn] of [['onChange', onChange], ['onEvent', onEvent]]) {
    if (fn !== undefined && typeof fn !== 'function') throw new TypeError(`${label} must be a function`);
  }
  if (pauseMs !== undefined && !(Number.isFinite(pauseMs) && pauseMs >= 0)) {
    throw new TypeError('pauseMs must be a non-negative number');
  }
}

function createJournal(options = {}) {
  validateOptions(options);
  const { entries = {}, onChange, onEvent, pauseMs = 0 } = options;
  const emit = (name, data) => { if (onEvent) onEvent(name, data); };

  async function runFresh(name, fn) {
    emit('SUBSTEP_START', { sub: name });
    const started = Date.now();
    const result = normalise(await fn());
    entries[name] = { result, at: new Date().toISOString() };
    if (onChange) onChange();
    emit('SUBSTEP_DONE', { sub: name, ms: Date.now() - started });
    if (pauseMs > 0) await sleep(pauseMs);
    return structuredClone(result);
  }

  async function step(name, fn) {
    assertSafeName(name, 'sub-step name');
    if (Object.hasOwn(entries, name)) {
      const recorded = entries[name];
      emit('SUBSTEP_REPLAYED', { sub: name, at: recorded.at });
      return structuredClone(recorded.result);
    }
    return runFresh(name, fn);
  }

  return {
    step,
    has: (name) => Object.hasOwn(entries, name),
    names: () => Object.keys(entries),
  };
}

const noopJournal = {
  step: async (name, fn) => fn(),
  has: () => false,
  names: () => [],
};

function journalKey(cycle, repo, stage) {
  if (!Number.isInteger(cycle) || cycle < 1) throw new TypeError('cycle must be a positive integer');
  assertNonEmptyString(repo, 'repo');
  assertNonEmptyString(stage, 'stage');
  return `${cycle}:${repo}:${stage}`;
}

function entriesFor(state, key) {
  assertSafeName(key, 'journal key');
  if (!isPlainObject(state.journal)) state.journal = {};
  if (!Object.hasOwn(state.journal, key) || !isPlainObject(state.journal[key])) state.journal[key] = {};
  return state.journal[key];
}

function dropJournal(state, cycle, repo) {
  if (!isPlainObject(state.journal)) return;
  const prefix = `${cycle}:${repo}:`;
  for (const key of Object.keys(state.journal)) {
    if (key.startsWith(prefix)) delete state.journal[key];
  }
}

module.exports = { createJournal, noopJournal, journalKey, entriesFor, dropJournal };
