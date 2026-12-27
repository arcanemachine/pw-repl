const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { SKIP, waitFor, startChrome, startSite, startRepl } = require('./harness');

// The ffmpeg record would use, if any: its tests are skipped without one, as the browser's are without Chromium.
const FFMPEG = (() => { try { return require('../lib/record').findFfmpeg('webm'); } catch { return null; } })();

describe('REPL against a real browser', { skip: SKIP }, () => {
  let chrome, site, repl;

  before(async () => {
    chrome = await startChrome();
    site = await startSite();
    repl = await startRepl(chrome.cdpUrl);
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
  const fetchStatus = 'eval fetch("/api/data").then(r => r.status, e => String(e))';
  // send --file in a process of its own, not spawnSync: the test site is served from this process, and a
  // file's goto needs it.
  const pwSend = (args, env = {}) => new Promise(resolve => {
    const { spawn } = require('child_process');
    const child = spawn(process.execPath, [require('path').join(__dirname, '..', 'bin', 'pw-repl.js'), 'send', '-e', repl.socket, ...args], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } });
    let output = '';
    child.stdout.on('data', d => { output += d; });
    child.stderr.on('data', d => { output += d; });
    child.on('close', status => resolve({ status, output }));
  });
  const sendFile = (name, env = {}, flags = []) => pwSend(['--file', name, ...flags], env);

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

  it('profiles a load: its long task, the function behind it, the big response before it, and the load marks', async () => {
    await ok(`tab new ${site.url}/slow-map`);
    await ok('wait text 3000 layers');
    const summary = await ok('profile reload');
    assert.match(summary, /^Profiled http:\/\/127\.0\.0\.1:\d+\/slow-map for [\d.]+s, from /);
    assert.match(summary, /^Page: .*DOMContentLoaded \+[\d.]+s.*, load \+[\d.]+s/m);
    assert.match(summary, /^ +\+[\d.]+s +\d+ms +scripting, promise callbacks; most in slow-map:\d+ (?:drawLayers|spin) \(\d+ms\) +\(after #\d+ GET http:\/\/127\.0\.0\.1:\d+\/api\/big, 1[56]\dKB, finished \+[\d.]+s\)$/m);
    const dir = fs.mkdtempSync(require('path').join(require('os').tmpdir(), 'pw-repl-profile-test-'));
    try {
      const file = require('path').join(dir, 'load.json');
      assert.match(await ok(`profile save ${file}`), /^Saved the profile of http:\/\/127\.0\.0\.1:\d+\/slow-map to .*load\.json \(\d+ KB\): the tab's events only\./);
      // What DevTools needs to find the tab, and nothing from another process.
      const { traceEvents } = JSON.parse(fs.readFileSync(file, 'utf8'));
      const [started] = traceEvents;
      assert.equal(started.name, 'TracingStartedInBrowser');
      assert.match(started.args.data.frames[0].url, /\/slow-map$/);
      const renderer = started.args.data.frames[0].processId;
      assert.deepEqual(traceEvents.slice(1).filter(e => e.pid !== renderer), []);
      assert.ok(!traceEvents.some(e => e.name === 'thread_name' && e.args.name === 'CrBrowserMain'), 'not the browser process, which names the tab\'s frame too');
      assert.ok(traceEvents.some(e => e.name === 'RunTask' && e.dur >= 50000), 'its long task is in it');
      const again = await repl.run(`profile save ${file}`);
      assert.equal(again.status, 'error');
      assert.match(again.output, /exists already; name another file/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('profiles what the user does: a wheel the page handles, a slow click, a forced layout, and not another tab', async () => {
    const as = async (client, command) => {
      const result = await repl.runAs(client, command);
      assert.equal(result.status, 'ok', `${client}: ${command}\n${result.output}`);
      return result.output;
    };
    await ok(`tab new ${site.url}/slow-map`);
    await ok('wait text 3000 layers');
    // Another tab, of another site, busy while the profile runs.
    await as('prof-other', 'tab new data:text/html,<script>function otherTabWork() { const t = performance.now(); while (performance.now() - t < 90); }</script>other');
    try {
      assert.match(await ok('profile on'), /^Profiling the selected tab; profile off stops it/);
      assert.match(await ok('modes'), /slow-map +\(profile\)$/m);
      const twice = await repl.run('profile on');
      assert.equal(twice.status, 'error');
      assert.match(twice.output, /Already profiling http:\/\/127\.0\.0\.1:\d+\/slow-map; profile off stops it/);
      await ok('mouse move 200 150');
      for (let i = 0; i < 3; i += 1) await ok('mouse wheel 0 -100');
      await ok('click #heavy');
      await as('prof-other', 'eval otherTabWork()');
      const summary = await ok('profile off');
      assert.match(summary, /^ +\+[\d.]+s +\d+ms +scripting, wheel event, slow-map:\d+ onWheel; most in slow-map:\d+ (?:onWheel|spin) /m);
      assert.match(summary, /^ +\+[\d.]+s +\d+ms +scripting, click event, slow-map:\d+ onHeavy; /m);
      assert.match(summary, /^Forced style and layout \(work a script waited for, reading a size or style\): \d+, \d+ms in all\n(?: +\d+x +\d+ms +slow-map:\d+ measure \((?:style|layout)\)\n?)+/m);
      // However many bursts the three wheel turns fall into on a busy machine, each is a step.
      const wheels = [...summary.matchAll(/^ +\+[\d.]+s +wheel\/scroll +[\d.]+s, (\d+) events?; busy \d+ms/gm)];
      assert.equal(wheels.reduce((sum, m) => sum + Number(m[1]), 0), 3, summary);
      const click = /^ +\+[\d.]+s +click +\d+ms to next paint \(input delay \d+ms, handlers (\d+)ms, presentation \d+ms\); busy \d+ms, longest task \d+ms/m.exec(summary);
      assert.ok(click && Number(click[1]) >= 100, summary);
      assert.match(summary, /Frames are counted as for a tab in front/);
      assert.doesNotMatch(summary, /otherTabWork|data:/, 'the other tab is left out');
      assert.match(await ok('modes'), /No modes are on/);
    } finally {
      await repl.runAs('prof-other', 'tab close data:');
    }
  });

  it('counts the frame a wheel scroll drew before the page heard of it', async () => {
    // No wheel listener: the browser scrolls and draws, and the page's scroll event comes a frame later.
    await ok('tab new data:text/html,<div style="height:8000px">tall</div>');
    await ok('mouse move 200 200');
    await ok('profile on');
    for (let i = 0; i < 4; i += 1) {
      await ok('mouse wheel 0 300');
      await ok('sleep 400');
    }
    const summary = await ok('profile off');
    const steps = [...summary.matchAll(/^ +\+[\d.]+s +wheel\/scroll .*$/gm)].map(m => m[0]);
    assert.equal(steps.length, 4, summary);
    for (const step of steps) assert.match(step, /frames [1-9]\d* drawn/, summary);
  });

  it('counts a click\'s own scroll into view in its step, not as a step of its own', async () => {
    await ok('tab new data:text/html,<div style="height:5000px"></div><button id=far onclick="this.textContent=1">far</button>');
    await ok('profile on');
    await ok('click #far');
    const summary = await ok('profile off');
    assert.match(summary, /^ +\+[\d.]+s +click +\d+ms to next paint \([^)]*\), the page scrolled; busy/m, summary);
    assert.doesNotMatch(summary, /wheel\/scroll/, summary);
  });

  it('ends a profile when its tab closes, and keeps what it recorded; --cpu adds the functions that ran longest', async () => {
    await ok(`tab new ${site.url}/slow-map?closing`);
    await ok('wait text 3000 layers');
    await ok('profile on --cpu');
    await ok('click #heavy');
    await ok('tab close');
    const shown = await waitFor(async () => {
      const output = (await repl.run('profile')).output;
      return /^Not profiling\. The last profile, from /.test(output) && output;
    }, 'the profile to end');
    assert.match(shown, /^Profiled http:\/\/127\.0\.0\.1:\d+\/slow-map\?closing for [\d.]+s, from .*, with a JS CPU profile$/m);
    assert.match(shown, /click event, slow-map:\d+ onHeavy/);
    assert.match(shown, /^JS CPU profile, by own time:\n +\d+ms +slow-map:\d+ (?:onHeavy|spin)$/m);
    // A timed profile whose tab closes answers with what it recorded. Closed by the browser, not the REPL,
    // which runs one command at a time.
    await ok(`tab new ${site.url}/slow-map?timed`);
    await ok('wait text 3000 layers');
    const timed = repl.run('profile on 30s');
    await new Promise(resolve => setTimeout(resolve, 500));
    const target = (await (await fetch(`${chrome.cdpUrl}/json/list`)).json()).find(t => t.url.endsWith('?timed'));
    await fetch(`${chrome.cdpUrl}/json/close/${target.id}`);
    const answer = await timed;
    assert.equal(answer.status, 'ok', answer.output);
    assert.match(answer.output, /^Profiling the selected tab for 30s\.\.\.\nProfiled http:\/\/127\.0\.0\.1:\d+\/slow-map\?timed for .*\nStopped early: the tab closed\.\n/);
    const usage = await repl.run('profile on 30');
    assert.equal(usage.status, 'error');
    assert.equal(usage.output, 'Error: profile on\'s time is in milliseconds, 1000 or more: 30 is 30ms; 30s for seconds');
  });

  it('hooks each page once, however often its tab is selected or watched', async () => {
    const start = repl.stdout.length;
    // Selected again, by this client and by others: each select must not hook it again.
    for (const client of ['once-a', 'once-b']) assert.equal((await repl.runAs(client, 'tab 127.0.0.1')).status, 'ok');
    await ok('tab 127.0.0.1');
    await ok('watch on');
    await ok('watch off');
    await ok('watch on');
    await ok('click #load');
    await waitFor(async () => /#\d+ GET 200 \S+\/api\/data/.test(await ok('watch')), 'the click and its request');
    assert.equal((await ok('watch 50')).match(/click button "Load"/g).length, 1, 'one step for one click');
    assert.equal((await ok('requests 50 /api/data')).match(/\/api\/data$/gm).length, 1, 'one entry for one request');
    await ok('click #noisy');
    await waitFor(async () => /boom-uncaught/.test(await ok('console 50')), 'the page error');
    assert.equal((await ok('console 50')).match(/hello-log/g).length, 1, 'one message for one console.log');
    const click = repl.run('click #alerter');
    await waitFor(() => /Dialog \[confirm\]: sure\?/.test(repl.stdout.slice(start)), 'the dialog');
    await ok('dialog accept');
    assert.equal((await click).status, 'ok');
    assert.equal(repl.stdout.slice(start).match(/Dialog \[confirm\]: sure\?/g).length, 1, 'one notice for one dialog');
  });

  it('marks the tab in front, as the user\'s tabs say, and never one a client uses', async () => {
    const { chromium } = require('playwright-core');
    // The user, at the browser: a connection that tells no tab it is in front, as pw-repl's own does not.
    const user = await chromium.connectOverCDP(chrome.cdpUrl, { noDefaults: true });
    try {
      const a = await user.contexts()[0].newPage();
      await a.goto(`${site.url}/?user-a`);
      const b = await user.contexts()[0].newPage();
      await b.goto(`${site.url}/?user-b`);
      const marked = async () => (await ok('tab')).split('\n').filter(l => /\(visible/.test(l)).map(l => (/\?user-[\w-]+/.exec(l) || [l.trim()])[0]);
      await a.bringToFront();
      assert.deepEqual(await marked(), ['?user-a']);
      await b.bringToFront();
      assert.deepEqual(await marked(), ['?user-b'], 'it follows the tab the browser shows');
      // An incognito window, opened as the user would (not through Playwright, which would tell its tabs
      // they are in front): its front tab is marked as well, and the one behind it is not.
      const browser = await user.newBrowserCDPSession();
      try {
        const { browserContextId } = await browser.send('Target.createBrowserContext');
        await browser.send('Target.createTarget', { url: `${site.url}/?user-incognito-back`, browserContextId });
        await browser.send('Target.createTarget', { url: `${site.url}/?user-incognito-front`, browserContextId });
        await waitFor(async () => (await marked()).includes('?user-incognito-front'), 'the incognito window\'s front tab');
        assert.deepEqual((await marked()).sort(), ['?user-b', '?user-incognito-front'], 'one in front in each window');
        await browser.send('Target.disposeBrowserContext', { browserContextId });
      } finally {
        await browser.detach();
      }
      // A tab a client uses is told it is in front, so that clicks in it work behind another: it is not asked.
      await ok('tab ?user-a');
      await ok('click #go');
      await b.bringToFront();
      await ok('click #go');
      assert.deepEqual(await marked(), ['?user-b']);
      await ok('tab ?user-b');
      assert.deepEqual(await marked(), [], 'selected, it is not asked');
    } finally {
      await user.close();
      await ok('tab 1');
    }
  });

  it('groups the tabs under their windows when there are several, and labels a window', async () => {
    assert.doesNotMatch(await ok('tab'), /^Window/m, 'one window: the listing as ever');
    const { chromium } = require('playwright-core');
    const user = await chromium.connectOverCDP(chrome.cdpUrl, { noDefaults: true });
    const browser = await user.newBrowserCDPSession();
    try {
      const { targetId } = await browser.send('Target.createTarget', { url: `${site.url}/?own-window`, newWindow: true });
      await waitFor(async () => /\?own-window/.test(await ok('tab')), 'the new window\'s tab');
      const fresh = (await repl.runAs('window-lister', 'window')).output;
      const [, n, i] = (/^Window (\d+): 1 tab, \[(\d+)\]$/m.exec(fresh) || []).map(Number);
      assert.ok(n > 1, 'the new window has a number of its own');
      assert.match((await repl.runAs('window-lister', `tab ${i}`)).output, /\?own-window/, 'window gives its sender the indexes tab <index> takes');
      for (const usage of ['window label 2', 'window foo']) assert.match((await repl.run(usage)).output, /Usage: window \[new \[--label <name>\] \[url\] \| close <n\|label> \| label <n> <name\|off>\]/, usage);
      assert.match(await ok(`window label ${n} docs`), new RegExp(`^Window ${n} is labeled docs$`, 'm'));
      const listing = await ok('tab');
      assert.match(listing, new RegExp(`^Window ${n}, docs:\\n {2}\\[\\d+\\] ${site.url}/\\?own-window`, 'm'), 'its tab under its labeled header');
      const indexes = listing.match(/^[* ] \[(\d+)\]/gm).map(line => Number(/\d+/.exec(line)[0]));
      assert.deepEqual(indexes.slice().sort((a, b) => a - b), indexes.map((_, i) => i), 'every index once');
      await ok(`window label ${n} off`);
      assert.match(await ok('window'), new RegExp(`^Window ${n}: 1 tab`, 'm'), 'the label is off');
      await browser.send('Target.closeTarget', { targetId });
      await waitFor(async () => !/\?own-window/.test(await ok('tab')), 'the window closing');
      assert.doesNotMatch(await ok('tab'), /^Window/m, 'one window again');
      assert.match((await repl.run(`window label ${n} docs`)).output, new RegExp(`No window ${n} is open now`));
    } finally {
      await browser.detach().catch(() => {});
      await user.close();
    }
  });

  it('opens a window, opens tabs in a window by its label, and closes a window of its own tabs only', async () => {
    const opened = await ok(`window new --label side ${site.url}/?side`);
    const n = Number(/^Window (\d+), side:$/m.exec(opened)?.[1]);
    assert.ok(n > 1, opened);
    assert.match(opened, /^\* \[\d+\] \S+\/\?side$/m, 'its tab, selected');
    assert.match((await repl.runAs('window-other', 'window')).output, new RegExp(`^Window ${n}, side: 1 tab`, 'm'), 'its label, for every client');
    // The page's own window.open is not the one used.
    await ok('eval window.open = () => { throw new Error("replaced") }; 0');
    assert.match(await ok(`tab new --window side ${site.url}/?second`), new RegExp(`^Window ${n}, side:\\n(?:.*\\n)*?\\* \\[\\d+\\] \\S+/\\?second`, 'm'), 'the tab, selected, in that window');
    assert.match(await ok('tab new --window 1'), /^New tab created in Window 1 and selected$/m, 'by number too');
    for (const [label, error] of [['two words', /one word/], ['7', /not a number/], ['"docs', /no quotes/], ['side', new RegExp(`Window ${n} is labeled side already`)]]) {
      assert.match((await repl.run(`window label 1 ${label}`)).output, error, label);
    }
    assert.match((await repl.run('tab new --window nowhere')).output, /No open window is labeled nowhere/, 'never the window Chrome picks');
    const refused = await repl.runAs('window-other', 'window close side');
    assert.equal(refused.status, 'error');
    assert.match(refused.output, /has tabs you did not open, so it is left open:\n.*\?side {2}\(opened by the prompt or an unnamed sender\)/, refused.output);
    assert.match((await repl.run('window close 1')).output, /has tabs you did not open/, 'the user\'s tabs are not its to close');
    assert.match(await ok('window close side'), new RegExp(`^Closed Window ${n}, side, with 2 tabs$`, 'm'));
    assert.doesNotMatch(await ok('window'), /side/, 'its label goes with it');
  });

  it('saves what was watched as commands that send --file runs again, values and all, a password as a variable', async () => {
    const path = require('path');
    const os = require('os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-repl-flow-'));
    const file = path.join(dir, 'flow.txt');
    try {
      await ok(`goto ${site.url}/flow`);
      assert.match(await ok('watch on'), /What is typed is recorded, except in password fields; --no-values leaves it out\./);
      await ok('click ".row:nth-of-type(2) button"');
      await ok('click ".row:nth-of-type(1) button"');
      await ok('fill [name=who] "-Ada  "');
      await ok('press [name=who] Enter');
      await ok('select #area Shipping');
      await ok('check #gift');
      await ok('fill #pw hunter2');
      await ok('click #show');
      await ok('fill #pw hunter3');
      await ok('fill #otp 424242');
      await ok('fill "x-card:nth-of-type(2) #qty" 3');
      await ok('select #plan pro-yearly');
      await ok('click "x-pair .target"');
      await ok('eval note.value = "two\\nlines"; note.dispatchEvent(new Event("change", { bubbles: true })); 0');
      await ok('click #route');
      await ok('click #next');
      await ok('wait load');
      await waitFor(async () => /navigate \S+\/other/.test(await ok('watch')), 'the last step');
      const steps = await ok('watch');
      assert.match(steps, /type textbox "Name" "-Ada  "/, 'what was typed, shown');
      assert.match(steps, /type textbox "Password" \(a password: not recorded\)/);
      assert.doesNotMatch(steps, /hunter|424242/, 'no secret, even once shown as text');
      // Each step's selector, quoted to paste into a command, or why it has none.
      assert.match(steps, /type textbox "Name" "-Ada  "\n +selector: 'role=textbox\[name\*="Name"\]'\n/);
      assert.match(steps, /click i "\+"[^\n]*\n +selector: \(none: not unique\)\n/);
      assert.match(await ok(`watch save ${file}`), /^Saved \d+ steps to \S+flow\.txt; 2 could not be written as commands[\s\S]*\{\{ PW_PASSWORD \}\}, \{\{ PW_CODE \}\}\.\nPW_PASSWORD=\.\.\. PW_CODE=\.\.\. pw-repl send --file/);
      const saved = fs.readFileSync(file, 'utf8');
      assert.equal(fs.statSync(file).mode & 0o777, 0o600, 'only the user reads what they typed');
      assert.doesNotMatch(saved, /hunter|424242/);
      const commands = saved.split('\n').filter(l => l && !l.startsWith('#'));
      assert.deepEqual(commands, [
        `goto ${site.url}/flow`,
        "click 'body > div:nth-of-type(2) > button'",
        "click 'body > div:nth-of-type(1) > button'",
        `fill 'role=textbox[name*="Name"]' "-Ada  "`,
        `press 'role=textbox[name*="Name"]' Enter`,
        `select 'role=combobox[name*="Area"]' "Shipping"`,
        `check 'role=checkbox[name*="Gift"]'`,
        `fill 'role=textbox[name*="Password"]' "{{ PW_PASSWORD }}"`,
        `click 'role=button[name*="Show"]'`,
        `fill 'role=textbox[name*="Password"]' "{{ PW_PASSWORD }}"`,
        `fill 'role=textbox[name*="Code"]' "{{ PW_CODE }}"`,
        `fill 'body > x-card:nth-of-type(2) #qty' "3"`,
        `select 'role=combobox[name*="Plan"]' "pro-yearly"`,
        `click 'role=button[name*="Route"]'`,
        `wait 'role=link[name*="Next"]' 30s`,
        `click 'role=link[name*="Next"]'`,
        'wait load',
      ]);
      assert.match(saved, /^# PW_PASSWORD=\.\.\. PW_CODE=\.\.\. pw-repl send --file flow\.txt runs it/m);
      assert.match(saved, /^# It needs PW_PASSWORD, PW_CODE set in the environment: what was typed into password fields/m, 'a one-time code is one too');
      assert.match(saved, /^# fill textbox "Note": what was typed has a line break/m);
      assert.match(saved, /^# select combobox "Plan" "Pro, billed yearly, [^"]*"\n/m, 'the label, for the reader');
      assert.match(saved, /^# click i "\+": no selector finds it alone/m, 'its place in its shadow root matches one in the host\'s children too');
      assert.match(saved, /^# the app went to \S+\/flow\/routed without loading a page$/m);
      assert.match((await repl.run(`watch save ${file}`)).output, /exists already/);
      // Run again on a fresh page, it ends where the watched steps did, the cart and form as they were.
      await ok(`goto ${site.url}/flow`);
      const lines = saved.split('\n');
      const beforeLeaving = path.join(dir, 'stay.txt');
      fs.writeFileSync(beforeLeaving, lines.slice(0, lines.findIndex(l => l === `wait 'role=link[name*="Next"]' 30s`)).join('\n'));
      const unset = await sendFile(beforeLeaving);
      assert.equal(unset.status, 1);
      assert.match(unset.output, /stopped at line \d+ of \S+stay\.txt \(fill 'role=textbox\[name\*="Password"\]' "\{\{ PW_PASSWORD \}\}"\): PW_PASSWORD is not set/);
      await ok(`goto ${site.url}/flow`);
      // Escaped as double quotes read it, and shown nowhere: the REPL shows the line as written.
      const secret = 'pa"ss\\word 9';
      const shown = repl.stdout.length;
      const run = await sendFile(beforeLeaving, { PW_PASSWORD: secret, PW_CODE: '555111' });
      assert.equal(run.status, 0, run.output);
      assert.match(repl.stdout.slice(shown), /fill 'role=textbox\[name\*="Password"\]' "\{\{ PW_PASSWORD \}\}"/);
      assert.doesNotMatch(repl.stdout.slice(shown) + run.output, /pa"ss|555111/);
      assert.equal(await ok('eval JSON.stringify([pw.value, otp.value])'), JSON.stringify([secret, '555111']));
      const literal = path.join(dir, 'literal.txt');
      fs.writeFileSync(literal, 'eval "{{ PW_PASSWORD }}" === pw.value\neval "{{ PW_NOPE }}".length\n');
      assert.match((await sendFile(literal, { PW_PASSWORD: secret })).output, /stopped at line 2 of \S+ \(eval "\{\{ PW_NOPE \}\}"\.length\): PW_NOPE is not set/);
      assert.match((await sendFile(literal, { PW_PASSWORD: secret, PW_NOPE: 'x' })).output, /^true$\n[\s\S]*^1$/m, 'a variable in a JS string');
      assert.match((await sendFile(literal, {}, ['--no-vars'])).output, /^false$\n[\s\S]*^13$/m, '--no-vars sends it as written');
      assert.equal(await ok('eval JSON.stringify(out.textContent)'), '"Hose,Trowel|entered:-Ada  "', 'the spaces typed too');
      assert.equal(await ok('eval [area.value, gift.checked, document.querySelectorAll("x-card")[1].shadowRoot.querySelector("#qty").value, plan.value, location.pathname].join()'), 'Shipping,true,3,pro-yearly,/flow/routed');
      const all = await sendFile(file, { PW_PASSWORD: secret, PW_CODE: '555111' });
      assert.equal(all.status, 0, all.output);
      assert.match(await ok('info'), /\/other/);
      // --no-values: the step, and a variable for what was typed.
      await ok('watch off');
      await ok(`goto ${site.url}/flow`);
      await ok('watch on --no-values');
      await ok('fill [name=who] Grace');
      await waitFor(async () => /type textbox "Name"/.test(await ok('watch')), 'the typing');
      assert.doesNotMatch(await ok('watch'), /Grace/);
      await ok(`watch save ${path.join(dir, 'none.txt')}`);
      const none = fs.readFileSync(path.join(dir, 'none.txt'), 'utf8');
      assert.match(none, /^fill 'role=textbox\[name\*="Name"\]' "\{\{ PW_NAME \}\}"$/m);
      assert.match(none, /^# It needs PW_NAME set in the environment: what was typed into fields \(watch on --no-values\)/m);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('saves an app\'s own routing as comments, a field changed again as one fill, and a click on a label once', async () => {
    const path = require('path');
    const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'pw-repl-app-'));
    const file = path.join(dir, 'app.txt');
    try {
      await ok(`goto ${site.url}/app`);
      await ok('watch on');
      // A date picker stepping through days, the app changing its URL between two of them.
      await ok('fill #day 2026-10-19');
      await ok('eval history.replaceState(null, "", "/app?day=19"); 0');
      await ok('fill #day 2026-10-20');
      await ok('fill #day 2026-10-21');
      await ok('click #search');
      await ok('click #filter');
      // Each label passes the click on to its control.
      await ok('click "text=Native"');
      await ok('click "text=Four"');
      await waitFor(async () => /click checkbox "Four stars"/.test(await ok('watch')), 'the last click');
      assert.match(await ok('watch'), /click label "Native"|check checkbox "Native"/);
      await ok(`watch save ${file}`);
      const saved = fs.readFileSync(file, 'utf8');
      assert.deepEqual(saved.split('\n').filter(l => l && !l.startsWith('#')), [
        `goto ${site.url}/app`,
        `wait 'role=textbox[name*="Day"]' 30s`,
        `fill 'role=textbox[name*="Day"]' "2026-10-21"`,
        `click 'role=button[name*="Search"]'`,
        `wait 'role=button[name*="Filter"]' 30s`,
        `click 'role=button[name*="Filter"]'`,
        `wait 'role=checkbox[name*="Native"]' 30s`,
        `check 'role=checkbox[name*="Native"]'`,
        `click 'role=checkbox[name*="stars"]'`,
      ]);
      assert.equal(saved.match(/^# type /gm).length, 1, 'no comment for a value changed again');
      assert.match(saved, /^# the app went to \S+\/app\/search\?f=1&page=1 without loading a page$/m);
      // Run again, it ends where the watched steps did: the filter applied once, each box checked once.
      await ok('watch off');
      await ok(`goto ${site.url}/other`);
      const run = await sendFile(file);
      assert.equal(run.status, 0, run.output);
      assert.equal(await ok('eval [day.value, location.pathname + location.search, native.checked, four.getAttribute("aria-checked")].join()'),
        '2026-10-21,/app/search?f=1&page=1,true,true');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('saves an element by its role and a piece of its name that finds it alone, and a made-up id last', async () => {
    const path = require('path');
    const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'pw-repl-picker-'));
    const file = path.join(dir, 'picker.txt');
    try {
      await ok(`goto ${site.url}/picker`);
      await ok('watch on');
      await ok('fill role=combobox Cancun');
      await ok('click "#radix-vue-combobox-option-v-0-17-4"');
      await ok('click "label:has-text(\'4 Stars\') button"');
      await ok('click "a[href=\'#one\']"');
      await ok('click "a[href=\'#two\']"');
      await ok('click "button >> nth=2"');
      await ok('click "button >> nth=3"');
      await ok('click #ember1234');
      await waitFor(async () => /click span/.test(await ok('watch')), 'the last click');
      await ok(`watch save ${file}`);
      const saved = fs.readFileSync(file, 'utf8');
      assert.deepEqual(saved.split('\n').filter(l => l && !l.startsWith('#') && !l.startsWith('wait ')), [
        `goto ${site.url}/picker`,
        `fill 'role=combobox[name*="Where to?"]' "Cancun"`,
        `click 'role=option[name*="Quintana Roo, Mexico"]'`,
        `click 'role=checkbox[name*="4 Stars"]'`,
        `click 'role=link[name*="From $171"]'`,
        `click 'role=link[name*="Hotel Plaza Caribe"]'`,
        `click "role=button[name*=\\"Don't say \\\\\\"hi\\\\\\"\\"]"`,
        `click 'button:text-is("Go")'`,
        `click '#ember1234'`,
      ]);
      // Run again, each finds what was clicked.
      await ok('watch off');
      await ok(`goto ${site.url}/picker`);
      const run = await sendFile(file);
      assert.equal(run.status, 0, run.output);
      assert.equal(await ok('eval out.textContent'), 'typed;cancun;4 stars;one;two;quotes;go;made-up;');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('records a click on a label that names its control as the label, and says which of the elements alike it was', async () => {
    const path = require('path');
    const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'pw-repl-cards-'));
    const file = path.join(dir, 'cards.txt');
    try {
      await ok(`goto ${site.url}/cards`);
      await ok('watch on');
      // The third card's label checks the first card's radio: its for= names the first id of the page's three.
      await ok('click "section:nth-of-type(3) label >> text=Bed and Breakfast"');
      await ok('click "section:nth-of-type(2) [aria-label=\'Half Board\']"');
      await ok('click "section:nth-of-type(3) [aria-label=\'More information\']"');
      await ok('click "text=Sea view"');
      const done = 'Bed and Breakfast 1;Half Board 2;info 3;sea true;';
      assert.equal(await ok('eval out.textContent'), done);
      await waitFor(async () => /click label "Sea view"/.test(await ok('watch')), 'the last click');
      const steps = (await ok('watch')).split('\n').filter(l => / click /.test(l)).map(l => l.replace(/^\S+ /, ''));
      assert.deepEqual(steps, [
        'click label "Bed and Breakfast -$60" (under "Deluxe Room")',
        'click radio "Half Board" (under "Premium Room", 2 of 2)',
        'click button "More information" (under "Deluxe Room")',
        'click label "Sea view"',
      ], 'the label clicked, not the radio it checked; a button in a label is its own');
      await ok(`watch save ${file}`);
      const saved = fs.readFileSync(file, 'utf8');
      assert.match(saved, /^# click radio "Half Board" \(under "Premium Room", 2 of 2\)$/m);
      assert.doesNotMatch(saved, /^check /m, 'the label\'s click, not the check it caused too');
      // Run again, the third card's label checks the first card's radio, as it did.
      await ok('watch off');
      await ok(`goto ${site.url}/cards`);
      const run = await sendFile(file);
      assert.equal(run.status, 0, run.output);
      assert.equal(await ok('eval out.textContent'), done);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('names each field\'s variable once, apart from another field\'s, the shell\'s and pw-repl\'s own', async () => {
    const path = require('path');
    const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'pw-repl-vars-'));
    const file = path.join(dir, 'vars.txt');
    // Two fields labelled Password, in a form, one labelled as a pw-repl setting is named, one as a shell
    // variable is, one with a label in Spanish, and one with no label, id or name.
    const fields = `<form onsubmit="event.preventDefault(); document.title = 'sent'"><label>Password <input type="password" id="p1"></label><label>Password <input type="password" id="p2"></label><button>Go</button></form>
<label>Socket <input id="sock"></label><label>User <input id="user"></label><label>Contraseña <input id="es"></label><div><input></div>`;
    try {
      await ok(`goto ${site.url}/other`);
      await ok(`eval document.body.innerHTML = ${JSON.stringify(fields)}; 0`);
      await ok('watch on --no-values');
      await ok('fill #p1 one');
      await ok('fill #p2 two');
      await ok('fill #p1 one');
      await ok('fill #sock three');
      await ok('fill #user four');
      await ok('fill #es five');
      await ok('fill "div > input" six');
      // The form's submit is the Enter's: the click on Go the browser sends for it is not a step.
      await ok('press #p2 Enter');
      await waitFor(async () => /press textbox "Password" \(2 of 2\) Enter/.test(await ok('watch')), 'the Enter, on the second of two fields named alike');
      assert.equal(await ok('eval document.title'), 'sent');
      assert.equal((await ok('watch')).match(/type textbox/g).length, 7);
      assert.doesNotMatch(await ok('watch'), /click button "Go"/);
      assert.match(await ok(`watch save ${file}`), /\{\{ PW_PASSWORD \}\}, \{\{ PW_PASSWORD_2 \}\}, \{\{ PW_SOCKET_2 \}\}, \{\{ PW_USER \}\}, \{\{ PW_CONTRASE_A \}\}, \{\{ PW_TEXT \}\}\./);
      const saved = fs.readFileSync(file, 'utf8');
      assert.deepEqual(saved.split('\n').filter(l => l.startsWith('fill')), [
        `fill '#p1' "{{ PW_PASSWORD }}"`,
        `fill '#p2' "{{ PW_PASSWORD_2 }}"`,
        `fill '#p1' "{{ PW_PASSWORD }}"`,
        `fill 'role=textbox[name*="Socket"]' "{{ PW_SOCKET_2 }}"`,
        `fill 'role=textbox[name*="User"]' "{{ PW_USER }}"`,
        `fill 'role=textbox[name*="Contraseña"]' "{{ PW_CONTRASE_A }}"`,
        `fill 'body > div > input' "{{ PW_TEXT }}"`,
      ], 'the same field again keeps its name; another field with the same one is numbered');
      assert.match(saved, /^press '#p2' Enter$/m);
      assert.doesNotMatch(saved, /^click/m);
      assert.match(saved, /^# It needs PW_PASSWORD, PW_PASSWORD_2, PW_SOCKET_2, PW_USER, PW_CONTRASE_A, PW_TEXT set/m);
      await ok('watch off');
      // Run on the page as it was, with decoys for the names a field must not take: the shell's USER, and
      // pw-repl's own PW_SOCKET (send has -e, so it is not used to find the REPL).
      const lines = saved.split('\n').filter(l => !l.startsWith('goto'));
      const replay = path.join(dir, 'replay.txt');
      fs.writeFileSync(replay, lines.join('\n'));
      await ok(`eval document.body.innerHTML = ${JSON.stringify(fields)}; 0`);
      const values = { PW_PASSWORD: 'v1', PW_PASSWORD_2: 'v2', PW_SOCKET_2: 'v3', PW_USER: 'v4', PW_CONTRASE_A: 'v5', PW_TEXT: 'v6' };
      const run = await sendFile(replay, { ...values, USER: 'shell-user', PW_SOCKET: '/nonexistent/decoy.sock' });
      assert.equal(run.status, 0, run.output);
      assert.equal(await ok('eval [...document.querySelectorAll("input")].map(i => i.value).join()'), 'v1,v2,v3,v4,v5,v6');
      // One command takes them too, quoted as the shell would leave it, and shown as written.
      const secret = 'it\'s "q" \\b x';
      const shown = repl.stdout.length;
      const one = await pwSend(['fill', '#p1', '{{ PW_PASSWORD }}'], { PW_PASSWORD: secret });
      assert.equal(one.status, 0, one.output);
      assert.match(repl.stdout.slice(shown), /fill #p1 "\{\{ PW_PASSWORD \}\}"/);
      assert.doesNotMatch(repl.stdout.slice(shown) + one.output, /it's/);
      assert.equal(await ok('eval p1.value'), secret);
      const unset = await pwSend(['fill', '#p1', '{{ PW_NOPE }}']);
      assert.equal(unset.status, 64);
      assert.match(unset.output, /PW_NOPE is not set/);
      assert.equal(await ok('eval p1.value'), secret, 'nothing was sent');
      assert.match((await pwSend(['--no-vars', 'eval', '"{{ PW_NOPE }}".length'])).output, /^13$/m);
      // A page's own braces, and a name not PW_'s, are typed as written: HOME is set, and stays out.
      const template = await pwSend(['fill', '#p1', 'Hi {{ name }}, {{ HOME }}'], { PW_PASSWORD: secret });
      assert.equal(template.status, 0, template.output);
      assert.equal(await ok('eval p1.value'), 'Hi {{ name }}, {{ HOME }}');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('watches the next tab someone opens, from its first page', async () => {
    const { chromium } = require('playwright-core');
    const person = await chromium.connectOverCDP(chrome.cdpUrl);
    try {
      assert.match(await ok('watch on --next-tab ?wanted'), /^Waiting to watch the next tab that opens with a URL containing \?wanted: /);
      assert.match(await ok('modes'), /^Waiting to watch the next tab that opens with a URL containing \?wanted \(watch off stops waiting\)/);
      const other = await person.contexts()[0].newPage();
      await other.goto(`${site.url}/?not-this-one`);
      const wanted = await person.contexts()[0].newPage();
      await wanted.goto(`${site.url}/?wanted`);
      await waitFor(async () => /\?wanted$/m.test(await ok('info').then(t => t.split('\n')[0])), 'the wanted tab to be selected', 20000);
      await wanted.click('#go');
      let trail = '';
      await waitFor(async () => /click button "Go"/.test(trail = await ok('watch')), 'the click in the new tab');
      assert.match(trail, /^\S+ navigate \S+\/\?wanted$/m, 'from its first page');
      assert.doesNotMatch(trail, /about:blank|not-this-one/);
      // Its first page can load before the watch is ready; its body is kept all the same.
      const first = trail.match(/#(\d+) GET 200 \S+\/\?wanted$/m)[1];
      await wanted.goto(`${site.url}/other?wanted`);
      assert.match(await ok(`body ${first}`), /\(text\/html, \d+ bytes\)\n[\s\S]*<title>Fixture<\/title>/);
      assert.doesNotMatch(await ok('modes'), /Waiting to watch/, 'it waits for one tab only');
      await ok('tab not-this-one');
      assert.match(await ok('watch'), /^Not watching the selected tab\./, 'a tab that is not it is left alone');
      await ok('tab ?wanted');
      await ok('watch off');
      await ok('watch on --next-tab');
      await repl.runAs('cli-own', `tab new ${site.url}/?own-tab`);
      assert.match(await ok('modes'), /Waiting to watch the next tab/, 'a tab a client opens with tab new is its own, not someone\'s');
      assert.match(await ok('watch off'), /^Stopped waiting to watch a new tab/);
      await repl.runAs('cli-waiting', 'watch on --next-tab ?never');
      const waiting = await repl.runAs('cli-waiting', 'watch new');
      assert.equal(waiting.status, 'ok', waiting.output);
      assert.match(waiting.output, /^Waiting to watch the next tab that opens with a URL containing \?never \(watch on --next-tab\); it is selected once it opens/);
      await repl.runAs('cli-waiting', 'watch off');
    } finally {
      await person.close();
      for (const part of ['not-this-one', '?wanted', '?own-tab']) await repl.run(`tab close ${part}`);
      await ok('tab 1');
    }
  });

  it('watches a tab a link opens from its first request, and lists each page\'s under its own step', async () => {
    await ok('eval document.body.insertAdjacentHTML("beforeend", \'<a id="popup" href="/other?popup" target="_blank">New tab</a>\'); "added"');
    await ok('watch on --next-tab ?popup');
    await ok('click #popup');
    await waitFor(async () => /\?popup$/m.test((await ok('info')).split('\n')[0]), 'the new tab to be selected', 20000);
    let listed = '';
    await waitFor(async () => /#1 \S+ GET 200 \d+ms document \S+\/other\?popup$/m.test(listed = await ok('requests --all')), 'its document request', 20000);
    assert.match(listed, /--- the page loads \S+\/other\?popup\n#1 /, 'from its first page, numbered first');
    await ok('reload');
    let trail = '';
    await waitFor(async () => (trail = await ok('watch')).match(/navigate \S+\/other\?popup/g)?.length === 2, 'the reload\'s step', 20000);
    assert.match(trail, /navigate \S+\/other\?popup\n +#1 GET 200 \S+\/other\?popup\n\S+ navigate \S+\/other\?popup\n +#\d+ GET 200 \S+\/other\?popup$/m, 'each document under its own navigate step');
  });

  it('waits for one next tab at a time, and leaves another client\'s wait to it', async () => {
    const as = async (client, command) => {
      const result = await repl.runAs(client, command);
      assert.equal(result.status, 'ok', `${client}: ${command}\n${result.output}`);
      return result.output;
    };
    await as('wait-a', 'watch on --next-tab ?never-a');
    const second = await repl.runAs('wait-b', 'watch on --next-tab ?never-b');
    assert.equal(second.status, 'error');
    assert.match(second.output, /^Error: Waiting to watch the next tab that opens with a URL containing \?never-a already, for wait-a: one at a time\. modes shows it/);
    assert.match(await ok('modes'), /\?never-a \(watch off stops waiting\), for wait-a/, 'the first still waits');
    assert.match(await as('wait-b', 'watch off'), /^Waiting to watch the next tab that opens with a URL containing \?never-a, for wait-a, is left on: watch off stops only your own/);
    assert.match(await ok('modes'), /\?never-a \(watch off stops waiting\), for wait-a/);
    await as('wait-a', 'watch on --next-tab ?again-a');
    assert.match(await ok('modes'), /\?again-a \(watch off stops waiting\), for wait-a/, 'its own client may change it');
    assert.match(await as('wait-a', 'watch off'), /^Stopped waiting to watch a new tab/);
    await as('wait-b', 'watch on --next-tab ?never-b');
    assert.match(await ok('modes'), /\?never-b \(watch off stops waiting\), for wait-b/, 'once it is off, another may wait');
  });

  it('watches what happens in a tab, with the requests each step caused', async () => {
    assert.match(await ok('watch'), /^Not watching the selected tab\.\n\n +watch on +record/);
    await ok('watch on');
    assert.match(await ok('watch'), /^Watching the selected tab since \S+: nothing has happened yet\n[\s\S]*watch off/);
    await ok('fill #name secret-value');
    await ok('fill #pw hunter2');
    await ok('click #load');
    let trail = '';
    await waitFor(async () => /#\d+ GET 200 \S+\/api\/data/.test(trail = await ok('watch')), 'the click and its request');
    assert.match(trail, /type textbox "Name" "secret-value"\n/, 'what was typed');
    assert.match(trail, /type textbox "Password" \(a password: not recorded\)\n/);
    assert.match(trail, /click button "Load"\n +selector: 'role=button\[name\*="Load"\]'\n +#\d+ GET 200 \S+\/api\/data/);
    assert.match(trail, /watch save <file> +save them as commands/);
    assert.doesNotMatch(trail, /hunter2/);
    await ok(`goto ${site.url}/`);
    await waitFor(async () => /navigate http/.test(await ok('watch')), 'the navigation');
    await ok('click #go');
    await waitFor(async () => /click button "Go"/.test(await ok('watch')), 'a click after navigating');
    await ok('click #pw');
    await ok('click #typed');
    await ok('eval window.__pwReplWatch(JSON.stringify({ action: "navigate", target: "forged-navigation" }))');
    await ok('eval window.__pwReplWatch(JSON.stringify({ action: "click", target: "forged-click", t: 0 }))');
    await waitFor(async () => /forged-click/.test(trail = await ok('watch 50')), 'the page-sent click');
    assert.doesNotMatch(trail, /click textbox "Password"|my private draft|forged-navigation/);
    assert.match(trail, /click p\n/, 'an editable area is named by role only');
    assert.doesNotMatch(trail, /00:00:00\.000/, 'the page cannot set the time');
    await ok('watch off');
    await ok('click #load');
    await new Promise(r => setTimeout(r, 300));
    assert.equal((await ok('watch 50')).match(/click button "Load"/g).length, 1);
    assert.match(await ok('watch 50'), /\[watch is off\]/);
    const bare = await ok('watch');
    assert.match(bare, /^Not watching the selected tab; \d+ steps recorded before watch off:\n/);
    assert.match(bare, /click button "Load"[\s\S]*\n\n +watch <n> [^\n]*\n +watch save <file> [^\n]*\n +watch on \[--changes\] \[--live\] +record again$/);
  });

  it('keeps the bodies of what a watch shows, after the tab navigates', async () => {
    await ok(`tab new ${site.url}/?kept-bodies`);
    const lastApiCall = async () => {
      let last = '';
      await waitFor(async () => / 200 .*\/api\/data$/.test(last = (await ok('requests /api/data')).trim().split('\n').pop()), 'the request');
      return last.match(/#\d+/)[0];
    };
    await ok('click #load');
    const unwatched = await lastApiCall();
    await ok(`goto ${site.url}/other`);
    const dropped = await repl.run(`body ${unwatched}`);
    assert.equal(dropped.status, 'error');
    assert.match(dropped.output, /not available: .*a watched tab keeps them as they arrive/);
    await ok('back');
    await ok('watch on');
    await ok('click #load');
    const watched = await lastApiCall();
    await ok(`goto ${site.url}/other`);
    assert.match(await ok(`body ${watched}`), /GET 200 \S+\/api\/data \(application\/json, 13 bytes\)\n\{\n  "real": true\n\}/);
    // A page that navigates as soon as a request answers, as after a login: it is never reported finished.
    await ok('back');
    await ok('eval fetch("/api/data").then(r => r.json()).then(() => { location.href = "/other?after-fetch"; }); 0');
    await waitFor(async () => /after-fetch/.test(await ok('info')), 'the navigation');
    const left = (await ok('requests /api/data')).trim().split('\n').pop().match(/#\d+/)[0];
    assert.match(await ok(`body ${left}`), /GET 200 \S+\/api\/data \(application\/json, 13 bytes\)\n\{\n  "real": true\n\}/);
    // With a highlight drawn first: the session it uses resets the setting that keeps them as it detaches.
    await ok('back');
    await ok('highlight #load');
    await ok('eval fetch("/api/data").then(r => r.json()).then(() => { location.href = "/other?after-highlight"; }); 0');
    await waitFor(async () => /after-highlight/.test(await ok('info')), 'the navigation');
    const highlighted = (await ok('requests /api/data')).trim().split('\n').pop().match(/#\d+/)[0];
    assert.match(await ok(`body ${highlighted}`), /GET 200 \S+\/api\/data \(application\/json, 13 bytes\)\n\{\n  "real": true\n\}/, 'kept after a highlight too');
    await ok('watch off');
    await ok('tab close');
  });

  it('records typing before the step that follows it, and names a select by its label', async () => {
    await ok('reload');
    await ok('watch on');
    await ok('fill #name Ada');
    await ok('select #color Blue');
    let trail = '';
    await waitFor(async () => /select combobox/.test(trail = await ok('watch')), 'the select');
    assert.match(trail, /type textbox "Name" "Ada"\n +selector: .*\n\S+ select combobox "Color" "Blue"/);
    await ok('watch off');
  });

  it('records typing once it pauses, and Enter and Escape, with what was typed but no password', async () => {
    await ok('watch on');
    assert.match(await ok('watch'), /: nothing has happened yet\n/, 'watch on after watch off starts a new recording');
    assert.equal(await ok('watch new'), 'Watching; nothing has happened yet');
    await ok('watch new');
    await ok('type #name abc');
    await new Promise(r => setTimeout(r, 900));
    await ok('type #name def');
    await ok('press #name Enter');
    await ok('press Escape');
    await ok('type #pw hunter2');
    await ok('press #pw Enter');
    await ok('press #go Enter');
    let trail = '';
    await waitFor(async () => /press/.test(trail = (trail + '\n' + await ok('watch new'))) && /Escape/.test(trail), 'the key presses');
    await new Promise(r => setTimeout(r, 900));
    trail += '\n' + await ok('watch new');
    assert.equal(trail.match(/type textbox "Name"/g).length, 2, trail);
    assert.match(trail, /type textbox "Name" "abc"\n/);
    assert.match(trail, /type textbox "Name" "abcdef"\n +selector: .*\n\S+ press textbox "Name" Enter/, 'typing is recorded before the Enter that ends it, with the whole value');
    assert.match(trail, /press \S+.* Escape/);
    assert.match(trail, /type textbox "Password" \(a password: not recorded\)\n +selector: .*\n\S+ press textbox "Password" Enter/);
    assert.doesNotMatch(trail, /hunter2|fill textbox "Name"/);
    assert.doesNotMatch(trail, /press button/, 'Enter on a button is left to the click it causes');
    await ok('watch off');
  });

  it('shows only new steps with watch new, and requests that came after a step was read', async () => {
    await ok('watch on');
    assert.equal(await ok('watch new'), 'Watching; nothing has happened yet');
    await ok('route **/api/slow 200 {"slow":true}');
    await ok('eval document.querySelector("#load").onclick = () => setTimeout(() => fetch("/api/slow"), 400)');
    await ok('click #load');
    let first = '';
    await waitFor(async () => /click button "Load"/.test(first = await ok('watch new')), 'the click');
    assert.doesNotMatch(first, /api\/slow/);
    let late = '';
    await waitFor(async () => /api\/slow/.test(late = await ok('watch new')), 'the late request');
    assert.match(late, /click button "Load" \(continued\)\n +#\d+ GET 200 faked \S+\/api\/slow/);
    assert.equal(await ok('watch new'), 'No new steps');
    await ok('eval document.querySelector("#load").onclick = () => fetch("/api/held"); "set"');
    await ok('click #load');
    let pending = '';
    await waitFor(async () => /api\/held/.test(pending = await ok('watch new')), 'the held request');
    assert.match(pending, /#\d+ GET pending \S+\/api\/held/);
    await ok('eval fetch("/api/release").then(() => "released")');
    let answered = '';
    await waitFor(async () => /api\/held/.test(answered = await ok('watch new')), 'its answer');
    assert.match(answered, /click button "Load" \(continued\)\n +#\d+ GET 200 \S+\/api\/held/, 'a request shown pending is shown again once answered');
    assert.equal(await ok('watch new'), 'No new steps');
    await ok('route off **/api/slow');
    await ok('reload');
    await ok('watch off');
  });

  it('waits beside the queue with watch new --wait, and answers with the step\'s late requests', async () => {
    const off = await repl.run('watch new --wait 5s');
    assert.equal(off.status, 'error');
    assert.match(off.output, /^Error: Not watching the selected tab; watch on starts it/, 'refused at once with no watch on');
    await ok('watch on');
    await ok('route **/api/slow 200 {"slow":true}');
    await ok('eval document.querySelector("#load").onclick = () => setTimeout(() => fetch("/api/slow"), 400)');
    const start = repl.stdout.length;
    let answered = false;
    const waiting = repl.run('watch new --wait 20s').then(result => { answered = true; return result; });
    // Commands run while it waits: another client's, and the waiting client's own.
    assert.match((await repl.runAs('beside-wait', 'help watch')).output, /new --wait <time>/);
    assert.match(await ok('info'), /URL:/);
    assert.equal(answered, false, 'nothing has happened yet');
    await ok('click #load');
    const result = await waiting;
    assert.equal(result.status, 'ok', result.output);
    assert.match(result.output, /^\S+ click button "Load"\n[\s\S]*#\d+ GET 200 faked \S+\/api\/slow/, 'the request that began after the click is under it');
    assert.match(repl.stdout.slice(start), /\[server\] watch new --wait 20s\n\S+ click button "Load"/, 'the pane shows the answer under the command again');
    assert.equal(await ok('watch new'), 'No new steps', 'it moved watch new\'s place');
    assert.equal(await ok('watch new --wait 300'), 'No new steps', 'nothing within its time');
    const gaveUp = await pwSend(['-t', '1s', 'watch new --wait 10s']);
    assert.equal(gaveUp.status, 2, gaveUp.output);
    await waitFor(() => /watch new --wait 10s: cancelled, its sender gave up/.test(repl.stdout.slice(start)), 'the pane to say it was cancelled');
    await ok('route off **/api/slow');
    await ok('watch off');
  });

  it('adds what each step changed on screen with watch on --changes, without field values', async () => {
    await ok('reload');
    await ok('watch on --changes');
    await ok('watch new');
    await ok('type #name zzz-typed');
    await new Promise(r => setTimeout(r, 2000));
    const typed = await ok('watch new');
    assert.match(typed, /type textbox "Name" "zzz-typed"/);
    assert.doesNotMatch(typed, /^ +[+~-] .*zzz-typed/m, 'a field\'s value is not a change');
    await ok('click #go');
    let trail = '';
    await waitFor(async () => /Hello/.test(trail += '\n' + await ok('watch new')), 'the change the click made', 6000);
    assert.match(trail, /click button "Go"(?: \(continued\))?\n(?: +selector: .*\n)? +[+~] .*Hello zzz-typed/);
    await ok('watch on');
    await ok('click #go');
    await new Promise(r => setTimeout(r, 1500));
    assert.doesNotMatch(await ok('watch new'), /^ +[+~-] /m, 'plain watch on shows no changes');
    await ok('watch off');
  });

  it('never names a step from the text of an editable area', async () => {
    await ok('reload');
    await ok('watch on');
    await ok('watch new');
    await ok('eval document.activeElement.blur()');
    await ok('press Escape');
    await ok('click body');
    let trail = '';
    await waitFor(async () => /Escape/.test(trail += '\n' + await ok('watch new')) && /click/.test(trail), 'the Escape and the click');
    assert.match(trail, /press page Escape/);
    assert.doesNotMatch(trail, /my private draft/);
    await ok('watch off');
  });

  it('leaves out text typed into an editable area with --changes', async () => {
    await ok('reload');
    await ok('watch on --changes');
    await ok('watch new');
    await ok('click #typed');
    await ok('type #composer CESECRET');
    await new Promise(r => setTimeout(r, 1500));
    await ok('fill #name Kim');
    await ok('click #go');
    let trail = '';
    await waitFor(async () => /Hello Kim/.test(trail += '\n' + await ok('watch new')), 'the change the click made', 6000);
    assert.match(trail, /type div "my private draftCESECRET"\n/, `the typing is recorded:\n${trail}`);
    assert.doesNotMatch(trail, /^ +[+~-] .*(?:CESECRET|my private draft)/m, 'nor is what an editable area holds');
    await ok('watch off');
  });

  it('shows changes on every plain watch, and leaves watch new its own place', async () => {
    await ok('reload');
    await ok('watch on --changes');
    await ok('watch new');
    await ok('fill #name Quinn');
    await ok('click #go');
    await waitFor(async () => /Hello Quinn/.test(await ok('watch')), 'the change', 6000);
    assert.match(await ok('watch'), /Hello Quinn/, 'shown again');
    const fresh = await ok('watch new');
    assert.match(fresh, /click button "Go"/, 'plain watch did not mark it read');
    assert.match(fresh, /Hello Quinn/);
    assert.doesNotMatch(await ok('watch new'), /Hello Quinn/);
    await ok('watch off');
  });

  it('prints each step as it happens with watch on --live', async () => {
    await ok('reload');
    assert.match(await ok('watch on'), /watch on --live also prints each step/);
    assert.match(await ok('watch on --live'), /Each step prints here once it settles/);
    const start = repl.stdout.length;
    await ok('click #load');
    await waitFor(() => /\[watch\] \S+ click button "Load"\n {8}\s+selector: 'role=button\[name\*="Load"\]'\n {8}\s+#\d+ GET 200 \S+\/api\/data/.test(repl.stdout.slice(start)), 'the step with its request', 6000);
    await ok('click #go');
    await ok('click #load');
    await waitFor(() => /\[watch\] \S+ click button "Go"[\s\S]*\[watch\] \S+ click button "Load"/.test(repl.stdout.slice(start)), 'a step ended by the next one, then that one', 6000);
    assert.match(await ok('watch'), /^Watching the selected tab since \S+ \(live\): /);
    assert.match(await ok('watch off'), /; \d+ steps recorded \(watch shows them\)$/);
    const after = repl.stdout.length;
    await ok('click #go');
    await new Promise(r => setTimeout(r, 1500));
    assert.doesNotMatch(repl.stdout.slice(after), /\[watch\]/, 'nothing prints once watch is off');
  });

  it('prints live steps with their changes, outside any command\'s answer', async () => {
    await ok('reload');
    assert.match(await ok('watch off'), /^Not watching the selected tab\.$/, 'watch off when not watching says so');
    await ok('watch on --changes --live');
    const start = repl.stdout.length;
    await ok('fill #name Pat');
    await ok('click #go');
    const answer = await ok('sleep 2500');
    assert.doesNotMatch(answer, /\[watch/, 'not part of the answer to the command running then');
    await waitFor(() => /\[watch\] \S+ click button "Go"(?:\n {8}.*)*?\n {8} +[+~] .*Hello Pat/.test(repl.stdout.slice(start)), 'the step with its change', 6000);
    await ok('watch off');
  });

  it('names the tab of a live step when it is not the selected one', async () => {
    await ok('reload');
    await ok('watch on --live');
    await ok('eval setTimeout(() => document.querySelector("#go").click(), 1000); "later"');
    await ok(`tab new ${site.url}/?elsewhere`);
    const start = repl.stdout.length;
    await waitFor(() => /\[watch 127\.0\.0\.1:\d+\/\] \S+ click button "Go"/.test(repl.stdout.slice(start)), 'the step, named by its tab', 6000);
    await ok('tab close');
    await ok('watch off');
  });

  it('waits for text, and for a response even if it already arrived', async () => {
    await ok('fill #name Wu');
    await ok('click #go');
    assert.match(await ok('wait text "Hello Wu" 5s'), /Visible: Hello Wu/);
    await ok('click #load');
    await new Promise(r => setTimeout(r, 300));
    assert.match(await ok('wait request /api/data 5s'), /#\d+ GET 200 \S+\/api\/data/);
    await ok('click #load');
    assert.match(await ok('wait request **/api/* 5s'), /\/api\/data/, 'globs work too');
    const late = await repl.run('wait request /never 250');
    assert.equal(late.status, 'error');
    const never = await repl.run('wait text "never shown" 250');
    assert.equal(never.output, 'Error: No visible text matches never shown within 250ms', 'said plainly');
    assert.equal((await repl.run('wait text never shown 1')).output, 'Error: No visible text matches never shown within 1ms (1 was taken as the time: wait text "never shown 1" waits for that text)');
    await ok('eval document.body.insertAdjacentHTML("beforeend", "<p>Showing 1</p>"); 0');
    assert.equal(await ok('wait text "Showing 1"'), 'Visible: Showing 1', 'quoted, the number is the text\'s');
    assert.match((await pwSend(['wait', 'text', 'Showing 1'])).output, /^Visible: Showing 1$/m, 'quoted in the shell, through send too');
    assert.match((await pwSend(['wait', 'text=Showing 1', '2s'])).output, /^Visible: "text=Showing 1"$/m, 'a selector with a space, and the time');
    assert.equal((await repl.run('wait #never 250')).output, 'Error: No visible element matches #never within 250ms');
    assert.equal((await repl.run('wait text Showing 0')).output, 'Error: wait takes a time over 0 (got 0); for text that ends in a number, quote it: wait text "Showing 0"');
    assert.equal((await repl.run('wait load 0')).output, 'Error: wait takes a time over 0 (got 0)');
    await ok('eval document.body.insertAdjacentHTML("beforeend", \'<p id="later" hidden>Later</p>\'); setTimeout(() => { document.querySelector("#later").hidden = false; }, 400); "added"');
    assert.equal(await ok('wait #later 5s'), 'Visible: #later', 'a hidden element is waited for until it shows');
    assert.match(await ok('info'), /Title: Fixture$/m, 'a wait that times out does not disconnect');
  });

  it('waits for the page to load, counting a navigation that just began', async () => {
    await ok('eval setTimeout(() => { location.href = "/slow-load"; }, 0); "leaving"');
    assert.match(await ok('wait load 5s'), /^Loaded: \S+\/slow-load — Slow$/);
    assert.equal(await ok('eval document.readyState'), 'complete');
    assert.match(await ok('wait load 1s'), /^Loaded before the previous command, nothing since: \S+\/slow-load — Slow\n/, 'a page that has loaded is done at once, and says it is not a new load');
    // An app's own routing changes the URL a moment later, without a load: the page being left is not reported as a new load.
    await ok('eval setTimeout(() => history.pushState({}, "", "/routed"), 300); "routing"');
    assert.match(await ok('wait load 1s'), /^Loaded before the previous command, nothing since: \S+\/slow-load — Slow\n\(A page that changes its own URL does not load/);
    assert.equal((await repl.run('wait load --gone')).status, 'error');
    await ok(`goto ${site.url}/`);
    // Chrome answers a link to a 204 by staying put, and reports it as aborted.
    await ok('eval document.body.insertAdjacentHTML("beforeend", \'<a id="to-empty" href="/api/empty">empty</a>\'); 0');
    await ok('click #to-empty');
    const started = Date.now();
    const stayed = await repl.run('wait load 5s');
    assert.equal(stayed.status, 'error');
    assert.match(stayed.output, /The page did not load: #\d+ \S+\/api\/empty 204 \(no page to show, so the tab stays where it was\)/);
    assert.ok(Date.now() - started < 3000, 'at once, not at the end of the wait');
    const went = await repl.run(`goto ${site.url}/api/empty`);
    assert.equal(went.output, `Error: The page did not load: #${/#(\d+) \S+\/api\/empty/.exec(went.output)?.[1]} ${site.url}/api/empty 204 (no page to show, so the tab stays where it was)`, 'goto says it as wait load does');
    assert.doesNotMatch(await ok('requests 3 /api/empty'), /--- the page loads \S+\/api\/empty/, 'no load marked where none happened');
  });

  it('gives up on a slow page at goto --timeout, outcome unknown, and wait load picks it up', async () => {
    const late = await repl.run(`goto --timeout=300ms ${site.url}/slow-page`);
    assert.equal(late.status, 'error');
    assert.equal(late.unconfirmed, true, 'the page may still be loading');
    assert.match(late.output, /^Error: The page did not finish loading within 300ms and may still be loading: wait load <time> waits for it, or goto --timeout=<time> waits longer/);
    assert.match(await ok('wait load 5s'), /^Loaded: \S+\/slow-page — Late$/);
    assert.match(await ok(`goto --timeout=5s ${site.url}/slow-page`), /\/slow-page — Late$/, 'a longer timeout loads it');
    const usage = await repl.run('goto --timeout=soon /x');
    assert.equal(usage.unconfirmed, undefined, 'a usage error did nothing');
    assert.match(usage.output, /^Error: Usage: goto \[--timeout=<time>\] <url>/);
  });

  it('says sleep takes milliseconds when the number looks like seconds', async () => {
    assert.equal(await ok('sleep 3'), 'Slept 3ms (sleep takes milliseconds: sleep 3s for 3s)');
    assert.equal(await ok('sleep 150'), 'Slept 150ms');
  });

  it('waits for an element or text to be gone', async () => {
    await ok('eval (() => { const s = document.createElement("p"); s.className = "spin"; s.textContent = "Loading now"; document.body.append(s); setTimeout(() => { s.hidden = true; }, 300); setTimeout(() => s.remove(), 600); return "added"; })()');
    assert.match(await ok('wait .spin --gone 5s'), /^Gone: \.spin$/);
    assert.match(await ok('wait text "Loading now" --gone 5s'), /^Gone: Loading now$/);
    assert.match(await ok('wait .never-there --gone'), /Gone/, 'nothing matching is gone already');
    const stays = await repl.run('wait h1 --gone 250');
    assert.equal(stays.status, 'error');
    assert.match(stays.output, /Still visible after 250ms: h1/);
  });

  it('chooses files in a file input, a hidden one behind a button, and from send\'s folder', async () => {
    const os = require('os');
    const path = require('path');
    const { spawnSync } = require('child_process');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-repl-upload-'));
    try {
      fs.writeFileSync(path.join(dir, 'a.txt'), 'hello');
      fs.writeFileSync(path.join(dir, 'b c.png'), Buffer.alloc(3));
      const file = path.join(dir, 'a.txt');
      assert.match((await repl.run(`upload ${file}`)).output, /Usage: upload <selector> <file>\.\.\., naming the file input \(or the button that opens it\) first, e\.g\. upload e12 \.\/doc\.pdf/);
      assert.match((await repl.run(`upload ${file} ${file}`)).output, /a\.txt is a file, not the input: upload <selector> <file>/, 'playwright-cli\'s upload <files...>');
      await ok('eval document.body.insertAdjacentHTML("beforeend", \'<input type="file" id="files" multiple><input type="file" id="hidden" hidden><button id="pick" onclick="document.querySelector(\\\'#hidden\\\').click()">Pick</button>\'); "added"');
      assert.match(await ok(`upload //input[@id="files"] ${file}`), /^Chose a file in \/\/input\[@id="files"\]: /, 'an XPath is a selector');
      const files = id => ok(`eval [...document.querySelector("#${id}").files].map(f => f.name + ":" + f.size + ":" + f.type).join(" ")`);
      assert.match(await ok(`upload #files ${dir}/a.txt "${dir}/b c.png"`), /^Chose 2 files in #files: /);
      assert.equal(await files('files'), 'a.txt:5:text/plain b c.png:3:image/png');
      assert.match(await ok(`upload #pick ${dir}/a.txt`), /^Chose a file in #pick: /);
      assert.equal(await files('hidden'), 'a.txt:5:text/plain', 'a button that opens the picker');
      const sent = spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'pw-repl.js'), 'send', '-e', repl.socket, 'upload', '#files', 'b c.png'], { encoding: 'utf8', cwd: dir });
      assert.equal(sent.status, 0, sent.stdout + sent.stderr);
      assert.equal(await files('files'), 'b c.png:3:image/png', 'a relative path is from send\'s folder');
      const missing = await repl.run(`upload #files ${dir}/nope.txt`);
      assert.equal(missing.status, 'error');
      assert.match(missing.output, /Cannot read \S+\/nope\.txt: no such file/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      await ok(`goto ${site.url}/`);
    }
  });

  it('emulates a phone, a color scheme, a locale and a timezone, and stops them', async () => {
    const read = 'eval [innerWidth, devicePixelRatio, matchMedia("(pointer: coarse)").matches, matchMedia("(prefers-color-scheme: dark)").matches, navigator.language, Intl.DateTimeFormat().resolvedOptions().timeZone, navigator.userAgent.includes("Mobile")].join(" ")';
    const before = await ok(read);
    assert.match(await ok('emulate'), /^Nothing is emulated in the selected tab\.\n\n +emulate mobile/);
    assert.match(await ok('emulate mobile'), /^Emulating mobile \(Pixel 7, 412x839 at 2\.625x, touch\) in the selected tab\nThe page sees its user agent/);
    await ok('emulate dark');
    await ok('emulate locale fr-fr');
    await ok('emulate timezone Asia/Tokyo');
    await ok('reload');
    assert.match(await ok(read), /^\d+ 2\.625 true true fr-FR Asia\/Tokyo true$/);
    assert.match(await ok('info'), /Viewport: 412x839 \(emulate mobile: Pixel 7[;)]/);
    const shot = /Saved: (\S+)/.exec(await ok('screenshot'))[1];
    assert.equal(require('path').dirname(shot), require('path').dirname(repl.socket), 'next to its own socket');
    // The page has no viewport meta tag, so it is laid out wider than the phone and shown shrunk. The
    // shot is of what the phone shows: a button's text is drawn where the button is, not left blank.
    const drawn = await ok(`eval (async () => { const img = new Image(); img.src = "data:image/png;base64,${fs.readFileSync(shot).toString('base64')}"; await img.decode(); const c = document.createElement("canvas"); c.width = img.width; c.height = img.height; const g = c.getContext("2d"); g.drawImage(img, 0, 0); const k = visualViewport.scale; const r = document.querySelector("#noisy").getBoundingClientRect(); const d = g.getImageData(r.x * k, r.y * k, r.width * k, r.height * k).data; let dark = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < 100) dark += 1; return [img.width === Math.round(visualViewport.width * k), img.width, dark > 0].join(" "); })()`);
    assert.equal(drawn, 'true 412 true', 'the phone\'s width, the page shown shrunk as the phone shows it');
    assert.match(await ok('info'), /Viewport: 412x839 \(emulate mobile: Pixel 7; the page lays out \d+ wide, shown shrunk: it has no viewport meta tag\)/);
    fs.rmSync(shot);
    assert.match(await ok(read), /^\d+ 2\.625 /, 'a screenshot keeps the phone\'s screen');
    const ref = /heading "Fixture" \[level=1\] \[ref=((?:f\d+)?e\d+)\]/.exec(await ok('snapshot'))?.[1];
    // A space in the sender's folder, which send keeps in one word.
    const dir = fs.mkdtempSync(require('path').join(require('os').tmpdir(), 'pw shot-'));
    try {
      const { spawnSync } = require('child_process');
      const bin = require('path').join(__dirname, '..', 'bin', 'pw-repl.js');
      const sent = spawnSync(process.execPath, [bin, 'send', '-e', repl.socket, 'screenshot', ref, '--filename=h1.jpg'], { encoding: 'utf8', cwd: dir });
      assert.equal(sent.status, 0, sent.stdout);
      const saved = require('path').join(dir, 'h1.jpg');
      assert.equal(sent.stdout.trim(), `Saved: ${saved}`, 'relative to the sender\'s folder');
      assert.equal(fs.readFileSync(saved).subarray(0, 2).toString('hex'), 'ffd8', 'a JPEG');
      // Saved by an unnamed sender, as repl.run is: its own, so saved over.
      assert.equal(await ok(`screenshot --filename="${saved}"`), `Saved: ${saved}\nIt replaced the one you saved there before.`);
      await repl.runAs('shot-other', `tab new ${site.url}/?shot-other`);
      assert.match((await repl.runAs('shot-other', `screenshot --filename="${saved}"`)).output, /^Error: Screenshot already exists: [^;]+h1\.jpg; not one you saved in this REPL, so it is kept: remove it, or save under another name$/m, 'another client\'s');
      await repl.runAs('shot-other', 'tab close ?shot-other');
      const stray = require('path').join(dir, 'stray.png');
      fs.writeFileSync(stray, '');
      assert.match((await repl.run(`screenshot --filename="${stray}"`)).output, /not one you saved in this REPL/, 'a file the REPL did not write');
      const spaced = require('path').join(dir, 'a b');
      fs.mkdirSync(spaced);
      assert.match(await ok(`screenshot --full-page --filename="${require('path').join(spaced, 'page.png')}"`), /a b\/page\.png$/, 'a quoted path with a space');
      assert.match((await repl.run(`screenshot --filename "${require('path').join(spaced, 'nope', 'x.png')}"`)).output, /No folder [^\n]+a b\/nope to save x\.png in/);
      // -f, through send from the sender's folder, a space in the path kept.
      const short = spawnSync(process.execPath, [bin, 'send', '-e', repl.socket, 'screenshot', '-p', '-f', 'a b/short.png'], { encoding: 'utf8', cwd: dir });
      assert.equal(short.stdout.trim(), `Saved: ${require('path').join(spaced, 'short.png')}`, short.stderr);
      // An option it does not have is refused, not saved as screenshot---full.png.
      assert.match((await repl.run('screenshot --full')).output, /^Error: Usage: screenshot/);
      // A file as a word of its own, as --filename: at the prompt, and through send from the sender's folder.
      // dir has a space, which a word at the prompt cannot hold.
      const bare = require('path').join(require('os').tmpdir(), `pw-bare-${process.pid}.png`);
      assert.equal(await ok(`screenshot ${bare}`), `Saved: ${bare}`);
      fs.rmSync(bare);
      for (const [word, file] of [['h2.png', 'h2.png'], ['a b/h2.jpeg', 'a b/h2.jpeg']]) {
        const shot = spawnSync(process.execPath, [bin, 'send', '-e', repl.socket, 'screenshot', word], { encoding: 'utf8', cwd: dir });
        assert.equal(shot.stdout.trim(), `Saved: ${require('path').join(dir, file)}`, word);
      }
      assert.match((await repl.run(`screenshot ${bare} other.png`)).output, /^Error: Usage: screenshot .*\| <file> \|/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    const shown = await ok('emulate');
    assert.match(shown, /^  mobile +Pixel 7, 412x839 at 2\.625x, touch$/m);
    assert.match(shown, /^  color scheme +dark$/m);
    assert.match(shown, /^  locale +fr-FR$/m);
    assert.match(shown, /^  timezone +Asia\/Tokyo$/m);
    assert.match(await ok('modes'), /\(emulate:mobile,dark,locale,timezone\)$/m);
    assert.match(await ok('emulate timezone Asia/Kolkata'), /^Emulating timezone Asia\/Kolkata /, 'named as given');
    assert.match(await ok('eval Intl.DateTimeFormat().resolvedOptions().timeZone'), /^Asia\/(?:Kolkata|Calcutta)$/);
    assert.match((await repl.run('viewport 800x600')).output, /emulate mobile off first/);
    await ok('emulate dark off');
    assert.match(await ok(read), / false fr-FR /, 'one stops, the others stay');
    await ok('emulate light');
    assert.match(await ok('eval matchMedia("(prefers-color-scheme: light)").matches'), /true/);
    assert.match(await ok('emulate mobile iphone 13'), /iPhone 13, 390x664/, 'device names in any case');
    assert.match(await ok('emulate mobile off'), /^Stopped emulating mobile in the selected tab\nThe page sees its own user agent, touch and languages again from its next load: reload/);
    await ok('emulate mobile iphone 13');
    const near = await repl.run('emulate mobile iphone pro');
    assert.match(near.output, /No device "iphone pro"; matching: (?:iPhone \d+ Pro(?: Max)?, )+/, 'a near miss lists the names it matches');
    assert.doesNotMatch(near.output, /landscape,/);
    for (const bad of ['emulate mobile Nokia 3310', 'emulate timezone Mars/Olympus', 'emulate locale 12345', 'emulate dark please', 'emulate sepia']) {
      assert.equal((await repl.run(bad)).status, 'error', bad);
    }
    assert.match(await ok('emulate off'), /Stopped emulating in the selected tab: mobile, light, locale, timezone/);
    await ok('reload');
    assert.equal(await ok(read), before, 'everything is back as it was');
    assert.match(await ok('modes'), /No modes are on/);
    await ok('emulate dark');
    assert.match(await ok('modes off'), /: emulate off$/m);
    assert.match(await ok('eval matchMedia("(prefers-color-scheme: dark)").matches'), /false/);
  });

  it('emulates reduced motion, forced colors, contrast and the media type, each kept when another stops', async () => {
    const read = 'eval ["(prefers-color-scheme: dark)", "(prefers-reduced-motion: reduce)", "(forced-colors: active)", "(prefers-contrast: more)", "print"].map(q => matchMedia(q).matches).join(" ")';
    const before = await ok(read);
    assert.equal(before, 'false false false false false');
    await ok('emulate dark');
    assert.equal(await ok('emulate reduced-motion'), 'Emulating reduced-motion reduce in the selected tab');
    await ok('emulate forced-colors');
    await ok('emulate contrast');
    assert.equal(await ok('emulate media print'), 'Emulating media print in the selected tab');
    assert.equal(await ok(read), 'true true true true true');
    const shown = await ok('emulate');
    assert.match(shown, /^  reduced motion +reduce$/m);
    assert.match(shown, /^  forced colors +active$/m);
    assert.match(shown, /^  contrast +more$/m);
    assert.match(shown, /^  media +print$/m);
    assert.match(await ok('modes'), /\(emulate:dark,reduced-motion,forced-colors,contrast,media\)$/m);
    assert.equal(await ok('emulate reduced-motion off'), 'Stopped emulating reduced-motion in the selected tab');
    assert.equal(await ok(read), 'true false true true true', 'one stops, the others stay');
    await ok('emulate reduced-motion no-preference');
    assert.match(await ok('eval matchMedia("(prefers-reduced-motion: no-preference)").matches'), /true/);
    await ok('emulate dark off');
    assert.equal(await ok(read), 'false false true true true', 'the color scheme stops, the media features stay');
    await ok('emulate media screen');
    assert.match(await ok('eval matchMedia("screen").matches'), /true/);
    for (const bad of ['emulate media', 'emulate reduced-motion fast', 'emulate contrast less', 'emulate forced-colors active now']) {
      assert.equal((await repl.run(bad)).status, 'error', bad);
    }
    assert.match(await ok('emulate off'), /: reduced-motion, forced-colors, contrast, media$/);
    await ok('emulate media print');
    assert.match(await ok('modes off'), /: emulate off$/m);
    assert.equal(await ok(read), before, 'everything is back as it was, the media type too');
  });

  it('closes the one tab you opened of several a URL part matches, and refuses when that is not one', async () => {
    const as = (client, command) => repl.runAs(client, command);
    await as('tc-a', `tab new ${site.url}/?shared-part=a1`);
    await as('tc-a', `tab new ${site.url}/?shared-part=a2`);
    await as('tc-b', `tab new ${site.url}/?shared-part=b`);
    const closed = await as('tc-b', 'tab close shared-part');
    assert.equal(closed.status, 'ok', closed.output);
    assert.match(closed.output, /^Closed \S+shared-part=b, the one you opened; 2 other tabs match "shared-part"/);
    const none = await as('tc-c', 'tab close shared-part');
    assert.equal(none.status, 'error');
    assert.match(none.output, /2 tabs match "shared-part"; use a longer part, or tab <index> from tab's listing, then tab close:/);
    assert.doesNotMatch(none.output, /opened by you/);
    const two = await as('tc-a', 'tab close shared-part');
    assert.equal(two.status, 'error', 'two of them are yours');
    assert.equal(two.output.match(/shared-part=a\d {2}\(opened by you\)/g).length, 2);
    await as('tc-a', 'tab close shared-part=a1');
    await as('tc-a', 'tab close shared-part=a2');
  });

  it('lists native and ARIA form controls with their label and checked state, and no values', async () => {
    await ok(`goto ${site.url}/controls`);
    const text = await ok('inputs');
    assert.doesNotMatch(text, /typed-secret|typed note|written-note|Billing-option/, 'no values, not even through a label around the field');
    const entries = JSON.parse(text).map(({ tag, role, type, label, disabled, readonly, checked }) => ({ tag, role, type, label, disabled, ...(readonly ? { readonly } : {}), checked }));
    assert.deepEqual(entries, [
      { tag: 'input', role: '', type: 'text', label: 'Name', disabled: false, checked: undefined },
      { tag: 'input', role: '', type: 'checkbox', label: 'Newsletter', disabled: false, checked: true },
      { tag: 'input', role: '', type: 'checkbox', label: 'Some rooms', disabled: false, checked: 'mixed' },
      { tag: 'button', role: 'radio', type: '', label: 'Meal plan Bed and Breakfast', disabled: false, checked: true },
      { tag: 'button', role: 'radio', type: '', label: 'Half Board', disabled: false, checked: false },
      { tag: 'button', role: 'radio', type: '', label: 'Full Board', disabled: true, checked: false },
      { tag: 'textarea', role: '', type: 'textarea', label: 'Notes', disabled: false, checked: undefined },
      { tag: 'select', role: '', type: 'select-one', label: 'Area', disabled: false, checked: undefined },
      { tag: 'div', role: 'checkbox', type: '', label: 'All rooms', disabled: true, checked: 'mixed' },
      { tag: 'div', role: 'switch', type: '', label: 'Dark mode', disabled: false, checked: false },
      { tag: 'div', role: 'textbox', type: '', label: 'Notes', disabled: false, checked: undefined },
      { tag: 'input', role: '', type: 'text', label: 'Locked', disabled: true, checked: undefined },
      { tag: 'input', role: '', type: 'text', label: 'Code', disabled: false, readonly: true, checked: undefined },
    ], 'a button that is a radio is not type submit; one without aria-checked is not checked');
  });

  it('selects and closes tabs by a part of their URL', async () => {
    await ok(`tab new ${site.url}/?tab-test=one`);
    await ok('tab 1');
    assert.match(await ok('tab tab-test=one'), /tab-test=one/);
    const ambiguous = await repl.run(`tab ${site.url}`);
    assert.equal(ambiguous.status, 'error');
    assert.match(ambiguous.output, /tabs match/);
    await ok('tab 1');
    assert.match(await ok('tab close tab-test=one'), /Closed \S+tab-test=one/);
    const listing = await ok('tab');
    assert.doesNotMatch(listing, /tab-test=one/);
    assert.match(listing, /^\* \[1\] http:\/\/127\.0\.0\.1:\d+\/\n +"Fixture"$/m, 'the selected tab is marked');
    assert.match(listing, /\n\n +tab <index\|url-part> [^\n]*\n +tab new \[url\] +open a tab/);
    assert.match(await ok('info'), /URL: +\S+127\.0\.0\.1:\d+\/$/m, 'closing another tab keeps the selection');
  });

  it('assumes http:// for localhost, and shows the window size as the viewport', async () => {
    const port = new URL(site.url).port;
    assert.match(await ok(`goto localhost:${port}/`), /^http:\/\/localhost:\d+\/ — Fixture$/);
    assert.match(await ok('info'), /Viewport: \d+x\d+ \(the window's page area\)$/m);
    await ok('viewport 900x700');
    assert.equal(await ok('viewport'), '900x700 (set with viewport)');
    await ok(`goto ${site.url}/`);
  });

  it('unsets a viewport, which counts as a mode, and keeps it through a screenshot', async () => {
    const windowSize = /^(\d+x\d+) \(the window's page area\)$/.exec(await ok('viewport'))[1];
    assert.equal(await ok('viewport off'), `No viewport is set in the selected tab: ${windowSize} (the window's page area)`);
    assert.equal((await repl.run('viewport 1280')).output, 'Error: A size is <width>x<height>, e.g. viewport 1280x900 (got 1280). Usage: viewport [<width>x<height> | off]');
    assert.equal((await repl.run('viewport 0x0')).output, 'Error: A width and a height are 1 or more (got 0x0)');
    await ok('viewport 700X500');
    assert.match(await ok('modes'), /\(viewport:700x500\)/);
    const shot = /Saved: (\S+)/.exec(await ok('screenshot'))[1];
    const png = fs.readFileSync(shot);
    fs.unlinkSync(shot);
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [700, 500]);
    assert.equal(await ok('eval innerWidth + "x" + innerHeight'), '700x500', 'the screenshot kept it');
    assert.equal(await ok('viewport off'), `Viewport off: ${windowSize} (the window's page area)`);
    assert.equal(await ok('eval innerWidth + "x" + innerHeight'), windowSize);
    await ok('viewport 640x480');
    assert.match(await ok('modes off'), /viewport off/);
    assert.equal(await ok('viewport'), `${windowSize} (the window's page area)`);
  });

  it('replaces a viewport with a phone\'s size, naming who set it', async () => {
    await ok('viewport 375x700');
    assert.match(await ok('emulate mobile'), /^Replaced the viewport set by you \(375x700\): a phone has its own size$/m);
    assert.match(await ok('viewport'), /^412x839 /);
    assert.doesNotMatch(await ok('modes'), /viewport/, 'gone, not kept beside the phone');
    assert.match((await repl.run('viewport 800x600')).output, /emulate mobile off first/, 'the other way still refuses');
    await ok('emulate mobile off');
    await repl.runAs('vp-a', `tab new ${site.url}/?vp-a`);
    await repl.runAs('vp-a', 'viewport 375x700');
    await ok('tab ?vp-a');
    assert.match(await ok('emulate mobile'), /^Replaced the viewport set by vp-a \(375x700\)/m);
    await ok('tab close ?vp-a');
  });

  it('screenshots a viewport wider than the window at its size after a navigation', async () => {
    const [windowWidth] = /^(\d+)x\d+ \(the window's page area\)$/.exec(await ok('viewport'))[1].split('x').map(Number);
    assert.ok(windowWidth < 1200, `the window (${windowWidth} wide) is narrower than the viewport`);
    const { PNG } = require('playwright-core/lib/utilsBundle');
    // Blue where it is drawn, white where Chrome left the shot blank.
    const blueAt = (file, x, y) => {
      const image = PNG.sync.read(fs.readFileSync(file));
      fs.unlinkSync(file);
      const i = (y * image.width + (x < 0 ? image.width + x : x)) * 4;
      const [r, g, b] = image.data.slice(i, i + 3);
      return r < 50 && g < 50 && b > 200;
    };
    const shot = async command => /Saved: (\S+)/.exec(await ok(command))[1];
    // Added after each load: a data: URL's navigation did not show the crop; a page from a server does.
    const mark = () => ok('eval document.body.insertAdjacentHTML("beforeend", \'<div style="position:fixed;right:0;top:0;width:40px;height:40px;background:blue"></div><button style="position:fixed;left:1150px;top:100px;width:40px;height:40px;background:blue;border:0">far</button>\')');
    await ok(`goto ${site.url}/other`);
    await ok('viewport 1280x720');
    try {
      await mark();
      // The first shot brings the tab to the front, after which a navigation used to leave Chrome
      // drawing it at the window's size.
      assert.ok(blueAt(await shot('screenshot'), -10, 10), 'before the navigation');
      await ok(`goto ${site.url}/other?again`);
      await mark();
      assert.ok(blueAt(await shot('screenshot'), -10, 10), 'after it');
      await ok('reload');
      await mark();
      assert.ok(blueAt(await shot('screenshot -p'), -10, 10), '-p');
      await ok('reload');
      await mark();
      const ref = /button "far" \[ref=((?:f\d+)?e\d+)\]/.exec(await ok('snapshot'))[1];
      assert.ok(blueAt(await shot(`screenshot ${ref}`), 20, 20), 'an element beyond the window\'s width');
    } finally {
      await ok('viewport off');
      await ok(`goto ${site.url}/`);
    }
  });

  it('screenshots an element taller than the viewport where it is, beside the page\'s scrollbar', async () => {
    const { PNG } = require('playwright-core/lib/utilsBundle');
    // Taller than the window, at the right of a page that scrolls: its whole width is blue.
    await ok('goto data:text/html,<body style="margin:0;height:3000px"><button style="position:absolute;right:0;top:0;width:200px;height:2000px;background:blue;border:0">Tall</button>');
    const ref = /button "Tall" \[ref=((?:f\d+)?e\d+)\]/.exec(await ok('snapshot'))[1];
    const file = /Saved: (\S+)/.exec(await ok(`screenshot ${ref}`))[1];
    const image = PNG.sync.read(fs.readFileSync(file));
    fs.unlinkSync(file);
    const blue = x => { const i = (100 * image.width + x) * 4; return image.data[i] < 50 && image.data[i + 2] > 200; };
    assert.deepEqual([image.width, blue(2), blue(image.width - 3)], [200, true, true], 'not shifted by the scrollbar\'s width');
    assert.equal(await ok('eval document.adoptedStyleSheets.length'), '0', 'the page is left as it was');
    await ok(`goto ${site.url}/`);
  });

  it('screenshots an element with a margin around it, and a rectangle, on a desktop and a phone', async () => {
    const { PNG } = require('playwright-core/lib/utilsBundle');
    // The image's size, and each point's color: r, b or w (red, blue, white).
    const read = async (command, ...points) => {
      const file = /Saved: (\S+)/.exec(await ok(command))[1];
      const image = PNG.sync.read(fs.readFileSync(file));
      fs.unlinkSync(file);
      const colors = points.map(([x, y]) => { const i = (y * image.width + x) * 4; const [r, , b] = image.data.slice(i, i + 3); return r > 200 && b > 200 ? 'w' : r > 200 ? 'r' : b > 200 ? 'b' : '?'; });
      return `${image.width}x${image.height} ${colors.join('')}`;
    };
    // A red mark outside each button, where a margin reaches it. Edge sits at the viewport's bottom right,
    // beside the scrollbar, with its margin and mark below the fold.
    await ok('goto data:text/html,<!doctype html><meta name=viewport content="width=device-width"><body style="margin:0;height:3000px"><i style="position:absolute;left:90px;top:90px;width:4px;height:4px;background:red"></i><button style="position:absolute;left:100px;top:100px;width:100px;height:100px;background:blue;border:0">Box</button><button style="position:absolute;left:0;top:0;width:50px;height:50px;background:blue;border:0">Corner</button><button id=edge style="position:absolute;right:0;width:80px;height:40px;background:blue;border:0">Edge</button><i id=mark style="position:absolute;right:0;width:80px;height:4px;background:red"></i>');
    await ok('eval edge.style.top = `${innerHeight - 30}px`; mark.style.top = `${innerHeight + 15}px`');
    const refs = Object.fromEntries([...(await ok('snapshot')).matchAll(/button "(\w+)" \[ref=((?:f\d+)?e\d+)\]/g)].map(m => [m[1], m[2]]));
    try {
      assert.equal(await read(`screenshot ${refs.Box} --margin`, [8, 8], [15, 15], [16, 16]), '132x132 rwb', '16px by default');
      assert.equal(await read(`screenshot ${refs.Box} --margin=0`, [0, 0]), '100x100 b');
      // A selector: any word not a name, ref or file, or a quoted one, with quotes inside it kept.
      assert.equal(await read('screenshot \'role=button[name="Box"]\' --margin', [8, 8], [15, 15], [16, 16]), '132x132 rwb', 'a quoted selector');
      assert.equal(await read('screenshot button:text-is("Box") box', [0, 0]), '100x100 b', 'a selector, then a name');
      assert.match((await repl.run('screenshot css=button')).output, /^Error: 3 elements match css=button; screenshot takes one/m);
      assert.match((await repl.run('screenshot #box #corner')).output, /^Error: Usage: screenshot/, 'one element');
      // Through send, a selector with a space, quotes and a / stays one word, not a file.
      const { spawnSync } = require('child_process');
      const sent = spawnSync(process.execPath, [require('path').join(__dirname, '..', 'bin', 'pw-repl.js'), 'send', '-e', repl.socket, 'screenshot', 'body > button:text-is("Box"):not([data-x="a/b"])'], { encoding: 'utf8' });
      const file = /^Saved: (\S+)$/m.exec(sent.stdout)?.[1];
      assert.ok(file, sent.stdout + sent.stderr);
      assert.equal(`${PNG.sync.read(fs.readFileSync(file)).width}`, '100');
      fs.unlinkSync(file);
      assert.equal(await read(`screenshot ${refs.Corner} --margin 30`, [0, 0], [50, 50]), '80x80 bw', 'cut at the page\'s edge');
      await ok('eval scrollTo(0, 0)');
      assert.equal(await read(`screenshot ${refs.Edge} --margin 20`, [19, 30], [20, 30], [99, 30], [50, 66]), '100x80 wbbr', 'its margin below the fold, not shifted by the scrollbar');
      assert.equal(await ok('eval document.adoptedStyleSheets.length'), '0', 'the page is left as it was');
      await ok('eval scrollTo(0, 50)');
      assert.equal(await read('screenshot --clip 90,40,120,120', [1, 1], [15, 15]), '120x120 rb', 'in the viewport\'s coordinates');
      assert.equal(await read('screenshot -p --clip 90,90,120,120', [1, 1], [15, 15]), '120x120 rb', 'in the page\'s, with -p');
      assert.match((await repl.run('screenshot --clip 5000,5000,10,10')).output, /^Error: --clip 5000,5000,10,10 is outside the viewport/);
      for (const line of ['screenshot --clip 1,2,3', 'screenshot --clip 1,2,0,3', `screenshot ${refs.Box} --clip 1,1,5,5`, 'screenshot --margin']) {
        assert.match((await repl.run(line)).output, /^Error: Usage: screenshot/, line);
      }
      await ok('emulate mobile');
      assert.equal(await read(`screenshot ${refs.Box} --margin`, [8, 8], [16, 16]), '132x132 rb', 'on a phone');
      await ok('eval scrollTo(0, 50)');
      assert.equal(await read('screenshot --clip 90,40,120,120', [1, 1], [15, 15]), '120x120 rb', 'on a phone, in the viewport\'s coordinates');
      assert.equal(await read('screenshot -p --clip 90,90,120,120', [1, 1], [15, 15]), '120x120 rb', 'on a phone, in the page\'s');
    } finally {
      await ok('emulate off');
      await ok(`goto ${site.url}/`);
    }
  });

  it('types at a pace a video can show while recording, and saves when each step ran and where', { skip: FFMPEG ? false : 'no ffmpeg found: npx playwright-core install ffmpeg' }, async () => {
    const dir = fs.mkdtempSync(require('path').join(require('os').tmpdir(), 'pw-repl-steps-'));
    try {
      // The gaps between keys, measured in the page, not timed from here.
      await ok('eval window.keys = []; document.querySelector("#name").addEventListener("keydown", () => keys.push(performance.now()))');
      const gaps = 'eval keys.slice(1).map((t, i) => t - keys[i]).every(gap => gap >= 50)';
      await ok('type #name ab');
      assert.equal(await ok(gaps), 'false', 'at once, not recording');
      await ok('eval keys.length = 0; document.querySelector("#name").value = ""');
      // Steps are saved only when asked for.
      await ok(`record on ${dir}/plain.webm --pause=0 --lead=0 --tail=0`);
      await ok('click #go');
      assert.match((await repl.run('record off --steps')).output, /--steps goes on record on/);
      assert.doesNotMatch(await ok('record off'), /Steps/);
      assert.ok(!fs.existsSync(`${dir}/plain.steps.txt`));
      assert.match(await ok(`record on ${dir}/clip.webm --steps --pause=0 --lead=0 --tail=0`), /, with its steps[,;] /);
      assert.match(await ok('record'), /, with its steps[,;] /);
      await ok('type #name abcd');
      assert.equal(await ok(gaps), 'true');
      await ok('eval keys.length = 0');
      await ok('type --delay=0 #name efg');
      assert.equal(await ok(gaps), 'false', '--delay sets its own pace');
      assert.match((await repl.run('type --delay=fast #name e')).output, /^Error: Usage: type --delay=<ms>/);
      await ok('click #go');
      await ok('mouse move 10 20');
      await ok('text #out');
      const box = await ok('eval (r => [r.x, r.y, r.width, r.height].map(Math.round).join(" "))(document.querySelector("#go").getBoundingClientRect())');
      // Scrolled in eased steps while recording, the whole distance.
      await ok('eval document.body.style.height = "3000px"');
      await ok('mouse wheel 0 240');
      assert.equal(await ok('eval scrollY'), '240');
      // A new page is a step of its own, without its URL.
      await ok('click text=Other');
      await ok('wait load');
      const saved = await ok(`record off ${dir}/named.webm`);
      assert.match(saved, new RegExp(`^Saved: \\S+named\\.webm \\([^)]+\\)\\nSteps: ${dir}/named\\.steps\\.txt \\(\\d+; `), 'moved with the video');
      const lines = fs.readFileSync(`${dir}/named.steps.txt`, 'utf8').trim().split('\n');
      assert.match(lines[0], /^# pw-repl record steps, for a video of \d+x\d+, \d+\.\d\ds long$/);
      // eval may change the page, so it is a step too, logged without its code; the ones here only read it.
      assert.ok(lines.some(l => / eval$/.test(l)), 'eval, and nothing of its code');
      assert.ok(!/abcd|efg|keys/.test(lines.join('\n')), 'no typed text, and no code');
      const steps = lines.filter(l => !l.startsWith('#') && !/ eval$/.test(l)).map(l => l.split(' '));
      assert.deepEqual(steps.map(w => w.slice(6).join(' ')), ['type #name', 'type #name', 'type #name  # failed', 'click #go', 'mouse move 10 20', 'mouse wheel 0 240', 'click text=Other', '(page)'], 'text reads the page, and is left out');
      assert.ok(!/\/other/.test(lines.join('\n')), 'no URL');
      for (const [t0, t1] of steps) assert.ok(Number(t0) <= Number(t1), `${t0} ${t1}`);
      assert.ok(Number(steps[3][0]) >= Number(steps[0][1]), 'in order, on the video\'s clock');
      assert.equal(steps[3].slice(2, 6).join(' '), box, 'the element it clicked');
      assert.equal(steps[4].slice(2, 6).join(' '), '10 20 0 0', 'a point');
      assert.equal(steps[2].slice(2, 6).join(' '), '- - - -');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('paces a recording: still page before and after, and a pause after each action and highlight', { skip: FFMPEG ? false : 'no ffmpeg found: npx playwright-core install ffmpeg' }, async () => {
    const dir = fs.mkdtempSync(require('path').join(require('os').tmpdir(), 'pw-repl-pace-'));
    try {
      await ok(`record on ${dir}/clip.webm --steps`);
      await ok('click #go');
      await ok('click #go');
      await ok('highlight #go --style="outline: 2px solid red"');
      await ok('highlight off');
      const saved = await ok('record off');
      // On the video's own clock: a busy machine only makes these longer.
      const length = Number(/\((\d+\.\d)s, /.exec(saved)[1]);
      const steps = fs.readFileSync(`${dir}/clip.steps.txt`, 'utf8').split('\n').filter(l => / click #go$/.test(l)).map(l => l.split(' ').map(Number));
      assert.ok(steps[0][0] >= 0.95, `the lead: first action at ${steps[0][0]}s`);
      assert.ok(steps[1][0] - steps[0][1] >= 0.7, `the pause: ${steps[0][1]}s to ${steps[1][0]}s`);
      assert.ok(length - steps[1][1] >= 1.6, `the pause and the tail: last action ended at ${steps[1][1]}s of ${length}s`);
      const boxLines = fs.readFileSync(`${dir}/clip.steps.txt`, 'utf8').split('\n').filter(l => / highlight /.test(l));
      assert.deepEqual(boxLines.map(l => l.split(' ').slice(6).join(' ')), ['highlight #go', 'highlight off'], 'which box, and when it went, without its style');
      const boxes = boxLines.map(l => l.split(' ').map(Number));
      assert.ok(boxes[1][0] - boxes[0][1] >= 0.7, `the box shown before highlight off: ${boxes[0][1]}s to ${boxes[1][0]}s`);
      assert.ok(boxes[0].slice(2, 6).every(n => Number.isInteger(n)) && boxes[0][4] > 0, `where the box is: ${boxes[0]}`);
      assert.ok(boxes[1].slice(2, 6).every(Number.isNaN), 'highlight off has none');
      assert.match(await ok(`record on ${dir}/two.webm --pause=0 --tail=250`), /, --pause=0 --tail=250; /, 'only what differs from the defaults');
      assert.match(await ok('record'), /, --pause=0 --tail=250; /);
      assert.match((await repl.run('record off --lead=0')).output, /--lead goes on record on/);
      await ok('record off');
      assert.match((await repl.run('record on --pause=fast')).output, /--pause=<ms> takes milliseconds, from 0 to 10000 \(default 750\)/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('scrolls smoothly to an element out of view while recording, and notes where it settled', { skip: FFMPEG ? false : 'no ffmpeg found: npx playwright-core install ffmpeg' }, async () => {
    const dir = fs.mkdtempSync(require('path').join(require('os').tmpdir(), 'pw-repl-scroll-'));
    try {
      await ok('eval document.body.style.height = "4000px"; const b = document.createElement("button"); b.id = "far"; b.textContent = "Far"; b.style.cssText = "position:absolute;top:2500px;left:40px"; document.body.append(b); scrollTo(0, 0)');
      // Every place the page scrolled through, as it went: one for a jump, many for a smooth scroll.
      await ok('eval window.ys = []; addEventListener("scroll", () => ys.push(scrollY))');
      await ok(`record on ${dir}/clip.webm --steps --pause=0 --lead=0 --tail=0`);
      await ok('click #far');
      // A jump goes straight to the end; a smooth scroll passes somewhere between, however few frames it draws.
      assert.equal(await ok('eval ys.some(y => y > 0 && y < ys[ys.length - 1])'), 'true', `scrolled through ${await ok('eval ys.join(" ")')}`);
      const rect = 'eval (r => [r.x, r.y, r.width, r.height].map(Math.round).join(" "))(document.querySelector("#far").getBoundingClientRect())';
      const box = await ok(rect);
      assert.equal(await ok('eval (r => Math.abs(r.y + r.height / 2 - innerHeight / 2) <= 1)(document.querySelector("#far").getBoundingClientRect())'), 'true', 'in the middle');
      // In view already: no scroll.
      await ok('eval ys.length = 0');
      await ok('click #far');
      assert.equal(await ok('eval ys.length'), '0');
      await ok('record off');
      const steps = fs.readFileSync(`${dir}/clip.steps.txt`, 'utf8').trim().split('\n').filter(l => / click #far$/.test(l));
      assert.equal(steps[0].split(' ').slice(2, 6).join(' '), box, 'where it settled');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('records the page to a video of its size and its real length, and fits a size change into it', { skip: FFMPEG ? false : 'no ffmpeg found: npx playwright-core install ffmpeg' }, async () => {
    const dir = fs.mkdtempSync(require('path').join(require('os').tmpdir(), 'pw-repl-record-'));
    const file = require('path').join(dir, 'clip.webm');
    try {
      await ok('viewport 640x360');
      // A page that scrolls: its scrollbars are in the video, which is the viewport's size.
      await ok('eval document.body.style.height = "3000px"');
      assert.match(await ok(`record on ${file} --pause=0 --lead=0 --tail=0`), /^Recording the selected tab to \S+clip\.webm until record off/);
      assert.match(await ok('modes'), /\(viewport:640x360 record\)/);
      assert.match((await repl.run(`record on ${file}`)).output, /already being recorded/);
      await ok('eval document.body.style.background = "red"');
      await ok('viewport 320x200');
      await waitFor(async () => /changed size at/.test(await ok('record')), 'a frame of the new size');
      const saved = await ok('record off');
      const [, seconds] = /^Saved: \S+clip\.webm \((\d+\.\d)s, 640x360, \d+ KB\)\nthe page changed size at \d+\.\ds and was fitted into the first size \(help record --all\)$/.exec(saved) || [];
      assert.ok(seconds, saved);
      // The video's own length and size, as ffmpeg reads them back: the same as reported, to a frame.
      const probe = require('child_process').spawnSync(FFMPEG, ['-hide_banner', '-i', file], { encoding: 'utf8' }).stderr;
      const [, mm, ss] = /Duration: 00:(\d\d):(\d\d\.\d\d)/.exec(probe);
      assert.ok(Math.abs(Number(mm) * 60 + Number(ss) - Number(seconds)) <= 0.1, `${probe}\nreported ${seconds}s`);
      assert.match(probe, /Video: vp8.*, 640x360/);
      assert.equal(fs.statSync(file).mode & 0o777, 0o600, 'owner-only, as a screenshot is');
      assert.match(await ok('record'), /not being recorded[^]*Your last recording, ended at [^:]+:\d\d:\d\d\.\d+-?[+-]?\d\d:\d\d: Saved: /);
      assert.match((await repl.run(`record on ${file}`)).output, /Recording already exists/);
      assert.match((await repl.run(`record on ${dir}/clip.gif`)).output, /a \.webm or \.mp4 file/);
      // modes off saves it before it resets the size, which the recording would otherwise end with.
      await ok('viewport 640x360');
      await ok(`record on ${dir}/second.webm --pause=0 --lead=0 --tail=0`);
      const off = await ok('modes off');
      assert.match(off, /record off \(Saved: \S+second\.webm \(\d+\.\ds, 640x360, \d+ KB\)\), viewport off/);
      assert.doesNotMatch(off, /changed size/);
      // playwright-cli's form: --filename names the file, video-stop <file> renames it, and a
      // name that cannot be used leaves it recording, and says so.
      assert.match(await ok(`video-start --filename=${dir}/cli.webm`), /Recording the selected tab to \S+\/cli\.webm /);
      const refused = await repl.run(`video-stop --filename=${dir}/cli.mp4`);
      assert.match(refused.output, /name it \.webm, not cli\.mp4; still recording to \S+\/cli\.webm/);
      assert.match(await ok(`video-stop ${dir}/renamed.webm`), /^Saved: \S+\/renamed\.webm \(/);
      assert.ok(fs.existsSync(`${dir}/renamed.webm`) && !fs.existsSync(`${dir}/cli.webm`));
      assert.match(await ok('record'), /Saved: \S+\/renamed\.webm/);
      assert.match((await repl.run('record on --bogus')).output, /record takes no --bogus/);
      assert.match((await repl.run('record on --mp4')).output, /record takes no --mp4: the file's ending picks the format, as in record on clip\.mp4$/);
      assert.match((await repl.run('video-start --size 800x600')).output, /record takes no --size: the video is the page's size; set it first with viewport/);
      await ok(`video-start --filename=${dir}/same.webm`);
      assert.match(await ok(`video-stop --filename=${dir}/same.webm`), /^Saved: \S+\/same\.webm \(/, 'named at both ends');
      // A phone's size, taken from the page as it is shown, not from a frame drawn before it reloaded.
      await ok('viewport off');
      await ok('emulate mobile');
      await ok(`record on ${dir}/phone.webm --pause=0 --lead=0 --tail=0`);
      await ok('reload');
      assert.match(await ok('record off'), /^Saved: \S+\/phone\.webm \(\d+\.\ds, 412x838, /);
      await ok('emulate off');
      // Its tab closing ends it, and record says so with no tab selected.
      await ok('tab new about:blank');
      await ok(`record on ${dir}/third.webm --pause=0 --lead=0 --tail=0`);
      assert.match(await ok('tab close'), /^Closed about:blank\nIts tab closed, which ended it\. Saved: \S+third\.webm \(/, 'tab close says so');
      assert.match(await ok('record'), /Your last recording, ended at \S+: Its tab closed, which ended it\. Saved: \S+third\.webm/);
      // Another client's record off stops it too, and both are told whose it was.
      assert.equal((await repl.runAs('rec-a', 'tab new data:text/html,owned')).status, 'ok');
      assert.equal((await repl.runAs('rec-a', `record on ${dir}/owned.webm --pause=0 --lead=0 --tail=0`)).status, 'ok');
      assert.equal((await repl.runAs('rec-b', 'tab owned')).status, 'ok');
      assert.match((await repl.runAs('rec-b', 'record off')).output, /^rec-b's record off ended rec-a's recording\. Saved: \S+owned\.webm/);
      assert.match((await repl.runAs('rec-a', 'record')).output, /Your last recording, ended at \S+: rec-b's record off ended rec-a's recording/);
      // A folder it cannot write in is refused before it stops, at either end.
      fs.mkdirSync(`${dir}/ro`, { mode: 0o555 });
      assert.match((await repl.run(`record on ${dir}/ro/x.webm`)).output, /Cannot write in \S+\/ro to save x\.webm there/);
      // A quoted file, with a space in it.
      fs.mkdirSync(`${dir}/my dir`);
      assert.match((await repl.run(`record on ${dir}/my dir/kept.webm`)).output, /record takes one file, and "\S+\/my" and "dir\/kept\.webm" are two: quote a file name with spaces in it/);
      await ok(`record on "${dir}/my dir/kept.webm" --pause=0 --lead=0 --tail=0`);
      assert.match((await repl.run(`record off ${dir}/ro/x.webm`)).output, /Cannot write in \S+\/ro to save x\.webm there; still recording to \S+\/my dir\/kept\.webm/);
      assert.match(await ok(`record off --filename='${dir}/my dir/renamed kept.webm'`), /^Saved: \S+\/my dir\/renamed kept\.webm \(/);
      const unselected = await repl.runAs('no-tab', 'record off');
      assert.equal(unselected.status, 'ok', unselected.output);
      assert.match(unselected.output, /^The selected tab is not being recorded/, 'record off with no tab selected says so too');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('records an emulated viewport at its size after a navigation', { skip: FFMPEG ? false : 'no ffmpeg found: npx playwright-core install ffmpeg' }, async () => {
    const dir = fs.mkdtempSync(require('path').join(require('os').tmpdir(), 'pw-repl-record-crop-'));
    const pending = new Set();
    const server = require('http').createServer((req, res) => {
      if (req.url === '/hold') {
        pending.add(res);
        res.on('close', () => pending.delete(res));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(req.url === '/grid'
        ? '<!doctype html><h1>WIDE PATTERN</h1><img src="/hold"><style>html,body{margin:0}body{width:2000px;height:1400px;background:repeating-linear-gradient(90deg,#f00 0 100px,#0f0 100px 200px)}</style>'
        : '<!doctype html><h1>Landing</h1>');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${server.address().port}`;
    const { PNG } = require('playwright-core/lib/utilsBundle');
    try {
      for (const [width, height] of [[640, 360], [1280, 720]]) {
        const capture = async (name, action, lastColour = 'red', checkFrame = null) => {
          const base = `${dir}/${width}-${name}`;
          await ok(`record on ${base}.webm --pause=0 --lead=0 --tail=0`);
          await action();
          // Let the browser draw several frames, without making the test depend on a time budget.
          await ok('eval new Promise(resolve => { let n = 0; const frame = () => ++n === 10 ? resolve() : requestAnimationFrame(frame); requestAnimationFrame(frame); })');
          const saved = await ok('record off');
          assert.doesNotMatch(saved, /the page changed size/, saved);
          const decoded = require('child_process').spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-i', `${base}.webm`, '-vsync', '0', `${base}-%03d.png`], { encoding: 'utf8' });
          assert.equal(decoded.status, 0, decoded.stderr);
          const files = fs.readdirSync(dir).filter(file => file.startsWith(`${width}-${name}-`) && file.endsWith('.png')).sort();
          assert.ok(files.length, `${name}: no decoded frames`);
          let gridFrames = 0;
          // Under load, a new page can send one frame drawn at the window's width before the emulated
          // viewport applies to it (stripes 82px wide at 640, from the 800px window), scaled to fit. One
          // such frame is let through; a recording that stays at the wrong scale still fails.
          const offScale = [];
          let lastRuns = [];
          let lastImage = null;
          for (const file of files) {
            const image = PNG.sync.read(fs.readFileSync(`${dir}/${file}`));
            assert.deepEqual([image.width, image.height], [width, height]);
            const runs = [];
            let colour = null;
            let start = 0;
            for (let x = 0; x < width; x += 1) {
              const i = (150 * width + x) * 4;
              const [r, g, b] = image.data.slice(i, i + 3);
              const next = r > 180 && g < 80 && b < 80 ? 'red' : g > 180 && r < 80 && b < 80 ? 'green' : null;
              if (next !== colour) {
                if (colour) runs.push({ colour, width: x - start });
                colour = next;
                start = x;
              }
            }
            if (colour) runs.push({ colour, width: width - start });
            lastRuns = runs;
            lastImage = image;
            if (runs.length < 2) continue;
            gridFrames += 1;
            if (!runs.slice(0, 2).every(run => Math.abs(run.width - 100) <= 4)) offScale.push(`${file}: ${JSON.stringify(runs.slice(0, 4))}`);
          }
          assert.ok(offScale.length <= 1 && !offScale.some(f => f.startsWith(`${files.at(-1)}:`)), offScale.join('\n'));
          assert.ok(gridFrames, `${name}: the grid never appeared`);
          assert.equal(lastRuns[0]?.colour, lastColour, `${name}: the final page content was not captured`);
          checkFrame?.(lastImage, files.at(-1));
        };
        await ok('goto about:blank');
        await ok(`viewport ${width}x${height}`);
        await capture('navigation', async () => {
          await ok(`goto ${url}/grid`);
          await ok('wait text "WIDE PATTERN"');
          assert.equal(await ok('eval document.readyState'), 'interactive', 'record while load is still blocked');
        });
        await ok('goto about:blank');
        await capture('restart', async () => {
          await ok(`goto ${url}/grid`);
          await ok('wait text "WIDE PATTERN"');
          assert.equal(await ok('eval document.readyState'), 'interactive');
        });
        await capture('reload', async () => {
          await ok('reload');
          await ok('wait text "WIDE PATTERN"');
          assert.equal(await ok('eval document.readyState'), 'interactive');
        });
        await capture('spa', async () => {
          await ok('eval history.pushState({}, "", "#spa"); const h = document.querySelector("h1"); h.textContent = "SPA PATTERN"; h.style.cssText = "background: white; color: black; width: 300px; height: 40px; margin: 0"');
        }, 'red', (image, file) => {
          let white = 0;
          for (let y = 0; y < Math.min(50, image.height); y += 1) {
            for (let x = 0; x < Math.min(320, image.width); x += 1) {
              const i = (y * image.width + x) * 4;
              if (image.data[i] > 240 && image.data[i + 1] > 240 && image.data[i + 2] > 240) white += 1;
            }
          }
          assert.ok(white > 100, `${file}: SPA landmark was not captured`);
        });
      }
    } finally {
      for (const res of pending) res.end();
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('goes back to a page from the back/forward cache without waiting for loads that never come', async () => {
    await ok(`goto ${site.url}/`);
    await ok(`goto ${site.url}/other`);
    const started = Date.now();
    assert.match(await ok('back'), /^Back to: \S+\/$/);
    assert.ok(Date.now() - started < 2000, `back took ${Date.now() - started}ms`);
    await ok(`goto ${site.url}/`);
  });

  it('goes back and forward, and says when there is nowhere to go', async () => {
    await ok(`goto ${site.url}/`);
    await ok('click text=Other');
    await waitFor(async () => /\/other$/.test(await ok('info').then(t => t.split('\n')[0])), 'the other page');
    assert.match(await ok('back'), /^Back to: \S+\/$/);
    assert.match(await ok('forward'), /^Forward to: \S+\/other$/);
    await ok('tab new');
    const nowhere = await repl.run('back');
    assert.equal(nowhere.status, 'error');
    assert.match(nowhere.output, /No page to go back to/);
    await ok('tab close');
    await ok(`goto ${site.url}/`);
  });

  it('says a new tab whose page failed to load stays open and selected', async () => {
    const failed = await repl.run('tab new http://127.0.0.1:9/');
    assert.equal(failed.status, 'error');
    assert.match(failed.output, /The new tab stays open and selected; tab close closes it\./);
    await ok('tab close');
    assert.match(await ok('info'), /Title: Fixture$/m, 'back to the tab before');
    const missing = await repl.run(`tab new ${site.url}/no-such-page`);
    assert.equal(missing.status, 'error');
    assert.match(missing.output, /The page did not load: #\d+ \S+\/no-such-page 404, then failed: net::\S+\n/);
    assert.equal(missing.output.match(/then failed/g).length, 1, 'why, said once');
    await ok('tab close');
  });

  it('greps the snapshot by role, name or flag, with where each hit sits', async () => {
    assert.match(await ok('snapshot --grep alert'), /region "Results" › alert \[ref=(?:f\d+)?e\d+\]: Could not load results\./);
    assert.match(await ok('snapshot --grep disabled'), /region "Results" › button "Refresh Results" \[disabled\] \[ref=(?:f\d+)?e\d+\]/);
    assert.match(await ok('snapshot --grep "refresh results"'), /Refresh Results/, 'any case, quotes allowed');
    assert.match(await ok('snapshot --grep "button \\"Refresh Results\\""'), /button "Refresh Results"/, 'escaped quotes, as typed in a shell');
    assert.match(await ok('snapshot --grep nothing-like-this'), /No snapshot lines match/);
    const ref = /button "Go" \[ref=((?:f\d+)?e\d+)\]/.exec(await ok('snapshot --grep "button \"Go\""'))[1];
    assert.match(await ok(`snapshot ${ref}`), /^- button "Go"/);
    assert.match(await ok('snapshot --regex "Refresh R\\w+"'), /button "Refresh Results"/, 'a regular expression');
    assert.match(await ok('snapshot --regex refresh'), /No snapshot lines match/, 'as written, case and all');
    assert.match((await repl.run('snapshot --regex (')).output, /Not a regular expression/);
    assert.match(await ok('find --regex R\\w+ Results'), /^\(playwright-cli's find --regex is snapshot --regex <pattern> here\)\n[\s\S]*Refresh Results/);
    assert.match(await ok('find --regex "Refresh R\\w+"'), /Refresh Results/, 'double-quoted, its backslashes kept');
    const { spawnSync } = require('child_process');
    const sent = spawnSync(process.execPath, [require('path').join(__dirname, '..', 'bin', 'pw-repl.js'), 'send', '-e', repl.socket, 'find', '--regex', 'Refresh R\\w+'], { encoding: 'utf8' });
    assert.match(sent.stdout, /Refresh Results/, 'through send, as split words');
  });

  it('after closing its own tab, goes back only to a tab it opened', async () => {
    await ok(`tab new ${site.url}/?first`);
    await ok(`tab new ${site.url}/?second`);
    await ok('tab close');
    assert.match(await ok('info'), /URL: +\S+\?first$/m, 'back to the tab it opened before');
    await ok('tab 0');
    await ok(`tab new ${site.url}/?third`);
    assert.match(await ok('tab close'), /no tab is selected now/, 'tab [0] was not opened by this REPL');
    const refused = await repl.run('info');
    assert.equal(refused.status, 'error');
    assert.match(refused.output, /No tab is selected/);
    assert.match(await ok('tab'), /No tab is selected/);
    await ok('tab close first');
    await ok('tab 1');
    assert.match(await ok('info'), /URL: +\S+127\.0\.0\.1:\d+\/$/m);
  });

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
    await ok('eval ws.send("push:{\\"a\\":1}"); ws.send("binary"); listen()');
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
