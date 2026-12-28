// Opt-in command server (pw-repl serve): POST /run {"command": "..."} runs one
// command through the same queue as the prompt and returns its output.
const http = require('http');
const net = require('net');
const fs = require('fs');
const out = require('./output');
const runner = require('./runner');
const { state, onShutdown, onBeforeExit } = require('./state');
const { parseEndpoint, describe, DEFAULT_SOCKET } = require('./client');
const path = require('path');

const MAX_BODY = 1024 * 1024;
const CLIENT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
const FLUSH_TIMEOUT = 1000;

// Answers being written, so the REPL can let them reach their senders before it exits.
/** @type {Set<Promise<unknown>>} */
const sending = new Set();

/**
 * @param {import('http').ServerResponse} res
 * @param {number} code
 * @param {object} result
 */
function send(res, code, result) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  const done = new Promise(resolve => { res.once('finish', resolve); res.once('close', resolve); });
  sending.add(done);
  done.then(() => sending.delete(done));
  res.end(`${JSON.stringify(result)}\n`);
}

onBeforeExit(() => Promise.race([Promise.all(sending), new Promise(resolve => setTimeout(resolve, FLUSH_TIMEOUT))]));

/**
 * @param {import('http').IncomingMessage} req
 * @param {import('http').ServerResponse} res
 */
function handle(req, res) {
  // A web page can reach a loopback port; it always sends Origin on a
  // cross-origin POST, and cannot send a JSON content type without a
  // preflight this server never answers.
  if (req.headers.origin) return send(res, 403, { status: 'error', output: 'Requests from web pages are refused' });
  if (req.method === 'GET' && req.url === '/health') return send(res, 200, { status: state.serving ? 'ok' : 'starting', step: state.serving ? undefined : state.waiting || state.startingStep, waiting: state.waiting ? true : undefined, browser: state.cdpUrl, launched: state.launched, pid: process.pid });
  if (req.method !== 'POST' || req.url !== '/run') return send(res, 404, { status: 'error', output: 'Use POST /run or GET /health' });
  if (!/^application\/json\b/.test(req.headers['content-type'] || '')) return send(res, 415, { status: 'error', output: 'Content-Type must be application/json' });
  let body = '';
  req.setEncoding('utf8');
  req.on('data', (/** @type {string} */ chunk) => {
    body += chunk;
    if (body.length > MAX_BODY) { send(res, 413, { status: 'error', output: 'Request too large' }); req.destroy(); }
  });
  req.on('end', async () => {
    let command;
    let client;
    let vars;
    try { ({ command, client, vars } = JSON.parse(body)); } catch {}
    if (typeof command !== 'string' || !command.trim() || /[\r\n]/.test(command)) {
      return send(res, 400, { status: 'error', output: 'Body must be {"command": "<one line>"}, with "client": "<name>" if it has one' });
    }
    if (client !== undefined && client !== null && !CLIENT_NAME.test(client)) {
      return send(res, 400, { status: 'error', output: 'A client name is 1-40 letters, digits, dots, dashes and underscores' });
    }
    if (vars !== undefined && (!vars || typeof vars !== 'object' || Object.values(vars).some(v => typeof v !== 'string' || /[\r\n]/.test(v)))) {
      return send(res, 400, { status: 'error', output: '"vars" must be {"<NAME>": "<one line>", ...}' });
    }
    // Bound before the browser is reached, so where and send find it while it starts.
    if (!state.serving) return send(res, 503, { status: 'error', starting: true, waiting: !!state.waiting, output: state.waiting ? `${state.waiting} Nothing was run.` : `The REPL is starting (${state.startingStep}); retry shortly` });
    // The sender gave up (send -t) once its connection closes before the answer is written.
    const gone = new AbortController();
    res.once('close', () => { if (!res.writableEnded) gone.abort(); });
    const result = await runner.submit(command.trim(), client || null, vars || null, gone.signal);
    if (!result.uncertain) return send(res, 200, { status: result.status, output: result.output });
    // unconfirmed: the command may or may not have done what it was sent to do.
    send(res, 200, { status: result.status, output: result.output, unconfirmed: true });
  });
}

// A socket file left by a REPL that died is removed; one still answering is not.
/** @param {string} socketPath */
async function clearStaleSocket(socketPath) {
  let stat;
  try { stat = fs.statSync(socketPath); } catch { return; }
  if (!stat.isSocket()) throw new Error(`${socketPath} exists and is not a socket`);
  const live = await new Promise(resolve => {
    const probe = net.connect(socketPath);
    probe.on('connect', () => { probe.destroy(); resolve(true); });
    probe.on('error', () => resolve(false));
  });
  if (live) {
    const why = await require('./background').alreadyServing(parseEndpoint(socketPath));
    const message = why || `another REPL is already serving on ${socketPath}`;
    throw new Error(message[0].toUpperCase() + message.slice(1));
  }
  fs.unlinkSync(socketPath);
}

// Listens before the REPL connects, answering "starting" until the function it returns is called,
// so a REPL that is still connecting is not taken for one without a server.
/** @param {string | null | undefined} endpointArg */
async function serve(endpointArg) {
  const endpoint = parseEndpoint(endpointArg);
  if (endpoint.socket) await clearStaleSocket(endpoint.socket);
  const server = http.createServer(handle);
  // Owner-only from the moment the socket file exists.
  const previousUmask = endpoint.socket ? process.umask(0o177) : null;
  try {
    await new Promise(/** @param {(value?: void) => void} resolve */ (resolve, reject) => {
      server.once('error', reject);
      if (endpoint.socket) server.listen(endpoint.socket, resolve);
      else server.listen(endpoint.port, endpoint.host, resolve);
    });
  } finally {
    if (previousUmask !== null) process.umask(previousUmask);
  }
  if (endpoint.socket && path.resolve(endpoint.socket) !== path.resolve(DEFAULT_SOCKET)) state.ownDir = path.dirname(path.resolve(endpoint.socket));
  const removeSocket = () => { if (endpoint.socket) try { fs.unlinkSync(endpoint.socket); } catch {} };
  // Kept while the REPL shuts down only to wait for its browser, so a sender is told so; the process that
  // replaces this one takes the socket over.
  onShutdown(() => { if (state.waiting) return; server.close(); removeSocket(); });
  process.on('exit', removeSocket);
  return () => {
    state.serving = true;
    out.log(`Serving commands on ${describe(endpoint)}`);
  };
}

module.exports = { serve };
