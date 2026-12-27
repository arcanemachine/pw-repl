// How a command line's words are read, shared by the REPL and pw-repl send.

const { TIME, parseDuration } = require('./util');

// Commands whose first word is a selector, quoted if it has spaces, and whose
// value is the rest of the line. Other commands take the rest of the line as it is.
const SELECTOR_FIRST = new Set(['fill', 'type', 'select', 'press', 'upload']);

// A snapshot ref (e5, or f1e5 in newer Playwright) stands for aria-ref=e5.
const REF = /^(?:f\d+)?e\d+$/;

/** @param {string} word */
function toSelector(word) {
  return REF.test(word) ? `aria-ref=${word}` : word;
}

// Inside double quotes, \n, \t and \r are a newline, tab and carriage return, so a value send quotes
// keeps them on one line; any other \X is X (\" a quote, \\ a backslash).
/** @param {string} text */
function unescapeDouble(text) {
  return text.replace(/\\(.)/g, (_, /** @type {string} */ c) => (c === 'n' ? '\n' : c === 't' ? '\t' : c === 'r' ? '\r' : c));
}

// Quotes around the whole of a value are removed.
/** @param {string} text */
function unquote(text) {
  const match = /^"((?:[^"\\]|\\.)*)"$|^'([^']*)'$/.exec(text);
  if (!match) return text;
  return match[1] !== undefined ? unescapeDouble(match[1]) : match[2];
}

// The words of a line as a shell reads them: quoted parts may hold spaces, and lose their quotes
// (--filename="my dir/a.webm" is one word, --filename=my dir/a.webm).
/** @param {string | null | undefined} text */
function shellWords(text) {
  return [...(text || '').matchAll(/(?:"(?:[^"\\]|\\.)*"|'[^']*'|[^\s"']+|["'])+/g)]
    .map(m => m[0].replace(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g, (_, /** @type {string | undefined} */ double, /** @type {string} */ single) => (double !== undefined ? unescapeDouble(double) : single)));
}

// The first word of args, or a quoted selector with spaces in it, and the rest of the line.
/** @param {string | null | undefined} args */
function splitSelector(args) {
  const match = /^(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+))(?:\s+([\s\S]*))?$/.exec((args || '').trim());
  if (!match) return null;
  const word = match[1] !== undefined ? unescapeDouble(match[1]) : match[2] !== undefined ? match[2] : match[3];
  return { word, selector: toSelector(word), rest: match[4] };
}

// Key names in any case, as playwright-cli's press takes them (arrowleft), in
// the case Playwright needs (ArrowLeft); a single character is kept as it is.
const KEY_NAMES = [
  'Backquote', 'Minus', 'Equal', 'Backslash', 'Backspace', 'Tab', 'BracketLeft', 'BracketRight', 'CapsLock',
  'Semicolon', 'Quote', 'Enter', 'Comma', 'Period', 'Slash', 'Space', 'Escape', 'Shift', 'ShiftLeft', 'ShiftRight',
  'Control', 'ControlLeft', 'ControlRight', 'Meta', 'MetaLeft', 'MetaRight', 'Alt', 'AltLeft', 'AltRight',
  'AltGraph', 'ControlOrMeta', 'ContextMenu', 'PrintScreen', 'ScrollLock', 'Pause', 'PageUp', 'PageDown',
  'Insert', 'Delete', 'Home', 'End', 'ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown', 'NumLock', 'Clear',
  'NumpadDivide', 'NumpadMultiply', 'NumpadSubtract', 'NumpadAdd', 'NumpadDecimal', 'NumpadEnter',
  'AudioVolumeMute', 'AudioVolumeDown', 'AudioVolumeUp', 'MediaTrackNext', 'MediaTrackPrevious', 'MediaPlayPause',
  ...Array.from({ length: 12 }, (_, i) => `F${i + 1}`),
  ...Array.from({ length: 10 }, (_, i) => [`Digit${i}`, `Numpad${i}`]).flat(),
  ...Array.from({ length: 26 }, (_, i) => `Key${String.fromCharCode(65 + i)}`),
];
const KEYS = new Map(KEY_NAMES.map(name => [name.toLowerCase(), name]));

/** @param {string} key */
function keyName(key) {
  // Control+Shift+ArrowLeft: each part, where + itself may be the last.
  return key.split(/\+(?!$)/).map(part => (part.length > 1 ? KEYS.get(part.toLowerCase()) || part : part)).join('+');
}

// {{ PW_NAME }} in a command send sends: a variable from the sender's environment. The REPL fills it in
// as it runs the line, so its pane and log show the line as written. Only PW_ names: {{ name }} is common
// in a page's own text (a template's), which send must neither fail on nor fill with one of the
// sender's own secrets (GITHUB_TOKEN). In double quotes the value is
// escaped as they read it (a JS string's too); anywhere else it goes in as it is. Single quotes escape
// nothing, so a value with one cannot go in them: refused, naming the variable, since a page or eval error
// that quoted the broken line would show the value.
const VARIABLE = /\{\{\s*(PW_\w+)\s*\}\}/g;

/** @param {string} line */
function variablesIn(line) {
  return [...new Set([...line.matchAll(VARIABLE)].map(m => m[1]))];
}

// values: { NAME: value }. Throws on a variable it has no value for.
/**
 * @param {string} line
 * @param {Record<string, string | undefined>} values
 */
function expandVariables(line, values) {
  const value = (/** @type {string} */ name) => {
    if (typeof values[name] !== 'string') throw new Error(`{{ ${name} }} has no value: send passes it along from ${name} in its environment`);
    return /** @type {string} */ (values[name]);
  };
  return line.replace(new RegExp(`"(?:[^"\\\\]|\\\\.)*"|'[^']*'|${VARIABLE.source}`, 'g'), (/** @type {string} */ whole, /** @type {string | undefined} */ name) => {
    if (name) return value(name);
    if (whole[0] === '"') return whole.replace(VARIABLE, (_, /** @type {string} */ inner) => value(inner).replace(/[\\"]/g, '\\$&'));
    return whole.replace(VARIABLE, (_, /** @type {string} */ inner) => {
      if (value(inner).includes("'")) throw new Error(`{{ ${inner} }} holds a ', which single quotes cannot hold: put it in double quotes`);
      return value(inner);
    });
  });
}

// A screenshot's file given as a word of its own: one ending in an image's extension, or a path with
// nothing in it a selector has, such as [ or = (a[href="/x"], xpath=//a); //a is XPath.
const SCREENSHOT_FILE = /\.(?:png|jpe?g)$|^(?!\/\/)[\w.~-]*\/[\w.~\/-]*$/i;

// wait idle's --idle-time, taken out of its words: its value would read as how long to wait.
/** @param {string[]} words */
function idleTimeIn(words) {
  const at = words[0] === 'idle' ? words.findIndex(w => /^--idle-time(?:=|$)/.test(w)) : -1;
  if (at === -1) return { idleTime: undefined, words };
  const joined = words[at].includes('=');
  return { idleTime: joined ? words[at].slice('--idle-time='.length) : words[at + 1] ?? '', words: [...words.slice(0, at), ...words.slice(at + (joined ? 1 : 2))] };
}

// wait's words, --gone and --idle-time taken out, split into what to wait for and how long. A time last is how long,
// unless it is all there is to wait for (wait text 990); wait message has a form with no text, where a
// lone time with its s (30s) is how long, for any message.
/** @param {string[]} tokens */
function waitTime(tokens) {
  const onlyWhat = (tokens[0] === 'text' || tokens[0] === 'request' || (tokens[0] === 'message' && !/^\d+(?:\.\d+)?s$/.test(tokens[1]))) && tokens.length === 2;
  const tookTime = tokens.length > 1 && !onlyWhat && TIME.test(tokens[tokens.length - 1]);
  return { given: tookTime ? tokens[tokens.length - 1] : null, what: tookTime ? tokens.slice(0, -1) : tokens };
}

// One of eval's options, which go before its JavaScript in any order: its --timeout's value is caught.
const EVAL_OPTION = /^(?:--all|--timeout(?:=|\s+)(\S+)|--file(?:=|\s+)(?:"(?:[^"\\]|\\.)*"|'[^']*'|\S+))(?:\s+|$)/;

// The time a command line was given to wait or run for, in ms, so send can wait as long; null when it
// was given none.
/** @param {string} line */
function commandTime(line) {
  const [, name, args] = /^(\S*)\s*([\s\S]*)$/.exec(line.trim()) || [];
  const words = args.split(/\s+/).filter(Boolean);
  switch (name) {
    case 'eval':
      for (let rest = args, option; (option = EVAL_OPTION.exec(rest)); rest = rest.slice(option[0].length)) {
        if (option[1]) return parseDuration(option[1]);
      }
      return null;
    case 'goto': case 'reload': return parseDuration(/^--timeout(?:=|\s+)(\S+)/.exec(args)?.[1]);
    case 'tab': return parseDuration(/^new\s+(?:--window(?:=|\s+)\S+\s+)?--timeout(?:=|\s+)(\S+)/.exec(args)?.[1]);
    case 'wait': return parseDuration(waitTime(idleTimeIn(words.filter(w => w !== '--gone')).words).given);
    case 'sleep': return parseDuration(args);
    case 'profile': return words[0] === 'on' ? parseDuration(words.slice(1).find(w => w !== '--cpu')) : null;
    case 'capture': return words[0] === 'on' ? parseDuration(words.slice(1).find(w => TIME.test(w))) : null;
    case 'screenshot': { const at = words.findIndex(w => w === '-d' || w === '--delay'); return at < 0 ? null : parseDuration(words[at + 1]); }
    // --all may come first or last, as the REPL takes it.
    case 'watch': return parseDuration(/^new\s+--wait(?:=|\s+)(\S+)$/.exec(words.filter(w => w !== '--all').join(' '))?.[1]);
    case 'press': return parseDuration(/(?:^|\s)--delay(?:=|\s+)(\d+)(?=\s|$)/.exec(args)?.[1]);
    default: return null;
  }
}

module.exports = { waitTime, idleTimeIn, commandTime, SELECTOR_FIRST, REF, SCREENSHOT_FILE, toSelector, unescapeDouble, unquote, shellWords, splitSelector, keyName, variablesIn, expandVariables };
