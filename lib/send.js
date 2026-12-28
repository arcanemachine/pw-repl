// pw-repl send / where: one command to a running REPL, through its server
// when there is one and through its tmux pane otherwise.
//
// Exit status: 0 ok, 1 command error, 2 completion not confirmed, 64 usage or unreachable.
const fs = require('fs');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const client = require('./client');
const { durationText } = require('./util');
const { shellWords, variablesIn, commandTime, SCREENSHOT_FILE } = require('./syntax');

// With no -t, how much longer than a command's own time send waits: for what the command does after it,
// such as printing a profile.
const TIME_MARGIN = 10000;

// The prompt, after the modes on in the selected tab if any: (watch network:off) pw[serve]>
const PROMPT = /^(?:\([^()]*\) )?pw(\[serve\])?>\s*$/;
// What it shows instead while it waits for its browser to come back (lib/reconnect.js).
const WAITING = /^Waiting for Chrome at .*$/;

/**
 * send's and where's options, from the command line. timeoutGiven: -t was given, so timeout is the
 * sender's own, not the default. vars: the {{ PW_NAME }} values, once read.
 * @typedef {{ endpoint: string | null, session: string | null, client: string | null, timeout: number,
 *   command: string, file: string | null, noVars?: boolean, vars?: Record<string, string> | null,
 *   timeoutGiven?: boolean }} SendOptions
 */

/** @param {...string} args */
function tmux(...args) {
  return execFileSync('tmux', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
}

/** @param {string} session */
function hasSession(session) {
  try { tmux('has-session', '-t', session); return true; } catch { return false; }
}

// Which way a command goes: an explicit -e or -s wins, and so does a socket
// named in PW_SOCKET, even one that is gone (a tmux pane is then someone
// else's); otherwise the server when the default socket exists, else tmux.
/**
 * @param {{ endpoint: string | null, session: string | null }} options
 * @returns {{ kind: 'tmux', session: string } | { kind: 'server', endpoint: ReturnType<typeof client.parseEndpoint>, explicit: boolean, socket?: string }}
 */
function route(options) {
  const socket = process.env.PW_SOCKET || client.DEFAULT_SOCKET;
  const endpoint = options.endpoint || process.env.PW_ENDPOINT || '';
  const session = options.session || process.env.PW_TMUX_SESSION || 'pw-repl';
  if (options.session) return { kind: 'tmux', session };
  if (endpoint) return { kind: 'server', endpoint: client.parseEndpoint(endpoint), explicit: true };
  if (process.env.PW_SOCKET) return { kind: 'server', endpoint: client.parseEndpoint(socket), explicit: true };
  if (fs.existsSync(socket) && fs.statSync(socket).isSocket()) return { kind: 'server', endpoint: client.parseEndpoint(socket), explicit: false, socket };
  return { kind: 'tmux', session };
}

/** @param {string} message */
function fail(message) {
  console.error(`pw-repl: ${message}`);
  return 64;
}

// Checks a pane is running the REPL and sitting at a bare prompt. A REPL that
// is exiting is still node for a moment but never shows a fresh prompt again,
// and its last messages print on the prompt line ("pw> Browser command outcome
// is unknown; ..."), so only a bare prompt counts. That also refuses while a
// command runs or someone is typing.
/** @param {string} session */
function paneProblem(session) {
  if (!hasSession(session)) return `no tmux session '${session}' and no REPL server; pw-repl serve --background starts one (pw-repl skill: Start it)`;
  const running = tmux('display-message', '-p', '-t', session, '#{pane_current_command}').trim();
  if (running !== 'node') return `the REPL is not running in '${session}' (pane is running '${running}'); start it there with pw-repl run (pw-repl skill: Start it)`;
  if (!panePrompt(session)) {
    const waiting = paneWaiting(session);
    if (waiting) return `the REPL in '${session}' lost its browser and reconnects by itself: ${waiting}; nothing was run. Do not start another`;
    return `the REPL in '${session}' is not at a bare pw> or pw[serve]> prompt (starting, busy, being typed at, or exiting); retry once it is`;
  }
  return null;
}

// The bare prompt a pane ends on, as PROMPT matches it, or null.
/** @param {string} session */
function panePrompt(session) {
  const lines = tmux('capture-pane', '-t', session, '-p').split('\n').filter(line => line.trim());
  return PROMPT.exec(lines[lines.length - 1] || '');
}

// The line it ends on while the REPL there waits for its browser, or null. -J joins what a narrow pane wrapped.
/** @param {string} session */
function paneWaiting(session) {
  const lines = tmux('capture-pane', '-t', session, '-p', '-J').split('\n').filter(line => line.trim());
  return WAITING.exec((lines[lines.length - 1] || '').trimEnd())?.[0] || null;
}

/**
 * @param {string} session
 * @param {string} command
 * @param {number} timeoutMs
 */
async function viaTmux(session, command, timeoutMs) {
  const problem = paneProblem(session);
  if (problem) return fail(problem);
  // Random, so a marker left in the scrollback by an earlier command never matches.
  const id = crypto.randomBytes(4).toString('hex');
  tmux('send-keys', '-t', session, '-l', `@${id} ${command}`);
  tmux('send-keys', '-t', session, 'Enter');
  // -J joins lines tmux wrapped at the pane width, so long URLs stay whole.
  const capture = () => tmux('capture-pane', '-t', session, '-p', '-J', '-S', '-10000');
  const marker = new RegExp(`\\[\\[pw-done:${id}:(ok|error)\\]\\]`);
  const deadline = Date.now() + timeoutMs;
  /** @type {string | null} */
  let status = null;
  let screen = '';
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 500));
    screen = capture();
    const match = marker.exec(screen);
    if (match) { status = match[1]; break; }
  }
  // Everything after the echoed input line; up to the marker when there is one.
  const lines = screen.split('\n');
  const start = lines.findIndex(line => line.includes(`@${id} `));
  const output = [];
  for (const line of start === -1 ? [] : lines.slice(start + 1)) {
    if (line.includes(`[[pw-done:${id}:`)) break;
    output.push(line);
  }
  if (output.length) console.log(output.join('\n'));
  if (status === 'ok') return 0;
  if (status === 'error') return 1;
  console.error(gaveUpText(timeoutMs, true));
  return 2;
}

// send stopped waiting: what a command that had begun may still be doing. Over the server, the REPL stops
// waiting for it too and runs the next command, but nothing stops what it set going in the page.
/**
 * @param {number} timeoutMs
 * @param {boolean} [pane] the command was typed into a REPL in tmux, which goes on with it
 */
function gaveUpText(timeoutMs, pane = false) {
  const after = `completion not confirmed: send gave up after ${durationText(timeoutMs)} (send -t <time> waits longer)`;
  if (pane) return `${after}. The command may still be running in the REPL's pane`;
  return `${after}. If the command had begun, it may still act on the page (an eval runs on until it ends or the tab reloads): check the page before running it again`;
}

// A word in double quotes, as the REPL reads them (unescapeDouble): every other character goes as it is.
/** @param {string} word */
function doubleQuote(word) {
  return `"${word.replace(/[\\"]/g, '\\$&').replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t')}"`;
}

// Where eval's --file is, among its options before the JavaScript (--all, --timeout); -1 when it has none.
/** @param {string[]} words */
function evalFileAt(words) {
  if (words[0] !== 'eval') return -1;
  let at = 1;
  for (;;) {
    if (words[at] === '--all' || /^--timeout=/.test(words[at] || '')) at += 1;
    else if (words[at] === '--timeout') at += 2;
    else break;
  }
  return /^--file(?:=|$)/.test(words[at] || '') ? at : -1;
}

// A command's words as send was given them, made into the line the REPL reads: quoted again where the
// shell had kept a word whole, and with the files it reads or writes made absolute from the sender's
// folder, since the REPL's may be another.
/** @param {string[]} words */
function commandLine(words) {
  // For a command that reads a quoted selector (fill "text=Your name" Ada), a
  // word the shell kept whole is quoted again so it stays one word. Any other
  // command takes the rest of its line as it is (eval, route's JSON), so its
  // words are joined as they are.
  const { SELECTOR_FIRST } = require('./syntax');
  // A prompt's answer is sent whole, as one quoted text, so an empty one, spaces at its ends and quotes in
  // it reach the page as given.
  const head = words[0] === 'dialog' && words[1] === 'accept' ? 2 : words[0] === 'dialog-accept' ? 1 : 0;
  if (head && words.length > head) return `${words.slice(0, head).join(' ')} ${doubleQuote(words.slice(head).join(' '))}`;
  // So does playwright-cli's storage key (localstorage-set "my key" v).
  // And record's file, which may have spaces in it, and wait's text, whose last word would otherwise be
  // taken as the time when it is a number (wait text 'Showing 1').
  const requote = words.length > 1 && (SELECTOR_FIRST.has(words[0]) || words[0] === 'drag' || /^(?:local|session)storage-/.test(words[0]) || words[0] === 'record' || words[0] === 'wait' || /^video-(?:start|stop)$/.test(words[0]));
  // An empty word (fill #name "") is the empty value.
  // upload's files are read by the REPL, whose folder may not be this one.
  // So are the files upload reads and screenshot --filename writes.
  const resolve = require('path').resolve;
  let resolved = words[0] === 'upload' ? words.map((w, n) => (n > 1 ? resolve(w) : w)) : words;
  // record on <file> writes it too.
  if (words[0] === 'record' || /^video-(?:start|stop)$/.test(words[0])) {
    resolved = words.map((w, n) => {
      if (n < (words[0] === 'record' ? 2 : 1)) return w;
      if (w.startsWith('--filename=') && w.length > 11) return `--filename=${resolve(w.slice(11))}`;
      return words[n - 1] === '--filename' || !/^(?:\d+|-.*)$/.test(w) ? resolve(w) : w;
    });
  }
  // watch save and profile save write their files.
  if (words[0] === 'profile' && words[1] === 'save' && words.length > 2) resolved = ['profile', 'save', resolve(words.slice(2).join(' '))];
  if (words[0] === 'watch' && words[1] === 'save' && words.length > 2) resolved = ['watch', 'save', resolve(words.slice(2).join(' '))];
  // So does the file eval --file reads.
  const at = evalFileAt(words);
  if (at > 0) {
    // As one word, --file=<path>, which is quoted below when the path has spaces.
    const [file, rest] = words[at] === '--file' ? [words[at + 1], words.slice(at + 2)] : [words[at].slice(7), words.slice(at + 1)];
    if (file) resolved = [...words.slice(0, at), `--file=${resolve(file)}`, ...rest];
  }
  if (words[0] === 'screenshot') {
    // A file as a word of its own, or after -f, is sent as --filename, so a space in it stays in it.
    resolved = words.map((w, n) => (w.startsWith('--filename=') && w.length > 11 ? `--filename=${resolve(w.slice(11))}` : words[n - 1] === '--filename' ? resolve(w) : words[n - 1] === '-f' ? `--filename=${resolve(w)}` : n && !w.startsWith('-') && SCREENSHOT_FILE.test(w) ? `--filename=${resolve(w)}` : w))
      .filter((w, n) => !(w === '-f' && words[n + 1] !== undefined));
  }
  // screenshot's selector, a word of its own that is not an option, too.
  const quoted = requote || words[0] === 'screenshot' ? resolved.map((w, n) => (n && (requote || !w.startsWith('-')) && (w === '' || /[\s"']/.test(w)) ? doubleQuote(w) : w)) : resolved;
  // An option's value the shell kept whole stays whole too: --device='iPhone 15'.
  // Single quotes escape nothing, so a backslash (a regexp's \d) reaches it as typed.
  for (const [n, w] of quoted.entries()) {
    const option = /^(--[A-Za-z][\w-]*=)([\s\S]*\s[\s\S]*)$/.exec(w);
    if (n && option && !requote) quoted[n] = `${option[1]}${option[2].includes("'") ? doubleQuote(option[2]) : `'${option[2]}'`}`;
  }
  return quoted.join(' ').trim();
}

// A file of commands, one per line, run in turn until one fails. A recording it started and did not
// stop is still on: the next take would fail to start, so it says so.
const PATHS = /^(?:upload|record|video-start|video-stop|screenshot|watch|profile)$/;
// The values of the {{ PW_NAME }} variables in a command, from send's environment: { vars }, null with
// none, or { error } for one that is not set or has a line break.
/**
 * @param {string} command
 * @returns {{ error: string, vars?: undefined } | { vars: Record<string, string>, error?: undefined } | null}
 */
function variablesFor(command) {
  const names = variablesIn(command);
  const unset = names.filter(name => process.env[name] === undefined);
  const broken = names.filter(name => /[\r\n]/.test(process.env[name] || ''));
  if (unset.length) return { error: `${unset.join(', ')} ${unset.length === 1 ? 'is' : 'are'} not set; set ${unset.length === 1 ? 'it' : 'them'} for send (${unset[0]}=... pw-repl send ...), or --no-vars sends {{ ${unset[0]} }} as it is` };
  if (broken.length) return { error: `${broken.join(', ')} ${broken.length === 1 ? 'has' : 'have'} a line break, which a line cannot hold` };
  return names.length ? { vars: /** @type {Record<string, string>} */ (Object.fromEntries(names.map(name => [name, process.env[name]]))) } : null;
}

/**
 * @param {SendOptions} options
 * @returns {Promise<number>}
 */
async function sendFile(options) {
  let text;
  try { text = fs.readFileSync(/** @type {string} */ (options.file), 'utf8'); } catch (error) { return fail(`cannot read ${options.file} (${error.code || error.message})`); }
  const lines = text.split(/\r?\n/);
  let recording = false;
  for (const [i, raw] of lines.entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    console.log(`> ${line}`);
    // Read as the prompt reads it; a file it reads or writes is the sender's, as on send's command line.
    const words = shellWords(line);
    // eval's own line keeps its quotes; only eval --file names a file.
    const command = PATHS.test(words[0]) || evalFileAt(words) > 0 ? commandLine(words) : line;
    const found = options.noVars ? null : variablesFor(command);
    if (found?.error) { console.error(`pw-repl: stopped at line ${i + 1} of ${options.file} (${line}): ${found.error}`); return 1; }
    const status = await send({ ...options, file: null, command, vars: found?.vars || null });
    if (status !== 0) {
      console.error(`pw-repl: stopped at line ${i + 1} of ${options.file} (${line}), exit status ${status}`);
      if (recording) console.error('pw-repl: record off was not reached, so the recording is still on; pw-repl send record off ends it');
      return status;
    }
    if (/^(?:record\s+on|video-start)\b/.test(line)) recording = true;
    if (/^(?:record\s+off|video-stop)\b/.test(line)) recording = false;
  }
  return 0;
}

// How long send waits for a command's answer: -t when given; otherwise as long as the command was given
// to wait or run for, so it does not give up first, and never less than the default.
/**
 * @param {string} command
 * @param {{ timeout: number, timeoutGiven?: boolean }} options
 */
function sendWait(command, options) {
  const time = options.timeoutGiven ? null : commandTime(command);
  return time === null ? options.timeout : Math.max(options.timeout, time + TIME_MARGIN);
}

/**
 * @param {SendOptions} options
 * @returns {Promise<number>}
 */
async function send(options) {
  if (options.file) return sendFile(options);
  const command = options.command;
  if (!command) return fail('no command given');
  // A newline would reach the REPL as a second, unmarked command.
  if (/[\r\n]/.test(command)) return fail('the command must be a single line');
  // A command of its own, not a file's line, which sendFile has read its variables for already.
  if (options.vars === undefined && !options.noVars) {
    const found = variablesFor(command);
    if (found?.error) return fail(found.error);
    options = { ...options, vars: found?.vars || null };
  }
  const timeoutMs = sendWait(command, options);
  const way = route(options);
  const name = options.client || process.env.PW_CLIENT || null;
  if (name && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(name)) return fail('a client name is 1-40 letters, digits, dots, dashes and underscores');
  // The pane has one prompt, so a command typed there has no client of its own.
  if (way.kind === 'tmux' && options.client) return fail('-c needs the command server (pw-repl serve); a REPL in tmux has no clients');
  // Typed into the pane, a variable's value would be on screen and in its scrollback.
  if (way.kind === 'tmux' && options.vars) return fail(`{{ ${Object.keys(options.vars)[0]} }} needs the command server (pw-repl serve), which fills it in without showing it; --no-vars sends it as it is`);
  if (way.kind === 'tmux') return viaTmux(way.session, command, timeoutMs);
  const answer = await client.request(way.endpoint, command, timeoutMs, name, options.vars || null);
  if (answer.result?.waiting) return fail(answer.result.output);
  if (answer.result?.starting) return fail(`${answer.result.output} (pw-repl where says when it serves)`);
  if (answer.result) {
    if (answer.result.output) console.log(answer.result.output);
    if (answer.result.unconfirmed) { console.error('completion not confirmed'); return 2; }
    return answer.result.status === 'ok' ? 0 : 1;
  }
  if (answer.timeout) { console.error(gaveUpText(timeoutMs)); return 2; }
  if (answer.dropped) { console.error(`completion not confirmed: the REPL closed the connection (${answer.dropped})`); return 2; }
  if (way.explicit) return fail(answer.unreachable === 'ENOENT' ? `no REPL is serving on ${client.describe(way.endpoint)} (there is no socket)` : `cannot reach the REPL server at ${client.describe(way.endpoint)} (${answer.unreachable})`);
  // The server was expected, so the REPL has most likely just exited or is
  // exiting. Falling back to tmux now could type into the shell it leaves behind.
  return fail(`the REPL server at ${way.socket} is not answering (${answer.unreachable}); not falling back to tmux. ${staleSocketAdvice(way.socket)}`);
}

// A default socket nothing answers at: its REPL is exiting or was killed, and may run again without a server.
/** @param {string | undefined} socket */
function staleSocketAdvice(socket) {
  return `If its REPL is gone, pw-repl serve starts another there; if it now runs in tmux without the server, use -s <session> or remove ${socket}`;
}

// Reports the route a command would take, checking it the way a command would.
/** @param {{ endpoint: string | null, session: string | null }} options */
async function where(options) {
  // First, whatever else is reachable: a saved skill is compared with it (pw-repl skill: Start it).
  const skill = require('./skill').current();
  console.log(`skill: ${skill.hash} (pw-repl ${skill.version})`);
  const way = route(options);
  const info = way.kind === 'server' ? await client.healthInfo(way.endpoint, 5000) : null;
  // The browser a running REPL uses (one it launched has its own address); otherwise the one it would
  // use, so a REPL that will not start can be told apart from one that is not running.
  const cdp = info?.browser || process.env.PW_CDP_URL || 'http://localhost:9222';
  const version = await fetch(`${cdp}/json/version`, { signal: AbortSignal.timeout(2000) }).then(r => r.json()).catch(() => null);
  // With no REPL running, it is only where one would connect, not a browser of a REPL that stopped.
  const whose = info?.launched ? ', launched by this REPL' : info ? '' : '; run and serve connect here without --launch';
  // One a REPL waits for is someone's to start again, not the sender's.
  console.log(version ? `browser: ${cdp} answers (${version.Browser}${whose})` : `browser: nothing answers at ${cdp}${info?.waiting ? '' : '; pw-repl run says how to start one'}`);
  if (way.kind === 'server') {
    const name = client.describe(way.endpoint);
    if (info?.waiting) {
      console.log(`server: ${name}: ${info.step}`);
      return 64;
    }
    if (info?.status === 'starting') {
      // Not an error, but not serving yet: exit 64 as for no REPL, so a loop on where waits for it.
      console.log(`server: ${name} (the REPL was started with pw-repl serve and is starting: ${info.step || 'starting'}; retry shortly)`);
      return 64;
    }
    if (info) {
      const background = require('./background').describeBackground(way.endpoint);
      console.log(`server: ${name} (the REPL was started with pw-repl serve${background ? ' --background' : ''})`);
      if (background) console.log(background);
      return 0;
    }
    console.error(way.endpoint.socket && !fs.existsSync(way.endpoint.socket) ? `server: no REPL is serving on ${name} (there is no socket)` : `server: ${name} is not answering`);
    // Not falling back to tmux, as send does not.
    if (!way.explicit) console.error(staleSocketAdvice(way.socket));
    return 64;
  }
  const session = options.session || process.env.PW_TMUX_SESSION || 'pw-repl';
  if (!hasSession(session)) {
    console.error(`tmux: no session '${session}'`);
    console.error('A REPL on a socket of its own is found with -e <socket> or PW_SOCKET.');
    return 64;
  }
  const running = tmux('display-message', '-p', '-t', session, '#{pane_current_command}').trim();
  if (running === 'node') {
    const prompt = panePrompt(session);
    if (prompt) {
      console.log(`tmux: session '${session}' (the REPL was started with pw-repl ${prompt[1] ? 'serve; send types into its pane' : 'run; no server'})`);
      return 0;
    }
    const waiting = paneWaiting(session);
    if (waiting) {
      console.log(`tmux: the REPL in session '${session}' lost its browser and reconnects by itself: ${waiting}. Do not start another`);
      return 64;
    }
    // send would refuse it too, one still starting above all: a loop on where waits for it.
    console.log(`tmux: a REPL may be running in session '${session}', but it is not at a bare pw> or pw[serve]> prompt (starting, busy, being typed at or exiting; or this is another node program). Retry shortly; do not start another`);
    return 64;
  }
  console.error(`tmux: session '${session}' is running '${running}', not the REPL`);
  console.error('A REPL on a socket of its own is found with -e <socket> or PW_SOCKET.');
  return 64;
}

module.exports = { send, where, commandLine, sendWait };
