// Reading the page: text, attributes, snapshots, screenshots, eval and CDP, cookies and storage, and waits.
const path = require('path');
const fs = require('fs');
const { state, withTimeout } = require('./state');
const out = require('./output');
const { printOutput } = out;
const { devices } = require('playwright-core');
const { toSelector, REF, SCREENSHOT_FILE, unquote, waitTime, idleTimeIn } = require('./syntax');
const { regexOf, COMMAND_TIMEOUT, BUSY_PAGE, parseDuration, durationText } = require('./util');
const { tabState } = require('./tabstate');
const { noteWritten, wroteIt } = require('./written');
const { keptSession, keepDrawing, detachSession } = require('./cdp');
const { CDP_REFUSED } = require('./dialogs');
const { onElement, soleSelector } = require('./elements');
const { waitForLoad, waitForRequest, waitForMessage } = require('./requestlog');
const { waitForIdle, IDLE_TIME } = require('./idle');
const { deviceMetrics, viewportMetrics, reapplyMetrics } = require('./emulation');

const SCREENSHOT_DELAY_MAX = 60000;
const SCREENSHOT_MARGIN = 16;
const NUMBER = /^\d+(?:\.\d+)?$/;

/**
 * @param {Box} area
 * @param {boolean} full
 */
function outsideClip({ x, y, width, height }, full) {
  return `--clip ${x},${y},${width},${height} is outside the ${full ? 'page' : 'viewport (with -p, it is in the page\'s coordinates)'}`;
}

// What inputs lists: native form controls, and elements that are one by their ARIA role.
const INPUTS = ['input', 'select', 'textarea', ...['checkbox', 'radio', 'switch', 'combobox', 'listbox', 'textbox', 'searchbox', 'slider', 'spinbutton'].map(role => `[role=${role}]`)].join(', ');

/** @param {string | null | undefined} name */
function nextScreenshotPath(name) {
  const filename = name ? `screenshot-${name}` : `screenshot-${Date.now()}`;
  // A REPL on a socket of its own keeps its screenshots next to it, as its log is.
  return path.join(process.env.PW_SCREENSHOT_DIR || state.ownDir || '/tmp', `${filename}.png`);
}

// A screenshot of an emulated phone, taken by Chrome as it draws it. Playwright's own sizes the page
// again for the shot, and a page with no viewport meta tag, laid out wider than the phone and shown
// shrunk, comes out drawn small in a corner of a mostly blank image. One image pixel per CSS pixel.
/**
 * @param {string} device
 * @param {{ target: string | null | undefined, full: boolean, type: 'png' | 'jpeg', margin: number | null, area: Box | null }} options
 */
async function deviceShot(device, { target, full, type, margin, area }) {
  const session = await keptSession(state.page);
  /** @type {{ x: number, y: number, width: number, height: number, scale?: number } | null} */
  let clip = null;
  if (target) {
    const selector = toSelector(target);
    const box = await onElement(selector, async () => {
      const locator = state.page.locator(selector);
      await locator.scrollIntoViewIfNeeded({ timeout: 5000 });
      return (await grownBox(locator, margin ?? 0)).box;
    });
    clip = box;
  }
  // Measured after scrolling to the element, if any.
  const { cssVisualViewport: view, cssContentSize: content } = await session.send('Page.getLayoutMetrics');
  // At the size the phone shows it: a page laid out wider than the phone is shown shrunk (view.scale).
  const scale = view.scale / devices[device].deviceScaleFactor;
  if (clip) clip = { ...clip, scale };
  if (full) clip = { x: 0, y: 0, width: content.width, height: content.height, scale };
  // --clip is in the viewport's coordinates, or the page's with --full-page.
  if (area) {
    const x = Math.max(full ? 0 : view.pageX, area.x + (full ? 0 : view.pageX));
    const y = Math.max(full ? 0 : view.pageY, area.y + (full ? 0 : view.pageY));
    const width = Math.min(full ? content.width : view.pageX + view.clientWidth, area.x + (full ? 0 : view.pageX) + area.width) - x;
    const height = Math.min(full ? content.height : view.pageY + view.clientHeight, area.y + (full ? 0 : view.pageY) + area.height) - y;
    if (width <= 0 || height <= 0) throw new Error(outsideClip(area, full));
    clip = { x, y, width, height, scale };
  }
  if (!clip) clip = { x: view.pageX, y: view.pageY, width: view.clientWidth, height: view.clientHeight, scale };
  // Beyond the visible area, Chrome lays the page out again at its whole size for the shot, which
  // someone looking at it would see move: only for --full-page, and an element or margin that does not fit.
  const inView = clip.x >= view.pageX && clip.y >= view.pageY && clip.x + clip.width <= view.pageX + view.clientWidth && clip.y + clip.height <= view.pageY + view.clientHeight;
  const { data } = await session.send('Page.captureScreenshot', { format: type, clip, captureBeyondViewport: full || !inView });
  return Buffer.from(data, 'base64');
}

// An element bigger than the viewport is taken with the page laid out again at its whole size, where
// the page's scrollbar is gone and what was beside it moves over by its width, after the element was
// measured: the shot came out shifted. Laid out without the scrollbar for the shot, by a stylesheet
// adopted for it (under any CSP), the element is measured where it is taken. Someone looking at the
// page sees its scrollbar go for a moment.
const NO_SCROLLBAR = 'html:not([data-pw-repl])';
/**
 * @param {import('playwright-core').Locator} locator
 * @param {'png' | 'jpeg'} type
 */
async function elementShot(locator, type) {
  const fits = await locator.evaluate(el => { const r = el.getBoundingClientRect(); return r.width <= innerWidth && r.height <= innerHeight; }, null, { timeout: 5000 });
  if (fits) return locator.screenshot({ type, timeout: 5000 });
  return withoutScrollbar(() => locator.screenshot({ type, timeout: 5000 }));
}

/**
 * @template T
 * @param {() => Promise<T>} action
 */
async function withoutScrollbar(action) {
  const sheet = (/** @type {boolean} */ hide) => state.page.evaluate(([rule, on]) => {
    const sheets = [...document.adoptedStyleSheets].filter(s => ![...s.cssRules].some(r => /** @type {CSSStyleRule} */ (r).selectorText === rule));
    if (on) {
      const s = new CSSStyleSheet();
      s.replaceSync(`${rule} { scrollbar-width: none !important; }`);
      sheets.push(s);
    }
    document.adoptedStyleSheets = sheets;
  }, [NO_SCROLLBAR, hide]);
  await sheet(true);
  try {
    return await action();
  } finally {
    await sheet(false).catch(() => {});
  }
}

/** @typedef {{ x: number, y: number, width: number, height: number }} Box */

// An element's box grown by margin on every side, in page coordinates, cut at the page's edge; and
// whether all of it is in the viewport. Measured after scrolling to it.
/**
 * @param {import('playwright-core').Locator} locator
 * @param {number} margin
 * @returns {Promise<{ box: Box, inView: boolean, scrollX: number, scrollY: number }>}
 */
function grownBox(locator, margin) {
  return locator.evaluate((el, m) => {
    const r = el.getBoundingClientRect();
    // scrollingElement and visualViewport, not documentElement: in quirks mode its height is the page's.
    const page = document.scrollingElement || document.documentElement;
    const view = /** @type {VisualViewport} */ (visualViewport);
    const left = Math.max(0, r.left + scrollX - m);
    const top = Math.max(0, r.top + scrollY - m);
    const right = Math.min(Math.max(page.scrollWidth, r.right + scrollX), r.right + scrollX + m);
    const bottom = Math.min(Math.max(page.scrollHeight, r.bottom + scrollY), r.bottom + scrollY + m);
    const inView = left >= scrollX && top >= scrollY && right <= scrollX + view.width && bottom <= scrollY + view.height;
    return { box: { x: left, y: top, width: right - left, height: bottom - top }, inView, scrollX, scrollY };
  }, margin, { timeout: 5000 });
}

// The element with margin pixels around it. In the viewport when all of it is there: the margin a shot
// is asked for is often what lies outside the element, and a viewport shot would cut it off at its edge.
// Otherwise from the whole page, measured without the scrollbar as elementShot's is.
/**
 * @param {import('playwright-core').Locator} locator
 * @param {'png' | 'jpeg'} type
 * @param {number} margin
 */
async function marginShot(locator, type, margin) {
  await locator.scrollIntoViewIfNeeded({ timeout: 5000 });
  const { box, inView, scrollX, scrollY } = await grownBox(locator, margin);
  if (inView) return state.page.screenshot({ type, clip: { ...box, x: box.x - scrollX, y: box.y - scrollY }, timeout: 5000 });
  return withoutScrollbar(async () => state.page.screenshot({ type, fullPage: true, clip: (await grownBox(locator, margin)).box, timeout: 5000 }));
}

// A password field's value shows in a snapshot as typed, and in html and attrs as its value attribute,
// which some pages (React's) keep in step with it. It is left out, as watch leaves it out, so a password
// filled in with {{ PW_PASSWORD }} stays out of the pane and the log too. These are the fields
// watch counts as secret, but one only shown as text for now (Show password) unless its autocomplete
// says so. A field that cannot be checked any more is taken to be one.
const SECRET_FIELD = ['input[type=password]', ...['current-password', 'new-password', 'one-time-code', 'cc-number', 'cc-csc']
  .map(kind => `[autocomplete~="${kind}"]`)].join(',');
/**
 * @param {import('playwright-core').Page} page
 * @param {string} text
 */
async function hideSecrets(page, text) {
  const lines = text.split('\n');
  for (const field of fieldValues(lines)) {
    if (field.inline === null && !field.children.length) continue;
    const ref = field.ref;
    const secret = !ref || await page.locator(`aria-ref=${ref}`).evaluate((el, /** @type {string} */ selector) => el.matches(selector), SECRET_FIELD, { timeout: 1000 }).catch(() => true);
    if (!secret) continue;
    if (field.inline !== null) lines[field.at] = `${field.head}: (a password: not shown)`;
    for (const at of field.children) lines[at] = lines[at].replace(/- text: .*$/, '- text: (a password: not shown)');
  }
  return lines.join('\n');
}

// A field's line in an aria snapshot: its key is single-quoted when its name has ' #' or ': ' in it, or
// starts with '-'. Its value follows the key on that line, or, when Playwright gives the field a
// placeholder line, is on `- text:` lines right under it.
const FIELD_KEY = /^(\s*- (?:'(?:textbox|searchbox|spinbutton|combobox)\b(?:[^']|'')*'|(?:textbox|searchbox|spinbutton|combobox)\b.*?))(?:: (.*)|(:))?$/;
/**
 * The fields among a snapshot's lines and where each one's value is: head is the line up to the end of
 * its key, inline the value on that line, children the lines under it that hold the value.
 * @param {string[]} lines
 * @returns {{ at: number, head: string, ref: string | null, inline: string | null, children: number[] }[]}
 */
function fieldValues(lines) {
  const indent = (/** @type {string} */ line) => line.length - line.trimStart().length;
  const fields = [];
  for (const [at, line] of lines.entries()) {
    const key = FIELD_KEY.exec(line);
    if (!key) continue;
    /** @type {number[]} */
    const children = [];
    if (key[3]) {
      for (let i = at + 1; i < lines.length && indent(lines[i]) > indent(line); i++) {
        if (indent(lines[i]) === indent(line) + 2 && /^\s*- text: /.test(lines[i])) children.push(i);
      }
    }
    fields.push({ at, head: key[1], ref: /\[ref=(\w+)\]/.exec(key[1])?.[1] || null, inline: key[2] ?? null, children });
  }
  return fields;
}

// Unnamed generic nodes are layout wrappers (mostly divs): they add depth and
// nothing to read. Drop them, lift their children, and drop cursor hints.
/** @param {string} text */
function compactSnapshot(text) {
  /** @type {number[]} */
  const dropped = [];
  /** @type {string[]} */
  const lines = [];
  for (const line of text.split('\n')) {
    const indent = line.length - line.trimStart().length;
    while (dropped.length && dropped[dropped.length - 1] >= indent) dropped.pop();
    if (/^- generic(?: \[[^\]]+\])*:?$/.test(line.trim())) { dropped.push(indent); continue; }
    lines.push(' '.repeat(Math.max(0, indent - 2 * dropped.length)) + line.trimStart().replace(/ \[cursor=pointer\]/g, ''));
  }
  return lines.join('\n');
}

const WAIT_DEFAULT = 10000;

// Gone once no match is visible, whether it was removed or hidden.
/**
 * @param {import('playwright-core').Locator} locator
 * @param {string} what
 * @param {number} timeout
 */
async function waitGone(locator, what, timeout) {
  try {
    await locator.filter({ visible: true }).first().waitFor({ state: 'detached', timeout });
  } catch (error) {
    if (/Timeout \d+ms exceeded/.test(error.message)) throw new Error(`Still visible after ${durationText(timeout)}: ${what}`);
    // A ref whose document the tab has left went with it.
    if (!/Invalid frame in aria-ref selector/.test(error.message)) throw error;
  }
  out.log(`Gone: ${what}`);
}

const SNAPSHOT_HINT_LINES = 60;

/**
 * @template T
 * @param {Promise<T>} promise
 * @param {string} [note] said after the time, before how to give it longer
 * @returns {Promise<T>}
 */
function evaluated(promise, timeout = COMMAND_TIMEOUT, note = '') {
  return withTimeout(promise, 'Page evaluation', timeout).catch(error => {
    if (error.message === 'Page evaluation timed out') error.message += ` after ${durationText(timeout)}${note ? `. ${note}` : ':'} eval --timeout=<time> waits longer, but ${BUSY_PAGE}`;
    throw error;
  });
}

// An eval's JavaScript, kept on its tab's record until it ends. Once the eval stops waiting for it (its
// --timeout, or its sender gave up), it runs on, and nothing but a reload stops it: a script awaiting
// has nothing running to interrupt. The next eval in the tab says so, as the two would mix.
/**
 * @template T
 * @param {Promise<T>} promise
 * @returns {Promise<T>}
 */
function tracked(promise) {
  const evals = tabState(state.page).evals ??= new Set();
  const entry = { began: Date.now() };
  evals.add(entry);
  promise.finally(() => evals.delete(entry)).catch(() => {});
  return promise;
}

// Said before an eval runs while an earlier one is still running in the tab.
function noteStillRunning() {
  /** @type {Set<{ began: number }> | undefined} */
  const evals = tabState(state.page).evals;
  if (!evals?.size) return;
  const began = Math.min(...[...evals].map(e => e.began));
  const ago = durationText(Math.round((Date.now() - began) / 1000) * 1000 || 1000);
  out.log(`Note: an earlier eval's JavaScript, begun ${ago} ago, is still running in this tab: the REPL stopped waiting for it. What it does may mix with what this one does; reload stops it.`);
}

// What an eval that timed out leaves behind, said before how to give it longer.
const RUNS_ON = 'The JavaScript may still be running in the page, and an eval run meanwhile mixes with it: reload stops it.';

// Each matching line (any part of it: role, name, flags such as [disabled]),
// with the named elements it sits in, so a match can be placed without the
// rest of the tree.
// needle: text to find in any case, or a RegExp.
/**
 * @param {string} text
 * @param {string | RegExp} needle
 */
function grepSnapshot(text, needle) {
  const lower = typeof needle === 'string' ? needle.toLowerCase() : null;
  const matches = (/** @type {string} */ line) => (lower === null ? /** @type {RegExp} */ (needle).test(line) : line.toLowerCase().includes(lower));
  const label = (/** @type {string} */ line) => line.trim().replace(/^- /, '').replace(/:$/, '').replace(/^'(.*)'$/, '$1');
  const lines = text.split('\n');
  const indents = lines.map(line => line.length - line.trimStart().length);
  const labels = lines.map(label);
  const hit = lines.map(matches);
  // A select's line holds no choice: its chosen options are lines under it. A hit on one keeps them, all
  // of them, so the lines under it are the whole choice; one of them that is a hit too is not printed
  // again on its own.
  /** @type {Map<number, number[]>} */
  const chosen = new Map();
  /** @type {Set<number>} */
  const listed = new Set();
  lines.forEach((_, i) => {
    if (!hit[i] || !/^(?:combobox|listbox)(?: |$)/.test(labels[i])) return;
    /** @type {number[]} */
    const under = [];
    for (let j = i + 1; j < lines.length && indents[j] > indents[i]; j += 1) {
      // [selected] among the flags after the name, not in it.
      const option = /^option(?: "(?:[^"\\]|\\.)*")?((?: \[[^\]]*\])*)$/.exec(labels[j]);
      if (option && / \[selected\]/.test(option[1])) { under.push(j); listed.add(j); }
    }
    if (under.length) chosen.set(i, under);
  });
  /** @type {{ indent: number, label: string }[]} */
  const stack = [];
  /** @type {string[]} */
  const hits = [];
  lines.forEach((line, i) => {
    const indent = indents[i];
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    if (hit[i] && !listed.has(i)) {
      const around = stack.filter(a => !/^generic(?: \[|$)/.test(a.label));
      // A hit with no ref of its own (text) keeps the ref of what holds it, so
      // snapshot <ref> can show what sits beside it: the value next to a label.
      const own = /\[ref=/.test(line);
      const path = around.map((a, k) => (!own && k === around.length - 1 ? a.label : a.label.replace(/ \[ref=[^\]]+\]/g, '')));
      hits.push([...path, labels[i]].join(' › '));
      for (const j of chosen.get(i) || []) hits.push(`  - ${labels[j]}`);
    }
    stack.push({ indent, label: labels[i] });
  });
  return hits;
}

// A function written out (el => ..., function (el) {...}), as one expression.
/** @param {string} text */
function isFunctionText(text) {
  // Wrapped in parentheses, as (el => el.id) is often written: only when the first one closes at the end.
  const wrapped = /^\s*\(([\s\S]*)\)\s*$/.exec(text);
  if (wrapped && closesAtEnd(text.trim()) && isFunctionText(wrapped[1])) return true;
  if (!/^\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*=>|[\w$]+\s*=>)/.test(text)) return false;
  try { new Function(`return (${text}\n);`); return true; } catch { return false; }
}

// Whether the opening parenthesis is matched by the last character, not earlier: (a)(b) is a call.
/** @param {string} text */
function closesAtEnd(text) {
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '(') depth += 1;
    else if (text[i] === ')') { depth -= 1; if (depth === 0) return i === text.length - 1; }
  }
  return false;
}

// A file screenshot would not replace. After a restart, a shot of the client's own is one too: what it
// wrote is kept in memory.
/** @param {string} file */
function notYours(file) {
  return `Screenshot already exists: ${file}; not one you saved in this REPL, so it is kept: remove it, or save under another name`;
}

const commands = {
  /**
   * @param {string} args
   * @param {boolean} all
   */
  async text(args, all) {
    const selector = soleSelector(args, 'text <selector>');
    printOutput(await onElement(selector, () => state.page.innerText(selector, { timeout: 5000 })), all);
  },

  /**
   * @param {string} args
   * @param {boolean} all
   */
  async html(args, all) {
    const selector = soleSelector(args, 'html <selector>');
    // A copy in a document of its own, where the page's code (a custom element's) does not run.
    printOutput(await onElement(selector, () => state.page.$eval(selector, (el, secret) => {
      const copy = document.implementation.createHTMLDocument('').importNode(el, true);
      for (const field of [copy, ...copy.querySelectorAll('*')]) {
        if (field.matches(secret) && field.hasAttribute('value')) field.setAttribute('value', '(a password: not shown)');
      }
      return copy.outerHTML;
    }, SECRET_FIELD)), all);
  },

  /**
   * @param {string} args
   * @param {boolean} all
   */
  async attrs(args, all) {
    const selector = soleSelector(args, 'attrs <selector>');
    const result = await onElement(selector, () => state.page.$eval(selector, (el, secret) => {
      /** @type {Record<string, string>} */
      const out = {};
      for (const attr of el.attributes) out[attr.name] = attr.name === 'value' && el.matches(secret) ? '(a password: not shown)' : attr.value;
      return out;
    }, SECRET_FIELD));
    printOutput(result, all);
  },

  // The page's own event listeners on an element, which only DevTools can
  // list: the element is handed to a CDP session through the page, so any
  // Playwright selector works, and the session asks for its listeners.
  /**
   * @param {string} args
   * @param {boolean} all
   */
  async listeners(args, all) {
    const text = (args || '').trim();
    const usage = 'listeners <selector> | listeners document | listeners window';
    if (!text) throw new Error(`Usage: ${usage}`);
    const which = text === 'document' || text === 'window' ? text : null;
    const selector = which ? null : soleSelector(args, usage);
    if (selector) await onElement(selector, () => state.page.locator(selector).first().evaluate(el => { window.__pwReplListenersOf = el; }, null, { timeout: 5000 }));
    const cdp = await state.page.context().newCDPSession(state.page);
    try {
      // Chrome includes each handler's source only for an object in a named group.
      const { result } = await cdp.send('Runtime.evaluate', { expression: which || 'window.__pwReplListenersOf', objectGroup: 'pw-repl-listeners' });
      if (!result.objectId) throw new Error(`No element matches ${text}`);
      const { listeners: found } = await cdp.send('DOMDebugger.getEventListeners', { objectId: result.objectId });
      // Playwright adds its own to window once it has acted on the page; they are not the page's.
      // Told by the script they come from, the one its hit-target check is in.
      const own = new Set(found.filter(l => /^__playwright_/.test(l.type) || /_hitTargetInterceptor/.test(l.handler?.description || '')).map(l => l.scriptId));
      const listeners = found.filter(l => !own.has(l.scriptId));
      const note = found.length > listeners.length ? ` (${found.length - listeners.length} of Playwright's own left out)` : '';
      if (!listeners.length) { out.log(`No event listeners on ${text}${note}`); return; }
      const lines = listeners.map(l => {
        const how = [l.useCapture && 'capture', l.once && 'once', l.passive && 'passive'].filter(Boolean).join(', ');
        const source = l.handler?.description || '';
        // Whole, as written, with its lines indented; or its start on one line, where ↵ marks each
        // line break, so a // comment is seen to end there.
        const text = all
          ? source.split('\n').map((line, i) => (i ? `    ${line}` : line)).join('\n')
          : source.replace(/[ \t]*\r?\n\s*/g, ' ↵ ').replace(/[ \t]+/g, ' ');
        const handler = all || text.length <= 100 ? text : `${text.slice(0, 100)}…`;
        return `${l.type}${how ? ` (${how})` : ''}: ${handler} (line ${l.lineNumber + 1})`;
      });
      printOutput(lines.join('\n'), all);
      if (note) out.log(note.trim());
    } finally {
      await cdp.send('Runtime.evaluate', { expression: 'delete window.__pwReplListenersOf' }).catch(() => {});
      await cdp.send('Runtime.releaseObjectGroup', { objectGroup: 'pw-repl-listeners' }).catch(() => {});
      await detachSession(state.page, cdp);
    }
  },

  /** @param {string} args */
  async count(args) {
    const selector = soleSelector(args, 'count <selector>');
    const els = await state.page.$$(selector);
    out.log(`${els.length} element(s)`);
  },

  /** @param {string} args */
  async visible(args) {
    const selector = soleSelector(args, 'visible <selector>');
    const el = await state.page.$(selector);
    if (!el) { out.log('Not found'); return; }
    out.log(await el.isVisible() ? 'visible' : 'hidden');
  },

  /**
   * @param {string} _args
   * @param {boolean} all
   */
  async links(_args, all) {
    const links = await state.page.$$eval('a[href]', (/** @type {HTMLAnchorElement[]} */ els) =>
      els.map(e => ({ text: e.textContent.trim(), href: e.href }))
        .filter(l => l.text)
    );
    if (!links.length) { out.log('No links found'); return; }
    printOutput(links, all);
  },

  // Native controls and ARIA ones (a button with role=radio, as Radix draws them), each with what names
  // it and, for a checkbox, radio or switch, whether it is checked: true, false or "mixed" for both.
  /**
   * @param {string} _args
   * @param {boolean} all
   */
  async inputs(_args, all) {
    const inputs = await state.page.$$eval(INPUTS, (/** @type {HTMLInputElement[]} */ els) => {
      const plain = (/** @type {string | null | undefined} */ text) => (text || '').replace(/\s+/g, ' ').trim().slice(0, 60);
      // A label's own words, without what the fields inside it hold.
      const labelText = (/** @type {HTMLLabelElement} */ label) => {
        const copy = /** @type {HTMLLabelElement} */ (label.cloneNode(true));
        copy.querySelectorAll('select, textarea, input, button').forEach(n => n.remove());
        return copy.textContent;
      };
      const labelOf = (/** @type {HTMLInputElement} */ e) => {
        const byIds = (e.getAttribute('aria-labelledby') || '').split(/\s+/).map(id => id && document.getElementById(id)).filter(Boolean);
        if (byIds.length) return plain(byIds.map(n => /** @type {HTMLElement} */ (n).textContent).join(' '));
        return plain(e.getAttribute('aria-label')) || plain([...(e.labels || [])].map(labelText).join(' ')) || plain(e.getAttribute('title'));
      };
      const native = (/** @type {HTMLInputElement} */ e) => e.matches('input, select, textarea');
      const checkedOf = (/** @type {HTMLInputElement} */ e) => {
        if (native(e) && /^(?:checkbox|radio)$/.test(e.type)) return e.indeterminate ? 'mixed' : e.checked;
        if (!/^(?:checkbox|radio|switch)$/.test(/** @type {string} */ (e.getAttribute('role')))) return undefined;
        const state = e.getAttribute('aria-checked');
        return state === 'mixed' ? 'mixed' : state === 'true';
      };
      return els.map(e => ({
        tag: e.tagName.toLowerCase(),
        role: e.getAttribute('role') || '',
        // A button's own type (submit) is not what kind of control it is: its role says that.
        type: native(e) ? e.type : '',
        name: e.getAttribute('name') || '',
        id: e.id || '',
        label: labelOf(e),
        placeholder: e.getAttribute('placeholder') || '',
        // By its own attribute (a button that is a radio, as Radix does it), a disabled fieldset around it,
        // or aria-disabled.
        disabled: e.matches(':disabled') || e.getAttribute('aria-disabled') === 'true',
        readonly: e.matches('input, textarea') ? e.readOnly : e.getAttribute('aria-readonly') === 'true',
        checked: checkedOf(e),
        autocomplete: native(e) ? e.autocomplete || '' : ''
      }));
    });
    if (!inputs.length) { out.log('No inputs found'); return; }
    printOutput(inputs, all);
  },

  /** @param {string} args */
  async screenshot(args) {
    const usage = 'Usage: screenshot [<ref|selector> [--margin [<px>]]] [-p|--full-page] [--clip <x>,<y>,<w>,<h>] [-d|--delay <time>] [name | <file> | -f|--filename=<file>]\nNames may contain letters, digits, underscores, and hyphens; a path, or a word ending in .png, .jpg or .jpeg, is a file; any other word, or a quoted one, is a selector (css=main for a tag).';
    // The file first: a path may be quoted, with spaces in it.
    /** @type {string | null} */
    let file = null;
    const rest = (args || '').replace(/(?:^|\s)(?:--filename(?:=|\s+)|-f\s+)("(?:[^"\\]|\\.)*"|'[^']*'|\S+)/, (/** @type {string} */ _, /** @type {string} */ value) => { file = unquote(value); return ' '; });
    // A quoted word is a selector, which may hold spaces; quotes inside one (role=button[name="Save draft"]) are kept.
    const tokens = [...rest.matchAll(/(?:"(?:[^"\\]|\\.)*"|'[^']*'|[^\s"']+|["'])+/g)].map(m => m[0]);
    let full = false;
    /** @type {number | null} */
    let delay = 0;
    /** @type {string | null} */
    let target = null;
    /** @type {number | null} */
    let margin = null;
    /** @type {Box | null} */
    let area = null;
    /** @type {string[]} */
    const names = [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      // --full-page and --filename are Playwright's and playwright-cli's names.
      if (token === '--full-page' || token === '-p') { full = true; continue; }
      if (token === '--filename' || token.startsWith('--filename=') || token === '-f') throw new Error(usage);
      if (/^["']/.test(token)) {
        if (target) throw new Error(usage);
        target = unquote(token);
        continue;
      }
      if (!target && !names.length && REF.test(token)) { target = token; continue; }
      // Playwright's clip: { x, y, width, height }.
      if (token === '--clip' || token.startsWith('--clip=')) {
        const value = token === '--clip' ? tokens[++i] || '' : token.slice(7);
        const numbers = /^-?\d+(?:\.\d+)?(?:,-?\d+(?:\.\d+)?){3}$/.test(value) ? value.split(',').map(Number) : [];
        if (!(numbers[2] > 0 && numbers[3] > 0)) throw new Error('Usage: screenshot --clip <x>,<y>,<width>,<height> (CSS pixels; width and height above 0)');
        area = { x: numbers[0], y: numbers[1], width: numbers[2], height: numbers[3] };
        continue;
      }
      // Its value is optional: a number after --margin is its value, anything else a word of its own.
      if (token === '--margin' || token.startsWith('--margin=')) {
        const value = token.startsWith('--margin=') ? token.slice(9) : NUMBER.test(tokens[i + 1] || '') ? tokens[++i] : String(SCREENSHOT_MARGIN);
        if (!NUMBER.test(value)) throw new Error('Usage: screenshot <ref|selector> --margin[=<px>] (CSS pixels; default 16)');
        margin = Number(value);
        continue;
      }
      if (token === '--delay' || token === '-d') {
        const value = tokens[++i];
        // Capped low on purpose: a timed shot is human-in-the-loop, and a typo
        // like `-d 300s` would otherwise park the serialized command queue.
        delay = parseDuration(value);
        if (delay === null || delay > SCREENSHOT_DELAY_MAX) throw new Error(`Usage: screenshot --delay <time> (ms, or 5s; at most ${durationText(SCREENSHOT_DELAY_MAX)})`);
        continue;
      }
      if (SCREENSHOT_FILE.test(token)) {
        if (file) throw new Error(usage);
        file = token;
        continue;
      }
      // Not a name: an option misspelled, or one gone (--full), would otherwise be saved as screenshot---full.png.
      if (token.startsWith('-')) throw new Error(usage);
      if (/^[a-zA-Z0-9_-]+$/.test(token)) { names.push(token); continue; }
      if (target) throw new Error(usage);
      target = token;
    }
    if (names.length > 1 || (file && names.length) || (target && full) || (target && area) || (margin !== null && !target)) throw new Error(usage);
    const name = names[0] || null;
    // Counted down out loud so a watcher can time a hover or menu state, and so
    // the wait is distinguishable from a hung command in a tmux capture.
    for (let left = delay; left > 0;) {
      out.log(`${Math.ceil(left / 1000)}...`);
      const step = left % 1000 || 1000;
      await state.page.waitForTimeout(step);
      left -= step;
    }
    // Named after the countdown so a default filename timestamps the capture.
    // A file given is relative to the REPL's folder; pw-repl send makes it the sender's.
    const filepath = file ? path.resolve(file) : nextScreenshotPath(name);
    const type = /\.jpe?g$/i.test(filepath) ? 'jpeg' : 'png';
    // Checked before the tab is brought to the front, which can move someone's view. Only the
    // client's own shot is replaced: the folder may hold other clients' and other REPLs'.
    const exists = fs.existsSync(filepath);
    const replace = exists && wroteIt(filepath, 'screenshot');
    if (exists && !replace) throw new Error(notYours(filepath));
    if (!fs.existsSync(path.dirname(filepath))) throw new Error(`No folder ${path.dirname(filepath)} to save ${path.basename(filepath)} in`);
    // Chrome does not draw a tab that is not in front, and tabs open in the
    // background, so the tab is brought to the front for the shot.
    await state.page.bringToFront();
    // A tab brought to the front before can be drawn at the window's size since its last navigation.
    await reapplyMetrics(state.page);
    let image;
    const device = tabState(state.page).emulation?.device;
    try {
      if (device) {
        image = await deviceShot(device, { target, full, type, margin, area });
      } else if (target) {
        const selector = toSelector(target);
        const locator = state.page.locator(selector);
        image = await onElement(selector, () => (margin === null ? elementShot(locator, type) : marginShot(locator, type, margin)));
      } else {
        image = await state.page.screenshot({ fullPage: full, type, ...(area && { clip: area }) }).catch(error => {
          throw /Clipped area is either empty/.test(error.message) && area ? new Error(outsideClip(area, full)) : error;
        });
      }
    } catch (error) {
      // Playwright's strict mode lists every match, with a locator for each: the count says enough.
      const many = /resolved to (\d+) elements/.exec(String(error.message));
      if (many && target) throw new Error(`${many[1]} elements match ${target}; screenshot takes one: a more specific selector, or a ref from snapshot`);
      throw error;
    } finally {
      // Playwright's screenshot resets the screen size and pixel ratio it
      // finds; an emulated phone's, or a viewport's, are set again.
      const viewport = tabState(state.page).viewport;
      if (device || viewport) {
        const session = await keptSession(state.page);
        await session.send('Emulation.clearDeviceMetricsOverride');
        await (device ? deviceMetrics(session, device) : viewportMetrics(session, viewport));
      }
    }
    try {
      fs.writeFileSync(filepath, image, { flag: replace ? 'w' : 'wx', mode: 0o600 });
    } catch (error) {
      if (error.code === 'EEXIST') throw new Error(notYours(filepath));
      throw error;
    }
    noteWritten(filepath, 'screenshot');
    out.log(`Saved: ${filepath}`);
    if (replace) out.log('It replaced the one you saved there before.');
  },

  /**
   * @param {string} args
   * @param {boolean} all
   */
  async snapshot(args, all) {
    let rest = (args || '').trim();
    const full = /^--full(?:\s|$)/.test(rest);
    if (full) rest = rest.slice(6).trim();
    /** @type {string | RegExp | null} */
    let needle = null;
    const grep = /^--(grep|regex)(?:\s|$)/.exec(rest);
    if (grep) {
      needle = rest.slice(grep[0].length).trim().replace(/^(["'])(.*)\1$/, '$2').replace(/\\"/g, '"');
      if (!needle) throw new Error(`Usage: snapshot [--full] --${grep[1]} <${grep[1] === 'grep' ? 'text' : 'pattern'}>`);
      if (grep[1] === 'regex') needle = regexOf(/** @type {string} */ (needle));
      rest = '';
    }
    // Playwright's labels are e5, or frame-prefixed like f1e5 in newer versions.
    const selector = toSelector(rest);
    let raw;
    // A snapshot of one element gives the page new refs, and those of the last whole-page snapshot
    // stop working; so a ref's part is cut from a whole-page snapshot, which keeps them.
    if (REF.test(rest)) {
      const lines = (await state.page.ariaSnapshot({ mode: 'ai', timeout: 5000 })).split('\n');
      const at = lines.findIndex(line => line.includes(`[ref=${rest}]`));
      if (at === -1) throw new Error(`No element matches ${rest}\n${rest} is a snapshot ref; if the page changed since that snapshot, take a new one.`);
      const indent = (/** @type {string} */ line) => line.length - line.trimStart().length;
      const end = lines.findIndex((line, i) => i > at && indent(line) <= indent(lines[at]));
      raw = lines.slice(at, end === -1 ? undefined : end).map(line => line.slice(indent(lines[at]))).join('\n');
    } else if (selector) {
      raw = await onElement(selector, () => state.page.locator(selector).first().ariaSnapshot({ mode: 'ai', timeout: 5000 }));
    } else {
      raw = await state.page.ariaSnapshot({ mode: 'ai', timeout: 5000 });
    }
    tabState(state.page).refsTakenBy?.add(state.client);
    raw = await hideSecrets(state.page, raw);
    const text = full ? raw : compactSnapshot(raw);
    if (needle !== null) {
      const hits = grepSnapshot(text, needle);
      if (!hits.length) { out.log(`No snapshot lines match ${needle}`); return; }
      printOutput(hits.join('\n'), all);
      return;
    }
    const lines = text.split('\n').length;
    printOutput(text, all, lines > SNAPSHOT_HINT_LINES ? `[${lines} lines; snapshot --grep <text> or snapshot <eN> shows less]` : '');
  },

  /** @param {string} args */
  async wait(args) {
    const usage = 'Usage: wait <selector> | wait text <text> | wait request <url-part|glob> | wait message [text] | wait load | wait idle [selector] [--idle-time <time>], with an optional [time] (ms, or 30s); --gone for a selector or text';
    let tokens = (args || '').trim().split(/\s+/).filter(Boolean);
    const gone = tokens.includes('--gone');
    tokens = tokens.filter(t => t !== '--gone');
    const { idleTime, words } = idleTimeIn(tokens);
    tokens = words;
    const { given, what: waitedFor } = waitTime(tokens);
    const tookTime = given !== null;
    tokens = waitedFor;
    const timeout = given ? parseDuration(given) : WAIT_DEFAULT;
    if (!tokens.length) throw new Error(usage);
    if (!timeout) {
      // Most likely text that ends in a number, not a time at all.
      const text = tokens[0] === 'text' && !/^["']/.test(tokens[1]) ? `; for text that ends in a number, quote it: wait text "${tokens.slice(1).join(' ')} ${given}"` : '';
      throw new Error(`wait takes a time over 0 (got ${given})${text}`);
    }
    const within = durationText(timeout);
    // Said plainly, not as Playwright's call log.
    const plainly = (/** @type {string} */ message) => (/** @type {Error} */ error) => { throw /Timeout \d+ms exceeded/.test(error.message) ? new Error(message) : error; };
    const kind = tokens[0];
    if (kind === 'load' && tokens.length === 1) {
      if (gone) throw new Error(usage);
      return waitForLoad(timeout);
    }
    if (kind === 'idle') {
      if (gone) throw new Error(usage);
      const quiet = idleTime === undefined ? IDLE_TIME : parseDuration(idleTime);
      if (!quiet) throw new Error(`--idle-time is how long the page must be quiet, in ms or with s: --idle-time 2s (got ${idleTime || 'nothing'})`);
      if (quiet >= timeout) throw new Error(`The page must stay quiet for ${durationText(quiet)} (--idle-time), and the wait is only ${within}: give it longer, as in wait idle ${idleTime === undefined ? '' : `--idle-time ${idleTime} `}${durationText(quiet + WAIT_DEFAULT)}`);
      const what = tokens.slice(1).join(' ');
      return waitForIdle(what ? toSelector(unquote(what)) : null, what, quiet, timeout);
    }
    if (kind === 'message') {
      if (gone) throw new Error(usage);
      return waitForMessage(tokens.slice(1).join(' ').replace(/^(["'])(.*)\1$/, '$2').replace(/\\"/g, '"'), timeout);
    }
    if ((kind === 'text' || kind === 'request') && tokens.length > 1) {
      const what = tokens.slice(1).join(' ').replace(/^(["'])(.*)\1$/, '$2').replace(/\\"/g, '"');
      if (kind === 'request') {
        if (gone) throw new Error(usage);
        return waitForRequest(what, timeout);
      }
      if (gone) return waitGone(state.page.getByText(what), what, timeout);
      // Text that ends in a number gives it up as the seconds, unless quoted: said when it times out.
      const quote = tookTime && !/^["']/.test(tokens[1]) ? ` (${given} was taken as the time: wait text "${what} ${given}" waits for that text)` : '';
      await state.page.getByText(what).first().waitFor({ state: 'visible', timeout }).catch(plainly(`No visible text matches ${what} within ${within}${quote}`));
      out.log(`Visible: ${what}`);
      return;
    }
    const selector = toSelector(unquote(tokens.join(' ')));
    if (gone) return waitGone(state.page.locator(selector), tokens.join(' '), timeout);
    await state.page.waitForSelector(selector, { state: 'visible', timeout }).catch(plainly(`No visible element matches ${tokens.join(' ')} within ${within}`));
    out.log(`Visible: ${tokens.join(' ')}`);
  },

  /** @param {string} args */
  async sleep(args) {
    const ms = parseDuration(args);
    if (ms === null) throw new Error('Usage: sleep <time> (ms, or 3s)');
    await state.page.waitForTimeout(ms);
    // sleep 3 is easily meant as seconds.
    out.log(/^\d+$/.test(args) && ms < 100 ? `Slept ${args}ms (sleep takes milliseconds: sleep ${args}s for ${args}s)` : `Slept ${durationText(ms)}`);
  },

  /**
   * @param {string} args
   * @param {boolean} all
   */
  async eval(args, all) {
    if (!args) throw new Error('Usage: eval <js-expression>');
    // Its options, in any order, before the JavaScript; once that starts, nothing is an option (x --all is JavaScript).
    // --timeout=<time>: how long the page has to answer. --file=<path>: the JavaScript is the file's text.
    /** @type {number | null} */
    let timeout = COMMAND_TIMEOUT;
    /** @type {string | null} */
    let file = null;
    args = args.trim();
    for (let option; (option = /^--(all|timeout|file)(?=[=\s]|$)/.exec(args));) {
      if (option[1] === 'all') {
        if (!/^--all(?:\s|$)/.test(args)) break;
        all = true;
        args = args.slice(5).trimStart();
      } else if (option[1] === 'timeout') {
        const timed = /^--timeout(?:=|\s+)(\S+)(?:\s+|$)/.exec(args);
        timeout = parseDuration(timed?.[1]);
        if (!timeout) throw new Error('Usage: eval --timeout=<time> <JavaScript>, a time in ms or with s: eval --timeout=60s ...');
        // timed is set: a --timeout with no time failed parseDuration above.
        args = args.slice(/** @type {RegExpExecArray} */ (timed)[0].length);
      } else {
        const named = /^--file(?:=|\s+)("(?:[^"\\]|\\.)*"|'[^']*'|\S+)(?:\s+|$)/.exec(args);
        if (!named) throw new Error('Usage: eval --file=<path> [<ref or selector>]: the JavaScript is in the file');
        file = path.resolve(unquote(named[1]));
        args = args.slice(named[0].length);
      }
    }
    // An option after the JavaScript is JavaScript to the page; a SyntaxError from it says so.
    const late = !file && /(?:^|\s)(--(?:timeout|file|all))(?=[=\s]|$)/.exec(args)?.[1];
    const run = async () => {
      /** @type {string | null} */
      let ref = null;
      // eval --file=<path> [<ref or selector>]: the file's text is what the line would be, over as many lines as
      // it likes. The rest of the line can only be the element, so any selector goes there, not only a ref.
      if (file) {
        const target = args || null;
        try { args = fs.readFileSync(file, 'utf8').trim(); } catch (error) {
          // eval --file=my dir/x.js reads "my" as the file and "dir/x.js" as the element.
          throw new Error(`eval --file: cannot read ${file} (${error.code || error.message})${target ? '; quote a path with spaces' : ''}`);
        }
        if (!args) throw new Error(`eval --file: ${file} is empty`);
        ref = target && unquote(target);
      } else {
        if (!args) throw new Error('Usage: eval [--all] [--timeout=<time>] <JavaScript>');
        // eval <function> <ref> calls the function with that element, as playwright-cli's eval does.
        const onRef = /^([\s\S]+?)\s+((?:f\d+)?e\d+)$/.exec(args);
        if (onRef && isFunctionText(unquote(onRef[1]))) [args, ref] = [unquote(onRef[1]), onRef[2]];
      }
      if (ref) {
        const selector = toSelector(ref);
        const el = await onElement(selector, () => state.page.locator(selector).first().elementHandle({ timeout: 5000 }));
        try {
          // Made from its text by the debugger, as eval is, so a page's CSP cannot
          // refuse it, and in the element's own frame, which may be an iframe.
          const fn = await evaluated(/** @type {import('playwright-core').Frame} */ (await el.ownerFrame()).evaluateHandle(args), timeout);
          try {
            printOutput(await evaluated(tracked(el.evaluate((e, /** @type {(e: Element) => unknown} */ f) => f(e), fn)), timeout, RUNS_ON), all);
          } finally {
            await fn.dispose().catch(() => {});
          }
        } finally {
          await el.dispose().catch(() => {});
        }
        return;
      }
      // A function, as playwright-cli's eval takes, is called rather than returned.
      // Only a single expression can be one; statements are evaluated as they are.
      // await at the top level: one expression is run as an async function; statements as DevTools'
      // console runs them (replMode), which gives back the last one's value.
      const compiles = (/** @type {FunctionConstructor} */ Kind, /** @type {string} */ body) => { try { new Kind(body); return true; } catch { return false; } };
      const AsyncFunction = /** @type {FunctionConstructor} */ ((async () => {}).constructor);
      const awaits = /\bawait\b/.test(args) && !compiles(Function, `return (${args}\n);`);
      const single = compiles(awaits ? AsyncFunction : Function, `return (${args}\n);`);
      const call = `const value = (${args}\n); return typeof value === 'function' ? value() : value;`;
      if (awaits && !single && compiles(AsyncFunction, args)) {
        const session = await keptSession(state.page);
        const { result, exceptionDetails } = await evaluated(tracked(session.send('Runtime.evaluate', { expression: args, replMode: true, awaitPromise: true, returnByValue: true })), timeout, RUNS_ON);
        if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
        printOutput(result.value !== undefined ? result.value : result.description ?? 'undefined', all);
        return;
      }
      const expression = single ? `(${awaits ? 'async ' : ''}() => { ${call} })()` : args;
      const value = await evaluated(tracked(state.page.evaluate(expression)), timeout, RUNS_ON);
      // An empty string is shown as one, not as no output at all.
      printOutput(value === '' ? '""' : value, all);
      // Quotes around the whole of it, as a shell's quoting sent on, make it a string, not code to run:
      // one plain literal only, not "a" + b or a template with ${...} in it, which ran.
      if (typeof value === 'string' && value && /^(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\$]|\\.|\$(?!\{))*`)$/s.test(args.trim())) {
        out.log('(That is a string: the JavaScript was in quotes, which eval keeps. Without them, it runs: eval document.title)');
      }
    };
    noteStillRunning();
    try {
      await run();
    } catch (error) {
      if (late && /SyntaxError/.test(error.message)) error.message += `\n(${late} after the JavaScript is read as JavaScript: eval's options go before it)`;
      throw error;
    }
  },

  // Read through the selected tab, granted clipboard-read for that moment only. A browser with a
  // window reads the system's clipboard, the user's, so only with --shared-clipboard.
  /**
   * @param {string} args
   * @param {boolean} all
   */
  async clipboard(args, all) {
    const words = (args || '').trim().split(/\s+/).filter(Boolean);
    if (words.some(w => w !== '--shared-clipboard')) throw new Error('Usage: clipboard [--shared-clipboard]');
    const browser = await /** @type {import('playwright-core').Browser} */ (state.browser).newBrowserCDPSession();
    try {
      // Headless says so in its user agent (its product name says Chrome either way).
      const { userAgent } = await browser.send('Browser.getVersion');
      if (!/\bHeadlessChrome\//.test(userAgent) && !words.length) {
        throw new Error('This browser has a window, so its clipboard is the computer\'s: whatever its user last copied, a password too. clipboard --shared-clipboard reads it anyway; ask them first. A headless browser (--launch, without --headed) has a clipboard of its own.');
      }
      const p = state.page;
      const origin = await evaluated(p.evaluate(() => (isSecureContext && location.origin !== 'null' ? location.origin : null)));
      if (!origin) throw new Error(`The selected tab (${p.url()}) is not a secure page, and only one can read the clipboard: https, or http on localhost`);
      const permission = { name: 'clipboard-read' };
      const before = await p.evaluate(() => navigator.permissions.query({ name: /** @type {PermissionName} */ (/** @type {string} */ ('clipboard-read')) }).then(s => s.state));
      // readText also needs the page focused: a tab the REPL uses is told it is (help tab).
      await keepDrawing(p);
      await browser.send('Browser.setPermission', { permission, setting: 'granted', origin });
      try {
        const granted = await p.evaluate(() => navigator.permissions.query({ name: /** @type {PermissionName} */ (/** @type {string} */ ('clipboard-read')) }).then(s => s.state));
        if (granted !== 'granted') throw new Error('The browser did not let the selected tab read the clipboard: a tab in a private window, or in a browser context of its own, does not take the grant');
        printOutput(await evaluated(p.evaluate(() => navigator.clipboard.readText())), all);
      } finally {
        await browser.send('Browser.setPermission', { permission, setting: before, origin }).catch(() => {});
      }
    } finally {
      await browser.detach().catch(() => {});
    }
  },

  /**
   * @param {string} args
   * @param {boolean} all
   */
  async cdp(args, all) {
    const match = /^(\S+)\s+([\s\S]+)$/.exec(args || '');
    if (!match) throw new Error('Usage: cdp <method> <JSON object>');
    if (['Browser.close', 'Target.closeTarget'].includes(match[1])) throw new Error('Browser lifecycle commands are reserved; use quit or tab close.');
    if (match[1] === 'Page.handleJavaScriptDialog') throw new Error(CDP_REFUSED);
    const params = JSON.parse(match[2]);
    if (!params || Array.isArray(params) || typeof params !== 'object') throw new Error('Parameters must be a JSON object');
    // Input sent through the tab's kept session: Chrome drops a touch or mouse sequence when the session
    // that began it detaches. Not Input's two switches, which would stay on and break later clicks.
    if (/^Input\./.test(match[1]) && !['Input.setIgnoreInputEvents', 'Input.setInterceptDrags'].includes(match[1])) {
      const kept = await keptSession(state.page);
      printOutput(await withTimeout(kept.send(/** @type {Parameters<import('playwright-core').CDPSession['send']>[0]} */ (match[1]), params), 'CDP operation', COMMAND_TIMEOUT), all);
      return;
    }
    const operation = async () => {
      const cdp = await state.page.context().newCDPSession(state.page);
      try {
        return await cdp.send(/** @type {Parameters<import('playwright-core').CDPSession['send']>[0]} */ (match[1]), params);
      } finally {
        await detachSession(state.page, cdp);
      }
    };
    printOutput(await withTimeout(operation(), 'CDP operation', COMMAND_TIMEOUT), all);
  },

  /**
   * @param {string} _args
   * @param {boolean} all
   */
  async cookies(_args, all) {
    const cookies = await state.page.context().cookies();
    if (!cookies.length) { out.log('No cookies'); return; }
    printOutput(cookies.map(({ name, domain, path, expires, httpOnly, secure, sameSite }) =>
      ({ name, domain, path, expires, httpOnly, secure, sameSite })), all);
  },

  /**
   * @param {string} _args
   * @param {boolean} all
   */
  async storage(_args, all) {
    const keys = await state.page.evaluate(() =>
      Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i))
    );
    if (!keys.length) { out.log('localStorage is empty'); return; }
    printOutput(keys, all);
  },
};

module.exports = { commands, compactSnapshot, grepSnapshot, fieldValues };
