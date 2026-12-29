---
name: pw-repl
description: Inspect and drive a Chromium browser, possibly one the user is using, through the pw-repl REPL - tabs, page snapshots, clicks and typing, the mouse at a point (moves, buttons, wheel), touch gestures on an emulated phone (tap, swipe, pinch), requests and their bodies, WebSocket and SSE messages, console messages, what a page copied to the clipboard, waiting for pages and elements, choosing files, faking, patching or delaying responses or sending requests to another URL, faking a WebSocket's server or dropping its connection, cutting or slowing the network, emulating a phone, dark mode, reduced motion, a locale or a timezone, recording what the user does, profiling what makes a page slow (long tasks, forced layouts, input delay, dropped frames), and recording a video of a tab, with a pointer and on-screen captions. Use when asked to look at, debug or test something in a web page, in an existing Chromium with remote debugging or in one it starts itself.
allowed-tools: Bash(pw-repl:*) Bash(npx pw-repl@latest:*)
---

# pw-repl

<!-- pw-repl skill stamp -->

pw-repl is a REPL that drives a running Chromium over CDP. The browser may be a shared session: the
user can have their own tabs open in it and be using it while you work.

`pw-repl` below is the command the `pw-repl` npm package installs. Without a global install, use
`npx pw-repl@latest` in its place, in that same form for every command, so each one runs the same
version; from a clone, `<clone>/bin/pw-repl.js`.

`pw-repl where` also names the skill of the pw-repl you run: `skill: e5f6a7b8 (pw-repl 0.4.3)`. Compare
its hash (`e5f6a7b8`) with the one at the top of this file. The same hash is the same skill, whatever
the versions say, since a release that leaves the skill as it was keeps its hash: say nothing. When the
hashes differ, tell the user once, in these words and in passing, with whatever else you are telling
them, and carry on with the task:

- if this file's pw-repl version is newer than that one, pw-repl is behind: "🔄 pw-repl is older than
  this skill (pw-repl <that version>, skill from <this file's>); `npx pw-repl@latest` or
  `npm install -g pw-repl` updates it."
- otherwise, the skill is: "🔄 This pw-repl skill is out of date (from pw-repl <this file's version>;
  <that version> has a newer one). If you'd like me to update it, just ask: everything but its Custom
  rules section would be replaced." Update it only when the user asks for that; a yes to something else
  is not one. To update it, save what `pw-repl skill` prints over this file, with this file's Custom
  rules section in place of the new one's.

## Arguments

Freeform args describe what to do in the browser: a page to look at, a flow to try, a failure to
reproduce (e.g. `pw-repl find out why the cart total shows 0 after adding an item`). They are the task;
the sections below are how to carry it out. With no args, get a REPL running and ask what to do.

## Start it

Run `pw-repl where` first, before anything else (with `-e <socket>` for a REPL you were told is on one),
and check the skill it names against the top of this file. It says whether a REPL is running and how
`send` reaches it, or that one is still starting (retry shortly; it exits 64 until the REPL serves, as
when none is running). It exits 64 too for a REPL in tmux without a server that is not at a bare prompt,
for as long as it is starting, busy with a command or being typed at: one may be running, so wait for it
rather than start another. Right after you start one, for a moment before its process is up, it can still
say none is there: retry for a few seconds before taking that as a failed start. There are three ways to
run one; each takes an optional start URL, which opens in a new tab (with `--launch`, in its browser's
first tab).

- `pw-repl serve --background` runs it detached, with a command server on `/tmp/pw-repl.sock`
  (owner-only) and its output in `/tmp/pw-repl.log`. `pw-repl attach` shows everything it does and
  takes commands; `pw-repl stop` stops it. It returns once the REPL serves; Ctrl-C before then gives up
  on the start, stops the REPL, exits 130, and says so in the log.
- `pw-repl serve` runs the same in a terminal, where the pane shows every command. Its prompt is
  `pw[serve]>`. It stops at that prompt (`quit`, or Ctrl-C); `pw-repl stop` is for a background one.
- Add `--launch` to `run` or `serve` (with or without `--background`) to have it start a Chromium of its
  own instead of connecting to one: headless unless `--headed`, in a 1280x800 window (a 1280x657 page
  headless; info shows the viewport mouse points are in), in a temporary profile, on a free port of its
  own (never 9222). It stops with the REPL, Ctrl-C while it starts included, and `stop` returns once it
  has exited. It prints the command it ran; flags after `--` are passed to that Chromium (only flags: a
  start URL goes before `--`), and a `--user-data-dir=<dir>` among them is used instead of the temporary
  profile, and kept. Started again in a kept profile, Chromium picks up where it left off, as it would for
  the user, headless too: its tabs come back, and session cookies with them, so a login stays. They start
  loading before the REPL is attached, so `requests` and `console` have only what came after, often
  nothing: `reload` for a full record.
- `pw-repl run` runs it in a terminal with no server; `send` then reaches it through tmux, if it runs in
  the tmux session `pw-repl`:

  ```bash
  tmux send-keys -t pw-repl -l 'pw-repl run'
  tmux send-keys -t pw-repl Enter
  ```

A REPL of your own goes on a socket of its own, named with `-e` on every command, `serve` included:

```bash
pw-repl serve --background --launch -e /tmp/mine.sock
pw-repl send -e /tmp/mine.sock tab new http://localhost:3000
pw-repl stop -e /tmp/mine.sock
```

A socket file left by a REPL that died is replaced when the next one starts there. The log of a
background REPL is next to its socket (`/tmp/mine.log`), appended to run after run, with a line where
each starts and stops (past 5 MB, a start moves it to `/tmp/mine.log.1`); `tail -f` on it follows along
without a terminal to attach from. `serve <port>` listens on TCP 127.0.0.1 instead of a socket, with no
access control.

### One REPL, many clients

One REPL serves everyone using its browser: the user at its prompt and any number of agents. When
`pw-repl where` finds one running for the browser you need, use it rather than start another, as a
client of your own: `PW_CLIENT=<name>` (or `send -c <name>`), with a name that says who you are.

- A client has its own selected tab, so clients do not move each other's. Its commands show in the pane
  as `[server:<name>]` lines. Clients need the command server: a REPL in tmux without one refuses `-c`, and
  has one selected tab, shared by everyone who uses it.
- `modes` and `tab` say which client turned each mode on and opened each tab. `modes off --mine` turns
  off only what you turned on; `tab close <url-part>` closes a tab you opened.
- Commands run one at a time, from every client: a long one (`capture on 60s`, `sleep`) holds the rest.
  To wait for someone to act in a tab, `watch new --wait <time>` waits beside them instead (`help watch`).

A REPL of your own, on a socket of its own, is for a browser of your own (`--launch`), or when you are
asked for one. Several REPLs on one browser each see every tab but list only their own modes, and can
undo each other's routes, network or emulation settings.

A REPL in a terminal stops at its prompt (`quit`, or Ctrl-C); `send quit` is refused.

### When Chrome goes away

A REPL that loses Chrome (it was closed or restarted, or the connection dropped) waits for it and
reconnects by itself, on the same socket. Meanwhile `where` and `send` say so and exit 64: do not start
another REPL, and retry later or tell the user that Chrome is gone. With no terminal (`--background`) it
gives up after 10 minutes.

Once back, it has forgotten the session: no tab is selected, no modes are on, and nothing that was
running or queued is run again. Your next command is refused once (exit 1), whatever it is, to tell you
so. Then `tab` lists the tabs, whose numbers may have changed and which no longer say who opened them:
select yours by its URL, take a new `snapshot` (older refs are refused), and turn on again the modes you
need. The notice says whether it is the same Chrome. In one that was restarted, a page starts over, if it
is open at all: check what is still done before you do it again.

`--no-reconnect` on `run` or `serve` makes it exit instead, as one started with `--launch` always does.
Reconnecting needs Node 22.15 or newer, and does not work on Windows: there the REPL exits, and says why.

## Send commands

```bash
pw-repl send tab
pw-repl send eval --timeout=60s --file=walk.js   # send waits the 60s too
```

`send` waits 20s for the answer, or the command's own time and 10s more when that is longer (eval's
`--timeout`, wait's time; `pw-repl send --help` lists them); `-t` sets it. Times, in send's `-t` and in
every command, are in milliseconds, as in Playwright, or in seconds with an `s`: `-t 90000` or `-t 90s`.

Always send commands with `pw-repl send`; don't type into the pane yourself, except `quit` at the prompt
of a REPL of your own, which `send` refuses. The words after `send` are the command. For `fill`, `type`,
`select`, `press`, `upload` and `wait`, a word quoted in your shell stays one word
(`pw-repl send fill "text=Your name" Ada`, `pw-repl send wait text "Showing 1"`); other commands get the words as they are, joined by
spaces (`pw-repl send eval "document.title + ' x'"`). A command that takes only a selector takes the
whole line, spaces and all: `pw-repl send click "text=Your name"`. `dialog accept`'s text is sent whole,
as given in your shell: `pw-repl send dialog accept ""` answers a prompt with an empty text. `send`'s
own options (`-t`, `-c`, `-e`, `-s`, `--no-vars`) go before the command or after it (`pw-repl send
open <url> -t 30s`); after `--`, every word is the command's. It works however the REPL was started:

- `run` (in tmux): `send` types the command into the tmux pane and reads the result back off the screen.
  It types only when the pane's last line is a bare prompt, so nothing lands in a shell or in the middle
  of what someone is typing; while a command is running, someone is typing, or the REPL is exiting, it
  refuses (exit 64). Wait and retry.
- `serve`, in a terminal or in the background: `send` sends it over the socket and gets the output back
  as JSON. Same commands, more reliable results: nothing is scraped, long output isn't cut off by
  scrollback, and a command can never land in a shell.

`pw-repl where` says which one a command would reach (the server, or the tmux pane running the
REPL), or why neither is reachable, without running anything.

`send --file take.txt` runs a file of commands, one per line, as typed at the prompt (no shell quoting;
files relative to your folder, as on `send`'s command line; `#` comments), and stops at the first that
fails, saying which line. It is the way to record a video without gaps (`help record`), and to keep a
repro to run again. A `{{ PW_NAME }}` in a line is a variable, best in double quotes (`fill '#password'
"{{ PW_PASSWORD }}"`): `send` takes its value from its own environment and passes it along with the
line, not in it; the REPL puts it in only as it runs the line, and its pane and log show the line as
written, so neither the file nor the line as logged holds the secret. Variables need the command server
(`serve`), not a REPL in tmux. Only `PW_` names are variables;
any other `{{ ... }}` (a page's template text) is sent as written. One that is not set stops the file;
`--no-vars` sends it as written. A single `send` takes them too: `PW_PASSWORD=... pw-repl send fill
'#password' "{{ PW_PASSWORD }}"` types a password without it in the command. Give the value without
typing it, from a file only you can read: `PW_PASSWORD="$(cat <file>)" pw-repl send ...`. What reads it
back can still show it: `snapshot`, `html` and `attrs` hide a password field's value, `eval` on the
field does not.

`send` takes one command; chain several in your shell. Use `&&` when a step only makes sense if the one
before it worked: it stops at any exit status but 0, a failure and an outcome not confirmed included.
Use `;` when the steps do not depend on each other. `-t` is each command's own limit. Write each
`pw-repl send` out in full, not in a shell variable, which hides it from permission rules that allow
`pw-repl` commands:

```bash
pw-repl send -c cart-bug click e5 && pw-repl send -c cart-bug wait load &&
  pw-repl send -c cart-bug screenshot
pw-repl send -c cart-bug count .item; pw-repl send -c cart-bug text h1
```

Other clients' commands can run between yours. Your selected tab is your own, and so is the previous
command that `wait request` and `wait load` count from; a tab's requests, console and watch are shared
with whoever else uses that tab.

Every command you run and its output show in the REPL's pane, or in `attach` and the log for a
background REPL (server commands as `[server]` lines), so whoever looks there sees what you do. The pane
shows REPL commands only, not what was clicked in the browser (unless `watch on --live` is on); for
that, look at the browser itself: `tab` and `info` for where things are, `requests` for the requests the
clicks made (`body <#>` for what one returned), `messages` for what its WebSockets and SSE streams
sent and received, `console` for console messages and page errors.
`watch on` records each step someone takes in a tab, with the requests it caused and how many WebSocket
or SSE messages went each way; `watch` reads it back,
and `watch save <file>` writes the steps as commands that `send --file` runs again, a repro to keep.
Before you watch someone, read `help watch`: what it keeps and leaves out, passwords, and sharing a watch
with another client.

To wait for an answer that streams in (a chat's), `wait request <url-part>` on the request that streams it
returns once the stream ends (`help wait` says how to find that request). With nothing known of the app,
`wait idle 60s` waits until the page stops changing and no request is under way.

When a page is slow or feels laggy, `requests` shows a slow response; for what the page itself is busy
with, `profile on` and `profile off` around what you do, or while the user uses it (`help profile`).
For something on screen for a frame or two (a jump, a flash, which of two changes lands first), `framelog
on <expression>` reads it on every frame and keeps each change (`help framelog`).

Exit status: `0` ok, `1` the command failed, `2` completion not confirmed (outcome unknown: do not
blindly retry a change; an eval runs on in the page until it ends or the tab reloads), `64` usage or
the REPL is not reachable. `pw-repl --help` has the options, and `pw-repl send --help` the rest of
send's.

## Learn the commands

Run `pw-repl send help`. It lists seven topics and their commands; `help <topic>` gives a line on each
command, `help <command>` usage and caveats: read it before you use a command, since this file does not
repeat them. When a command fails or does something you did not expect, read its `help <command>`
before working around it. When you do not know which command covers something, `help --grep <text>`
searches all of the help (any case) and prints each paragraph that mentions it, under its command's
usage line: `help --grep password`. `help --all` prints everything, tens of kilobytes: a last resort,
when the topics, commands and a search have not answered. pw-repl answers help itself: it needs no
running REPL, and never reaches one. If you know playwright-cli, its command names work too (`help
playwright-cli` lists them).

### Coming from playwright-cli

Its command names and most of their options work, and each says the first time what it is here. What
differs comes from the browser being shared. With `<name>` a client name of your own, e.g. from your
task (`cart-bug`), since two agents with one name are one client:

```bash
pw-repl send -c <name> open http://localhost:3000   # a tab of your own in the shared browser
pw-repl send -c <name> snapshot                     # no snapshot after each command; ask for one
pw-repl send -c <name> click e5
pw-repl send -c <name> close                        # your modes off; tab close <url-part> closes yours
```

- There is no browser of your own to open or close: `open` opens a new tab in the one the REPL uses,
  each time, so use it once and `goto <url>` after that, which navigates the selected tab. `close` turns
  off the modes you turned on and leaves every tab open.
- Instead of `-s=<session>`, send as a client: `-c <name>`, with a selected tab of its own, in a browser
  whose cookies and storage are shared.
- `upload <selector> <file>` names the file input or the button that opens it; do not click a file
  input first, since the file picker is not caught.
- Routes, network and emulation apply to one tab, not to the whole browser.

## Sharing the browser

- The browser may have tabs that are not yours, and someone may be using it. Whether to read or act in
  one of those tabs, or to open your own (`tab new <url>`), depends on the task; when that is not clear,
  ask. `tab` marks `(visible)` the tab the user sees: "this page" is usually that one. A tab you have
  selected is never marked (help tab says why). With several windows open, `tab` lists the tabs under
  each window; `window label <n> <name>` labels one, so "my docs window" can be found (help window).
  To work in a window of its own, where the user is not: `tab new --window <n|label> [url]` opens your
  tab there, without asking Chrome to bring that window forward. `window new [url]` opens a window, which
  may take the user's focus, depending on their window manager; `window close <n|label>` closes one whose
  tabs you opened.
- Don't take the front from the user: a click known to open a new tab (a `target=_blank` link, `window.open`)
  takes `--modifiers=ControlOrMeta`, so it opens behind; any other link would open in a new tab instead of
  navigating. `screenshot`, `record on` and `tab new --window` do bring their tab to the front.
- No tab is selected when the REPL starts. A start URL's tab, marked `(the start URL)` in `tab`, is
  selected at its prompt and for `send` without a client name; a named client (`-c`) selects it with
  `tab <index>`. Closing a tab the REPL opened goes back to the tab before it, if the REPL opened that
  one too; otherwise no tab is selected. Tab numbers change when tabs open or close; `tab <url-part>`
  and `tab close <url-part>` pick a tab by its URL and refuse if it is ambiguous.
- A login form in the user's browser may be filled by its password manager, which can keep what it
  filled from the page until someone clicks in the field or picks from its dropdown: a field that looks
  filled can read as empty. Check a password field by its length (`eval` on its `value.length`), never
  read or print it; if it stays empty, ask the user to fill it.
- You can answer any dialog yourself, one you opened included: `dialog` shows it, and `dialog accept` or
  `dialog dismiss` answers it. Nothing answers one on its own, and while one is open its page and the
  commands that read it wait. One answered in the browser is gone from `dialog` too.
- Modes and tabs stay on or open until they are turned off or closed, whoever started them. `modes`
  lists what is on in every tab (the prompt shows the selected tab's, e.g. `(watch routes:1) pw>`);
  `modes off` turns off every mode in every tab.
- Someone may be attached to the REPL's tmux session; killing the session ends it for them too.
- What a page copied (a Copy button): click it, then `clipboard` prints it. In a headless browser
  (`--launch`) that is the browser's own clipboard. In one with a window it is the user's, which may
  hold a password, so `clipboard` refuses there without `--shared-clipboard`: ask the user first.
- To name a tab for the user, e.g. to match a numbered list, `title <text>` sets its title and keeps it
  across page loads and the page's own changes, while the REPL runs; `title off` puts the page's back.
  `eval document.title=...` lasts only until the page next sets it.
- To point something out, to the user or in a screenshot, `highlight <ref|selector>` draws a box over it
  without changing the page (`--style=<css>` restyles it; `highlight off` hides them), without
  Playwright's locator label unless `highlight --labels on`.
- To screenshot one element, `screenshot <ref|selector>` (`--margin` for what is drawn around it);
  `highlight` it first to check its edges, then `highlight off`.
- For a video, `help video` says how: a take written as a file and sent with `send --file`, `record on`
  around it, `cursor on` for a pointer, `toast` to say what is happening, and the pacing recording adds
  for the viewer; a screen recorder on the user's machine records what they see.

## Environment

- Chromium must be running with `--remote-debugging-port=9222`, unless `--launch` starts one. A headless
  one works too (`--headless=new`); nobody answers its dialogs but `dialog`.
- `PW_CHROME` — the Chromium `--launch` starts (default: Playwright's own, then one on the `PATH`).
- `PW_FFMPEG` — the ffmpeg `record` uses, and no other, read by the REPL, not by `send` (default:
  Playwright's own, then one on the `PATH`).
- Playwright's own Chromium and ffmpeg are found where Playwright installs them:
  `PLAYWRIGHT_BROWSERS_PATH`, or `~/.cache/ms-playwright` on Linux and `~/Library/Caches/ms-playwright`
  on macOS.
- `PW_CDP_URL` — CDP endpoint (default `http://localhost:9222`).
- `PW_SCREENSHOT_DIR` — where the REPL saves screenshots, unnamed or with a bare name (`screenshot
  login`) (a folder that exists), read when it starts, not by `send`. Without it, a REPL on a socket of
  its own saves them next to its socket, and any other in `/tmp`. One named as a file (`login.png`, or
  a path) is saved at that path instead, relative to the sender's folder. `screenshot` prints each
  file's path; other REPLs may save theirs in the same place. Remove only your own, and keep those too
  if they are needed, e.g. as evidence or as something to hand over.
  `close` (as a client, `-c <name>`) lists every file you wrote that is still there: screenshots,
  videos, saved profiles and watches.
- `PW_ENDPOINT` / `PW_TMUX_SESSION` — defaults for `send -e` / `-s`. `PW_SOCKET` — the socket `serve`
  serves on and `send` looks for when neither is given (default `/tmp/pw-repl.sock`).

## Custom rules

No custom rules have been added yet.
