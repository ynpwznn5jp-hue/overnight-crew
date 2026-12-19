'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parseNpmOutdated, parsePipOutdated, parseGradleDependencyUpdates, extractReadmeCandidates } = require('../crew/triage');
const { applySafeFixes } = require('../crew/fixer');
const { reviewChanges, parseVerdict } = require('../crew/reviewer');
const { buildMorningReport } = require('../crew/reporter');
const { validatePlan } = require('../crew/planner');
const orchestrator = require('../crew/orchestrator');

test('npm parser extracts entries from npm outdated JSON including warning banners', () => {
  assert.deepEqual(parseNpmOutdated('notice\n{"pkg":{"current":"1.0.0","wanted":"1.2.0","latest":"2.0.0"}}'), [
    { name: 'pkg', current: '1.0.0', wanted: '1.2.0', latest: '2.0.0', location: null, dependent: null, type: null },
  ]);
});
test('npm parser rejects malformed payloads', () => assert.throws(() => parseNpmOutdated('{oops'), /JSON|position/i));
test('pip parser maps outdated package JSON', () => {
  assert.deepEqual(parsePipOutdated('[{"name":"requests","version":"2.0","latest_version":"3.0","latest_filetype":"wheel"}]'), [
    { name: 'requests', current: '2.0', latest: '3.0', filetype: 'wheel' },
  ]);
});
test('pip parser rejects non-array JSON', () => assert.throws(() => parsePipOutdated('{"name":"x"}'), /shape/));
test('gradle parser extracts dependency coordinate and versions', () => {
  assert.deepEqual(parseGradleDependencyUpdates('The following dependencies have later milestone versions:\n- org.example:lib:1.2 [1.0 -> 1.2]'), [
    { name: 'org.example:lib', current: '1.0', latest: '1.2', category: 'milestone' },
  ]);
});
test('README drift checker recognizes documented commands and file paths', () => {
  assert.deepEqual(extractReadmeCandidates('Run `npm test` and see `docs/setup.md`.\n\n```bash\n./scripts/check.sh\n```').map(({kind,text}) => ({kind,text})), [
    {kind:'command',text:'npm test'}, {kind:'path',text:'docs/setup.md'}, {kind:'path',text:'./scripts/check.sh'},
  ]);
});

test('fixer refuses a major-version bump without changing the manifest', async (t) => {
  const cwd = process.cwd();
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-fixer-'));
  const repo = path.join(temp, 'scratch', 'copy');
  fs.mkdirSync(repo, {recursive:true}); fs.writeFileSync(path.join(repo,'.night-shift-scratch-copy'), '');
  fs.writeFileSync(path.join(repo,'package.json'), '{\n  "dependencies": {\n    "pkg": "^1.2.3"\n  }\n}\n');
  process.chdir(temp);
  t.after(() => { process.chdir(cwd); fs.rmSync(temp,{recursive:true,force:true}); });
  const result = await applySafeFixes(repo, [{classification:'safe',type:'dependency',name:'pkg',version:'2.0.0'}], async () => ({exitCode:0}));
  assert.equal(result.skipped.length, 1); assert.match(result.skipped[0].reason,/major change refused/);
  assert.match(fs.readFileSync(path.join(repo,'package.json'),'utf8'),/\^1\.2\.3/);
});
test('fixer commits synchronized lockfile changes only after tests pass', async (t) => {
  const cwd = process.cwd();
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-lock-pass-'));
  const repo = path.join(temp, 'scratch', 'copy');
  fs.mkdirSync(repo, {recursive:true}); fs.writeFileSync(path.join(repo,'.night-shift-scratch-copy'), '');
  fs.writeFileSync(path.join(repo,'package.json'), '{\n  "dependencies": {\n    "pkg": "^1.2.3"\n  }\n}\n');
  fs.writeFileSync(path.join(repo,'package-lock.json'), '{"lockfileVersion":3,"packages":{"":{"dependencies":{"pkg":"^1.2.3"}},"node_modules/pkg":{"version":"1.2.3"}}}\n');
  process.chdir(temp);
  t.after(() => { process.chdir(cwd); fs.rmSync(temp,{recursive:true,force:true}); });
  const result = await applySafeFixes(repo, [{classification:'safe',type:'dependency',name:'pkg',version:'1.2.4',section:'dependencies'}], async () => ({exitCode:0}), async (cwd) => {
    const file = path.join(cwd,'package-lock.json');
    fs.writeFileSync(file, fs.readFileSync(file,'utf8').replaceAll('1.2.3','1.2.4'));
    return {exitCode:0};
  });
  assert.equal(result.rolledBack, false);
  assert.ok(result.changes.some((change) => change.type === 'dependency-lock'));
  assert.match(fs.readFileSync(path.join(repo,'package-lock.json'),'utf8'),/1\.2\.4/);
});
test('fixer rolls back a dependency bump when lockfile synchronization fails', async (t) => {
  const cwd = process.cwd();
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-lock-fixer-'));
  const repo = path.join(temp, 'scratch', 'copy');
  fs.mkdirSync(repo, {recursive:true}); fs.writeFileSync(path.join(repo,'.night-shift-scratch-copy'), '');
  const manifest = '{\n  "dependencies": {\n    "pkg": "^1.2.3"\n  }\n}\n';
  const lock = '{"lockfileVersion":3,"packages":{"":{"dependencies":{"pkg":"^1.2.3"}},"node_modules/pkg":{"version":"1.2.3"}}}\n';
  fs.writeFileSync(path.join(repo,'package.json'), manifest); fs.writeFileSync(path.join(repo,'package-lock.json'), lock);
  process.chdir(temp);
  t.after(() => { process.chdir(cwd); fs.rmSync(temp,{recursive:true,force:true}); });
  const result = await applySafeFixes(repo, [{classification:'safe',type:'dependency',name:'pkg',version:'1.2.4'}], async () => ({exitCode:0}), async () => ({exitCode:1, output:'offline'}));
  assert.equal(result.rolledBack, true);
  assert.equal(result.changes.length, 0);
  assert.equal(fs.readFileSync(path.join(repo,'package.json'),'utf8'), manifest);
  assert.equal(fs.readFileSync(path.join(repo,'package-lock.json'),'utf8'), lock);
});
test('fixer permits exact README-only replacements and verifies them after baseline and after checks', async (t) => {
  const cwd = process.cwd();
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-readme-fixer-'));
  const repo = path.join(temp, 'scratch', 'copy');
  fs.mkdirSync(repo, {recursive:true}); fs.writeFileSync(path.join(repo,'.night-shift-scratch-copy'), '');
  fs.writeFileSync(path.join(repo,'README.md'), '# Guide\\nRun `old-command`.\\n');
  process.chdir(temp);
  let runs = 0;
  t.after(() => { process.chdir(cwd); fs.rmSync(temp,{recursive:true,force:true}); });
  const result = await applySafeFixes(repo, [{classification:'safe',type:'readme-edit',file:'README.md',from:'old-command',to:'new-command'}], async () => ({exitCode: ++runs <= 2 ? 0 : 1}));
  assert.equal(runs, 2);
  assert.equal(result.changes.length, 1);
  assert.match(fs.readFileSync(path.join(repo,'README.md'),'utf8'),/new-command/);
});
test('fixer refuses non-markdown README edits without touching source files', async (t) => {
  const cwd = process.cwd();
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-readme-refuse-'));
  const repo = path.join(temp, 'scratch', 'copy');
  fs.mkdirSync(repo, {recursive:true}); fs.writeFileSync(path.join(repo,'.night-shift-scratch-copy'), '');
  fs.writeFileSync(path.join(repo,'README.md'), '# Guide\\n');
  process.chdir(temp);
  t.after(() => { process.chdir(cwd); fs.rmSync(temp,{recursive:true,force:true}); });
  const result = await applySafeFixes(repo, [{classification:'safe',type:'readme-edit',file:'app.js',from:'old',to:'new'}], async () => ({exitCode:0}));
  assert.equal(result.changes.length, 0);
  assert.equal(fs.readFileSync(path.join(repo,'README.md'),'utf8'), '# Guide\\n');
  assert.match(result.skipped[0].reason,/README\.md/);
});
test('reviewer parses only explicit keep/revert JSON decisions', () => {
  assert.deepEqual(parseVerdict({response:'{"decision":"keep","reason":"tests pass"}'}), {decision:'keep',reason:'tests pass'});
  assert.throws(() => parseVerdict({response:'not JSON'}), /valid JSON/);
  assert.throws(() => parseVerdict({response:'{"decision":"approve"}'}), /invalid decision/);
});
test('reviewer sends request to mocked local Ollama and returns its parsed decision', async (t) => {
  const cwd = process.cwd(); const originalFetch = global.fetch;
  const temp = fs.mkdtempSync(path.join(os.tmpdir(),'crew-review-'));
  const scratch = path.join(temp,'scratch'); const repo = path.join(scratch,'copy');
  fs.mkdirSync(repo,{recursive:true}); fs.writeFileSync(path.join(scratch,'.night-shift-scratch'),'');
  fs.writeFileSync(path.join(repo,'.night-shift-scratch-copy'),''); process.chdir(temp);
  let request;
  global.fetch = async (url, options) => { request = {url, options}; return {ok:true,json:async()=>({response:'{"decision":"keep","reason":"safe"}',model:'mock-model',prompt_eval_count:12,eval_count:3})}; };
  t.after(() => { global.fetch = originalFetch; process.chdir(cwd); fs.rmSync(temp,{recursive:true,force:true}); });
  const result = await reviewChanges({repoPath:repo,diff:'diff',testOutput:'pass',plan:[],options:{onRevert:async()=>{}}});
  assert.equal(result.decision,'keep'); assert.equal(result.model,'mock-model');
  assert.equal(request.url,'http://127.0.0.1:11434/api/generate');
  assert.equal(JSON.parse(request.options.body).model,'qwen2.5-coder:7b');
});
test('reporter flags contradictory findings count and never claims up-to-date', () => {
  const report = buildMorningReport({findings:[{name:'dep'}],findingsCount:0,drift:true,changes:[],reverts:[],humanNeeded:[],tests:{before:{passed:true},after:{passed:true}},llmCalls:[]});
  assert.match(report,/ATTENTION: 1 finding/); assert.match(report,/findingsCount 0 disagrees/); assert.doesNotMatch(report,/Everything is up to date/);
});
test('planner rejects a parsed model object with no steps array', () => {
  assert.throws(() => validatePlan({summary:'missing actions'}), /missing steps array/);
});
test('workflow failure diagnostics include exact failed node error without success assumptions', () => {
  assert.deepEqual(orchestrator.workflowFailureDetails({
    status:'failed', statusReason:'step_failed',
    steps:[{nodeId:'night_shift_fixer',kind:'tool',status:'failed',error:'baseline not ready'}],
  }), {status:'failed',statusReason:'step_failed',failedSteps:[{nodeId:'night_shift_fixer',kind:'tool',error:'baseline not ready'}]});
});
test('run directory groups timestamped log and atomic checkpoint files together', () => {
  const dir = orchestrator.runPaths('/repo', 'runs/2026-12-19');
  assert.deepEqual(dir, {
    dir: path.resolve('/repo', 'runs/2026-12-19'),
    state: path.resolve('/repo', 'runs/2026-12-19', 'orchestrator-state.json'),
    log: path.resolve('/repo', 'runs/2026-12-19', 'orchestrator.jsonl'),
  });
});
test('checkpoint state saves atomically and loads only matching repo lists', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(),'crew-state-')); const stateFile = path.join(temp,'state.json');
  orchestrator.saveState({repos:['a','b','c'],cycle:3}, stateFile);
  assert.deepEqual(orchestrator.loadState(['a','b','c'],stateFile),{repos:['a','b','c'],cycle:3});
  assert.equal(orchestrator.loadState(['x','b','c'],stateFile),null);
  assert.deepEqual(fs.readdirSync(temp),['state.json']); fs.rmSync(temp,{recursive:true,force:true});
});
