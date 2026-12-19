'use strict';
/**
 * Night Shift v2 triage module.
 *
 *   const { runTriage } = require('./crew/triage');
 *   const report = await runTriage('scratch/some-repo');
 *   node crew/triage.js scratch/some-repo     # prints the report as JSON
 *
 * Only repos under ./scratch/ created by scripts/setup_scratch.sh are accepted.
 * Nothing is ever installed, updated or written: package checks are read-only
 * "outdated" queries and README commands are only run as `--help` or a
 * syntax-only dry run, never with their documented arguments.
 *
 * Report: { repo, checkedAt, packageFindings, readmeDrift, errors }
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const fsp = fs.promises;

const PROJECT_ROOT = path.resolve(__dirname, '..');
const ROOT_MARKER = '.night-shift-scratch';
const COPY_MARKER = '.night-shift-scratch-copy';
const MAX_CAPTURE = 1024 * 1024;
const MAX_README_OUTPUT = 4000;
const MAX_README_COMMANDS = 50;
const DEFAULT_TIMEOUTS = { npm: 120000, pip: 60000, gradle: 300000, readme: 15000 };

// ---------------------------------------------------------------- scratch guard

function isInside(root, target) {
  const rel = path.relative(root, target);
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

/**
 * Resolve repoPath (following symlinks) and make sure it lives inside
 * <projectRoot>/scratch and belongs to a copy made by setup_scratch.sh.
 */
async function resolveScratchRepo(repoPath, projectRoot = PROJECT_ROOT) {
  if (typeof repoPath !== 'string' || repoPath.trim() === '' || repoPath.includes('\0')) {
    throw new Error('repoPath must be a non-empty string');
  }
  const scratchDir = path.join(projectRoot, 'scratch');
  let scratchStat;
  try {
    scratchStat = await fsp.lstat(scratchDir);
  } catch {
    throw new Error('scratch directory not found; run scripts/setup_scratch.sh first');
  }
  if (!scratchStat.isDirectory()) throw new Error('scratch must be a real directory, not a symlink');
  const scratchReal = await fsp.realpath(scratchDir);

  let repoReal;
  try {
    repoReal = await fsp.realpath(path.resolve(repoPath));
  } catch {
    throw new Error(`repo path does not exist: ${repoPath}`);
  }
  if (!isInside(scratchReal, repoReal)) {
    throw new Error(`refusing to triage a path outside ${path.join('scratch', path.sep)}: ${repoPath}`);
  }
  if (!(await fsp.stat(repoReal)).isDirectory()) throw new Error(`repo path is not a directory: ${repoPath}`);

  const copyRoot = path.join(scratchReal, path.relative(scratchReal, repoReal).split(path.sep)[0]);
  for (const marker of [path.join(scratchReal, ROOT_MARKER), path.join(copyRoot, COPY_MARKER)]) {
    try {
      await fsp.access(marker);
    } catch {
      throw new Error(`not a scratch copy made by scripts/setup_scratch.sh (missing ${path.basename(marker)})`);
    }
  }
  return { repoReal, label: path.join('scratch', path.relative(scratchReal, repoReal)) };
}

// ------------------------------------------------------------------ process run

/** Run a program without a shell; always resolves, never throws. */
function runCommand(command, args = [], { cwd, timeoutMs = 60000, env } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let timer = null;
    let killTimer = null;
    let child = null;

    const append = (cur, chunk) => (cur.length >= MAX_CAPTURE ? cur : (cur + chunk).slice(0, MAX_CAPTURE));
    const finish = (extra) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      resolve({
        command: [command, ...args].join(' '),
        exitCode: null,
        signal: null,
        timedOut,
        stdout,
        stderr,
        durationMs: Date.now() - started,
        spawnError: null,
        spawnErrorCode: null,
        ...extra,
      });
    };

    try {
      child = spawn(command, args, {
        cwd,
        env: { ...process.env, ...env },
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      finish({ spawnError: err.message, spawnErrorCode: err.code || null });
      return;
    }
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c) => { stdout = append(stdout, c); });
    child.stderr.on('data', (c) => { stderr = append(stderr, c); });
    child.on('error', (err) => finish({ spawnError: err.message, spawnErrorCode: err.code || null }));
    child.on('close', (code, signal) => finish({ exitCode: code, signal }));
    timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      killTimer = setTimeout(() => child.kill('SIGKILL'), 2000);
    }, timeoutMs);
  });
}

// ---------------------------------------------------------------------- parsers

/** JSON.parse that tolerates banner/warning text around the payload. */
function parseJsonLoose(text, open) {
  const t = String(text == null ? '' : text).trim();
  if (!t) return undefined;
  try {
    return JSON.parse(t);
  } catch {
    const close = open === '{' ? '}' : ']';
    const s = t.indexOf(open);
    const e = t.lastIndexOf(close);
    if (s < 0 || e < s) throw new Error('no JSON found in output');
    return JSON.parse(t.slice(s, e + 1));
  }
}

/** `npm outdated --json` stdout -> [{name,current,wanted,latest,location,dependent,type}] */
function parseNpmOutdated(stdout) {
  const data = parseJsonLoose(stdout, '{');
  if (data === undefined) return [];
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('unexpected npm outdated output shape');
  }
  if (data.error && typeof data.error === 'object') {
    throw new Error(`npm error ${data.error.code || ''} ${data.error.summary || ''}`.trim());
  }
  const findings = [];
  for (const [name, value] of Object.entries(data)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (!item || typeof item !== 'object') continue;
      findings.push({
        name,
        current: item.current ?? null,
        wanted: item.wanted ?? null,
        latest: item.latest ?? null,
        location: item.location ?? null,
        dependent: item.dependent ?? null,
        type: item.type ?? null,
      });
    }
  }
  return findings;
}

/** `pip list --outdated --format json` stdout -> [{name,current,latest,filetype}] */
function parsePipOutdated(stdout) {
  const data = parseJsonLoose(stdout, '[');
  if (data === undefined) return [];
  if (!Array.isArray(data)) throw new Error('unexpected pip list output shape');
  return data
    .filter((p) => p && typeof p === 'object' && typeof p.name === 'string')
    .map((p) => ({
      name: p.name,
      current: p.version ?? null,
      latest: p.latest_version ?? null,
      filetype: p.latest_filetype ?? null,
    }));
}

/** Plain-text report of the gradle-versions-plugin `dependencyUpdates` task. */
function parseGradleDependencyUpdates(stdout) {
  const findings = [];
  let category = null;
  for (const line of String(stdout == null ? '' : stdout).split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const header = /^The following dependencies have later (\w+) versions:/i.exec(trimmed);
    if (header) {
      category = header[1].toLowerCase();
      continue;
    }
    const bullet = /^-\s+([^\s:[]+):([^\s:[]+)(?::[^\s[]+)?\s+\[([^\]]+)\]/.exec(trimmed);
    if (category && bullet) {
      const versions = bullet[3].split(/\s*(?:->|<-)\s*/);
      findings.push({
        name: `${bullet[1]}:${bullet[2]}`,
        current: versions[0] || null,
        latest: versions[versions.length - 1] || null,
        category,
      });
    } else if (!/^https?:\/\//.test(trimmed)) {
      category = null;
    }
  }
  return findings;
}

// ------------------------------------------------------------- package findings

async function exists(p) {
  try {
    await fsp.lstat(p);
    return true;
  } catch {
    return false;
  }
}

async function anyExists(dir, names) {
  for (const n of names) if (await exists(path.join(dir, n))) return true;
  return false;
}

function skipped(ecosystem, reason) {
  return { ecosystem, skipped: true, reason, command: null, exitCode: null, stdout: '', stderr: '', findings: [] };
}

async function execAndParse({ ecosystem, command, args, cwd, timeoutMs, parse, exitOk, errors, note }) {
  const run = await runCommand(command, args, { cwd, timeoutMs });
  const entry = {
    ecosystem,
    skipped: false,
    command: run.command,
    exitCode: run.exitCode,
    signal: run.signal,
    timedOut: run.timedOut,
    durationMs: run.durationMs,
    stdout: run.stdout,
    stderr: run.stderr,
    findings: [],
    parseError: null,
  };
  if (note) entry.note = note;
  if (run.spawnError) {
    entry.spawnError = run.spawnError;
    errors.push({ stage: ecosystem, message: `could not start \`${run.command}\`: ${run.spawnError}` });
    return entry;
  }
  if (run.timedOut) {
    errors.push({ stage: ecosystem, message: `\`${run.command}\` timed out after ${timeoutMs}ms` });
    return entry;
  }
  try {
    entry.findings = parse(run.stdout);
  } catch (err) {
    entry.parseError = err.message;
    errors.push({ stage: ecosystem, message: `could not parse \`${run.command}\` output: ${err.message}` });
    return entry;
  }
  if (!exitOk(run.exitCode, entry.findings)) {
    errors.push({
      stage: ecosystem,
      message: `\`${run.command}\` exited with ${run.exitCode === null ? `signal ${run.signal}` : `code ${run.exitCode}`}`,
    });
  }
  return entry;
}

async function checkNpm(repo, timeouts, errors) {
  if (!(await exists(path.join(repo, 'package.json')))) return skipped('npm', 'no package.json');
  // `npm outdated` exits 1 when anything is outdated; that is a finding, not a failure.
  return execAndParse({
    ecosystem: 'npm',
    command: 'npm',
    args: ['outdated', '--json'],
    cwd: repo,
    timeoutMs: timeouts.npm,
    parse: parseNpmOutdated,
    exitOk: (code, findings) => code === 0 || (code === 1 && findings.length > 0),
    errors,
  });
}

async function checkPip(repo, timeouts, errors) {
  const names = await fsp.readdir(repo);
  const manifest = names.some((n) => /^requirements.*\.txt$/.test(n))
    || (await anyExists(repo, ['pyproject.toml', 'setup.py', 'setup.cfg', 'Pipfile']));
  if (!manifest) return skipped('pip', 'no Python manifest (requirements*.txt, pyproject.toml, setup.py, setup.cfg, Pipfile)');
  const common = {
    ecosystem: 'pip',
    cwd: repo,
    timeoutMs: timeouts.pip,
    parse: parsePipOutdated,
    exitOk: (code) => code === 0,
    note: 'pip lists outdated packages of the active Python environment, not only this repo',
  };
  const pipArgs = ['list', '--outdated', '--format', 'json', '--disable-pip-version-check'];
  const probe = await runCommand('pip', ['--version'], { cwd: repo, timeoutMs: timeouts.readme });
  if (probe.spawnErrorCode === 'ENOENT') {
    return execAndParse({ ...common, command: 'python3', args: ['-m', 'pip', ...pipArgs], errors });
  }
  return execAndParse({ ...common, command: 'pip', args: pipArgs, errors });
}

async function checkGradle(repo, timeouts, errors) {
  const wrapper = path.join(repo, 'gradlew');
  const hasWrapper = await exists(wrapper);
  const hasManifest = await anyExists(repo, ['build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts']);
  if (!hasWrapper && !hasManifest) return skipped('gradle', 'no Gradle manifest or wrapper');
  return execAndParse({
    ecosystem: 'gradle',
    command: hasWrapper ? wrapper : 'gradle',
    args: ['dependencyUpdates', '--console=plain', '--no-daemon'],
    cwd: repo,
    timeoutMs: timeouts.gradle,
    parse: parseGradleDependencyUpdates,
    exitOk: (code) => code === 0,
    errors,
  });
}

// ------------------------------------------------------------------ README drift

const SHELL_LANGS = new Set(['', 'sh', 'bash', 'shell', 'console', 'zsh']);
const KNOWN_PROGS = new Set(['npm', 'npx', 'pip', 'pip3', 'gradle', 'git', 'make', 'node', 'python', 'python3', 'bash', 'sh']);
const INTERPRETERS = new Set(['node', 'python', 'python3', 'bash', 'sh']);
const PATH_EXT = /\.(md|markdown|json|js|mjs|cjs|ts|py|sh|html|css|txt|ya?ml|toml|gradle|kts|lock|cfg|ini|xml|properties)$/i;
const PY_COMPILE = 'import sys; compile(open(sys.argv[1], encoding="utf-8").read(), sys.argv[1], "exec")';

function looksLikePath(t) {
  if (t.includes('://') || /[*?<>{}$|;&()[\]"'`\\]/.test(t) || /^[-@#~]/.test(t)) return false;
  if (!/^[\w./+-]+$/.test(t)) return false;
  return t.startsWith('./') || t.startsWith('../') || t.endsWith('/') || PATH_EXT.test(t);
}

/** Pull candidate shell commands and file paths out of README markdown. */
function extractReadmeCandidates(markdown) {
  const out = [];
  const seen = new Set();
  const add = (kind, text, line, source) => {
    const key = `${kind}\0${text}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ kind, text, line, source });
  };
  const classify = (raw, line, source) => {
    const text = raw.trim().replace(/^(?:\$|>)\s+/, '');
    if (!text || text.startsWith('#')) return;
    if (/\s/.test(text)) {
      const first = text.split(/\s+/)[0];
      if (KNOWN_PROGS.has(first) || first.startsWith('./') || first.startsWith('../')) add('command', text, line, source);
    } else if (looksLikePath(text)) {
      add('path', text, line, source);
    }
  };

  let fence = null;
  String(markdown == null ? '' : markdown).split(/\r?\n/).forEach((raw, i) => {
    const line = i + 1;
    if (fence) {
      const close = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(raw);
      if (close && close[1][0] === fence.char && close[1].length >= fence.len) fence = null;
      else if (SHELL_LANGS.has(fence.lang)) classify(raw, line, 'fence');
      return;
    }
    const open = /^\s{0,3}(`{3,}|~{3,})\s*([\w+-]*)/.exec(raw);
    if (open) {
      fence = { char: open[1][0], len: open[1].length, lang: open[2].toLowerCase() };
      return;
    }
    for (const m of raw.matchAll(/`([^`\n]+)`/g)) classify(m[1], line, 'inline');
  });
  return out;
}

async function checkReadmePath(repo, text) {
  if (path.isAbsolute(text)) return { status: 'skipped', detail: 'absolute path not checked' };
  const target = path.resolve(repo, text);
  if (target !== repo && !isInside(repo, target)) return { status: 'skipped', detail: 'path escapes the repo' };
  try {
    const st = await fsp.lstat(target);
    if (text.endsWith('/') && !st.isDirectory() && !st.isSymbolicLink()) {
      return { status: 'missing', detail: 'exists but is not a directory' };
    }
    return { status: 'ok', detail: 'exists' };
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return { status: 'missing', detail: 'file not found' };
    return { status: 'failed', detail: err.message };
  }
}

function trimExecution(run) {
  return {
    command: run.command,
    exitCode: run.exitCode,
    signal: run.signal,
    timedOut: run.timedOut,
    stdout: run.stdout.slice(0, MAX_README_OUTPUT),
    stderr: run.stderr.slice(0, MAX_README_OUTPUT),
    spawnError: run.spawnError,
  };
}

function judge(run, okCodes = [0]) {
  if (run.spawnError) return { status: 'failed', detail: `could not start: ${run.spawnError}` };
  if (run.timedOut) return { status: 'failed', detail: 'timed out' };
  if (okCodes.includes(run.exitCode)) return { status: 'ok', detail: `exit ${run.exitCode}` };
  return { status: 'failed', detail: `exited with ${run.exitCode === null ? `signal ${run.signal}` : `code ${run.exitCode}`}` };
}

/** Dry-run a repo-local script: existence plus a syntax-only check, never executing it. */
async function checkLocalScript(repo, script, timeoutMs) {
  if (path.isAbsolute(script)) return { status: 'skipped', detail: 'absolute path not checked' };
  const target = path.resolve(repo, script);
  if (!isInside(repo, target)) return { status: 'skipped', detail: 'path escapes the repo' };
  let real;
  try {
    real = await fsp.realpath(target);
  } catch {
    return { status: 'missing', detail: `${script} not found` };
  }
  if (!isInside(repo, real)) return { status: 'skipped', detail: 'symlink escapes the repo' };
  if (!(await fsp.stat(real)).isFile()) return { status: 'skipped', detail: 'not a file' };
  const ext = path.extname(real).toLowerCase();
  let argv;
  if (ext === '.sh' || ext === '.bash') argv = ['bash', ['-n', real]];
  else if (ext === '.py') argv = ['python3', ['-I', '-c', PY_COMPILE, real]];
  else if (['.js', '.mjs', '.cjs'].includes(ext)) argv = [process.execPath, ['--check', real]];
  else return { status: 'skipped', detail: 'file exists; no safe dry run for this file type' };
  const run = await runCommand(argv[0], argv[1], { cwd: repo, timeoutMs });
  return { ...judge(run), detail: `syntax check: ${judge(run).detail}`, execution: trimExecution(run) };
}

async function readPackageScripts(repo) {
  try {
    const pkg = JSON.parse(await fsp.readFile(path.join(repo, 'package.json'), 'utf8'));
    return pkg && typeof pkg.scripts === 'object' && pkg.scripts ? pkg.scripts : {};
  } catch {
    return null;
  }
}

async function checkReadmeCommand(repo, text, timeoutMs) {
  const tokens = text.split(/\s+/);
  const prog = tokens[0];
  if (/[|;&<>`$()\\]/.test(text)) return { status: 'skipped', detail: 'shell syntax not exercised' };
  if (prog.includes('/')) return checkLocalScript(repo, prog, timeoutMs);
  if (!KNOWN_PROGS.has(prog)) return { status: 'skipped', detail: 'program not on the safe list' };
  if (INTERPRETERS.has(prog) && tokens[1] && !tokens[1].startsWith('-')) {
    return checkLocalScript(repo, tokens[1], timeoutMs);
  }
  const sub = /^[a-z][a-z-]*$/.test(tokens[1] || '') ? tokens[1] : null;
  if (prog === 'npm' && sub) {
    const named = ['run', 'run-script'].includes(sub) ? tokens[2] : ['test', 'start', 'stop', 'restart'].includes(sub) ? sub : null;
    if (named) {
      const scripts = await readPackageScripts(repo);
      if (!scripts || !Object.prototype.hasOwnProperty.call(scripts, named)) {
        return { status: 'missing', detail: `npm script "${named}" not defined in package.json` };
      }
    }
  }
  let args;
  let okCodes = [0];
  if (prog === 'git') {
    args = [sub ? sub : '', '-h'].filter(Boolean); // `git --help` would open a man page
    okCodes = [0, 129]; // git prints usage for -h and exits 129
  } else if (['npm', 'pip', 'pip3'].includes(prog)) {
    args = sub ? [sub, '--help'] : ['--help'];
  } else {
    args = ['--help'];
  }
  const run = await runCommand(prog, args, {
    cwd: repo,
    timeoutMs,
    env: { GIT_PAGER: 'cat', PAGER: 'cat', GIT_TERMINAL_PROMPT: '0', CI: '1' },
  });
  return { ...judge(run, okCodes), execution: trimExecution(run) };
}

async function findReadme(repo) {
  const names = (await fsp.readdir(repo)).filter((n) => /^readme(\.(md|markdown|txt|rst))?$/i.test(n)).sort();
  names.sort((a, b) => Number(/\.md$/i.test(b)) - Number(/\.md$/i.test(a)));
  for (const n of names) {
    const st = await fsp.lstat(path.join(repo, n));
    if (st.isFile()) return n;
  }
  return null;
}

async function checkReadme(repo, timeouts, errors) {
  const report = { file: null, items: [], summary: { total: 0, ok: 0, drift: 0, skipped: 0 }, note: null };
  const file = await findReadme(repo);
  if (!file) {
    report.note = 'no README found';
    return report;
  }
  report.file = file;
  const candidates = extractReadmeCandidates(await fsp.readFile(path.join(repo, file), 'utf8'));
  let commandsRun = 0;
  for (const c of candidates) {
    let result;
    try {
      if (c.kind === 'path') {
        result = await checkReadmePath(repo, c.text);
      } else if (commandsRun >= MAX_README_COMMANDS) {
        result = { status: 'skipped', detail: `more than ${MAX_README_COMMANDS} commands; not exercised` };
      } else {
        commandsRun += 1;
        result = await checkReadmeCommand(repo, c.text, timeouts.readme);
      }
    } catch (err) {
      result = { status: 'failed', detail: err.message };
      errors.push({ stage: 'readme', message: `checking \`${c.text}\`: ${err.message}` });
    }
    report.items.push({ ...c, ...result });
  }
  for (const it of report.items) {
    report.summary.total += 1;
    if (it.status === 'ok') report.summary.ok += 1;
    else if (it.status === 'skipped') report.summary.skipped += 1;
    else report.summary.drift += 1;
  }
  return report;
}

// ------------------------------------------------------------------------ entry

/**
 * Triage a scratch repo. Rejects if repoPath is not a scratch copy.
 * Resolves to { repo, checkedAt, packageFindings, readmeDrift, errors }.
 */
async function runTriage(repoPath, options = {}) {
  const { repoReal, label } = await resolveScratchRepo(repoPath, options.projectRoot);
  const timeouts = { ...DEFAULT_TIMEOUTS, ...(options.timeouts || {}) };
  const errors = [];
  const report = {
    repo: label,
    checkedAt: new Date().toISOString(),
    packageFindings: [],
    readmeDrift: null,
    errors,
  };

  for (const [stage, check] of [['npm', checkNpm], ['pip', checkPip], ['gradle', checkGradle]]) {
    try {
      report.packageFindings.push(await check(repoReal, timeouts, errors));
    } catch (err) {
      errors.push({ stage, message: err.message });
    }
  }
  try {
    report.readmeDrift = await checkReadme(repoReal, timeouts, errors);
  } catch (err) {
    errors.push({ stage: 'readme', message: err.message });
    report.readmeDrift = { file: null, items: [], summary: { total: 0, ok: 0, drift: 0, skipped: 0 }, note: 'README check failed' };
  }
  return report;
}

module.exports = {
  runTriage,
  resolveScratchRepo,
  runCommand,
  parseNpmOutdated,
  parsePipOutdated,
  parseGradleDependencyUpdates,
  extractReadmeCandidates,
};

if (require.main === module) {
  runTriage(process.argv[2]).then(
    (report) => process.stdout.write(`${JSON.stringify(report, null, 2)}\n`),
    (err) => {
      process.stderr.write(`triage: ${err.message}\n`);
      process.exitCode = 2;
    },
  );
}
