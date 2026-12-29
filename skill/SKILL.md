---
name: pw-repl
description: Inspect and drive a Chromium browser through the pw-repl REPL, one the user may be using too, or a private one it starts itself. Use when asked to look at, debug, test or record something in a web page - read and act on pages, see and fake network traffic, console and WebSocket messages, emulate a phone or dark mode, watch what the user does, profile a slow page, record a video.
allowed-tools: Bash(pw-repl:*) Bash(npx pw-repl@latest:*)
---

# pw-repl

<!-- pw-repl skill stamp -->

`pw-repl` below is the command the `pw-repl` npm package installs. Without a global install, use `npx
pw-repl@latest` in its place every time; from a clone, `<clone>/bin/pw-repl.js`.

## Arguments

Freeform args are the task to do in the browser (e.g. `pw-repl find out why the cart total shows 0 after
adding an item`). With no args, get a REPL running and ask what to do.

## Start it

Run `pw-repl where` first. It says whether a REPL is running and how `send` reaches it. If one is running
for the browser you need, use it, as a client of your own (below), rather than start another. It exits 64
when none is reachable, and also while one is starting, busy in tmux, or waiting for a Chrome it lost: it
says which, so wait and retry then. Right after a start it can say for a moment that none is there.

It also names the skill of the pw-repl you run: `skill: e5f6a7b8 (pw-repl 0.4.3)`. If that hash is the one
at the top of this file, say nothing, whatever the versions. If not, tell the user once, in passing, and
carry on:

- this file's version is newer: "🔄 pw-repl is older than this skill (pw-repl <that version>, skill from
  <this file's>); `npx pw-repl@latest` or `npm install -g pw-repl` updates it."
- otherwise: "🔄 This pw-repl skill is out of date (from pw-repl <this file's version>; <that version> has a
  newer one). If you'd like me to update it, just ask: everything but its Custom rules section would be
  replaced." Only when the user asks for that, save what `pw-repl skill` prints over this file, keeping this
  file's Custom rules section.

To start one (`pw-repl --help` has the rest):

```bash
pw-repl serve --background                               # on the browser at localhost:9222 (PW_CDP_URL)
pw-repl serve --background --launch -e /tmp/mine.sock    # a private headless Chromium, on its own socket
pw-repl send -e /tmp/mine.sock tab new http://localhost:3000
pw-repl stop -e /tmp/mine.sock                           # its Chromium stops too
```

- The browser at `localhost:9222` must be running with `--remote-debugging-port=9222`.
- A REPL of your own is for a browser of your own (`--launch`), or when you are asked for one. It goes on a
  socket of its own, with `-e` on every command. Two REPLs on one browser can undo each other's modes.
- `serve` without `--background` runs in a terminal, where the user sees every command. It stops at its own
  prompt (`quit`, or Ctrl-C), not by `send` or `stop`. The log of a background one is next to its socket
  (`/tmp/mine.log`), and `pw-repl attach` shows it live.
- `pw-repl run` has no command server: `send` types into its tmux session instead, only at a bare prompt,
  with no clients or variables. Never kill that session: someone may be attached.

### When Chrome goes away

The REPL waits for Chrome and reconnects by itself, on the same socket. Do not start another REPL: retry
later, or tell the user that Chrome is gone. Once back, it has forgotten the session, and your next command
is refused once, to tell you so. Then list the tabs again (`tab`), select yours by its URL, take a new
`snapshot`, and turn your modes back on. If Chrome was restarted, check what is still done before you do it
again.

## Send commands

```bash
pw-repl send -c cart-bug tab new http://localhost:3000
pw-repl send -c cart-bug snapshot                   # the page by role and name, with [ref=eN] labels
pw-repl send -c cart-bug click e5 && pw-repl send -c cart-bug wait load &&
  pw-repl send -c cart-bug screenshot
```

- **Clients:** `-c <name>` (or `PW_CLIENT=<name>`) gives you a selected tab of your own. Always use one,
  specific to you: two agents with one name are one client, and without a name you share the prompt's tab.
- **One at a time:** commands run in turn, from every client, so a long one holds up the rest. To wait for
  someone to act, `watch new --wait <time>` waits beside them (`help watch`).
- **Quoting:** `fill`, `type`, `select`, `press`, `upload` and `wait` keep a word quoted in your shell whole
  (`send fill "text=Your name" Ada`); other commands get the words joined by spaces. One that takes only a
  selector takes the whole line: `send click "text=Your name"`.
- **Times** are in milliseconds, or in seconds with an `s`: `90000` or `90s`. `send` waits 20s, or a
  command's own time and 10s more; `-t` sets it.
- **Exit status:** `0` ok, `1` failed, `2` not confirmed (outcome unknown: do not blindly retry a change),
  `64` usage or not reachable. Chain with `&&` when a step needs the one before it, `;` when not.
- **Secrets:** never type a password in a command. `PW_PASSWORD="$(cat <file>)" pw-repl send fill
  '#password' "{{ PW_PASSWORD }}"` keeps it out of the command and the log.
- **Files of commands:** `send --file take.txt` runs one per line: a repro to keep, or a video without gaps.
- Write each `pw-repl send` out in full, not in a shell variable, which hides it from permission rules.

`pw-repl send --help` has the rest. The user can see everything you send, in the REPL's pane or log.

## Learn the commands

Run `pw-repl send help` (no REPL needed): it lists the topics and their commands. Read `help <command>`
before you use a command, and again when one fails or surprises you: this file does not repeat them. `help
--grep <text>` searches all of the help.

Some that are easy to miss:

- `requests`, `body <#>`, `messages` and `console` have what already happened in a tab, the user's own
  clicks included.
- `watch on` records each step someone takes, with the requests it caused; `watch save <file>` writes them
  as commands to run again. Read `help watch` before you watch someone.
- `wait idle 60s` waits until the page goes quiet; `wait request <url-part>` for an answer that streams in.
- `profile` says what makes a page slow, and `framelog` catches something on screen for a frame or two.
- `route` fakes, patches, delays or fails a response.
- `window` lists and labels the windows, and `tab new --window <n|label>` opens your tab in one the user is
  not in.
- `help video` says how to record a video.

If you know playwright-cli, its command names work too (`help playwright-cli`). What differs, since the
browser is shared: `open` opens a new tab each time (`goto` navigates), `close` only turns off your modes,
`-c <name>` takes the place of `-s=<session>`, no snapshot follows a command, routes, network and emulation
are per tab, and `upload <selector> <file>` names the input rather than catching the file picker.

## Sharing the browser

- **Whose tab:** work in a tab of your own (`tab new <url>`) or in the user's, as the task says; when that
  is not clear, ask. `tab` marks `(visible)` the tab the user sees: "this page" is usually that one. One you
  have selected is never marked (`help tab`). Pick a tab by part of its URL (`tab <url-part>`): the numbers
  change.
- **One profile:** your tab shares the user's cookies and storage, so logging out or clearing them there
  does it to the user too.
- **The front:** don't take it from the user. A click that opens a new tab (a `target=_blank` link, or a
  button that opens one) takes `--modifiers=ControlOrMeta`, so it opens behind; a link that navigates would
  open in a new tab instead. `screenshot`, `record on` and `tab new --window` do bring their tab to the
  front, and `window new` may take the focus.
- **Passwords:** a password manager may fill a login form, but the page can read the field as empty until
  someone clicks in it. Check it by its length (`eval` on its `value.length`), never read or print it; if it
  stays empty, ask the user to fill it.
- **Dialogs:** nothing answers one on its own, and its page waits until `dialog accept` or `dialog dismiss`.
- **Clipboard:** in a browser with a window, `clipboard` reads the user's own, which may hold a password:
  ask the user first.
- **Clean up:** modes and tabs stay until they are turned off or closed. When done, `modes off --mine`, and
  `tab close <url-part>` for each tab you opened. `modes off` alone turns off everyone's. `close` also lists
  the files you wrote: remove those not needed, and only your own.

## Custom rules

No custom rules have been added yet.
