'use strict';
/**
 * Deterministic stand-in for a local Ollama server, so the kill -9 resume test is hermetic and repeatable.
 *
 *   node scripts/fake_ollama.js --log <file> [--port N]
 *
 * Listens on 127.0.0.1 only (port 0 picks a free port), prints exactly one `PORT=<n>` line once listening and
 * serves POST /api/generate. Every served request appends one JSON line {ts, kind, repo} to the log file.
 */
const fs = require('node:fs');
const http = require('node:http');

const HOST = '127.0.0.1';
const MAX_BODY_BYTES = 8 * 1024 * 1024;

const PLAN = {
  summary: 'fix stale README path',
  steps: [{ classification: 'safe', type: 'readme-path', file: 'README.md', from: 'src/old_tool.py', to: 'src/tool.py' }],
};
const VERDICT = { decision: 'keep', reason: 'README path fix matches the plan and tests pass' };

const KINDS = [
  { marker: 'careful maintenance planner', kind: 'planner', reply: PLAN },
  { marker: 'strict code reviewer', kind: 'reviewer', reply: VERDICT },
];

function parseArgs(argv) {
  const opts = { log: null, port: 0 };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--log') opts.log = argv[++i];
    else if (argv[i] === '--port') opts.port = Number(argv[++i]);
    else throw new Error(`unknown argument: ${argv[i]}`);
  }
  if (!opts.log) throw new Error('--log <file> is required');
  if (!Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535) throw new Error('--port must be an integer 0-65535');
  return opts;
}

function classify(prompt) {
  return KINDS.find((k) => prompt.includes(k.marker)) || null;
}

function repoFromPrompt(prompt) {
  const match = /scratch\/([A-Za-z0-9._-]+)/.exec(prompt);
  return match ? match[1] : null;
}

function envelope(model, reply) {
  return { model, response: JSON.stringify(reply), prompt_eval_count: 10, eval_count: 10, done: true };
}

function send(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) { reject(new Error('request body too large')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function parseRequest(text) {
  try {
    const body = JSON.parse(text);
    return body && typeof body === 'object' && typeof body.prompt === 'string' ? body : null;
  } catch { return null; }
}

function createHandler(logFile) {
  return async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/api/generate') { send(res, 404, { error: 'not found' }); return; }
    let text;
    try { text = await readBody(req); } catch { send(res, 400, { error: 'unreadable body' }); return; }
    const body = parseRequest(text);
    const hit = body && classify(body.prompt);
    if (!hit) { send(res, 400, { error: 'unrecognised prompt' }); return; }
    // Append synchronously before replying so a kill right after the reply never loses the line.
    fs.appendFileSync(logFile, `${JSON.stringify({ ts: new Date().toISOString(), kind: hit.kind, repo: repoFromPrompt(body.prompt) })}\n`);
    send(res, 200, envelope(body.model, hit.reply));
  };
}

function start(opts) {
  const server = http.createServer(createHandler(opts.log));
  server.listen(opts.port, HOST, () => process.stdout.write(`PORT=${server.address().port}\n`));
  process.on('SIGTERM', () => {
    server.close(() => process.exit(0));
    server.closeAllConnections();
  });
  return server;
}

module.exports = { parseArgs, classify, repoFromPrompt, envelope, createHandler, start };

if (require.main === module) {
  try {
    start(parseArgs(process.argv.slice(2)));
  } catch (err) {
    process.stderr.write(`fake_ollama: ${err.message}\n`);
    process.exitCode = 2;
  }
}
