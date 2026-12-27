const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { SKIP, waitFor, sharedBrowser } = require('./harness');

// The ffmpeg record would use, if any: its tests are skipped without one, as the browser's are without Chromium.
const FFMPEG = (() => { try { return require('../lib/record').findFfmpeg('webm'); } catch { return null; } })();

describe('the REPL and a page\'s network, console, dialogs and overlays', { skip: SKIP }, () => {
  let chrome, site, repl;
  const { ok, pwSend } = sharedBrowser(started => { ({ chrome, site, repl } = started); });
  const fetchStatus = 'eval fetch("/api/data").then(r => r.status, e => String(e))';

  it('says where a REPL would connect when none is running', () => {
    const { spawnSync } = require('child_process');
    const path = require('path');
    const where = spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'pw-repl.js'), 'where', '-e', path.join(path.dirname(repl.socket), 'none.sock')], { encoding: 'utf8', env: { ...process.env, PW_CDP_URL: chrome.cdpUrl } });
    assert.match(where.stdout, /^browser: \S+ answers \(.*; run and serve connect here without --launch\)$/m);
  });

  it('sends a CDP command', async () => {
    assert.match(await ok('cdp Runtime.evaluate {"expression":"6*7","returnByValue":true}'), /"value": 42/);
    assert.match((await repl.run('cdp Browser.close {}')).output, /reserved/);
  });

  it('caps long output unless --all is given, at a line\'s end when there is one late enough', async () => {
    assert.match(await ok('eval "x".repeat(13000)'), /\[truncated; add --all to the command/);
    assert.doesNotMatch(await ok('eval --all "x".repeat(13000)'), /truncated/);
    const lines = await ok('eval Array.from({ length: 2000 }, (_, i) => "line " + i).join("\\n")');
    assert.match(lines, /\nline \d+\n\[truncated at line \d+ of 2000; add --all to the command to show all\]$/);
    assert.match(await ok('eval "short\\n" + "x".repeat(13000)'), /^short\nx+\n\[truncated; add --all/, 'a short line before a long one is cut by characters');
  });

  it('cuts a long snapshot between lines and keeps its line count', async () => {
    await ok('eval document.body.append(...Array.from({ length: 600 }, (_, i) => Object.assign(document.createElement("button"), { textContent: "generic item " + i }))); 0');
    const capped = await ok('snapshot');
    const all = await ok('snapshot --all');
    const total = all.split('\n').length - 1;
    const tail = new RegExp(`\\n\\[truncated at line (\\d+) of ${total}; add --all to the command to show all\\]\\n\\[${total} lines; snapshot --grep <text> or snapshot <eN> shows less\\]$`);
    assert.match(capped, tail);
    const shown = capped.replace(tail, '');
    assert.ok(all.startsWith(`${shown}\n`), 'the cut falls between lines');
    assert.doesNotMatch(all, /truncated/);
  });

  it('fakes a response in the browser and proves it', async () => {
    await ok('route **/api/data 503 {"detail":"down"}');
    const faked = await ok(fetchStatus);
    assert.match(faked, /Faked: #\d+ GET .*\/api\/data -> 503/);
    assert.match(faked, /^503$/m);
    assert.match(await ok('route'), /Routes on the selected tab \(1\):\n +\*\*\/api\/data +503 \{"detail":"down"\}\n\n +route <url-glob>[\s\S]*route off/);
    await ok('route off --all');
    assert.equal(await ok(fetchStatus), '200');
  });

  it('puts a notice from a tab in the answer only for a client that has the tab selected', async () => {
    await repl.runAs('notice-a', `tab new ${site.url}/?notice-a`);
    await repl.runAs('notice-b', `tab new ${site.url}/?notice-b`);
    await repl.runAs('notice-b', 'route **/api/data 500 {}');
    const later = 'eval setTimeout(() => fetch("/api/data"), 100); "later"';
    const start = repl.stdout.length;
    await repl.runAs('notice-b', later);
    const other = await repl.runAs('notice-a', 'sleep 1000');
    assert.equal(other.status, 'ok', other.output);
    await waitFor(() => /Faked: #\d+ GET \S+\/api\/data -> 500/.test(repl.stdout.slice(start)), 'the fake in the pane');
    assert.doesNotMatch(other.output, /Faked:/, 'not in the answer of a client without that tab');
    await repl.runAs('notice-b', later);
    const own = await repl.runAs('notice-b', 'sleep 1000');
    assert.match(own.output, /^Faked: #\d+ GET \S+\/api\/data -> 500$/m, 'in the answer of the client that has it selected');
    await repl.runAs('notice-b', 'eval setTimeout(() => alert("hi"), 100); "later"');
    const meanwhile = await repl.runAs('notice-a', 'sleep 1000');
    assert.doesNotMatch(meanwhile.output, /Dialog/, 'a dialog in another client\'s tab either');
    assert.match(await ok('dialog dismiss'), /Dismissed/);
  });

  it('redraws the prompt after a fake that fires between commands', async () => {
    await ok('route **/api/data 503 {}');
    await ok('eval setTimeout(() => fetch("/api/data"), 200); "scheduled"');
    const start = repl.stdout.length;
    await waitFor(() => /Faked: #\d+ GET \S+\/api\/data -> 503\n\(routes:1\) pw\[serve\]> /.test(repl.stdout.slice(start)), 'the late Faked line and a fresh prompt');
    await ok('route off --all');
  });

  it('replaces, removes one, and keeps routes per tab', async () => {
    await ok('route **/api/data 503 {}');
    assert.match(await ok('route **/api/data 504 {}'), /Replaced/);
    await ok('route **/api/other 500 {}');
    assert.match(await ok(fetchStatus), /^504$/m);
    await ok('route off **/api/data');
    assert.doesNotMatch(await ok('route'), /api\/data/);
    assert.equal(await ok(fetchStatus), '200');
    await ok(`tab new ${site.url}/`);
    assert.match(await ok('route'), /No routes on the selected tab/);
    await ok('tab close');
    await ok('tab 1');
    assert.match(await ok('route'), /api\/other/);
    assert.equal((await repl.run('route off **/api/nothing')).status, 'error');
    await ok('route off --all');
  });

  it('patches a real JSON response, delays a request, and fails one', async () => {
    const json = 'eval fetch("/api/data").then(r => r.text())';
    assert.match(await ok('route **/api/data patch {"real":false,"added":{"n":1}}'), /Routed: \*\*\/api\/data -> patch/);
    const patched = await ok(json);
    assert.match(patched, /Patched: #\d+ GET \S+\/api\/data -> 200/);
    assert.match(patched, /^\{"real":false,"added":\{"n":1\}\}$/m);
    assert.match(await ok('requests 3 /api/data'), /GET 200 patched/);
    await ok('route **/api/data patch {"real":null}');
    assert.match(await ok(json), /^\{\}$/m, 'null removes a key');
    await ok('route **/api/data delay 1s');
    assert.match(await ok('eval (async () => { const t = Date.now(); await fetch("/api/data"); return Date.now() - t >= 900; })()'), /^true$/m);
    await ok('route **/api/never delay 600s');
    assert.match(await ok('route'), /\*\*\/api\/never +delay 600s/, 'no limit on a delay');
    await ok('route **/api/data abort');
    assert.match(await ok(fetchStatus), /Failed to fetch/);
    assert.match(await ok('route'), /\*\*\/api\/data +abort/);
    await ok('route off --all');
    assert.equal(await ok(fetchStatus), '200');
  });

  it('rewrites a request to another URL, unseen by the page, and redirects one', async () => {
    assert.match(await ok(`route ${site.url}/old/** rewrite ${site.url}/api/**`), /Routed: \S+\/old\/\*\* -> rewrite \S+\/api\/\*\*/);
    const rewritten = await ok('eval fetch("/old/data").then(r => r.text())');
    assert.match(rewritten, /Rewritten: #\d+ GET \S+\/old\/data -> \S+\/api\/data/, 'the URL asked for, then the new one');
    assert.match(rewritten, /^\{"real":true\}$/m);
    assert.match(await ok('requests 3 /old/data'), /GET 200 rewritten .*\/old\/data/);
    await ok('route **/api/missing rewrite /api/data');
    assert.match(await ok('eval fetch("/api/missing").then(r => r.text())'), /^\{"real":true\}$/m, 'a URL with no host is on the request\'s');
    await ok(`route ${site.url}/go/** redirect /**`);
    const redirected = await ok(`goto ${site.url}/go/other`);
    assert.match(redirected, /Redirected: #\d+ GET \S+\/go\/other -> 302 \S+\/other/);
    assert.equal(await ok('eval location.pathname'), '/other', 'the address bar follows');
    assert.match(await ok('requests 5 /go/other'), /GET 302 redirected/);
    assert.match(await ok('route'), /\/go\/\*\* +redirect 302 \/\*\*/);
    await ok(`route off ${site.url}/old/**`);
    assert.equal(await ok('eval fetch("/old/data").then(r => r.status)'), '404', 'route off removes a route matched by its RegExp');
    assert.match((await repl.run('route **/a/** rewrite /b/**')).output, /the glob needs exactly one/);
    assert.match((await repl.run('route **/a rewrite /b/**/**')).output, /only one \*\*/);
    assert.match((await repl.run(`route ${site.url}/a/**/z rewrite /b/**`)).output, /must be too: \*\*\//);
    assert.match((await repl.run('route **/a redirect /b 200')).output, /301, 302, 303, 307 or 308/);
    await ok('route off --all');
  });

  it('rewrites to another protocol by fetching it, with the page\'s cookies', async () => {
    await ok(`goto ${site.secureUrl}/other`);
    await ok('eval document.cookie = "page=1; path=/"');
    await ok(`route ${site.secureUrl}/api/** rewrite ${site.url}/api/**`);
    const fetched = await ok('eval fetch("/api/cookie").then(r => r.text())');
    assert.match(fetched, /Rewritten: #\d+ GET https:\S+\/api\/cookie -> http:\S+\/api\/cookie/);
    assert.match(fetched, /^\{"cookie":"page=1"\}$/m, 'the page\'s cookies, though the new URL is another host');
    assert.match(await ok('eval document.cookie'), /from=backend/, 'a cookie the answer sets is kept for the page\'s site');
    // The backend's relative Location resolves against the page's URL, and that request is not routed.
    assert.match(await ok('eval fetch("/api/moved").then(r => r.url)'), new RegExp(`^${site.secureUrl}/api/data$`, 'm'));
    await ok('route off --all');
  });

  it('rejects a route body that is not JSON, unless its type is given', async () => {
    const result = await repl.run('route **/api/data 500 {nope');
    assert.equal(result.status, 'error');
    assert.match(result.output, /not valid JSON: .*; for another kind, give its type: route <url-glob> <status> --content-type=text\/plain <body>/);
    assert.match((await repl.run('route **/x 101 {}')).output, /200 to 599/, 'a status a response cannot have');
    const text = 'eval fetch("/api/data").then(async r => `${r.status} ${r.headers.get("content-type")} ${await r.text()}`)';
    await ok('route "**/api/data" 503 --content-type=text/plain down for now');
    assert.match(await ok(text), /^503 text\/plain down for now$/m, 'a quoted glob matches as if unquoted');
    await ok('route **/api/data 200 --content-type="text/html; charset=utf-8" <p>hi</p>');
    assert.match(await ok(text), /^200 text\/html; charset=utf-8 <p>hi<\/p>$/m, 'a quoted type with a parameter');
    await ok('route **/api/data 204');
    assert.match(await ok(text), /^204 null $/m, 'no body');
    await ok('route off "**/api/data"');
  });

  it('shows a fake as faked in requests as soon as it is answered', async () => {
    await ok('route **/api/instant 418 {}');
    assert.match(await ok('eval fetch("/api/instant").then(r => r.status)'), /^418$/m);
    assert.match(await ok('requests 5 /api/instant'), /GET 418 faked \d+ms/);
    await ok('route off --all');
  });

  it('says when requests and console leave older ones out', async () => {
    await ok('eval Promise.all(Array.from({ length: 4 }, (_, i) => fetch("/api/data?cut=" + i)))');
    let listed = '';
    await waitFor(async () => /cut=3/.test(listed = await ok('requests 2 cut=')), 'the requests');
    assert.match(listed, /^\(last 2 of 4 kept; requests 4 cut= shows them all\)\n\S+ --- the page loads \S+\n#\d+ /);
    assert.doesNotMatch(await ok('requests 4 cut='), /last \d+ of/, 'nothing said when all are shown');
    assert.match(listed, /^#\d+ \S+ GET \S+ \S+ fetch http\S+cut=\d$/m, 'with its kind');
    // Chrome reports a response with no body as aborted once it has come.
    await ok('eval fetch("/api/empty").then(r => r.status)');
    await waitFor(async () => /GET 204 \d+ms fetch \S+\/api\/empty$/.test(await ok('requests 1 /api/empty')), 'the 204 to show as answered');
    await ok('reload');
    await ok('eval fetch("/api/data?cut=after").then(r => r.status)');
    await waitFor(async () => /cut=after/.test(listed = await ok('requests 3 cut=')), 'the request after the reload');
    assert.match(listed, /cut=3\n\S+ --- the page loads http:\/\/\S+\/\n#\d+ .*cut=after$/, 'where the load starts, though the filter hides its request');
    await ok('eval ["a", "b", "c"].forEach(t => console.log("cut-" + t))');
    assert.match(await ok('console 1 cut-'), /^\(last 1 of 3 kept; console 3 cut- shows them all\)\n[\s\S]*cut-c$/);
  });

  it('says when the request log has dropped older ones', async () => {
    await ok('tab new about:blank');
    try {
      await ok(`goto ${site.url}/other`);
      await ok('eval Promise.all(Array.from({ length: 205 }, (_, i) => fetch("/api/data?full=" + i)))');
      assert.match(await ok('requests 1'), /^\(last 1 of 200 kept; requests 200 shows them all; older requests are no longer kept\)\n/);
      assert.match(await ok('requests 200 full=1'), /^\(older requests are no longer kept: only the last 200 of every kind are\)\n/);
    } finally {
      await ok('tab close');
    }
  });

  it('waits for a request still under way, patches an array, and says why a reload did not load', async () => {
    await ok(`tab new ${site.url}/`);
    try {
      await ok('eval fetch("/api/slow"); 0');
      await ok('info');
      assert.match(await ok('wait request /api/slow 5s'), /GET 200 \S+\/api\/slow$/, 'begun two commands ago, finished during the wait');
      await ok('route **/api/data patch [1, 2]');
      assert.match(await ok('eval fetch("/api/data").then(r => r.json()).then(j => JSON.stringify(j))'), /^Patched: #\d+ GET \S+ -> 200\n\[1,2\]$/, 'an array replaces the body');
      await ok('route off --all');
      await ok('eval document.body.insertAdjacentHTML("beforeend", "<p>4242</p>"); 0');
      assert.equal(await ok('wait text 4242'), 'Visible: 4242', 'a number that is all there is to wait for');
      await ok('network off');
      const reloaded = await repl.run('reload');
      assert.match(reloaded.output, /^Error: The page did not load: #\d+ \S+ failed: net::ERR_INTERNET_DISCONNECTED$/);
      assert.match(await ok('info'), /^  Error: Chrome's error page, for #\d+ http:\/\/\S+ failed: net::ERR_INTERNET_DISCONNECTED$/m);
      await ok('network on');
    } finally {
      await ok('modes off --mine');
      await ok('tab close');
    }
  });

  it('keeps requests, marks fakes, and hides static files by default', async () => {
    await ok('route **/api/data 500 {}');
    await ok(fetchStatus);
    await ok('route off --all');
    // The browser reports completion shortly after fetch() resolves.
    let recent = '';
    await waitFor(async () => /GET 500 faked \d+ms .*\/api\/data/.test(recent = await ok('requests 50')), 'the faked request to settle');
    assert.doesNotMatch(recent, /style\.css/);
    assert.match(await ok('requests --all 50'), /style\.css/);
    assert.match(await ok('requests 50 nothing-matches-this'), /No requests matching/);
    assert.match(await ok('requests 50 --regex /api/d.ta$'), /\/api\/data$/);
    assert.match(await ok('requests 50 --regex ^nothing'), /No requests matching \/\^nothing\//);
    assert.match(await ok('requests --filter=d.ta$'), /^\(playwright-cli's requests --filter is requests --regex <pattern> here\)\n(?:\(last 20 of \d+ kept; requests \d+ --regex d\.ta\$ shows them all\)\n)?(?:\S+ --- the page loads \S+\n)?#\d+ /);
    assert.match(await ok('requests --static'), /style\.css/, 'playwright-cli\'s --static is --all');
    assert.match(await ok('requests 50 --regex "/api/d\\w+$"'), /\/api\/data$/, 'double-quoted, its backslashes kept');
    assert.match(await ok('requests --filter "/api/d\\w+$"'), /\/api\/data$/);
    const { spawnSync } = require('child_process');
    const bin = require('path').join(__dirname, '..', 'bin', 'pw-repl.js');
    const sent = spawnSync(process.execPath, [bin, 'send', '-e', repl.socket, 'requests', '--filter=/api/d\\w+ ?$'], { encoding: 'utf8' });
    assert.match(sent.stdout, /\/api\/data$/m, 'through send, a value with a space and a backslash');
    assert.match(await ok('requests 50'), /\(\d+ hidden between these: images, fonts, stylesheets, media and extension requests; requests --all shows them\)$/);
  });

  it('waits for a streamed response until its stream ends', async () => {
    // /events sends "first" and "second" as it opens, then stays open until /events/end.
    await ok('eval window.answer = ""; fetch("/events").then(async r => { for await (const part of r.body.pipeThrough(new TextDecoderStream())) answer += part; }); 0');
    await waitFor(async () => /second/.test(await ok('eval answer')), 'the start of the answer');
    assert.match((await repl.run('wait request **/events 200')).output, /^Error: No response matching .* \(#\d+ is still pending\)$/, 'begun, with some of it shown, is not enough');
    await ok('eval fetch("/events/end"); 0');
    assert.match(await ok('wait request **/events 5s'), /^#\d+ GET 200 \S+\/events$/);
  });

  it('keeps a WebSocket\'s messages, and an SSE stream\'s, with a line for each in requests', async () => {
    await ok(`goto ${site.url}/socket-page`);
    assert.match(await ok('wait message "echo hello 1"'), /^#\d+ \S+ received echo hello 1$/);
    const socket = (await ok('requests ws://')).match(/^#(\d+) \S+ GET open - websocket ws:\S+\/socket \(1 sent, 1 received\)$/m);
    assert.ok(socket, 'the socket in requests');
    const id = socket[1];
    await ok('eval ws.send("push:{\\"a\\":1}"); ws.send("binary")');
    // The stream begins once the socket has answered: messages lists both in the order they came.
    await ok('wait message [binary');
    await ok('eval listen()');
    await ok('wait message second');
    await ok('eval fetch("/events/push?third")');
    await ok('wait message third');
    const all = await ok('messages');
    assert.match(all, new RegExp(`^#${id} \\S+ sent push:\\{"a":1\\}\\n#${id} \\S+ sent binary\\n#${id} \\S+ received \\{"a":1\\}\\n#${id} \\S+ received \\[binary, 3 bytes\\]$`, 'm'));
    assert.match(all, /^#(\d+) \S+ received first\n#\1 \S+ received \[update\] second\n#\1 \S+ received third$/m, 'the stream\'s, an event named');
    assert.match(await ok(`messages #${id}`), new RegExp(`^#${id} websocket open ws:\\S+ \\(3 sent, 3 received\\)\\n\\S+ sent hello 1\\n`));
    assert.match(await ok(`messages #${id} --all 1`), new RegExp(`^#${id} websocket open .*\\n\\(last 1 of 6 kept; messages #${id} 6 shows them all\\)\\n\\S+ received \\[binary, 3 bytes\\]$`), '--all before the filter is the option');
    assert.match(await ok(`messages --all #${id} 1`), /\(last 1 of 6 kept; .*\n\S+ received \[binary, 3 bytes\]$/, 'and first, the runner\'s');
    assert.equal(await ok('messages zz --all yy'), 'No messages containing zz --all yy', 'once the filter begins, the rest is the filter');
    assert.match(await ok('messages events 1'), /^#\d+ eventsource pending \S+\/events \(3 received\)\n\(last 1 of 3 kept; messages #\d+ 3 shows them all\)\n\S+ received third$/, 'one connection by its URL');
    assert.match(await ok('messages a":1'), /^#\d+ \S+ sent push:\{"a":1\}\n#\d+ \S+ received \{"a":1\}$/, 'a word in no URL filters');
    assert.match(await ok('requests /events'), /GET pending - eventsource \S+\/events \(3 received\)$/m);
    await ok('eval es.close()');
    await waitFor(async () => /GET 200, closed \d+ms eventsource \S+\/events \(3 received\)$/m.test(await ok('requests /events')), 'the stream closed by the page');
    assert.match((await repl.run(`body #${id}`)).output, new RegExp(`#${id} is a WebSocket: messages #${id} shows its messages`));
    assert.match((await repl.run('wait message nothing-says-this 300')).output, /No WebSocket or SSE message containing nothing-says-this within 0.3s/);
    await ok('eval ws.send("again")');
    assert.match(await ok('wait message 1s'), /^#\d+ \S+ sent again$/, 'any message, with a time');
    assert.match((await repl.run('wait message "1s" 300')).output, /No WebSocket or SSE message containing 1s within 0.3s/, 'quoted, the text');
    await ok('eval ws.send("first"); ws.send("x42")');
    assert.match(await ok('wait message 42'), /^#\d+ \S+ sent x42$/, 'a bare number is the text, not a time');
    // Over 200 across two sockets: each keeps its last 200, and all of them can be listed.
    await ok('eval const other = new WebSocket(ws.url); other.onopen = () => { for (let i = 0; i < 110; i++) { ws.send("a" + i); other.send("b" + i); } }; 1');
    // Both sockets' last echoes, in either order.
    await waitFor(async () => /^\(last 1 of 403 kept; messages 403 shows them all; older messages are no longer kept\)\n/.test(await ok('messages 1')), 'every echo');
    const listed = (await ok('messages --all 403')).split('\n');
    assert.equal(listed[0], '(older messages are no longer kept: only the last 200 per connection, and 2 MB per tab, are)');
    assert.equal(listed.length, 404);
  });

  it('closes a page\'s open WebSockets, and puts them in capture and watch', async () => {
    await ok(`goto ${site.url}/socket-page`);
    await ok('wait message "echo hello 1"');
    const first = (await ok('requests ws://')).match(/^#(\d+) .* websocket /m)[1];
    await ok('capture on');
    assert.equal(await ok('websocket close nowhere'), 'No open WebSockets whose URL contains nowhere on the selected tab');
    assert.equal(await ok(`websocket close #${first}`), 'Closed 1 open WebSocket to ' + `${site.url.replace('http', 'ws')}/socket, from the page's side (code 4000, "closed by pw-repl")`);
    await ok('wait message "echo hello 2"');
    assert.deepEqual(JSON.parse(await ok('eval JSON.stringify(events.filter(e => !e.startsWith("message")))')), ['open', 'close:4000:true', 'open'], 'the page reconnected');
    const captured = await ok('capture off');
    assert.match(captured, new RegExp(`^\\+\\S+ #${first} websocket closed\\n\\+\\S+ #(\\d+) websocket open ws:\\S+\\n\\+\\S+ #\\1 sent hello 2\\n\\+\\S+ #\\1 received echo hello 2$`, 'm'));
    assert.match((await repl.run(`websocket close #${first}`)).output, new RegExp(`#${first} is closed already; websocket close ws:\\S+ closes`));
    await ok('watch on');
    await ok('click #say');
    await ok('wait message "echo said"');
    assert.match(await ok('watch'), /click button "Say"\n.*\n +#\d+ websocket open ws:\S+\/socket: 1 sent, 1 received$/m);
    await ok('watch off');
    // Leaving the page closes its socket, with no close reported.
    await ok(`goto ${site.url}/other`);
    assert.match(await ok('requests ws://'), / closed \d+ms websocket /);
    assert.doesNotMatch(await ok('requests ws://'), / open - websocket/);
  });

  it('routes a WebSocket through to its server, sends the page a message, and drops it', async () => {
    await ok(`goto ${site.url}/socket-page`);
    await ok('wait message "echo hello 1"');
    assert.match((await repl.run('websocket send hi')).output, /No open routed WebSocket on the selected tab: websocket send reaches only sockets websocket route holds \(websocket route <url-glob>, then reload\)/);
    assert.equal(await ok('websocket route **/socket'), 'Routed: **/socket -> through to its server (it reaches the sockets the page opens from now on)');
    // The socket open already is not routed; one the page opens next is, with no reload.
    assert.match((await repl.run('websocket send hi')).output, /\(a socket open before the route is not routed: reload\)/);
    await ok(`eval const s = new WebSocket(location.origin.replace('http', 'ws') + '/socket'); s.onopen = () => s.send('late'); 'opened'`);
    await ok('wait message "echo late"');
    await waitFor(async () => /^#\d+ \S+ GET open - websocket ws:\S+\/socket \(routed through pw-repl; 1 sent, 1 received\)$/m.test(await ok('requests ws://')), 'the socket opened after the route, routed');
    assert.match(await ok('websocket route'), /^WebSocket routes on the selected tab \(1\):\n {2}\*\*\/socket {2}through to its server\n/);
    assert.match(await ok('modes'), /\(websocket-routes:1\)/);
    await ok('reload');
    await ok('wait message "echo hello 1"');
    await waitFor(async () => /^#(\d+) \S+ GET open - websocket ws:\S+\/socket \(routed through pw-repl; 1 sent, 1 received\)$/m.test(await ok('requests ws://')), 'the routed socket in requests');
    const id = (await ok('requests ws://')).match(/^#(\d+) \S+ GET open - websocket .* \(routed through pw-repl;/m)[1];
    assert.equal(await ok('websocket send {"from": "pw-repl"}'), `Sent to the page on #${id} ${site.url.replace('http', 'ws')}/socket, as if from its server`);
    assert.match(await ok(`messages #${id} 1`), /^#\d+ .*\n.*\n\S+ received \(sent by pw-repl\) \{"from": "pw-repl"\}$/);
    await ok('eval ws.send("still there")');
    await ok('wait message "echo still there"');
    assert.equal(await ok(`websocket drop #${id}`), `Dropped #${id} ${site.url.replace('http', 'ws')}/socket: the page sees an unclean close (code 1006)`);
    // The page reconnects after a close, and the route holds the new socket too.
    await ok('wait message "echo hello 2"');
    assert.deepEqual(JSON.parse(await ok('eval JSON.stringify(events)')), ['open', 'message:echo hello 1', 'message:{"from": "pw-repl"}', 'message:echo still there', 'close:1006:false', 'open', 'message:echo hello 2']);
    await waitFor(async () => new RegExp(`^#${id} \\S+ GET closed \\d+ms websocket .*\\n#\\d+ \\S+ GET open - websocket \\S+ \\(routed through pw-repl;`, 'm').test(await ok('requests ws://')), 'the old socket closed, and the new one routed');
    assert.equal(await ok('websocket close'), `Closed 1 open WebSocket, from the page's side (code 4000, "closed by pw-repl")`);
    await ok('wait message "echo hello 3"');
    assert.ok(JSON.parse(await ok('eval JSON.stringify(events)')).includes('close:4000:true'), 'websocket close reaches a routed socket');
    assert.equal(await ok('websocket route off --all'), 'Removed: **/socket\nSockets open already stay as they are; a reload gives the page its own WebSocket back.');
    assert.match(await ok('modes'), /^No modes are on/);
  });

  it('fakes a WebSocket\'s server', async () => {
    await ok(`goto ${site.url}/socket-page`);
    await ok('wait message "echo hello 1"');
    await ok('websocket route **/socket fake');
    await ok('reload');
    await waitFor(async () => /^#\d+ \S+ GET open - websocket ws:\S+\/socket \(faked by pw-repl; 1 sent, 0 received\)$/m.test(await ok('requests ws://')), 'the faked socket in requests');
    const id = (await ok('requests ws://')).match(/^#(\d+) .* \(faked by pw-repl;/m)[1];
    assert.match(await ok(`messages #${id}`), /\n\S+ sent hello 1$/, 'what the page sent, which no server answered');
    await ok('websocket send faked reply');
    assert.match(await ok(`messages #${id} 1`), /\n\S+ received \(sent by pw-repl\) faked reply$/);
    // A second route, on a page that has Playwright's stand-in, reaches its next socket without a reload.
    assert.equal(await ok('websocket route **/other fake'), 'Routed: **/other -> fake (it reaches the sockets the page opens from now on)');
    await ok(`eval window.other = new WebSocket("${site.url.replace('http', 'ws')}/other"); other.onopen = () => events.push("other open"); 1`);
    await waitFor(async () => /^#\d+ .* websocket ws:\S+\/other \(faked by pw-repl;/m.test(await ok('requests ws://')), 'the second faked socket');
    assert.match((await repl.run('websocket send faked')).output, /2 open routed WebSockets: name one by its number in requests \(#\d+, #\d+\)/);
    assert.match(await ok('websocket send other only for other'), /^Sent to the page on #\d+ ws:\S+\/other, as if from its server$/, 'a URL part, then the message');
    await ok('capture on');
    assert.match(await ok('websocket drop socket'), /^Dropped #\d+ ws:\S+\/socket: the page sees an unclean close \(code 1006\)$/);
    await waitFor(async () => JSON.parse(await ok('eval JSON.stringify(events)')).filter(e => e === 'open').length === 2, 'the page to reconnect to the fake');
    assert.deepEqual(JSON.parse(await ok('eval JSON.stringify(events)')), ['open', 'message:faked reply', 'other open', 'close:1006:false', 'open']);
    assert.match(await ok('capture off'), new RegExp(`#${id} websocket closed\\n\\+\\S+ #\\d+ websocket open ws:\\S+/socket \\(faked by pw-repl\\)\\n\\+\\S+ #\\d+ sent hello 2$`, 'm'));
    // Leaving the page ends its faked sockets.
    await ok(`goto ${site.url}/other`);
    assert.doesNotMatch(await ok('requests ws://'), / open - websocket/);
    assert.match((await repl.run('websocket drop')).output, /No open routed WebSocket on the selected tab: websocket drop reaches only sockets websocket route holds \(a socket open before the route is not routed: reload\)/);
  });

  // Not the stream that began before the REPL saw the tab: see units.test.js, "an SSE stream begun before".
  it('lists once an SSE stream of a tab a link opened', async () => {
    await ok('eval document.body.insertAdjacentHTML("beforeend", \'<a id="popup" href="/socket-page?listen" target="_blank">New tab</a>\'); "added"');
    await ok('click #popup');
    await waitFor(async () => /socket-page\?listen/.test(await ok('tab')), 'the new tab', 20000);
    await ok('tab listen');
    await waitFor(async () => / GET pending - eventsource \S+\/events/.test(await ok('requests')), 'its stream in the log', 20000);
    await ok('eval fetch("/events/push?popped")');
    await ok('wait message popped');
    const listed = await ok('requests');
    assert.equal(listed.match(/ eventsource /g).length, 1, listed);
    assert.match(listed, / GET pending - eventsource \S+\/events \(\d+ received\)$/m);
    assert.doesNotMatch(listed, /opened before the REPL connected/);
  });

  it('holds an open WebSocket\'s messages while the network is off', async () => {
    await ok(`goto ${site.url}/socket-page`);
    await ok('wait message "echo hello 1"');
    await ok('network off');
    await ok('eval ws.send("held")');
    assert.equal((await repl.run('wait message "echo held" 500')).status, 'error');
    await ok('network on');
    await ok('wait message "echo held"');
    assert.deepEqual(JSON.parse(await ok('eval JSON.stringify(events.filter(e => e.startsWith("close")))')), [], 'not closed');
  });

  it('shows the body of a request, real or faked', async () => {
    await ok(fetchStatus);
    await ok('route **/api/data 418 {"fake":1}');
    await ok(fetchStatus);
    await ok('route off --all');
    let recent = '';
    await waitFor(async () => /GET 418 faked/.test(recent = await ok('requests 50 /api/data')) && /GET 200 \d+ms fetch/.test(recent), 'the requests to settle');
    // The latest one: bodies from before an earlier navigation may be gone.
    const real = [...recent.matchAll(/#(\d+) \S+ GET 200 \d+ms fetch \S+\/api\/data/g)].pop()[1];
    const faked = /#(\d+) \S+ GET 418 faked/.exec(recent)[1];
    assert.match(await ok(`body ${real}`), /"real": true/);
    assert.match(await ok(`body #${faked}`), /"fake": 1/);
    const missing = await repl.run('body 99999');
    assert.equal(missing.status, 'error');
    assert.match(missing.output, /No request #99999/);
    assert.match(await ok('body /api/data'), /GET 418 faked[\s\S]*"fake": 1/, 'the latest whose URL contains it');
    assert.match((await repl.run('body /never-requested')).output, /No finished request on the selected tab has a URL containing \/never-requested/);
  });

  it('shows a body with no content type as text when it is text', async () => {
    await ok('eval Promise.all([fetch("/untyped-text"), fetch("/untyped-bytes")]).then(() => "fetched")');
    await waitFor(async () => { const recent = await ok('requests 50 /untyped'); return /GET 404 .*\/untyped-text/.test(recent) && /GET 200 .*\/untyped-bytes/.test(recent); }, 'the requests to settle');
    assert.match(await ok('body /untyped-text'), /404 \S+\/untyped-text \(no content type, 9 bytes\)\nnot found$/);
    assert.match(await ok('body /untyped-bytes'), /\(no content type, 6 bytes\)\n\[binary body not shown\]$/);
  });

  it('keeps console messages and uncaught errors without a capture', async () => {
    await ok('click #noisy');
    let logs = '';
    await waitFor(async () => /\[pageerror\].*boom-uncaught/.test(logs = await ok('console 50')), 'the page error');
    assert.match(logs, /\[log\] hello-log/);
    assert.match(logs, /\[error\] bad-thing/);
    await ok('eval console.log("y".repeat(10000))');
    await waitFor(async () => /y{4000}…/.test(await ok('console --all 5')), 'the long message');
    assert.equal(await ok('console 5 --all'), await ok('console --all 5'), '--all at the end too');
    assert.equal(await ok('console error --all'), await ok('console --all error'));
    assert.doesNotMatch(await ok('console --all 5'), /y{4001}/, 'long messages are clipped when stored');
    const errors = await ok('console 50 error');
    assert.doesNotMatch(errors, /hello-log/);
    assert.match(errors, /bad-thing/);
    assert.match(errors, /boom-uncaught/, 'a page error is an error');
    await ok('eval console.warn("careful-warn"); console.debug("quiet-debug"); 0');
    await waitFor(async () => /quiet-debug/.test(await ok('console 50 debug')), 'the debug message');
    const warnings = await ok('console 50 warning');
    assert.match(warnings, /\[warning\] careful-warn/);
    assert.match(warnings, /\[error\] bad-thing/, 'warning includes errors, as playwright-cli\'s does');
    assert.doesNotMatch(warnings, /hello-log/);
    const info = await ok('console 50 info');
    assert.match(info, /hello-log/);
    assert.doesNotMatch(info, /quiet-debug/, 'info leaves out debug');
    assert.match(await ok('console 50 careful'), /careful-warn/, 'anything else is a filter');
    await ok('reload');
    await ok('eval console.log("after-reload"); 0');
    await waitFor(async () => /after-reload/.test(await ok('console 3')), 'the message after the reload');
    assert.match(await ok('console 3'), /--- the page loaded \S+\n[\s\S]*\[log\] after-reload$/, 'a load between messages is marked');
    await ok('eval Promise.all(Array.from({ length: 250 }, (_, i) => fetch("/api/data?" + i))).then(() => "fetched")');
    await ok('reload');
    await ok('eval console.log("after-many"); 0');
    await waitFor(async () => /after-many/.test(await ok('console 50')), 'the message after many requests');
    assert.match(await ok('console 50'), /after-reload[\s\S]*--- the page loaded \S+\n[\s\S]*after-many$/, 'still marked after more requests than the request log keeps');
    await ok('eval history.pushState({}, "", "#cart"); console.log("after-route"); 0');
    await waitFor(async () => /after-route/.test(await ok('console 2')), 'the message after the route change');
    assert.doesNotMatch(await ok('console 2'), /after-many[\s\S]*--- the page loaded[\s\S]*after-route/, 'an app\'s own route change loads nothing');
    assert.match(await ok('console 1'), /^(?:\(last 1 of \d+ kept; console \d+ shows them all\)\n)?\S+ --- the page loaded \S+\n\S+ \[log\] after-route$/, 'from the load the first message came from');
    await ok('eval history.replaceState({}, "", location.pathname); 0');
  });

  it('captures requests and console messages together until capture off', async () => {
    assert.match(await ok('capture'), /Not capturing\.[\s\S]*capture on \[requests\|console\]/);
    await ok('capture on');
    assert.match(await ok('capture on'), /Already capturing/);
    await ok(fetchStatus);
    await ok('click #noisy');
    await new Promise(r => setTimeout(r, 300));
    assert.match(await ok('capture'), /Capturing requests and console on \S+ since [\s\S]*capture off/);
    const captured = await ok('capture off');
    assert.match(captured, /^\+\d+\.\d{3}s #\d+ GET 200 \S+\/api\/data$/m);
    assert.match(captured, /^\+\d+\.\d{3}s \[log\] hello-log$/m);
    assert.match(captured, /^\+\d+\.\d{3}s \[pageerror\] Error: boom-uncaught/m);
    assert.match(await ok('capture'), /Not capturing\. The last capture, of requests and console[\s\S]*hello-log/);
    assert.match(await ok('capture off'), /Not capturing/);
  });

  it('captures one kind for a set time', async () => {
    await ok('eval setTimeout(() => { fetch("/api/data"); console.log("timed-log"); }, 200); "scheduled"');
    const captured = await ok('capture on requests 1s');
    assert.match(captured, /Capturing requests for 1s/);
    assert.match(captured, /\/api\/data/);
    assert.doesNotMatch(captured, /timed-log/);
    assert.match(await ok('capture'), /Not capturing/, 'a timed capture stops by itself');
    assert.equal((await repl.run('capture on 0')).status, 'error');
    assert.equal((await repl.run('capture on 30')).output, 'Error: capture on\'s time is in milliseconds, 1000 or more: 30 is 30ms; 30s for seconds');
    assert.equal((await repl.run('capture on requests console')).status, 'error');
  });

  it('slows the network, and restores it', async () => {
    const timed = 'eval (async () => { const t = performance.now(); await fetch("/api/data?" + Math.random()); return Math.round(performance.now() - t); })()';
    assert.match(await ok('network'), /network slow \[<ms> \[<kbps>\]\] +slow it \(default 563ms latency/);
    assert.match(await ok('network slow 700'), /network is slow \(700ms latency, 1440 kbps down, 675 kbps up\)/);
    assert.ok(Number(await ok(timed)) >= 650, 'a request takes the latency');
    assert.match(await ok('modes'), /\(network:slow\)$/m);
    assert.match(await ok('network'), /is slow \(700ms latency[\s\S]*network on +restore it/);
    await ok('network slow');
    assert.match(await ok('network'), /is slow \(563ms latency, 1440 kbps down, 675 kbps up\)/);
    await ok('network on');
    assert.ok(Number(await ok(timed)) < 500, 'back to full speed');
    for (const bad of ['network slow fast', 'network slow 99999', 'network slow 100 0', 'network slow 1 2 3']) {
      assert.equal((await repl.run(bad)).status, 'error', bad);
    }
  });

  it('cuts the network per tab', async () => {
    assert.match(await ok('network'), /network is on\.\n\n +network off/);
    assert.equal((await repl.run('network offline')).status, 'error');
    await ok('network off');
    assert.match(await ok('network'), /network is off \(offline\)\.\n\n +network on/);
    await ok(`tab new ${site.url}/`);
    assert.equal(await ok(fetchStatus), '200', 'a new tab is not offline');
    await ok('network off');
    assert.match(await ok(fetchStatus), /Failed to fetch/, 'network off applies to the selected tab');
    await ok('network on');
    assert.equal(await ok(fetchStatus), '200');
    await ok('tab close');
    await ok('tab 1');
    assert.match(await ok(fetchStatus), /Failed to fetch/, 'the first tab is still offline');
    await ok('network on');
    assert.equal(await ok(fetchStatus), '200');
  });

  it('lists the modes on in every tab, and turns them all off', async () => {
    assert.match(await ok('modes'), /^No modes are on in any tab\.\n\n +watch on /);
    assert.match(await ok('modes off'), /No modes were on/);
    await ok('watch on');
    await ok('network off');
    await ok(`tab new ${site.url}/?modes`);
    await ok('route **/api/a 500 {}');
    await ok('route **/api/b 500 {}');
    await ok('capture on');
    const listing = await ok('modes');
    assert.match(listing, /^  \[1\] \S+\/ +\(watch network:off\)$/m);
    assert.match(listing, /^\* \[\d\] \S+\?modes +\(routes:2 capture\)$/m);
    assert.match(listing, /\)\n\n +modes off +turn them all off$/);
    const off = await ok('modes off');
    assert.match(off, /\S+\/: watch off, network on$/m);
    assert.match(off, /\?modes: capture off \(capture shows it\), 2 routes removed$/m);
    assert.match(await ok('modes'), /No modes are on/);
    assert.equal(await ok(fetchStatus), '200');
    await ok('tab close');
    await ok('tab 1');
    assert.equal(await ok(fetchStatus), '200', 'the other tab is back online');
  });

  it('ends a capture when its tab closes, and reads or stops one with no tab selected', async () => {
    await ok('tab');
    await ok('tab 0');
    await ok(`tab new ${site.url}/?captured`);
    await ok('capture on');
    const closed = await ok('tab close');
    assert.match(closed, /The captured tab closed, which ended the capture/);
    assert.match(closed, /no tab is selected now/);
    assert.match(await ok('modes'), /^No modes are on in any tab\./, 'the capture is not left on');
    assert.match(await ok('capture'), /^Not capturing\. The last capture/);
    assert.match(await ok('capture off'), /Not capturing/);
    const refused = await repl.run('capture on');
    assert.equal(refused.status, 'error');
    assert.match(refused.output, /No tab is selected/);
    await ok('tab');
    await ok('tab 1');
  });

  it('answers a dialog with dialog, ahead of the commands waiting on it', async () => {
    assert.equal(await ok('dialog'), 'No dialog is open.');
    const start = repl.stdout.length;
    const click = repl.run('click #alerter');
    await waitFor(() => /Dialog \[confirm\]: sure\?/.test(repl.stdout.slice(start)), 'the dialog');
    const waiting = repl.run('text #out');
    assert.match(await ok('dialog'), /^\[\d+\] \S+: confirm "sure\?"\n\n +dialog accept \[text\]/);
    assert.match(await ok('dialog accept'), /^Accepted: \[\d+\] \S+: confirm "sure\?"$/);
    assert.equal((await click).status, 'ok');
    const read = await waiting;
    assert.equal(read.status, 'ok');
    assert.equal(read.output, 'answered true', 'the command queued behind the dialog ran once it was answered');
    assert.equal(await ok('dialog'), 'No dialog is open.');
    assert.equal((await repl.run('dialog dismiss')).status, 'error');
    // cdp cannot answer one, and says so ahead of the command the dialog holds up.
    const start2 = repl.stdout.length;
    let clicked = false;
    const click2 = repl.run('click #alerter').then(result => { clicked = true; return result; });
    await waitFor(() => /Dialog \[confirm\]: sure\?/.test(repl.stdout.slice(start2)), 'the dialog');
    const refused = await repl.run('cdp Page.handleJavaScriptDialog {"accept": true}');
    assert.equal(refused.status, 'error');
    assert.match(refused.output, /cdp cannot answer a dialog[^\n]*; dialog accept or dialog dismiss answers it/);
    assert.equal(clicked, false, 'refused while the click still waits on the dialog');
    await ok('dialog dismiss');
    assert.equal((await click2).status, 'ok');
    // accept alone keeps a prompt's default, as OK in the browser does.
    const start3 = repl.stdout.length;
    await ok('eval setTimeout(() => { document.querySelector("#out").textContent = prompt("Name?", "Ada"); })');
    await waitFor(() => /Dialog \[prompt\]: Name\?/.test(repl.stdout.slice(start3)), 'the prompt');
    await ok('dialog accept');
    assert.equal(await ok('text #out'), 'Ada');
    // Text given is the answer as given: empty, spaces at its ends and inside, typed or through send.
    const answer = async accept => {
      const at = repl.stdout.length;
      await ok('eval setTimeout(() => { window.answer = prompt("Name?", "Ada"); })');
      await waitFor(() => /Dialog \[prompt\]: Name\?/.test(repl.stdout.slice(at)), 'the prompt');
      await accept();
      return JSON.parse(await ok('eval JSON.stringify(window.answer)'));
    };
    for (const [line, text] of [['dialog accept ""', ''], ['dialog accept "  "', '  '], ['dialog accept a  b ', 'a  b'], ['dialog-accept " x "', ' x ']]) {
      assert.equal(await answer(() => ok(line)), text, line);
    }
    assert.equal(await answer(() => pwSend(['dialog', 'accept', ''])), '', 'an empty text through send');
    assert.equal(await answer(() => pwSend(['dialog', 'accept', ' x '])), ' x ', 'spaces at its ends through send');
  });

  it('highlights elements as playwright-cli does, as a mode that modes off and a new page end', async () => {
    const drawn = 'eval !!document.querySelector("x-pw-glass")?.shadowRoot || document.querySelectorAll("x-pw-glass").length';
    assert.match(await ok('highlight'), /^Nothing is highlighted in the selected tab\./);
    assert.equal(await ok('highlight #go --style="outline: 3px solid blue"'), 'Highlighted #go; highlight --hide #go hides it');
    assert.notEqual(await ok(drawn), 'false', 'drawn over the page');
    assert.match(await ok('highlight button'), /^Highlighted button \(all \d+ matches\);/);
    assert.match(await ok('highlight'), /^#go {2}--style="outline: 3px solid blue"\nbutton\n/);
    assert.match(await ok('modes'), /\(highlight:2\)/);
    // The page is used through it as before.
    await ok('fill #name Ada');
    await ok('click #go');
    assert.equal(await ok('text #out'), 'Hello Ada');
    assert.equal(await ok('highlight --hide #go'), 'Hid the highlight on #go');
    assert.match((await repl.run('highlight --hide #go')).output, /#go is not highlighted/);
    assert.match((await repl.run('highlight #nothing-here')).output, /No element matches #nothing-here; nothing was highlighted/);
    assert.match((await repl.run('highlight #go --style')).output, /^Error: Usage: highlight/);
    assert.match(await ok('modes off'), /1 highlight hidden/);
    assert.match(await ok('highlight'), /^Nothing is highlighted/);
    await ok('highlight #go');
    assert.equal(await ok('highlight off'), 'Hid 1 highlight');
    // A new document drops them.
    await ok('highlight #go');
    await ok('reload');
    assert.match(await ok('highlight'), /^Nothing is highlighted/);
  });

  it('draws highlights without their labels unless they are on, under a strict CSP, as a mode of the tab', async () => {
    // Black, with a button at the top left: Playwright's label is a light box just below it.
    const server = require('http').createServer((req, res) => {
      if (req.url === '/s.css') { res.writeHead(200, { 'Content-Type': 'text/css' }); return res.end('html,body{margin:0;height:100%;background:#000}button{position:absolute;left:20px;top:20px;width:80px;height:30px}'); }
      res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Security-Policy': "default-src 'self'; style-src 'self'" });
      res.end('<!doctype html><link rel=stylesheet href=/s.css><button id=pay>Pay</button>');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { PNG } = require('playwright-core/lib/utilsBundle');
    // Light pixels below the button, where the label is drawn.
    const label = async () => {
      const file = /Saved: (\S+)/.exec(await ok('screenshot'))[1];
      const image = PNG.sync.read(fs.readFileSync(file));
      fs.unlinkSync(file);
      let light = 0;
      for (let y = 55; y < 120; y++) for (let x = 0; x < 300; x++) if (image.data[(y * image.width + x) * 4] > 150) light += 1;
      return light;
    };
    try {
      await ok(`goto http://127.0.0.1:${server.address().port}/`);
      await ok('highlight #pay');
      assert.equal(await label(), 0, 'no label by default');
      assert.equal(await ok('highlight --labels on'), 'Labels on in the selected tab: each highlight is labelled with its locator; highlight --labels off hides them');
      assert.ok(await label() > 100, 'the label is drawn once they are on');
      assert.match(await ok('highlight'), /^#pay\nLabels are on\./);
      assert.match(await ok('modes'), /\(highlight:1 labels\)/);
      assert.equal(await ok('highlight --labels off'), 'Labels off in the selected tab');
      assert.equal(await label(), 0, 'hidden again');
      await ok('highlight --labels on');
      assert.match(await ok('modes off'), /1 highlight hidden, labels off/);
      // Playwright made its overlay again, with this highlight.
      await ok('highlight #pay');
      assert.equal(await label(), 0, 'modes off puts the default back');
      // With a selector, for the whole tab.
      assert.equal(await ok('highlight #pay --labels on'), 'Labels on in the selected tab: each highlight is labelled with its locator; highlight --labels off hides them\nHighlighted #pay; highlight --hide #pay hides it');
      assert.ok(await label() > 100, 'labelled with a selector');
      await ok('highlight --labels off');
      // A snapshot ref's locator finds nothing in the page's code: it is drawn with one that does.
      await ok('highlight off');
      const ref = /button "Pay" \[ref=((?:f\d+)?e\d+)\]/.exec(await ok('snapshot'))[1];
      await ok(`highlight ${ref} --labels on`);
      assert.ok(await label() > 100, 'a ref\'s highlight is labelled');
      assert.match(await ok('highlight'), /^aria-ref=\S+ {2}as getByRole\('button', \{ name: 'Pay' \}\)\n/);
      assert.equal(await ok(`highlight --hide ${ref}`), `Hid the highlight on ${ref}`);
      assert.match(await ok('highlight'), /^Nothing is highlighted/);
      await ok('highlight --labels off');
      for (const bad of ['highlight --labels', 'highlight --labels maybe', 'highlight --hide #pay --labels on', 'highlight off --labels on']) {
        assert.match((await repl.run(bad)).output, /^Error: Usage: highlight/, bad);
      }
    } finally {
      await ok('highlight off');
      await ok(`goto ${site.url}/`);
      server.close();
    }
  });

  it('points the cursor at the part of an element in view, and scrolls only to one out of view', async () => {
    const drawn = 'eval (c => new DOMMatrix(getComputedStyle(c.arrow).transform).e + "," + new DOMMatrix(getComputedStyle(c.arrow).transform).f)(document[Symbol.for("pw-repl-overlay")].cursor)';
    // Cut off by the right edge, as a bug would have it; and one far below.
    await ok('goto data:text/html,<body style="margin:0"><button id=cut style="position:absolute;left:calc(100vw - 40px);top:50px;width:120px;height:30px">Cut</button><button id=far style="position:absolute;left:10px;top:3000px">Far</button>');
    try {
      await ok('cursor on #cut');
      assert.equal(await ok('eval scrollX + "," + scrollY'), '0,0', 'not scrolled into view');
      const [x, y] = (await ok(drawn)).split(',').map(Number);
      const left = Number(await ok('eval innerWidth - 40'));
      assert.ok(x > left && x < left + 40 && y === 65, `on the part in view (${x},${y})`);
      await ok('cursor on #far');
      assert.ok(Number(await ok('eval scrollY')) > 0, 'scrolled to one out of view');
    } finally {
      await ok('cursor off');
      await ok(`goto ${site.url}/`);
    }
  });

  it('shows a toast over the page as a mode of the tab, replaced by the next, and gone with toast off', async () => {
    const shown = 'eval (o => o?.toast ? o.host.isConnected + " " + o.toast.textContent + " " + getComputedStyle(o.toast).opacity : "none")(document[Symbol.for("pw-repl-overlay")])';
    assert.equal(await ok('toast'), 'No toast is up in the selected tab; toast <text> shows one');
    assert.equal(await ok('toast Filing a ticket for a damaged package'), 'Showing the toast until toast off. Read time: 2.1s (7 words; 300ms a word, at least 1.5s), which a video recording (record on) waits out before the next toast, toast off or record off.');
    assert.equal(await ok(shown), 'true Filing a ticket for a damaged package 1', 'faded in by the time it returns');
    assert.match(await ok('modes'), /\(toast\)/);
    assert.match(await ok('toast'), /^A toast is up in the selected tab: "Filing a ticket for a damaged package"; toast off hides it$/);
    // Out of sight of selectors, the snapshot and text, and the page is used through it as before.
    assert.doesNotMatch(await ok('snapshot'), /Filing a ticket/);
    assert.doesNotMatch(await ok('text body'), /Filing a ticket/);
    await ok('fill #name Ada');
    await ok('click #go');
    assert.equal(await ok('text #out'), 'Hello Ada');
    assert.match(await ok('toast "Two words" --position=top --size=30 --opacity=.5 --read-time=4s'), /Read time: 4s \(--read-time\)/);
    assert.match(await ok('toast "Two words" --position=top --size=30 --opacity=.5 --read-time=25s'), /Read time: 25s \(--read-time\), .* While recording, that one can wait up to 25s: send it with -t 35\.$/);
    assert.match(await ok('toast "Two words" --position=top --size=30 --opacity=.5 --read-time=4s'), /or record off\.$/, 'no warning at 4s');
    assert.equal(await ok(shown), 'true Two words 0.5', 'the new one, replacing the old');
    assert.equal(await ok('eval document[Symbol.for("pw-repl-overlay")].toast.parentNode.childElementCount'), '1', 'one at a time');
    // A new page draws it again.
    await ok('click text=Other');
    await ok('wait load');
    await waitFor(async () => (await ok(shown)).startsWith('true Two words'), 'the toast on the new page');
    assert.match(await ok('modes off'), /toast off/);
    assert.equal(await ok(shown), 'none');
    assert.equal(await ok('count pw-repl-overlay'), '0 element(s)', 'gone with its last layer');
    // One with a duration goes by itself.
    assert.equal(await ok('toast Soon gone --duration=300ms'), 'Showing the toast for 0.3s');
    await waitFor(async () => (await ok(shown)) === 'none', 'the toast to go by itself');
    assert.equal(await ok('toast off'), 'No toast was up in the selected tab');
    for (const [bad, said] of [['toast --position=left x', /--position is top, center or bottom/], ['toast x --duration=soon', /--duration is a time/], ['toast x --size=2', /--size is the text's size in pixels/], ['toast x --duration=1s --read-time=2s', /do not go together/], ['toast --size=20', /^Error: Usage: toast <text>/]]) {
      const result = await repl.run(bad);
      assert.equal(result.status, 'error', bad);
      assert.match(result.output, said, bad);
    }
  });

  it('keeps a title on the tab across page loads, puts it back when the page sets its own, and lets it go with title off', async () => {
    const kept = '"[1] Django: New York", kept by the REPL; title off puts back the page\'s own';
    assert.equal(await ok('title'), '"Fixture"; title <text> sets one the REPL keeps');
    // Runs of spaces read back as one: compared as read back, it is not put back forever.
    assert.equal(await ok('title "[1] Django:  New York"'), 'The tab\'s title is "[1] Django: New York", kept across page loads and put back when the page sets its own; title off lets it go');
    assert.equal(await ok('title'), kept);
    assert.match(await ok('modes'), /\(title\)/);
    // A single-page app setting its own on a route change: ours is put back, and the page's is the one off restores.
    await ok('eval document.title = "Route B"');
    assert.equal(await ok('eval document.title'), '[1] Django: New York');
    await ok('eval document.querySelector("title").textContent = "Route C"');
    assert.equal(await ok('eval document.title'), '[1] Django: New York');
    assert.equal(await ok('title off'), 'The page\'s own title is back: "Route C"');
    assert.equal(await ok('title off'), 'The REPL was not keeping a title in the selected tab');
    // Kept across page loads.
    await ok('title "[1] Django:  New York"');
    await ok('reload');
    await waitFor(async () => (await ok('title')) === kept, 'the title after a reload');
    await ok('click text=Other');
    await ok('wait load');
    await waitFor(async () => (await ok('title')) === kept, 'the title on a new page');
    // A page that fights for its title is let have it, until its next page load.
    await ok('eval new MutationObserver(() => { if (document.title !== "Mine") document.title = "Mine"; }).observe(document.head, { subtree: true, childList: true, characterData: true }); document.title = "Mine"');
    assert.equal(await ok('title'), 'Keeping the title "[1] Django: New York", but the page shows "Mine": the page set its own more than 20 times in a second, so the REPL stopped putting it back until the next page load; title <text> sets it again, title off lets it go');
    await ok('reload');
    await waitFor(async () => (await ok('title')) === kept, 'the title after the page that fought reloads');
    assert.match(await ok('modes off'), /title off/);
    assert.equal(await ok('eval document.title'), 'Other');
    // A document with no title gets none back.
    await ok('eval document.querySelector("title").remove()');
    await ok('title Untitled');
    assert.equal(await ok('eval document.querySelectorAll("title").length'), '1');
    assert.equal(await ok('title off'), 'The page\'s own title is back: ""');
    assert.equal(await ok('eval document.querySelectorAll("title").length'), '0');
  });

  it('keeps a toast up for its read time while the tab records', { skip: FFMPEG ? false : 'no ffmpeg found: npx playwright-core install ffmpeg' }, async () => {
    const dir = fs.mkdtempSync(require('path').join(require('os').tmpdir(), 'pw-repl-toast-'));
    try {
      await ok(`record on ${dir}/clip.webm --steps --lead=0 --tail=0 --pause=0`);
      await ok('toast One --read-time=500ms');
      assert.match(await ok('toast Two --read-time=500ms'), /^Waited \d\.\ds for the toast's read time \(the tab is recording\)\n/);
      assert.match(await ok('toast off'), /^Waited \d\.\ds for the toast's read time/);
      await ok('toast Three --read-time=500ms');
      assert.match(await ok('record off'), /^Waited \d\.\ds for the toast's read time[\s\S]*Saved: /);
      // On the video's own clock: a busy machine only makes these longer.
      const steps = fs.readFileSync(`${dir}/clip.steps.txt`, 'utf8').split('\n').filter(l => / toast/.test(l)).map(l => [Number(l.split(' ')[0]), Number(l.split(' ')[1]), l.replace(/^(\S+ ){6}/, '')]);
      assert.deepEqual(steps.map(([, , command]) => command), ['toast One --read-time=500ms', 'toast Two --read-time=500ms', 'toast off', 'toast Three --read-time=500ms']);
      assert.ok(steps[1][1] - steps[0][1] >= 0.45, `the second waited for the first: ${steps[0][1]}s to ${steps[1][1]}s`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('draws a cursor that goes where the REPL acts and shows its clicks, as a mode of the tab', async () => {
    const drawn = 'eval (o => o?.cursor ? o.host.isConnected + " " + new DOMMatrix(getComputedStyle(o.cursor.arrow).transform).e + "," + new DOMMatrix(getComputedStyle(o.cursor.arrow).transform).f : "none")(document[Symbol.for("pw-repl-overlay")])';
    assert.equal(await ok('cursor'), 'The cursor is off in the selected tab; cursor on shows it');
    await ok('mouse move 30 40');
    assert.match(await ok('cursor on'), /^The cursor is on, at 30, 40: /, 'where the mouse is');
    assert.equal(await ok(drawn), 'true 30,40');
    assert.match(await ok('modes'), /\(cursor\)/);
    // Out of sight of selectors, the snapshot and text, and the page is used through it as before.
    assert.doesNotMatch(await ok('snapshot'), /pw-repl-overlay|svg/);
    await ok('fill #name Ada');
    // Its rings counted as they are added: they fade, so looking for one afterwards would race it.
    await ok('eval window.rings = 0; new MutationObserver(ms => { for (const m of ms) window.rings += m.addedNodes.length; }).observe(document[Symbol.for("pw-repl-overlay")].cursor.root, { childList: true })');
    await ok('click #go');
    assert.equal(await ok('text #out'), 'Hello Ada');
    const centre = await ok('eval (r => Math.round(r.x + r.width / 2) + "," + Math.round(r.y + r.height / 2))(document.querySelector("#go").getBoundingClientRect())');
    assert.equal(await ok(drawn), `true ${centre}`, 'at the centre of what it clicked, where Playwright clicks');
    assert.equal(await ok('eval rings'), '1');
    await ok('dblclick #go');
    assert.equal(await ok('eval rings'), '3', 'one for each click');
    await ok('hover #name');
    assert.equal(await ok('eval rings'), '3', 'a hover is no click');
    await ok('mouse move 5 6');
    assert.equal(await ok(drawn), 'true 5,6');
    assert.match(await ok('cursor'), /^The cursor is on in the selected tab, at 5, 6;/);
    // The glide's wait for the element is the command's, not one more before it (a real 5s timeout).
    assert.match((await repl.run('fill #missing x')).output, /^Error: No element matches #missing \(waited 5s\)/);
    // A select's list, drawn over the page (a native one is not in recordings), and gone afterwards.
    await ok('eval document.body.insertAdjacentHTML("beforeend", "<select id=pick><option>One</option><option value=2>Two</option></select>")');
    await ok('eval window.rows = []; new MutationObserver(ms => { for (const m of ms) for (const n of m.addedNodes) if (n.childElementCount) rows.push([...n.children].map(c => c.textContent).join(",")); }).observe(document[Symbol.for("pw-repl-overlay")].cursor.root, { childList: true })');
    await ok('select #pick 2');
    assert.equal(await ok('eval document.querySelector("#pick").value'), '2');
    assert.equal(await ok('eval rows.join("|")'), 'One,Two');
    assert.equal(await ok('eval [...document[Symbol.for("pw-repl-overlay")].cursor.root.children].filter(c => c.tagName === "DIV" && c.childElementCount).length'), '0', 'the list is gone (a click\'s ring may still be fading)');
    await ok('eval document.querySelector("#pick").remove()');
    // A new page draws it again where it was.
    await ok('click text=Other');
    await ok('wait load');
    await waitFor(async () => /^true /.test(await ok(drawn)), 'the cursor on the new page');
    assert.match(await ok('modes off'), /cursor off/);
    assert.equal(await ok(drawn), 'none');
    assert.equal(await ok('count pw-repl-overlay'), '0 element(s)');
    // It fades in on an element asked for, as a video's first.
    await ok('goto ' + site.url + '/');
    assert.match(await ok('cursor on #go'), /^The cursor is on, at \d+, \d+: /);
    const at = await ok('eval (r => Math.round(r.x + r.width / 2) + "," + Math.round(r.y + r.height / 2))(document.querySelector("#go").getBoundingClientRect())');
    assert.equal(await ok(drawn), `true ${at}`);
    // On already: asked for a place, it glides there, and the page gets no mouse events.
    assert.match(await ok('cursor on'), /^The cursor is already on in the selected tab, at \d+, \d+; /);
    await ok('eval window.moves = 0; addEventListener("mousemove", () => moves++)');
    assert.equal(await ok('cursor on 50 60'), 'The cursor moved to 50, 60');
    await waitFor(async () => await ok(drawn) === 'true 50,60', 'the cursor at its new place');
    assert.equal(await ok('eval moves'), '0');
    assert.equal(await ok('cursor off'), 'The cursor is off');
    await ok('cursor on');
    assert.equal(await ok('cursor off'), 'The cursor is off');
    assert.equal(await ok('cursor off'), 'The cursor was not on in the selected tab');
    assert.match((await repl.run('cursor sideways')).output, /^Error: Usage: cursor \[on \[<selector> \| <x> <y>\] \| off\]/);
  });

  it('draws the cursor and a toast above a modal dialog opened since, with no open popover for the page to find', async () => {
    const { PNG } = require('playwright-core/lib/utilsBundle');
    // The dialog fills the page in one color: any other pixel is drawn above it.
    const above = async () => {
      const file = /^Saved: (.+)$/m.exec(await ok('screenshot'))[1];
      const { data } = PNG.sync.read(fs.readFileSync(file));
      fs.rmSync(file);
      let count = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i] !== 0 || data[i + 1] !== 255 || data[i + 2] !== 0) count += 1;
      return count;
    };
    await ok('eval document.body.insertAdjacentHTML("beforeend", `<dialog style="position: fixed; inset: 0; width: 100vw; height: 100vh; max-width: none; max-height: none; margin: 0; padding: 0; border: none; outline: none; background: rgb(0, 255, 0)"></dialog>`)');
    for (const [on, again, off] of [['cursor on', 'mouse move 100 100', 'cursor off'], ['toast Saved', 'toast Closed', 'toast off']]) {
      await ok(on);
      await ok('eval document.querySelector("dialog").showModal()');
      // Sanity check: the dialog, opened after it, covers it.
      assert.equal(await above(), 0, `${on}, then the dialog`);
      await ok(again);
      assert.notEqual(await above(), 0, `${again}, above the dialog`);
      assert.equal(await ok('eval document.querySelectorAll(":popover-open").length'), '0', on);
      await ok('eval document.querySelector("dialog").close()');
      await ok(off);
    }
  });

  it('marks which of several open dialogs it answers', async () => {
    const confirmSoon = 'eval setTimeout(() => { document.querySelector("#out").textContent = "answered " + confirm("sure?"); })';
    await ok(confirmSoon);
    await ok(`tab new ${site.url}/?second`);
    const start = repl.stdout.length;
    await ok(confirmSoon);
    await waitFor(() => /Dialog \[confirm\]/.test(repl.stdout.slice(start)), 'the second dialog');
    assert.match(await ok('dialog'), /^ {2}\[\d+\] \S+\/: confirm "sure\?"\n\* \[\d+\] \S+\?second: confirm "sure\?"\n/);
    assert.match(await ok('dialog dismiss'), /^Dismissed: \[\d+\] \S+\?second:/, 'the selected tab\'s');
    assert.match(await ok('dialog'), /^\[\d+\] \S+\/: confirm/, 'one left, unmarked');
    await ok('dialog accept');
  });

  it('forgets a dialog answered in the browser', async () => {
    // Answered as the user at the browser would, on a connection of its own: one that saw it open.
    const targets = await (await fetch(`${chrome.cdpUrl}/json`)).json();
    const target = targets.find(t => t.type === 'page' && t.url === `${site.url}/`);
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    const replies = new Map();
    socket.onmessage = event => { const { id } = JSON.parse(event.data); replies.get(id)?.(); };
    const send = (id, method, params = {}) => new Promise(resolve => { replies.set(id, resolve); socket.send(JSON.stringify({ id, method, params })); });
    try {
      await send(1, 'Page.enable');
      const start = repl.stdout.length;
      await ok('eval setTimeout(() => { document.querySelector("#out").textContent = "answered " + confirm("sure?"); })');
      await waitFor(() => /Dialog \[confirm\]: sure\?/.test(repl.stdout.slice(start)), 'the dialog');
      assert.match(await ok('dialog'), /confirm "sure\?"/);
      await send(2, 'Page.handleJavaScriptDialog', { accept: false });
      await waitFor(async () => (await ok('dialog')) === 'No dialog is open.', 'the dialog to be gone');
      assert.equal(await ok('text #out'), 'answered false');
    } finally {
      socket.close();
    }
  });

  it('answers a dialog with playwright-cli\'s dialog-accept and dialog-dismiss, ahead of the queue too', async () => {
    for (const [command, answer] of [['dialog-accept', 'true'], ['dialog-dismiss', 'false']]) {
      const start = repl.stdout.length;
      const click = repl.run('click #alerter');
      await waitFor(() => /Dialog \[confirm\]: sure\?/.test(repl.stdout.slice(start)), 'the dialog');
      assert.match(await ok(command), /Accepted|Dismissed/);
      assert.equal((await click).status, 'ok');
      assert.equal(await ok('text #out'), `answered ${answer}`);
    }
  });

  it('reports unknown commands as errors', async () => {
    const result = await repl.run('nosuch');
    assert.equal(result.status, 'error');
    assert.match(result.output, /Unknown command: nosuch/);
  });

  it('prints completion markers for tagged prompt commands only', async () => {
    const id = `t${Date.now()}`;
    repl.type(`@${id} info`);
    await waitFor(() => repl.stdout.includes(`[[pw-done:${id}:ok]]`), 'the completion marker');
    repl.type(`@${id}x nosuch`);
    await waitFor(() => repl.stdout.includes(`[[pw-done:${id}x:error]]`), 'the error marker');
    const start = repl.stdout.length;
    repl.type('info');
    await waitFor(() => /Title: Fixture/.test(repl.stdout.slice(start)), 'the untagged command');
    await new Promise(r => setTimeout(r, 200));
    assert.doesNotMatch(repl.stdout.slice(start), /pw-done/, 'an untagged command prints no marker');
  });

  it('shows the modes on in the selected tab before the prompt', async () => {
    const endsWith = async (prompt, what) => {
      const start = repl.stdout.length;
      await ok('info');
      await waitFor(() => repl.stdout.slice(start).endsWith(`\n${prompt}`), what);
    };
    await ok('watch on');
    await ok('network off');
    await ok('route **/api/x 500 {}');
    await endsWith('(watch network:off routes:1) pw[serve]> ', 'the modes before the prompt');
    await ok(`tab new ${site.url}/`);
    await endsWith('pw[serve]> ', 'no modes in a new tab');
    await ok('tab close');
    await ok('tab 1');
    await endsWith('(watch network:off routes:1) pw[serve]> ', 'the modes again');
    await ok('modes off');
    await endsWith('pw[serve]> ', 'no modes once they are off');
  });

  describe('server safety', () => {
    it('creates an owner-only socket', () => {
      assert.equal(fs.statSync(repl.socket).mode & 0o777, 0o600);
    });

    it('refuses requests from web pages', async () => {
      const result = await repl.request('{"command":"info"}', { 'Content-Type': 'application/json', Origin: 'https://example.com' });
      assert.equal(result.code, 403);
    });

    it('refuses bodies that are not JSON', async () => {
      assert.equal((await repl.request('{"command":"info"}', { 'Content-Type': 'text/plain' })).code, 415);
      assert.equal((await repl.request('nope')).code, 400);
      assert.equal((await repl.run('info\ninfo')).code, 400);
    });

    it('keeps quit at the prompt', async () => {
      const result = await repl.run('quit');
      assert.equal(result.status, 'error');
      assert.equal(repl.exited, false);
    });
  });
});
