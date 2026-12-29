const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { SKIP, waitFor, sharedBrowser } = require('./harness');
const { connectTo } = require('../lib/connection');

describe('the REPL profiling, listing and watching tabs', { skip: SKIP }, () => {
  let chrome, site, repl;
  const { ok, pwSend, sendFile } = sharedBrowser(started => { ({ chrome, site, repl } = started); });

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
    const user = await chromium.connectOverCDP((await connectTo(chrome.cdpUrl, 5000)).transport, { noDefaults: true });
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

  it('opens a tab behind the user\'s, with tab new or a ControlOrMeta click', async () => {
    const { chromium } = require('playwright-core');
    // The user's tab: no client uses it, and it is told nothing, so it says truly whether it is in front.
    const user = await chromium.connectOverCDP((await connectTo(chrome.cdpUrl, 5000)).transport, { noDefaults: true });
    try {
      const theirs = await user.contexts()[0].newPage();
      await theirs.goto(`${site.url}/?user-front`);
      await theirs.bringToFront();
      const count = () => user.contexts()[0].pages().length;
      const front = () => theirs.evaluate(() => document.visibilityState);
      assert.equal(await front(), 'visible');
      await ok(`tab new ${site.url}/?behind`);
      assert.equal(await front(), 'visible', 'tab new');
      await ok('eval document.body.insertAdjacentHTML("beforeend", `<a id="opens" href="/?opened" target="_blank">Opens</a>`)');
      let tabs = count();
      await ok('click #opens --modifiers=ControlOrMeta');
      await waitFor(() => count() === tabs + 1, 'the tab opened behind');
      assert.equal(await front(), 'visible', 'the click with ControlOrMeta');
      tabs = count();
      await ok('click #opens');
      await waitFor(() => count() === tabs + 1, 'the tab opened in front');
      await waitFor(async () => await front() === 'hidden', 'a plain click bringing its tab to the front');
    } finally {
      await user.close();
    }
  });

  it('lists the tabs when some are frozen, whether they froze before their first listing or after', async () => {
    const { chromium } = require('playwright-core');
    const user = await chromium.connectOverCDP((await connectTo(chrome.cdpUrl, 5000)).transport, { noDefaults: true });
    const browser = await user.newBrowserCDPSession();
    const frozen = [];
    const freeze = async name => {
      const { targetId } = await browser.send('Target.createTarget', { url: `${site.url}/?${name}`, background: true });
      frozen.push(targetId);
      const page = () => user.contexts()[0].pages().find(p => p.url().endsWith(`?${name}`));
      await waitFor(page, name);
      await page().waitForLoadState();
      return () => page().evaluate(() => { setTimeout(() => { for (;;); }); });
    };
    try {
      const later = await freeze('frozen-later');
      await ok('tab');
      await later();
      await (await freeze('frozen-first'))();
      const listing = await ok('tab');
      for (const name of ['frozen-first', 'frozen-later']) assert.match(listing, new RegExp(`\\?${name}\\n +"\\[no answer: the tab is busy or frozen`), name);
      assert.match(listing, /^\* .*\n +"Fixture"$/m, 'the others as ever');
    } finally {
      for (const targetId of frozen) await browser.send('Target.closeTarget', { targetId });
      await waitFor(async () => !/\?frozen/.test(await ok('tab')), 'the frozen tabs closing');
      await user.close();
    }
  });

  it('groups the tabs under their windows when there are several, and labels a window', async () => {
    assert.doesNotMatch(await ok('tab'), /^Window/m, 'one window: the listing as ever');
    const { chromium } = require('playwright-core');
    const user = await chromium.connectOverCDP((await connectTo(chrome.cdpUrl, 5000)).transport, { noDefaults: true });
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
});
