// A REPL that loses its browser and reconnects, through a link the test cuts and restores (startLink).
const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { SKIP, waitFor, startLink, startChrome, startSite, startRepl } = require('./harness');

const BIN = path.join(__dirname, '..', 'bin', 'pw-repl.js');
const HAS_TMUX = spawnSync('tmux', ['-V']).status === 0;

describe('a REPL that loses its browser', { skip: SKIP || (process.execve ? false : 'this Node has no process.execve') }, () => {
  let chrome, other, site, link, repl;

  before(async () => {
    [chrome, other, site] = await Promise.all([startChrome(), startChrome(), startSite()]);
  });

  after(async () => {
    site?.stop();
    await Promise.all([chrome?.stop(), other?.stop()]);
  });

  beforeEach(async () => {
    link = await startLink(chrome.cdpUrl);
    repl = await startRepl(link.cdpUrl);
  });

  afterEach(async () => {
    await repl.stop();
    await link.cut();
  });

  // Not spawnSync: the link runs in this process.
  const pwRepl = (args, input = '') => new Promise(resolve => {
    const child = spawn(process.execPath, [BIN, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', d => { output += d; });
    child.on('close', code => resolve({ code, output }));
    child.stdin.end(input);
  });

  const count = text => repl.stdout.split(text).length - 1;
  const waiting = () => waitFor(() => /Waiting for Chrome at \S+ since \S+\n$/.test(repl.stdout), 'the REPL to wait for its browser');
  const back = times => waitFor(() => count('Serving commands on') === times + 1, 'the REPL to reconnect');

  it('waits, reconnects in the same process, and runs nothing again', async () => {
    await repl.runAs('ann', `tab new ${site.url}/`);
    const running = repl.runAs('ann', 'eval document.title = "ran"; new Promise(() => {})');
    await waitFor(() => count('[server:ann] eval'), 'the eval to start');
    const queued = repl.runAs('ben', 'tab close 0');
    repl.type('@q1 tab close 0');
    // Answered after the line above was read, which is then queued behind the eval.
    await repl.request('{}');
    await link.cut();
    const cutOff = await running;
    assert.match(cutOff.output, /^The connection to Chrome was lost before this command finished; its outcome is unknown\. The REPL reconnects by itself/m);
    assert.equal(cutOff.unconfirmed, true);
    const dropped = await queued;
    assert.match(dropped.output, /^Not run: the connection to Chrome was lost before it began\./);
    assert.equal(dropped.unconfirmed, undefined, 'known not to have run');
    await waiting();
    assert.ok(count('[[pw-done:q1:error]]'), 'a line send typed in is answered too');
    assert.match(repl.stdout, /Chromium connection lost at \S+ \(WebSocket closed with code 1006\); the REPL reconnects/);

    const refused = await repl.runAs('ann', 'tab');
    assert.deepEqual([refused.code, refused.starting, refused.waiting], [503, true, true]);
    assert.match(refused.output, /reconnects by itself once Chrome answers at \S+; do not start another\. Nothing was run\.$/);
    const where = await pwRepl(['where', '-e', repl.socket]);
    assert.equal(where.code, 64);
    assert.match(where.output, /^browser: nothing answers at \S+$/m, 'no word of starting one');
    assert.match(where.output, /^server: \S+: The REPL lost its connection to Chrome at \S+, and reconnects by itself .*do not start another\.$/m);

    await link.restore();
    await back(1);
    assert.match(repl.stdout, /Reconnected at \S+ to the same Chrome, which had kept running\n/);
    assert.equal(repl.exited, false, 'the process it was started as');
    const tabs = (await repl.runAs('new', 'tab')).output;
    assert.equal(tabs.match(/^[* ] \[\d+\]/gm).length, 2, 'both tabs still open: the queued closes never ran');
  });

  it('tells each client from before once, and refuses its refs until it takes a snapshot of that tab', async () => {
    for (const client of ['ann', 'ben']) await repl.runAs(client, client === 'ann' ? `tab new ${site.url}/?refs` : 'tab');
    const ref = /button "Go" \[ref=(e\d+)\]/.exec((await repl.runAs('ann', 'snapshot')).output)[1];
    await link.cut();
    await waiting();
    await link.restore();
    await back(1);
    for (const client of ['ann', 'ben']) {
      const told = await repl.runAs(client, 'tab close 0');
      assert.equal(told.status, 'error');
      assert.match(told.output, /^Not run: the REPL lost its connection to Chrome at \S+ and reconnected at \S+ to the same Chrome.*tab numbers may have changed\./);
      assert.equal((await repl.runAs(client, 'tab ?refs')).status, 'ok', 'said once');
    }
    // Refs start from e1 again, so ben's snapshot would give ann's old ref to some element.
    assert.match((await repl.runAs('ben', 'snapshot')).output, new RegExp(`\\[ref=${ref}\\]`));
    for (const command of [`click ${ref}`, `fill ${ref} x`, `eval el => el.id ${ref}`, `click aria-ref=${ref}`, `click "aria-ref=${ref} >> nth=0"`]) {
      const old = await repl.runAs('ann', command);
      assert.equal(old.status, 'error', command);
      assert.match(old.output, new RegExp(`^Error: ${ref} may be from before the REPL reconnected`), command);
    }
    assert.equal((await repl.runAs('ann', `fill #name ${ref}`)).status, 'ok', 'text that reads as a ref is not one');
    assert.equal((await repl.runAs('ben', `click ${ref}`)).status, 'ok', 'his own');
    await repl.runAs('ann', 'snapshot');
    assert.equal((await repl.runAs('ann', `click ${ref}`)).status, 'ok', 'hers again');
    await repl.runAs('ann', `tab new ${site.url}/other`);
    assert.doesNotMatch((await repl.runAs('ann', 'count e1')).output, /reconnected/, 'a tab opened since has no old refs');
  });

  it('says that another Chrome answered, does not open the start URL again, and stops while it waits', async () => {
    await repl.stop();
    repl = await startRepl(link.cdpUrl, { PW_START_URL: `${site.url}/other?start` });
    await link.cut();
    await waiting();
    await link.restore(other.cdpUrl);
    await back(1);
    assert.match(repl.stdout, /Reconnected at \S+ to a different Chrome: it was restarted, or another one took its place\n/);
    assert.doesNotMatch((await repl.runAs('new', 'tab')).output, /other\?start/, 'this Chrome never had it');
    await link.cut();
    await waiting();
    repl.proc.kill('SIGTERM');
    await waitFor(() => repl.exited, 'the REPL to stop');
    assert.equal(repl.code, 0);
    assert.ok(!fs.existsSync(repl.socket), 'no socket left');
  });

  it('in the background, answers what attach sends while it waits', async () => {
    await repl.stop();
    const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'pw-repl-sock-'));
    const socket = path.join(dir, 'repl.sock');
    const starting = spawn(process.execPath, [BIN, 'serve', '--background', '-e', socket], { env: { ...process.env, PW_CDP_URL: link.cdpUrl }, stdio: 'ignore' });
    try {
      await new Promise(resolve => starting.on('close', resolve));
      const pid = fs.readFileSync(path.join(dir, 'repl.pid'), 'utf8');
      await link.cut();
      await waitFor(() => /Waiting for Chrome at/.test(fs.readFileSync(path.join(dir, 'repl.log'), 'utf8')), 'the REPL to wait for its browser');
      const attached = await pwRepl(['attach', '-e', socket], 'tab\n');
      assert.match(attached.output, /The REPL lost its connection to Chrome at \S+, and reconnects by itself .*Nothing was run\./);
      assert.equal(fs.readFileSync(path.join(dir, 'repl.pid'), 'utf8'), pid);
      assert.equal((await pwRepl(['stop', '-e', socket])).code, 0);
      assert.deepEqual(fs.readdirSync(dir), ['repl.log'], 'its socket and pid file are gone');
    } finally {
      await pwRepl(['stop', '-e', socket]);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('drops what is piped in while it waits, and stops when its input ends', async () => {
    const tabsBefore = (await repl.runAs('new', 'tab')).output.match(/^[* ] \[\d+\]/gm).length;
    await link.cut();
    await waiting();
    repl.type('tab new about:blank');
    await link.restore();
    await back(1);
    // Answered after any line the REPL took in before it.
    await repl.runAs('new', 'tab'); // The notice: this client was here before.
    assert.equal((await repl.runAs('new', 'tab')).output.match(/^[* ] \[\d+\]/gm).length, tabsBefore);
    await link.cut();
    await waiting();
    repl.proc.stdin.end();
    await waitFor(() => repl.exited, 'the REPL to stop');
    assert.match(repl.stdout, /Input ended; disconnecting\.\s*$/);
  });

  it('in a terminal, drops what is typed while it waits, and keeps the history', { skip: HAS_TMUX ? false : 'tmux is not installed' }, async () => {
    await repl.stop();
    const session = `pw-reconnect-test-${process.pid}`;
    const tmux = (...args) => spawnSync('tmux', args, { encoding: 'utf8' }).stdout;
    const pane = () => tmux('capture-pane', '-t', session, '-p', '-J', '-S', '-').trimEnd();
    const type = (...keys) => tmux('send-keys', '-t', session, ...keys);
    const prompts = n => waitFor(() => /pw>$/.test(pane()) && pane().split('Run \'help\'').length - 1 === n, 'the prompt');
    tmux('new-session', '-d', '-x', '200', '-s', session, '-e', `PW_CDP_URL=${link.cdpUrl}`, `${process.execPath} ${BIN} run`);
    try {
      await prompts(1);
      type('sleep 1', 'Enter');
      await waitFor(() => /^pw> sleep 1\n[\s\S]*pw>$/m.test(pane()), 'the command to end');
      await link.cut();
      await waitFor(() => /Waiting for Chrome at .*\(Ctrl-C stops\)$/.test(pane()), 'the REPL to wait for its browser');
      type('tab new about:blank', 'Enter');
      type('half a line');
      await link.restore();
      await prompts(2);
      assert.doesNotMatch(pane(), /tab new about:blank|half a line/);
      type('Up');
      await waitFor(() => /pw> sleep 1$/.test(pane()), 'the last command, from the history');
      type('C-u');
      type('@t1 tab', 'Enter');
      await waitFor(() => /\[\[pw-done:t1:error\]\]/.test(pane()), 'a line send typed in to be refused');
      assert.match(pane(), /Not run: the REPL lost its connection to Chrome/);
      type('@t2 tab', 'Enter');
      await waitFor(() => /\[\[pw-done:t2:ok\]\]/.test(pane()), 'the next to run');
    } finally {
      tmux('kill-session', '-t', session);
    }
  });
});
