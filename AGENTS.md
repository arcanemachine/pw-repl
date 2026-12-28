# Agent Instructions — pw-repl

How to use the REPL is in the skill `bin/pw-repl.js skill` prints (from `skill/SKILL.md`, stamped with
its version and hash). Read it first. In this clone, `pw-repl` there means `bin/pw-repl.js` (from the
folder this file is in) when it is not installed globally.

If there is a local agent file (e.g. `AGENTS.LOCAL.md`) next to this file, read it too.
They add to the rules in this file, and where the two differ, the local file wins.

## Contributing

If you hit a limitation or write a workaround, consider adding the capability to the REPL instead.

- A command is a function in the `commands` object of the module for what it works on, plus an entry
  in `lib/help.js` under one topic; `lib/commands.js` gathers every module's commands. A command that
  needs no tab, only reads, or takes `--all` is also listed in `lib/runner.js`'s `NO_TAB_NEEDED`,
  `READ_ONLY` or `INSPECTION`, and one that takes fixed words in `complete` (`lib/commands.js`).
- The modules, one per facility, each with its commands: `lib/tabs.js` (tabs, windows, navigating),
  `lib/elements.js` (choosing a match; the interact and mouse commands; highlight), `lib/cursor.js` (the pointer
  drawn over the page, which the element and mouse commands glide first), `lib/touch.js` (touch gestures, under emulate mobile), `lib/toast.js` (a line of text
  over the page), `lib/title.js` (a tab's title, kept), `lib/overlay.js` (the element the cursor and toast are drawn in, one layer each), `lib/inspect.js` (reading the
  page, screenshots, eval, CDP, waits), `lib/idle.js` (wait idle), `lib/watch.js`, `lib/requestlog.js` (requests, bodies, console,
  WebSocket and SSE messages), `lib/routes.js`, `lib/network.js`, `lib/websockets.js` (closing, dropping and routing WebSockets), `lib/emulation.js` (and viewport), `lib/capture.js`, `lib/profile.js` (performance traces;
  `lib/trace.js` reads and sums them up), `lib/record.js`
  (video, through ffmpeg, and the steps file saved with it), `lib/dialogs.js` and `lib/modes.js`. Beneath them, `lib/tabstate.js` is the one record kept per tab, `lib/kept.js` what is applied again on each new document of a tab (a per-tab setting that must outlast its document, such as the cursor, a toast or a title, goes through it), `lib/cdp.js` the CDP
  session kept per tab and a background tab kept drawing while commands act in it (any other session on a tab is
  detached with its `detachSession`: Chrome resets the tab's kept response bodies when one detaches), `lib/util.js` small shared helpers, and `lib/written.js` the files written and for whom. No facility requires `lib/modes.js` or
  `lib/commands.js`, and a unit test fails on a require cycle, which CommonJS would not report.
- `bin/pw-repl.js` is the command line; `lib/start.js` connects and runs the prompt, over a connection of our own
  (`lib/connection.js`), so that Playwright does not tell the user's tabs they are in front; `lib/reconnect.js` is how a REPL that
  lost its browser starts over: the process replaces itself (`process.execve`), so nothing of the old session is left, and what must
  outlive it goes in its `Handoff`; `lib/runner.js`
  runs commands one at a time (`quit`, `dialog` and a sent `watch new --wait` skip its queue); `lib/server.js` is the command
  server; `lib/send.js` and `lib/client.js` are `send` and `where`; `lib/background.js` is
  `serve --background`, `attach` and `stop`; `lib/launch.js` is `--launch`; `lib/syntax.js` is how a
  command line's words are read, shared with `send`, its `{{ PW_NAME }}` variables, and the time a command
  was given (`commandTime`), which `send` waits for; `lib/cli-names.js` maps playwright-cli's command
  names to these; `lib/state.js` holds the session state, with each client's selected tab;
  `lib/output.js` routes all output so the server can return it; `lib/skill.js` stamps the skill
  `pw-repl skill` prints, and gives `where` its hash.
- Match Playwright and playwright-cli (Microsoft's CLI for agents) as closely as is reasonable: agents are
  likelier to be trained on them. A new command, option or output that does what one of theirs does takes
  its name, form and API style (an option named as Playwright's API names it, e.g. type's `delay`), or
  accepts theirs too (`lib/cli-names.js`, `help playwright-cli`). Deviate only where it is necessary, as
  where sharing a browser with a user needs it, and say why in the help.
- Don't assume a feature works for others as it does on the developer's system. Windows, focus and desktops
  depend on the window manager, and the OS and browser setup differ too: one machine where it works is one data
  point. Build and document for systems that may differ.
- Comment the *why* when it isn't obvious from the code.
- `npm run typecheck` type-checks `bin/` and `lib/` (`tsc` over the JavaScript, no build step): run it
  before a commit, and keep it clean. A type goes in JSDoc where one is needed; what JSDoc cannot declare
  (a page global on `window`, a field Node's or Playwright's types leave out) goes in
  `types/globals.d.ts`. A gap in someone else's types is filled with a cast or that file, never by
  changing what the code does.
- `npm test` runs the suite (under a minute; its files run side by side): a private headless Chromium, a local test site
  (`test/harness.js`, over http and, on a self-signed certificate in `test/tls`, https), and the real REPL
  with its server. Nothing is mocked, and the shared browser is never touched. It finds Chromium through `PW_TEST_CHROME`, or where `--launch` looks (Playwright's
  browsers, then the `PATH`), and skips the browser tests if there is none. Add a test with each new
  command or behaviour. The tests of commands are in four files by subject, each with a Chromium and REPL of
  its own (`sharedBrowser` in `test/harness.js`), where each test starts in a fresh tab and every mode is
  turned off after it: `test/repl-act.test.js` (acting on a page, clients), `test/repl-watch.test.js`
  (profile, tabs and windows, watch), `test/repl-page.test.js` (waits, emulation, screenshots, recording,
  navigation) and `test/repl-network.test.js` (requests, routes, sockets, console, modes, dialogs, overlays).
  The suite takes as long as the longest of them: keep them about even. A test whose REPL quits, times out
  or is killed goes in `test/repl-alone.test.js`, with a Chromium of its own; one whose REPL loses its browser
  and reconnects, in `test/repl-reconnect.test.js`.
- A command's help (`lib/help.js`) follows playwright-cli's layout: `usage` and `summary`; `args` and
  `options`, one `[name, text]` each, with the default in its text (`Default: 750; 0 none.`), and a short
  form in its name (`-d, --delay <time>`); a second long name gets a line of its own (`alias for
  --full-page.`), never a mention in another's text; `detail`, short paragraphs on what most callers
  need, a paragraph on one theme starting with a label (`Steps (--steps):`); and `more`, with `moreAbout` naming what is in it, for what only goes wrong now and then,
  shown by `help <command> --all` and `help --all`. An error about something in `more` ends by naming it
  (`help record --all`). Paragraphs are plain: `wrap()` lays each out at 104 columns, and keeps as written
  a paragraph with a bullet, a table or an indented example. `test/fixtures` holds the rendered help;
  after an intended change to it, save it again (the command is in `test/units.test.js`). The common
  tasks and modes on help's front page (`TASKS` and `MODES`) are the README's too: change both, as a
  unit test compares them.
- Time each full run, and put the result in the body of the commit it tests (`npm test: 151 tests, 79s`),
  with the load average (`uptime`) when it is high. Compare with the last commit that has one (`git log
  --grep='npm test:'`), remembering that the files run side by side, so fewer or busier cores count for more:
  a run that grew by more than a few seconds, at a like load (a busy machine slows
  every test), means a slow test crept in, usually one waiting out a real timeout (5s for a click).
  Find it (each test prints its time) and make it faster, or say why it can't be, before committing.
- Don't race the clock in a test: a page that changes on a timer, or a command timed against a budget,
  fails on a busy machine. Have the page change when the test asks (eval), or measure the thing itself
  (frames drawn, not clicks timed). A click waits for its element to hold still for two frames.
- For anything the tests can't reach, exercise the change in a running REPL of your own: on a socket of
  your own, with `--launch` unless the change needs the user's browser, and then in a tab of your own.
  One started before a change to `lib/` runs the old code: restart it after a change. Stop a process by
  its pid, after checking what it is; a broad `pkill -f` pattern can match your own shell, or a REPL
  someone else is using.
- `skill/SKILL.md` is how agents learn to use the REPL: keep it in step with a change to how it is
  used, and leave its Custom rules section empty. Keep its `<!-- pw-repl skill stamp -->` line: `pw-repl
  skill` replaces it with the version and a hash of the skill's text, which `where` reports, so agents
  can tell a saved copy is out of date.

## Releasing

Commits follow [Conventional Commits](https://www.conventionalcommits.org/): `feat:`, `fix:`, `docs:`,
`test:`, `chore:` and so on, with an optional scope (`fix(watch): ...`). Versions follow semver; before
1.0, a change that breaks how the REPL is used is a minor bump (0.2.0 to 0.3.0), anything else a patch.

1. `npm outdated` and `npm audit` show nothing that needs doing first: a dependency bumped after the tag
   means cutting the release again. Dependencies are always the newest
   stable release at least 7 days old, never pinned back: `.npmrc`'s `min-release-age=7` makes npm install and
   npm outdated skip anything younger. When the newest breaks a test, fix it in our code; only a
   regression of the dependency's own, with the fix already in its next release, keeps the version before
   it, until that release ships. `@types/node` stays on the major of the oldest Node in `engines`, so that
   type-checking flags an API that Node lacks: move it up when `engines` does.
2. `npm run release <patch|minor|major>` cuts it: `npm version` refuses a working tree with changes, runs
   the checks in the `preversion` script (`npm run typecheck`, then `npm test`), then sets the version in
   `package.json` and `package-lock.json`, commits it as `chore: release X.Y.Z`, and tags that commit
   `vX.Y.Z`. A failed check leaves no commit and no tag. `preversion` is an npm script that runs only on a
   release, not a git hook: commits are never checked.
3. `npm run deploy` pushes the commits and the tag, logs in to npm (`npm login`), then publishes. It,
   and `npm publish` on its own (`prepublishOnly`), refuse unless HEAD is the commit tagged `vX.Y.Z` and
   the tree is clean, untracked files included (`scripts/check-tagged.js`): what is published is the
   commit `release` checked. With commits on top of the release (a test, a doc), `npm run deploy -- --last`
   pushes, then checks out the latest `v*` tag, publishes it, and goes back to the branch.

A release cut too early and not pushed yet is undone (its commit and tag) and cut again after the fixes.

Pushing and publishing need the maintainer's GitHub and npm credentials.
