In this repository (CommonJS, Node 22+, tests via `node --test test/*.test.js`), create ONE new module `crew/journal.js` and its test file `test/journal.test.js`. Touch no other file.

Purpose: crash-safe sub-step journal. The Omega workflow checkpoint already records finished workflow steps; this journal records finished SUB-steps inside one long step (a planner LLM call, a fixer file write, ...) so that after a `kill -9` and restart the in-flight step skips the sub-steps that already finished instead of redoing them.

API (export all with `module.exports`):

1. `createJournal({ entries, onChange, onEvent, pauseMs })` returns `{ step, has, names }`.
   - `entries`: a plain object that is mutated in place and is owned by the caller (the caller persists it, e.g. inside an atomic state file). Default `{}`.
   - `onChange()`: optional sync callback, called right after a new sub-step result was recorded in `entries` (the caller saves state to disk there, so the result is durable before the next side effect).
   - `onEvent(name, data)`: optional sync callback for logging. Events: `SUBSTEP_START` {sub}, `SUBSTEP_DONE` {sub, ms}, `SUBSTEP_REPLAYED` {sub, at}.
   - `pauseMs`: optional non-negative number; after a freshly executed sub-step is recorded and `SUBSTEP_DONE` emitted, wait that many ms (a deliberate window for crash testing and filming). Never wait on replayed sub-steps.
   - `step(name, fn)` async. `name` must be a non-empty string without control characters, else throw TypeError. If `entries` already has own property `name`: emit `SUBSTEP_REPLAYED`, return a deep clone (`structuredClone`) of the recorded `result`, do NOT call `fn`. Otherwise emit `SUBSTEP_START`, `await fn()`, normalise the result with `JSON.parse(JSON.stringify(result ?? null))` (so only JSON-safe data is recorded; if `fn` returns undefined record null), store `entries[name] = { result, at: new Date().toISOString() }`, call `onChange()`, emit `SUBSTEP_DONE`, apply `pauseMs`, return a deep clone of the result. If `fn` throws or rejects, record NOTHING and rethrow the original error (a failed sub-step must run again next time). Use `Object.hasOwn`, never plain property reads, so names like `__proto__` or `constructor` are safe (also reject `__proto__` with TypeError).
   - `has(name)`: boolean, whether `name` is recorded. `names()`: array of recorded names in insertion order.
2. `noopJournal`: an object with the same `step(name, fn)` shape that just calls `fn()` (and `has` always false, `names` returns []). Used when no journal is injected.
3. `journalKey(cycle, repo, stage)`: returns the string `${cycle}:${repo}:${stage}`; throw TypeError if repo or stage is not a non-empty string or cycle is not a positive integer.
4. `entriesFor(state, key)`: ensures `state.journal` is a plain object and `state.journal[key]` is a plain object (create with `Object.create(null)`-free normal `{}`), and returns the latter. Reject keys `__proto__`.
5. `dropJournal(state, cycle, repo)`: delete every key in `state.journal` that starts with `${cycle}:${repo}:`; no-op if there is no journal.

Code quality: strict mode, small functions, no duplicated blocks, no hardcoded secrets, no `eval`, no personal data or absolute user paths. Comments only where they explain WHY.

Tests in `test/journal.test.js` with `node:test` and `node:assert/strict` covering: first run executes fn and records; second createJournal over the same `entries` replays without calling fn (count calls); result is deep-cloned (mutating the returned value does not change entries); a throwing fn records nothing and the next call runs fn again; onChange is called once per fresh sub-step and never on replay; event order START then DONE, and REPLAYED on replay; undefined result recorded as null; invalid names rejected including `__proto__`; pauseMs only delays fresh sub-steps (use a small pauseMs like 30 and check elapsed >= 25ms fresh, and replay is faster); simulated crash/restart: write `entries` to a temp-dir JSON file via `JSON.stringify` after each onChange, build a NEW entries object by `JSON.parse` of the file, and show the replay skips finished sub-steps while running the unfinished one; `journalKey`, `entriesFor`, `dropJournal` behave as specified.

Finish by running `node --check crew/journal.js` and `node --test test/journal.test.js` and report the exact output.
