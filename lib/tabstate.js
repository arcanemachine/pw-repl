// Everything the REPL keeps about a tab, in one record per page. A WeakMap, so a closed page's
// record goes with it: the shutdown cleanups walk the browser's pages instead of the records.
//   dialogHandled  its dialog handler is on
//   session        the CDP session kept for it (a promise)
//   drawing        it is kept drawing in the background
//   drawHeld       it keeps drawing with no command acting in it, until let go (holdDrawing)
//   targetId       its CDP target id
//   networkEnabled its CDP session has Network on
//   network        how its network is changed: { offline: true }, or slowed { latency, down, up }
//                  (ms, kbps), with the owner
//   emulation      what emulate changed: { device, scheme, locale, timezone }, each unset when off,
//                  with the owner
//   viewport       the size viewport set: { width, height }, with the owner
//   recording      its recording (record on): the ffmpeg writing it, its file, its owner
//   cursor         its cursor (cursor on): where it is drawn { x, y }, with the owner
//   kept           Map(name -> apply): what is applied again on each new document (lib/kept.js)
//   title          the title kept on it (title <text>), with the owner
//   mouseAt        where the REPL last put the mouse { x, y }, when it knows
//   routes         Map(glob -> { status, body, handler, owner })
//   wsRoutes       Map(glob -> { fake, owner }), websocket route's
//   wsRouted       the globs given to routeWebSocket: Playwright cannot take one back
//   wsSockets      the sockets websocket route holds, for send and drop
//   refsTakenBy    Set(client): in a tab from before the REPL reconnected, who has taken a snapshot since
//   log            its recent requests (requests)
//   nextRequestId  the number its next entry in log takes
//   consoleLog     its recent console messages and page errors (console)
//   loadedAt       when its page last fired its load event
//   bodiesDurable  the browser keeps its response bodies after it navigates: the setting, sent again
//                  after another session on the tab detaches
//   opened         this REPL opened it with tab new
//   owner          the client that opened it (null: the prompt, or a sender without a name)
//   start          the REPL opened it for its start URL
//   watch          its watch: the steps recorded, and whether it is on
//   watchStarting  its watch on --next-tab is still starting: the page can load before it is ready
//   watchBinding   its binding's record function; the binding is added once per tab
//   framelog       its framelog: the expression, its rows, whether it is on, with the owner
//   framelogBinding its framelog binding is added, once per tab
//   framelogCloses  its framelog is let go when it closes
//   evals          Set({ began }): its evals' JavaScript still running, kept until each ends
const tabStates = new WeakMap();

/** @param {import('playwright-core').Page | null | undefined} p */
function tabState(p) {
  // No tab selected: an empty record, as a WeakMap's get finds nothing. It is not kept, so a
  // write to it is lost (a WeakMap's set would throw): the runner keeps commands that need a tab
  // from running without one, and nothing may rely on it holding anything.
  if (!p) return {};
  let record = tabStates.get(p);
  if (!record) tabStates.set(p, record = {});
  return record;
}

module.exports = { tabState };
