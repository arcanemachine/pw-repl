// What run and serve do when they lose the browser: the process replaces itself with a new one, which waits
// for the browser and starts afresh, in the same terminal and on the same socket. A new process, not a new
// connection in this one: every module holds something of the old session (pages, sessions, timers, a command
// that will never finish), and none of it may reach the new one. execve keeps the pid, so whoever started
// the REPL, its pid file and its signals see one process throughout.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { state } = require('./state');
const out = require('./output');
const { clock } = require('./util');

const HANDOFF = 'PW_REPL_HANDOFF';
const FOLDER = 'pw-repl-handoff-';
const FILE = 'handoff.json';
const POLL = 2000;
// Once it has waited this long, it looks less often; with no terminal, it gives up (GIVE_UP_AFTER), so that
// REPLs whose browser is gone for good do not pile up unseen.
const GIVE_UP_AFTER = 10 * 60 * 1000;
const SLOW_POLL = 10000;
// A session this short counts towards QUICK_LOSSES in a row, after which it stops: something ends each one.
const QUICK = 10000;
const QUICK_LOSSES = 5;

/**
 * What the new process is told of the old one's session.
 * @typedef {{ lostAt: number, browserId: string | null, clients: (string | null)[], history: string[], quickLosses: number }} Handoff
 */

// Why this REPL cannot reconnect, though it was not told not to; null when it can.
/** @param {number} quickLosses */
function obstacle(quickLosses) {
  if (quickLosses >= QUICK_LOSSES) return `Not reconnecting: the last ${QUICK_LOSSES} connections were each lost within ${QUICK / 1000}s.`;
  if (process.platform === 'win32') return 'The REPL cannot reconnect by itself on Windows.';
  // @types/node is of the oldest Node in engines, which has no execve.
  if (typeof (/** @type {any} */ (process).execve) !== 'function') return `The REPL reconnects by itself on Node 22.15 or newer, but not 23.0 to 23.10 (this is ${process.version}).`;
  return null;
}

/**
 * @param {number} connectedAt
 * @param {Handoff | null} last
 */
function quickLosses(connectedAt, last) {
  return Date.now() - connectedAt < QUICK ? (last?.quickLosses || 0) + 1 : 0;
}

// The folder of its own that a handoff file is in, or null for a file that restart did not write.
/** @param {string} file */
function handoffFolder(file) {
  const folder = path.dirname(path.resolve(file));
  return path.dirname(folder) === path.resolve(os.tmpdir()) && path.basename(folder).startsWith(FOLDER) && path.basename(file) === FILE ? folder : null;
}

/** @param {string} file */
function removeHandoff(file) {
  fs.unlinkSync(file);
  fs.rmdirSync(path.dirname(file));
}

// Does not return, unless the process could not be replaced: then it throws.
/** @param {Handoff} handoff */
function restart(handoff) {
  // In a file only the user can read: the history holds what was typed.
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), FOLDER)), FILE);
  fs.writeFileSync(file, JSON.stringify(handoff), { mode: 0o600 });
  try {
    /** @type {any} */ (process).execve(process.execPath, [process.execPath, ...process.execArgv, ...process.argv.slice(1)], { ...process.env, [HANDOFF]: file });
  } catch (error) {
    removeHandoff(file);
    throw error;
  }
}

/** @returns {Handoff | null} null in a REPL that was not restarted */
function takeHandoff() {
  const file = process.env[HANDOFF];
  if (!file) return null;
  delete process.env[HANDOFF];
  if (!handoffFolder(file)) return null;
  const handoff = JSON.parse(fs.readFileSync(file, 'utf8'));
  removeHandoff(file);
  return handoff;
}

// What is typed or piped in while it waits is dropped, not left for the next prompt to run in a session it
// was not meant for. The end of the input stops the REPL, as at the prompt; so do Ctrl-C and Ctrl-D, which a
// raw terminal hands over as characters.
/** @param {() => void} stop */
function dropInput(stop) {
  const { stdin } = process;
  const raw = (/** @type {boolean} */ on) => { if (stdin.isTTY) stdin.setRawMode(on); };
  const onData = (/** @type {Buffer} */ data) => { if (stdin.isTTY && (data.includes(3) || data.includes(4))) stop(); };
  const onEnd = () => { out.error('Input ended; disconnecting.'); stop(); };
  raw(true);
  stdin.on('data', onData);
  stdin.on('end', onEnd);
  return () => {
    stdin.off('data', onData);
    stdin.off('end', onEnd);
    raw(false);
    stdin.pause();
  };
}

/**
 * Tries connect until it succeeds; null once it gives up or the REPL is stopped. unattended:
 * with no terminal. hasPrompt: with input to read, unlike in the background. explain says what a connection
 * that timed out is held up by.
 * @template T
 * @param {() => Promise<T>} connect
 * @param {{ handoff: Handoff, url: string, unattended: boolean, hasPrompt: boolean, stop: () => void, explain: (error: Error) => string }} options
 * @returns {Promise<T | null>}
 */
async function waitForBrowser(connect, { handoff, url, unattended, hasPrompt, stop, explain }) {
  // The pane's last line while it waits: send and where know a REPL in tmux by it (lib/send.js).
  const say = () => out.log(`Waiting for Chrome at ${url} since ${clock(handoff.lostAt)}${unattended ? '' : ' (Ctrl-C stops)'}`);
  const letGo = hasPrompt ? dropInput(stop) : () => {};
  // Time awake: a step counts for no more than it can take, so a suspended computer uses up one at most.
  let awake = 0;
  let explained = '';
  say();
  try {
    for (let first = !handoff.quickLosses; ; first = false) {
      const wait = first ? 0 : awake < GIVE_UP_AFTER ? POLL : SLOW_POLL;
      await new Promise(resolve => setTimeout(resolve, wait));
      if (state.stopping) return null;
      const began = Date.now();
      try { return await connect(); } catch (error) {
        if (state.stopping) return null;
        // Nothing listening is what it waits out; anything else is worth saying, once.
        const text = /ECONNREFUSED/.test(`${error.code} ${error.message}`) ? '' : /timeout/i.test(error.message) ? explain(error) : `Not connected yet: ${String(error.message).split('\n')[0]}`;
        if (text && text !== explained) { out.error(text); say(); }
        explained = text || explained;
      }
      awake += wait + Math.min(Date.now() - began, 30000);
      if (unattended && awake >= GIVE_UP_AFTER) return null;
    }
  } finally { letGo(); }
}

// Which browser answered: the same one means only the connection was lost.
/** @param {Handoff} handoff */
function whichBrowser(handoff) {
  if (!handoff.browserId || !state.browserId) return 'Chrome';
  return handoff.browserId === state.browserId ? 'the same Chrome, which had kept running' : 'a different Chrome: it was restarted, or another one took its place';
}

module.exports = { obstacle, quickLosses, restart, takeHandoff, waitForBrowser, whichBrowser, GIVE_UP_AFTER };
