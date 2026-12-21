'use strict';
/**
 * Assertion engine for the kill -9 resume test. Reads the orchestrator JSONL log, the orchestrator state file and
 * (optionally) the fake Ollama log; prints plain lines only and never prints absolute paths.
 *
 *   node scripts/plug_check.js wait-substep <orchestrator.jsonl> <repo> <step> <sub> <timeoutSec>
 *   node scripts/plug_check.js inflight <state.json>
 *   node scripts/plug_check.js verify <orchestrator.jsonl> <state.json> <fake-ollama.log|-> <repo,repo,repo> <killedRepo> <killedStep> <killedSub>
 *   node scripts/plug_check.js excerpt <orchestrator.jsonl> <killedRepo>
 */
const fs = require('node:fs');

const POLL_MS = 50;
const EXIT = { ok: 0, fail: 1, usage: 2, timeout: 3, noInflight: 4 };
const EXCERPT_SKIP = new Set(['STEP_INPUT', 'CHECKPOINT']);

/* ---------- file readers ---------- */

/** Parse JSON lines, ignoring unparsable (e.g. torn) lines; a missing file yields no events. */
function parseLines(text) {
  const events = [];
  for (const line of text.split('\n')) {
    try {
      const value = JSON.parse(line);
      if (value && typeof value === 'object') events.push(value);
    } catch { /* torn or blank line */ }
  }
  return events;
}

function readLines(file) {
  try { return parseLines(fs.readFileSync(file, 'utf8')); } catch { return []; }
}

function readState(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return value && typeof value === 'object' ? value : null;
  } catch { return null; }
}

/* ---------- event helpers ---------- */

const is = (event, repo, step) => (e) => e.event === event
  && (repo === undefined || e.repo === repo)
  && (step === undefined || e.step === step);

const countOf = (events, pred) => events.filter(pred).length;
const uniq = (values) => [...new Set(values)];
const list = (values) => (values.length ? values.join(',') : 'none');

function hasSubstepDone(events, repo, step, sub) {
  return events.some((e) => e.event === 'SUBSTEP_DONE' && e.repo === repo && e.step === step && e.sub === sub);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Poll the JSONL until the SUBSTEP_DONE event exists; resolves false after timeoutSec. */
async function waitForSubstep(file, repo, step, sub, timeoutSec) {
  const deadline = Date.now() + timeoutSec * 1000;
  for (;;) {
    if (hasSubstepDone(readLines(file), repo, step, sub)) return true;
    if (Date.now() >= deadline) return false;
    await sleep(POLL_MS);
  }
}

/* ---------- inflight ---------- */

function journalNames(state, current) {
  const key = `${state.cycle}:${current.repo}:${current.step}`;
  const entries = state.journal && state.journal[key];
  return entries && typeof entries === 'object' ? Object.keys(entries) : [];
}

/** One summary line for the in-flight work recorded in the state file, or null when nothing is in flight. */
function inflightLine(state) {
  const current = state && state.current;
  if (!current) return null;
  return `repo=${current.repo} step=${current.step} sub=${current.sub || '-'} journal=${journalNames(state, current).join(',')}`;
}

/* ---------- verify checks ---------- */

function splitAtResume(events, killed) {
  const at = events.findIndex(is('REPO_RESUME', killed.repo));
  return at < 0 ? { before: events, after: [] } : { before: events.slice(0, at), after: events.slice(at + 1) };
}

function makeContext({ events, state, fakeLog, repos, killed }) {
  return { events, state, fakeLog, repos, killed, ...splitAtResume(events, killed) };
}

const result = (ok, detail) => ({ ok, detail });

function checkResumePoint({ events, killed }) {
  const resumes = events.filter(is('REPO_RESUME', killed.repo));
  if (resumes.length !== 1) return result(false, `expected exactly 1 REPO_RESUME for ${killed.repo}, found ${resumes.length}`);
  const current = resumes[0].current || {};
  const nodes = Array.isArray(resumes[0].nextNodeIds) ? resumes[0].nextNodeIds.map(String) : [];
  const ok = current.step === killed.step && current.sub === killed.sub
    && nodes.length > 0 && nodes.some((n) => n.includes(killed.step));
  return result(ok, `current=${current.step || '-'}/${current.sub || '-'} nextNodeIds=${list(nodes)}`);
}

function checkResumedAtSameStep({ after, killed }) {
  const first = after.find(is('STEP_START'));
  if (!first) return result(false, 'no STEP_START after resume');
  return result(first.repo === killed.repo && first.step === killed.step, `first STEP_START after resume: ${first.repo}/${first.step}`);
}

function checkNoCompletedStepRedone({ before, after, killed }) {
  const doneSteps = new Set(before.filter(is('STEP_DONE', killed.repo)).map((e) => e.step));
  const finished = new Set(before.filter(is('REPO_DONE')).map((e) => e.repo));
  const redone = after.filter(is('STEP_START', killed.repo)).map((e) => e.step).filter((s) => doneSteps.has(s));
  const restarted = after.filter(is('STEP_START')).map((e) => e.repo).filter((r) => finished.has(r));
  const detail = `completed=${list([...doneSteps])} redone=${list(uniq(redone))} restartedFinishedRepos=${list(uniq(restarted))}`;
  return result(redone.length === 0 && restarted.length === 0, detail);
}

function subEvents(events, killed, name) {
  return events.filter((e) => e.event === name && e.repo === killed.repo && e.step === killed.step);
}

function checkSubstepsReplayed({ events, before, after, killed }) {
  const doneBefore = uniq(subEvents(before, killed, 'SUBSTEP_DONE').map((e) => e.sub));
  const replayed = new Set(subEvents(after, killed, 'SUBSTEP_REPLAYED').map((e) => e.sub));
  const starts = subEvents(events, killed, 'SUBSTEP_START').map((e) => e.sub);
  const doneAfter = subEvents(after, killed, 'SUBSTEP_DONE').map((e) => e.sub);
  const notReplayed = doneBefore.filter((s) => !replayed.has(s));
  const rerun = doneBefore.filter((s) => starts.filter((x) => x === s).length > 1 || doneAfter.includes(s));
  const fresh = uniq(subEvents(after, killed, 'SUBSTEP_START').map((e) => e.sub)).filter((s) => !doneBefore.includes(s));
  const notOnce = fresh.filter((s) => doneAfter.filter((x) => x === s).length !== 1);
  const ok = !notReplayed.length && !rerun.length && !notOnce.length;
  return result(ok, `replayed=${list(doneBefore.filter((s) => replayed.has(s)))} missingReplay=${list(notReplayed)} rerun=${list(rerun)} finishedAfter=${list(fresh.filter((s) => !notOnce.includes(s)))} notDoneOnce=${list(notOnce)}`);
}

function checkEachRepoStartedOnce({ events, repos, killed }) {
  const problems = [];
  for (const repo of repos) {
    const starts = countOf(events, is('REPO_START', repo));
    const resumes = countOf(events, is('REPO_RESUME', repo));
    const wantResumes = repo === killed.repo ? 1 : 0;
    if (starts !== 1 || resumes !== wantResumes) problems.push(`${repo}(start=${starts},resume=${resumes})`);
  }
  return result(problems.length === 0, problems.length ? `unexpected counts: ${problems.join(' ')}` : `${repos.length} repos, one start each, one resume for ${killed.repo}`);
}

function checkModelCallsOnce({ events, fakeLog, repos }) {
  const problems = [];
  const planStarts = events.filter((e) => e.event === 'SUBSTEP_START' && e.sub === 'llm-plan');
  for (const repo of repos) {
    const n = planStarts.filter((e) => e.repo === repo).length;
    if (n !== 1) problems.push(`${repo} llm-plan starts=${n}`);
    const planned = fakeLog ? countOf(fakeLog, (l) => l.kind === 'planner' && l.repo === repo) : 1;
    if (planned !== 1) problems.push(`${repo} planner served=${planned}`);
  }
  // Reviewer prompts carry no repo name, so the fake server can only count them in total.
  const reviews = fakeLog ? countOf(fakeLog, (l) => l.kind === 'reviewer') : repos.length;
  if (reviews !== repos.length) problems.push(`reviewer served=${reviews}, expected ${repos.length}`);
  const scope = fakeLog ? 'journal and fake-ollama log' : 'journal only';
  return result(problems.length === 0, problems.length ? problems.join('; ') : `one model call per repo (${scope})`);
}

function checkCompleted({ events, state, repos }) {
  const problems = [];
  for (const repo of repos) {
    const done = events.filter(is('REPO_DONE', repo));
    if (!done.some((e) => e.status === 'succeeded')) problems.push(`${repo} not succeeded`);
  }
  if (!events.some(is('CYCLE_DONE'))) problems.push('no CYCLE_DONE');
  if (!state) problems.push('state file unreadable');
  else {
    // A fresh post-cycle state omits `current`, so a missing key counts as null.
    if (state.checkpoint != null) problems.push('checkpoint not null');
    if (state.current != null) problems.push('current not null');
    if (state.journal && Object.keys(state.journal).length) problems.push('journal not empty');
  }
  return result(problems.length === 0, problems.length ? problems.join('; ') : 'all repos succeeded, cycle done, state clean');
}

const CHECKS = [
  ['resume-point', checkResumePoint],
  ['resumed-at-same-step', checkResumedAtSameStep],
  ['no-completed-step-redone', checkNoCompletedStepRedone],
  ['substeps-replayed-not-rerun', checkSubstepsReplayed],
  ['each-repo-started-once', checkEachRepoStartedOnce],
  ['model-calls-once', checkModelCallsOnce],
  ['completed', checkCompleted],
];

/** Run every named check; returns [{name, ok, detail}]. */
function runChecks(input) {
  const ctx = makeContext(input);
  return CHECKS.map(([name, check]) => ({ name, ...check(ctx) }));
}

const formatCheck = (c) => `${c.ok ? 'PASS' : 'FAIL'} ${c.name}: ${c.detail}`;

/* ---------- excerpt ---------- */

function excerptEvents(events, repo) {
  const start = events.findIndex(is('STEP_START', repo));
  if (start < 0) return [];
  const rest = events.slice(start);
  const end = rest.findIndex(is('REPO_DONE', repo));
  return (end < 0 ? rest : rest.slice(0, end + 1)).filter((e) => !EXCERPT_SKIP.has(e.event));
}

function formatEvent(e) {
  const fields = ['repo', 'step', 'sub'].filter((k) => e[k] !== undefined && e[k] !== null).map((k) => `${k}=${e[k]}`);
  return [e.ts, e.event, ...fields].filter(Boolean).join(' ');
}

/* ---------- CLI ---------- */

const USAGE = [
  'usage: plug_check.js wait-substep <orchestrator.jsonl> <repo> <step> <sub> <timeoutSec>',
  '       plug_check.js inflight <state.json>',
  '       plug_check.js verify <orchestrator.jsonl> <state.json> <fake-ollama.log|-> <repo,repo,repo> <killedRepo> <killedStep> <killedSub>',
  '       plug_check.js excerpt <orchestrator.jsonl> <killedRepo>',
];

async function cmdWaitSubstep([file, repo, step, sub, timeout], print) {
  const timeoutSec = Number(timeout);
  if (!Number.isFinite(timeoutSec) || timeoutSec < 0) return null;
  const found = await waitForSubstep(file, repo, step, sub, timeoutSec);
  print(found ? 'FOUND' : 'TIMEOUT');
  return found ? EXIT.ok : EXIT.timeout;
}

function cmdInflight([file], print) {
  const line = inflightLine(readState(file));
  print(line === null ? 'NO_INFLIGHT' : line);
  return line === null ? EXIT.noInflight : EXIT.ok;
}

function cmdVerify([logFile, stateFile, fakeFile, repoCsv, repo, step, sub], print) {
  const repos = String(repoCsv).split(',').filter(Boolean);
  const checks = runChecks({
    events: readLines(logFile), state: readState(stateFile), fakeLog: fakeFile === '-' ? null : readLines(fakeFile),
    repos, killed: { repo, step, sub },
  });
  checks.forEach((c) => print(formatCheck(c)));
  return checks.every((c) => c.ok) ? EXIT.ok : EXIT.fail;
}

function cmdExcerpt([file, repo], print) {
  excerptEvents(readLines(file), repo).forEach((e) => print(formatEvent(e)));
  return EXIT.ok;
}

const COMMANDS = {
  'wait-substep': { arity: 5, run: cmdWaitSubstep },
  inflight: { arity: 1, run: cmdInflight },
  verify: { arity: 7, run: cmdVerify },
  excerpt: { arity: 2, run: cmdExcerpt },
};

/** Run the CLI; returns the exit code. `print` receives one output line at a time. */
async function main(argv, print = (line) => process.stdout.write(`${line}\n`)) {
  const [name, ...args] = argv;
  const cmd = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : null;
  const code = cmd && args.length === cmd.arity ? await cmd.run(args, print) : null;
  if (code !== null) return code;
  USAGE.forEach(print);
  return EXIT.usage;
}

module.exports = {
  EXIT, parseLines, readLines, readState, hasSubstepDone, waitForSubstep, inflightLine,
  runChecks, formatCheck, excerptEvents, formatEvent, main,
};

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, () => {
    process.stderr.write('plug_check: unexpected error\n');
    process.exitCode = EXIT.usage;
  });
}
