'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

test('triage module exports its scratch-repo runner', () => {
  assert.equal(typeof require('../crew/triage').runTriage, 'function');
});
test('planner module exports planFindings', () => {
  assert.equal(typeof require('../crew/planner').planFindings, 'function');
});
test('fixer module exports applySafeFixes', () => {
  assert.equal(typeof require('../crew/fixer').applySafeFixes, 'function');
});
test('reviewer module exports reviewChanges', () => {
  assert.equal(typeof require('../crew/reviewer').reviewChanges, 'function');
});
test('reporter module exports writeMorningReport', () => {
  assert.equal(typeof require('../crew/reporter').writeMorningReport, 'function');
});
test('orchestrator module exports main', () => {
  assert.equal(typeof require('../crew/orchestrator').main, 'function');
});
