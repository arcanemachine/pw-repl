# pw-repl

A Playwright REPL that drives Chromium from the command line. You and your AI agents can share it.

pw-repl connects to Chromium over CDP (the Chrome DevTools Protocol). It uses a browser that is already running,
or starts one of its own. You type commands at a `pw>` prompt, and agents send the same commands from a shell with
`pw-repl send`. The REPL shows every command, so you see what an agent does in your browser, and the agent can see
what you did.

[![pw-repl demo, recorded by pw-repl](docs/pw-repl-demo.webp)](https://github.com/user-attachments/assets/c4114933-8ef2-455e-bc9e-1dd6f1fe9c07)

pw-repl recorded this 90-second demo itself. The REPL panel in the video is part of the demo page. The real REPL
runs in a terminal, and your browser looks the same as usual.

```text
pw> tab new http://localhost:3000/cart
pw> snapshot                            # the page by role and name, with [ref=eN] labels
pw> click e7                            # click by ref, or by any Playwright selector
pw> requests                            # what the page requested
pw> body 4                              # the response body of request 4
pw> route **/api/cart 500 {"error":"boom"}   # fake a backend failure
pw> reload
pw> console error                       # the errors the page logged
```

## Why use it

- **It uses a browser that stays open.** pw-repl connects to a Chromium that is already running, with its tabs and
  logins. Chrome needs a separate profile for this, so you log in to your sites there once.
- **You and your agents share one session.** Any number of agents can use the same browser. Each one can have its
  own selected tab, and the REPL shows every command.
- **An agent can see what you did.** Turn on `watch` and reproduce a bug by hand. The agent then gets each step
  and the requests it caused. `watch save` writes the steps to a file of commands that you can run again.
- **You can read the network and change it.** pw-repl records requests, response bodies, WebSocket messages and
  console messages as they happen. You can fake, change, delay or fail a response in one tab, and your other tabs
  stay as they are.
- **You can record videos that are easy to follow.** A recording can show a pointer that moves to each click,
  captions, and boxes around elements.

## Quick start

You need Node.js 20 or newer, and a Chromium-based browser such as Chrome. If you have no such browser,
`npx playwright-core install chromium` downloads the one that Playwright uses.

```bash
npx pw-repl@latest run --launch https://example.com
```

`--launch` starts a private Chromium with a 1280x800 window, opens the page, and stops the browser when the REPL
quits. The browser is headless. To see it and click in it yourself, add `--headed`. You then get a `pw>` prompt:

```text
pw> help                          # common tasks, and the commands of each topic
pw> snapshot
pw> click e3
pw> screenshot
pw> quit
```

To install pw-repl, run `npm install -g pw-repl`. The command is then `pw-repl`, as in the rest of this page. Without
an install, use `npx pw-repl@latest` in its place.

Commands act on the selected tab. `tab` lists the tabs and marks the selected one with `*`.

## Use your own browser

Start Chrome with remote debugging, then run the REPL without `--launch`. On Linux, the command may be
`google-chrome` or `chromium`.

```bash
chrome --remote-debugging-port=9222 --user-data-dir="$HOME/.config/chrome-debug"
pw-repl run              # connects to localhost:9222
```

Recent versions of Chrome do not open the debugging port on the default profile, so use a separate
`--user-data-dir`. To check that the port is open, run `curl http://localhost:9222/json/version`. If the browser is
on another port or machine, set `PW_CDP_URL=http://host:9222`.

A headless Chrome works the same way:

```bash
chrome --headless=new --remote-debugging-port=9222 --user-data-dir=/tmp/chrome-headless
```

Its pages start at about 800x600, and `viewport 1280x800` changes that. Nobody can click its dialogs, so answer them
with `dialog accept` or `dialog dismiss`.

If the REPL runs in a container and the browser runs on the host, `localhost:9222` works with host networking.
Without host networking, set `PW_CDP_URL` to the address of the host as the container sees it. For example,
`ip route | awk '/default/ {print $3}'` prints the Docker bridge gateway.

## Ways to run it

| Command                      | What you get                                                                       |
| ---------------------------- | ---------------------------------------------------------------------------------- |
| `pw-repl run`                | a prompt in this terminal                                                          |
| `pw-repl serve`              | a prompt (`pw[serve]>`), and a command server on `/tmp/pw-repl.sock`               |
| `pw-repl serve --background` | a command server with no terminal, and its output in `/tmp/pw-repl.log`            |

All three accept a start URL, which opens in a new tab (`pw-repl serve http://localhost:3000`), and `--launch`.
To pass flags to the Chromium that `--launch` starts, put them after `--`, and put the start URL before `--`.

- **A background REPL:** `pw-repl attach` shows it in any terminal and takes commands, and `pw-repl stop` stops it.
- **Which REPL `send` reaches:** `pw-repl where` says. `send` reaches `pw-repl run` only through tmux: run `tmux new -s
  pw-repl`, then `pw-repl run` in it.
- **A second REPL:** give `serve` its own socket with `-e /tmp/mine.sock`, and add the same to `send`, `attach`, `stop`
  and `where`.
- **If Chrome closes:** the REPL waits for it and then reconnects, with no tab selected and all modes off. This needs
  Node.js 22.15 or newer, and does not work on Windows. With `--launch`, the REPL exits instead.

`pw-repl --help` has the other options.

## Common tasks

| I want to…                            | Commands                                                              |
| ------------------------------------- | --------------------------------------------------------------------- |
| see where I am                        | `tab`, `info`                                                         |
| see what is on the page               | `snapshot`, `screenshot`                                              |
| do something on it                    | `click`, `fill`, `type`, `press`, `drag`                              |
| click what has no selector (a canvas) | `mouse click <x> <y>`, `mouse dblclick <x> <y>`                       |
| run some JavaScript in the page       | `eval document.title`; `eval --file=check.js` for a long one          |
| wait for a page or element            | `wait load`, `wait <selector> [--gone]`, `wait text <text>`           |
| wait until the page goes quiet        | `wait idle [time]`                                                    |
| choose a file in a file input         | `upload <selector> <file>`                                            |
| type a password, kept out of the log  | `fill <selector> "{{ PW_PASSWORD }}"` (`pw-repl send --help`)         |
| answer an alert or a confirm          | `dialog`, then `dialog accept` or `dismiss`                           |
| see it as a phone, or in dark mode    | `emulate mobile`, `emulate dark`                                      |
| see print styles or reduced motion    | `emulate media print`, `emulate reduced-motion`                       |
| tap, swipe or pinch as a finger       | `touch tap <x> <y>`, `touch pinch <x> <y> <scale>`                    |
| see what the page requested           | `requests`, then `body <#>` for what one got back                     |
| see console messages and errors       | `console`                                                             |
| see WebSocket and SSE messages        | `messages`, then `messages #<n>` for one socket                       |
| show an agent what I do               | `watch on`, click around, then `watch`                                |
| see each step as I click              | `watch on --live`                                                     |
| watch a tab someone will open         | `watch on --next-tab [url-part]`                                      |
| wait for someone to click             | `watch on`, then `watch new --wait 300s`                              |
| replay what I clicked through         | `watch save flow.txt`, then `pw-repl send --file flow.txt`            |
| record requests and console together  | `capture on`, then `capture off`                                      |
| find what makes the page slow         | `profile on`, then `profile off`; `profile reload` for a load         |
| catch a jump or flash lasting a frame | `framelog on <expression>`, then `framelog off`                       |
| fake a backend response               | `route <glob> <status> <json>`, `route <glob> abort`                  |
| change or slow an API response        | `route <glob> patch <json>`, `route <glob> delay <time>`              |
| cut or slow the whole network         | `network off`, `network slow`, then `network on`                      |
| test a WebSocket reconnect            | `websocket route <glob>`, `reload`, then `websocket drop`             |
| fake a WebSocket server               | `websocket route <glob> fake`, `reload`, then `websocket send <text>` |
| record a video of the page            | `record on`, then `record off` (`help video` for a take)              |
| show a pointer where the agent acts   | `cursor on`, then `cursor off`                                        |
| say what is happening on screen       | `toast <text>`, then `toast off`                                      |
| point something out on the page       | `highlight <ref>`, then `highlight off`                               |
| read what a Copy button copied        | `clipboard`                                                           |
| keep an agent out of my window        | `window label <n> <name>`, `tab new --window <label>`                 |
| clean up                              | `modes off`                                                           |

`help` lists the other commands by topic. `help <command>` explains one command, and `help --grep <text>` searches
all of the help.

### Modes

Some commands turn on a mode that stays on until you turn it off: `watch`, `capture`, `profile`, `framelog`,
`record`, `route`, `websocket route`, `network off` or `slow`, `emulate`, `viewport`, `highlight`, `cursor`,
`toast` and `title`. The prompt shows the modes of the selected tab: `(watch network:off routes:2) pw>`. `modes`
lists the modes of every tab, and `modes off` turns them all off. To see the state of one mode, run its command
with no arguments.

## For agents and scripts

### A skill for agents

`pw-repl skill` prints an agent skill (`SKILL.md`). It teaches an agent to start the REPL, send commands and share
the browser with you. Save it in the folder where your agent looks for skills:

```bash
mkdir -p <skills folder>/pw-repl
npx pw-repl@latest skill > <skills folder>/pw-repl/SKILL.md
```

The skill contains its version and a hash, so an agent can tell when the saved copy is out of date.

### Send commands from a shell

```bash
pw-repl send info
pw-repl send help       # the REPL's commands (this works without a running REPL)
pw-repl where           # which REPL send would reach
```

`pw-repl send` sends one command and prints its result. The exit status is 0 if the command worked, 1 if it failed,
2 if the outcome is not known, and 64 if no REPL is reachable yet or the usage is wrong. `send` waits 20 seconds,
or longer for a command that has its own time, and `-t` changes that. Times are in milliseconds, or in seconds with
an `s`: `90000` or `90s`.

To share one REPL, give each agent its own name: `pw-repl send -c <name>`, or `PW_CLIENT=<name>`. Each name has its
own selected tab. Agents without a name share the tab that is selected at the prompt. With a name, the REPL shows
its commands as `[server:<name>]`. `modes` says who turned on each mode, and `modes off --mine` turns off only your
own.

`pw-repl send --file take.txt` runs a file with one command on each line. It stops at the first command that fails.

Do not type a password in a command, because the REPL logs every command. Use a variable instead (this needs
`pw-repl serve`):

```bash
PW_PASSWORD="$(cat <file>)" pw-repl send fill '#password' "{{ PW_PASSWORD }}"
```

`pw-repl send --help` explains the other options.

### The HTTP protocol

`pw-repl serve` accepts commands as JSON over HTTP, so you can write your own client:

```bash
curl --unix-socket /tmp/pw-repl.sock -H 'Content-Type: application/json' \
  -d '{"command": "info"}' http://localhost/run
```

The body can also contain:

- `"client": "<name>"`, the name of the client.
- `"vars": {"PW_NAME": "<value>"}`, the values of the `{{ PW_NAME }}` variables in the command. Each value is one
  line.

The response is `{"status": "ok" | "error", "output": "..."}`. It can also contain:

- `"unconfirmed": true`, if the command may or may not have done its work.
- `"starting": true`, with status 503, while the REPL starts. Send the command again later.
- `"waiting": true`, in addition to `"starting"`, while the REPL waits for a Chrome that it lost.

`GET /health` returns `"status": "starting"` or `"status": "ok"`. While the REPL waits for Chrome, it also returns
`"waiting": true`, and `"step"` gives the reason. If you close the connection before the response, the REPL cancels
the command.

`pw-repl serve <port>` listens on a TCP port on 127.0.0.1 only. The port has no access control.

## How it differs from playwright-cli

[playwright-cli](https://github.com/microsoft/playwright-cli) is Microsoft's command line for agents. It gives each
agent a separate browser session, but pw-repl shares one browser between users and agents. Most of its command names
and options also work in pw-repl. Where pw-repl differs, the usual reason is that another person may be using the
browser. For example, `close` never closes the browser, and a route applies to one tab. `help playwright-cli` lists
the names and the differences.

Use playwright-cli if you want a separate browser for each agent, isolated sessions, traces, PDFs or generated test
code. To record your screen with your real pointer, use a screen recorder: `record` records only the page.

## Contributing

`AGENTS.md` explains the rules for the code and how to add a command.

```bash
npm install
npm test
```

The tests need Node.js 21 or newer. They start a local test site and their own headless Chromium: the one in
`PW_TEST_CHROME`, or the one that `--launch` finds. If there is no Chromium, the browser tests are skipped.

## License

MIT. See `LICENSE.md`.
