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
- Each module in `lib/`, one per facility, says what it is for in the comment at its top. Across them:
  - No facility requires `lib/modes.js` or `lib/commands.js`, and a unit test fails on a require cycle, which
    CommonJS would not report.
  - A per-tab setting that must outlast its document (the cursor, a toast, a title) goes through `lib/kept.js`.
  - A CDP session on a tab other than the kept one (`lib/cdp.js`) is detached with `detachSession`: Chrome
    resets the tab's kept response bodies when any session on it detaches.
  - A REPL that lost its browser starts over by replacing its process (`lib/reconnect.js`): what must outlive
    it goes in its `Handoff`.
  - All output goes through `lib/output.js`, so the server can return it.
- Match Playwright and playwright-cli (Microsoft's CLI for agents) as closely as is reasonable: agents are
  likelier to be trained on them. A new command, option or output that does what one of theirs does takes
  its name, form and API style (an option named as Playwright's API names it, e.g. type's `delay`), or
  accepts theirs too (`lib/cli-names.js`, `help playwright-cli`). Deviate only where it is necessary, as
  where sharing a browser with a user needs it, and say why in the help.
- Don't assume a feature works for others as it does on the developer's system: windows, focus and desktops
  depend on the window manager, and the OS and browser setup differ too. Build and document for that.
- Comment the *why* when it isn't obvious from the code.
- `npm run typecheck` type-checks `bin/` and `lib/` (`tsc` over the JavaScript, no build step): run it before a
  commit, and keep it clean. Types go in JSDoc, and what JSDoc cannot declare in `types/globals.d.ts`. A gap
  in someone else's types is filled with a cast or that file, never by changing what the code does.
- `npm test` runs the suite (under a minute; its files run side by side): a private headless Chromium
  (`PW_TEST_CHROME`, or where `--launch` looks; without one the browser tests are skipped), a local test site
  (`test/harness.js`) and the real REPL. Nothing is mocked, and the shared browser is never touched. Add a
  test with each new command or behaviour:
  - `test/repl-act.test.js`, `repl-watch`, `repl-page` and `repl-network` share one browser each
    (`sharedBrowser`). The suite takes as long as the longest of them: keep them about even.
  - `test/repl-alone.test.js` is for a REPL that quits, times out or is killed, `repl-reconnect` for one that
    loses its browser.
- A command's help (`lib/help.js`) follows playwright-cli's layout, as its neighbours show:
  - A paragraph of `detail` has one theme, and starts with a label (`Steps (--steps):`).
  - `more`: what only goes wrong now and then, shown by `help <command> --all`; `moreAbout` names what is in it. An
    error about something in it ends by naming it (`help record --all`).
  - `wrap()` lays paragraphs out at 104 columns, and keeps one with a bullet, a table or an indented example as
    written.
  - After an intended change, save `test/fixtures` again (the command is in `test/units.test.js`). `TASKS` and
    `MODES` are in the README too, and a unit test compares them.
- Time each full run, and put the result in the body of the commit it tests (`npm test: 151 tests, 79s`), with the
  load average (`uptime`) when it is high. Compare with the last one (`git log --grep='npm test:'`): more than a
  few seconds' growth at a like load means a slow test crept in, usually one waiting out a real timeout (5s for a
  click). Make it faster, or say why it can't be, before committing.
- Don't race the clock in a test: a page that changes on a timer, or a command timed against a budget,
  fails on a busy machine. Have the page change when the test asks (eval), or measure the thing itself
  (frames drawn, not clicks timed). A click waits for its element to hold still for two frames.
- For anything the tests can't reach, try the change in a running REPL of your own: on a socket of your own, with
  `--launch` unless the change needs the user's browser, and then in a tab of your own. Restart it after a change
  to `lib/`. Stop a process by its pid, after checking what it is, never by a pattern.
- `skill/SKILL.md` is how agents learn to use the REPL: keep it in step with a change to how it is used, its Custom
  rules section empty, and its `<!-- pw-repl skill stamp -->` line, which `pw-repl skill` fills in.

## Releasing

Commits follow [Conventional Commits](https://www.conventionalcommits.org/): `feat:`, `fix:`, `docs:`,
`test:`, `chore:` and so on, with an optional scope (`fix(watch): ...`). Versions follow semver; before
1.0, a change that breaks how the REPL is used is a minor bump (0.2.0 to 0.3.0), anything else a patch.

1. `npm outdated` and `npm audit` show nothing that needs doing first: a dependency bumped after the tag means
   cutting the release again. Dependencies are always the newest stable release at least 7 days old (`.npmrc`'s
   `min-release-age=7`), never pinned back. When the newest breaks a test, fix it in our code; only a regression
   of the dependency's own, with the fix already in its next release, keeps the version before it, until that
   release ships. `@types/node` stays on the major of the oldest Node in `engines`, so that
   type-checking flags an API that Node lacks: move it up when `engines` does.
2. `npm run release <patch|minor|major>` cuts it: on a clean tree, it runs the typecheck and the tests, sets the
   version, commits it as `chore: release X.Y.Z` and tags it `vX.Y.Z`. A failed check leaves no commit and no tag.
3. The maintainer runs `npm run deploy`, which pushes, then publishes. It refuses unless HEAD is the tagged commit and
   the tree is clean, untracked files included. With commits on top of the release: `npm run deploy -- --last`.

A release cut too early and not pushed yet is undone (its commit and tag) and cut again after the fixes.
