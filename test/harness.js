// Real end to end: a private headless Chromium, a local site, and the REPL
// itself with its server on a temp socket. Nothing is mocked.
const { before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');
const net = require('net');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');

// The same search pw-repl run --launch makes, with PW_TEST_CHROME first.
function findChrome() {
  return process.env.PW_TEST_CHROME || require('../lib/launch').findChrome();
}

const CHROME = findChrome();
const SKIP = CHROME ? false : 'no Chromium found: set PW_TEST_CHROME or run `npx playwright install chromium`';

async function waitFor(check, label, ms = 10000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise(r => setTimeout(r, 50));
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function startChrome() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-repl-test-'));
  const proc = spawn(CHROME, [
    // /dev/shm is small in containers, and heavier pages crash the tab without this.
    '--headless=new', '--no-sandbox', '--no-first-run', '--disable-dev-shm-usage', '--remote-debugging-port=0',
    // The site's https side has a self-signed certificate (test/tls).
    '--ignore-certificate-errors',
    `--user-data-dir=${profile}`, 'about:blank',
  ], { stdio: 'ignore' });
  let exit = null;
  proc.on('error', error => { exit = error.message; });
  proc.on('exit', code => { exit = exit || `exit code ${code}`; });
  const portFile = path.join(profile, 'DevToolsActivePort');
  const port = await waitFor(() => exit || (fs.existsSync(portFile) && fs.readFileSync(portFile, 'utf8').split('\n')[0]), 'Chromium to start');
  if (exit) {
    fs.rmSync(profile, { recursive: true, force: true });
    throw new Error(`Chromium at ${CHROME} did not start (${exit}); set PW_TEST_CHROME to a working Chromium`);
  }
  return {
    cdpUrl: `http://127.0.0.1:${port}`,
    // Chromium keeps writing to its profile until it has exited.
    async stop() {
      if (exit === null) {
        proc.kill();
        await waitFor(() => exit !== null, 'Chromium to exit').catch(() => proc.kill('SIGKILL'));
      }
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
    },
  };
}

const PAGE = `<!doctype html><title>Fixture</title>
<link rel="stylesheet" href="/style.css">
<h1>Fixture</h1>
<label>Name <input id="name"></label>
<button id="go" onclick="document.querySelector('#out').textContent = 'Hello ' + document.querySelector('#name').value">Go</button>
<p id="out"></p>
<a href="/other">Other</a>
<div id="composer" contenteditable="true"><p id="typed">my private draft</p></div>
<section aria-label="Results"><div role="alert">Could not load results.</div><button id="upd" disabled>Refresh Results</button></section>
<button id="load" onclick="fetch('/api/data')">Load</button>
<input id="pw" type="password" aria-label="Password">
<span style="position: relative"><button id="under">Under</button><span style="position: absolute; inset: 0"></span></span>
<label>Color <select id="color"><option>Red</option><option>Blue</option></select></label>
<button id="alerter" onclick="document.querySelector('#out').textContent = 'answered ' + confirm('sure?')">Confirm</button>
<button id="noisy" onclick="console.log('hello-log'); console.error('bad-thing'); setTimeout(() => { throw new Error('boom-uncaught'); })">Noisy</button>
<button id="greyed" aria-disabled="true" onclick="this.textContent = 'Greyed, clicked'">Greyed</button>`;

// A form to watch and save as commands: two buttons with one text, a secret field a button shows as text,
// a one-time code, an id each component reuses in its shadow root, an option with a long label, an
// element whose place in its shadow root matches one in its host's children too, an app route and a link.
const FLOW_PAGE = `<!doctype html><title>Flow</title>
<div class="row"><span>Trowel</span> <button onclick="add('Trowel')">Add</button></div>
<div class="row"><span>Hose</span> <button onclick="add('Hose')">Add</button></div>
<label>Name <input name="who"></label>
<label>Note <textarea id="note"></textarea></label>
<label>Area <select id="area"><option>Billing</option><option>Shipping</option></select></label>
<label><input type="checkbox" id="gift"> Gift</label>
<label>Password <input type="password" id="pw"></label> <button id="show" onclick="pw.type = pw.type === 'password' ? 'text' : 'password'">Show</button>
<label>Code <input id="otp" autocomplete="one-time-code"></label>
<x-card></x-card><x-card></x-card>
<label>Plan <select id="plan"><option value="basic">Basic</option><option value="pro-yearly">Pro, billed yearly, with priority support and the extended warranty on every order</option></select></label>
<x-pair><div></div><div><i>+</i></div></x-pair>
<button id="route" onclick="history.pushState({}, '', '/flow/routed')">Route</button>
<a id="next" href="/other">Next</a>
<p id="out"></p>
<script>
const items = [];
function add(name) { items.push(name); out.textContent = items.join(','); }
customElements.define('x-card', class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: 'open' }).innerHTML = '<input id="qty">'; } });
customElements.define('x-pair', class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: 'open' }).innerHTML = '<div><i>+</i></div><div><i class="target">+</i></div><slot></slot>'; } });
document.querySelector('[name=who]').addEventListener('keydown', e => { if (e.key === 'Enter') out.textContent += '|entered:' + e.target.value; });
</script>`;

// A single-page app to watch: its routing calls the history API as vue-router does (the current URL
// replaced, then the new one pushed; or pushed, then replaced with more), a date field, and labels
// wrapping a native checkbox and a button that is a checkbox, as Radix draws one.
const APP_PAGE = `<!doctype html><title>App</title>
<input type="date" id="day" aria-label="Day">
<button id="search" onclick="history.replaceState(history.state, '', location.href); history.pushState({}, '', '/app/search')">Search</button>
<button id="filter" onclick="history.pushState({}, '', '/app/search?f=1'); history.replaceState({}, '', '/app/search?f=1&amp;page=1')">Filter</button>
<label><input type="checkbox" id="native"> <span>Native</span></label>
<label><button role="checkbox" aria-checked="false" id="four" onclick="this.setAttribute('aria-checked', this.getAttribute('aria-checked') === 'false')"></button> <span>Four</span> <span>stars</span></label>`;

// Elements a role and a piece of their name find, as watch save writes them: options with ids a framework
// made up, and named from two lines of text (aria-labelledby names nothing); checkboxes named from labels
// with a count in them; links with an image and text, and one piece the other's holds too; a name with
// quotes; a button whose name an input button's value holds too; and an element with a made-up id and no
// name.
const PICKER_PAGE = `<!doctype html><title>Picker</title>
<input role="combobox" placeholder="Where to?" oninput="log('typed')">
<div role="listbox">
  <div role="option" id="radix-vue-combobox-option-v-0-17-4" aria-labelledby="radix-vue-combobox-item-v-0-17-3" onclick="log('cancun')"><div>Cancún</div><div>Quintana Roo, Mexico</div></div>
  <div role="option" id="radix-vue-combobox-option-v-0-17-6" aria-labelledby="radix-vue-combobox-item-v-0-17-5" onclick="log('paradisus')"><div>Paradisus Cancún</div><div>Cancún, Mexico</div></div>
</div>
<label><div><button role="checkbox" onclick="log('4 stars')"></button></div><span>4 Stars</span><span>21</span></label>
<label><div><button role="checkbox" onclick="log('5 stars')"></button></div><span>5 Stars</span><span>4</span></label>
<a href="#one" onclick="log('one')"><img alt="Photo"><span>15% off</span><h3>Hotel Plaza</h3><p>From $171</p></a>
<a href="#two" onclick="log('two')"><img alt="Photo"><h3>Hotel Plaza Caribe</h3></a>
<button onclick="log('quotes')">Don't say "hi"</button>
<button onclick="log('go')">Go</button> <input type="submit" value="Go there" onclick="log('go there')">
<span id="ember1234" tabindex="0" style="display: inline-block; width: 20px; height: 20px" onclick="log('made-up')"></span>
<p id="out"></p>
<script>function log(what) { out.textContent += what + ';'; }</script>`;

// Room cards whose radios repeat their ids, as a page with that bug has them: each label's for= names the
// first card's radio, so a click on another card's label checks the first card's. Two cards share a
// heading, and one label holds a button of its own; and a checkbox with a label of its own beside it.
const CARD = (room, n) => `<section><h3>${room}</h3><div role="radiogroup">
<div><button role="radio" id="radio-BB" aria-label="Bed and Breakfast" aria-checked="false" onclick="pick(this)"></button><label for="radio-BB"><div><div>Bed and Breakfast</div><span>-$60</span></div></label></div>
<div><button role="radio" id="radio-HB" aria-label="Half Board" aria-checked="false" onclick="pick(this)"></button><label for="radio-HB"><div>Half Board</div><button aria-label="More information" onclick="log('info ${n}')">i</button></label></div>
</div></section>`;
const CARDS_PAGE = `<!doctype html><title>Rooms</title>
${CARD('Premium Room', 1)}${CARD('Premium Room', 2)}${CARD('Deluxe Room', 3)}
<input type="checkbox" id="sea" onchange="log('sea ' + this.checked)"> <label for="sea">Sea view</label>
<p id="out"></p>
<script>
function log(what) { out.textContent += what + ';'; }
function pick(radio) {
  const card = [...document.querySelectorAll('section')].indexOf(radio.closest('section')) + 1;
  for (const r of radio.closest('[role=radiogroup]').querySelectorAll('[role=radio]')) r.setAttribute('aria-checked', r === radio);
  log(radio.getAttribute('aria-label') + ' ' + card);
}
</script>`;

// Form controls for inputs: native ones, and ARIA ones as Radix draws them (a button that is a radio, with
// no type of its own), named by a label, aria-labelledby, aria-label or title, in every checked state.
const CONTROLS_PAGE = `<!doctype html><title>Controls</title>
<label>Name <input id="who" name="who" value="typed-secret"></label>
<input type="checkbox" id="news" aria-label="Newsletter" checked>
<input type="checkbox" id="partial" title="Some rooms">
<span id="plan">Meal plan</span>
<div role="radiogroup">
  <button role="radio" aria-checked="true" aria-labelledby="plan bb"></button><span id="bb">Bed and Breakfast</span>
  <button role="radio" aria-label="Half Board"></button>
  <button role="radio" aria-label="Full Board" disabled></button>
</div>
<label>Notes <textarea>written-note</textarea></label>
<label>Area <select id="area"><option>Billing-option</option></select></label>
<div role="checkbox" aria-checked="mixed" aria-disabled="true" aria-label="All rooms"></div>
<div role="switch" aria-checked="false" aria-label="Dark mode"></div>
<div role="textbox" contenteditable="true" aria-label="Notes">typed note</div>
<fieldset disabled><label>Locked <input id="locked"></label></fieldset>
<label>Code <input id="code" readonly></label>
<button>Not a field</button>
<script>partial.indeterminate = true;</script>`;

// Served over http on 127.0.0.1, and over https on localhost (secureUrl): another protocol and host.
// A WebSocket and server-sent events, for messages. The socket echoes what it is sent, as "echo <text>";
// "push:<text>" is answered with the text alone, and "binary" with three bytes. On demand, not on a
// timer, so a test sees exactly the messages it asked for. The page reconnects when its socket closes.
const SOCKET_PAGE = `<!doctype html><title>Socket</title><button id="say" onclick="ws.send('said')">Say</button>
<script>
window.events = [];
let n = 0;
function connect() {
  const ws = window.ws = new WebSocket(location.origin.replace('http', 'ws') + '/socket');
  ws.onopen = () => { events.push('open'); ws.send('hello ' + (++n)); };
  ws.onmessage = e => events.push('message:' + e.data);
  ws.onclose = e => { events.push('close:' + e.code + ':' + e.wasClean); setTimeout(connect, 100); };
}
connect();
window.listen = () => {
  const es = window.es = new EventSource('/events');
  es.onmessage = e => events.push('sse:' + e.data);
  es.addEventListener('update', e => events.push('update:' + e.data));
};
if (location.search === '?listen') listen();
</script>`;

// Unmasked frames from the server, masked ones from the browser; only short ones (under 64 KB).
function socketFrame(opcode, payload) {
  const length = payload.length;
  const head = length < 126 ? Buffer.from([0x80 | opcode, length]) : Buffer.from([0x80 | opcode, 126, length >> 8, length & 255]);
  return Buffer.concat([head, payload]);
}

/** @param {import('net').Socket} socket */
function serveSocket(req, socket) {
  const accept = crypto.createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  let pending = Buffer.alloc(0);
  socket.on('error', () => {});
  socket.on('data', data => {
    pending = Buffer.concat([pending, data]);
    for (;;) {
      if (pending.length < 2) return;
      const opcode = pending[0] & 15;
      let length = pending[1] & 127;
      let at = 2;
      if (length === 126) { if (pending.length < 4) return; length = pending.readUInt16BE(2); at = 4; }
      if (pending.length < at + 4 + length) return;
      const mask = pending.subarray(at, at + 4);
      const payload = Buffer.from(pending.subarray(at + 4, at + 4 + length).map((b, i) => b ^ mask[i % 4]));
      pending = pending.subarray(at + 4 + length);
      // A close is answered with its own code, and ends the connection.
      if (opcode === 8) { socket.end(socketFrame(8, payload)); return; }
      const text = payload.toString();
      if (text === 'binary') socket.write(socketFrame(2, Buffer.from([1, 2, 3])));
      else socket.write(socketFrame(1, Buffer.from(text.startsWith('push:') ? text.slice(5) : `echo ${text}`)));
    }
  });
}

async function startSite() {
  // Open SSE streams, each sent what /events/push?<text> asks for, until /events/end ends them.
  const streams = new Set();
  // Requests for /api/held, answered when /api/release is asked for: a test decides when they finish.
  /** @type {http.ServerResponse[]} */
  const held = [];
  /** @type {http.ServerResponse | undefined} */
  let nextPage;
  const handler = (req, res) => {
    req.originalUrl = req.url;
    req.url = new URL(req.url, 'http://fixture').pathname;
    const query = decodeURIComponent(new URL(req.originalUrl, 'http://fixture').search.slice(1));
    if (req.url === '/') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(PAGE); }
    if (req.url === '/socket-page') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(SOCKET_PAGE); }
    if (req.url === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write('data: first\n\nevent: update\ndata: second\n\n');
      streams.add(res);
      req.on('close', () => streams.delete(res));
      return;
    }
    if (req.url === '/events/push') { for (const stream of streams) stream.write(`data: ${query}\n\n`); res.writeHead(204); return res.end(); }
    if (req.url === '/events/end') { for (const stream of streams) stream.end(); res.writeHead(204); return res.end(); }
    if (req.url === '/frame') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<!doctype html><title>Frame</title><iframe srcdoc="<button>inner</button>"></iframe>'); }
    // framelog: a state set while the page parses, changed in its first frame; an iframe whose body has
    // none; and a CSP that refuses eval, as framelog's script must not need it.
    if (req.url === '/frames') {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Security-Policy': "script-src 'unsafe-inline'" });
      return res.end('<!doctype html><title>Frames</title><body><iframe srcdoc="<p>inner</p>"></iframe><script>document.body.dataset.v = "early"; requestAnimationFrame(() => { document.body.dataset.v = "drawn"; });</script>');
    }
    // Several matches: one under an overlay, one hidden, one free; and a pad that logs mouse events.
    if (req.url === '/pick') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(`<!doctype html><title>Pick</title><body style="margin:0">
<div style="position:fixed;top:0;left:0;width:300px;height:100px;z-index:5;background:#0003"></div>
<button style="position:absolute;top:20px;left:20px" onclick="log.textContent += 'under '">Pick</button>
<button style="visibility:hidden" onclick="log.textContent += 'hidden '">Pick</button>
<button id="free" style="position:absolute;top:150px;left:20px" onclick="log.textContent += 'free '">Pick</button>
<button style="position:absolute;top:40px;left:120px" onclick="log.textContent += 'covered '">Covered</button>
<button style="position:absolute;top:60px;left:200px" onclick="log.textContent += 'covered '">Covered</button>
<button style="position:absolute;top:3000px;left:20px" onclick="log.textContent += 'far-first '">Far</button>
<button style="position:absolute;top:250px;left:20px" onclick="log.textContent += 'far-second '">Far</button>
<div id="again" style="position:absolute;top:250px;left:120px"></div>
<div id="pad" style="position:absolute;top:300px;left:0;width:200px;height:200px;background:#eee"></div>
<p id="log" style="position:absolute;top:520px"></p>
<script>
for (const type of ['mousedown', 'mouseup', 'click']) pad.addEventListener(type, e => { log.textContent += type + ':' + e.button + '@' + e.clientX + ',' + e.clientY + ' '; });
// Rendered again, as a React list is, each time redraw() is called: the element chosen before is replaced.
// On demand, not on a timer: a click must hold still for two frames, which a busy machine could not fit
// between redraws on a timer.
window.redraw = () => { again.innerHTML = '<button style="visibility:hidden">Again</button><button onclick="log.textContent += \\'redrawn \\'">Again</button>'; };
redraw();
pad.addEventListener('wheel', e => { e.preventDefault(); log.textContent += 'wheel:' + e.deltaY + '@' + e.clientX + ',' + e.clientY + ' '; });
</script>`);
    }
    // Controls below the edge of a box that clips them: one a user cannot scroll (overflow: hidden, a stage
    // panned by a transform inside it), one a user can (overflow: auto, a carousel's track).
    if (req.url === '/clipped') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(`<!doctype html><title>Clipped</title><body style="margin:0">
<div id="diagram" style="position:absolute;top:0;left:0;width:300px;height:200px;overflow:hidden">
  <div style="transform:translate(-20px,-20px);height:1000px"><button id="top" style="margin-top:40px">Top</button><div style="height:460px"></div>
    <button id="node" onclick="log.textContent += 'node '">Node</button>
    <input type="checkbox" id="toggle" onclick="event.preventDefault()"></div></div>
<div id="track" style="position:absolute;top:0;left:400px;width:300px;height:200px;overflow:auto">
  <div style="height:500px"></div><button id="slide" onclick="log.textContent += 'slide '">Slide</button></div>
<p id="log" style="position:absolute;top:250px"></p>`);
    }
    // Planted slowness for profile: a load that waits on a big response, then draws for 70ms; a wheel
    // handled in script (a map's zoom) that forces a layout; a slow click. Named functions, to find by name.
    if (req.url === '/slow-map') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(`<!doctype html><title>Slow map</title><body style="margin:0">
<div id="map" style="width:400px;height:300px;background:#cde"></div><button id="heavy">Heavy</button><p id="shown">loading</p>
<script>
// Arithmetic between clock reads, so spin's own time outweighs the built-in now() in a CPU profile.
function spin(ms) { const t = performance.now(); let x = 0; while (performance.now() - t < ms) for (let i = 0; i < 2000; i++) x += i; return x; }
function drawLayers(layers) { spin(70); shown.textContent = layers.length + ' layers'; }
function measure() { map.style.width = (380 + Math.random() * 40) + 'px'; return map.offsetWidth; }
function onWheel(e) { e.preventDefault(); spin(60); measure(); }
function onHeavy() { spin(120); shown.textContent = 'heavy'; }
map.addEventListener('wheel', onWheel, { passive: false });
heavy.addEventListener('click', onHeavy);
fetch('/api/big').then(r => r.json()).then(drawLayers);
</script>`);
    }
    if (req.url === '/api/big') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(Array.from({ length: 3000 }, (_, i) => ({ id: i, name: `layer ${i}`, lat: i / 100, lng: i / 50 }))));
    }
    if (req.url === '/controls') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(CONTROLS_PAGE); }
    if (req.url === '/cards') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(CARDS_PAGE); }
    if (req.url === '/picker') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(PICKER_PAGE); }
    if (req.url === '/app') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(APP_PAGE); }
    if (req.url === '/flow') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(FLOW_PAGE); }
    // Laid out for a phone, with no panning or zoom, as a drawing app has it: a drag ends in pointerup, not
    // pointercancel, and a tap's click is not held back to see whether a double-tap follows.
    if (req.url === '/touch') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(`<!doctype html><title>Touch</title><meta name="viewport" content="width=device-width"><body style="margin:0; height:600px; touch-action:none">
<script>window.events = []; for (const t of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'click', 'dblclick', 'contextmenu']) addEventListener(t, () => { if (t !== 'pointermove' || events[events.length - 1] !== t) events.push(t); }, true);</script>`);
    }
    if (req.url === '/other') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<!doctype html><title>Other</title><h1>Other</h1>'); }
    // Loads for a moment, for wait load.
    if (req.url === '/slow-load') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<!doctype html><title>Slow</title><img src="/slow-image">'); }
    // A page that has not loaded until /next-page is asked for, which is not answered until /next-page/answer is.
    if (req.url === '/held-load') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<!doctype html><title>Held</title><img src="/api/held">'); }
    if (req.url === '/next-page') { for (const waiting of held.splice(0)) waiting.end(); nextPage = res; return; }
    if (req.url === '/next-page/answer') {
      nextPage?.writeHead(200, { 'Content-Type': 'text/html' });
      nextPage?.end('<!doctype html><title>Next</title>');
      res.writeHead(204);
      return res.end();
    }
    // A page whose HTML comes late, for goto --timeout.
    if (req.url === '/slow-page') { setTimeout(() => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<!doctype html><title>Late</title>'); }, 800); return; }
    if (req.url === '/slow-image') { setTimeout(() => { res.writeHead(404); res.end(); }, 800); return; }
    if (req.url === '/style.css') { res.writeHead(200, { 'Content-Type': 'text/css' }); return res.end('h1 { color: teal; }'); }
    if (req.url === '/download') { res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="report.bin"' }); return res.end('report'); }
    if (req.url === '/api/empty') { res.writeHead(204); return res.end(); }
    if (req.url === '/api/held') { held.push(res); return; }
    if (req.url === '/api/release') {
      for (const waiting of held.splice(0)) { waiting.writeHead(200, { 'Content-Type': 'application/json' }); waiting.end('{"held":true}'); }
      res.writeHead(204);
      return res.end();
    }
    if (req.url === '/api/slow') { setTimeout(() => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"slow":true}'); }, 1500); return; }
    if (req.url === '/api/data') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"real":true}'); }
    if (req.url === '/api/cookie') { res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 'from=backend; Path=/' }); return res.end(JSON.stringify({ cookie: req.headers.cookie || null })); }
    if (req.url === '/api/moved') { res.writeHead(302, { Location: '/api/data' }); return res.end(); }
    // No content type, as some servers send errors.
    if (req.url === '/untyped-text') { res.writeHead(404); return res.end('not found'); }
    if (req.url === '/untyped-bytes') { res.writeHead(200); return res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01])); }
    res.writeHead(404); res.end();
  };
  const server = http.createServer(handler);
  const tls = path.join(__dirname, 'tls');
  const secure = https.createServer({ key: fs.readFileSync(path.join(tls, 'key.pem')), cert: fs.readFileSync(path.join(tls, 'cert.pem')) }, handler);
  const sockets = new Set();
  for (const each of [server, secure]) {
    each.on('upgrade', (req, socket) => {
      if (req.url !== '/socket') return socket.destroy();
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
      serveSocket(req, socket);
    });
  }
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  await new Promise(r => secure.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    secureUrl: `https://localhost:${secure.address().port}`,
    stop: () => { for (const stream of streams) stream.end(); for (const socket of sockets) socket.destroy(); server.close(); secure.close(); },
  };
}

async function startRepl(cdpUrl, env = {}, args = []) {
  const socket = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pw-repl-sock-')), 'repl.sock');
  const proc = spawn(process.execPath, [path.join(ROOT, 'bin', 'pw-repl.js'), 'serve', ...args, socket], {
    env: { ...process.env, ...env, PW_CDP_URL: cdpUrl },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const repl = { socket, proc, stdout: '', exited: false, code: null };
  proc.stdout.on('data', d => { repl.stdout += d; });
  proc.stderr.on('data', d => { repl.stdout += d; });
  proc.on('exit', code => { repl.exited = true; repl.code = code; });
  await waitFor(() => repl.stdout.includes('Serving commands on') || repl.exited, 'the REPL to start');
  if (repl.exited) throw new Error(`REPL exited during startup:\n${repl.stdout}`);

  repl.request = (body, headers = { 'Content-Type': 'application/json' }) => new Promise((resolve, reject) => {
    const req = http.request({ socketPath: socket, path: '/run', method: 'POST', headers }, res => {
      let text = '';
      res.on('data', c => { text += c; });
      res.on('end', () => resolve({ code: res.statusCode, ...JSON.parse(text) }));
    });
    req.on('error', reject);
    req.end(body);
  });
  repl.run = command => repl.request(JSON.stringify({ command }));
  repl.runAs = (client, command) => repl.request(JSON.stringify({ command, client }));
  repl.type = line => proc.stdin.write(`${line}\n`);
  repl.stop = async () => {
    if (!repl.exited) {
      repl.type('quit');
      await waitFor(() => repl.exited, 'the REPL to quit').catch(() => proc.kill());
    }
    fs.rmSync(path.dirname(socket), { recursive: true, force: true });
  };
  return repl;
}

// For a describe whose tests share one Chromium, site and REPL: starts them before its tests, gives them to
// onStarted, and stops them after. Returns what its tests send commands with.
/** @param {(started: { chrome: any, site: any, repl: any }) => void} onStarted */
function sharedBrowser(onStarted) {
  let chrome, site, repl;

  before(async () => {
    chrome = await startChrome();
    site = await startSite();
    repl = await startRepl(chrome.cdpUrl);
    onStarted({ chrome, site, repl });
  });

  // Each test starts in a fresh fixture tab, so none depends on what an earlier one left behind.
  beforeEach(async () => {
    const opened = await repl.run(`tab new ${site.url}/`);
    assert.equal(opened.status, 'ok', opened.output);
  });

  // Every mode off, and every tab but the first closed, through the REPL so it sees each one go.
  // A dialog a failed test left open would hold every command after it, so it is dismissed first.
  afterEach(async () => {
    while (/^[* ]*\[\d+\]/.test((await repl.run('dialog')).output)) await repl.run('dialog dismiss');
    const off = await repl.run('modes off');
    assert.equal(off.status, 'ok', off.output);
    for (;;) {
      const tabs = (await repl.run('tab')).output.match(/^[* ] \[\d+\]/gm) || [];
      if (tabs.length <= 1) break;
      await repl.run('tab 1');
      const closed = await repl.run('tab close');
      assert.equal(closed.status, 'ok', closed.output);
    }
  });

  after(async () => {
    await repl?.stop();
    site?.stop();
    await chrome?.stop();
  });

  const ok = async command => {
    const result = await repl.run(command);
    assert.equal(result.status, 'ok', `${command}\n${result.output}`);
    return result.output;
  };
  // send --file in a process of its own, not spawnSync: the test site is served from this process, and a
  // file's goto needs it.
  const pwSend = (args, env = {}) => new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(ROOT, 'bin', 'pw-repl.js'), 'send', '-e', repl.socket, ...args], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } });
    let output = '';
    child.stdout.on('data', d => { output += d; });
    child.stderr.on('data', d => { output += d; });
    child.on('close', status => resolve({ status, output }));
  });
  const sendFile = (name, env = {}, flags = []) => pwSend(['--file', name, ...flags], env);
  return { ok, pwSend, sendFile };
}

// Stands between a REPL and its Chromium, so a test can cut the connection, keep the browser away, and
// bring it back, or another in its place, at the same address.
async function startLink(cdpUrl) {
  let port = new URL(cdpUrl).port;
  const sockets = new Set();
  const server = net.createServer(near => {
    const far = net.connect(port, '127.0.0.1');
    near.pipe(far).pipe(near);
    for (const socket of [near, far]) {
      sockets.add(socket);
      socket.on('error', () => {});
      socket.on('close', () => { sockets.delete(socket); near.destroy(); far.destroy(); });
    }
  });
  const listen = at => new Promise(resolve => server.listen(at, '127.0.0.1', resolve));
  await listen(0);
  const own = server.address().port;
  return {
    cdpUrl: `http://127.0.0.1:${own}`,
    cut: () => new Promise(resolve => { server.close(resolve); for (const socket of sockets) socket.destroy(); }),
    restore: (to = cdpUrl) => { port = new URL(to).port; return listen(own); },
  };
}

module.exports = { SKIP, waitFor, startLink, startChrome, startSite, startRepl, sharedBrowser };
