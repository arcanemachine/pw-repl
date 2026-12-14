// framelog: a JavaScript expression read on each animation frame of a tab, kept when its value changes,
// for what shows for a frame or two and is gone before any command can read it (a jump, a flash, the
// order two changes land in).
const { state, onShutdown } = require('./state');
const out = require('./output');
const { tabState } = require('./tabstate');
const { keptSession, keepDrawing, holdDrawing } = require('./cdp');
const { parseDuration, durationText, hints } = require('./util');

/**
 * @typedef {import('playwright-core').Page} Page
 * @typedef {{ t: number, frame: number, value: string, error: boolean, url?: string }} FrameRow
 * base: the time rows count from, in the page's clock (epoch ms); with --reload, set by the first row.
 * @typedef {{ owner: string | null, expression: string, token: string, reload: boolean, rows: FrameRow[],
 *   base: number | null, on: boolean, stopped: string | null, until: number,
 *   timer: NodeJS.Timeout | null, scriptId: string | null, gotRow: (() => void) | null }} FrameLog
 */

const BINDING = '__pwReplFramelog';
const DEFAULT_MAX = 10000;
// At most this long: a log holds its tab at full frame rate, and reads the expression every frame.
const LONGEST = 120000;
// Rows kept, past which the log stops: changes on every frame for long would fill the REPL's memory.
const MAX_ROWS = 2000;
// Rows printed without --all, and the characters of each.
const ROWS_SHOWN = 100;
const VALUE_SHOWN = 300;
// A value longer than this is cut in the page: each crosses to the REPL, and up to MAX_ROWS are kept.
const VALUE_KEPT = 10000;

// The script put in the page: the expression as written, so a page whose CSP forbids eval still runs it
// (new Function would be refused). Only the top window logs: a binding exists in every frame of the tab.
// The value goes as text, written as eval would show it where JSON loses it (undefined, NaN, an element).
// It stops itself at the deadline and the row cap, so a REPL that is gone (killed, or its connection lost)
// leaves nothing reading the user's tab for long; the REPL's own timer only reports it.
/**
 * @param {string} expression
 * @param {string} token
 * @param {number} deadline in the page's clock (epoch ms)
 */
function pageScript(expression, token, deadline) {
  return `(() => {
  if (window.top !== window) return;
  const send = window[${JSON.stringify(BINDING)}];
  if (typeof send !== 'function') return;
  const KEY = Symbol.for('pw-repl-framelog');
  if (window[KEY]) window[KEY].stop();
  const token = ${JSON.stringify(token)};
  const deadline = ${JSON.stringify(deadline)};
  let rows = 0;
  const read = () => (
${expression}
  );
  const MARK = '\\uE000pw\\uE000';
  const describeElement = el => '<' + el.localName + (el.id ? '#' + el.id : '') + (typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\\s+/).join('.') : '') + '>';
  const showSpecial = x => x === undefined ? 'undefined' : typeof x === 'number' && !Number.isFinite(x) ? String(x)
    : typeof x === 'bigint' ? x + 'n' : typeof x === 'function' ? 'function' : typeof x === 'symbol' ? String(x)
    : x instanceof Element ? describeElement(x) : null;
  const show = v => {
    const plain = showSpecial(v);
    if (plain !== null) return plain;
    try {
      const json = JSON.stringify(v, (k, x) => { const s = showSpecial(x); return s === null ? x : MARK + s + MARK; });
      return json.split('"' + MARK).join('').split(MARK + '"').join('');
    } catch (e) { return String(v); }
  };
  let last = null;
  let stopped = false;
  let frame = 0;
  const tick = t => {
    if (stopped) return;
    if (performance.timeOrigin + t > deadline || rows >= ${MAX_ROWS}) { stopped = true; return; }
    frame += 1;
    let value;
    let error = false;
    try {
      let v = read();
      if (typeof v === 'function') v = v();
      if (v && typeof v.then === 'function') { value = 'a promise: framelog reads each frame without waiting, so the expression cannot await'; error = true; }
      else value = show(v);
    } catch (e) { value = e && e.name ? e.name + ': ' + e.message : String(e); error = true; }
    if (value.length > ${VALUE_KEPT}) value = value.slice(0, ${VALUE_KEPT}) + '… (' + value.length + ' characters)';
    const key = (error ? '!' : '=') + value;
    if (key !== last) {
      last = key;
      rows += 1;
      send(JSON.stringify({ token, origin: performance.timeOrigin, t, frame, value, error, url: frame === 1 ? location.href : undefined }));
    }
    requestAnimationFrame(tick);
  };
  window[KEY] = { token, stop() { stopped = true; }, mark(id) { send(JSON.stringify({ token, mark: id })); } };
  requestAnimationFrame(tick);
})();`;
}

/** @param {Page} p */
function framelogOf(p) {
  return /** @type {FrameLog | null} */ (tabState(p).framelog || null);
}

// Marks waited for, by id: the page sends one after its rows, so a read has every row sent before it.
/** @type {Map<string, () => void>} */
const marks = new Map();

// One binding and one listener per tab, whatever logs come and go: a second listener would double
// every row. The page can call the binding itself; rows are only printed, so they are read with care.
/** @param {Page} p */
async function ensureBinding(p) {
  const session = await keptSession(p);
  if (tabState(p).framelogBinding) return session;
  session.on('Runtime.bindingCalled', (/** @type {{ name: string, payload: string }} */ { name, payload }) => {
    if (name !== BINDING) return;
    let event;
    try { event = JSON.parse(payload); } catch { return; }
    const log = framelogOf(p);
    if (!event || !log || event.token !== log.token) return;
    if (typeof event.mark === 'string') { marks.get(event.mark)?.(); return; }
    if (!log.on || typeof event.t !== 'number' || typeof event.origin !== 'number') return;
    // One time base for every document: the page's clock, from when the log started (or, with --reload,
    // when the reloaded page's navigation started).
    const base = log.base ?? (log.base = event.origin);
    // A frame that began just before framelog on read the clock is at 0, not before it.
    /** @type {FrameRow} */
    const row = { t: Math.max(0, event.origin + event.t - base), frame: Number(event.frame) || 0, value: String(event.value ?? ''), error: !!event.error };
    // Where a new page starts in the log: the first row's page is the one framelog on was given.
    if (typeof event.url === 'string' && log.rows.length) row.url = event.url;
    log.rows.push(row);
    log.gotRow?.();
    if (log.rows.length >= MAX_ROWS) stopLog(p, log, `it reached ${MAX_ROWS} rows`).catch(() => {});
  });
  await session.send('Runtime.enable');
  await session.send('Runtime.addBinding', { name: BINDING });
  tabState(p).framelogBinding = true;
  return session;
}

// Stops it logging, its rows kept to read: in the page, for later documents, and the drawing held for it.
/**
 * @param {Page} p
 * @param {FrameLog} log
 * @param {string} why
 */
async function stopLog(p, log, why) {
  if (!log.on) return;
  log.on = false;
  log.stopped = why;
  if (log.timer) clearTimeout(log.timer);
  log.timer = null;
  holdDrawing(p, false);
  if (p.isClosed()) return;
  const session = await keptSession(p);
  if (log.scriptId) await session.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: log.scriptId }).catch(() => {});
  log.scriptId = null;
  await session.send('Runtime.evaluate', { expression: `window[Symbol.for('pw-repl-framelog')]?.token === ${JSON.stringify(log.token)} && window[Symbol.for('pw-repl-framelog')].stop()` }).catch(() => {});
}

// Waits for the page to send a mark after its rows, so what is printed has every row it sent.
/** @param {Page} p */
async function flush(p) {
  const log = framelogOf(p);
  if (!log?.on || p.isClosed()) return;
  const id = `${log.token}-${Date.now()}-${Math.random()}`;
  const arrived = new Promise(resolve => marks.set(id, () => resolve(true)));
  const session = await keptSession(p);
  await session.send('Runtime.evaluate', { expression: `window[Symbol.for('pw-repl-framelog')]?.mark(${JSON.stringify(id)})` }).catch(() => {});
  // A page loading, or one that is busy, may never answer: the rows so far are printed then.
  await Promise.race([arrived, new Promise(resolve => setTimeout(resolve, 1000).unref())]);
  marks.delete(id);
}

/**
 * @param {FrameLog} log
 * @param {boolean} all
 */
function printRows(log, all) {
  const rows = all ? log.rows : log.rows.slice(0, ROWS_SHOWN);
  const width = Math.max(4, ...rows.map(r => `+${Math.round(r.t)}ms`.length));
  const frameWidth = Math.max(...rows.map(r => String(r.frame).length), 1);
  let cut = false;
  for (const row of rows) {
    const at = `+${Math.round(row.t)}ms`.padStart(width);
    if (row.url) out.log(`${' '.repeat(width)}  page: ${row.url}`);
    const value = !all && row.value.length > VALUE_SHOWN ? `${row.value.slice(0, VALUE_SHOWN)}… (${row.value.length} characters)` : row.value;
    if (value !== row.value) cut = true;
    out.log(`${at}  frame ${String(row.frame).padStart(frameWidth)}  ${row.error ? `threw ${value}` : value}`);
  }
  if (rows.length < log.rows.length) out.log(`... ${log.rows.length - rows.length} more rows; framelog --all shows every one`);
  else if (cut) out.log('Long values are cut; framelog --all shows them whole');
}

/**
 * @param {FrameLog} log
 */
function statusText(log) {
  const by = log.owner ? ` by ${log.owner}` : '';
  const rows = `${log.rows.length} row${log.rows.length === 1 ? '' : 's'}`;
  const since = log.reload ? 'from the reloaded page\'s navigation start' : 'from framelog on';
  if (log.on) return `Framelog on${by}, ${rows} (ms ${since}; it stops in ${durationText(Math.max(0, Math.round((log.until - Date.now()) / 1000) * 1000))}): ${log.expression}`;
  return `Framelog stopped${by}, as ${log.stopped}; ${rows} (ms ${since}): ${log.expression}`;
}

/**
 * @param {Page} p
 * @param {string} line
 */
async function framelogOn(p, line) {
  const usage = 'Usage: framelog on [--max=<time>] [--reload] <JavaScript expression>';
  let rest = line;
  let time = DEFAULT_MAX;
  let reload = false;
  // Its options go before the expression, as eval's do.
  for (let option; (option = /^(--reload|--max(?:=|\s+)(\S+))(?:\s+|$)/.exec(rest)); rest = rest.slice(option[0].length)) {
    if (option[1] === '--reload') reload = true;
    else {
      const ms = parseDuration(option[2]);
      if (!ms) throw new Error(`--max is a time, in milliseconds or with s for seconds: 5000 or 5s (got ${option[2]})`);
      if (ms > LONGEST) throw new Error(`--max is at most ${durationText(LONGEST)}: a log keeps its tab drawing at full rate, reading the expression every frame`);
      time = ms;
    }
  }
  const expression = rest.trim();
  if (!expression) throw new Error(usage);
  const old = framelogOf(p);
  if (old?.on) throw new Error(`A framelog is already on in this tab${old.owner ? `, by ${old.owner}` : ''}: ${old.expression}. framelog off stops it and prints its rows.`);
  const session = await ensureBinding(p);
  // A syntax error would only keep the script from running, with nothing said: compiled here first.
  // compileScript is the debugger's, which a page's CSP does not stop.
  const compiled = /** @type {{ exceptionDetails?: { exception?: { description?: string }, text?: string } }} */ (
    await session.send('Runtime.compileScript', { expression: `(() => (\n${expression}\n))`, sourceURL: 'framelog', persistScript: false }));
  if (compiled.exceptionDetails) {
    const why = compiled.exceptionDetails.exception?.description?.split('\n')[0] || compiled.exceptionDetails.text || 'it does not compile';
    throw new Error(`framelog takes one JavaScript expression, read each frame (no await, no statements: wrap them in an arrow function, (() => { ... })()): ${why}`);
  }
  const token = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  // The page's clock now: the start of the log's times without --reload, and of its deadline.
  const now = /** @type {{ result: { value?: number } }} */ (await session.send('Runtime.evaluate', { expression: 'performance.timeOrigin + performance.now()', returnByValue: true }));
  const pageNow = now.result.value ?? Date.now();
  /** @type {FrameLog} */
  const log = { owner: state.client, expression, token, reload, rows: [], base: reload ? null : pageNow, on: true, stopped: null, until: Date.now() + time, timer: null, scriptId: null, gotRow: null };
  const source = pageScript(expression, token, pageNow + time);
  const firstRow = new Promise(resolve => { log.gotRow = () => resolve(true); });
  tabState(p).framelog = log;
  try {
    const added = /** @type {{ identifier: string }} */ (await session.send('Page.addScriptToEvaluateOnNewDocument', { source }));
    log.scriptId = added.identifier;
    await keepDrawing(p);
    holdDrawing(p, true);
    log.timer = setTimeout(() => { stopLog(p, log, `its --max of ${durationText(time)} ran out`).catch(() => {}); }, time);
    log.timer.unref();
    if (reload) await p.reload({ waitUntil: 'commit' });
    else await session.send('Runtime.evaluate', { expression: source });
  } catch (error) {
    // Nothing left half on: not the script, the hold or the log.
    await stopLog(p, log, 'it failed to start').catch(() => {});
    delete tabState(p).framelog;
    throw error;
  }
  // The first row, so a read right after has something, and a page that never draws is said now.
  await Promise.race([firstRow, new Promise(resolve => setTimeout(resolve, 5000).unref())]);
  log.gotRow = null;
  const first = log.rows[0];
  const said = first ? `; frame 1: ${first.error ? `threw ${first.value}` : first.value}` : '; no frame yet in 5s: the page may not be drawing';
  out.log(`Framelog on for ${durationText(time)}${reload ? ', from the reloaded page\'s first frame' : ''}${said}`);
  out.log(hints([['framelog', 'the rows so far'], ['framelog off', 'stop it and print them']]));
}

/** @param {Page} p */
async function framelogOff(p) {
  const log = framelogOf(p);
  if (!log) return null;
  await flush(p);
  await stopLog(p, log, 'framelog off stopped it');
  delete tabState(p).framelog;
  return log;
}

// When the tab goes, its log goes with it: nothing to stop in a closed page but the hold and the timer.
/** @param {Page} p */
function forgetOnClose(p) {
  if (tabState(p).framelogCloses) return;
  tabState(p).framelogCloses = true;
  p.once('close', () => { const log = framelogOf(p); if (log) { if (log.timer) clearTimeout(log.timer); holdDrawing(p, false); } });
}

onShutdown(async () => {
  if (!state.browser || state.connectionLost) return;
  const pages = state.browser.contexts().flatMap(c => c.pages()).filter(p => !p.isClosed() && framelogOf(p)?.on);
  await Promise.all(pages.map(p => { const log = framelogOf(p); return log ? stopLog(p, log, 'the REPL stopped').catch(() => {}) : null; }));
});

const commands = {
  /**
   * @param {string} args
   * @param {boolean} [all]
   */
  async framelog(args, all = false) {
    const p = state.page;
    const line = (args || '').trim();
    const [word] = line.split(/\s+/);
    if (word === 'on') {
      forgetOnClose(p);
      await framelogOn(p, line.slice(2).trim());
      return;
    }
    if (word === 'off') {
      if (line !== 'off') throw new Error('Usage: framelog off');
      const log = await framelogOff(p);
      if (!log) { out.log('No framelog in the selected tab; framelog on <expression> starts one'); return; }
      out.log(`Framelog off; ${log.rows.length} row${log.rows.length === 1 ? '' : 's'} (ms ${log.reload ? 'from the reloaded page\'s navigation start' : 'from framelog on'}): ${log.expression}`);
      printRows(log, all);
      return;
    }
    if (line) throw new Error('Usage: framelog [on [--max=<time>] [--reload] <expression> | off]');
    const log = framelogOf(p);
    if (!log) {
      out.log('No framelog in the selected tab.');
      out.log(hints([['framelog on <expression>', 'read it on each animation frame, keeping each change'], ['help framelog', 'how, with examples']]));
      return;
    }
    await flush(p);
    out.log(statusText(log));
    printRows(log, all);
  },
};

module.exports = { commands, framelogOf, framelogOff };
