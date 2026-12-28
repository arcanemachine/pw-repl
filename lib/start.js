// Connects to the browser and runs the prompt (and the server with serve).
const { chromium } = require('playwright-core');
const { connectTo } = require('./connection');
const readline = require('readline');
const { state, clientNames, withTimeout, shutdown, onBeforeExit, beforeExit } = require('./state');
const out = require('./output');
const { watchPage, complete } = require('./commands');
const { listTabs, openTab, markStartTab } = require('./tabs');
const { tabState } = require('./tabstate');
const runner = require('./runner');
const reconnect = require('./reconnect');
const { clock } = require('./util');

// A browser --launch starts has its own address instead.
let CDP_URL = process.env.PW_CDP_URL || 'http://localhost:9222';
const CONNECT_TIMEOUT = 15000;

/**
 * run's and serve's options, from the command line.
 * @typedef {{ serve: boolean, endpoint: string | null, startUrl: string | null, background: boolean, launch: boolean,
 *   headed: boolean, reconnect: boolean, chromeArgs: string[], pidFile: string | null }} StartOptions
 */

// What to do about a browser that cannot be reached, rather than the bare socket error.
/** @param {Error} error */
function connectHelp(error) {
  const reason = String(error.message).split('\n')[0].replace(/^browserType\.connectOverCDP: /, '');
  if (/timeout/i.test(reason)) {
    return `Chromium at ${CDP_URL} answered but did not finish attaching within ${CONNECT_TIMEOUT / 1000}s. A tab with a\ndialog open (alert, confirm) holds this up: answer it or close that tab, then try again.`;
  }
  return `No browser answered at ${CDP_URL} (${reason}).

pw-repl needs a Chromium-based browser (Chrome, Chromium, Edge, ...) started with remote debugging:
  chrome --remote-debugging-port=9222 --user-data-dir="$HOME/.config/chrome-debug"
  chrome --headless=new --remote-debugging-port=9222 --user-data-dir=/tmp/chrome-headless
It needs a --user-data-dir of its own: Chrome does not open the port on its default profile.
curl ${CDP_URL}/json/version checks that it answers; PW_CDP_URL points at a browser elsewhere.
Or let pw-repl start a private one for this REPL: pw-repl run --launch (or serve --launch).`;
}

// The command this REPL was started with, to start it again: a background one runs as serve, with
// --background left out of its arguments.
function startedAs() {
  const args = process.argv.slice(2).map(a => (/[\s"'$]/.test(a) ? JSON.stringify(a) : a));
  if (process.env.PW_REPL_PID_FILE && args[0] === 'serve') args.splice(1, 0, '--background');
  return ['pw-repl', ...args].join(' ');
}

async function connect() {
  const connection = await connectTo(CDP_URL, CONNECT_TIMEOUT);
  try {
    const browser = await chromium.connectOverCDP(connection.transport, { timeout: CONNECT_TIMEOUT, noDefaults: true });
    return { browser, browserId: connection.browserId, whyClosed: connection.whyClosed };
  } catch (error) {
    connection.transport.close();
    throw error;
  }
}

// What the server tells a sender while the REPL waits for its browser.
/** @param {number} lostAt */
function waitingText(lostAt) {
  return `The REPL lost its connection to Chrome at ${clock(lostAt)}, and reconnects by itself once Chrome answers at ${CDP_URL}; do not start another.`;
}

// Ctrl-C, or a signal, while the REPL shuts down to reconnect: it stops instead.
let stopAsked = false;

// The browser is gone. What was running or queued is answered, never run again; then the REPL starts over
// and waits for the browser (lib/reconnect.js), or exits where it cannot or was told not to.
/**
 * @param {StartOptions} options
 * @param {{ why: string, connectedAt: number, ready: boolean, handoff: import('./reconnect').Handoff | null }} loss
 */
async function lost(options, { why, connectedAt, ready, handoff }) {
  const lostAt = Date.now();
  const willing = options.reconnect && !options.launch && ready;
  const quickLosses = reconnect.quickLosses(connectedAt, handoff);
  const obstacle = willing ? reconnect.obstacle(quickLosses) : null;
  const again = willing && !obstacle;
  state.connectionLost = true;
  state.stopping = true;
  if (state.rl) endPromptLine();
  const what = `Chromium connection lost at ${clock(lostAt)} (${why})`;
  if (again) {
    state.serving = false;
    state.waiting = waitingText(lostAt);
    // Not part of the running command's answer, which says it in its own words.
    out.aside(`${what}; the REPL reconnects once Chrome answers. Running and queued commands are not run again.`);
    runner.answerLost('The REPL reconnects by itself once Chrome answers.');
  } else {
    process.exitCode = 1;
    out.error(`${what}; queued commands will not run.${obstacle ? ` ${obstacle}` : ''} Start the REPL again to carry on: ${startedAs()}`);
    runner.answerLost('The REPL is shutting down.');
  }
  await shutdown();
  await beforeExit();
  if (!again) process.exit(1);
  if (stopAsked) return;
  // Lost again before the prompt was back, or before a client was told of the last time: carried over.
  const history = state.rl?.history || handoff?.history || [];
  const clients = [...new Set([...clientNames(), ...runner.untold()])];
  state.rl?.close();
  try {
    reconnect.restart({ lostAt, browserId: state.browserId, clients, history, quickLosses });
  } catch (error) {
    out.error(`The REPL could not start over (${error.message}). Start it again to carry on: ${startedAs()}`);
    process.exit(1);
  }
}

/** @param {StartOptions} options */
async function start(options) {
  // From the process this one replaced, when that lost its browser. The start URL is open already.
  const handoff = reconnect.takeHandoff();
  const START_URL = handoff ? null : options.startUrl || process.env.PW_START_URL || null;
  if (handoff) state.waiting = waitingText(handoff.lostAt);
  // First, so a terminal or a log says which pw-repl ran; where names the skill to compare a saved one with.
  const skill = require('./skill').current();
  out.log(`pw-repl ${skill.version} (skill ${skill.hash})`);
  if (options.pidFile) require('./background').markStopInLog();
  if (options.pidFile && handoff) require('./background').claimPidFile(options.pidFile);
  const serving = options.serve ? await require('./server').serve(options.endpoint) : null;
  if (options.launch) {
    state.startingStep = 'launching a Chromium of its own';
    const launched = await require('./launch').launch({ headed: options.headed, extraArgs: options.chromeArgs });
    onBeforeExit(launched.stop);
    CDP_URL = launched.url;
    out.log(`Launched a ${launched.headed ? 'visible' : 'headless'} Chromium of this REPL's own; it stops with the REPL:`);
    out.log(`  ${launched.command}`);
    if (launched.note) out.log(launched.note);
    out.log(`Another REPL reaches it with PW_CDP_URL=${CDP_URL}`);
  }
  state.cdpUrl = CDP_URL;
  state.launched = !!options.launch;
  /** @type {Awaited<ReturnType<typeof connect>> | null} */
  let connected;
  if (handoff) {
    state.startingStep = 'waiting for Chrome';
    connected = await reconnect.waitForBrowser(connect, { handoff, url: CDP_URL, unattended: !process.stdin.isTTY, hasPrompt: !options.pidFile, stop, explain: connectHelp });
    if (!connected && state.stopping) return;
    if (!connected) throw new Error(`Chrome has not answered at ${CDP_URL} for ${reconnect.GIVE_UP_AFTER / 60000} minutes; the REPL stops waiting. Start it again to carry on: ${startedAs()}`);
  } else {
    out.log(`Connecting to ${CDP_URL}...`);
    state.startingStep = 'connecting to the browser';
    try { connected = await connect(); } catch (error) { throw new Error(connectHelp(error)); }
  }
  const { browser, browserId, whyClosed } = connected;
  const connectedAt = Date.now();
  state.browser = browser;
  state.browserId = browserId;
  if (state.stopping) {
    try { await withTimeout(state.browser.close(), 'Chromium shutdown'); }
    catch (error) { process.exitCode = 1; out.error(`Could not confirm Chromium shutdown: ${error.message}`); }
    return;
  }
  // A browser lost while the REPL first starts ends it, as one that is not there does.
  let ready = !!handoff;
  browser.on('disconnected', () => {
    if (!state.stopping) void lost(options, { why: whyClosed(), connectedAt, ready, handoff });
  });
  const which = handoff ? reconnect.whichBrowser(handoff) : '';
  out.log(handoff ? `Reconnected at ${clock(connectedAt)} to ${which}` : 'Connected to Chromium via CDP');

  const contexts = state.browser.contexts();
  const pages = contexts.flatMap(c => c.pages());

  // Nothing is selected to begin with: the first tab may be someone else's.
  state.page = null;
  state.tabListing = pages.slice();

  // Hooks first, so the start URL's own requests, logs and dialogs are recorded.
  for (const ctx of contexts) {
    ctx.on('page', p => watchPage(p, true));
    ctx.pages().forEach(p => watchPage(p));
  }

  if (handoff) {
    for (const p of pages) tabState(p).refsTakenBy = new Set();
    runner.tellReconnected(`Not run: the REPL lost its connection to Chrome at ${clock(handoff.lostAt)} and reconnected at ${clock(connectedAt)} to ${which}. Your selected tab, your snapshot refs and the modes you had on are gone, and tab numbers may have changed. Send tab to list the tabs and select yours, then send this again if it still applies. (Said once.)`, handoff.clients);
  }

  if (START_URL) {
    state.startingStep = 'opening the start URL';
    // A Chromium the REPL launched has only its first blank tab, which nobody else is using: the start
    // URL goes there, rather than into a second tab behind a blank one.
    const first = state.launched && pages.length === 1 && pages[0].url() === 'about:blank' ? pages[0] : null;
    if (first) Object.assign(tabState(first), { opened: true, owner: state.client });
    state.page = first || await openTab();
    markStartTab(state.page);
    await state.page.goto(START_URL, { waitUntil: 'networkidle', timeout: 15000 });
    out.log(`Opened ${state.page.url()}${first ? '' : ' in a new tab'}`);
  }

  out.log('');
  await listTabs();
  out.log('');
  if (!state.page) out.log('No tab is selected: tab new [url] opens one of your own, tab <index|url-part> selects one.');
  state.waiting = null;
  ready = true;
  if (serving) serving();
  // In the background there is no prompt: commands come only through the server.
  if (options.pidFile) {
    if (!handoff) require('./background').claimPidFile(options.pidFile);
    out.onIdlePrint({ idle: () => !runner.busy() && !state.stopping, print: text => console.log(text) });
    const e = require('./background').endpointFlag(options.endpoint);
    out.log(`Running in the background: pw-repl attach${e} to use it, pw-repl stop${e} to stop it.`);
    return;
  }
  if (!options.serve && !process.env.TMUX) {
    out.log('Tip: run it in a tmux session named pw-repl so pw-repl send can reach it, or use pw-repl serve.');
  }
  out.log("Run 'help' to see the commands. They act on the selected tab (*).");
  out.log('');

  // The prompt shows whether the command server is on.
  state.promptBase = options.serve ? 'pw[serve]> ' : 'pw> ';
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: state.promptBase,
    completer: complete,
    historySize: 1000,
    removeHistoryDuplicates: true,
  });
  state.rl = rl;
  if (handoff) rl.history.push(...handoff.history);
  out.onIdlePrint({
    idle: () => !runner.busy() && !state.stopping,
    print: text => {
      if (process.stdout.isTTY) { readline.clearLine(process.stdout, 0); readline.cursorTo(process.stdout, 0); }
      console.log(text);
      rl.prompt(true);
    },
  });

  rl.prompt();
  rl.on('line', line => {
    // Up-arrow should bring back the command, not the caller's completion id.
    const bare = line.trim().replace(/^@[A-Za-z0-9][A-Za-z0-9._-]*\s+/, '');
    if (bare !== line.trim() && rl.history[0] === line.trim()) {
      rl.history.shift();
      if (bare && rl.history[0] !== bare) rl.history.unshift(bare);
    }
    runner.enqueue(line);
  });
  // Input ends with Ctrl-D, or at once when nothing is attached to it (e.g.
  // started in the background), so it says why it stops.
  rl.on('close', () => {
    if (state.stopping) return;
    endPromptLine();
    // With no terminal (an agent's shell, a pipe), input ends at once: say what runs without one.
    out.error(process.stdin.isTTY ? 'Input ended; disconnecting.' : 'Input ended (stdin is not a terminal); disconnecting. pw-repl serve --background runs it without one.');
    runner.answerWaiting('The REPL is shutting down: its input ended.');
    runner.drained().then(() => shutdown(), () => shutdown())
      .then(beforeExit).then(() => process.exit(process.exitCode || 0));
  });
  rl.on('SIGINT', stop);
}

// Ctrl-C and Ctrl-D leave the cursor after the prompt; what follows belongs
// on a line of its own.
function endPromptLine() {
  process.stdout.write('\n');
}

// Like quit: a server command still running is answered before the REPL exits.
function stop() {
  stopAsked = true;
  endPromptLine();
  runner.answerInterrupted();
  shutdown().then(beforeExit).then(() => process.exit(process.exitCode || 0));
}

// SIGHUP too: closing the terminal must still remove the server's socket. SIGINT is Ctrl-C before the
// prompt reads it (while --launch starts Chromium, or while connecting): without this, node exits at
// once and leaves a launched Chromium running.
for (const signal of ['SIGTERM', 'SIGHUP', 'SIGINT']) process.on(signal, stop);

// Stopped while it starts (Ctrl-C), what was under way fails as the browser goes: stop() says nothing
// of that, and exits.
module.exports = { start: (/** @type {StartOptions} */ options) => start(options).catch(e => { if (state.stopping) return; out.error(e.message); shutdown().then(beforeExit).finally(() => process.exit(1)); }) };
