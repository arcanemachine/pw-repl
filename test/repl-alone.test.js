// REPLs that each need a Chromium of their own: they quit, time out or are killed. A file of their
// own, so they run alongside the tests that share one browser (sharedBrowser, test/harness.js).
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { SKIP, waitFor, startChrome, startSite, startRepl } = require('./harness');

describe('quitting a REPL that changed a tab', { skip: SKIP }, () => {
  let chrome, site;

  before(async () => {
    chrome = await startChrome();
    site = await startSite();
  });

  after(async () => {
    site?.stop();
    await chrome?.stop();
  });

  it('leaves the tab as it was: no emulation, the network at full speed, and nothing highlighted', async () => {
    const timed = 'eval (async () => { const t = performance.now(); await fetch("/api/data?" + Math.random()); return Math.round(performance.now() - t); })()';
    const state = 'eval JSON.stringify([matchMedia("(prefers-color-scheme: dark)").matches, innerWidth, navigator.userAgent.includes("Mobile")])';
    const first = await startRepl(chrome.cdpUrl);
    let before;
    try {
      assert.equal((await first.run(`tab new ${site.url}/?quit`)).status, 'ok');
      before = (await first.run(state)).output;
      for (const command of ['emulate mobile', 'emulate dark', 'network slow 700', 'highlight h1']) {
        const result = await first.run(command);
        assert.equal(result.status, 'ok', `${command}\n${result.output}`);
      }
      assert.notEqual((await first.run(state)).output, before, 'emulated');
      assert.ok(Number((await first.run(timed)).output) >= 650, 'slowed');
    } finally {
      await first.stop();
    }
    const second = await startRepl(chrome.cdpUrl);
    try {
      assert.equal((await second.run('tab quit')).status, 'ok');
      assert.equal((await second.run(state)).output, before, 'the emulation was reset on quit');
      assert.ok(Number((await second.run(timed)).output) < 500, 'the network is back to full speed');
      assert.equal((await second.run('eval document.querySelectorAll("x-pw-glass").length')).output, '0', 'the highlight was hidden on quit');
    } finally {
      await second.stop();
    }
  });
});

describe('a command that times out', { skip: SKIP }, () => {
  let chrome, site, repl;

  before(async () => {
    chrome = await startChrome();
    site = await startSite();
    repl = await startRepl(chrome.cdpUrl);
    await repl.run(`tab new ${site.url}/`);
  });

  after(async () => {
    await repl?.stop();
    site?.stop();
    await chrome?.stop();
  });

  it('reports an element that never appeared as an ordinary error, and carries on', async () => {
    const result = await repl.run('click #not-on-the-page');
    assert.equal(result.status, 'error');
    assert.equal(result.unconfirmed, undefined, 'nothing was clicked');
    assert.match(result.output, /^Error: No element matches #not-on-the-page \(waited 5s\)$/m);
    assert.doesNotMatch(result.output, /Outcome unknown/);
    assert.equal((await repl.run('info')).status, 'ok');
  });

  it('says an element that is not enabled may be aria-disabled, and that --force clicks it', async () => {
    const result = await repl.run('click #greyed');
    assert.equal(result.status, 'error');
    assert.equal(result.unconfirmed, undefined, 'nothing was clicked');
    assert.match(result.output, /^Error: Timed out after 5s on #greyed: element is not enabled \(its call log is in the REPL's pane or log\)\nIt may be aria-disabled, which counts as disabled; --force clicks it anyway \(help click\)\.$/m);
    assert.doesNotMatch(result.output, /Outcome unknown/);
  });

  it('reports a click on a covered element as a failure, in a line, and carries on', async () => {
    // Through send, for its exit status too.
    const { spawn } = require('child_process');
    const sent = await new Promise(resolve => {
      const child = spawn(process.execPath, [require('path').join(__dirname, '..', 'bin', 'pw-repl.js'), 'send', '-e', repl.socket, 'click', '#under'], { stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', d => { stdout += d; });
      child.stderr.on('data', d => { stderr += d; });
      child.on('close', status => resolve({ status, stdout, stderr }));
    });
    assert.equal(sent.status, 1, 'the cover is found before the click is sent');
    assert.doesNotMatch(sent.stderr, /completion not confirmed/);
    assert.doesNotMatch(sent.stdout, /snapshot ref/);
    assert.match(sent.stdout, /^Error: Timed out after 5s on #under: <span.*> intercepts pointer events \(its call log is in the REPL's pane or log\)$/m);
    assert.doesNotMatch(sent.stdout, /Outcome unknown|Call log/);
    assert.match(repl.stdout, /Playwright's call log:[\s\S]*attempting click action/, 'the whole log is in the pane');
    assert.equal(repl.exited, false);
    assert.equal((await repl.run('info')).status, 'ok');
  });
});

describe('watch on --changes on a page too busy to snapshot', { skip: SKIP }, () => {
  let chrome, site, repl;

  before(async () => {
    chrome = await startChrome();
    site = await startSite();
    repl = await startRepl(chrome.cdpUrl);
    await repl.run(`tab new ${site.url}/`);
  });

  after(async () => {
    await repl?.stop();
    site?.stop();
    await chrome?.stop();
  });

  it('starts watching anyway instead of disconnecting', async () => {
    // Keeps the page busy for 4s right after watch on sets up, so the first snapshot times out.
    await repl.run('eval Object.defineProperty(window, "__pwReplWatching", { get: () => false, set() { setTimeout(() => { const t = Date.now(); while (Date.now() - t < 4000); }); } })');
    const result = await repl.run('watch on --changes');
    assert.equal(result.status, 'ok', result.output);
    assert.match(result.output, /Could not snapshot the page yet/);
    assert.equal(repl.exited, false);
    assert.equal((await repl.run('info')).status, 'ok');
  });

  it('says a read-only command that timed out changed nothing', async () => {
    // Busy past snapshot's 5s, which Playwright reports as a plain timeout, as it does for one that acted.
    await repl.run('eval setTimeout(() => { const t = Date.now(); while (Date.now() - t < 6000); }); 0');
    const result = await repl.run('snapshot');
    assert.equal(result.status, 'error');
    assert.match(result.output, /Timeout 5000ms exceeded/);
    assert.doesNotMatch(result.output, /Outcome unknown/);
  });
});

describe('quitting at the prompt while a sent command runs', { skip: SKIP }, () => {
  const { spawn } = require('child_process');
  const path = require('path');
  let chrome, site, repl;

  before(async () => {
    chrome = await startChrome();
    site = await startSite();
  });

  after(async () => {
    await repl?.stop();
    site?.stop();
    await chrome?.stop();
  });

  // Sends through pw-repl send, as an agent would, and stops the REPL once the command is running.
  const sendThenQuit = async (command, stop = () => repl.type('quit'), first = []) => {
    // Each test starts its own REPL; the one before is stopped so its socket folder goes too.
    await repl?.stop();
    repl = await startRepl(chrome.cdpUrl);
    await repl.run(`tab new ${site.url}/`);
    for (const line of first) await repl.run(line);
    const sender = spawn(process.execPath, [path.join(__dirname, '..', 'bin', 'pw-repl.js'), 'send', '-e', repl.socket, '-t', '30s', command]);
    let stdout = '';
    let stderr = '';
    sender.stdout.on('data', d => { stdout += d; });
    sender.stderr.on('data', d => { stderr += d; });
    await waitFor(() => repl.stdout.includes(`[server] ${command}`), 'the command to start');
    await new Promise(r => setTimeout(r, 300));
    stop();
    const code = await new Promise(resolve => sender.on('exit', resolve));
    await waitFor(() => repl.exited, 'the REPL to exit');
    return { code, stdout, stderr };
  };

  it('answers a command that changes the page as not confirmed', async () => {
    const result = await sendThenQuit('click #not-on-the-page');
    assert.equal(result.code, 2, result.stderr);
    assert.match(result.stdout, /quit before this command finished; its outcome is unknown/);
    assert.match(result.stderr, /completion not confirmed/);
    assert.doesNotMatch(result.stdout, /Disconnecting/, "the quit's own output is not the sender's");
  });

  it('answers it the same way when the REPL is stopped by a signal', async () => {
    const result = await sendThenQuit('click #not-on-the-page', () => repl.proc.kill('SIGTERM'));
    assert.equal(result.code, 2, result.stderr);
    assert.match(result.stdout, /its outcome is unknown/);
  });

  it('answers a read-only command that the browser would never end as interrupted', async () => {
    const result = await sendThenQuit('wait request /never 30s');
    assert.equal(result.code, 1, result.stderr);
    assert.match(result.stdout, /The REPL quit before this command finished\.$/m);
    assert.doesNotMatch(result.stderr, /cannot reach|not answering/);
  });

  it('answers a watch new --wait, which runs beside the queue, as interrupted', async () => {
    const result = await sendThenQuit('watch new --wait 30s', undefined, ['watch on']);
    assert.equal(result.code, 1, result.stderr);
    assert.match(result.stdout, /The REPL quit before this command finished\.$/m);
  });
});

describe('a REPL whose browser goes away, started with --no-reconnect', { skip: SKIP }, () => {
  let chrome, repl;

  before(async () => {
    chrome = await startChrome();
    repl = await startRepl(chrome.cdpUrl, {}, ['--no-reconnect']);
  });

  after(async () => {
    await repl?.stop();
    await chrome?.stop();
  });

  it('exits, saying how to start it again', async () => {
    await chrome.stop();
    await waitFor(() => repl.exited, 'the REPL to exit');
    assert.match(repl.stdout, new RegExp(`Chromium connection lost at \\S+ \\(WebSocket closed with code 1006\\); queued commands will not run\\. Start the REPL again to carry on: pw-repl serve --no-reconnect ${repl.socket}`));
    assert.equal(repl.code, 1, 'a failure, to whatever started it');
    assert.ok(!fs.existsSync(repl.socket), 'no socket left for where and send to find');
  });
});

describe('closing the terminal of a serving REPL', { skip: SKIP }, () => {
  let chrome, repl;

  before(async () => {
    chrome = await startChrome();
    repl = await startRepl(chrome.cdpUrl);
  });

  after(async () => {
    await repl?.stop();
    await chrome?.stop();
  });

  it('removes the socket on SIGHUP', async () => {
    assert.ok(fs.existsSync(repl.socket));
    repl.proc.kill('SIGHUP');
    await waitFor(() => repl.exited, 'the REPL to exit');
    assert.equal(fs.existsSync(repl.socket), false);
  });
});

describe('a recording whose ffmpeg exits before record off', { skip: SKIP }, () => {
  let chrome, repl, dir;

  before(async () => {
    chrome = await startChrome();
    dir = fs.mkdtempSync(require('path').join(require('os').tmpdir(), 'pw-repl-record-'));
    // An ffmpeg that takes frames until the test has it fail, leaving what it wrote so far.
    const fake = `${dir}/ffmpeg`;
    fs.writeFileSync(fake, `#!/bin/sh
case "$*" in *-encoders*) echo " V....D libvpx  VP8"; exit 0;; esac
for out; do :; done
cat >/dev/null &
while [ ! -f ${dir}/fail ]; do sleep 0.05; done
[ -f ${dir}/partial ] && printf webm > "$out"
echo "fake ffmpeg: failed" >&2
exit 1
`, { mode: 0o755 });
    // Its own REPL, for an ffmpeg of its own.
    repl = await startRepl(chrome.cdpUrl, { PW_FFMPEG: fake });
  });

  after(async () => {
    await repl?.stop();
    await chrome?.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const ok = async command => {
    const result = await repl.run(command);
    assert.equal(result.status, 'ok', `${command}\n${result.output}`);
    return result.output;
  };

  it('ends it then, says so, and fails the next record off once', async () => {
    await ok('tab new about:blank');
    assert.match(await ok(`record on ${dir}/lost.webm --pause=0 --lead=0 --tail=0`), /^Recording the selected tab/);
    fs.writeFileSync(`${dir}/fail`, '');
    await waitFor(async () => /not being recorded/.test(await ok('record')), 'the recording to end');
    assert.match(await ok('record'), /Your last recording, ended at \S+: ffmpeg exited while recording, which ended it \(help record --all\)\. Nothing was saved: ffmpeg wrote no video \(\d+ frames sent; it exited with 1: fake ffmpeg: failed\)\.$/);
    assert.ok(!fs.existsSync(`${dir}/lost.webm`));
    const off = await repl.run('record off');
    assert.equal(off.status, 'error', 'record off fails with it');
    assert.match(off.output, /ffmpeg exited while recording/);
    assert.equal((await repl.run('record off')).status, 'ok', 'once');
    // Cut short with a file: saved, and still a failure.
    fs.rmSync(`${dir}/fail`);
    fs.writeFileSync(`${dir}/partial`, '');
    await ok(`record on ${dir}/cut.webm --pause=0 --lead=0 --tail=0`);
    fs.writeFileSync(`${dir}/fail`, '');
    await waitFor(async () => /not being recorded/.test(await ok('record')), 'the recording to end');
    const cut = await repl.run('record off');
    assert.equal(cut.status, 'error', cut.output);
    assert.match(cut.output, /ffmpeg exited while recording, which ended it \(help record --all\)\. Saved: \S+cut\.webm \(\d+x\d+, 1 KB\)\nffmpeg exited with 1 \(fake ffmpeg: failed\), so the file holds only what it had written, short of the [\d.]+s recorded/);
    assert.ok(fs.existsSync(`${dir}/cut.webm`));
  });
});

describe('a REPL killed while it profiles', { skip: SKIP }, () => {
  let chrome, site;

  before(async () => {
    chrome = await startChrome();
    site = await startSite();
  });

  after(async () => {
    site?.stop();
    await chrome?.stop();
  });

  // Chrome traces one at a time: one left running would refuse every profile after it, and DevTools'.
  it('leaves no trace running in the browser: the next profile on starts', async () => {
    const first = await startRepl(chrome.cdpUrl);
    try {
      assert.equal((await first.run(`tab new ${site.url}/slow-map?killed`)).status, 'ok');
      const on = await first.run('profile on');
      assert.equal(on.status, 'ok', on.output);
      // While it runs, no other trace can start: what the kill must not leave behind.
      const other = await startRepl(chrome.cdpUrl);
      try {
        assert.equal((await other.run('tab killed')).status, 'ok');
        const refused = await other.run('profile on');
        assert.equal(refused.status, 'error');
        assert.match(refused.output, /The browser is already recording a trace, and records one at a time/);
      } finally {
        await other.stop();
      }
      first.proc.kill('SIGKILL');
      await waitFor(() => first.exited, 'the REPL to die');
    } finally {
      await first.stop();
    }
    const second = await startRepl(chrome.cdpUrl);
    try {
      assert.equal((await second.run('tab killed')).status, 'ok');
      const on = await second.run('profile on');
      assert.equal(on.status, 'ok', on.output);
      const off = await second.run('profile off');
      assert.match(off.output, /^Profiled http:\/\/127\.0\.0\.1:\d+\/slow-map\?killed for /);
    } finally {
      await second.stop();
    }
  });
});

describe('a page whose sockets were open before the REPL connected', { skip: SKIP }, () => {
  let chrome, site;

  before(async () => {
    chrome = await startChrome();
    site = await startSite();
  });

  after(async () => {
    site?.stop();
    await chrome?.stop();
  });

  it('shows them from their next message, with their URL when the page has only one open', async () => {
    // A REPL opens the pages and quits; they stay open, with their sockets, for the next one.
    const first = await startRepl(chrome.cdpUrl);
    try {
      for (const command of [`tab new ${site.url}/socket-page?listen`, 'wait message second', `tab new ${site.url}/socket-page#two`, 'wait message "echo hello 1"',
        `eval window.other = new WebSocket("${site.url.replace('http://127.0.0.1', 'ws://localhost')}/socket"); new Promise(r => other.onopen = r)`]) {
        const result = await first.run(command);
        assert.equal(result.status, 'ok', `${command}\n${result.output}`);
      }
    } finally {
      await first.stop();
    }
    const repl = await startRepl(chrome.cdpUrl);
    const ok = async command => {
      const result = await repl.run(command);
      assert.equal(result.status, 'ok', `${command}\n${result.output}`);
      return result.output;
    };
    try {
      await ok('tab listen');
      await ok('eval ws.send("push:after"); fetch("/events/push?later")');
      await ok('wait message later');
      // A socket's first frames are held a moment, and the URLs looked up after.
      let listed = '';
      await waitFor(async () => / websocket ws:.*before the REPL.* 1 received/.test(listed = await ok('requests')) && / eventsource http:/.test(listed), 'both, with their URLs');
      const socket = listed.match(/^#(\d+) \S+ GET open - websocket ws:\S+\/socket \(opened before the REPL connected; 1 sent, 1 received\)$/m);
      assert.ok(socket, listed);
      assert.match(listed, /^#\d+ \S+ GET open - eventsource http:\S+\/events \(opened before the REPL connected; 1 received\)$/m);
      assert.match(await ok(`messages #${socket[1]}`), /\S+ sent push:after\n\S+ received after$/);
      // Closed: the page reconnects, and its new socket is listed once.
      await ok('websocket close');
      await ok('wait message "echo hello 2"');
      listed = await ok('requests');
      assert.match(listed, new RegExp(`^#${socket[1]} \\S+ GET closed \\d+ms websocket `, 'm'));
      assert.equal(listed.match(/ open - websocket /g).length, 1, listed);
      assert.match(listed, / open - websocket ws:\S+\/socket \(1 sent, 1 received\)$/m);

      // Two open to different URLs: neither can be told, so neither is named, and close by number refuses.
      await ok('tab two');
      await ok('eval ws.send("push:a"); other.send("push:b")');
      await ok('wait message b');
      const unnamed = /^#(\d+) \S+ GET open - websocket \(URL unknown\) \(opened before the REPL connected; 1 sent, 1 received\)$/gm;
      let unknown = null;
      await waitFor(async () => (unknown = (await ok('requests')).match(unnamed))?.length === 2, 'both, unnamed');
      const id = unknown[0].match(/^#(\d+)/)[1];
      assert.match((await repl.run(`websocket close #${id}`)).output, new RegExp(`#${id} was opened before the REPL connected, and its URL is unknown`));
    } finally {
      await repl.stop();
    }
  });
});
