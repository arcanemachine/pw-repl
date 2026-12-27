const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { SKIP, waitFor, sharedBrowser } = require('./harness');

describe('the REPL acting on a page, for one client or several', { skip: SKIP }, () => {
  let chrome, site, repl;
  const { ok, pwSend } = sharedBrowser(started => { ({ chrome, site, repl } = started); });
  const fetchStatus = 'eval fetch("/api/data").then(r => r.status, e => String(e))';

  it('takes send\'s options after the command, not as the end of it', async () => {
    await ok(`tab new ${site.url}/`);
    const after = await pwSend(['eval', 'location.pathname', '-t', '30s']);
    assert.equal(after.status, 0, after.output);
    assert.equal(after.output, '/\n');
    const kept = await pwSend(['--', 'eval', 'location.pathname', '-t', '30s']);
    assert.equal(kept.status, 1);
    assert.match(kept.output, /SyntaxError/, 'after --, the command\'s own');
  });

  it('cancels a command whose sender gave up, and drops one still queued', async () => {
    const start = repl.stdout.length;
    const hung = pwSend(['-t', '3s', 'eval', 'new Promise(() => {})']);
    await waitFor(() => repl.stdout.slice(start).includes('new Promise(() => {})'), 'the hung eval running');
    const queued = await pwSend(['-t', '1000', 'eval', 'window.droppedRan = 1']);
    assert.equal(queued.status, 2, queued.output);
    const gaveUp = await hung;
    assert.equal(gaveUp.status, 2);
    assert.match(gaveUp.output, /^completion not confirmed: send gave up after 3s \(send -t <time> waits longer\)\. If the command had begun, it may still act on the page \(an eval runs on until it ends or the tab reloads\): check the page before running it again$/m);
    await waitFor(() => /new Promise\(\(\) => \{\}\): cancelled, its sender gave up; it may still be acting on the page/.test(repl.stdout.slice(start)), 'the cancel in the pane');
    assert.match(repl.stdout.slice(start), /window\.droppedRan = 1: dropped, its sender gave up before it ran/);
    const after = await repl.run('eval String(window.droppedRan)');
    assert.match(after.output, /^Note: an earlier eval's JavaScript, begun \S+ ago, is still running in this tab: the REPL stopped waiting for it[^\n]*reload stops it\.\nundefined$/, 'the queue moved on, the dropped one never ran, and the cancelled one still runs');
  });

  it('waits as -t says over a command\'s own time', async () => {
    const short = await pwSend(['-t', '1s', 'sleep', '3s']);
    assert.equal(short.status, 2, short.output);
    assert.match(short.output, /send gave up after 1s/);
  });

  it('lists the files a client wrote that are still there when it closes', async () => {
    await repl.runAs('files-a', `tab new ${site.url}/?files-a`);
    await repl.runAs('files-b', `tab new ${site.url}/?files-b`);
    const shot = /^Saved: (\S+)$/m.exec((await repl.runAs('files-a', 'screenshot')).output)[1];
    const other = /^Saved: (\S+)$/m.exec((await repl.runAs('files-b', 'screenshot')).output)[1];
    fs.rmSync(other);
    const closed = (await repl.runAs('files-a', 'close')).output;
    assert.match(closed, new RegExp(`^Files you wrote that are still there; remove what is no longer needed:\n  ${shot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\(\\d+ KB\\)$`, 'm'));
    assert.equal(closed.match(/\.png/g).length, 1, 'only its own');
    fs.rmSync(shot);
    assert.doesNotMatch((await repl.runAs('files-a', 'close')).output, /Files you wrote/, 'nothing once it is gone');
  });

  it('says a pw-repl subcommand sent as a command is run at the shell', async () => {
    const where = await repl.run('where');
    assert.equal(where.status, 'error');
    assert.equal(where.output, 'Error: where is a pw-repl subcommand, run at the shell: pw-repl where');
    assert.equal((await repl.run('stop -e /tmp/x.sock')).output, 'Error: stop is a pw-repl subcommand, run at the shell: pw-repl stop ...');
  });

  it('says when an action scrolled a box a user cannot scroll', async () => {
    await ok(`tab new ${site.url}/clipped`);
    const note = /\nNote: to reach it, Playwright scrolled <div#diagram> by 0, \d+, though it has overflow: hidden, which a user cannot scroll; the page may not expect it, and its view stays shifted \(help click --all\)\.$/;
    assert.match(await ok('click #node'), new RegExp(`^Clicked: #node${note.source}`));
    assert.equal(await ok('eval log.textContent'), 'node ');
    assert.equal(await ok('click #node'), 'Clicked: #node', 'once in view, nothing scrolls');
    assert.equal(await ok('click #top'), 'Clicked: #top', 'scrolled back to 0, 0, as the page keeps it, unshifted');
    assert.equal(await ok('click #slide'), 'Clicked: #slide', 'a box a user can scroll is not named');
    await ok('eval diagram.scrollTop = 0');
    const failed = await repl.run('check #toggle');
    assert.equal(failed.status, 'error', failed.output);
    assert.match(failed.output, note, 'named when the action fails after scrolling too');
  });

  it('clicks the first match that can be clicked, and says which, or why none can', async () => {
    await ok(`tab new ${site.url}/pick`);
    try {
      const log = 'eval log.textContent';
      assert.equal(await ok('click text=Pick'), 'Clicked: text=Pick (match 3 of 3; the ones before it are hidden or covered)');
      assert.equal(await ok(log), 'free ');
      assert.match(await ok('hover text=Pick'), /^Hovered: text=Pick \(match 3 of 3;/);
      assert.equal(await ok('click #free'), 'Clicked: #free', 'a single match as before');
      const none = await repl.run('dblclick text=Covered');
      assert.equal(none.status, 'error');
      assert.equal(none.unconfirmed, undefined, 'nothing was done');
      assert.match(none.output, /^Error: None of the 2 matches for text=Covered could be acted on after 5s, so nothing was done:\n  <button> Covered: covered by <div>\n  <button> Covered: covered by <div>\n/);
      assert.equal(await ok(log), 'free free ');
      assert.equal(await ok('click text=Far'), 'Clicked: text=Far (the first of 2 matches: <button> Far)', 'the first in page order, out of view or not, named');
      assert.equal(await ok(log), 'free free far-first ');
      await ok('eval scrollTo(0, 0)');
      for (let i = 0; i < 5; i += 1) {
        await ok('eval redraw()');
        assert.match(await ok('click text=Again'), /^Clicked: text=Again \(match 2 of 2;/, 'chosen again when rendered again');
      }
      assert.equal(await ok(log), 'free free far-first redrawn redrawn redrawn redrawn redrawn ');
    } finally {
      await ok('tab close');
    }
  });

  it('clicks at a point, with a button and a held press', async () => {
    await ok(`tab new ${site.url}/pick`);
    try {
      await ok('eval window.held = []; addEventListener("mousedown", e => held.push(e.timeStamp)); addEventListener("mouseup", e => held.push(e.timeStamp))');
      assert.equal(await ok('mouse click 50 350'), 'Clicked the left button at 50, 350');
      assert.equal(await ok('mouse click 60 340 right'), 'Clicked the right button at 60, 340');
      await ok('eval held.length = 0');
      assert.equal(await ok('mouse click 50 350 --delay=300'), 'Clicked the left button at 50, 350');
      assert.equal(await ok('eval log.textContent.trim()'), 'mousedown:0@50,350 mouseup:0@50,350 click:0@50,350 mousedown:2@60,340 mouseup:2@60,340 mousedown:0@50,350 mouseup:0@50,350 click:0@50,350');
      // Measured by the page's own event times, not the command's.
      assert.equal(await ok('eval held[1] - held[0] >= 290'), 'true');
      assert.match((await repl.run('mouse click 50')).output, /Usage: mouse click <x> <y>/);
      assert.match((await repl.run('mouse click 50 350 sideways')).output, /Usage: mouse click <x> <y> \[left\|right\|middle\]/);
      assert.match((await repl.run('mouse click 50 350 --delay=soon')).output, /Usage: mouse click .*--delay=<ms>/);
      assert.match(await ok('help mouse'), /^mouse <action> \.\.\.[\s\S]*click <x> <y> \[button\][\s\S]*wheel <dx> <dy>/);
      assert.match((await repl.run('mouseclick 50 350')).output, /^Error: mouseclick is now mouse click: help mouse$/m, 'renamed, and says where it went');
      assert.match((await repl.run('help mousedblclick')).output, /mousedblclick is now mouse dblclick: help mouse/);
      assert.match(await ok('mousemove 50 350'), /Moved the mouse to 50, 350/, 'playwright-cli\'s name runs mouse move');
      assert.match((await repl.run('mouse fly')).output, /Usage: mouse move\|click\|dblclick\|down\|up\|wheel/);
    } finally {
      await ok('tab close');
    }
  });

  it('says a page\'s own error, without Playwright\'s method or stack', async () => {
    assert.equal((await repl.run('eval ((')).output, 'Error: SyntaxError: Unexpected end of input');
    assert.equal((await repl.run('eval nope.x')).output, 'Error: ReferenceError: nope is not defined');
    assert.equal((await repl.run('cdp Nope.method {}')).output, "Error: Protocol error (Nope.method): 'Nope.method' wasn't found");
  });

  it('evaluates a file of JavaScript, over many lines, from the sender\'s folder', async () => {
    const os = require('os');
    const path = require('path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-repl-eval '));
    try {
      fs.writeFileSync(path.join(dir, 'check.js'), '// what the page says\nconst h = document.title; // its title\n[h,\n  "two\\nlines"].join("|")\n');
      fs.writeFileSync(path.join(dir, 'fn.js'), '(el) =>\n  // the field id\n  el.id\n');
      const { spawnSync } = require('child_process');
      const send = (...args) => spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'pw-repl.js'), 'send', '-e', repl.socket, ...args], { encoding: 'utf8', cwd: dir });
      const relative = send('eval', '--file=check.js');
      assert.equal(relative.status, 0, relative.stdout + relative.stderr);
      assert.equal(relative.stdout, 'Fixture|two\nlines\n', 'a relative path from the sender\'s folder, which has a space in it');
      const ref = /textbox "Name" \[ref=(e\d+)\]/.exec(await ok('snapshot'))[1];
      const onRef = send('eval', '--file', 'fn.js', ref);
      assert.equal(onRef.status, 0, onRef.stderr);
      assert.equal(onRef.stdout, 'name\n');
      const onSelector = send('eval', '--file=fn.js', 'label:has-text("Name") input');
      assert.equal(onSelector.status, 0, onSelector.stderr);
      assert.equal(onSelector.stdout, 'name\n', 'a selector, spaces and all, as well as a ref');
      fs.writeFileSync(path.join(dir, 'take.txt'), 'eval --file=check.js\n');
      const file = spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'pw-repl.js'), 'send', '-e', repl.socket, '--file', 'take.txt'], { encoding: 'utf8', cwd: dir });
      assert.equal(file.status, 0, file.stdout + file.stderr);
      assert.match(file.stdout, /^Fixture\|two$/m, 'a send file\'s line too');
      assert.match((await repl.run(`eval --file=${path.join(dir, 'check.js')}`)).output, /eval --file: cannot read .*pw-repl-eval \(ENOENT\); quote a path with spaces$/m, 'unquoted, the path stops at its space');
      assert.match((await repl.run(`eval --file="${path.join(dir, 'gone.js')}"`)).output, /eval --file: cannot read .*gone\.js \(ENOENT\)/);
      const timed = send('eval', '--timeout=30s', '--file=check.js');
      assert.equal(timed.stdout, 'Fixture|two\nlines\n', 'a --timeout before --file, the file still the sender\'s');
      for (const order of [['--timeout=30s', '--all', '--file=check.js'], ['--all', '--file=check.js', '--timeout=30s'], ['--file', 'check.js', '--all']]) {
        const any = send('eval', ...order);
        assert.equal(any.stdout, 'Fixture|two\nlines\n', `options in any order: ${order.join(' ')}`);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('gives an eval the time --timeout says, and says how to give it more', async () => {
    assert.equal(await ok('eval --timeout=3s new Promise(r => setTimeout(() => r("done"), 100))'), 'done');
    const short = await repl.run('eval --timeout=300 new Promise(r => window.finish = r)');
    assert.equal(short.status, 'error');
    assert.match(short.output, /^Error: Page evaluation timed out after 300ms\. The JavaScript may still be running in the page, and an eval run meanwhile mixes with it: reload stops it\. eval --timeout=<time> waits longer/);
    await ok('eval finish()');
    assert.match((await repl.run('eval --timeout=soon 1')).output, /Usage: eval --timeout=<time> <JavaScript>/);
    assert.doesNotMatch(await ok('eval --timeout=3s --all "x".repeat(13000)'), /truncated/, '--all after --timeout is an option, not JavaScript');
    const late = await repl.run(`eval "'abc' + ''" --timeout=5s --all`);
    assert.match(late.output, /SyntaxError[\s\S]*\n\(--timeout after the JavaScript is read as JavaScript: eval's options go before it\)$/m, 'an option after it, said when the page cannot read it');
    assert.equal(await ok('eval let all = 3; 1 - --all + 0'), '-1', 'JavaScript that reads as an option, and runs, gets no hint');
  });

  it('says an eval it stopped waiting for is still running, until it ends or the tab reloads', async () => {
    await repl.run('eval --timeout=300 new Promise(r => window.finish = r)');
    const next = await repl.run('eval finish(); 1 + 1');
    assert.match(next.output, /^Note: an earlier eval's JavaScript, begun \S+ ago, is still running in this tab[^\n]*\n2$/);
    assert.equal(await ok('eval 1 + 1'), '2', 'it ended');
    await repl.run('eval --timeout=300 await new Promise(r => window.finish = r); 1');
    assert.match((await repl.run('eval 1 + 1')).output, /^Note: an earlier eval's JavaScript/, 'statements with await, run as the console runs them');
    await ok('reload');
    assert.equal(await ok('eval 1 + 1'), '2', 'the reload stopped it');
  });

  it('reads what a page copied, granting the tab the clipboard only while it reads', async () => {
    await ok(`eval document.body.innerHTML = '<button id="copy" onclick="navigator.clipboard.writeText(\\'copied-\\' + location.port)">Copy</button>'; 0`);
    const state = 'eval navigator.permissions.query({ name: "clipboard-read" }).then(s => s.state)';
    const before = await ok(state);
    await ok('click #copy');
    const port = new URL(site.url).port;
    assert.equal(await ok('clipboard'), `copied-${port}`);
    assert.equal(await ok(state), before, 'the grant taken back');
    assert.match((await repl.run('clipboard --mine')).output, /Usage: clipboard \[--shared-clipboard\]/);
    await ok('goto about:blank');
    assert.match((await repl.run('clipboard')).output, /The selected tab \(about:blank\) is not a secure page/);
  });

  it('drags one element onto another, HTML5 or by pointer events', async () => {
    await ok(`eval document.body.innerHTML = '<p draggable="true" id="item">Item 1</p><div id="bin" style="height:80px">Done list</div><div id="knob" style="width:40px;height:40px;background:red"></div><div id="rail" style="height:40px"></div><p id="log"></p>'`);
    await ok('eval bin.ondragover = e => e.preventDefault(); bin.ondrop = e => { e.preventDefault(); log.textContent += "drop "; }; item.ondragstart = e => { e.dataTransfer.setData("text/plain", "x"); log.textContent += "dragstart "; }');
    await ok('eval knob.onpointerdown = () => { log.textContent += "down "; }; rail.onpointerup = () => { log.textContent += "up-on-rail "; }');
    const sent = await pwSend(['drag', 'text=Item 1', 'text=Done list']);
    assert.equal(sent.status, 0, sent.output);
    assert.equal(sent.output, 'Dragged text=Item 1 to text=Done list\n', 'send keeps each selector with spaces whole');
    assert.equal(await ok('drag #knob #rail'), 'Dragged #knob to #rail');
    assert.equal(await ok('eval log.textContent'), 'dragstart drop down up-on-rail ');
    assert.match((await repl.run('drag #knob')).output, /Usage: drag <from> <to>/);
    assert.match((await repl.run('drag #knob #rail #bin')).output, /Usage: drag <from> <to>/);
    // A target from an old snapshot: it never comes.
    const missing = await repl.run('drag #knob e99999');
    assert.equal(missing.status, 'error');
    assert.match(missing.output, /e99999 is a snapshot ref; if the page changed since that snapshot, take a new one\./);
    assert.equal(await ok('eval log.textContent'), 'dragstart drop down up-on-rail down ', 'pressed, then released when the target never came');
    // Between points, for what has no element to drag by: pressed at the first, moved in steps, released at the second.
    await ok('eval log.textContent = ""; document.onpointerdown = e => { log.textContent += `down@${e.clientX},${e.clientY} `; }; document.onpointermove = e => { if (e.buttons) log.textContent += "m"; }; document.onpointerup = e => { log.textContent += ` up@${e.clientX},${e.clientY}`; }');
    assert.equal(await ok('drag 300 50 360 90'), 'Dragged from 300, 50 to 360, 90');
    assert.equal(await ok('eval log.textContent'), 'down@300,50 mmmmmmmmmm up@360,90');
    assert.match((await repl.run('drag 300 -5 360 90')).output, /^Error: 300, -5 is outside the viewport \(\d+x\d+\); nothing was dragged\./m);
    assert.match(await ok('drag 300 50 360 -20'), /^Dragged from 300, 50 to 360, -20 \(outside the viewport, \d+x\d+\)$/, 'it may end outside');
    assert.match((await repl.run('drag 300 50 360')).output, /Usage: drag <from> <to>/, 'three numbers are not points');
    await ok('eval document.onpointerdown = document.onpointermove = document.onpointerup = null');
  });

  it('clicks three times at once, selecting a field\'s text, on an element or at a point', async () => {
    await ok('fill #name Ada Lovelace');
    const selected = 'eval (f => `${f.selectionStart}-${f.selectionEnd}`)(document.querySelector("#name"))';
    const sent = await pwSend(['click', '#name', '--click-count=3']);
    assert.equal(sent.status, 0, sent.output);
    assert.equal(sent.output, 'Clicked: #name, 3 times\n');
    assert.equal(await ok(selected), '0-12', 'all of it, not the word a double-click selects');
    await ok('eval document.querySelector("#name").setSelectionRange(0, 0)');
    const at = JSON.parse(await ok('eval JSON.stringify((r => [Math.round(r.x + 5), Math.round(r.y + r.height / 2)])(document.querySelector("#name").getBoundingClientRect()))'));
    assert.equal(await ok(`mouse click ${at[0]} ${at[1]} --click-count=3`), `Clicked the left button at ${at[0]}, ${at[1]} 3 times`);
    assert.equal(await ok(selected), '0-12');
    assert.match((await repl.run('click #name --click-count=4')).output, /--click-count is 1, 2 or 3, once/);
    assert.match((await repl.run('mouse click 5 5 --click-count=0')).output, /--click-count is 1, 2 or 3, once/);
    assert.match((await repl.run('dblclick #name --click-count=3')).output, /dblclick is a click count of 2; for another count, click --click-count=<n>/);
  });

  it('points click, dblclick and hover given a point at the mouse commands', async () => {
    const said = async (/** @type {string} */ line) => (await repl.run(line)).output;
    assert.match(await said('click 510 146.6'), /click takes a selector, not a point; for a point in the viewport: mouse click 510 146\.6 \(help mouse\)/);
    assert.match(await said('click 510 146.6 right'), /mouse click 510 146\.6 right \(help mouse\)/);
    assert.match(await said('click 510 146.6 --button=right'), /mouse click 510 146\.6 right \(help mouse\)/);
    assert.match(await said('click 510,146.6'), /mouse click 510 146\.6 \(help mouse\)/);
    assert.match(await said('dblclick -4 20'), /dblclick takes a selector, not a point; for a point in the viewport: mouse dblclick -4 20 /);
    assert.match(await said('hover 10 20'), /hover takes a selector, not a point; for a point in the viewport: mouse move 10 20 /);
    assert.match(await said('click 510 146.6 --click-count=2'), /mouse click 510 146\.6 --click-count=2 \(help mouse\)/);
    assert.doesNotMatch(await said('hover 10 20 right'), /not a point/);
    assert.doesNotMatch(await said('click 1 2 3'), /not a point/);
    // A selector that only has numbers in it is still a selector.
    await ok('eval document.body.insertAdjacentHTML("beforeend", "<button>510 146.6</button>")');
    assert.equal(await ok('click "text=510 146.6"'), 'Clicked: text=510 146.6');
  });

  it('logs an expression on each frame, keeping each change, from framelog on or from a reload\'s first frame', async () => {
    await ok(`goto ${site.url}/frames`);
    const values = (/** @type {string} */ text) => [...text.matchAll(/^\s*\+\d+ms\s+frame\s+\d+\s+(.*)$/gm)].map(m => m[1]);
    // Rows come as the page draws: read until there are as many as wanted, not for a time.
    const rowsOf = async (/** @type {number} */ count) => {
      for (let tries = 0; tries < 100; tries += 1) {
        const text = await ok('framelog');
        if (values(text).length >= count) return text;
        await new Promise(r => setTimeout(r, 30));
      }
      return ok('framelog');
    };
    assert.match(await ok('framelog on document.body?.dataset.v'), /^Framelog on for 10s; frame 1: "drawn"$/m);
    assert.match((await repl.run('framelog on 1')).output, /already on in this tab/);
    assert.match(await ok('modes'), /\(framelog\)/);
    // One frame of "flash", then back: the kind of change no command after it could see.
    await ok('eval requestAnimationFrame(() => { document.body.dataset.v = "flash"; requestAnimationFrame(() => { document.body.dataset.v = "drawn"; }); })');
    const text = await rowsOf(3);
    assert.deepEqual(values(text), ['"drawn"', '"flash"', '"drawn"'], 'one row per change, in order; the iframe\'s body adds none');
    const frames = [...text.matchAll(/frame\s+(\d+)/g)].map(m => Number(m[1]));
    assert.equal(frames[2], frames[1] + 1, 'the flash lasted one frame');
    assert.match(await ok('framelog off'), /^Framelog off; 3 rows \(ms from framelog on\)/);
    assert.match(await ok('framelog'), /No framelog in the selected tab/);

    // From the first frame of a reload, before the page's own first frame changed it; a CSP without eval does not stop it.
    assert.match(await ok('framelog on --reload document.body?.dataset.v'), /^Framelog on for 10s, from the reloaded page's first frame/m);
    const loaded = values(await rowsOf(2));
    assert.deepEqual(loaded.filter(v => v !== 'undefined').slice(0, 2), ['"early"', '"drawn"'], loaded.join(' '));
    await ok('framelog off');

    // What it cannot read is said at on, not left to log nothing.
    assert.match((await repl.run('framelog on await 1')).output, /framelog takes one JavaScript expression.*SyntaxError/);
    assert.match(await ok('framelog on --max=300 [undefined, NaN, document.body, () => 1]'), /frame 1: \[undefined,NaN,<body>,function\]$/m);
    for (let tries = 0; tries < 100 && !/stopped/.test(await ok('framelog')); tries += 1) await new Promise(r => setTimeout(r, 30));
    assert.match(await ok('framelog'), /^Framelog stopped, as its --max of 300ms ran out; 1 row/m);
    assert.doesNotMatch(await ok('modes'), /framelog/, 'a stopped log is no longer a mode');
    await ok('framelog off');
    assert.match(await ok('framelog on Promise.resolve(1)'), /frame 1: threw a promise: framelog reads each frame without waiting/);
    await ok('framelog off');

    // Across a page load to another origin: a page line, times that go on from the same start, and the new page read too.
    await ok(`goto ${site.url}/frames`);
    await ok('framelog on location.protocol');
    await ok(`goto ${site.secureUrl}/frames`);
    const across = await rowsOf(2);
    assert.match(across, new RegExp(`page: ${site.secureUrl}/frames\\n\\s*\\+\\d+ms\\s+frame 1\\s+"https:"`), across);
    const times = [...across.matchAll(/\+(\d+)ms/g)].map(m => Number(m[1]));
    assert.ok(times[1] >= times[0], `times go on: ${times}`);
    // modes off stops it too.
    assert.match(await ok('modes off'), /framelog off \(2 rows dropped\)/);
    assert.match(await ok('framelog'), /No framelog in the selected tab/);
  });

  it('double-clicks at a point, where two clicks make no dblclick', async () => {
    await ok(`tab new ${site.url}/pick`);
    try {
      await ok('eval window.dbl = []; addEventListener("dblclick", e => dbl.push(`${e.button}@${e.clientX},${e.clientY}`))');
      await ok('mouse click 50 350');
      await ok('mouse click 50 350');
      assert.equal(await ok('eval dbl.length'), '0');
      assert.equal(await ok('mouse dblclick 50 350'), 'Double-clicked the left button at 50, 350');
      assert.equal(await ok('eval dbl.join()'), '0@50,350');
      assert.match((await repl.run('mouse dblclick 50')).output, /Usage: mouse dblclick <x> <y>/);
      assert.match((await repl.run('mouse dblclick 50 350 sideways')).output, /Usage: mouse dblclick <x> <y> \[left\|right\|middle\]/);
    } finally {
      await ok('tab close');
    }
  });

  it('moves the mouse, presses its buttons and turns its wheel at a point', async () => {
    await ok(`tab new ${site.url}/pick`);
    try {
      assert.equal(await ok('mouse move 50 350'), 'Moved the mouse to 50, 350');
      assert.equal(await ok('mouse down'), 'Pressed the left button');
      assert.equal(await ok('mouse up'), 'Released the left button');
      assert.equal(await ok('mouse wheel 0 -120'), 'Turned the wheel by 0, -120');
      await ok('mouse down right');
      await ok('mouse up right');
      assert.equal(await ok('eval log.textContent.trim()'), 'mousedown:0@50,350 mouseup:0@50,350 click:0@50,350 wheel:-120@50,350 mousedown:2@50,350 mouseup:2@50,350');
      assert.match((await repl.run('mouse move 50')).output, /Usage: mouse move <x> <y>/);
      assert.match((await repl.run('mouse down sideways')).output, /Usage: mouse down \[left\|right\|middle\]/);
      assert.match((await repl.run('mouse wheel a b')).output, /Usage: mouse wheel <dx> <dy>/);
      await ok('eval log.textContent = ""');
      assert.equal(await ok('mouse down --button=right'), 'Pressed the right button');
      assert.equal(await ok('mouse up --button right'), 'Released the right button');
      const sent = await pwSend(['mouse', 'click', '60', '340', '--button', 'right']);
      assert.equal(sent.output, 'Clicked the right button at 60, 340\n', 'as click takes it, over send too');
      assert.match((await repl.run('mouse click 60 340 right --button=left')).output, /the button goes once, as a word or as --button, not both/);
      assert.match((await repl.run('mouse click 60 340 --buton right')).output, /Usage: mouse click .*; --buton is not one of its options/);
      assert.match((await repl.run('mouse dblclick 60 340 --count=2')).output, /Usage: mouse dblclick .*; --count is not one of its options/);
      assert.equal(await ok('eval log.textContent.trim()'), 'mousedown:2@50,350 mouseup:2@50,350 mousedown:2@60,340 mouseup:2@60,340', 'nothing sent for a refused line');
      // Outside the viewport nothing gets a press: refused, not reported done. A move or a release goes there.
      const size = await ok('eval `${innerWidth}x${innerHeight}`');
      const off = await repl.run('mouse click 60 -40');
      assert.equal(off.status, 'error');
      assert.match(off.output, new RegExp(`^Error: 60, -40 is outside the viewport \\(${size}\\); nothing was clicked\\. A point is in CSS pixels`));
      assert.match(off.output, /scroll what you want into view \(eval document\.querySelector\(<selector>\)\.scrollIntoView\(\), or mouse wheel\)/, 'and says how to scroll');
      assert.match((await repl.run('mouse dblclick 99999 10')).output, /99999, 10 is outside the viewport .*nothing was clicked/);
      assert.equal(await ok('mouse move 60 -40'), `Moved the mouse to 60, -40 (outside the viewport, ${size})`);
      assert.match((await repl.run('mouse down')).output, new RegExp(`^Error: The mouse is at 60, -40, outside the viewport \\(${size}\\); nothing was pressed\\. mouse move to a point inside it first, or scroll what you want into view`));
      assert.match((await repl.run('mouse wheel 0 100')).output, /The mouse is at 60, -40, .*nothing was scrolled/);
      assert.equal(await ok('mouse up'), `Released the left button (outside the viewport, ${size})`, 'never refused: a drag may end out there');
      await ok('mouse move 50 350');
    } finally {
      await ok('tab close');
    }
  });

  it('takes the selector as the first word, quoted if it has spaces, and the value as the rest', async () => {
    const value = 'eval document.querySelector("#name").value';
    await ok('fill #name Ada Lovelace');
    assert.equal(await ok(value), 'Ada Lovelace');
    await ok('fill "label:has-text(\'Name\') input" "Grace Hopper"');
    assert.equal(await ok(value), 'Grace Hopper');
    await ok('fill #name ""');
    assert.equal(await ok(value), '""');
    const missing = await repl.run('fill #name');
    assert.equal(missing.status, 'error');
    assert.match(missing.output, /Usage: fill <selector> <value> \[--submit\], e\.g\. fill #name Ada Lovelace/);
    await ok('press #name Enter');
    const { spawnSync } = require('child_process');
    const path = require('path');
    const sent = spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'pw-repl.js'), 'send', '-e', repl.socket, 'fill', "label:has-text('Name') input", 'Katherine Johnson'], { encoding: 'utf8' });
    assert.equal(sent.status, 0, sent.stderr);
    assert.equal(await ok(value), 'Katherine Johnson', 'send keeps a word with spaces whole');
    const evaluated = spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'pw-repl.js'), 'send', '-e', repl.socket, 'eval', 'document.querySelector("#name").value + " " + \'x y\'.length'], { encoding: 'utf8' });
    assert.equal(evaluated.stdout.trim(), 'Katherine Johnson 3', 'eval gets its words as they are');
        const typed = spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'pw-repl.js'), 'send', '-e', repl.socket, 'type', '#name', ' Jr'], { encoding: 'utf8' });
    assert.equal(typed.status, 0, typed.stderr);
    assert.equal(await ok(value), 'Katherine Johnson Jr', 'type adds to the end, leading space and all');
    const cleared = spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'pw-repl.js'), 'send', '-e', repl.socket, 'fill', '#name', ''], { encoding: 'utf8' });
    assert.equal(cleared.status, 0, cleared.stdout + cleared.stderr);
    assert.equal(await ok(value), '""', 'an empty word through send clears the field');
  });

  it('fills newlines and tabs through send, and a backslash as it was typed', async () => {
    await ok('eval document.body.append(Object.assign(document.createElement("textarea"), { id: "lines" }))');
    const value = 'eval JSON.stringify(document.querySelector("#lines").value)';
    const controls = await pwSend(['fill', '#lines', 'a\nb\tc\rd "e"']);
    assert.equal(controls.status, 0, controls.output);
    assert.equal(await ok(value), '"a\\nb\\tc\\nd \\"e\\""', 'the textarea makes its \\r a \\n');
    const backslash = await pwSend(['fill', '#lines', 'a\\nb']);
    assert.equal(backslash.status, 0, backslash.output);
    assert.equal(await ok(value), '"a\\\\nb"');
    const spaced = await pwSend(['fill', '#lines', 'a\\n b']);
    assert.equal(spaced.status, 0, spaced.output);
    assert.equal(await ok(value), '"a\\\\n b"', 'quoted again, its backslash kept');
    await ok('fill #lines "x\\ny"');
    assert.equal(await ok(value), '"x\\ny"', 'at the prompt, \\n in double quotes is a newline');
  });

  it('takes key names in any case, as playwright-cli does', async () => {
    await ok('fill #name ab');
    await ok('press #name arrowleft');
    await ok('press #name shift+arrowleft');
    assert.equal(await ok('eval [document.querySelector("#name").selectionStart, document.querySelector("#name").selectionEnd].join()'), '0,1');
    await ok('fill #name ""');
  });

  it('holds a key down until keyup, for the keys and clicks after it', async () => {
    await ok('eval window.keys = []; for (const t of ["keydown", "keypress", "keyup", "click"]) addEventListener(t, e => keys.push(`${t} ${e.key} ${e.shiftKey}`)); document.querySelector("#name").value = ""; document.querySelector("#name").focus()');
    assert.equal(await ok('keydown shift'), 'Held down: Shift');
    await ok('click #name');
    assert.equal(await ok('keydown a'), 'Held down: a');
    assert.equal(await ok('eval keys.join()'), 'keydown Shift true,click undefined true,keydown a true,keypress a true', 'nothing let go yet');
    assert.equal(await ok('eval document.querySelector("#name").value'), 'a', 'a printable key types its character');
    await ok('keyup a');
    assert.equal(await ok('keyup Shift'), 'Released: Shift');
    await ok('click #name');
    assert.equal(await ok('eval keys.slice(4).join()'), 'keyup a true,keyup Shift false,click undefined false');
    assert.match((await repl.run('keydown')).output, /^Error: Usage: keydown <key>, e\.g\. keydown Shift/);
    await ok('fill #name ""');
  });

  it('holds a key for --delay, repeating it as a keyboard does with --repeat', async () => {
    await ok('eval window.keys = []; for (const t of ["keydown", "keyup"]) addEventListener(t, e => keys.push(`${t} ${e.key}${e.repeat ? " repeat" : ""}${e.isTrusted ? "" : " untrusted"}${e.shiftKey ? " shift" : ""}`)); document.querySelector("#name").value = ""; 0');
    assert.equal(await ok('press #name ArrowDown --delay=100'), 'Pressed ArrowDown on #name, held 100ms');
    assert.equal(await ok('eval keys.join()'), 'keydown ArrowDown,keyup ArrowDown', 'held, with no repeats');
    await ok('eval keys = []');
    assert.match(await ok('press #name Shift+ArrowDown --delay=700 --repeat'), /^Pressed Shift\+ArrowDown on #name, held 700ms, \d+ repeats?$/);
    const keys = (await ok('eval keys.join()')).split(',');
    assert.deepEqual(keys.slice(0, 3), ['keydown Shift shift', 'keydown ArrowDown shift', 'keydown ArrowDown repeat shift'], 'the last key repeats, trusted, under its modifier');
    assert.deepEqual(keys.slice(-2), ['keyup ArrowDown shift', 'keyup Shift'], 'let go, last key first');
    assert.deepEqual([...new Set(keys.slice(2, -2))], ['keydown ArrowDown repeat shift']);
    await ok('press #name b --delay=600 --repeat');
    assert.match(await ok('eval document.querySelector("#name").value'), /^bb+$/, 'a printable key types with each repeat');
    assert.match((await repl.run('press ArrowDown --repeat')).output, /^Error: Usage: press .*: --repeat needs --delay/);
    await ok('fill #name ""');
  });

  it('focuses an element without a pointer, and blurs it, refusing what cannot take focus', async () => {
    await ok('eval window.seen = []; document.body.insertAdjacentHTML("beforeend", "<div id=handle role=separator tabindex=0>h</div><div id=plain>p</div><button id=off disabled>o</button>"); for (const t of ["pointerdown", "mousedown", "click", "keydown", "blur"]) handle.addEventListener(t, e => seen.push(`${t} ${e.key || ""}`.trim())); document.activeElement.blur(); 0');
    assert.equal(await ok('focus #handle'), 'Focused: #handle');
    await ok('press ArrowUp');
    assert.equal(await ok('eval seen.join()'), 'keydown ArrowUp', 'no pointer events, and the key went to it');
    assert.match((await repl.run('focus #plain')).output, /^Error: #plain did not take focus: it is not focusable \(no tabindex, or disabled\); focus is on div#handle/);
    assert.match((await repl.run('focus #off')).output, /^Error: #off did not take focus: .*; focus is on div#handle/);
    assert.match((await repl.run('blur #name')).output, /^Error: #name did not have focus; focus is on div#handle/);
    assert.equal(await ok('blur #handle'), 'Blurred: #handle');
    assert.equal(await ok('eval seen.at(-1) + " " + (document.activeElement === document.body)'), 'blur true');
    assert.match((await repl.run('blur')).output, /^Error: Nothing on the page has focus/);
    assert.match((await repl.run('focus #plain')).output, /; nothing on the page has focus/);
    await ok('focus #name');
    assert.equal(await ok('blur'), 'Blurred the focused input#name');
    await ok('eval ["handle", "plain", "off"].forEach(id => document.getElementById(id).remove()); 0');
  });

  it('clicks with a button and modifiers', async () => {
    await ok('eval window.clicks = []; for (const t of ["click", "contextmenu", "auxclick", "dblclick"]) document.querySelector("#go").addEventListener(t, e => clicks.push(`${t}:${e.button}:${e.shiftKey}`)); 0');
    const ref = /button "Go" \[ref=((?:f\d+)?e\d+)\]/.exec(await ok('snapshot'))[1];
    assert.equal(await ok(`click ${ref} right`), `Clicked: ${ref}, right button`);
    await ok(`click "#go" middle`);
    assert.equal(await ok(`click ${ref} --modifiers="shift"`), `Clicked: ${ref}, with Shift`);
    await ok(`dblclick ${ref}`);
    assert.equal(await ok('eval clicks.join(" ")'), 'contextmenu:2:false auxclick:2:false auxclick:1:false click:0:true click:0:false click:0:false dblclick:0:false');
    assert.match((await repl.run(`click ${ref} --modifiers=Hyper`)).output, /Not a modifier: Hyper/);
    await ok('eval document.querySelector("#out").insertAdjacentHTML("afterend", \'<button id="hold" onclick="window.held = event.shiftKey">Hold --modifiers Shift</button>\'); 0');
    await ok('click "text=Hold --modifiers Shift"');
    assert.equal(await ok('eval window.held'), 'false', 'kept whole in quotes: its text, no Shift');
    await ok('eval document.querySelector("#hold").remove(); 0');
    await ok('eval clicks.length = 0');
    const sent = await pwSend(['click', '#go', '--button=right']);
    assert.equal(sent.status, 0, sent.output);
    assert.equal(await ok('dblclick "#go" --button=middle'), 'Double-clicked: #go, middle button', 'the selector as written, without its quotes');
    assert.equal(await ok('eval clicks.join(" ")'), 'contextmenu:2:false auxclick:2:false auxclick:1:false auxclick:1:false', 'after a selector that is not quoted, over send too');
    assert.match((await repl.run(`click ${ref} right --button=left`)).output, /the button goes once, as a word or as --button, not both/);
    assert.match((await repl.run('click #go --button=sideways')).output, /--button is left, right or middle, once/);
  });

  it('keeps a touch sequence sent one cdp call at a time, and says what a tap fires', async () => {
    await ok('emulate mobile');
    await ok(`goto ${site.url}/touch`);
    const touch = (type, points = []) => ok(`cdp Input.dispatchTouchEvent ${JSON.stringify({ type, touchPoints: points.map(([x, y]) => ({ x, y, id: 1 })) })}`);
    // Read once the last event looked for has come, or after 1s: a tap's click comes a moment after its pointerup.
    const events = async last => { const shown = await ok(`eval (async () => { for (let i = 0; i < 40 && events[events.length - 1] !== ${JSON.stringify(last)}; i++) await new Promise(r => setTimeout(r, 25)); return events.splice(0).join(" "); })()`); return shown; };
    await touch('touchStart', [[60, 100]]);
    await touch('touchEnd');
    assert.equal(await events('click'), 'pointerdown pointerup click');
    // Each tap after this lands far from the one before, so none is taken as a double-tap with it.
    // Two in a row: the first one's click may wait to see whether it is a double-tap.
    for (let i = 0; i < 2; i++) { await touch('touchStart', [[200, 300]]); await touch('touchEnd'); }
    assert.match(await events('dblclick'), /^pointerdown pointerup (?:click )?pointerdown pointerup click dblclick$/);
    await touch('touchStart', [[60, 500]]);
    await ok('sleep 800');
    await touch('touchEnd');
    assert.equal(await events('click'), 'pointerdown pointerup click', 'held, still a tap, with no contextmenu');
    await ok('cdp Input.synthesizeTapGesture {"x": 300, "y": 150, "tapCount": 2, "gestureSourceType": "touch"}');
    assert.equal(await events('click'), 'pointerdown pointerup pointerdown pointerup', 'no click from a synthesized tap');
    // Last: Chrome takes a tap up to a few seconds after a drag as part of it, with no click.
    await touch('touchStart', [[60, 100]]);
    await touch('touchMove', [[90, 130]]);
    await touch('touchEnd');
    assert.equal(await events('pointerup'), 'pointerdown pointermove pointerup', 'a drag, not a tap');
    // One of two fingers lifted, as help touch shows: touchEnd lists the lifted one, and the other moves on.
    const fingers = (type, points) => ok(`cdp Input.dispatchTouchEvent ${JSON.stringify({ type, touchPoints: points.map(([x, y, id]) => ({ x, y, id })) })}`);
    await fingers('touchStart', [[150, 300, 0], [250, 300, 1]]);
    await fingers('touchEnd', [[150, 300, 0]]);
    await fingers('touchMove', [[290, 340, 1]]);
    await fingers('touchEnd', []);
    assert.equal(await events('pointerup'), 'pointerdown pointerdown pointerup pointermove pointerup');
  });

  it('taps, double-taps, long-presses, swipes and pinches as a finger, under emulate mobile', async () => {
    assert.match((await repl.run('touch tap 60 100')).output, /touch needs a touch screen: emulate mobile first, then reload/);
    await ok('emulate mobile');
    await ok(`goto ${site.url}/touch`);
    // Read once the last event looked for has come, or after 1s: a tap's click comes a moment after its pointerup.
    const events = last => ok(`eval (async () => { for (let i = 0; i < 40 && events[events.length - 1] !== ${JSON.stringify(last)}; i++) await new Promise(r => setTimeout(r, 25)); return events.splice(0).join(" "); })()`);
    assert.equal(await ok('touch tap 60 100'), 'Tapped at 60, 100');
    assert.equal(await events('click'), 'pointerdown pointerup click');
    // A tap moves focus as a finger's does: off a field when beside it, onto one tapped.
    await ok('eval const f = document.createElement("input"); f.id = "field"; f.style.cssText = "position:absolute; left:250px; top:440px; width:100px; height:30px"; document.body.append(f); f.focus(); 0');
    await ok('touch tap 60 100');
    await events('click');
    assert.equal(await ok('eval document.activeElement.tagName'), 'BODY');
    await ok('touch tap 300 455');
    await events('click');
    assert.equal(await ok('eval document.activeElement.id'), 'field');
    // Far from the tap before, so not taken as a double-tap with it.
    assert.equal(await ok('touch doubletap 200 300'), 'Double-tapped at 200, 300');
    assert.match(await events('dblclick'), /^pointerdown pointerup (?:click )?pointerdown pointerup click dblclick$/);
    assert.equal(await ok('touch longpress 60 500 0.5s'), 'Long-pressed at 60, 500 for 500ms');
    assert.equal(await events('click'), 'pointerdown pointerup click', 'in headless, still a tap');
    // Last, as a tap soon after a swipe or pinch is taken as part of it.
    assert.equal(await ok('touch swipe 60 100 120 80'), 'Swiped from 60, 100 to 180, 180');
    assert.equal(await events('pointerup'), 'pointerdown pointermove pointerup');
    assert.equal(await ok('touch pinch 200 300 2'), 'Pinched at 200, 300 to 2x');
    assert.equal(await events('pointerup'), 'pointerdown pointerdown pointermove pointerup pointerup', 'two fingers');
    assert.match((await repl.run('touch pinch 200 300 0')).output, /a scale above 0/);
    assert.match((await repl.run('touch tap 60 -40')).output, /^Error: 60, -40 is outside the viewport \(\d+x\d+\); nothing was touched\./m);
    assert.match((await repl.run('touch swipe 60 100000 0 -10')).output, /outside the viewport .*nothing was touched/);
    assert.match((await repl.run('touch fly 1 2')).output, /^Error: Usage: touch tap\|doubletap\|longpress\|swipe\|pinch /m);
  });

  it('clicks an aria-disabled element with --force, as Playwright\'s force', async () => {
    assert.equal(await ok('click #greyed --force'), 'Clicked: #greyed, forced');
    assert.equal(await ok('text #greyed'), 'Greyed, clicked');
    await ok('eval document.querySelector("#greyed").ondblclick = () => { window.dbl = true; }; 0');
    assert.equal(await ok('dblclick "#greyed" --force'), 'Double-clicked: #greyed, forced');
    assert.equal(await ok('eval window.dbl'), 'true');
  });

  it('keeps a tab in the background drawing after input, so clicks there are not delayed', async () => {
    await ok(`tab new ${site.url}/?background-clicks`);
    for (let i = 0; i < 5; i++) await ok('click #go');
    // Chrome all but stops drawing a background tab after input (about a frame a second), and a click
    // waits for frames: 1-2s each without the screencast. Frames are counted, not clicks timed, so a busy
    // machine does not fail it.
    const frames = await ok('eval new Promise(r => { let n = 0; const t = performance.now(); const f = () => { n++; if (performance.now() - t < 1000) requestAnimationFrame(f); else r(n); }; requestAnimationFrame(f); })');
    assert.ok(Number(frames) >= 20, `${frames} frames in a second`);
    await ok('tab close');
  });

  it('calls a function on an element with eval <function> <ref>', async () => {
    const ref = /button "Go"[^\n]*\[ref=((?:f\d+)?e\d+)\]/.exec(await ok('snapshot --grep Go'))[1];
    assert.equal(await ok(`eval "el => el.textContent" ${ref}`), 'Go');
    assert.equal(await ok(`eval (el => el.textContent) ${ref}`), 'Go', 'wrapped in parentheses');
    assert.match((await repl.run(`eval (el => el)(document.body).id ${ref}`)).output, /SyntaxError/, 'a call, not a function');
    assert.equal(await ok(`eval (el) => el.id ${ref}`), 'go');
    assert.equal(await ok('eval 1 + 1'), '2', 'an expression is evaluated as before');
    assert.equal(await ok('eval ""'), '""', 'an empty string is shown as one');
    assert.equal(await ok('eval "document.title"'), 'document.title\n(That is a string: the JavaScript was in quotes, which eval keeps. Without them, it runs: eval document.title)', 'quotes around all of it, said');
    assert.equal(await ok('eval `${document.title}-x`'), 'Fixture-x', 'a template that ran is no string as typed');
    assert.equal(await ok('eval "a" + document.title + "b"'), 'aFixtureb', 'nor strings joined');
    assert.equal(await ok('eval (await fetch("/api/data")).status'), '200', 'await at the top level');
    assert.equal(await ok('eval const r = await fetch("/api/data"); await r.json()'), '{\n  "real": true\n}', 'statements with await give the last one\'s value');
    assert.match((await repl.run('eval await Promise.reject(new Error("nope")); 1')).output, /Error: nope/);
    try {
      await ok(`tab new ${site.url}/frame`);
      const inner = /button "inner" \[ref=(f\d+e\d+)\]/.exec(await ok('snapshot'))[1];
      assert.equal(await ok(`eval el => el.textContent ${inner}`), 'inner', 'an element in an iframe');
    } finally {
      await ok('tab close frame');
    }
  });

  it('submits with --submit, and types into the focused element', async () => {
    const value = 'eval document.querySelector("#name").value';
    await ok('eval window.entered = 0; document.querySelector("#name").addEventListener("keydown", e => { if (e.key === "Enter") window.entered += 1; }); 0');
    assert.equal(await ok('fill #name "a  b" --submit'), 'Filled and submitted: #name');
    assert.equal(await ok(value), 'a  b', 'the value without --submit or its quotes');
    assert.equal(await ok('eval window.entered'), '1');
    await ok('click #name');
    assert.equal(await ok('type " c" --submit'), 'Typed into the focused input#name, and submitted');
    assert.equal(await ok(value), 'a  b c');
    assert.equal(await ok('eval window.entered'), '2');
    assert.match((await repl.run('fill #name hi --submit more')).output, /--submit goes at the end of the line/);
    await ok('eval document.querySelector("#go").focus(); 0');
    assert.match((await repl.run('type x')).output, /The focused element, button#go, takes no text: type <selector> <text>/);
    await ok('eval document.activeElement.blur(); 0');
    assert.match((await repl.run('type x')).output, /Nothing on the page has focus: type <selector> <text>/);
    await ok('fill #name ""');
  });

  it('types into a date or time input as the user would, and says what it holds, or how fill sets it', async () => {
    await ok('eval document.body.insertAdjacentHTML("beforeend", "<input type=date id=when><input type=time id=at>"); 0');
    const iso = await repl.run('type #when 2026-10-02');
    assert.equal(iso.status, 'error', iso.output);
    assert.match(iso.output, /^Error: #when is a date input: typed, 2026-10-02 comes out mangled, .* fill #when 2026-10-02 sets it$/);
    assert.equal(await ok('eval document.querySelector("#when").value'), '""', 'nothing was typed');
    assert.equal(await ok('type #at 0230P'), 'Typed into: #at, a time input, which now holds 14:30');
    await ok('fill #at ""');
    await ok('click #at');
    assert.match((await repl.run('type 9')).output, /The focused input#at, a time input, is still empty: .* fill <selector> 14:30$/);
    await ok('fill #when 2026-10-02');
    assert.equal(await ok('eval document.querySelector("#when").value'), '2026-10-02');
    // Inside a shadow root, as a component library wraps one: its value is read from the input, not the host.
    await ok('eval const host = document.createElement("x-d"); host.attachShadow({ mode: "open" }).innerHTML = "<input type=time id=inner>"; document.body.append(host); 0');
    assert.equal(await ok('type #inner 0230P'), 'Typed into: #inner, a time input, which now holds 14:30');
    assert.equal(await ok('type #inner 0315P'), 'Typed into: #inner, a time input, which now holds 15:15', 'from its first part again');
    assert.match((await repl.run('type 14:30')).output, /^Error: The focused input#inner is a time input: .* fill <selector> 14:30 sets it$/);
  });

  it('selects a tab by a number in its URL when it is not a tab index', async () => {
    const port = new URL(site.url).port;
    await ok('tab');
    assert.match(await ok(`tab ${port}`), new RegExp(`URL: +\\S+:${port}/`));
    const none = await repl.run('tab 99999999');
    assert.equal(none.status, 'error');
    assert.match(none.output, /No tab \[99999999\] in the latest listing, and no tab URL contains 99999999/);
    // A client that has not listed tabs has no index to go by, and 1 is in every 127.0.0.1 URL.
    await ok(`tab new ${site.url}/other`);
    const unlisted = await repl.runAs('no-listing', 'tab 1');
    assert.equal(unlisted.status, 'error');
    assert.match(unlisted.output, /^Error: No tab \[1\] in a listing yet: each client has its own, from tab\. As part of a URL, 1 is in \d+ tabs\. Run tab, then tab <index>\.$/);
    // Another client lists the tabs, then the tab is closed behind its back.
    const listing = (await repl.runAs('lister', 'tab')).output;
    const index = new RegExp(`\\[(\\d+)\\] \\S+/other`).exec(listing)[1];
    await ok('tab close /other');
    const closed = await repl.runAs('lister', `tab ${index}`);
    assert.equal(closed.status, 'error', 'an index whose tab has closed is not read as part of a URL');
    assert.match(closed.output, new RegExp(`^Error: Tab \\[${index}\\] has closed since the latest listing\\. Run tab to list them again\\.$`));
  });

  it('lists the event listeners the page added to an element', async () => {
    await ok(`goto ${site.url}/`);
    await ok('eval document.querySelector("#load").addEventListener("click", function second() { return 2; }, { once: true }); "added"');
    const listed = await ok('listeners #load');
    assert.match(listed, /^click: function onclick\(event\) \{ ↵ fetch\('\/api\/data'\) ↵ \} \(line \d+\)$/m);
    assert.match(listed, /^click \(once\): function second\(\) \{ return 2; \} \(line \d+\)$/m);
    assert.match(await ok('listeners h1'), /No event listeners on h1/);
    // Playwright's own, which it adds to window as it clicks, are not the page's.
    await ok('eval window.addEventListener("keydown", function pageKeys() {}); 0');
    const snap = await ok('snapshot');
    await ok(`click ${/button "Go" \[ref=((?:f\d+)?e\d+)\]/.exec(snap)[1]}`);
    const onWindow = await ok('listeners window');
    assert.match(onWindow, /^keydown: function pageKeys\(\) \{\} \(line \d+\)$/m);
    assert.doesNotMatch(onWindow, /_hitTargetInterceptor|__playwright/);
    assert.match(onWindow, /^\(\d+ of Playwright's own left out\)$/m);
    await ok('eval document.querySelector("#load").addEventListener("keyup", function aLongHandlerName() { return "' + 'x'.repeat(120) + '"; }); 0');
    assert.match(await ok('listeners #load'), /^keyup: function aLongHandlerName\(\) \{ return "x+… \(line \d+\)$/m, 'the start only');
    assert.match(await ok('listeners --all #load'), /^keyup: function aLongHandlerName\(\) \{ return "x{120}"; \} \(line \d+\)$/m, 'all of it');
    // Made in the page, so the command stays one line and the handler has line breaks.
    await ok('eval document.querySelector("#load").addEventListener("keydown", eval("(function commented() {\\n  // a comment\\n  return 1;\\n})")); 0');
    assert.match(await ok('listeners #load'), /^keydown: function commented\(\) \{ ↵ \/\/ a comment ↵ return 1; ↵ \} \(line \d+\)$/m, 'line breaks marked');
    assert.match(await ok('listeners --all #load'), /^keydown: function commented\(\) \{\n      \/\/ a comment\n      return 1;\n    \} \(line \d+\)$/m, 'as written');
    assert.match((await repl.run('snapshot e99999')).output, /e99999 is a snapshot ref; if the page changed since that snapshot, take a new one/);
  });

  it('outlines the page and clicks by snapshot label', async () => {
    await ok('fill #name Lin');
    const snap = await ok('snapshot');
    assert.match(snap, /heading "Fixture"/);
    const ref = /button "Go" \[ref=((?:f\d+)?e\d+)\]/.exec(snap)[1];
    await ok(`click ${ref}`);
    await ok(`click aria-ref=${ref}`);
    assert.equal(await ok('text #out'), 'Hello Lin');
    assert.match(await ok('snapshot #go'), /button "Go"/);
    assert.match(await ok('links'), /"href": "http:\/\/127\.0\.0\.1:\d+\/other"/);
  });

  it('keeps the refs of a whole-page snapshot after a snapshot of one element', async () => {
    const snap = await ok('snapshot');
    const results = /region "Results" \[ref=((?:f\d+)?e\d+)\]/.exec(snap)[1];
    const go = /button "Go"[^\n]* \[ref=((?:f\d+)?e\d+)\]/.exec(snap)[1];
    const part = await ok(`snapshot ${results}`);
    assert.match(part, /^- region "Results" \[ref=\S+\]:\n  - alert/);
    assert.doesNotMatch(part, /button "Go"/);
    assert.equal(await ok(`text ${go}`), 'Go', 'a ref outside that element still works');
  });

  it('says a ref from before the page loaded is stale, whichever command is given it', async () => {
    // The second load on gives refs of a frame Playwright forgets at the next one.
    await ok('reload');
    const ref = /button "Go"[^\n]* \[ref=(f\d+e\d+)\]/.exec(await ok('snapshot'))[1];
    await ok('reload');
    for (const command of [`click ${ref}`, `count ${ref}`, `highlight ${ref}`, `wait ${ref} 1s`]) {
      assert.equal((await repl.run(command)).output, `Error: No element matches ${ref}\n${ref} is a snapshot ref; if the page changed since that snapshot, take a new one.`, command);
    }
    assert.equal(await ok(`wait ${ref} --gone 1s`), `Gone: ${ref}`);
  });

  it('leaves a password field\'s value out of snapshot, html and attrs, and no other field\'s', async () => {
    await ok('fill #pw hunter2');
    await ok('fill #name Ada');
    await ok('eval document.body.insertAdjacentHTML("beforeend", "<input id=otp aria-label=Code autocomplete=one-time-code><input id=cvc type=number aria-label=CVC autocomplete=cc-csc>"); 0');
    await ok('fill #otp 424242');
    await ok('fill #cvc 987');
    const snap = await ok('snapshot');
    assert.match(snap, /textbox "Password" \[ref=(e\d+)\]: \(a password: not shown\)/);
    assert.match(snap, /textbox "Code"[^\n]*: \(a password: not shown\)/, 'nor a one-time code');
    assert.match(snap, /spinbutton "CVC"[^\n]*: \(a password: not shown\)/, 'nor a card\'s code, a number field');
    assert.match(snap, /textbox "Name"[^\n]*: Ada/);
    const ref = /textbox "Password" \[ref=(e\d+)\]/.exec(snap)[1];
    for (const view of ['snapshot --full', `snapshot ${ref}`, 'snapshot #pw', 'snapshot --grep Password']) {
      const shown = await ok(view);
      assert.match(shown, /\(a password: not shown\)/, view);
      assert.doesNotMatch(shown, /hunter2|424242|987/, view);
    }
    // A placeholder puts the value on a line of its own; ' #' or ': ' in the name quotes the field's key.
    await ok('eval document.body.insertAdjacentHTML("beforeend", "<input id=ph type=password aria-label=Secret placeholder=hint><input id=q type=password aria-label=\'PIN #2\'><input id=qph type=password aria-label=\'PIN: now\' placeholder=hint><input id=memo aria-label=Memo placeholder=hint>"); 0');
    for (const [field, value] of [['#ph', 'phsecret'], ['#q', 'qsecret'], ['#qph', 'qphsecret'], ['#memo', 'memotext']]) await ok(`fill ${field} ${value}`);
    const placed = await ok('snapshot');
    assert.match(placed, /textbox "Secret" \[ref=(e\d+)\]:\n +- \/placeholder: hint\n +- text: \(a password: not shown\)/);
    assert.match(placed, /'textbox "PIN #2" \[ref=e\d+\]': \(a password: not shown\)/);
    assert.match(placed, /'textbox "PIN: now" \[ref=e\d+\]':\n +- \/placeholder: hint\n +- text: \(a password: not shown\)/);
    assert.match(placed, /textbox "Memo"[^\n]*:\n +- \/placeholder: hint\n +- text: memotext/, 'not a password: its value shows');
    const secretRef = /textbox "Secret" \[ref=(e\d+)\]/.exec(placed)[1];
    for (const view of ['snapshot --full', `snapshot ${secretRef}`, 'snapshot #ph', 'snapshot --grep secret']) {
      assert.doesNotMatch(await ok(view), /phsecret|qsecret|qphsecret/, view);
    }
    // As a page that keeps the value attribute in step with the field does (React).
    await ok('eval pw.setAttribute("value", pw.value); document.querySelector("#name").setAttribute("value", "Ada"); 0');
    assert.match(await ok('attrs #pw'), /"value": "\(a password: not shown\)"/);
    assert.match(await ok('attrs #name'), /"value": "Ada"/);
    const html = await ok('html body');
    assert.match(html, /<input id="pw" type="password" aria-label="Password" value="\(a password: not shown\)">/);
    assert.match(html, /value="Ada"/);
    assert.doesNotMatch(html, /hunter2/);
    // Copied where the page's code does not run: no custom element is made again.
    await ok('eval customElements.define("x-made", class extends HTMLElement { constructor() { super(); window.made = (window.made || 0) + 1; } }); document.body.append(document.createElement("x-made")); 0');
    await ok('html body');
    assert.equal(await ok('eval window.made'), '1');
  });

  it('watches alongside another Playwright client without throwing errors into the page', async () => {
    const { chromium } = require('playwright-core');
    const other = await chromium.connectOverCDP(chrome.cdpUrl);
    try {
      await ok(`tab new ${site.url}/?other-client`);
      const page = other.contexts()[0].pages().find(p => p.url().includes('other-client'));
      let called = 0;
      await page.exposeBinding('__otherTool', () => { called += 1; return 'ok'; });
      await ok('watch on');
      assert.equal(await ok('eval window.__otherTool()'), 'ok');
      await ok('click #go');
      await waitFor(async () => /click button "Go"/.test(await ok('watch')), 'the click');
      assert.equal(called, 1);
      assert.doesNotMatch(await ok('console 50'), /is not exposed/);
    } finally {
      await ok('watch off');
      await other.close();
      await ok('tab close other-client');
      await ok('tab 1');
    }
  });

  it('takes playwright-cli\'s command names, and says what they are here', async () => {
    await ok(`goto ${site.url}/`);
    await ok(`goto ${site.url}/other`);
    assert.match(await ok('go-back'), /^\(playwright-cli's go-back is back here\)\nBack to: /);
    await ok('go-forward');
    assert.match(await ok('go-back'), /^Back to: /, 'explained once');
    assert.match((await repl.runAs('cli-note', 'go-forward')).output, /^\(playwright-cli's go-forward is forward here\)/, 'and once to each client');
    await repl.runAs('cli-note', 'go-back');
    assert.equal(await ok('eval () => document.title'), 'Fixture', 'a function is called, as playwright-cli\'s eval does');
    await ok('route **/api/data --status=503 --body={"cli":1}');
    assert.match(await ok(fetchStatus), /^Faked: #\d+ GET \S+\/api\/data -> 503\n503$/);
    const { spawnSync } = require('child_process');
    const bin = require('path').join(__dirname, '..', 'bin', 'pw-repl.js');
    const sent = spawnSync(process.execPath, [bin, 'send', '-e', repl.socket, 'route', '**/api/data', '--body={"mock": true}'], { encoding: 'utf8' });
    assert.equal(sent.status, 0, sent.stdout);
    assert.match(await ok('eval fetch("/api/data").then(r => r.status)'), /-> 200\n200$/, 'a body with spaces, through send, at status 200');
    await ok('unroute');
    await ok('network-state-set offline');
    assert.match(await ok(fetchStatus), /Failed to fetch/);
    await ok('network-state-set online');
    const refused = await repl.run('run-code async page => 1');
    assert.equal(refused.status, 'error');
    assert.match(refused.output, /run-code is playwright-cli's; here, eval <JavaScript>/);
  });

  it('reads and writes storage, traces and records with playwright-cli\'s names', async () => {
    // A tab of its own: the recording must not leave steps in the tab later tests watch.
    await ok(`tab new ${site.url}/?cli-storage`);
    try {
      assert.equal(await ok('localstorage-set "cli key" a value'), '(playwright-cli\'s localstorage-set is eval localStorage.setItem("<key>", "<value>") here)\nSet cli key');
      assert.equal(await ok('localstorage-get "cli key"'), '(playwright-cli\'s localstorage-get is eval localStorage.getItem("<key>") here)\na value');
      assert.equal(await ok('localstorage-delete "cli key"'), '(playwright-cli\'s localstorage-delete is eval localStorage.removeItem("<key>") here)\nDeleted cli key');
      const { spawnSync } = require('child_process');
      const bin = require('path').join(__dirname, '..', 'bin', 'pw-repl.js');
      const sent = spawnSync(process.execPath, [bin, 'send', '-e', repl.socket, 'localstorage-set', 'my key', 'v'], { encoding: 'utf8' });
      assert.match(sent.stdout, /Set my key$/m, 'through send, a key with a space stays one');
      assert.equal(await ok('eval localStorage.getItem("my key")'), 'v');
      await ok('localstorage-delete "my key"');
      await ok('sessionstorage-set s 1');
      assert.match(await ok('sessionstorage-list'), /"s"/);
      await ok('sessionstorage-clear');
      assert.match(await ok('tracing-start'), /Capturing requests and console/);
      assert.match(await ok('tracing-stop'), /capture off, which prints what it recorded/);
      assert.match(await ok('recording-start'), /Watching the selected tab/);
      await ok('click #go');
      await waitFor(async () => /click button "Go"/.test(await ok('watch')), 'the click');
      const stopped = await ok('recording-stop');
      assert.match(stopped, /Stopped watching the selected tab[\s\S]*click button "Go"/, 'stopped, then the steps shown');
    } finally {
      await ok('tab close cli-storage');
    }
  });

  it('opens a tab with playwright-cli\'s open, emulating a phone before the page loads', async () => {
    const as = (client, command) => repl.runAs(client, command);
    try {
      const opened = await as('cli-open', `open ${site.url}/?cli-open --device="iPhone 13"`);
      assert.equal(opened.status, 'ok', opened.output);
      assert.match(opened.output, /Emulating mobile \(iPhone 13,/);
      assert.doesNotMatch(opened.output, /reload to see/, 'the page loads after, so nothing needs reloading');
      assert.equal((await as('cli-open', 'eval navigator.userAgent.includes("iPhone")')).output, 'true', 'the page loaded as the phone');
      const bad = await as('cli-open', 'open --device=nokia-3310');
      assert.equal(bad.status, 'error');
      assert.match(bad.output, /No device "nokia-3310"[\s\S]*The new tab stays open and selected; tab close closes it\./);
      assert.match((await as('cli-open', 'open')).output, /New tab created and selected/);
      assert.match((await as('cli-open-2', 'open')).output, /^\(playwright-cli's open is tab new \[url\], a new tab each time; goto <url> navigates the selected tab here\)/, 'and says what navigates instead');
      await as('cli-open-2', 'tab close');
    } finally {
      await as('cli-open', 'close');
      for (let i = 0; i < 3; i++) await as('cli-open', 'tab close');
    }
  });

  it('selects a tab by index only with playwright-cli\'s tab-select, and closes nothing with close', async () => {
    const as = (client, command) => repl.runAs(client, command);
    try {
      assert.equal((await as('cli-a', `tab new ${site.url}/?cli-a`)).status, 'ok');
      const listed = (await ok('tab')).split('\n').filter(line => /^[ *] \[\d+\]/.test(line));
      const index = listed.findIndex(line => line.includes('?cli-a'));
      const other = listed.findIndex(line => !line.includes('?cli-a'));
      const fresh = await as('cli-b', `tab-select ${index}`);
      assert.match(fresh.output, /\?cli-a$/m, 'a new client, with no listing of its own, gets the tab at that index');
      const port = new URL(site.url).port;
      const missing = await as('cli-b', `tab-select ${port}`);
      assert.equal(missing.status, 'error');
      assert.match(missing.output, /No tab \[\d+\] in your last listing; tab-list lists them again/, 'never a tab whose URL contains the number');
      await as('cli-a', 'emulate dark');
      await as('cli-b', `tab-select ${other}`);
      await as('cli-b', 'network off');
      const closed = await as('cli-a', 'close');
      assert.equal(closed.status, 'ok', closed.output);
      assert.match(closed.output, /: emulate off$/m);
      assert.match(closed.output, /Tabs you opened are still open: \S+\?cli-a; tab close <url-part> closes one, or select it and tab close\./);
      assert.match(await ok('tab'), /\?cli-a/, 'its tab stays open');
      assert.match(await ok('modes'), /network:off/, 'another client\'s modes stay on');
      const unnamed = await repl.run('close');
      assert.equal(unnamed.status, 'error');
      assert.match(unnamed.output, /needs a client name: pw-repl send -c <name> close/);
    } finally {
      await as('cli-b', 'modes off --mine');
      await repl.run('tab close cli-a');
    }
  });

  it('selects the tab at an index in the sender\'s last listing with tab-select, even after tabs close', async () => {
    const as = (client, command) => repl.runAs(client, command);
    try {
      await as('cli-x', `tab new ${site.url}/?cli-x`);
      await as('cli-x', `tab new ${site.url}/?cli-y`);
      const seen = (await as('cli-d', 'tab-list')).output.split('\n').filter(line => /^[ *] \[\d+\]/.test(line));
      const [x, y] = ['?cli-x', '?cli-y'].map(part => seen.findIndex(line => line.includes(part)));
      await ok('tab close cli-x');
      assert.match((await as('cli-d', `tab-select ${y}`)).output, /\?cli-y$/m, 'the tab it listed, though one before it closed');
      assert.match((await as('cli-d', `tab-select ${x}`)).output, /The tab at \[\d+\] in your last listing has closed; tab-list lists them again/);
    } finally {
      await repl.run('tab close cli-y');
    }
  });

  it('keeps a selected tab per client, and says who turned each mode on', async () => {
    const as = async (client, command) => {
      const result = await repl.runAs(client, command);
      assert.equal(result.status, 'ok', `${client}: ${command}\n${result.output}`);
      return result.output;
    };
    const start = repl.stdout.length;
    const before = (await ok('info')).split('\n')[0];
    try {
      await as('agent-a', `tab new ${site.url}/?client-a`);
      await as('agent-b', `tab new ${site.url}/?client-b`);
      assert.match(await as('agent-a', 'info'), /\?client-a$/m, 'a keeps its tab while b opens one');
      assert.match(await as('agent-b', 'info'), /\?client-b$/m);
      assert.equal((await ok('info')).split('\n')[0], before, 'the unnamed senders and the prompt keep theirs');
      await as('agent-a', 'network off');
      await as('agent-b', 'route **/nothing 500 {}');
      await as('agent-b', 'tab client-a');
      await as('agent-b', 'emulate dark');
      const modes = await ok('modes');
      assert.match(modes, /\?client-a +\(network:off emulate:dark\)\n +on by agent-a: network:off; agent-b: emulate$/m);
      assert.match(modes, /\?client-b +\(routes:1\)\n +on by agent-b: route \*\*\/nothing$/m);
      assert.match(await ok('tab'), /\?client-a  \(opened by agent-a\)$/m);
      assert.match(repl.stdout.slice(start), /\[server:agent-a\] tab new /, 'the pane says who sent it');
      assert.match(await as('agent-a', 'modes off --mine'), /client-a: network on$/m);
      const left = await ok('modes');
      assert.match(left, /emulate:dark/, 'b\'s modes stay on');
      assert.doesNotMatch(left, /network:off/);
      assert.match(await as('agent-a', 'modes off --mine'), /None of your modes were on/);
      await as('agent-b', 'modes off --mine');
      assert.match(await ok('modes'), /No modes are on/);
      assert.equal((await repl.runAs('bad name', 'info')).code, 400, 'a client name has no spaces');
      const { spawnSync } = require('child_process');
      const bin = require('path').join(__dirname, '..', 'bin', 'pw-repl.js');
      const sent = spawnSync(process.execPath, [bin, 'send', '-e', repl.socket, '-c', 'agent-c', 'tab'], { encoding: 'utf8', env: { ...process.env, PW_CLIENT: '' } });
      assert.equal(sent.status, 0, sent.stderr);
      await waitFor(() => /\[server:agent-c\] tab/.test(repl.stdout.slice(start)), 'send -c to name the client');
      const byEnv = spawnSync(process.execPath, [bin, 'send', '-e', repl.socket, 'tab'], { encoding: 'utf8', env: { ...process.env, PW_CLIENT: 'agent-d' } });
      assert.equal(byEnv.status, 0, byEnv.stderr);
      await waitFor(() => /\[server:agent-d\] tab/.test(repl.stdout.slice(start)), 'PW_CLIENT to name the client');
      assert.equal(spawnSync(process.execPath, [bin, 'send', '-e', repl.socket, '-c', 'no/slash', 'info'], { encoding: 'utf8' }).status, 64);
    } finally {
      for (const part of ['client-a', 'client-b']) await repl.run(`tab close ${part}`);
    }
  });

  it('turns off only the sender\'s route, watch and capture with modes off --mine', async () => {
    const as = async (client, command) => {
      const result = await repl.runAs(client, command);
      assert.equal(result.status, 'ok', `${client}: ${command}\n${result.output}`);
      return result.output;
    };
    await as('mine-a', `tab new ${site.url}/?mine-a`);
    await as('mine-a', 'route **/a-only 500 {}');
    await as('mine-a', 'watch on');
    await as('mine-a', 'capture on');
    await as('mine-b', 'tab mine-a');
    await as('mine-b', 'route **/b-only 500 {}');
    assert.match(await as('mine-b', 'modes off --mine'), /\?mine-a: 1 route removed$/m);
    const left = await ok('modes');
    assert.match(left, /on by mine-a: watch, route \*\*\/a-only, capture$/m, 'a\'s stay on');
    assert.doesNotMatch(left, /b-only/);
    assert.match(await as('mine-a', 'modes off --mine'), /\?mine-a: watch off, capture off \(capture shows it\), 1 route removed$/m);
    assert.match(await ok('modes'), /No modes are on/);
  });
});
