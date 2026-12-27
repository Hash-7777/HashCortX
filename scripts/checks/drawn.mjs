// ==============================================================
// A conversation drawn again — checks
//
// Loads the real src/js/chat/drawn.js on a stand-in list and holds which
// messages it draws: a new one, one whose data or surroundings changed at
// any depth, and one drawn every time; and that every other message keeps the
// very element it had, so it is not laid out or animated again; that a long
// conversation opens at its end at once, the earlier messages put in above it
// a few at a time with the reader's place kept, whatever happens meanwhile.
// Also holds that nothing else is left in the list, and how the chat uses it.
//
// Run with: npm run check:drawn
// ==============================================================
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const src = (...p) => readFileSync(join(here, '..', '..', 'src', ...p), 'utf8');

let pass = 0, fail = 0;
function ok(label, cond, detail = '') {
  if (cond === true) { pass++; console.log(`  ok    ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`); }
}
const json = (x) => JSON.stringify(x);

/** A list with the few parts of the page's own that drawing uses, counting what is moved. */
class List {
  constructor() { this.kids = []; this.moved = 0; this.scrollTop = 0; this.style = {}; }
  get scrollHeight() { return this.kids.length * 100; }
  get firstChild() { return this.kids[0] || null; }
  insertBefore(el, at) { this.moved++; const i = at ? this.kids.indexOf(at) : this.kids.length; if (i < 0) throw new Error('not in the list'); this.kids.splice(i, 0, el); el.list = this; return el; }
  replaceChild(el, old) { this.moved++; const i = this.kids.indexOf(old); if (i < 0) throw new Error('not in the list'); this.kids[i] = el; el.list = this; old.list = null; return old; }
}
class Item {
  constructor(name) { this.name = name; this.list = null; this.classes = []; this.classList = { add: (c) => this.classes.push(c) }; }
  get nextSibling() { return this.list ? this.list.kids[this.list.kids.indexOf(this) + 1] || null : null; }
  remove() { if (!this.list) return; this.list.kids.splice(this.list.kids.indexOf(this), 1); this.list = null; }
}

const sandbox = { window: {} };
vm.createContext(sandbox);
vm.runInContext(src('js', 'chat', 'drawn.js'), sandbox, { filename: 'drawn.js' });
const D = sandbox.window.HCDrawn;

/** A conversation and a way to draw it that says which messages it drew. */
function chat(...messages) {
  const c = { list: new List(), messages, drew: [], about: () => [] };
  c.draw = (more = {}) => { c.drew = []; c.list.moved = 0; D.sync(c.list, c.messages, { draw: (m, i) => { c.drew.push(i); return new Item(`${i}:${m.content}`); }, about: (m, i) => c.about(m, i), ...more }); return c.drew.join(); };
  c.names = () => c.list.kids.map((k) => k.name).join('|');
  return c;
}
const say = (content, more = {}) => ({ role: 'user', content, ...more });

console.log('One message that cannot be drawn as it was saved:');
{
  const broken = (m, i) => { if (!m || m.view) throw new Error('nothing to read'); return new Item(`${i}:${m.role}:${m.content}`); };
  const quiet = (f) => { const was = sandbox.console; sandbox.console = { warn() { sandbox.warned = (sandbox.warned || 0) + 1; } }; try { return f(); } catch (e) { return e.message; } finally { sandbox.console = was; } };
  const c = chat(say('a'), { role: 'assistant', content: 'the answer', view: {} }, null, say('d'));
  c.about = (m) => [m.pinned];
  quiet(() => c.draw({ draw: broken }));
  ok('is shown as its words, and the rest of the conversation with it', c.names() === '0:user:a|1:assistant:the answer|2:assistant:|3:user:d', c.names());
  ok('...and it is said in the console', sandbox.warned === 2);
  const drew = []; quiet(() => c.draw({ draw: (m, i) => { drew.push(i); return broken(m, i); } }));
  ok('...once: it is not tried again until it changes', drew.length === 0, json(drew));
}

console.log('What is drawn, and what stays:');
{
  const c = chat(say('a'), say('b'), say('c'));
  ok('the first time, every message, in order', c.draw() === '0,1,2' && c.names() === '0:a|1:b|2:c');
  const were = [...c.list.kids];
  ok('again with nothing changed: none, and nothing in the list is touched', c.draw() === '' && c.list.moved === 0 && c.list.kids.every((k, i) => k === were[i]));
  c.messages.push(say('d'));
  ok('a message added: only it', c.draw() === '3' && c.list.moved === 1 && c.names() === '0:a|1:b|2:c|3:d' && c.list.kids[0] === were[0]);
  c.messages[1].content = 'B';
  ok('one whose words changed: only it, in its place', c.draw() === '1' && c.names() === '0:a|1:B|2:c|3:d' && c.list.kids[2] === were[2]);
  c.messages.length = 2;
  ok('messages taken away: they go, and none is drawn', c.draw() === '' && c.names() === '0:a|1:B');
  c.messages = c.messages.map((m) => ({ ...m }));
  ok('the same words in a copy of the message: it stays', c.draw() === '');
  c.messages.unshift(say('first'));
  ok('one put in before the others: each place that changed', c.draw() === '0,1,2' && c.names() === '0:first|1:a|2:B');
  c.messages = [];
  ok('no messages: an empty list', c.draw() === '' && c.list.kids.length === 0);
}

console.log('\nA change at any depth is seen:');
{
  const about = { view: { done: false, sources: [{ n: 1, title: 'x' }], checks: [] }, images: ['data:1'], ranCode: [{ code: 'a', out: 'b' }], versions: [[{ content: 'old' }]] };
  const c = chat(say('q'), { role: 'assistant', content: 'r', ...about }, say('after'));
  c.draw();
  for (const [what, change] of [
    ['a source given a number', (m) => { m.view.sources[0].n = 2; }], ['a check added', (m) => { m.view.checks.push('Sent back'); }], ['the view finished', (m) => { m.view.done = true; }],
    ['a picture added', (m) => { m.images.push('data:2'); }], ['what its code printed', (m) => { m.ranCode[0].out = 'c'; }], ['a version kept', (m) => { m.versions[0].push({ content: 'older' }); }],
    ['how long it took', (m) => { m.durationMs = 12; }], ['a part taken away', (m) => { delete m.ranCode; }], ['a list made a thing', (m) => { m.images = { 0: 'data:1', 1: 'data:2' }; }],
  ]) { change(c.messages[1]); const drew = c.draw(); ok(`${what}: that message, and only that one`, drew === '1', drew || 'none'); ok('  ... once', c.draw() === ''); }
  c.messages[1].extra = undefined;
  ok('a part set to nothing is no change', c.draw() === '');
  const own = new (class Part {})();
  c.messages[1].own = own; c.draw();
  ok('something that is not plain data is told by being the same one', c.draw() === '' && (() => { c.messages[1].own = new (class Part {})(); return c.draw() === '1'; })());
  const deep = {}; let at = deep; for (let i = 0; i < 40; i++) at = at.in = {};
  c.messages[1].deep = deep; c.draw();
  ok('data nested past reading is never taken as unchanged', c.draw() === '1');
  const round = say('round'); round.self = round; const r = chat(round); r.draw();
  ok('...nor data that holds itself, and it ends', r.draw() === '0');
  ok('what a message says is kept by the app, not copied', (() => { const m = say('x'.repeat(10), { images: ['y'] }); const before = json(m); const k = chat(m); k.draw(); k.draw(); return json(m) === before; })());
}

console.log('\nWhat is around a message counts too:');
{
  const c = chat(say('a'), say('b'), say('c'));
  let pinned = -1;
  c.about = (m, i) => [i, i === pinned];
  c.draw(); pinned = 1;
  ok('one pinned: only it', c.draw() === '1');
  pinned = 2;
  ok('another pinned: the two', c.draw() === '1,2');
  c.about = (m, i) => (i === 2 ? null : [i, i === pinned]);
  ok('one that says it changes all the time is drawn each time', c.draw() === '2' && c.draw() === '2');
  c.about = (m, i) => [i, i === pinned];
  ok('...and once more when it settles', c.draw() === '2' && c.draw() === '');
  ok('another conversation is drawn whole', c.draw({ fresh: true }) === '0,1,2' && c.draw() === '');
}

console.log('\nNothing else is left in the list:');
{
  const c = chat(say('a'), say('b'));
  c.list.insertBefore(new Item('welcome'), null);
  ok('what stood there before the first message goes', c.draw() === '0,1' && c.names() === '0:a|1:b');
  const were = [...c.list.kids];
  c.list.insertBefore(new Item('card'), were[1]); c.list.insertBefore(new Item('card'), null);
  ok('a card put among them goes, and the messages stay as they were', c.draw() === '' && c.names() === '0:a|1:b' && c.list.kids[1] === were[1]);
}

console.log('\nA long conversation opened:');
{
  const LONG = 100, long = () => Array.from({ length: LONG }, (_, i) => say(`m${i}`));
  /** Opened, with the steps it asks for held to be run by hand, on a clock that moves with each message drawn. */
  const opened = (messages = long(), more = {}) => {
    const c = chat(...messages), steps = []; let clock = 0;
    c.whole = 0; c.kept = 0;
    c.open = (extra = {}) => { c.drew = []; D.sync(c.list, c.messages, { draw: (m, i) => { clock += 1; c.drew.push(i); return new Item(`${i}:${m.content}`); }, about: (m, i) => c.about(m, i), endFirst: true, later: (f) => steps.push(f), now: () => clock, follow: () => { c.kept++; return !!c.atEnd; }, whole: () => { c.whole++; }, ...more, ...extra }); };
    c.step = () => { const f = steps.shift(); if (!f) return false; c.drew = []; f(); return true; };
    c.rest = () => { let n = 0; while (c.step()) n++; return n; };
    c.inOrder = () => c.names() === c.messages.map((m, i) => `${i}:${m.content}`).join('|');
    c.waiting = () => steps.length;
    return c;
  };
  const c = opened(); c.open({ fresh: true });
  ok('its last messages are drawn at once, and no others', c.drew.length === D.LAST && c.drew[0] === LONG - D.LAST && c.drew.at(-1) === LONG - 1 && c.names().startsWith(`${LONG - D.LAST}:`), json(c.drew));
  c.list.scrollTop = 700; const tall = c.list.scrollHeight; c.step();
  ok('then the ones just above them, a few', c.drew.length > 0 && c.drew.length < 20 && Math.max(...c.drew) === LONG - D.LAST - 1, json(c.drew));
  ok('... the reader\'s place kept', c.list.scrollTop === 700 + c.list.scrollHeight - tall);
  ok('... and not animated, since nobody sent them now', c.list.kids[0].classes.includes('earlier') && !c.list.kids.at(-1).classes.includes('earlier'));
  const n = c.rest();
  ok('and so on until all are there, in order, and then no more', c.inOrder() && n > 3 && c.waiting() === 0 && c.whole === 1, `${n} steps`);
  c.open();
  ok('nothing is drawn again after that', c.drew.length === 0);
  const e = opened(); e.atEnd = true; e.open({ fresh: true }); e.list.scrollTop = 5; e.step();
  ok('a reader at the end stays there by the list\'s own following', e.list.scrollTop === 5 && e.kept === 1);

  const s = opened(); s.open({ fresh: true }); s.step(); const before = s.list.kids.length, last = s.list.kids.at(-1);
  s.messages.push(say('sent')); s.open();
  ok('a message sent meanwhile is drawn, and only it', s.drew.join() === String(LONG) && s.list.kids.length === before + 1 && s.list.kids.at(-2) === last);
  s.rest();
  ok('... and the earlier ones still come', s.inOrder() && s.whole === 1);
  const p = opened(); p.open({ fresh: true }); p.messages = p.messages.map((m) => ({ ...m, content: m.content })); p.messages[3] = say('changed'); p.open(); p.rest();
  ok('an earlier one changed meanwhile is drawn as it is now', p.inOrder() && p.names().includes('3:changed'));
  const x = opened(); x.open({ fresh: true }); x.step(); x.messages = [say('other')]; x.open({ fresh: true }); x.rest();
  ok('another conversation opened meanwhile has none of the first one\'s', x.names() === '0:other');
  const y = opened(); y.open({ fresh: true }); y.messages = y.messages.slice(0, 5); y.open(); y.rest();
  ok('cut short meanwhile, what is left is all there', y.inOrder());
  const z = opened(); z.open({ fresh: true }); z.messages = []; z.open(); z.rest();
  ok('emptied meanwhile, it stays empty', z.names() === '');
  const g = opened(); g.open({ fresh: true }); g.list.kids.forEach((k) => { k.list = null; }); g.list.kids = []; g.rest();
  ok('the list emptied by something else: nothing is put in it', g.names() === '');
  const v = opened(); v.open({ fresh: true }); v.list.kids.forEach((k) => { k.list = null; }); v.list.kids = []; v.list.insertBefore(new Item('welcome'), null); v.rest();
  ok('a new chat started meanwhile: the welcome stands alone', v.names() === 'welcome' && v.waiting() === 0);
  const few = opened(long().slice(0, D.LAST + 4)); few.open({ fresh: true });
  ok('a conversation not much longer is drawn whole', few.inOrder() && few.waiting() === 0);
}

console.log('\nHow the chat uses it:');
{
  const app = src('js', 'app.js'), at = app.indexOf('  function render() {'), body = app.slice(at, app.indexOf('\n  }\n', at)), boot = src('boot.js');
  ok('a conversation is drawn through it', /HCDrawn\.sync\(msgs, state\.messages, \{/.test(body) && !/state\.messages\.forEach/.test(body));
  ok('...and emptied only for the welcome', (body.match(/msgs\.innerHTML/g) || []).length === 1 && body.indexOf('msgs.innerHTML') > body.indexOf('state.messages.length === 0'));
  ok('another conversation is drawn anew, its end first', /fresh: shownChatId !== state\.currentChatId, endFirst: true/.test(body));
  ok('the earlier messages come in steps that let the window answer between them', /later: \(step\) => setTimeout\(step, \d+\)/.test(body));
  ok('... a reader at the end is kept there, and their diagrams are drawn once all are in', /follow: \(\) => \{ HCFollow\.keep\(msgs\); return HCFollow\.following\(msgs\); \}/.test(body) && /whole: \(\) => window\.HCDiagrams\?\.draw\(msgs\)/.test(body));
  ok('... and they do not slide in', /\.msg\.earlier \{ animation: none; \}/.test(src('css', 'chat-view.css') + src('css', 'main.css')));
  const around = app.slice(app.indexOf('  function aroundMessage('), app.indexOf('\n  }\n', app.indexOf('  function aroundMessage(')));
  ok('a reply being written, and a comparison, are drawn each time', /if \(m\.compare \|\| \(state\.streaming && idx === state\.messages\.length - 1\)\) return null;/.test(around));
  ok('its place, whether it is pinned or edited, and whether a search key is there are around it', /idx/.test(around) && /state\.replyTo\?\.idx === idx/.test(around) && /state\.editing\?\.idx === idx/.test(around) && /!!m\.view && !!\(tavilyKeyEl\.value/.test(around));
  const draw = app.slice(app.indexOf('  function renderMessage('), app.indexOf('  // --- Reply-to-message wiring ---'));
  const reads = [...new Set((draw.match(/\bstate\.\w+/g) || []))].sort().join();
  ok('nothing else of the app is read to draw a message', reads === 'state.editing,state.messages,state.replyTo,state.streaming', reads);
  ok('it loads before the chat', boot.indexOf("'/js/chat/drawn.js'") > 0 && boot.indexOf("'/js/chat/drawn.js'") < boot.indexOf("'/js/app.js'"));
}

console.log(`\n${pass} passed, ${fail} failed  (src/js/chat/drawn.js)`);
process.exit(fail ? 1 : 0);
