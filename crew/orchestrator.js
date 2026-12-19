'use strict';
/**
 * Night Shift orchestrator: Omega AgentWorkflowRunner workflow (triage -> planner -> fixer -> reviewer -> reporter)
 * run per configured scratch repo, one cycle every N minutes. Only ./scratch copies are touched; state and logs go
 * to ./checkpoints (gitignored). State is saved atomically (tmp + rename) at every Omega checkpoint and resumed after a kill.
 *
 *   node crew/orchestrator.js --repos a,b,c [--interval-min 25] [--once]
	 *   (exactly 3 distinct names; interval must be 20-30 minutes; --once runs a single cycle and exits)
 *   (env: NIGHT_SHIFT_REPOS, NIGHT_SHIFT_INTERVAL_MIN)
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
function runPaths(root, runDir) {
  const dir = runDir ? path.resolve(root, runDir) : path.join(root, 'checkpoints');
  return { dir, state: path.join(dir, 'orchestrator-state.json'), log: path.join(dir, 'orchestrator.jsonl') };
}
const { dir: DIR, state: STATE, log: LOG } = runPaths(ROOT, process.env.NIGHT_SHIFT_RUN_DIR);
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const NEEDED = ['AgentWorkflowRunner', 'OmegaRuntime', 'ToolRegistry', 'defineTool', 'defineWorkflow', 'inputStep', 'toolStep'];
const MIN_INTERVAL = 20;
const MAX_INTERVAL = 30;

function log(event, data = {}) {
  fs.mkdirSync(DIR, { recursive: true });
  const line = JSON.stringify({ ts: new Date().toISOString(), event, ...data });
  fs.appendFileSync(LOG, `${line}\n`);
  process.stdout.write(`${line}\n`);
}

function saveState(state, stateFile = STATE) {
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  const tmp = `${stateFile}.${process.pid}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try { fs.writeSync(fd, JSON.stringify(state)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, stateFile);
}

function loadState(repos, stateFile = STATE) {
  try {
    const s = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    return s && Array.isArray(s.repos) && s.repos.join() === repos.join() ? s : null;
  } catch { return null; }
}

function parseArgs(argv, env = process.env) {
  const o = { repos: (env.NIGHT_SHIFT_REPOS || '').split(',').filter(Boolean), intervalMin: Number(env.NIGHT_SHIFT_INTERVAL_MIN || 25), once: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--once') o.once = true;
    else if (argv[i] === '--repos') o.repos = String(argv[++i] || '').split(',').filter(Boolean);
    else if (argv[i] === '--interval-min') o.intervalMin = Number(argv[++i]);
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  if (o.repos.length !== 3 || !o.repos.every((r) => NAME.test(r)) || new Set(o.repos).size !== 3) throw new Error('exactly 3 distinct scratch repo names required (--repos a,b,c)');
  if (!(o.intervalMin >= MIN_INTERVAL && o.intervalMin <= MAX_INTERVAL)) throw new Error(`--interval-min must be a number between ${MIN_INTERVAL} and ${MAX_INTERVAL}`);
  return o;
}

async function loadOmega() {
  let core;
  try { core = await import('@future-agi/omega-core'); } catch (err) { throw new Error(`unsupported: cannot import @future-agi/omega-core (${err.message}); run npm install`); }
  const missing = NEEDED.filter((k) => typeof core[k] !== 'function');
  if (missing.length) throw new Error(`unsupported: installed @future-agi/omega-core lacks ${missing.join(', ')}`);
  return core;
}

function workflowFailureDetails(out) {
  return {
    status: out && out.status ? out.status : 'unknown',
    statusReason: out && out.statusReason ? String(out.statusReason).slice(0, 200) : null,
    failedSteps: Array.isArray(out && out.steps) ? out.steps.filter((step) => step.status === 'failed').map((step) => ({
      nodeId: step.nodeId, kind: step.kind, error: step.error ? String(step.error).replaceAll(ROOT, '<repo>').slice(0, 500) : null,
    })) : [],
  };
}

function buildSteps(core, onStepStart = () => {}) {
  const triage = require('./triage');
  const { planFindings } = require('./planner');
  const { applySafeFixes } = require('./fixer');
  const { reviewChanges } = require('./reviewer');
  const { writeMorningReport } = require('./reporter');
  const llm = (c, r) => { const x = { model: r.model, promptEvalCount: r.promptEvalCount, evalCount: r.evalCount, latencyMs: r.latencyMs }; log('LLM_CALL', { repo: c.repo, ...x }); c.llmCalls.push(x); };
  const runTests = async (repo) => fs.existsSync(path.join(repo, 'package.json'))
    ? triage.runCommand('npm', ['test'], { cwd: repo, timeoutMs: 120000 })
    : triage.runCommand('python3', ['-m', 'compileall', '-q', '.'], { cwd: repo, timeoutMs: 120000 });
  const stages = {
    triage: (c) => triage.runTriage(c.path),
    planner: async (c) => {
      const r = await planFindings(c.triage);
      llm(c, r);
      log('PLAN_READY', { repo: c.repo, steps: r.plan.steps.length, safeSteps: r.plan.steps.filter((s) => s && s.classification === 'safe').length, types: [...new Set(r.plan.steps.map((s) => s && s.type).filter(Boolean))] });
      return r.plan;
    },
    fixer: (c) => applySafeFixes(c.path, c.planner, runTests, (repo) => triage.runCommand(
      'npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: repo, timeoutMs: 180000 },
    )),
    reviewer: async (c) => {
      if (!c.fixer.changes.length) return { decision: 'skip', reason: 'no changes to review' };
      const changedFiles = [...new Set(c.fixer.changes.map((x) => x.file).filter((f) => ['README.md', 'package.json', 'package-lock.json'].includes(f)))];
      const diffRun = await triage.runCommand('git', ['diff', '--no-ext-diff', '--no-textconv', '--', ...changedFiles], { cwd: c.path, timeoutMs: 30000 });
      if (diffRun.exitCode !== 0) throw new Error(`could not read scratch diff: ${diffRun.stderr || diffRun.output}`);
      const testOutput = c.fixer.after
        ? `Verification exit code: ${c.fixer.after.exitCode}; output: ${c.fixer.after.output || '(no output)'}`
        : `Baseline verification: ${c.fixer.before && c.fixer.before.passed ? 'passed' : 'failed'}; no after-check was run.`;
      const r = await reviewChanges({ repoPath: c.path, diff: diffRun.stdout, testOutput, plan: c.planner, options: { onRevert: async () => {} } });
      llm(c, r);
      if (r.decision === 'keep') {
        const staged = await triage.runCommand('git', ['add', '--', ...changedFiles], { cwd: c.path, timeoutMs: 30000 });
        if (staged.exitCode !== 0) throw new Error(`could not stage reviewed scratch changes: ${staged.stderr || staged.output}`);
        const stagedDiff = await triage.runCommand('git', ['diff', '--cached', '--quiet', '--', ...changedFiles], { cwd: c.path, timeoutMs: 30000 });
        if (stagedDiff.exitCode === 1) {
          const commit = await triage.runCommand('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', 'commit', '-m', `Night Shift safe fix: ${c.repo}`], { cwd: c.path, timeoutMs: 30000 });
          if (commit.exitCode !== 0) throw new Error(`could not commit reviewed scratch changes: ${commit.stderr || commit.stdout || commit.spawnError || `exit ${commit.exitCode}`}`);
          r.commit = /\b[0-9a-f]{7,40}\b/i.exec(commit.stdout)?.[0] || null;
          const stat = await triage.runCommand('git', ['show', '--stat', '--format=', 'HEAD'], { cwd: c.path, timeoutMs: 30000 });
          r.diffStat = stat.exitCode === 0 ? stat.stdout.trim() : null;
          log('SCRATCH_COMMIT', { repo: c.repo, commit: r.commit, diffStat: r.diffStat });
        } else if (stagedDiff.exitCode !== 0) {
          throw new Error(`could not inspect staged scratch changes: ${stagedDiff.stderr || stagedDiff.output || `exit ${stagedDiff.exitCode}`}`);
        } else {
          r.commit = null;
          r.diffStat = null;
          log('SCRATCH_COMMIT_SKIPPED', { repo: c.repo, reason: 'reviewed files have no staged content changes' });
        }
      }
      return r;
    },
    reporter: (c) => {
      const fx = c.fixer, rv = c.reviewer, reverted = rv.decision === 'revert' || fx.rolledBack;
      return { path: writeMorningReport(path.join('checkpoints', `report-${c.repo}.md`), {
        repo: c.repo, startedAt: c.startedAt, wallMs: Date.now() - Date.parse(c.startedAt),
        findings: c.triage, drift: { readme: !!(c.triage.readmeDrift && c.triage.readmeDrift.summary.drift) },
        changes: reverted ? [] : fx.changes.map((x) => ({ detail: `${x.detail}${rv.commit ? `; scratch commit ${rv.commit} (${String(rv.diffStat || 'stat unavailable').replace(/\s+/g, ' ')})` : ''}`, reason: 'planned safe fix' })),
        reverts: reverted ? [...fx.changes.map((x) => ({ detail: x.detail, reason: rv.reason || fx.errors.join('; ') }))] : [],
        humanNeeded: [...fx.skipped.map((s) => ({ item: `plan step ${s.index}`, reason: s.reason })), ...fx.errors.map((e) => ({ item: 'fixer', reason: e }))],
        tests: { before: fx.before, after: fx.after }, llmCalls: c.llmCalls,
      }) };
    },
  };
  const tools = Object.keys(stages).map((name) => core.defineTool({
    name: `night_shift_${name}`, description: `Night Shift ${name} step; scratch copies only`,
    inputSchema: { type: 'object', additionalProperties: true },
    execute: async (input) => { const c = input && input.content && typeof input.content === 'object' ? { ...input.content } : { ...input }; log('STEP_INPUT', { repo: c.repo || null, step: name, keys: Object.keys(c) }); onStepStart(c.repo, name); log('STEP_START', { repo: c.repo, step: name }); c[name] = await stages[name](c); log('STEP_DONE', { repo: c.repo, step: name }); return JSON.parse(JSON.stringify(c)); },
  }));
  const workflow = core.defineWorkflow({ id: 'night-shift-cycle', name: 'Night Shift cycle', steps: [core.inputStep ? core.inputStep('start') : null, ...tools.map((t) => core.toolStep(`${t.name}`, t))].filter(Boolean) });
  return { workflow, tools };
}

async function runRepo(core, name, state) {
  // Persist the in-flight repo/step before the step body runs, so a kill mid-step leaves it on record.
  const { workflow, tools } = buildSteps(core, (repo, step) => { state.current = { cycle: state.cycle, repo, step }; saveState(state); });
  // A checkpoint from another repo must never be resumed into this one.
  const cp = state.checkpoint;
  if (cp && !(cp.state && cp.state.input && cp.state.input.repo === name)) state.checkpoint = null;
  const registry = new core.ToolRegistry();
  for (const t of tools) registry.register(t);
  const runner = new core.AgentWorkflowRunner({
    runtime: new core.OmegaRuntime({ tools: registry }), durability: 'sync',
    onCheckpoint: (checkpoint) => { state.checkpoint = checkpoint; saveState(state); log('CHECKPOINT', { repo: name, superstep: checkpoint.superstep, phase: checkpoint.phase }); },
  });
  const input = { repo: name, path: path.join('scratch', name), startedAt: new Date().toISOString(), llmCalls: [] };
  const out = state.checkpoint ? await runner.resume(workflow.workflow, { input }, { checkpoint: state.checkpoint }) : await runner.run(workflow.workflow, { input });
  return out;
}

async function runCycle(core, repos, state) {
  for (; state.index < repos.length; state.index++) {
    const name = repos[state.index];
    const cp = state.checkpoint;
    const resumable = !!(cp && cp.state && cp.state.input && cp.state.input.repo === name);
    log(resumable ? 'REPO_RESUME' : 'REPO_START', { cycle: state.cycle, repo: name, ...(resumable ? { nextNodeIds: cp.nextNodeIds, current: state.current || null } : {}) });
    try {
      const out = await runRepo(core, name, state);
      log('REPO_DONE', { cycle: state.cycle, repo: name, status: out.status });
      if (out.status !== 'succeeded') log('REPO_FAILED', { cycle: state.cycle, repo: name, ...workflowFailureDetails(out) });
    } catch (err) {
      log('REPO_FAILED', { cycle: state.cycle, repo: name, error: String(err && err.message ? err.message : err).slice(0, 500) });
    }
    state.checkpoint = null;
    state.current = null;
    saveState(state);
  }
}

async function main(argv) {
  const opts = parseArgs(argv);
  process.chdir(ROOT);
  const absent = opts.repos.filter((r) => !fs.existsSync(path.join(ROOT, 'scratch', r)));
  if (absent.length) throw new Error(`scratch copies not found under ./scratch: ${absent.join(', ')} (create with scripts/setup_scratch.sh)`);
  const core = await loadOmega();
  let state = loadState(opts.repos) || { repos: opts.repos, cycle: 1, index: 0, checkpoint: null, nextAt: 0 };
  for (;;) {
    const wait = state.nextAt - Date.now();
    if (!opts.once && wait > 0) await new Promise((r) => setTimeout(r, wait));
    await runCycle(core, opts.repos, state);
    log('CYCLE_DONE', { cycle: state.cycle });
    state = { repos: opts.repos, cycle: state.cycle + 1, index: 0, checkpoint: null, nextAt: Date.now() + opts.intervalMin * 60000 };
    saveState(state);
    if (opts.once) return;
  }
}

module.exports = { main, parseArgs, loadOmega, saveState, loadState, runPaths, workflowFailureDetails };

if (require.main === module) {
  main(process.argv.slice(2)).catch((err) => { process.stderr.write(`orchestrator: ${err.message}\n`); process.exitCode = 2; });
}
