// The connection to the browser, one of our own that Playwright talks through, so that what Playwright
// tells every tab it attaches to can be left out for tabs that are the user's.
const http = require('http');
const https = require('https');
const WebSocket = require('ws');

/** @typedef {{ id?: number, method?: string, params?: any, result?: any, sessionId?: string }} Message */

// Playwright tells each tab it is in front and focused, noDefaults or not (from 1.66), which leaves no way
// to see which tab the user has in front, keeps every tab of theirs drawing, and hides from their pages
// that they were left. Not sent on, and answered as done. A session asked for by name (newCDPSession: the
// one kept per tab, which turns this on in the tabs the REPL uses, and the cdp command's) may still send it.
const LEFT_OUT = 'Emulation.setFocusEmulationEnabled';

/**
 * browserId names this launch of the browser: a new one each time it starts; null when its address does not
 * say it. whyClosed says how the connection ended, once it has.
 * @param {string} cdpUrl http(s) or ws(s)
 * @param {number} timeout
 * @returns {Promise<{ transport: import('playwright-core').ConnectOverCDPTransport, browserId: string | null, whyClosed: () => string }>}
 */
async function connectTo(cdpUrl, timeout) {
  const address = await socketUrl(cdpUrl, timeout);
  const socket = new WebSocket(address, { maxPayload: 256 * 1024 * 1024, handshakeTimeout: timeout, perMessageDeflate: false });
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  // An error after that is followed by the close, which is what Playwright acts on. It is kept, as the close
  // gives the same code (1006) for a browser that is gone and for a message too big to take.
  let lastError = '';
  let closed = '';
  socket.on('error', error => { lastError = error.message; });
  /** @type {Set<number>} */
  const attaching = new Set();
  /** @type {Set<string>} */
  const askedFor = new Set();
  /** @type {import('playwright-core').ConnectOverCDPTransport} */
  const transport = {
    send(/** @type {Message} */ message) {
      if (message.method === LEFT_OUT && message.sessionId && !askedFor.has(message.sessionId)) {
        setImmediate(() => transport.onmessage?.({ id: message.id, sessionId: message.sessionId, result: {} }));
        return;
      }
      if (message.method === 'Target.attachToTarget' && message.id !== undefined) attaching.add(message.id);
      socket.send(JSON.stringify(message));
    },
    close() { socket.close(); },
  };
  // Each message in a turn of its own, as Playwright's own connection hands them on: several at once run
  // ahead of what it does between them, and a tab can be left never answering.
  socket.on('message', data => setImmediate(() => {
    /** @type {Message} */
    const message = JSON.parse(String(data));
    if (message.id !== undefined && attaching.delete(message.id) && message.result?.sessionId) askedFor.add(message.result.sessionId);
    if (message.method === 'Target.detachedFromTarget') askedFor.delete(message.params.sessionId);
    transport.onmessage?.(message);
  }));
  // After the messages that came before it.
  socket.on('close', (code, reason) => {
    closed = [`WebSocket closed with code ${code}`, String(reason), lastError].filter(Boolean).join(': ');
    setImmediate(() => transport.onclose?.(String(reason)));
  });
  return { transport, browserId: /\/devtools\/browser\/([\w-]+)/.exec(address)?.[1] || null, whyClosed: () => closed };
}

/**
 * @param {string} cdpUrl
 * @param {number} timeout
 */
async function socketUrl(cdpUrl, timeout) {
  if (/^wss?:/.test(cdpUrl)) return cdpUrl;
  const url = new URL(cdpUrl);
  url.pathname = `${url.pathname.replace(/\/$/, '')}/json/version`;
  const { webSocketDebuggerUrl } = await getJson(url, timeout);
  if (!webSocketDebuggerUrl) throw new Error(`${url} names no webSocketDebuggerUrl`);
  return webSocketDebuggerUrl;
}

// Not fetch, which refuses some ports as unsafe for a browser, and says of any failure only "fetch failed".
/**
 * @param {URL} url
 * @param {number} timeout
 * @returns {Promise<any>}
 */
function getJson(url, timeout) {
  return new Promise((resolve, reject) => {
    const request = (url.protocol === 'https:' ? https : http).get(url, { signal: AbortSignal.timeout(timeout) }, response => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { body += chunk; });
      response.on('error', reject);
      response.on('end', () => {
        if (response.statusCode !== 200) { reject(new Error(`${url} answered ${response.statusCode}`)); return; }
        try { resolve(JSON.parse(body)); } catch { reject(new Error(`${url} did not answer with JSON`)); }
      });
    });
    request.on('error', error => reject(/** @type {any} */ (error).cause?.name === 'TimeoutError' ? new Error(`Timeout ${timeout}ms exceeded`) : error));
  });
}

module.exports = { connectTo };
