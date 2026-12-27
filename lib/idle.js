// wait idle: until the page goes quiet, for one that says nothing of when it is done (a chat's answer, drawn
// bit by bit), with nothing known of the page.
const { state } = require('./state');
const out = require('./output');
const { tabState } = require('./tabstate');
const { dialogOpen } = require('./dialogs');
const { durationText, withinTime } = require('./util');

/** @typedef {import('./requestlog').RequestEntry} RequestEntry */

const IDLE_TIME = 500;
const LOOK_EVERY = 100;
// A page this long without an answer is busy running its own code.
const LOOK_TIMEOUT = 1000;
const REQUESTS_SHOWN = 3;
const PATH_SHOWN = 60;

// Runs in the page: a short stand-in for what is in root, that changes when its text or its elements do.
// Text and elements only: attributes change with a hover or an animation, on pages that are done. Open
// shadow roots are read too, as chat widgets draw in them. Looked at now and then rather than observed, so
// nothing is left in the page.
/** @param {Element | null} root */
function contentOf(root) {
  let hash = 0;
  let size = 0;
  const pending = /** @type {Node[]} */ ([root || document.documentElement]);
  while (pending.length) {
    const node = /** @type {Node} */ (pending.pop());
    size += 1;
    if (node.nodeType === Node.TEXT_NODE) {
      const text = /** @type {Text} */ (node).data;
      for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) | 0;
      size += text.length;
      continue;
    }
    if (node instanceof Element) {
      if (/^(?:script|style)$/i.test(node.localName)) continue;
      if (node.shadowRoot) pending.push(node.shadowRoot);
    }
    for (let child = node.lastChild; child; child = child.previousSibling) pending.push(child);
  }
  return `${size}:${hash}`;
}

// What the page holds now, or null when it is too busy to say, or between two documents. With no selector,
// every frame: one that does not answer in time (still loading) is left out, and slows each look to that time.
/**
 * @param {string | null} selector
 * @param {number} deadline
 */
async function look(selector, deadline) {
  const p = state.page;
  const time = Math.max(250, Math.min(LOOK_TIMEOUT, deadline - Date.now()));
  if (selector) {
    try {
      return await withinTime(p.locator(selector).first().evaluate(contentOf, null, { timeout: time }), time);
    } catch (error) {
      if (/Timeout \d+ms exceeded|context was destroyed|detached|navigat/i.test(error.message)) return null;
      throw error;
    }
  }
  const main = p.mainFrame();
  const read = (/** @type {import('playwright-core').Frame} */ frame) => withinTime(frame.evaluate(contentOf, null), time).catch(() => null);
  const contents = await Promise.all(p.frames().map(async frame => ({ main: frame === main, content: await read(frame) })));
  if (contents.some(c => c.main && c.content === null)) return null;
  return contents.map(c => c.content ?? '').join('|');
}

// The tab's requests that keep it from being idle. An EventSource, like a WebSocket, stays open for good,
// and a video's or a sound's stays under way as long as it plays.
/** @returns {RequestEntry[]} */
function underWay() {
  return (tabState(state.page).log || []).filter((/** @type {RequestEntry} */ e) => e.status === 'pending' && e.type !== 'eventsource' && e.type !== 'media');
}

/** To a tenth of a second. @param {number} ms */
function took(ms) {
  return durationText(Math.round(ms / 100) * 100);
}

/** @param {RequestEntry[]} entries */
function requestsText(entries) {
  // The last ones, which ended the wait, by path: which site they went to is seldom the question.
  const shown = entries.slice(-REQUESTS_SHOWN).map(e => {
    const path = e.url.replace(/^\w+:\/\/[^/]*/, '') || e.url;
    return `#${e.id} ${path.length > PATH_SHOWN ? `${path.slice(0, PATH_SHOWN)}…` : path}`;
  }).join(', ');
  return entries.length > REQUESTS_SHOWN ? `..., ${shown}` : shown;
}

/**
 * @param {string | null} selector
 * @param {string} what the selector as it was given
 * @param {number} quiet how long it must stay idle
 * @param {number} timeout
 */
async function waitForIdle(selector, what, quiet, timeout) {
  const p = state.page;
  const since = state.previousCommandAt || 0;
  const place = selector ? what : 'the page';
  const started = Date.now();
  const deadline = started + timeout;
  let last = await look(selector, deadline);
  // Only a selector can match nothing yet; a page that does not answer is there, and busy.
  let found = !selector || last !== null;
  let changed = false;
  // Watched from the first look on.
  let changedAt = Date.now();
  let busyAt = started;
  for (;;) {
    const now = Date.now();
    const pending = underWay();
    const finished = /** @type {RequestEntry[]} */ (tabState(p).log || []).filter(e => e.ms !== null && e.type !== 'eventsource' && e.type !== 'websocket' && e.t + e.ms >= since);
    if (pending.length) busyAt = now;
    // One that came and went between two looks.
    for (const e of finished) busyAt = Math.max(busyAt, Math.min(now, e.t + /** @type {number} */ (e.ms)));
    if (found && last !== null && now - busyAt >= quiet && now - changedAt >= quiet) {
      if (!finished.length && !changed) {
        out.log(`Idle, but nothing happened: no request since the previous command began, and no change in ${place} in the ${durationText(quiet)} watched. What you are waiting for may not have started: wait <selector>, wait text or wait request waits for it`);
        return;
      }
      const did = [
        ...(finished.length ? [`${finished.length} request${finished.length === 1 ? '' : 's'} finished (${requestsText(finished)})`] : []),
        ...(changed ? [`${place} changed until ${took(changedAt - started)}`] : []),
      ];
      out.log(`Idle for ${durationText(quiet)}, after ${took(now - started)}: ${did.join(', ')}`);
      return;
    }
    if (now >= deadline) {
      if (!found && !dialogOpen(p)) throw new Error(`No element matches ${what} within ${durationText(timeout)}`);
      const changing = last === null || (changed && now - changedAt < quiet);
      const busy = [
        ...pending.slice(0, 3).map(e => `#${e.id} ${e.url} has been under way for ${took(now - e.t)}`),
        ...(pending.length > 3 ? [`${pending.length - 3} more requests are under way`] : []),
        ...(changing ? [dialogOpen(p) ? 'a dialog is open, which holds the page' : last === null ? `${place} did not answer: gone, or busy` : `${place} was still changing`] : []),
      ];
      // What helps depends on what kept it busy: a selector leaves out changes elsewhere, never a request.
      const advice = dialogOpen(p) ? 'dialog shows it, and dialog accept or dialog dismiss answers it'
        : pending.length ? 'If one never ends (a long poll), wait request <part> waits for the one that matters'
          : changing && !selector ? 'If part of the page never stops (a clock), wait idle <selector> looks for changes in one part only'
            : 'A longer time waits on: wait idle 60s';
      throw new Error(`Not idle for ${durationText(quiet)} within ${durationText(timeout)}: ${busy.join('; ') || 'requests kept coming'}. ${advice}`);
    }
    await new Promise(resolve => setTimeout(resolve, Math.min(LOOK_EVERY, Math.max(1, deadline - now))));
    const content = await look(selector, deadline);
    if (content === null || content !== last) {
      if (found) { changed = true; changedAt = Date.now(); }
      // Its arrival is a change: an answer's element can come with the answer.
      if (content !== null && !found) { found = true; changed = true; changedAt = Date.now(); }
      last = content;
    }
  }
}

module.exports = { waitForIdle, IDLE_TIME };
