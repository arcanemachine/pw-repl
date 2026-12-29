// Three levels: `help` (what this is, the topics and their commands), `help <topic>`
// (one line per command), `help <command>` (usage and caveats). Keep each level short enough
// that a reader only goes deeper when they need to. Help describes what the
// tool does; instructions for agents belong in skill/SKILL.md.

// Help is written as plain paragraphs, and laid out here: each is re-flowed to WIDTH columns (help
// --all indents details by 6, within the 110 a pane shows). A paragraph with any line that is not
// plain prose (starting with "- " or whitespace, or with two spaces in a row: a bullet, a table, an
// indented example) is kept as it is written.
const WIDTH = 104;

/** @param {string} text */
function wrap(text, width = WIDTH) {
  return text.split('\n\n').map(paragraph => {
    const lines = paragraph.split('\n');
    if (lines.some(line => /^- |^\s|  /.test(line))) return paragraph;
    const flowed = [];
    /** @type {string | null} */
    let line = null;
    for (const word of lines.join(' ').split(' ')) {
      if (line !== null && `${line} ${word}`.length > width) { flowed.push(line); line = word; } else line = line === null ? word : `${line} ${word}`;
    }
    return [...flowed, line].join('\n');
  }).join('\n\n');
}

// The common tasks, as the README's table lists them too (a unit test keeps the two the same).
const TASKS = [
  ['see where I am', 'tab, info'],
  ['see what is on the page', 'snapshot, screenshot'],
  ['do something on it', 'click, fill, type, press, drag'],
  ['click what has no selector (a canvas)', 'mouse click <x> <y>, mouse dblclick <x> <y>'],
  ['run some JavaScript in the page', 'eval document.title; eval --file=check.js for a long one'],
  ['wait for a page or element', 'wait load, wait <selector> [--gone], wait text <text>'],
  ['wait until the page goes quiet', 'wait idle [time]'],
  ['choose a file in a file input', 'upload <selector> <file>'],
  ['type a password, kept out of the log', 'fill <selector> "{{ PW_PASSWORD }}" (pw-repl send --help)'],
  ['answer an alert or a confirm', 'dialog, then dialog accept or dismiss'],
  ['see it as a phone, or in dark mode', 'emulate mobile, emulate dark'],
  ['see print styles or reduced motion', 'emulate media print, emulate reduced-motion'],
  ['tap, swipe or pinch as a finger', 'touch tap <x> <y>, touch pinch <x> <y> <scale>'],
  ['see what the page requested', 'requests, then body <#> for what one got back'],
  ['see console messages and errors', 'console'],
  ['see WebSocket and SSE messages', 'messages, then messages #<n> for one socket'],
  ['show an agent what I do', 'watch on, click around, then watch'],
  ['see each step as I click', 'watch on --live'],
  ['watch a tab someone will open', 'watch on --next-tab [url-part]'],
  ['wait for someone to click', 'watch on, then watch new --wait 300s'],
  ['replay what I clicked through', 'watch save flow.txt, then pw-repl send --file flow.txt'],
  ['record requests and console together', 'capture on, then capture off'],
  ['find what makes the page slow', 'profile on, then profile off; profile reload for a load'],
  ['catch a jump or flash lasting a frame', 'framelog on <expression>, then framelog off'],
  ['fake a backend response', 'route <glob> <status> <json>, route <glob> abort'],
  ['change or slow an API response', 'route <glob> patch <json>, route <glob> delay <time>'],
  ['cut or slow the whole network', 'network off, network slow, then network on'],
  ['test a WebSocket reconnect', 'websocket route <glob>, reload, then websocket drop'],
  ['fake a WebSocket server', 'websocket route <glob> fake, reload, then websocket send <text>'],
  ['record a video of the page', 'record on, then record off (help video for a take)'],
  ['show a pointer where the agent acts', 'cursor on, then cursor off'],
  ['say what is happening on screen', 'toast <text>, then toast off'],
  ['point something out on the page', 'highlight <ref>, then highlight off'],
  ['read what a Copy button copied', 'clipboard'],
  ['keep an agent out of my window', 'window label <n> <name>, tab new --window <label>'],
  ['clean up', 'modes off'],
];

// The commands that turn on a mode, as the README lists them too.
const MODES = 'watch, capture, profile, framelog, record, route, websocket route, network off or slow, emulate, viewport, highlight, cursor, toast and title';

/** @type {Record<string, { intro: string, commands: string[] }>} */
const TOPICS = {
  tabs: {
    intro: `No tab is selected when the REPL starts: tab new opens one, tab <index|url-part> selects one.
tab on its own lists them all.`,
    commands: ['tab', 'window', 'title', 'goto', 'back', 'forward', 'reload', 'info'],
  },
  interact: {
    intro: `Selectors are Playwright selectors (CSS, text=..., role=...) or snapshot refs such as e5.
Commands use the first match (click, dblclick and hover the first they can use: help click); see help
fill for selectors with spaces. mouse and touch act at a point instead. An action
scrolls its element into view first, as Playwright does; profile counts that scroll in the action's step.`,
    commands: ['click', 'dblclick', 'hover', 'drag', 'fill', 'type', 'press', 'keydown', 'keyup', 'focus', 'blur', 'select', 'check', 'uncheck', 'upload', 'mouse', 'touch'],
  },
  inspect: {
    intro: `Output is capped; --all right after the command, or at the end, shows everything (text --all body).`,
    commands: ['snapshot', 'watch', 'profile', 'framelog', 'text', 'html', 'attrs', 'listeners', 'count', 'visible', 'links', 'inputs', 'screenshot', 'highlight', 'viewport', 'emulate', 'wait', 'sleep'],
  },
  video: {
    intro: `A video of what you do in a tab, for someone to watch. Record it from a file of commands sent with
pw-repl send --file, not command by command: the time between commands sent one by one is in the video.

1. Set its size first: viewport 1280x720 (help viewport). Then try the flow without recording, and note
the selectors it needs (#id, text=..., role=...), not snapshot refs: the take starts again from a fresh
page, where the refs are stale.

2. Write the take, one command per line, then run it: pw-repl send --file take.txt (pw-repl help, outside
the REPL, has the rest). Its first lines put the page back as it was before the rehearsal (goto <url>),
so the take does not start from the rehearsal's end. A toast, the cursor and highlights stay up across
page loads: turn off any the rehearsal left (toast off, cursor off, highlight off) before record on.

    goto https://shop.example/support/new
    record on clip.webm
    cursor on #subject
    type #subject Package arrived damaged
    select #area Shipping
    click #send
    wait text Ticket filed
    record off

3. While it records, pw-repl paces it for a viewer (help record): type types at a readable pace (use it,
not fill, for text the viewer should see typed), each action and each highlight is followed by a pause, an element out of
view is scrolled to smoothly, and the video starts and ends on a still page. highlight <selector> draws a
box to point at something, and toast <text> a line of text saying what is happening, up for as long as
the viewer needs to read it. After a step that loads a page, wait for text only the result shows (wait
text ...), not a heading the page always has, and not wait load: a single-page app loads nothing.

record on --steps also saves when and where each step ran, in seconds into the video and its pixels, for
editing it afterwards.

The user's own screen, with their real pointer, takes a screen recorder they run (OBS, ffmpeg -f
x11grab, macOS screencapture -v): ask first. playwright-cli itself is a separate tool that records a
clean browser of its own (here, its video-start is record on).`,
    commands: ['record', 'cursor', 'toast'],
  },
  network: {
    intro: `requests, console and messages (WebSocket and SSE) record all the time; a capture records only
while it runs.`,
    commands: ['requests', 'body', 'console', 'messages', 'capture', 'route', 'network', 'websocket'],
  },
  devtools: {
    intro: `Cookie and storage listings omit values. eval, cdp, html, screenshots, recordings and URLs can
still show sensitive data (cdp Network.getCookies shows cookie values).`,
    commands: ['eval', 'cdp', 'clipboard', 'cookies', 'storage'],
  },
  session: {
    intro: `Server: pw-repl serve also takes commands on /tmp/pw-repl.sock; they show here as [server] lines.

Clients: pw-repl send -c <name> (or $PW_CLIENT) sends as a client of its own. It has a selected tab of
its own, so clients do not move each other's; its commands show as [server:<name>] lines. modes and tab
say which client turned each mode on and opened each tab, and modes off --mine turns off only the
sender's own. Senders without a name share the prompt's selected tab. Other clients' commands can run
between a client's own: its selected tab, and the previous command that wait request and wait load count
from, are its own; a tab's requests, console and watch are shared.

The prompt is pw[serve]> while the server is on and pw> without it. Before it are the modes on in the
selected tab, if any: (watch network:off routes:2 capture) pw>. modes lists them for every tab.

Times (requests, console, watch) are local, with their UTC offset: 18:16:15.721-06:00.

Dialogs are reported and never answered on their own; dialog accept or dismiss answers one, from any client, whoever opened it.

Unknown outcome: a command that timed out after it began acting on the page may or may not have done
it. It says so (pw-repl send exits 2), and the REPL carries on.

Losing Chrome: the REPL waits for it to answer again, then starts afresh on the same socket. No tab is
selected, modes are off, and what was running or queued is not run again. Each client's next command
is refused once, saying so, since tab numbers may have changed. A ref from before is refused too, until you
take a snapshot of its tab. run and serve --no-reconnect exit instead.

Completion: @<id> <command> makes the REPL print [[pw-done:<id>:ok|error]] when it finishes.`,
    commands: ['modes', 'dialog', 'help', 'quit'],
  },
};

// One row per topic, its commands wrapped under each other, so the front page names every command.
const TOPIC_LINES = Object.entries(TOPICS).map(([name, topic]) => wrap(topic.commands.join(', '), WIDTH - 12)
  .split('\n').map((line, i) => `  ${(i ? '' : name).padEnd(10)}${line}`).join('\n')).join('\n');

const OVERVIEW = wrap(`pw-repl drives Chromium over CDP. Commands act on the selected tab (\`tab\` shows which).
The browser may be a shared session, with other users' tabs open in it.

Common tasks:
${TASKS.map(([task, commands]) => `  ${task.padEnd(38)}  ${commands}`).join('\n')}

Modes (${MODES}) stay on until turned off; the prompt shows the selected tab's: (watch routes:1) pw>.
Each of them on its own, and modes, shows its state and what you can run next.

Times are in milliseconds, as in Playwright, or in seconds with an s: wait .done 30000, or wait .done 30s.

Topics (help <topic>) and their commands (help <command>):
${TOPIC_LINES}

help <command> for usage and caveats (e.g. help route), help <command> --all for all of it; help --all
for everything, help --grep <text> to search it.

Know playwright-cli? Its command names work here too (tab-list, go-back, set-color-scheme, route
--status=...); help playwright-cli lists them.`);

/**
 * A command's help, laid out as playwright-cli's (AGENTS.md, Contributing).
 * @typedef {{ usage: string, summary: string, args?: string[][], options?: string[][], optionsFor?: string,
 *   detail?: string, more?: string, moreAbout?: string }} CommandHelp
 */
/** @type {Record<string, CommandHelp>} */
const COMMANDS = {
  tab: {
    usage: 'tab [<index>|<url-part>|new [url]|close [url-part]]',
    summary: 'list tabs (* is selected); select, open or close one',
    args: [
      ['(none)', 'lists the tabs: * marks the selected one, (visible) the one each window shows, and each says who opened it with tab new. With several windows, the tabs are grouped under each (help window).'],
      ['<index>', 'selects, without bringing the tab to the front, by the number in your latest listing (each client has its own); numbers change when tabs open or close.'],
      ['<url-part>', 'selects the one tab whose URL contains it; refused if none or several do.'],
      ['new [url]', 'opens a tab behind the one in front, so it does not take the window from whoever is using it, and selects it. The URL is read as goto reads it, and takes goto\'s --timeout before it.'],
      ['new --window <n|label> [url]', 'opens it in that window instead of the one Chrome picks, in front there (help window).'],
      ['close [url-part]', 'closes the selected tab, or the one matching url-part; of several, the one you opened, if exactly one of them is, and refused otherwise.'],
    ],
    detail: `Closing the selected tab goes back to the previous tab if tab new opened it; otherwise no tab is
selected, and commands that need one refuse until one is.

Visible: (visible) marks the tab the browser shows in its window, the one the user sees; (visible,
focused) when its window has the keyboard too, and it is not in the address bar. A tab a client has
selected or opened is never marked: pw-repl tells it that it is in front, so that it keeps drawing and
clicks in it work while it is behind another, and so cannot ask it. The user's other tabs are told
nothing, and say truly whether they are seen. Each window shows a tab, so with several windows
(an incognito one, say) several tabs are marked; focused is the one with the keyboard.`,
  },
  window: {
    usage: 'window [new [url]|close <n|label>|label <n> <name>]',
    summary: 'list, open, close and label the browser\'s windows',
    args: [
      ['(none)', 'one line per window: its number, its label, and the numbers of its tabs, as tab <index> takes them.'],
      ['new [--label <name>] [url]', 'opens a window with a tab of your own, and selects the tab. Whether it takes the user\'s focus is up to their window manager (below). The URL is read as goto reads it, and takes goto\'s --timeout before it.'],
      ['close <n|label>', 'closes the window and its tabs, if you opened every one of them; refused otherwise, with the tabs that are not yours.'],
      ['label <n> <name>', 'labels window n, for every client: tab and window show it after the number (Window 2, docs). One word, not a number, and not one another window has.'],
      ['label <n> off', 'takes the label off.'],
    ],
    options: [
      ['--label <name>', 'window new labels the window it opens.'],
    ],
    detail: `To work where the user is not: tab new --window <n|label> opens your tab in that window, in front there. pw-repl
does not ask Chrome to bring a window forward or focus it, but the window manager decides, for window new too.

Numbers last while the REPL runs, and labels while Chrome runs, for any REPL on it. A popup and an
incognito window are windows of their own.`,
    moreAbout: 'numbers and labels, working in another window, how tab new --window opens its tab, and where labels are kept',
    more: `Windows are numbered 1, 2, ... in the order the REPL first sees them, and keep their number while
the REPL runs; a REPL started again numbers them afresh. A label stays with its window while Chrome
runs: a REPL started again, and any other REPL on the same browser, sees it, until Chrome restarts.
Chrome's own window names are not readable over CDP. With one window, tab lists the tabs with no
window lines; with several, under a line per window. A tab's index stays the one tab and modes give it,
so the indexes under a window may skip.

Working in another window (tab new --window <n|label>): the tab opens in that window, as the tab that
window shows, and is selected. pw-repl does not ask Chrome to bring the window forward or focus it; what
the window manager then does is its own, so do not count on the user being left undisturbed until they
say so. A window that is not there is refused, never swapped for the one Chrome picks. window new asks
Chrome to open its window in the background; the window manager decides where it shows and whether it
takes the user's focus.

The window a tab is in is asked for on each listing, so a tab dragged out to a window of its own shows
there. A popup opened with window.open, and an incognito window, are windows of their own.

CDP cannot open a tab in a window of one's choosing, so tab new --window has a tab already in that
window open it, with window.open, run apart from the page's own scripts and as if clicked, so the popup
blocker lets it through. A tab a client opened is used first; failing that, the user's. That tab is then
marked as having had a click (navigator.userActivation), which lets its page do some things only a click
allows, such as ask before it is closed. A tab with a dialog open, or a frozen one, cannot open it: each
has 3s before the next is tried, and with none left it is refused, and nothing opens.

Labels are kept in a file per launch of Chrome, in a folder of the user's own under the system's temporary
folder; one unused for 30 days is removed. A browser that does not say which launch it is keeps them in
the REPL, as long as it runs.`,
  },
  title: {
    usage: 'title [<text>|off]',
    summary: 'set the selected tab\'s title, kept across page loads',
    args: [
      ['<text>', 'the rest of the line, quotes around all of it removed, as the tab\'s title, e.g. title "[1] Django: New York" to match a numbered list.'],
      ['off', 'lets it go, and puts back the page\'s own title: the last one the page set.'],
      ['(none)', 'prints the tab\'s title, and whether the REPL keeps it.'],
    ],
    detail: `To name tabs for someone looking at the tab strip, as eval document.title=... cannot: the REPL sets it
again on each page load, and puts it back when the page sets its own (a single-page app does on each
route). A page that sets its own more than 20 times in a second is let have it, until its next page load;
title says so. The title reads back as the browser keeps it: runs of spaces become one.

It is a mode of its tab: modes lists it and modes off turns it off, as stopping the REPL does, each
putting back the page's own title. Tabs staged for someone to review keep their titles only while the
REPL runs.`,
  },
  goto: {
    usage: 'goto [--timeout=<time>] <url>',
    summary: 'navigate the selected tab',
    args: [
      ['<url>', 'without a scheme, http:// for localhost, 127.x and [::1], and https:// otherwise, as in the address bar.'],
    ],
    options: [
      ['--timeout=<time>', 'how long the page has to load (its HTML parsed, not its images). Default: 15s. send waits that long too, unless its -t is shorter.'],
    ],
    detail: `A page that does not load says why, as wait load does: a failed request, after which the tab shows
Chrome's error page (info names the URL that failed), or an answer with no page (a 204), which leaves
the tab where it was. tab new, reload, back and forward say it the same way.

Slow pages (--timeout): a page that has not loaded in time goes on loading, and the outcome is unknown
(pw-repl send exits 2). wait load <time> waits for it to finish; goto --timeout=<time> waits longer from
the start. reload and tab new <url> take --timeout too.`,
  },
  back: {
    usage: 'back',
    summary: 'go back one history entry',
    detail: `The browser may bring the page back from its back/forward cache, as it was: nothing loads or runs
again, so a loading message or a request the page makes on load does not come back. reload loads it
afresh.`,
  },
  forward: { usage: 'forward', summary: 'go forward one history entry', detail: `Like back, it may bring the page back from the back/forward cache without loading it again.` },
  reload: {
    usage: 'reload [--timeout=<time>]',
    summary: 'reload the selected tab',
    options: [
      ['--timeout=<time>', 'how long the page has to load, as goto\'s. Default: 15s.'],
    ],
  },
  info: { usage: 'info', summary: 'selected tab URL, title and viewport' },
  click: {
    usage: 'click <selector> [button]',
    summary: 'click the first match that can be clicked',
    args: [
      ['<selector>', 'a Playwright selector or a snapshot ref (e5); quote one with spaces.'],
      ['[button]', 'left, right or middle, after a ref or a quoted selector: click e5 right. Default: left.'],
    ],
    options: [
      ['--button=<button>', 'the button, after any selector: click #menu --button=right. Over send, the shell takes the quotes, so pw-repl send click \'#menu\' right clicks a selector "#menu right": use --button, or quote it twice (\'"#menu"\').'],
      ['--click-count=<n>', 'clicks this many times at once, as Playwright\'s clickCount: 2 is a double-click (as dblclick), 3 a triple-click, which selects a line of text or all of a field\'s. 1 to 3. Default: 1.'],
      ['--modifiers=<keys>', 'keys held down meanwhile, comma-separated: Alt, Control, ControlOrMeta, Meta, Shift.'],
      ['--force', 'skips Playwright\'s actionability checks (enabled, stable, not covered), as Playwright\'s force. For an aria-disabled element that a page keeps clickable. What covers a covered one gets the click.'],
    ],
    detail: `Several matches: it clicks the first that is not hidden or covered, and says which. Check that line: it may not
be the one you meant (a heading that reads as the button does). A snapshot ref is exact. If none can be clicked
within 5s, it says why for each and does nothing.

A click that opens a new tab (a target=_blank link, or a button that calls window.open) brings it to the
front; with --modifiers=ControlOrMeta it opens behind (a popup window may still take the focus). Not for a
link that navigates: it would open in a new tab, and the selected tab would stay where it was.

For a point rather than an element (a marker drawn on a canvas): mouse click <x> <y>, mouse dblclick <x> <y>.`,
    moreAbout: 'several matches, what a timeout means, and a box with overflow: hidden scrolled to reach the element',
    more: `Several matches: it says which it used, as Clicked: text=Buy (match 3 of 4; ...), or names the first when it
was the one: (the first of 2 matches: <h1> Buy). A ref, or a single
match, is clicked as it is, waiting up to 5s for it to be ready.

Timed out, it says what stopped it, and Playwright's full call log goes to the REPL's pane or log. Stopped by
one of Playwright's checks before the click is sent, it did nothing: the element is not visible, enabled
or stable, or <div class="overlay"> intercepts pointer events (something covers it). Stopped after it was
sent, as when the page stops answering, the outcome is unknown.

Scrolled to reach it: like Playwright, every command that acts on an element (click, hover, drag, fill,
check, ...) first scrolls it into view, in each box that clips it, including a box with overflow: hidden,
which a user cannot scroll. A page that pans and zooms with a CSS transform inside such a box does not
expect that, and its view stays shifted after it, so later clicks and screenshots see another layout.
When that happens the command adds a Note naming the box and how far it scrolled. To avoid it, bring
the element into view the page's own way first (its pan, zoom or fit), as a user would. The REPL scrolls
nothing back afterwards: a carousel scrolls its own hidden track, and expects the click to show the
slide. A later action that happens to scroll the box back to 0, 0, where the page keeps it, undoes the
shift, and adds no Note.`,
  },
  dblclick: {
    usage: 'dblclick <selector> [button]',
    summary: 'double-click, as click does, with its options',
    detail: `click --click-count=2, as Playwright's dblclick is. For a triple-click: click --click-count=3.`,
  },
  hover: {
    usage: 'hover <selector>',
    summary: 'hover, choosing the match as click does',
    detail: 'For a point rather than an element: mouse move <x> <y>.',
  },
  drag: {
    usage: 'drag <from> <to> | <x1> <y1> <x2> <y2>',
    summary: 'drag an element onto another, or between points',
    args: [
      ['<from> <to>', 'selectors or snapshot refs, each quoted if it has spaces: drag e5 e9, drag "text=Item 1" "#done ul".'],
      ['<x1> <y1> <x2> <y2>', 'points, as for mouse commands: presses the left button at the first, moves to the second in 10 steps, and releases. For what has no element to drag by: a canvas, panning a map. The first point must be in the viewport; the second may be outside it.'],
    ],
    detail: `As Playwright's dragTo: it hovers the first match of <from>, presses the left button, hovers the
first match of <to>, and releases, waiting up to 5s in all for each to be ready. An HTML5 drag (a
draggable element) gets dragstart, dragover and drop; any other gets pointer and mouse events. A drag
through more points than two: mouse move, mouse down, mouse move as often as needed, mouse up.`,
  },
  touch: {
    usage: 'touch <gesture> <x> <y> ...',
    summary: 'tap, swipe or pinch at a point, as a finger',
    args: [
      ['tap <x> <y>', 'a tap: the page gets pointer and touch events, then mousedown, mouseup and click, as for a finger; focus moves to what was tapped, or off a field when the tap is beside it.'],
      ['doubletap <x> <y>', 'two taps: a dblclick after them.'],
      ['longpress <x> <y> [time]', 'held down this long, then lifted. Default: 800ms. In headless Chromium it is still a tap, with click and no contextmenu; a page\'s own timer on pointerdown sees it held.'],
      ['swipe <x> <y> <dx> <dy>', 'one finger down at x,y, moved by dx,dy in small steps about a frame apart, then lifted.'],
      ['pinch <x> <y> <scale>', 'two fingers side by side about x,y, 100px apart, moved apart until they are scale times that far apart, then lifted: 2 zooms in, under 1 (0.5) pinches in.'],
    ],
    detail: `It needs a touch screen: emulate mobile, then reload; without it, touch refuses. <x> <y> are as for mouse, and a
finger put down outside the viewport is refused.

Chromium takes a tap sent soon after a swipe or pinch as part of it, with no click: up to a few seconds
after (sleep 3s). A page that pans or zooms itself on touch (no touch-action: none) ends a swipe with
pointercancel, not pointerup, as it would for a finger.`,
    moreAbout: 'swipes that leave the viewport, and other gestures, one touch event at a time',
    more: `A swipe may end outside the viewport.

For what these do not make, cdp Input.dispatchTouchEvent, one event at a time (help cdp). Each finger has an id,
and touchEnd lists the fingers lifted; the others stay down. One finger lifted mid-pinch, the other moving on:
a touchStart with two points (ids 0 and 1), then cdp Input.dispatchTouchEvent
{"type":"touchEnd","touchPoints":[{"x":150,"y":300,"id":0}]}, then touchMove listing only id 1, then touchEnd
with no points, which lifts the rest.`,
  },
  mouse: {
    usage: 'mouse <action> ...',
    summary: 'move, click or press at a point, or turn the wheel',
    args: [
      ['move <x> <y>', 'moves the mouse there: CSS pixels from the top left of the tab\'s viewport (not the page), as mouse events have them.'],
      ['click <x> <y> [button]', 'clicks there: left, right or middle (Default: left), or --button=<button>; --click-count=<n> as click\'s (2 a double-click, 3 a triple-click); --delay=<ms> holds the button that long, as Playwright\'s mouse.click delay.'],
      ['dblclick <x> <y> [button]', 'mouse click --click-count=2, as Playwright\'s mouse.dblclick: two clicks and a dblclick. Two mouse clicks are two single clicks, which fire no dblclick.'],
      ['down [button] | up [button]', 'presses or releases a button where the mouse is. From one point to another, drag <x1> <y1> <x2> <y2> drags; through more: mouse down, mouse move to each point, mouse up.'],
      ['wheel <dx> <dy>', 'turns the wheel where the mouse is; positive dy scrolls down. A map zooms around the mouse: mouse move 400 300, then mouse wheel 0 -300 zooms in. It returns once the events are sent, not once the page has redrawn; while recording, it scrolls in eased steps over up to 1s (help record).'],
    ],
    detail: `For what has no selector, such as a marker drawn on a canvas; anything a selector finds is better
clicked with click, which waits for it. The mouse stays where it went. A click, down or wheel outside the
viewport is refused. Under emulate mobile it is still a mouse (help touch for a finger).

An element's centre, for its coordinates:
eval (r => [r.x + r.width / 2, r.y + r.height / 2])(document.querySelector("#map")
  .getBoundingClientRect())`,
    moreAbout: 'points outside the viewport, and the cursor',
    more: `Outside the viewport, mouse move and mouse up still go there, and say so, as a drag the page holds on to can.

The cursor (help cursor) moves there first, and shows a ring at a press. playwright-cli's mouse move, mouse
down, mouse up and mouse wheel run these.`,
  },
  fill: {
    usage: 'fill <selector> <value> [--submit]',
    summary: 'clear an input and fill it',
    args: [
      ['<selector>', 'the first word; quote it if it has spaces: fill "text=Your name" Ada.'],
      ['<value>', 'the rest of the line; quotes around all of it are removed, so fill #name "" clears it. Over send, the shell\'s quotes do it: pw-repl send fill #name "" (\'""\' types two quote marks).'],
    ],
    options: [
      ['--submit', 'at the end: presses Enter in it afterwards.'],
    ],
    detail: `Examples: fill #name Ada Lovelace, fill "text=Your name" Ada, fill e7 Ada. It sets the whole value at
once, even while recording: type shows it being typed.

At the prompt and in a send --file line, \\n, \\t and \\r in double quotes are a newline, a tab and a
carriage return (fill #notes "line 1\\nline 2"), and \\\\ is a backslash. Over send, the shell's quoting comes
first, and its "a\\nb" is a literal \\n, typed as a backslash and an n: give it a real newline, as
$'line 1\\nline 2'.`,
  },
  type: {
    usage: 'type [--delay=<ms>] [<selector>] <text> [--submit]',
    summary: 'type key by key after what the field holds',
    args: [
      ['[<selector>]', 'as for fill. Without it (one word, or one quoted), into what has focus: type "garden hose".'],
      ['<text>', 'the rest of the line, as fill\'s value: a newline in it presses Enter, which in a textarea starts a new line (help fill says how to give one).'],
    ],
    options: [
      ['--delay=<ms>', 'right after type: the gap between keys. Default: none, or 60 while the tab records a video (record on).'],
      ['--submit', 'at the end: presses Enter afterwards.'],
    ],
    detail: `While the tab is recording (help record), keys go 60ms apart, so the video shows the text being typed.
The whole text takes its length times the gap, and send waits 20s by default: about 300 characters at
60ms need a longer send -t, or a shorter --delay. --delay is a gap between keys, not a wait before
starting like screenshot's. A page that reacts to each key, such as search as you type, may react to
each one.

Date and time inputs: they take keys part by part, in the order they show them (10/02/2026 in en-US),
from the first part with a selector, or from the part a click landed on. type says what the input then
holds. Their ISO form (2026-10-02) is refused, since typed it comes out mangled: fill sets it.`,
  },
  press: {
    usage: 'press [<selector>] <key> [--delay=<ms> [--repeat]]',
    summary: 'press a key: Enter, Escape, Control+A (any case)',
    options: [
      ['--delay=<ms>', 'holds the key that long, as Playwright\'s press delay: one keydown, no repeats. Default: 0.'],
      ['--repeat', 'with --delay: the key repeats while held, as a keyboard\'s does: keydown again (repeat true) after 500ms, then 30 a second. Only a combo\'s last key repeats, under its modifiers.'],
    ],
    detail: `Down and up at once, on the focused element, else the page; with a <selector>, on that element,
focused first (no click). To hold one, such as Shift while the page shows what it does then: keydown,
keyup.

Held keys (--delay --repeat): for a page that reacts to a held key, such as an arrow that keeps moving
a selection. A printable key types its character with each repeat. The key is let go at the end, and
if the command fails. send waits for the hold, unless its -t is shorter.`,
    moreAbout: 'a key whose key and code differ',
    more: `A key whose key and code differ, as a numpad's with Num Lock off (key ArrowUp, code Numpad8), is beyond
press: send cdp Input.dispatchKeyEvent twice, with these parameters, then with "keyUp" in place of
"rawKeyDown". The page gets it as a real key (isTrusted), with both values. windowsVirtualKeyCode is the
key's (38 for ArrowUp) and location 3 the numpad's:
  {"type":"rawKeyDown","key":"ArrowUp","code":"Numpad8","windowsVirtualKeyCode":38,"location":3}`,
  },
  keydown: {
    usage: 'keydown <key>',
    summary: 'hold a key down until keyup',
    detail: `As Playwright's keyboard.down: one key, named as for press, sent where press <key> sends it (the focused
element, else the page). A held Shift, Control, Alt or Meta also
goes with every later click, press and mouse command, until keyup. A printable key also types its
character, as a real key down does. It sends one keydown, with no repeats however long it is held:
keydown again on a held key sends one with repeat true, and for a key held as a keyboard holds one,
repeating, use press <key> --delay=<ms> --repeat. A held key stays held across navigations, and after the client
that held it is gone: keyup it when done, above all in a browser someone else is using.`,
  },
  keyup: { usage: 'keyup <key>', summary: 'release a key keydown held' },
  focus: {
    usage: 'focus <selector>',
    summary: 'give an element the keyboard, without clicking it',
    detail: `As Playwright's locator.focus, on the first match: no pointer events (the cursor glides to it, the
mouse does not), so the press, keydown and type <text> after it go there. An element that cannot take
focus (no tabindex, or disabled) is refused, naming what has focus instead. For one key, press
<selector> <key> focuses and presses at once.`,
  },
  blur: {
    usage: 'blur [<selector>]',
    summary: 'take focus off an element, or off whatever has it',
    detail: `As Playwright's locator.blur: the page gets blur and focusout, as when the user moves on, without
moving focus anywhere else (Tab would, wherever the page's tab order leads). An element that does not
have focus is refused, naming what has it.`,
  },
  select: {
    usage: 'select <selector> <value>',
    summary: 'choose an option; the value is the rest of the line',
    args: [
      ['<value>', 'an option\'s value or its label.'],
    ],
    detail: `With the cursor on (help cursor), it also draws the select's list opening and the cursor choosing the
option, since a native select's list opens outside the page, where no screenshot or recording sees it;
the page gets the same input either way.`,
  },
  check: { usage: 'check <selector>', summary: 'check a checkbox' },
  uncheck: { usage: 'uncheck <selector>', summary: 'uncheck a checkbox' },
  upload: {
    usage: 'upload <selector> <file>...',
    summary: 'choose files in a file input, as the file picker would',
    args: [
      ['<selector>', 'a file input (even a hidden one), its label, or a button that opens the file picker.'],
      ['<file>...', 'one or more; quote one with spaces. Relative to the REPL\'s folder; through pw-repl send, the sender\'s.'],
    ],
    detail: `The page then does what it does with a chosen file; often that is the upload itself. The REPL reads
the files and hands the page their contents, so they need not be where the browser runs; up to 50MB in
all.`,
  },
  snapshot: {
    usage: 'snapshot [--full] [--grep <text> | <eN> | selector]',
    summary: 'outline by role and name, with [ref=eN] labels',
    args: [
      ['(none)', 'the whole page: Playwright\'s accessibility snapshot, with unnamed layout wrappers (generic), cursor hints and elements with no role or name of their own (a card that is only a div) left out.'],
      ['<eN>', 'outlines one element; the refs of the last snapshot keep working.'],
      ['<selector>', 'outlines the first match, with new refs: those from before stop working.'],
    ],
    options: [
      ['--all', 'the whole outline, not capped.'],
      ['--full', 'Playwright\'s snapshot unchanged.'],
      ['--grep <text>', 'only the lines containing text (role, name or a flag such as [disabled], any case), each with the named elements around it.'],
      ['--regex <pattern>', '--grep by a regular expression: snapshot --regex "Total: \\d+".'],
    ],
    detail: `Refs: a ref (e3; f1e3, f2e3 once the page has loaded again, when the old refs stop working) works as a
selector in any command: click e3. It belongs to the tab whose snapshot gave it, and can change when the
page changes: take a new snapshot after it does.

Names, and some text, are printed in quotes, and a quote mark in one as \\": button "Say \\"hi\\"" reads
Say "hi" on the page.

A password field's value is not shown; every other field shows what it holds, and a select its chosen
option (snapshot <its ref> shows every option). Past 12000 characters it is cut, saying where: --all shows all.`,
    moreAbout: 'the line count, quotes in names, what --grep keeps around a hit, and which fields count as passwords',
    more: `Output over 60 lines ends with a line count.

Quotes: some names and text are quoted, YAML-style, as one with a quote mark in it is, and their quotes
are escaped: paragraph: "Say \\"hi\\"" is the text Say "hi" on the page, with no backslashes.

--grep: a hit with no named element around it prints without a path. A hit on text (a label) keeps the
ref of the element holding it, so snapshot <that ref> shows what sits beside it, such as the value next
to the label. A hit on a select (a combobox, or a listbox when it takes several) keeps its chosen options, each on a line of its own under it; snapshot <its ref> shows every option, chosen or not.

Passwords: a password field's value is shown as (a password: not shown), --full too, as is that of a
field whose autocomplete is for a password, a one-time code or a card number; html and attrs show its
value attribute so too. A field a Show password button made plain text, with no such autocomplete,
shows its value. Every other field shows what it holds (textbox "Name": Ada), and a select its chosen
option: inputs lists the fields without what they hold.`,
  },
  watch: {
    usage: 'watch on [options] | off | [n|new] | save <file>',
    summary: 'record what happens in the tab; show or save the steps',
    args: [
      ['on', 'starts recording the tab\'s steps; after watch off, a new recording.'],
      ['off', 'stops it; anyone\'s watch off stops it, since a watch belongs to the tab.'],
      ['(none) | <n>', 'says whether it is on, and shows the last 20 steps, or the last n.'],
      ['new', 'only the steps not shown yet, and for the last one, requests that have since arrived and answers to those it showed pending.'],
      ['new --wait <time>', 'watch new, once it has something: waits up to time for someone to act, then answers once the tab has been quiet for 1s (5s at most). send waits that long too, but an agent\'s shell may stop a command past 10 minutes. Through the server, other commands run meanwhile.'],
      ['save <file>', 'writes the steps as commands, a file that pw-repl send --file <file> runs again; it refuses a file that exists.'],
    ],
    optionsFor: 'watch on',
    options: [
      ['--changes', 'also what each step changed on the page once it settled, in up to 5 lines: + added, - removed, ~ changed.'],
      ['--live', 'also prints each step in the REPL window once it settles (never in a command\'s answer), marked [watch], or [watch <url>] for a tab that is not the selected one.'],
      ['--no-values', 'records that something was typed, not what.'],
      ['--next-tab [part]', 'returns at once, then watches the next tab someone opens, or the next whose URL contains part, from its first page, and selects it for you. tab new, a client\'s own, does not count.'],
    ],
    detail: `A step is a click, typing, Enter or Escape, a form change, a submit or a navigation, with up to 5 of the
requests it caused under it, how many socket messages came, and a selector for its element, to paste into a
command. Scripts, images and other static files are left out, failed ones too: console error and requests --all
show what failed. A double-click shows as two clicks, and the REPL's own fill as type; hovering is not recorded. Read a response over 100 KB (body <#>) before the tab navigates,
which drops it. Every client sees the same steps, and watch new's place is shared: when another
client watches the tab too, use watch <n>.

Privacy: what is typed is recorded and shown, except in a password field. --no-values leaves out every
value.

Saving (watch save): a goto, then each step as a command, under a # line describing it. A password becomes a
variable, "{{ PW_PASSWORD }}": run the file with PW_PASSWORD=... pw-repl send --file login.txt. The file ends with the
last step: to end on its result, add a wait for it.`,
    moreAbout: 'what a step is, selectors, privacy, what watch save writes, watching and waiting for someone, bodies kept, and --live, --changes and --next-tab',
    more: `What a step is: a click, typing (once it pauses), Enter or Escape, a form change, a submit or a
navigation, described by role and name as in snapshot, with up to 5 of the requests it caused under it,
each with its status as in requests (body <#> for one), leaving out scripts and what requests hides. A
WebSocket or SSE stream shows under each step it had messages in, with how many then, up to the next step
(a heartbeat counts too; the last step's count grows until there is one): messages <#> for them. The REPL's own fill shows as type. A double-click shows as two clicks; hovering and moving the mouse are not
recorded. When other elements are described alike (cards that repeat their buttons), the step says which
one: (under "<its nearest heading>"), with n of N where the heading does not settle it.

Selectors: under a step on an element, the selector watch save would use for it, quoted to paste into a
command (highlight, screenshot), or why there is none: in a frame, in a closed shadow root, or not
unique. A click on a card's text is the text's, not the card's: highlight shows which.

Privacy: what is typed is recorded, and watch and watch save show it, except in a password field: one
that was ever type=password, or whose autocomplete is for a password, a one-time code or a card number.
--no-values leaves out every value. --changes leaves out field values, but what the page itself shows
(e.g. "Hello <name>") is shown. watch save's file can be read by its owner only.

Saving (watch save): a goto to where the watch started, then each step as a command, under a # line
describing it: click, fill, select, check, press, and wait load after a step that loaded a page. An
element is found by its data-testid, its role and a piece of its name (role=button[name*="Save"]), its id,
name attribute or text; else by an id a framework made up, which another render can number
differently, or its place in the page, which a change to the page can break. A field changed again before
anything else was done (a date picker stepping through days) is filled once, with its last value. After
the app changed its URL without loading a page, the next step waits up to 30s for its element first, as
the new view may take longer to draw than an action waits. A select step chooses the option by its value. What was typed into a password
field (or any field, with --no-values) is a variable named after the field, e.g. fill '#password'
"{{ PW_PASSWORD }}": run it with PW_PASSWORD=... pw-repl send --file login.txt, and send passes the
value along for the REPL to put in, which shows the line as written. A step that cannot be a command (a value with a line break, an element in a frame, or
one no selector finds alone) stays a comment saying why, and the save says how many there are. The file
ends with the last step, not with what it brought: to end on a result that comes later (search results
loading), add a wait for it at the end (wait text ...).

Watching someone: read a response body over 100 KB that matters as soon as it shows in requests, since
the browser drops it once the tab navigates. watch leaves out images and other static files, failed ones
too; console error and requests --all show what failed. Without a url-part, --next-tab takes the first
tab anyone opens: check tab and info once it fires, since another tab opening later does not show in
watch.

Waiting for someone (new --wait): a slow request shows as pending, and the next watch new shows its
answer. Nothing within time: No new steps. Sent to the server, it runs beside the queue, so other commands, your
own too, run while it waits; at the prompt or through tmux it holds the REPL until it answers. It needs a
watch on: it stays with the tab selected when it began. A page that keeps requesting (polling) answers at
the 5s limit with them, as (continued).

Shared: every client sees the same steps, and watch new's place is shared: when another client watches
the tab too, read it with watch <n>, since each one's watch new would hide steps from the other.

From its first watch on, a tab keeps response bodies of up to 100 KB, so body <#> still shows one
after the tab navigates, even when the page navigates as soon as the request answers. Another tool attached
to the tab (DevTools, playwright-cli) can switch that off as it detaches, unseen by the REPL.

--live: a step cut short by the next one, or by watch off, prints at once; changes it made then show
under the next step.

--changes: each element once, with the first names inside it. Not for navigations: what a page changes
on its own after a step settles (data arriving later) shows under the next step.

--next-tab: it takes --changes, --live and --no-values too; watch off stops waiting, and modes lists it. One tab is
waited for at a time: while one client waits, another's watch on --next-tab is refused, and its watch
off leaves the wait on.

watch save: a submit is left out, since the click or Enter that caused it is there. So is a URL the app
changed without loading a page (history.pushState or replaceState), as a comment: the step before it
changes it again. A click on a label that holds its control is the control's click, as it passes it on;
one on a label that names its control with for= is the label's, since that can be a control anywhere
(the first of a page's repeated ids), and a for= label on a checkbox toggles it rather than checks it.
In an open shadow root, an element's selector is its host's, then its own; a closed one is out of reach.`,
  },
  text: { usage: 'text [--all] <selector>', summary: 'visible text of the first match' },
  html: { usage: 'html [--all] <selector>', summary: 'outer HTML of the first match; no password values' },
  attrs: { usage: 'attrs [--all] <selector>', summary: 'attributes of the first match; no password values' },
  listeners: {
    usage: 'listeners <selector>|document|window',
    summary: 'the page\'s event listeners on an element',
    options: [
      ['--all', 'each handler whole, as written.'],
    ],
    detail: `For the first match, one line each: the event, how it was added (capture, once, passive), the start
of the handler, where ↵ marks a line break, and its line in its script. Listeners added on a parent
(e.g. document, for delegation) are not the element's own: check listeners document too. Those
Playwright adds to window as it acts are left out, and it says how many.`,
  },
  count: { usage: 'count <selector>', summary: 'number of matches' },
  visible: { usage: 'visible <selector>', summary: 'whether the first match is visible' },
  links: { usage: 'links [--all]', summary: 'links on the page (text and href)' },
  inputs: {
    usage: 'inputs [--all]',
    summary: 'form controls, native and ARIA; values are omitted',
    detail: `Each control as JSON: tag, role, type, name, id, label, placeholder, disabled (by its own attribute,
a disabled fieldset around it, or aria-disabled), readonly, checked for a checkbox, radio or switch (true,
false or "mixed"), and autocomplete. An ARIA control is an element with role checkbox, radio, switch, combobox, listbox, textbox,
searchbox, slider or spinbutton, as Radix and the like draw them (a button that is a radio); its role
says what it is, and type is a native control's own. What a field holds is never shown.`,
  },
  highlight: {
    usage: 'highlight [<selector> | off] [options]',
    summary: 'draw a box over elements, for the user or a screenshot',
    args: [
      ['<selector>', 'draws Playwright\'s highlight over every match, as playwright-cli\'s does: a tinted box that follows the element as the page scrolls or changes, and is in screenshots.'],
      ['(none)', 'lists the selected tab\'s highlights.'],
      ['off', 'hides them all, as highlight --hide does.'],
    ],
    options: [
      ['--style=<css>', 'CSS added to the box, quoted if it has spaces: highlight e5 --style="outline: 3px solid blue; border-radius: 50%" circles e5 in blue.'],
      ['--hide <selector>', 'hides one.'],
      ['--labels on|off', 'labels every box in the selected tab with its locator, as Playwright does, or not: those drawn already too. With a selector or on its own (highlight --labels on). Default: off.'],
    ],
    detail: `It stays until highlight off, modes off or a new page. The page's own elements are not changed, and clicks reach them
as before.`,
    moreAbout: 'how long it stays, a page that checks for open popovers, and labels',
    more: `A highlight is a mode of its tab: modes shows it, modes off hides it, and the REPL hides every one as
it stops. Loading a new page drops them; a page that changes its route without loading keeps them.

The box is drawn over the page, in an element of Playwright's own added to it (x-pw-glass); the page's
own elements are not changed, and clicks and typing reach them as before. A page that checks for an open
popover of its own (:popover-open), to leave the keys to it, finds this one: highlight off before you try
such a page's keys.

Labels (--labels): Playwright labels each box with its locator, which covers what is just below it and
shows selectors in a screenshot or a video, so the REPL hides the labels unless they are on. On is a mode
of the tab, until --labels off or modes off. A box is labelled with the selector it was drawn from, e.g.
locator('role=button[name="Pay"]'); one drawn from a snapshot ref, with the locator Playwright makes for
its element, e.g. getByRole('button', { name: 'Pay' }), as the ref's own is not in the page's code.

A highlight on an element inside an iframe is drawn in the frame's own document, and keeps its label.

The REPL hides the labels by reaching into Playwright's overlay, which a new Playwright could change: if
it cannot, it tells each client once, and the boxes are drawn with their labels.

For a screenshot without one then, eval can outline the element itself (with border-radius: 50% for a
circle). That changes the page, so put it back afterwards, as it was if it had a style of its own:
  eval document.querySelector("#rate-3").style.outline = "3px solid blue"
  eval document.querySelector("#rate-3").style.outline = ""`,
  },
  screenshot: {
    usage: 'screenshot [<ref|selector>] [-p] [-d <time>] [name]',
    summary: 'save a PNG of the viewport, page, element or region',
    args: [
      ['[<ref|selector>]', 'only that element: a snapshot ref (screenshot e5) or a selector (screenshot \'#chart\'), which must match one element. A word that is not a name, a ref or a file is a selector, and so is a quoted word; a bare tag is a name, so it takes css=: css=main. With --margin, some of what is around it too.'],
      ['[name]', 'saved as screenshot-<name>.png; letters, digits, underscores and hyphens. Default: a timestamp. A path (a word with a / and nothing in it a selector has, such as [ or =), or a word ending in .png, .jpg or .jpeg, is a file instead, as --filename: x.png is the file x.png, not screenshot-x.png. At the prompt, a path with a space goes in --filename="<file>"; through pw-repl send, either works.'],
    ],
    options: [
      ['-p, --full-page', 'the whole page, not only the viewport.'],
      ['--clip <x>,<y>,<w>,<h>', 'only that rectangle, in CSS pixels: of the viewport, as mouse takes them, or of the page with -p. Not with an element.'],
      ['--margin [<px>]', 'with an element, that much around it too, cut at the page\'s edge: what is drawn just outside it, as a shadow or an outline. Default: 16. A number right after --margin is its value: a name that is a number goes before it, or after --margin=<px>.'],
      ['-d, --delay <time>', 'counts down out loud first, in seconds, up to 60s, so someone can hold a hover or open a menu.'],
      ['-f, --filename <file>', 'saves it there instead (a JPEG if it ends in .jpg). Relative to the REPL\'s folder; through pw-repl send, the sender\'s.'],
    ],
    detail: `It brings the tab to the front of its window first: Chrome draws only the tab in front.

Saved in $PW_SCREENSHOT_DIR (the REPL's, not send's; a folder that exists); without it, next to the REPL's socket when
it serves on one of its own, or else in /tmp. Your own earlier file of that name is saved over, never another's.

To check an element's edges first: highlight <ref|selector>, then highlight off before the shot.`,
    moreAbout: 'finding an element, whose file is saved over, and the image size on a phone or for a big element',
    more: `An element: highlight <ref|selector> draws a box over what it matches, to check its edges first (highlight off before the shot,
which would show it). To find one, watch on, click it in the browser, and watch shows its selector; one copied from Chrome's
DevTools (Copy > Copy selector) works too, quoted.

A name or file you saved a screenshot as before, in this REPL, is saved over. Any other file there is
kept, and the screenshot refused: another client's, another REPL's, or yours from before the REPL
restarted.

It brings the tab to the front of its window first: Chrome draws only the tab in front. The image is
at CSS pixel size, one image pixel per CSS pixel. While emulate mobile is on, it is what the phone
shows: a page laid out wider than the phone (no viewport meta tag) comes out shrunk to fit. An element bigger
than the viewport, or with --margin one not all in it with its margin, is taken with the page's
scrollbar hidden for a moment, so that it does not move over.`,
  },
  toast: {
    usage: 'toast <text> [options] | toast off',
    summary: 'show a line of text over the page, to narrate a video',
    args: [
      ['<text>', 'the rest of the line, quotes around all of it removed; it wraps at 80% of the page\'s width.'],
      ['off', 'fades it out.'],
      ['(none)', 'says whether one is up, and what it says.'],
    ],
    options: [
      ['--duration=<time>', 'hides it after that long: 3s, 1.5s, or milliseconds (1500). Default: stays until toast off or the next toast.'],
      ['--read-time=<time>', 'while the tab records a video (record on), the least time it stays up (below). Default: 300ms a word, at least 1.5s; 0 none.'],
      ['--position=<where>', 'top, center or bottom. Default: bottom.'],
      ['--size=<px>', 'the text\'s size. Default: 24.'],
      ['--align=<how>', 'left, center or right, for text over more than one line. Default: center.'],
      ['--color=<css>', 'the text\'s color. Default: #fff.'],
      ['--background=<css>', 'its box\'s color. Default: rgba(20, 20, 20, .85).'],
      ['--opacity=<0-1>', 'of the whole toast. Default: 1.'],
    ],
    detail: `It returns once it has faded in, so a screenshot right after shows it. It stays across page loads, and shows in
screenshots and recordings; selectors and snapshot don't see it, and it takes no clicks.

While the tab records a video, a toast stays up for its read time before the next toast, toast off or record
off takes it down, and each waits out the rest.`,
    moreAbout: 'one toast after another, the read time, and the send -t a long one needs',
    more: `It stays up until toast off or the next toast: the old one fades out, then the new one fades in.

Read time (--read-time): while the tab records a video (record on), a toast stays up for its read time before the next
toast, toast off or record off takes it down; each waits out what is left of it, and says so. toast
says what its read time is, and past 15s, the send -t the command that takes it down needs: send waits
20s by default. A toast with --duration has none: it ends by itself. Not recording, nothing waits.`,
  },
  cursor: {
    usage: 'cursor [on [<selector> | <x> <y>] | off]',
    summary: 'draw a pointer where the REPL acts, for videos',
    args: [
      ['on', 'fades it in where the mouse last went, or the middle.'],
      ['on <selector>', 'fades it in on the element (a video\'s first, say); when it is on already, glides it there. An element partly in view is pointed at where it shows, without scrolling, so one the page cuts off still looks cut off; one out of view is scrolled to.'],
      ['on <x> <y>', 'the same, at a point in the viewport.'],
      ['off', 'fades it out.'],
      ['(none)', 'says whether it is on, and where.'],
    ],
    detail: `With it on, the commands that act on an element or a point move it there smoothly first (150 to 600ms; 300 to
1000ms while recording), and a click shows a ring where it lands. Only the drawing moves: the page gets the same input
as without it. It stays across page loads, and shows in screenshots and recordings.`,
    moreAbout: 'which commands move it, and the real mouse',
    more: `The REPL's clicks and typing don't move a pointer on screen, so a recording shows things happening
with nothing pointing at them. With the cursor on, these commands move it smoothly to their element or
point before they act: click, dblclick, hover, drag (to each end), fill, type <selector>, press <selector>, select, check,
uncheck, upload, mouse move, mouse click and mouse dblclick. Each move takes 150 to 600ms by distance (300 to 1000ms while the tab
records), and the command waits for it. Clicks (click, dblclick, check, uncheck, mouse click, mouse dblclick, mouse down, and upload
when it clicks a button) show a ring where they land.

Only the drawing moves: no mouse events are sent along the way, so the page gets the same input as with
the cursor off. It shows only the REPL's input, from every client, never the user's own mouse. fill,
select and the like move the drawing but leave the real mouse where it was; mouse down, mouse up and
mouse wheel act at the real mouse, so the pointer moves back there first.

It is a mode of its tab: modes lists it and modes off turns it off. It stays on across page loads, at
the same spot, and shows in screenshots and recordings. Selectors, snapshot and text don't see it, it
takes no clicks, and it points at elements inside frames too.`,
  },
  record: {
    usage: 'record [on [file] [time] [options] | off [file]]',
    summary: 'record the selected tab\'s page to a video',
    args: [
      ['on | off', 'on starts recording the selected tab; off stops it, saves the file and says its path, length, size and bytes. Neither: says whether it is recording, and how your last recording ended.'],
      ['[file]', 'clip.webm or clip.mp4; its ending picks the format. Relative to the REPL\'s folder; through pw-repl send, the sender\'s. Default: recording-<timestamp>.webm where screenshot saves. On record off: saves it under that name instead.'],
      ['[time]', 'stops by itself after it, 1s or more. Default: 1 hour (3600s).'],
    ],
    optionsFor: 'record on',
    options: [
      ['--steps', 'also save clip.steps.txt next to clip.webm: when and where each command ran, to find a moment or add captions. Default: off.'],
      ['--pause=<ms>', 'a pause after each action, and each highlight drawn, so the viewer sees it. Default: 750; 0 none.'],
      ['--lead=<ms>', 'still page recorded before record on returns. Default: 1000; counts toward its time.'],
      ['--tail=<ms>', 'still page recorded after record off, before it stops. Default: 1000; none when it stops at its time.'],
      ['--filename=<file>', 'the file, as playwright-cli writes it.'],
    ],
    detail: `It records the page only, at the viewport's size (set it first: viewport 1280x720 fills a 16:9 player), with no
pointer (cursor on draws one). It brings the tab to the front first, as screenshot does. One recording per tab.

Send the take as a file of commands (pw-repl send --file take.txt), or the time between commands is in the
video. Use type, not fill, for text the viewer should see typed. help video has the whole way through.

Playwright's ffmpeg writes only WebM (npx playwright-core install ffmpeg); an MP4 needs a system one with H.264,
or $PW_FFMPEG (the REPL's, not send's). About 15 MB a minute.`,
    moreAbout: 'what it records, pacing while recording, the steps file, which ffmpeg, an ffmpeg that exits mid-recording, a page that changes size, and how a recording ended',
    more: `What it records: the page only, from inside the browser, at the viewport's size in CSS pixels (set
it first: viewport 1280x720 fills a 16:9 player), with no pointer (cursor on draws one) and no toolbars. A hidden, background
or headless tab keeps recording. It brings the tab to the front first, as screenshot does. The file is
owner-only, as a screenshot is, and never replaces a file. One recording per tab; another client with the
tab selected can stop it, and both are told whose it was.

While recording: type types at a pace the video can show (help type), mouse wheel scrolls in eased steps,
an element out of view is scrolled to smoothly, each action and each highlight drawn is followed by --pause, and with the cursor
on it rests 300ms on the element before acting. fill still sets a value at once: use type for text the
viewer should see typed. Send the take as a file of commands (pw-repl send --file take.txt), or the time
between commands is in the video. help video has the whole way through.

Steps (--steps): one line per command run on the tab while it recorded: when it began and ended, in
seconds into the video, and the element or point it acted on (or highlighted), in the video's pixels. Use it to find a
moment in the video ("at 0:12 it clicked Save"), to add captions or cuts in an editor, or to check what
ran. It names the command and what it acted on, never what it typed or chose, the code it ran or a URL.
A (page) line marks each new page, loaded or routed to by a single-page app. It is renamed with the
video.

ffmpeg: $PW_FFMPEG, and only it when it is set (the REPL's, not send's); otherwise Playwright's own (npx
playwright-core install ffmpeg, in $PLAYWRIGHT_BROWSERS_PATH, or ~/.cache/ms-playwright on Linux and
~/Library/Caches/ms-playwright on macOS), then one on the
PATH. Playwright's writes only WebM; an MP4 needs a system ffmpeg with H.264. Without one that can write
the format, record on fails at once, recording nothing. WebM plays in browsers, GitHub, GitLab and Slack;
MP4 everywhere. About 15 MB a minute.

An ffmpeg that exits mid-recording ends the recording then; the pane says what was saved, and the
next record off fails with it. ffmpeg writes in blocks, so what it has not written yet is lost: the last
seconds, or at first all of it.

A page that changes size while recording is fitted into the first size, and the steps after it leave
out where they acted. Under viewport or emulate, a page the tab loads while recording holds the last
frame until the new page's HTML is in, and is then recorded at the viewport's size. Chrome sends a
frame as the page draws, and a still page keeps its real length. The size is made even (an odd width or
height loses a pixel), scrollbars included; a phone's under emulate mobile is its CSS size: a Pixel 7's
is 412 wide, less sharp than the phone draws it.

How it ended: record on its own, or record off when nothing is recording, says how your last recording
ended (record off, its time, its tab closing or the REPL stopping) with what record off would have
said. tab close says what became of a recording it ended. A REPL stopped with pw-repl stop cannot be
asked: stop prints what became of each recording it ended, and of one that ended by itself that record
has not shown since.

A name given to record off that does not end as its file does, or cannot be used, is refused, and it
goes on recording. There is no --mp4 or --webm: the file's ending picks the format.`,
  },
  viewport: {
    usage: 'viewport [WxH | off]',
    summary: 'show, set or unset the viewport size',
    args: [
      ['<W>x<H>', 'sets the selected tab\'s page to that size, until viewport off, modes off or the REPL exits. The window is not resized. A tab opened later has the window\'s size: set it again there.'],
      ['off', 'back to the window\'s page area.'],
      ['(none)', 'shows the size, and whether it was set or is the window\'s page area.'],
    ],
    detail: `emulate mobile sets a phone's size instead, replacing a viewport; viewport refuses while it is on.

The window's page area is the page's size without a viewport set. Chromium's --window-size flag sizes the whole
window, frame included, so the page is smaller: --window-size=1280,900 gives 1280x757 in a headless one.
--launch starts its Chromium at --window-size=1280,800 (a page of 1280x657 headless), unless the flags
after -- give one; a profile it was given and has used before may keep its own last size.
For a page of an exact size, use viewport <W>x<H>.`,
  },
  emulate: {
    usage: 'emulate [<what> [off] | off]',
    summary: 'emulate a phone, dark mode, reduced motion and more',
    args: [
      ['mobile [device]', 'a phone\'s screen, touch and user agent: a Pixel 7, or a device named as in Playwright\'s list, e.g. emulate mobile iPhone 13. A name that is not exact lists the devices it matches (emulate mobile galaxy).'],
      ['dark | light', 'the color scheme the page\'s CSS and matchMedia see.'],
      ['reduced-motion [reduce | no-preference]', 'prefers-reduced-motion. Default: reduce.'],
      ['forced-colors [active | none]', 'forced-colors. Default: active.'],
      ['contrast [more | no-preference]', 'prefers-contrast. Default: more.'],
      ['media <print | screen>', 'the CSS media type: print applies the page\'s print styles.'],
      ['locale <tag>', 'the language (Accept-Language, navigator.language) and date and number formats, e.g. fr-FR.'],
      ['timezone <zone>', 'an IANA timezone, e.g. Asia/Tokyo.'],
      ['<what> off', 'stops one (dark or light off stops the color scheme).'],
      ['off', 'stops all.'],
      ['(none)', 'shows what is on.'],
    ],
    detail: `Per tab, until turned off or the REPL exits; emulate mobile <device> while another is on switches to
it. Mobile and viewport both set the screen size: emulate mobile replaces a viewport, and says whose it
was; viewport refuses while mobile is on, so emulate mobile off before it.

The page sees the user agent, touch and navigator.languages from its next load: reload after turning
mobile or locale on or off. Touch means the page sees a touch screen; click still clicks with the
mouse, and sends no touch events. The rest apply at once, but what the page already drew with them (times,
colors set by its script) changes only when it reloads.`,
  },
  wait: {
    usage: 'wait [text|request|message] <what> [--gone] [time]',
    summary: 'wait for an element, text, response, load or idle page',
    args: [
      ['<selector>', 'for a matching element to be visible.'],
      ['text <text>', 'for text to be visible: any part of an element\'s text, any case. Quote text that ends in a number, or the number is taken as the time: wait text "Showing 1".'],
      ['request <part>', 'for a matching response (a URL part or a glob), counting one that finished since the previous command began, or is still under way: click, then wait request, does not miss it. A WebSocket counts once it opens: wait message waits for what it says.'],
      ['message [text]', 'for a WebSocket or SSE message, sent or received, containing text (any message, with none), counting one since the previous command began. On a socket that sends a heartbeat, name text. Any message within a time: wait message 30s. Quote text that ends in a number, as for text.'],
      ['load', 'for the page to finish loading (its load event), counting a navigation that began since the previous command began: click a link, then wait load.'],
      ['idle [selector]', 'for the page to go quiet: no HTTP request under way, and no change to its text or elements (with a selector, to that element\'s), for --idle-time. It says what happened meanwhile, or that nothing did.'],
      ['[time]', 'how long to wait at most. Default: 10s; there is no upper limit, and send waits that long too, unless its -t is shorter.'],
    ],
    options: [
      ['--gone', 'until nothing matching is visible (removed or hidden): wait .spinner --gone. Done at once if nothing matches yet, so wait for it to appear first if it may not have.'],
      ['--idle-time <time>', 'for idle, how long the page must stay quiet: wait idle --idle-time 2s 60s. Default: 500ms.'],
    ],
    detail: `A page that changes its own URL without loading (an app's own routing) is not a load: wait for
something on the new view instead. A wait that times out is an error; the REPL carries on.

An answer that streams in (a chat): send the message, then wait for the request that streams it, with a time
long enough for the whole answer. It counts once its stream ends, so a pause midway does not end the wait:

  press Enter
  wait request /chat/stream 60s

With nothing known of the app, wait idle 60s does it too. WebSockets and EventSources do not count for idle:
over one, wait message <text>, or give --idle-time more than the longest pause.`,
    moreAbout: 'numbers in wait message, finding the request that streams an answer, and what wait idle counts',
    more: `wait message and numbers: a lone bare number is the text (wait message 42), and "30s" quoted waits for that
text. One that came between the previous command and this one counts too.

An EventSource is a request that ends once the page closes it, for wait request.

Name the request that streams, and no other: the first match to finish ends the wait, so where the page
posts the message to /chat/send and streams the answer from /chat/stream, wait request /chat returns on
the post. To find it, send one message, and look in requests for the one that took as long as the answer.
For an answer over a WebSocket or an EventSource that stays open, wait message <text> waits for what the
app sends at its end, if it sends something (messages shows them).

What wait idle counts: every HTTP request of the tab, one begun earlier included, but not a video or a sound.
WebSockets and EventSources do not count, so over one a pause longer than --idle-time ends the wait early:
give it more than the longest pause. A page that never goes quiet runs the wait out, and the error says what
kept it busy: for a clock, name the part to look at for changes (wait idle main); for a long poll, which a
selector does not leave out, use wait request. Text and elements count as changes, not styles or attributes,
and not what is in a closed shadow root. Leave --idle-time at 500ms or more: an app can take a moment before
it sends.`,
  },
  sleep: {
    usage: 'sleep <time>',
    summary: 'wait a fixed time: sleep 1500, or sleep 1.5s',
    detail: `While recording, each action is already followed by a pause (help record): a sleep adds to it.`,
  },
  requests: {
    usage: 'requests [--all] [n] [url-filter]',
    summary: 'the selected tab\'s last n requests (default 20)',
    args: [
      ['[n]', 'how many of the latest to show. Default: 20. When more match, a first line says so: (last 20 of 112 kept; requests 112 shows them all).'],
      ['[url-filter]', 'a part of the URL: requests 20 /api/ shows API calls only.'],
    ],
    options: [
      ['--all', 'also images, fonts, stylesheets, media and extension requests, hidden otherwise.'],
      ['--regex <pattern>', 'at the end: matches URLs by a regular expression instead.'],
    ],
    detail: `Each line: #number, time, method, status (HTTP code, pending, no response, failed: <reason>, <code>
then failed: <reason> when its body was cut off, or <code> faked), duration, kind (document, fetch, xhr,
script, image, ...), URL. A WebSocket's line is open, closed or failed: <reason>, kind websocket, and ends
with its messages, (3 sent, 5 received); one websocket route holds says so first (faked by pw-repl; 3 sent, 5
received). An SSE stream's, kind eventsource, ends with (5 received), and
its status is <code>, closed once the page has closed it. messages <#> shows them. A line "--- the page loads <url>" marks where each page load starts, even when
a filter hides that request. body <#> shows what a request got back.

Kept: from when the REPL connects, and a tab opened since from its first page (one a link opens
included); the last 200 per tab, of every kind the page requests (not the browser's own, such as the
favicon). A page often makes more than 20 in one load. One that finished a moment ago can still show
pending.`,
  },
  body: {
    usage: 'body [--all] <#>|<url-part>',
    summary: 'the response body of request <#>, or of the latest one matching',
    args: [
      ['<#>', 'a request\'s number, from requests.'],
      ['<url-part>', 'the latest finished request whose URL contains it: body slots.json.'],
    ],
    options: [
      ['--all', 'the whole body, not capped.'],
    ],
    detail: `Read from the browser on demand: JSON is pretty-printed, binary is not shown. The browser may drop a
body (e.g. after the tab navigates); then body reports not available, unless a watch kept it (help
watch). Bodies can contain sensitive data. A WebSocket or SSE stream has messages instead: messages <#>.`,
  },
  console: {
    usage: 'console [--all] [n] [level|filter]',
    summary: 'the last n console messages and page errors',
    args: [
      ['[n]', 'how many of the latest to show. Default: 20; when more match, a first line says so.'],
      ['[level]', 'error, warning, info or debug: that level and those above it. console warning shows warnings and errors, page errors among them. info, which leaves out debug, is playwright-cli\'s default.'],
      ['[filter]', 'anything else: matches part of the type or the text.'],
    ],
    options: [
      ['--all', 'each message whole, not capped.'],
    ],
    detail: `Each line: time, [type], text. Types are console levels (log, warning, error, ...) and pageerror for
uncaught exceptions. A "--- the page loaded <url>" line marks each load after the first message shown.
Kept from when the REPL connects; the last 200 per tab.

A page brought back from the back/forward cache (back, forward) reports its earlier messages again, at
the time it comes back, though nothing loaded again.`,
  },
  messages: {
    usage: 'messages [--all] [#<n>] [n] [filter]',
    summary: 'WebSocket and SSE messages, the tab\'s or one connection\'s',
    args: [
      ['#<n>', 'one WebSocket or SSE stream, by its number in requests. Its line comes first, as requests shows it.'],
      ['<url-part>', 'in place of #<n>: the latest connection whose URL contains it. A word that is part of no connection\'s URL is the filter.'],
      ['[n]', 'how many of the latest to show. Default: 20; when more match, a first line says so.'],
      ['[filter]', 'the rest of the line: only messages containing it.'],
    ],
    options: [
      ['--all', 'each message as kept (up to 4000 characters), not capped.'],
    ],
    detail: `Each line: #number (of its connection, left out for one), time, sent or received (received (sent by pw-repl) for one websocket send gave the page), the message. A
binary one shows as [binary, <n> bytes]; an SSE event other than message starts with its name, [update].
Messages can contain sensitive data, as bodies can.

Kept from when the REPL connects, like requests. A connection the page opened before that shows from its
next message on, its earlier ones not seen: requests marks it (opened before the REPL connected), with its
URL when the page has only one such open, else (URL unknown). Per connection the last 200, each up to 4000 characters, and up to 2 MB per tab, the oldest
dropped first; a first line says when older ones are gone. They go with their connection's line in
requests.`,
    moreAbout: 'what is not seen',
    more: `WebSockets are seen in the page, its frames and its workers. SSE messages only in the page and its
frames of the same site: a stream in a worker or a cross-site iframe shows in requests, at 0 received, but
its messages are not seen.

The reason a WebSocket closed (its code) is not reported. One its page left (a new page loading) shows
closed then. An SSE stream opened before the REPL connected shows open until its page is left: no close is
reported for it.`,
  },
  framelog: {
    usage: 'framelog on [options] <expression> | off',
    summary: 'read an expression each frame (requestAnimationFrame)',
    args: [
      ['on <expression>', 'reads the JavaScript expression in the selected tab on every frame it draws, and keeps a row each time its value changes: for a jump or a flash that lasts one frame, or which of two changes lands first. It returns once the first frame is read; the page goes on as before.'],
      ['off', 'stops it and prints its rows.'],
      ['(none)', 'prints the rows so far, and whether it is still on.'],
    ],
    options: [
      ['--max=<time>', 'stops logging after this long, its rows kept to read; at most 120s. Default: 10s.'],
      ['--reload', 'reloads the tab and reads from its first frame, before the page\'s own scripts have run: for what happens as a page loads, which framelog on alone starts too late for. Times are then from that navigation\'s start. As with any reload, snapshot refs taken before it are stale: snapshot again.'],
    ],
    detail: `A row is +ms, the frame's number, and the value, as eval would show it. An expression that throws gives a row
of what it threw: use ?. to read what may not be there yet. A page load in between gives a page: <url>
line, and the log goes on.

The expression takes no await and no statements, unless wrapped as (() => { ... })(). Read several things
together, in an array:

  framelog on --max=5s [document.getElementById('panel')?.offsetHeight, document.body?.className]
  click text=Open
  wait text Loaded
  framelog off

Not every row was seen: the first after --reload may be a value the page replaced before it drew anything. A
change set and undone within one task is never drawn, and never logged.

It stops on its own at --max or 2000 rows, and says why. It reads the top page only, not iframes.`,
    moreAbout: 'a row in full, more expressions, when in a frame it reads, and what it costs the page',
    more: `A row: +ms frame value, the time from framelog on (with --reload, from the navigation's start), the
frame's number (1 for the first frame read, and again for a new page's first), and the value as eval would show it (undefined, NaN, an element as <div#id.class>). An
expression that throws gives a row of what it threw, kept as a change too: before <body> exists, or
before an element does, so the first rows of a --reload log are often an error or null. Use ?. to read
what may not be there yet. A page load in between gives a page: <url> line, and the log goes on in the
new page.

One expression, read each frame without waiting: no await (a promise is an error row), and no
statements, unless wrapped as (() => { ... })(). A function on its own is called, as eval calls one.
Read several things at once by returning them together, in an array or an object:

  framelog on [document.getElementById('stage')?.style.transform, document.body?.dataset.dock]
  framelog on document.querySelector('svg')?.getBoundingClientRect()
  framelog on getComputedStyle(document.body).overflow
  framelog on document.querySelectorAll('.spinner').length

Each read comes at the start of a frame, before any requestAnimationFrame callback the page registered
after framelog began (with --reload, all of them). A change made in such a callback is drawn in that
frame and logged in the next; a change made by anything else (an event, a timer, a response) is logged
in the frame that draws it. So the first row after --reload may be a value the page replaced before it
drew anything. A change set and undone within one task is never drawn and never logged. Reading layout
(getBoundingClientRect, offsetWidth) every frame costs the page a layout each frame.

While it is on, the tab keeps drawing as if it were in front, as it does while commands act in it, so
frame times are a tab in front's. It stops on its own at --max or 2000 rows, and says why; the page
stops reading at them too, even if the REPL is gone. A value over 300 characters is cut when printed
(--all prints up to 10000, where the page cuts it). One per tab; it reads the top page only, not iframes.`,
  },
  profile: {
    usage: 'profile on [time] | off | reload | save <file>',
    summary: 'what slows the tab: long tasks, layouts, input, frames',
    args: [
      ['on', 'starts a performance trace of the selected tab, until profile off (at most 120s; give it a time for longer).'],
      ['[time]', 'records that long (1s or more), then prints. Other commands wait until it ends. send waits that long too, unless its -t is shorter.'],
      ['off', 'stops it and prints the summary.'],
      ['reload', 'reloads the tab and profiles its load, until its network is idle (at most 10s after load) and half a second more. For work that starts later (a timer): profile on, reload, sleep, profile off.'],
      ['save <file>', 'writes the last profile\'s trace, the tab\'s events only, as Chrome trace JSON for DevTools\' Performance panel (Load profile) or ui.perfetto.dev. It refuses a file that exists.'],
      ['(none)', 'says whether one is running, or shows the last one.'],
    ],
    optionsFor: 'profile on',
    options: [
      ['--cpu', 'samples JS more often, and adds the functions that ran longest themselves. The trace gets much bigger.'],
    ],
    detail: `For "the page feels slow": what the tab's main thread was busy with, and when. Use it around something you
do (profile on, click e5, profile off), or while the user uses the page.

The summary: main-thread time by kind; the load marks, when the page loaded; each long task (over 50ms), with what
set it off, its script and the function it spent most time in; forced style and layout, by where in the
script; and each click or key press with its time to the next paint, and each scroll or drag with its
frames drawn and dropped. --all lists every long task and step.

A page that freezes: profile on, then do what freezes it. Your commands may time out, but the profile
records it all; profile off once the page answers again.

One profile runs at a time, in a browser. A busy page fills Chrome's buffer in under a minute, and the
summary says so. Stopping a long one takes a while: pw-repl send -t 60s profile off.`,
    moreAbout: 'how to read the summary, its size, what else stops it, what is left out, inlined functions, and frames in a background tab',
    more: `The summary: main-thread busy time by kind (scripting, style/layout, paint, GC, other); the page's
load marks, when it loaded; each long task (over 50ms), with what set it off, the script it ran, the
function it spent most time in ("most in"), each as file:line function, and a big response (100 KB or more) that finished just before
it; forced style and layout (work a script waited for, reading a size or a style), by where in the script; and the steps:
each click or key press with its time to the next paint (input delay, handlers, presentation), and each
burst of wheel or scroll events and each drag, with the main thread's busy time and the frames drawn and
dropped. Times are from when it started. --all lists every long task and step, not the first ones.

Long tasks read kind, what set it off, script: scripting, click event, app.js:120 handleClick. The kind
is what most of its time went to (GC, style/layout); what set it off is the event or callback that began
it (timer, promise callbacks); promise callbacks a click handler queued run in the click's task, so
show as click event. No script is named when none of its code came from a page URL.

Size: a busy page fills Chrome's trace buffer in under a minute (one that restyles many elements as it
draws, sooner), which stops the profile there, and the summary says so. Stopping a long one takes a
while, as Chrome writes out its trace: give send time, pw-repl send -t 60s profile off. If send gives up
first, the profile still ends, and profile shows it.

One profile runs at a time, in a browser: Chrome traces one at a time, the whole browser's, so another
REPL's profile, or DevTools' Performance panel recording, stops profile on. It belongs to the tab, ends
if the tab closes (profile shows it), and modes lists it.

The tab's own renderer only: a cross-site iframe running in a process of its own is left out, and
so is anything another tab of the same site, sharing the tab's process, does at the same time.

Frames: while pw-repl acts in a tab, and for 3s after, it keeps the tab drawing as if it were in front,
so frame counts then are a tab in front's; otherwise one behind another tab draws far less, as the user
would see it. The summary says so.

A function the JS engine inlined into its caller counts as the caller, in "most in" and --cpu alike: a
small hot function called in a loop can show as the loop's function.

A wheel-zoom or drag the page handles in its own script (a map) shows as a step from its events; one the
browser handles alone, with no listener, may show only as frames.

A page gets scroll events for any scroll, input or not. Those next to a click or key press, with no wheel
event (an action's scroll into view, or a handler's scrollTo), are that step's: it says the page
scrolled. A burst of scroll events alone may also be the page's own script scrolling.

A step under way when the profile began (an action still running at profile on) reads before, without
its busy time: the trace has nothing from before it began.

profile on and off each run console.timeStamp in the page, which prints nothing, so the tab is found in
the trace even when its page did nothing. The trace is kept in a temporary folder until the next
profile, or until the REPL stops.`,
  },
  capture: {
    usage: 'capture on [requests|console] [time] | off',
    summary: 'record requests and console together, in time order',
    args: [
      ['on', 'records both until capture off, which prints them.'],
      ['requests | console', 'records only one.'],
      ['[time]', 'records that long (1s or more), then prints. Other commands wait until it ends. send waits that long too, unless its -t is shorter.'],
      ['(none)', 'says whether one is running, or shows the last one.'],
    ],
    detail: `A timed capture suits recording what someone does in the browser; around your own commands, use
capture on and capture off. One runs at a time, on the tab selected when it started. Unlike requests
and console it keeps more than the last 200, and lists both together.

WebSockets and SSE streams are among the requests: each one opening and closing, and each message, as
messages shows it (#12 received {"type":"tick"}).`,
  },
  route: {
    usage: 'route <glob> <how> | off <glob>|--all',
    summary: 'fake, patch, delay, fail, rewrite or redirect the tab\'s requests',
    args: [
      ['<glob> <status> <json>', 'answers with this status (200-599) and JSON (the rest of the line), or no body. It never reaches the network, so it still answers while the network is off.'],
      ['<glob> patch <json>', 'lets it through, then changes its JSON response: a JSON Merge Patch, where objects merge, null removes a key and anything else replaces; one that is not an object (an array) replaces the whole body.'],
      ['<glob> delay <time>', 'holds it that long, then lets it through.'],
      ['<glob> abort', 'fails it as if the connection broke.'],
      ['<glob> rewrite <url>', 'sends it to that URL instead; the page never sees the change, its address bar included, and its answer comes as the one for the URL asked for, so a rewrite to another origin needs no CORS headers.'],
      ['<glob> redirect <url> [status]', 'answers with a redirect to that URL, which the page then follows, its address bar too. Default: 302; 301, 303, 307 or 308. A POST keeps its method and body only with 307 or 308.'],
      ['off <glob> | --all', 'removes one route, or all.'],
      ['(none)', 'lists the selected tab\'s routes.'],
    ],
    options: [
      ['--content-type=<t>', 'the type of a body that is not JSON: route <glob> 200 --content-type=text/plain hello.'],
    ],
    detail: `A route acts on requests made after it is set: reload for a page already loaded. It belongs to the tab, and lasts
until route off or the REPL exits. Routing the same glob again replaces it; where globs overlap, the last
one set wins. Example: route **/api/cart patch {"total": 0}

Each matching request prints a line (Faked:, Patched:, ...) with its number as in requests; one made after your
command answered shows only in the REPL window (wait request <glob> waits for it).

Rewrite and redirect: a ** in the URL takes what the glob's ** matched: route https://host/dashboard/**
rewrite https://host/app/dashboard/** sends /dashboard/x to /app/dashboard/x. The request a redirect leads to is
not routed again, so a fake for its URL is not used. A WebSocket is not routed (websocket route does that).`,
    moreAbout: 'how routed requests are marked, and rewrite and redirect in full, with their cookies',
    more: `Each matching request prints a line (Faked:, Patched:, Delayed:, Aborted:) with its number as in
requests: in the REPL window, and in the answer to a command running then if that command's client has
the tab selected. One the page makes after reload or a click has answered shows only in the window
(wait request <glob> waits for it). requests shows a fake as <status> faked and a patch as <status>
patched. A route that fails prints "Route failed" and aborts the request.

Rewrite and redirect: a ** in the URL takes what the glob's ** matched, so the glob may have only one.
Not **/dashboard/**, which has two: write the host out. route https://host/dashboard/** rewrite
https://host/app/dashboard/** sends /dashboard/x to /app/dashboard/x.
A URL with no host (/login) is on the request's. Each prints Rewritten: or Redirected:, and requests shows
the URL asked for, marked rewritten or redirected. Only HTTP is routed: a WebSocket still goes where the
page sent it, and its messages are neither seen nor changed by a route (websocket route routes it). A page loaded through a rewrite keeps its own address, so its relative links resolve
against that; a redirect moves it. The request a redirect leads to goes to the network unrouted, a fake
for its URL included.

A rewrite to the same protocol is the browser's own request, sent on: it goes out with the new URL's
cookies, under the browser's rules for a request from another site (often none), and a redirect it
answers with resolves against the new URL. To another protocol (an https page to http://localhost), the
REPL sends the request itself, with the page's cookies, and passes its answer back: a cookie the answer
sets is kept for the page's site and for the new URL's, a redirect resolves against the page's URL, and
a streamed answer (server-sent events) arrives only once it ends.`,
  },
  network: {
    usage: 'network [on|off|slow [<ms> [<kbps>]]]',
    summary: 'cut, slow or restore the tab\'s network',
    args: [
      ['off', 'cuts it, like dropped wifi, for requests. An open WebSocket is not closed: its messages are held, and arrive when the network is on again (websocket close closes it, and websocket drop drops it).'],
      ['slow [<ms> [<kbps>]]', 'each request takes at least <ms> (a minimum, not added to a slow server\'s own time), at <kbps> both ways. Default: DevTools\' Slow 4G: 563ms, 1440 kbps down, 675 up.'],
      ['on', 'restores it.'],
    ],
    detail: `Per tab; lasts until network on or the REPL exits. Routes still answer while it is off or slow. To slow
one API, use route <glob> delay <time>. Stopping a service is not the same as network off: a dev proxy
in front of it usually holds the request open, so the page spins instead of failing.

network slow does not slow a WebSocket's messages, and an SSE stream already open keeps flowing while the
network is off.`,
  },
  websocket: {
    usage: 'websocket close|drop|send|route ...',
    summary: 'close, drop or fake the tab\'s WebSockets',
    args: [
      ['close [#<n>|url-part]', 'closes the tab\'s open WebSockets from the page\'s side, as its own ws.close(4000, "closed by pw-repl") would: wasClean true. With #<n> (its number in requests, while it is open), those to that one\'s URL, which cannot be told apart; with url-part, those whose URL contains it; with neither, all.'],
      ['route <url-glob>', 'routes the tab\'s sockets to that URL (a ws:// or wss:// URL: **/chat) through pw-repl to their server: nothing changes, but send and drop then reach them.'],
      ['route <url-glob> fake', 'fakes their server: the page\'s socket opens, but no connection is made. What the page sends shows in messages and gets no answer but what websocket send sends.'],
      ['route off <url-glob> | --all', 'removes one route, or all. Sockets open already stay as they are.'],
      ['route', 'lists the selected tab\'s WebSocket routes.'],
      ['send [#<n>|url-part] <message>', 'sends the message, the rest of the line as written (quotes are part of it), to the page on a routed socket, as if from its server. With more than one open, name one. messages shows it as received (sent by pw-repl).'],
      ['drop [#<n>|url-part]', 'drops routed sockets, all with neither: the page sees a dropped connection, a close event with code 1006 and wasClean false, as when the network fails. Through to a server, that socket is closed too.'],
    ],
    detail: `close is a clean close, as the page's own; drop is a dropped connection. A library that reconnects only after
an unclean close reconnects after drop, not after close. network off does not close an open WebSocket.

A route reaches the sockets the page opens after it: reload for those open already. It belongs to the tab, and
lasts until route off, modes off or the REPL exits.

Answering a fake: a page may give up before you can read and reply. Put the steps in a file, and run it with
pw-repl send --file answer.txt:

  websocket route **/chat fake
  reload
  wait message hello
  websocket send {"type":"welcome"}`,
    moreAbout: 'answering a fake in time, how a route works and is marked, and sockets close cannot reach',
    more: `Answering a fake in time: wait message returns as soon as the page's message comes, and the send follows at
once, in milliseconds. Put nothing between them (a snapshot, a sleep), or the answer is late.

Routes (route): Playwright's routeWebSocket. A route puts a stand-in for WebSocket into the page's document at
once, and into each page loaded after, so it reaches the sockets the page opens from then on; sockets open
already stay as they are until a reload. The route command says which. Each routed socket prints a line (Routed: or
Faked:) with its number as in requests, which marks it routed through pw-repl or faked by pw-repl. A routed
socket's messages show in messages, those websocket send sent marked (sent by pw-repl). A glob may be
quoted; routing the same glob again replaces it. Routes belong to the tab and last until route off, modes
off or the REPL exits. After route off, the page keeps the stand-in, passing its sockets through, until a
reload.

close reaches only sockets in the main frame's JavaScript: not those of an iframe or a worker.`,
  },
  eval: {
    usage: 'eval [--all] [--timeout=<time>] <JavaScript>',
    summary: 'evaluate JavaScript in the selected tab and print the result',
    args: [
      ['<JavaScript>', 'the rest of the line. Promises are awaited, await works at the top level, and a function (() => document.title) is called.'],
      ['<function> <ref>', 'calls it with that element: eval "el => el.textContent" e5. Quoted, its \\n is a newline and its \\" a quote: write \\\\n for a JS string\'s \\n.'],
    ],
    options: [
      ['--file=<path>', 'the JavaScript is the file\'s text: anything the line takes, over many lines and with // comments. With a ref or a selector after the path, it is a function called with that element (the first match). Over send, a relative path is from your shell\'s current folder.'],
      ['--timeout=<time>', 'how long the page has to answer. Default: 15s. send waits that long too, unless its -t is shorter. When either gives up, the JavaScript runs on in the page until it ends or the tab reloads, and the next eval in the tab says so.'],
      ['--all', 'the whole result, not capped.'],
    ],
    detail: `Its options go before the JavaScript, in any order; --all may also go at the very end, after it.

eval fetch(...) sends a new request, which can change state on the server; it cannot read one that
already happened (requests lists those).

Long work (--timeout): every other command waits while an eval runs, the other clients' too. For work of
minutes, or in a browser others are using, start it without awaiting it, keep its result on window, and
read it back: eval "window.__done = null; run().then(r => window.__done = r); 'started'", then eval
window.__done until it is set.`,
  },
  cdp: {
    usage: 'cdp [--all] <method> <JSON object>',
    summary: 'send one CDP command to the selected tab',
    args: [
      ['<method>', 'a CDP method: Network.getCookies.'],
      ['<JSON object>', 'its parameters: {} for none.'],
    ],
    options: [
      ['--all', 'the whole result, not capped.'],
    ],
    detail: `A command goes through a temporary session, detached afterwards, so subscriptions and settings do not
persist (input aside, below): an Emulation override ends with the command; emulate sets one that stays. Browser.close and Target.closeTarget are refused, and so is Page.handleJavaScriptDialog: dialog
answers one.

Input (Input.dispatchTouchEvent, dispatchMouseEvent, the synthesize gestures): through a session kept for
the tab, so a sequence sent one call at a time stays one sequence (Chrome drops it when the session that
began it detaches). End one before other commands (touchEnd, or touchCancel to drop it): left open, the
next click lands mid-touch. Input.setIgnoreInputEvents and setInterceptDrags go through a temporary session,
as they would otherwise stay on and break later clicks.

Touch (under emulate mobile, for pointerType touch): touchStart and touchEnd sent this way make a tap, with
click, and two in a row a dblclick; held, it is still a tap, with no contextmenu. Chrome takes a tap sent
soon after another gesture as part of it, with no click: up to a few seconds after a drag (sleep 3s). The synthesize gestures
(Input.synthesizeTapGesture, synthesizePinchGesture, synthesizeScrollGesture) send pointer and touch events
but no click, dblclick or contextmenu.`,
  },
  clipboard: {
    usage: 'clipboard [--all] [--shared-clipboard]',
    summary: 'print the text on the clipboard, as a Copy button left it',
    options: [
      ['--shared-clipboard', 'reads it in a browser with a window too, whose clipboard is the computer\'s (below).'],
      ['--all', 'the whole text, not capped.'],
    ],
    detail: `It reads through the selected tab, which must be a secure page (https, or http on localhost), granting
it clipboard-read only while it reads. Check a Copy button: click it, then clipboard.

A headless browser, as --launch starts, has a clipboard of its own, holding only what its pages copied.
One with a window reads the computer's: whatever its user last copied, a password too. There it refuses
without --shared-clipboard; ask the user before giving it.`,
  },
  cookies: {
    usage: 'cookies [--all]',
    summary: 'cookie names, domains and flags; values are omitted',
    detail: `--all lists every cookie, not capped. cdp Network.getCookies {} shows the values.`,
  },
  storage: {
    usage: 'storage [--all]',
    summary: 'localStorage keys; values are omitted',
    detail: `--all lists every key, not capped. eval localStorage.getItem("<key>") shows a value.`,
  },
  modes: {
    usage: 'modes [off [--mine]]',
    summary: 'the modes on in every tab; modes off turns them all off',
    args: [
      ['(none)', 'lists the modes on in every tab, and with clients (help session), which client turned each on.'],
      ['off', 'turns off every one in every tab; a capture it stops is kept for capture to show, and a recording it stops is saved, as record off would.'],
    ],
    options: [
      ['--mine', 'after off: only the sender\'s own.'],
    ],
    detail: `The modes, each turned on and off with its own command: watch on|off, network off|slow|on, route <glob>
... | route off <glob>|--all, websocket route <glob> | websocket route off <glob>|--all, capture on|off, record on|off, emulate ... | emulate off, viewport <WxH> |
viewport off, highlight <selector> | highlight off, cursor on|off.`,
  },
  dialog: {
    usage: 'dialog [accept [text] | dismiss]',
    summary: 'show, accept or dismiss an open alert, confirm or prompt',
    args: [
      ['(none)', 'lists the open dialogs; * marks the selected tab\'s.'],
      ['accept [text]', 'answers OK: text answers a prompt, and accept alone keeps its default, as OK in the browser does. accept "" answers an empty text; quotes keep spaces at its ends.'],
      ['dismiss', 'answers Cancel.'],
    ],
    detail: `It answers the selected tab's dialog, or the only one open, and runs at once, ahead of other commands.
While a dialog is open, its page and the commands that read it wait, a click that opened it included,
until it is answered. Commands run one at a time, so every client's commands behind that one wait too,
in any tab: in a shared REPL, answer a dialog you open.

An agent can answer any dialog, one it opened included; one the user answers in the browser is gone
from dialog then. cdp cannot answer one: Chrome lets only a session that saw it open do so. With nobody
at the browser (e.g. headless), it is the only way to answer one.`,
  },
  help: {
    usage: 'help [topic | command | --all]',
    summary: 'this help; --grep searches it, --all prints all of it',
    args: [
      ['(none)', 'what this is, and the topics.'],
      ['<topic>', 'the topic, and one line per command in it.'],
      ['<command>', 'its usage, arguments, options and what most need to know.'],
      ['<command> --all', 'all of it, with what only goes wrong now and then.'],
      ['--all', 'every topic and command in full.'],
      ['--grep <text>', 'each topic and command whose help mentions text (any case), with the paragraphs and rows that do, under its usage line. A hit in what help <command> leaves out heads its group with help <command> --all.'],
    ],
  },
  quit: {
    usage: 'quit',
    summary: 'disconnect, leaving Chromium running (one --launch started stops too)',
    detail: `Runs immediately, even while another command is waiting. Only available at the prompt.

As it stops (quit, or pw-repl stop), it says, for each client, how many of the files it wrote are still
there, how large, and in which folders: Files left by cart-bug: 3 files, 48 MB (2 screenshots, 1 video)
in /tmp/. pw-repl send -c <name> close lists a client's own in full.`,
  },
};

for (const topic of Object.values(TOPICS)) topic.intro = wrap(topic.intro);
for (const entry of Object.values(COMMANDS)) {
  if (entry.detail) entry.detail = wrap(entry.detail);
  if (entry.more) entry.more = wrap(entry.more);
}

// An Arguments or Options list: each name in a column of its own, its text wrapped beside it.
const NAME_WIDTH = 18;
/** @param {string[][]} items */
function list(items, width = WIDTH) {
  return items.flatMap(([name, text]) => {
    const lines = wrap(text, width - NAME_WIDTH - 4).split('\n');
    const first = name.length <= NAME_WIDTH ? `  ${name.padEnd(NAME_WIDTH)}  ${lines.shift()}` : `  ${name}`;
    return [first, ...lines.map(l => `${' '.repeat(NAME_WIDTH + 4)}${l}`)];
  }).join('\n');
}

/** @param {string[]} names */
function commandLines(names) {
  const width = Math.max(...names.map(n => COMMANDS[n].usage.length));
  return names.map(n => `  ${COMMANDS[n].usage.padEnd(width)}  ${COMMANDS[n].summary}`);
}

// A command's help: usage and summary, its arguments and options, what most need to know, and, with
// full, the rest (what goes wrong rarely); without it, a line says where the rest is.
/**
 * @param {string} name
 * @param {boolean} full
 */
function commandBody(name, full) {
  const entry = COMMANDS[name];
  const parts = [];
  const lists = [];
  if (entry.args) lists.push(`Arguments:\n${list(entry.args)}`);
  if (entry.options) lists.push(`Options${entry.optionsFor ? ` (${entry.optionsFor})` : ''}:\n${list(entry.options)}`);
  if (lists.length) parts.push(lists.join('\n'));
  if (entry.detail) parts.push(entry.detail);
  if (entry.more) parts.push(full ? entry.more : wrap(`More, on ${entry.moreAbout}: help ${name} --all.`));
  return parts.join('\n\n');
}

/** @param {string} name */
function renderCommand(name, full = false) {
  const entry = COMMANDS[name];
  const body = commandBody(name, full);
  return [`${entry.usage} — ${entry.summary}`, ...(body ? ['', body] : [])].join('\n');
}

// Every topic's command list, with each command's details indented under it.
function renderAll() {
  const sections = Object.entries(TOPICS).map(([name, topic]) => {
    const lines = commandLines(topic.commands).flatMap((line, i) => {
      const body = commandBody(topic.commands[i], true);
      return body ? [line, ...body.split('\n').map(d => (d ? `      ${d}` : '')), ''] : [line];
    });
    if (lines[lines.length - 1] === '') lines.pop();
    return [`== ${name} ==`, topic.intro, '', ...lines].join('\n');
  });
  return [OVERVIEW, ...sections].join('\n\n');
}

// help --grep: every topic and command whose help mentions text, any case, with the paragraphs and
// rows that do. Whitespace is matched as one space, since paragraphs are wrapped where they are stored.
/** @param {string} query */
function grep(query) {
  /** @param {string} text */
  const flat = text => text.replace(/\s+/g, ' ').toLowerCase();
  const needle = flat(query);
  /** @param {string} text */
  const mentions = text => flat(text).includes(needle);
  /** @param {string | undefined} text */
  const paragraphs = text => (text ? text.split('\n\n').filter(mentions) : []);
  const names = [];
  const groups = [];
  for (const [name, topic] of Object.entries(TOPICS)) {
    const found = paragraphs(topic.intro);
    if (found.length) { names.push(`${name} (topic)`); groups.push([`== ${name} (help ${name}) ==`, ...found].join('\n')); }
  }
  for (const name of Object.values(TOPICS).flatMap(topic => topic.commands)) {
    const entry = COMMANDS[name];
    const lists = [];
    const args = (entry.args || []).filter(row => mentions(row.join(' ')));
    if (args.length) lists.push(`Arguments:\n${list(args)}`);
    const options = (entry.options || []).filter(row => mentions(row.join(' ')));
    if (options.length) lists.push(`Options${entry.optionsFor ? ` (${entry.optionsFor})` : ''}:\n${list(options)}`);
    const more = paragraphs(entry.more);
    const found = [...(lists.length ? [lists.join('\n')] : []), ...paragraphs(entry.detail), ...more];
    // The usage line heads each group, so a paragraph's "it" has something to refer to.
    const head = `${entry.usage} — ${entry.summary}`;
    if (!found.length && !mentions(head)) continue;
    names.push(name);
    groups.push([`== ${name} (help ${name}${more.length ? ' --all' : ''}) ==`, head, ...found.map(p => `\n${p}`)].join('\n'));
  }
  if (!groups.length) {
    const cli = require('./cli-names').describe(query);
    const hint = cli ? `${query} is playwright-cli's: help ${query}` : 'For a playwright-cli name: help playwright-cli';
    return `No help mentions "${query}". ${hint}.`;
  }
  return [wrap(`"${query}" is in the help of: ${names.join(', ')}.`), ...groups].join('\n\n');
}

/** @param {string} [topicOrCommand] */
function render(topicOrCommand) {
  if (!topicOrCommand) return OVERVIEW;
  if (topicOrCommand === 'playwright-cli') {
    return wrap(`playwright-cli's command names, and what they run here (each says so the first time):

${require('./cli-names').table()}

Names both have (goto, click, fill, snapshot, eval, ...) take playwright-cli's forms too: click <ref>
[button] [--modifiers=<keys>], fill and type --submit, type <text> into what has focus, eval <function>
<ref>, press in any case, screenshot <ref> --full-page --filename=<file>, console <level>, requests
--static --filter=<regexp>, find --regex <regexp>, route <pattern> --status= --body= --content-type=.
Its other options are refused, never read as part of a selector or a value.

Different on purpose, since the browser may be someone else's too:
  routes, network and emulation     per tab, not the whole browser, so other users' tabs are untouched
  close                             turns off your modes; tabs stay open (tab close <url-part> closes one)
  upload <selector> <file>          names the input: file pickers are not caught, as the user's would be
  no snapshot after each command    the user reads the pane too; snapshot when you need one
  -s=<session>                      -c <name> is the nearest: a client with a selected tab of its own`);
  }
  if (topicOrCommand === '--all') return renderAll();
  // The rest of the line, one pair of quotes taken off, as snapshot --grep reads it.
  const search = /^--grep(?:\s+([\s\S]*))?$/.exec(topicOrCommand);
  if (search) {
    const query = (search[1] || '').trim().replace(/^(["'])(.*)\1$/, '$2').replace(/\\"/g, '"');
    return query ? grep(query) : null;
  }
  if (Object.hasOwn(TOPICS, topicOrCommand)) {
    const topic = TOPICS[topicOrCommand];
    const text = [topic.intro, '', ...commandLines(topic.commands)].join('\n');
    // A topic can share its name with a command (network): the topic, and where the command's help is.
    return Object.hasOwn(COMMANDS, topicOrCommand) ? `${text}\n\n${topicOrCommand} is also a command: help ${topicOrCommand} --command` : text;
  }
  const asCommand = /^(\S+)\s+--command$/.exec(topicOrCommand);
  if (asCommand && Object.hasOwn(COMMANDS, asCommand[1])) return renderCommand(asCommand[1]);
  if (Object.hasOwn(COMMANDS, topicOrCommand)) return renderCommand(topicOrCommand);
  const full = /^(\S+)\s+--all$/.exec(topicOrCommand);
  if (full && Object.hasOwn(COMMANDS, full[1])) return renderCommand(full[1], true);
  // A playwright-cli name: what it runs here, with that command's help.
  const cli = require('./cli-names').describe(topicOrCommand);
  if (cli?.nearest) return wrap(`${topicOrCommand} is playwright-cli's; ${cli.nearest}`);
  if (cli) {
    // A name with no nearest has an as.
    const here = /** @type {string} */ (cli.as).split(/\s/)[0];
    const intro = wrap(`${topicOrCommand} is playwright-cli's name for ${cli.as} here.`);
    return Object.hasOwn(COMMANDS, here) ? `${intro}\n\n${renderCommand(here)}` : intro;
  }
  return null;
}

// pw-repl's own commands are run at the shell, so their help is the usage.
const SHELL_COMMANDS = new Set(['run', 'serve', 'send', 'attach', 'stop', 'where', 'skill']);

// Commands that were renamed, so the old name says where it went.
/** @type {Record<string, string>} */
const RENAMED = { mouseclick: 'mouse click', mousedblclick: 'mouse dblclick' };

// An action of mouse or touch (help swipe) is found under its command; one that is a command itself (click) has its own help.
/** @param {string} topic */
function actionOf(topic) {
  return ['mouse', 'touch'].find(command => /** @type {string[][]} */ (COMMANDS[command].args).some(([usage]) => usage.split(' | ').some(u => u.split(' ')[0] === topic)));
}

/** @param {string} topic */
function notFound(topic) {
  if (Object.hasOwn(RENAMED, topic)) return `${topic} is now ${RENAMED[topic]}: help ${RENAMED[topic].split(' ')[0]}`;
  const command = actionOf(topic);
  if (command) return `${topic} is ${command} ${topic}: help ${command}`;
  // Only a --grep with no text, quotes taken off, reaches here.
  if (/^--grep(?:\s|$)/.test(topic)) return 'Usage: help --grep <text>';
  if (SHELL_COMMANDS.has(topic)) return `${topic} is run at the shell (pw-repl ${topic}), not in the REPL; pw-repl --help has its options`;
  return `No help for ${topic}. Topics: ${Object.keys(TOPICS).join(', ')}`;
}

module.exports = { render, notFound, TOPICS, COMMANDS, TASKS, MODES, RENAMED };
