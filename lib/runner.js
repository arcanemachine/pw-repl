// Runs commands one at a time, whether they come from the prompt or the server.
// A prompt command tagged @<id> reports completion with a marker the caller can wait for.
const readline = require('readline');
const { state, clientRecord, asClient, besideQueue, beforeExit } = require('./state');
const { keepDrawing, drawUntilIdle } = require('./cdp');
const out = require('./output');
const { commands, cliCommands, needsTab } = require('./commands');
const { dialogCommand, CDP_ANSWER, CDP_REFUSED } = require('./dialogs');
const { activeModes } = require('./modes');
const { NO_TAB } = require('./util');
const { RENAMED } = require('./help');
const { stepStarted, stepEnded, stepLabel, pauseAfter } = require('./record');
const cliNames = require('./cli-names');
const { expandVariables, shellWords, REF, SELECTOR_FIRST } = require('./syntax');
const { tabState } = require('./tabstate');

/**
 * A command's outcome, as handleLine and submit report it.
 * @typedef {{ status: string, cmd: string, uncertain?: boolean }} Result
 * @typedef {NonNullable<ReturnType<typeof cliNames.translate>>} Translated
 * @typedef {(args: string, all: boolean) => Promise<unknown>} Command
 */

// playwright-cli names already explained, per client: each client is told once.
const explained = new Set();

// The line saying what a playwright-cli name is here, the first time its client uses it.
/**
 * @param {string} text
 * @param {Translated} translated
 * @param {string | null} [client]
 */
function explain(text, translated, client = state.client) {
  const name = translated.key || text.split(/\s/)[0];
  const key = `${client ?? ''}\0${name}`;
  if (explained.has(key)) return null;
  explained.add(key);
  return `(playwright-cli's ${name} is ${translated.as} here)`;
}

// quit and dialog skip the queue; so do playwright-cli's dialog-accept and dialog-dismiss, and a sent
// watch new --wait (besideQueueArgs).
const DIALOG = /^dialog(?:-accept|-dismiss)?(?:\s|$)/;

// A timeout here cannot have changed anything, so it is an ordinary error. Any
// other command that times out may or may not have done what it was sent to
// do; that is reported, and the REPL carries on.
const READ_ONLY = new Set(['info', 'clipboard', 'listeners', 'text', 'html', 'attrs', 'count', 'visible', 'links', 'inputs',
  'snapshot', 'screenshot', 'wait', 'sleep', 'requests', 'body', 'console', 'messages', 'cookies', 'storage', 'capture', 'help']);

// Commands that work with no tab selected.
const NO_TAB_NEEDED = new Set(['tab', 'modes', 'capture', 'profile', 'record', 'dialog', 'help', 'quit', 'tab-select', 'close', 'window']);

// Commands that accept --all, right after the command or at the end, to lift the output limit.
const INSPECTION = ['info', 'listeners', 'text', 'html', 'attrs', 'links', 'inputs', 'eval', 'cdp', 'clipboard', 'cookies', 'storage', 'capture', 'profile', 'body', 'console', 'messages', 'snapshot', 'watch', 'framelog'];

const SUBCOMMANDS = ['run', 'serve', 'attach', 'stop', 'send', 'where', 'skill'];

let queue = Promise.resolve();
// The server command running now, so a quit at the prompt can answer it.
/** @type {{ text: string, resolve: (value: any) => void, answered: boolean } | null} */
let inFlight = null;

// Server commands not begun yet, each by how it is answered, and the ids of tagged prompt lines not done
// yet: answered at once when the browser is lost.
/** @type {Set<(note: string) => void>} */
const queued = new Set();
/** @type {Set<string>} */
const tagged = new Set();

// After the REPL reconnected, what its clients from before are told, and which are still to be told. Their
// next command may rest on what is gone (a tab number, the selected tab), so it is not run.
let reconnected = '';
/** @type {Set<string | null>} */
const toTell = new Set();

/**
 * @param {string} notice
 * @param {(string | null)[]} clients
 */
function tellReconnected(notice, clients) {
  reconnected = notice;
  for (const client of clients) toTell.add(client);
}

function untold() {
  return [...toTell];
}

// Commands whose words are text for the user, never an element.
const TEXT_ONLY = new Set(['toast', 'title']);

// A snapshot ref in a tab from before the REPL reconnected, which this client has taken no snapshot of
// since. Refs are numbered from e1 again on a new connection, so another client's snapshot could give an
// old ref to another element.
/**
 * @param {string} cmd
 * @param {string} args
 */
function oldRef(cmd, args) {
  const taken = state.page && tabState(state.page).refsTakenBy;
  if (!taken || taken.has(state.client) || NO_TAB_NEEDED.has(cmd) || TEXT_ONLY.has(cmd)) return null;
  const words = shellWords(args);
  // fill's text and eval's JavaScript can hold a word that reads as a ref.
  const targets = SELECTOR_FIRST.has(cmd) ? words.slice(0, 1) : cmd === 'eval' ? words.slice(-1) : words;
  for (const word of targets) {
    // Written out as Playwright's selector, it can be one part of a longer one: aria-ref=e5 >> nth=0.
    const ref = REF.test(word) ? word : /aria-ref=(\w+)/.exec(word)?.[1];
    if (ref) return ref;
  }
  return null;
}

/** @param {string} line */
function parseInput(line) {
  const trimmed = line.trim();
  const match = /^@([A-Za-z0-9][A-Za-z0-9._-]*)\s+([\s\S]+)$/.exec(trimmed);
  return { text: match ? match[2] : trimmed, token: match ? match[1] : null };
}

/** @param {PwError} error */
function isUncertain(error) {
  if (typeof error.uncertain === 'boolean') return error.uncertain;
  const message = error.message || '';
  if (!/timed out|timeout|connection (?:lost|closed)/i.test(message)) return false;
  // Playwright's call log shows whether the element was ever found; if not, nothing was done.
  return !(/waiting for locator/.test(message) && !/resolved to/.test(message));
}

let running = 0;

// True while a command is running: its own output ends with a fresh prompt.
function busy() {
  return running > 0;
}

// A queued command runs as its client; quit and dialog, which skip the queue, run as the client of
// the queued command running now, so a dialog that holds a client's click answers in that client's tab.
// run is the command's record (asClient).
/**
 * @param {string} text
 * @param {string | null} client
 * @param {{ cancelled?: boolean }} [run]
 * @returns {Promise<Result>}
 */
async function execute(text, client, direct = false, run = {}) {
  running += 1;
  try {
    return direct ? await executeCommand(text) : await asClient(client, () => executeCommand(text), run);
  } finally {
    running -= 1;
  }
}

/**
 * @param {string} text
 * @returns {Promise<Result>}
 */
async function executeCommand(text) {
  if (state.connectionLost) return { status: 'error', cmd: '' };
  if (!text) return { status: 'ok', cmd: '' };
  const translated = cliNames.translate(text);
  if (translated?.refuse) {
    out.error(`Error: ${translated.refuse}`);
    return { status: 'error', cmd: text.split(/\s/)[0] };
  }
  if (translated) {
    const note = explain(text, translated);
    if (note) out.log(note);
    if (translated.steps) return runSteps(translated);
    text = /** @type {string} */ (translated.text);
  }
  const spaceIdx = text.indexOf(' ');
  const cmd = spaceIdx === -1 ? text : text.slice(0, spaceIdx);
  let args = spaceIdx === -1 ? '' : text.slice(spaceIdx + 1);
  let all = false;
  if (INSPECTION.includes(cmd) && /^--all(?:\s|$)/.test(args)) { all = true; args = args.slice(5).trimStart(); }
  // At the end too, where the truncation note's reader tends to put it (console 200 --all).
  else if (INSPECTION.includes(cmd) && /(?:^|\s)--all$/.test(args)) { all = true; args = args.slice(0, -5).trimEnd(); }
  // wait request counts responses since the previous command began.
  state.previousCommandAt = state.currentCommandAt;
  state.currentCommandAt = Date.now();
  const run = Object.hasOwn(commands, cmd) ? /** @type {Record<string, Command>} */ (commands)[cmd] : translated && Object.hasOwn(cliCommands, cmd) ? /** @type {Record<string, Command>} */ (cliCommands)[cmd] : null;
  if (!run) {
    // An agent fresh from the skill tries send where; those are the command line's, not the REPL's.
    if (SUBCOMMANDS.includes(cmd)) {
      out.error(`Error: ${cmd} is a pw-repl subcommand, run at the shell: pw-repl ${cmd}${args ? ' ...' : ''}`);
      return { status: 'error', cmd };
    }
    if (Object.hasOwn(RENAMED, cmd)) {
      out.error(`Error: ${cmd} is now ${/** @type {Record<string, string>} */ (RENAMED)[cmd]}: help ${/** @type {Record<string, string>} */ (RENAMED)[cmd].split(' ')[0]}`);
      return { status: 'error', cmd };
    }
    out.log(`Unknown command: ${cmd}. Type 'help' for commands.`);
    return { status: 'error', cmd };
  }
  if (!NO_TAB_NEEDED.has(cmd) && needsTab(cmd, args) && (!state.page || state.page.isClosed())) {
    out.error(`Error: ${NO_TAB}`);
    return { status: 'error', cmd };
  }
  const old = oldRef(cmd, args);
  if (old) {
    out.error(`Error: ${old} may be from before the REPL reconnected to Chrome, and may now be another element, so nothing was done; take a snapshot of this tab and use its refs.`);
    return { status: 'error', cmd };
  }
  // A recording tab notes when each command that may change it ran, for its steps file (help record).
  const step = READ_ONLY.has(cmd) || NO_TAB_NEEDED.has(cmd) || !state.page || state.page.isClosed() ? null : stepStarted(state.page, stepLabel(cmd, args));
  // Drawing while it acts, so a tab behind another does not slow its clicks (lib/cdp.js).
  if (!NO_TAB_NEEDED.has(cmd) && state.page && !state.page.isClosed()) await keepDrawing(state.page);
  try {
    await run(args, all);
    stepEnded(step, false);
    await pauseAfter(state.page, cmd);
  } catch (e) {
    stepEnded(step, true);
    // Playwright colours its call log; the codes are noise anywhere but a terminal.
    e.message = String(e.message || '').replace(/\x1b\[[0-9;]*m/g, '');
    // A page's own error (eval's SyntaxError, a cdp method not found) without Playwright's method name
    // or the stack of its injected script, which point at Playwright, not at the line that was sent.
    e.message = e.message.split('\n').filter((/** @type {string} */ line) => !/^\s+at /.test(line)).join('\n')
      .replace(/^(?:page|frame|elementHandle|jsHandle|cdpSession)\.(?:evaluate|evaluateHandle|send): /, '');
    // A ref from a document the tab has left (f1e3, two loads on), whose frame Playwright no longer knows:
    // said as any other stale ref is, whichever command was given it.
    const [, staleRef] = /Invalid frame in aria-ref selector "aria-ref=(\w+)/.exec(e.message) || [];
    if (staleRef) e.message = `No element matches ${staleRef}\n${staleRef} is a snapshot ref; if the page changed since that snapshot, take a new one.`;
    out.error(`Error: ${e.message}`);
    const uncertain = !READ_ONLY.has(cmd) && isUncertain(e);
    if (uncertain) out.error('Outcome unknown: it timed out after it began acting on the page. Check the page before trying again.');
    return { status: 'error', cmd, uncertain };
  } finally {
    drawUntilIdle();
  }
  if (cmd === 'quit' && state.shutdownFailed) return { status: 'error', cmd };
  return { status: 'ok', cmd };
}

// A playwright-cli command that is several here, run in turn until one fails.
/**
 * @param {{ steps: string[], failed?: string }} translated
 * @returns {Promise<Result>}
 */
async function runSteps({ steps, failed }) {
  /** @type {Result | undefined} */
  let result;
  for (const [i, step] of steps.entries()) {
    result = await executeCommand(step);
    if (result.status !== 'ok') {
      if (i && failed) out.error(failed);
      return result;
    }
  }
  // A command that is several has at least one step.
  return /** @type {Result} */ (result);
}

// watch new --wait, sent to the server, skips the queue as well: it waits for as long as someone takes to
// act in the browser, which must not hold every other client's commands. It reads only what the watch
// recorded, never the page, and so runs beside whatever command is running. It does not go through
// executeCommand: it is no step of a recording, and is not the previous command wait request counts from.
/**
 * @param {string} text
 * @returns {{ args: string, all: boolean } | null}
 */
function besideQueueArgs(text) {
  const match = /^watch\s+([\s\S]*)$/.exec(text.trim());
  if (!match) return null;
  let args = match[1].trim();
  let all = false;
  if (/^--all(?:\s|$)/.test(args)) { all = true; args = args.slice(5).trimStart(); }
  else if (/(?:^|\s)--all$/.test(args)) { all = true; args = args.slice(0, -5).trimEnd(); }
  return /^new\s+--wait(?:[=\s]|$)/.test(args) ? { args, all } : null;
}

// Those waiting now, so a quit can answer them.
/** @type {Set<(result: { status: string, output: string, interrupted?: boolean }) => void>} */
const waiting = new Set();

/**
 * @param {string} text the command as sent, shown in the pane
 * @param {{ args: string, all: boolean }} parsed
 * @param {string | null} client
 * @param {AbortSignal | null} signal
 * @returns {Promise<{ status: string, output: string }>}
 */
function runBesideQueue(text, { args, all }, client, signal) {
  const tag = `[server${client ? `:${client}` : ''}] ${text}`;
  // Its answer may come minutes later, among other commands' lines: it is shown under the command again.
  out.aside(tag);
  /** @type {{ cancelled: boolean, sink: string[] }} */
  const record = { cancelled: false, sink: [] };
  return new Promise(resolve => {
    let answered = false;
    /** @param {{ status: string, output: string, interrupted?: boolean }} result */
    const finish = (result, pane = `${tag}\n${result.output}`) => {
      if (answered) return;
      answered = true;
      waiting.delete(finish);
      signal?.removeEventListener('abort', onAbort);
      if (!result.interrupted) out.aside(pane);
      resolve(result);
    };
    const onAbort = () => {
      record.cancelled = true;
      finish({ status: 'error', output: 'Cancelled: the sender gave up.' }, `${tag}: cancelled, its sender gave up`);
    };
    waiting.add(finish);
    if (signal?.aborted) return onAbort();
    signal?.addEventListener('abort', onAbort, { once: true });
    besideQueue(client, () => commands.watch(args, all), record).then(
      () => finish({ status: 'ok', output: record.sink.join('\n') }),
      error => {
        record.sink.push(`Error: ${String(error.message || '').replace(/\x1b\[[0-9;]*m/g, '')}`);
        finish({ status: 'error', output: record.sink.join('\n') });
      },
    );
  });
}

// Answers each watch new --wait now: the REPL is stopping, and may exit before its next look.
/** @param {string} note */
function answerWaiting(note) {
  for (const finish of [...waiting]) finish({ status: 'error', output: note, interrupted: true });
}

// A quit does not wait for the running server command, which may never finish
// once the browser is gone, so its sender is answered now. A read-only command
// changed nothing; any other may or may not have done what it was sent to do.
function answerInterrupted(why = 'The REPL quit before this command finished', then = '') {
  answerWaiting(`${why}.${then}`);
  if (!inFlight) return;
  const flight = inFlight;
  inFlight = null;
  flight.answered = true;
  const cmd = flight.text.split(' ')[0];
  const known = READ_ONLY.has(cmd);
  const note = `${why}${known ? '.' : '; its outcome is unknown.'}${then}`;
  const output = out.take();
  flight.resolve({ status: 'error', output: output ? `${output}\n${note}` : note, uncertain: !known, interrupted: true });
}

// The browser was lost: whatever was running or queued is answered now, and never run again.
/** @param {string} then what the REPL does next */
function answerLost(then) {
  answerInterrupted('The connection to Chrome was lost before this command finished', ` ${then}`);
  for (const drop of [...queued]) drop(`Not run: the connection to Chrome was lost before it began. ${then}`);
  for (const token of [...tagged]) markDone(token, 'error');
}

/**
 * @param {string | null} token
 * @param {string} status
 */
function markDone(token, status) {
  if (token && tagged.delete(token)) out.log(`[[pw-done:${token}:${status}]]`);
}

/** @param {string} line */
async function handleLine(line, direct = false) {
  const input = parseInput(line);
  const done = (/** @type {string} */ status) => markDone(input.token, status);
  if (state.stopping) return done('error');
  // A tagged line is a sender's, typed in by send; the user at the prompt has just seen the REPL reconnect.
  if (input.token && toTell.delete(null)) {
    out.error(reconnected);
    done('error');
    return prompt();
  }
  if (/^quit(?:\s|$)/.test(input.text)) answerInterrupted();
  const result = await execute(input.text, null, direct);
  done(result.status);
  if (result.cmd === 'quit') { await beforeExit(); process.exit(process.exitCode || 0); }
  if (!state.stopping) prompt();
}

// The prompt starts with the modes on in the selected tab: (watch network:off) pw>.
/** @param {boolean} [preserveCursor] */
function prompt(preserveCursor) {
  if (!state.rl) return;
  const page = clientRecord(null).page;
  const modes = page && !page.isClosed() ? activeModes(page) : [];
  state.rl.setPrompt(`${modes.length ? `(${modes.join(' ')}) ` : ''}${state.promptBase}`);
  state.rl.prompt(preserveCursor);
}

// quit and dialog skip the queue: quit so it works while a long command runs,
// dialog because the commands queued behind a dialog wait for its answer.
/** @param {string} line */
function enqueue(line) {
  const { text, token } = parseInput(line);
  if (token) tagged.add(token);
  const direct = /^quit(?:\s|$)/.test(text) || DIALOG.test(text);
  if (CDP_ANSWER.test(text)) out.error(`Error: ${CDP_REFUSED}`);
  else if (direct) handleLine(line, true).catch(e => out.error(`Error: ${e.message}`));
  else queue = queue.then(() => handleLine(line)).catch(e => out.error(`Error: ${e.message}`));
}

// Server commands share the prompt's queue and are echoed to the pane, so
// someone watching sees everything an agent does.
// client names the sender: its commands show as [server:<client>] and use its own selected tab.
// vars: values for the {{ PW_NAME }} variables in text (from send), filled in to run it; text is shown
// as written, so a password in one is not in the command as the pane, the log and the prompt's history show it.
// signal aborts when the sender gives up (send -t): a command still queued is dropped, and one
// running is no longer waited for, so the queue moves on; whatever it set going may still run.
/**
 * @param {string} text
 * @param {string | null} [client]
 * @param {Record<string, string> | null} [vars]
 * @param {AbortSignal | null} [signal]
 */
function submit(text, client = null, vars = null, signal = null) {
  let run = text;
  if (vars) {
    try { run = expandVariables(text, vars); } catch (error) { return Promise.resolve({ status: 'error', output: `Error: ${error.message}` }); }
  }
  if (toTell.delete(client)) {
    out.aside(`[server${client ? `:${client}` : ''}] ${text}\n${reconnected}`);
    return Promise.resolve({ status: 'error', output: reconnected });
  }
  if (DIALOG.test(run)) return answerDialog(text, client, run);
  const beside = besideQueueArgs(run);
  if (beside) return state.stopping ? Promise.resolve({ status: 'error', output: 'The REPL is shutting down.' }) : runBesideQueue(text, beside, client, signal);
  if (CDP_ANSWER.test(text)) {
    console.log(`[server${client ? `:${client}` : ''}] ${text}\nError: ${CDP_REFUSED}`);
    return Promise.resolve({ status: 'error', output: `Error: ${CDP_REFUSED}` });
  }
  return new Promise(resolve => {
    const drop = (/** @type {string} */ note) => { queued.delete(drop); resolve({ status: 'error', output: note }); };
    queued.add(drop);
    queue = queue.then(async () => {
      queued.delete(drop);
      if (state.stopping) return resolve({ status: 'error', output: 'The REPL is shutting down.' });
      if (signal?.aborted) {
        console.log(`[server${client ? `:${client}` : ''}] ${text}: dropped, its sender gave up before it ran`);
        return resolve({ status: 'error', output: 'Dropped: the sender gave up before it ran.' });
      }
      // Printed above whatever the user at the prompt is typing, which is
      // redrawn afterwards rather than broken up.
      if (process.stdout.isTTY) { readline.clearLine(process.stdout, 0); readline.cursorTo(process.stdout, 0); }
      out.log(`[server${client ? `:${client}` : ''}] ${text}`);
      // So the user at the prompt can bring an agent's command back with up-arrow.
      if (state.rl?.history && state.rl.history[0] !== text) {
        state.rl.history.unshift(text);
        state.rl.history.length = Math.min(state.rl.history.length, 1000);
      }
      if (/^quit(?:\s|$)/.test(text)) {
        const output = await out.collect(async () => out.error('Error: quit is only available at the prompt'));
        resolve({ status: 'error', output });
      } else {
        /** @type {Result | undefined} */
        let result;
        const flight = { text, resolve, answered: false };
        inFlight = flight;
        const record = { cancelled: false };
        /** @type {(value: null) => void} */
        let giveUp;
        const gaveUp = new Promise(r => { giveUp = r; });
        const onAbort = () => {
          record.cancelled = true;
          out.take();
          const cmd = text.split(' ')[0];
          console.log(`[server${client ? `:${client}` : ''}] ${text}: cancelled, its sender gave up${READ_ONLY.has(cmd) ? '' : '; it may still be acting on the page'}`);
          giveUp(null);
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        const output = await Promise.race([out.collect(async () => { result = await execute(run, client, false, record); }), gaveUp]);
        signal?.removeEventListener('abort', onAbort);
        if (inFlight === flight) inFlight = null;
        if (!flight.answered) resolve(output === null ? { status: 'error', output: 'Cancelled: the sender gave up.' } : { status: /** @type {Result} */ (result).status, output, uncertain: /** @type {Result} */ (result).uncertain });
      }
      if (!state.stopping) prompt(true);
    }).catch(e => { out.error(`Error: ${e.message}`); resolve({ status: 'error', output: e.message }); });
  });
}

// Outside the queue, and so outside out.collect, whose single sink belongs to
// the command that is waiting on the dialog.
/**
 * @param {string} text
 * @param {string | null} client
 */
async function answerDialog(text, client, run = text) {
  console.log(`[server${client ? `:${client}` : ''}] ${text}`);
  const translated = cliNames.translate(run);
  const note = translated && explain(run, translated, client);
  let result;
  try { result = { status: 'ok', output: await dialogCommand((translated?.text || run).slice(6), clientRecord(client).page) }; }
  catch (error) { result = { status: 'error', output: `Error: ${error.message}` }; }
  if (note) result.output = `${note}\n${result.output}`;
  console.log(result.output);
  if (!state.stopping) prompt(true);
  return result;
}

function drained() {
  return queue;
}

module.exports = { enqueue, submit, answerInterrupted, answerWaiting, answerLost, tellReconnected, untold, drained, busy, READ_ONLY, INSPECTION, NO_TAB_NEEDED };
