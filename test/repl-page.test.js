const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { SKIP, waitFor, sharedBrowser } = require('./harness');

// The ffmpeg record would use, if any: its tests are skipped without one, as the browser's are without Chromium.
const FFMPEG = (() => { try { return require('../lib/record').findFfmpeg('webm'); } catch { return null; } })();

describe('the REPL waiting, emulating, taking screenshots and recording', { skip: SKIP }, () => {
  let site, repl;
  const { ok, pwSend } = sharedBrowser(started => { ({ site, repl } = started); });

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

  it('waits for the page to go idle: a streamed answer to its end, and says what happened', async () => {
    // The answer: some of it at once, then nothing until the test ends its stream.
    await ok('eval fetch("/events").then(async r => { for await (const part of r.body.pipeThrough(new TextDecoderStream())) out.textContent += part; out.textContent += "END"; }); 0');
    const early = await repl.run('wait idle --idle-time 200ms 1s');
    assert.match(early.output, /^Error: Not idle for 200ms within 1s: #\d+ \S+\/events has been under way for [\d.]+m?s\. If one never ends \(a long poll\), wait request <part> waits for the one that matters$/);
    // Whether it sees the page change depends on which comes first, its first look or the end.
    const waited = repl.run('wait idle 5s');
    await fetch(`${site.url}/events/end`);
    assert.match((await waited).output, /^Idle for 500ms, after [\d.]+m?s: 1 request finished \(#\d+ \/events\)(?:, the page changed until [\d.]+m?s)?$/);
    assert.match(await ok('text #out'), /END$/);
    // With nothing going on, it says so rather than look like a wait that worked.
    assert.match(await ok('wait idle --idle-time=200ms'), /^Idle, but nothing happened: no request since the previous command began, and no change in the page in the 200ms watched\./);
  });

  it('waits for the page to go idle over its frames and shadow roots, or over one part of it', async () => {
    for (const ticking of ['document.querySelector("#out")', 'document.body.appendChild(document.createElement("x-chat")).attachShadow({ mode: "open" })', 'document.body.appendChild(document.createElement("iframe")).contentDocument.body']) {
      await ok(`eval window.root = ${ticking}; window.n = 0; window.clock = setInterval(() => { root.textContent = "tick " + ++n; }, 20); 0`);
      const busy = await repl.run('wait idle --idle-time 100ms 300ms');
      assert.match(busy.output, /^Error: Not idle for 100ms within 300ms: the page was still changing\. If part of the page never stops \(a clock\), wait idle <selector> /, ticking);
      assert.match(await ok('wait idle #go --idle-time 100ms 5s'), /no change in #go in the 100ms watched/, 'the part named is quiet');
      await ok('eval clearInterval(clock)');
    }
    // An alert holds the page: said, rather than taken for a page at rest.
    await ok('eval setTimeout(() => alert("Stop"), 0); 0');
    await waitFor(async () => /alert "Stop"/.test((await repl.run('dialog')).output), 'the alert');
    assert.match((await repl.run('wait idle --idle-time 200ms 600ms')).output, /a dialog is open, which holds the page\. dialog shows it, and dialog accept or dialog dismiss answers it/);
    await ok('dialog dismiss');
    assert.match((await repl.run('wait idle #nowhere 300ms --idle-time 100ms')).output, /^Error: No element matches #nowhere within 300ms$/);
    assert.match((await repl.run('wait idle --idle-time 5s 2s')).output, /^Error: The page must stay quiet for 5s \(--idle-time\), and the wait is only 2s: give it longer, as in wait idle --idle-time 5s 15s$/);
    assert.match((await repl.run('wait idle 300')).output, /^Error: The page must stay quiet for 500ms \(--idle-time\), and the wait is only 300ms/, 'the default counts too');
    assert.match((await repl.run('wait idle --idle-time soon')).output, /^Error: --idle-time is how long the page must be quiet/);
  });

  it('waits for an element that comes with the answer to go idle, and not for a sound that plays', async () => {
    await ok('eval fetch("/api/held").then(() => document.body.insertAdjacentHTML("beforeend", "<p id=late>Here</p>")); 0');
    const waited = repl.run('wait idle #late --idle-time 200ms 5s');
    // Time for its first look, which finds nothing. Later than this, the element is only there already.
    await new Promise(r => setTimeout(r, 300));
    await fetch(`${site.url}/api/release`);
    assert.match((await waited).output, /^Idle for 200ms, after [\d.]+m?s: 1 request finished \(#\d+ \/api\/held\)(?:, #late changed until [\d.]+m?s)?$/);
    // Sanity check: the sound is still being fetched.
    await ok('eval document.body.append(Object.assign(new Audio("/api/held"), { preload: "auto" })); 0');
    await waitFor(async () => /pending - media \S+\/api\/held/.test(await ok('requests --all')), 'the sound asked for');
    assert.match(await ok('wait idle --idle-time 200ms 2s'), /^Idle/);
    await fetch(`${site.url}/api/release`);
  });

  it('does not take the page being left, when it finishes loading late, for the new one', async () => {
    await ok(`goto ${site.url}/held-load`);
    // goto, as a page that leaves by itself stops loading first. The page being left loads meanwhile.
    assert.equal((await repl.run(`goto --timeout=300ms ${site.url}/next-page`)).unconfirmed, true, 'still under way');
    const waited = await repl.run('wait load 200');
    // Answered whatever the wait said: a page left waiting would keep the test site from stopping.
    await fetch(`${site.url}/next-page/answer`);
    assert.match(waited.output, /^Error: \S+ did not finish loading within 0\.2s/);
    await waitFor(async () => /\/next-page\n +"Next"/.test(await ok('tab')), 'the new page');
  });

  it('does not take a route change in the page being left for the new page', async () => {
    await ok(`goto ${site.url}/held-load`);
    // The page being left loads once the new one is asked for, and changes its own URL as it does.
    await ok('eval addEventListener("load", () => history.pushState({}, "", "/routed")); 0');
    assert.equal((await repl.run(`goto --timeout=300ms ${site.url}/next-page`)).unconfirmed, true, 'still under way');
    const waited = await repl.run('wait load 200');
    await fetch(`${site.url}/next-page/answer`);
    assert.match(waited.output, /^Error: \S+\/routed did not finish loading within 0\.2s/);
    // The new page is marked as a load once it comes, and the route change never is.
    await waitFor(async () => /\/next-page\n +"Next"/.test(await ok('tab')), 'the new page');
    await ok('eval console.log("on the new page")');
    const marked = await ok('console');
    assert.match(marked, /--- the page loaded \S+\/next-page\n.*on the new page/);
    assert.doesNotMatch(marked, /the page loaded \S+\/routed/);
  });

  it('says a download is not a page, and that the tab stays where it was', async () => {
    const result = await repl.run(`goto ${site.url}/download`);
    assert.match(result.output, /^Error: The page did not load: #\d+ \S+\/download 200, not a page \(a download\), so the tab stays where it was$/);
    assert.equal(result.unconfirmed, undefined, 'the outcome is known');
    assert.match(await ok('info'), new RegExp(`URL: +${site.url}/\\n`));
    assert.doesNotMatch(await ok('requests'), /the page loads \S+\/download/);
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
});
