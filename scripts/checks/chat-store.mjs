// ==============================================================
// Where conversations are kept — checks
//
// Loads the real src/js/chat/store.js into a Node VM with stand-ins for
// localStorage and IndexedDB, and holds it to its word: what localStorage
// held is moved across, and taken out there only after it is written and
// read back the same; a move that fails at any step leaves the old copy
// where it was and uses it; a database that cannot open, or never answers,
// leaves the conversations in localStorage for the session; what an older
// build wrote after the move is merged conversation by conversation; writes
// are kept in order and a refused one is told to the save watcher; and lists
// IndexedDB holds that cannot be opened are said, never shown as none. Then that
// the app reads and writes its three lists only through it, and that start-up
// waits for it before the app runs.
//
// Run with: npm run check:chat-store
// ==============================================================
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const src = (...p) => readFileSync(join(root, 'src', ...p), 'utf8');
let pass = 0, fail = 0;
function ok(label, cond, detail = '') {
  if (cond) { pass++; console.log(`  ok    ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? `\n        ${String(detail).slice(0, 300)}` : ''}`); }
}

/** A localStorage that refuses a write past `quota` characters. */
function makeLocal(start = {}, quota = Infinity) {
  const m = new Map(Object.entries(start));
  const used = () => [...m].reduce((n, [k, v]) => n + k.length + v.length, 0);
  return { map: m, getItem: (k) => (m.has(k) ? m.get(k) : null), removeItem: (k) => m.delete(k),
    setItem: (k, v) => { const was = m.get(k); m.set(k, String(v)); if (used() > quota) { if (was == null) m.delete(k); else m.set(k, was); const e = new Error('exceeded'); e.name = 'QuotaExceededError'; throw e; } } };
}

/** Enough of IndexedDB for the store: one object store of key and value, transactions that finish later. */
function makeIdb({ failOpen = false, hangOpen = false, failPut = () => false, readBack = (k, v) => v, start = {} } = {}) {
  const data = new Map(Object.entries(start));
  let made = Object.keys(start).length > 0;
  const later = (fn) => setTimeout(fn, 1);
  const db = {
    objectStoreNames: { contains: () => made },
    createObjectStore: () => { made = true; },
    close: () => {},
    transaction: () => {
      const t = { oncomplete: null, onerror: null, onabort: null, error: null };
      t.objectStore = () => ({
        get: (k) => { const r = {}; later(() => { r.result = data.has(k) ? readBack(k, data.get(k)) : undefined; r.onsuccess && r.onsuccess(); }); return r; },
        put: (v, k) => { later(() => { if (failPut(k, v)) { t.error = new Error('disk full'); t.onabort && t.onabort(); return; } data.set(k, v); later(() => t.oncomplete && t.oncomplete()); }); return {}; },
      });
      return t;
    },
  };
  return { data, open: () => { const r = {}; if (hangOpen) return r; later(() => { if (failOpen) { r.error = new Error('not allowed'); r.onerror && r.onerror(); return; } r.result = db; if (!made) r.onupgradeneeded && r.onupgradeneeded(); r.onsuccess && r.onsuccess(); }); return r; } };
}

function load({ ls, idb, waitMs }) {
  const notes = [];
  const box = { console, JSON, Math, Promise, Map, Number, Array, String, setTimeout, clearTimeout };
  box.window = box;
  box.localStorage = ls;
  if (idb) box.indexedDB = idb;
  box.HCSaveWatch = { note: (key, kind, why) => notes.push({ key, kind, why }) };
  let code = src('js', 'chat', 'store.js');
  if (waitMs) code = code.replace(/const OPEN_WAIT_MS = \d+;/, `const OPEN_WAIT_MS = ${waitMs};`);
  vm.createContext(box);
  vm.runInContext(code, box, { filename: 'store.js' });
  return { St: box.HCChatStore, notes };
}

const chat = (id, updatedAt, title = id) => ({ id, title, updatedAt, messages: [{ role: 'user', content: `made-up ${id}` }] });
const list = (...c) => JSON.stringify(c);

console.log('Moving across on the first start:');
{
  const ls = makeLocal({ atelier_chats: list(chat('a', 2), chat('b', 1)), atelier_code_chats: list(chat('c', 5)), atelier: '{"theme":"dark"}' });
  const idb = makeIdb();
  const { St } = load({ ls, idb });
  await St.ready();
  ok('each list is kept in IndexedDB as it was', idb.data.get('atelier_chats') === list(chat('a', 2), chat('b', 1)) && idb.data.get('atelier_code_chats') === list(chat('c', 5)));
  ok('and read from memory at once', St.getItem('atelier_chats') === list(chat('a', 2), chat('b', 1)) && St.getItem('atelier_forge_chats') === null);
  ok('the moved lists are taken out of localStorage, and nothing else is', ls.getItem('atelier_chats') === null && ls.getItem('atelier_code_chats') === null && ls.getItem('atelier') === '{"theme":"dark"}');
  ok('it says where conversations are kept', St.where() === 'indexeddb');
}

console.log('A move that fails is undone by not being done:');
{
  const ls = makeLocal({ atelier_chats: list(chat('a', 2)) });
  const { St } = load({ ls, idb: makeIdb({ readBack: () => 'not the same' }) });
  await St.ready();
  ok('a value that does not read back the same stays in localStorage', ls.getItem('atelier_chats') === list(chat('a', 2)));
  ok('and the conversations are still there to use', St.getItem('atelier_chats') === list(chat('a', 2)));
  const ls2 = makeLocal({ atelier_chats: list(chat('a', 2)), atelier_code_chats: list(chat('c', 1)) });
  const { St: St2 } = load({ ls: ls2, idb: makeIdb({ failPut: (k) => k === 'atelier_code_chats' }) });
  await St2.ready();
  ok('a refused write mid-move leaves that list in localStorage, used from there', ls2.getItem('atelier_code_chats') === list(chat('c', 1)) && St2.getItem('atelier_code_chats') === list(chat('c', 1)) && /^localStorage/.test(St2.where()));
  ok('a list already moved before it is still read, not lost', St2.getItem('atelier_chats') === list(chat('a', 2)));
}

console.log('When IndexedDB is not there:');
{
  const ls = makeLocal({ atelier_chats: list(chat('a', 1)) });
  const { St } = load({ ls, idb: makeIdb({ failOpen: true }) });
  await St.ready();
  ok('a database that cannot open leaves the conversations in localStorage, used from there', ls.getItem('atelier_chats') === list(chat('a', 1)) && St.getItem('atelier_chats') === list(chat('a', 1)) && /^localStorage: not allowed/.test(St.where()));
  const { St: St2 } = load({ ls: makeLocal({ atelier_chats: list(chat('b', 1)) }), idb: makeIdb({ hangOpen: true }), waitMs: 30 });
  const t0 = Date.now(); await St2.ready();
  ok('one that never answers is given up on, and start-up goes on', Date.now() - t0 < 1000 && /did not answer/.test(St2.where()) && St2.getItem('atelier_chats') === list(chat('b', 1)));
  const { St: St3 } = load({ ls: makeLocal({ atelier_chats: list(chat('d', 1)) }), idb: null });
  await St3.ready();
  ok('with no IndexedDB at all, the same', St3.getItem('atelier_chats') === list(chat('d', 1)) && /^localStorage/.test(St3.where()));
}

console.log('When what was kept cannot be opened later:');
{
  const closedNotes = (notes) => notes.filter((n) => n.kind === 'unopened');
  const ls = makeLocal({ atelier_chats: list(chat('a', 1)), atelier_code_chats: '[]' });
  const first = load({ ls, idb: makeIdb() });
  await first.St.ready();
  ok('which lists hold something is noted, by name only', ls.getItem(first.St.MARK) === 'atelier_chats');
  ok('nothing is said on a start that opens them', closedNotes(first.notes).length === 0);
  const later = load({ ls, idb: makeIdb({ failOpen: true }) });
  await later.St.ready();
  ok('a later start that cannot open them says so, once', closedNotes(later.notes).length === 1 && closedNotes(later.notes)[0].why === 'their storage gave an error' && later.St.getItem('atelier_chats') === null);
  const slow = load({ ls, idb: makeIdb({ hangOpen: true }), waitMs: 30 });
  await slow.St.ready();
  ok('so does one where the storage never answers', closedNotes(slow.notes)[0]?.why === 'their storage did not answer');
  await later.St.setItem('atelier_chats', list(chat('w', 9)));
  ok('what is written meanwhile does not take the note away', ls.getItem(later.St.MARK) === 'atelier_chats');
  const again = load({ ls, idb: makeIdb({ start: { atelier_chats: list(chat('a', 1)) } }) });
  await again.St.ready();
  ok('the next start that opens them has both, and says nothing', JSON.parse(again.St.getItem('atelier_chats')).map((c) => c.id).sort().join() === 'a,w' && closedNotes(again.notes).length === 0);
  await again.St.setItem('atelier_chats', '[]');
  ok('once the last conversation is deleted there is nothing to say', ls.getItem(again.St.MARK) === '');
  const fresh = load({ ls: makeLocal(), idb: makeIdb({ failOpen: true }) });
  await fresh.St.ready();
  ok('a first start with no storage to open says nothing about lost ones', closedNotes(fresh.notes).length === 0);
  const half = load({ ls: makeLocal({ atelier_chats: list(chat('n', 3)), hashcortx_chats_kept: 'atelier_chats' }), idb: makeIdb({ failPut: () => true, start: { atelier_chats: list(chat('a', 1)) } }) });
  await half.St.ready();
  ok('a merge that cannot be written still shows both sides', JSON.parse(half.St.getItem('atelier_chats')).map((c) => c.id).sort().join() === 'a,n' && closedNotes(half.notes).length === 0);
}

console.log('What an older build wrote after the move:');
{
  const kept = list(chat('a', 10, 'kept a'), chat('b', 5, 'kept b'));
  const found = list(chat('b', 9, 'newer b'), chat('n', 7, 'new n'), chat('a', 3, 'older a'));
  const merged = JSON.parse(load({ ls: makeLocal(), idb: makeIdb() }).St.merge(kept, found));
  ok('every conversation in either is kept, once', merged.map((c) => c.id).sort().join() === 'a,b,n');
  ok('where both hold one, the one changed last wins', merged.find((c) => c.id === 'a').title === 'kept a' && merged.find((c) => c.id === 'b').title === 'newer b');
  ok('those only in the older copy go first', merged[0].id === 'n');
  const ls = makeLocal({ atelier_chats: found });
  const idb = makeIdb({ start: { atelier_chats: kept } });
  const { St } = load({ ls, idb });
  await St.ready();
  ok('at start-up the merge is kept and the older copy taken out', JSON.parse(idb.data.get('atelier_chats')).length === 3 && ls.getItem('atelier_chats') === null);
  ok('text that is not a list never wipes a list', St.merge(kept, 'not json') === kept && JSON.parse(St.merge('broken', found)).length === 3);
}

console.log('Writing:');
{
  const idb = makeIdb();
  const { St, notes } = load({ ls: makeLocal(), idb });
  await St.ready();
  St.setItem('atelier_chats', list(chat('a', 1)));
  St.setItem('atelier_chats', list(chat('a', 2)));
  ok('a write is read back from memory at once', St.getItem('atelier_chats') === list(chat('a', 2)));
  await St.settled();
  ok('writes are kept in the order they were made', idb.data.get('atelier_chats') === list(chat('a', 2)));
  ok('a kept write tells the save watcher so', notes.length === 2 && notes.every((n) => n.why === '' && n.kind === 'conversations'));
  const { St: St2, notes: n2 } = load({ ls: makeLocal(), idb: makeIdb({ failPut: () => true }) });
  await St2.ready();
  await St2.setItem('atelier_chats', list(chat('a', 1)));
  ok('a refused write is told, with its reason', n2.length === 1 && n2[0].key === 'atelier_chats' && n2[0].why === 'disk full');
  const small = makeLocal({}, 50);
  const { St: St3, notes: n3 } = load({ ls: small, idb: makeIdb({ failOpen: true }) });
  await St3.ready();
  await St3.setItem('atelier_chats', 'x'.repeat(100));
  ok('in localStorage, a full store is told as full', n3.length === 1 && n3[0].why === 'the storage is full');
}

console.log('Where the app wires it:');
{
  const app = src('js', 'app.js');
  const keys = ['atelier_chats', 'atelier_code_chats', 'atelier_forge_chats'];
  ok('each list is read through it', keys.every((k) => app.includes(`HCChatStore.getItem("${k}")`)));
  ok('each list is written through it', keys.every((k) => new RegExp(`HCChatStore\\.setItem\\("${k}", JSON\\.stringify\\(state\\.[a-zA-Z]+\\)\\)`).test(app)));
  ok('and never past it', keys.every((k) => !app.includes(`localStorage.getItem("${k}")`) && !app.includes(`localStorage.setItem("${k}"`)));
  const boot = src('boot.js');
  ok('start-up waits for it before the app runs', /await addScript\(src\);\n\s*\/\/[^\n]*\n\s*if \(src === '\/js\/chat\/store\.js' && window\.HCChatStore\) await window\.HCChatStore\.ready\(\);/.test(boot) && boot.indexOf("'/js/chat/store.js'") < boot.indexOf("'/js/app.js'"));
  ok('it loads after the save watcher it reports to', boot.indexOf("'/js/save-watch.js'") < boot.indexOf("'/js/chat/store.js'"));
  ok('it is part of npm run check', /npm run check:chat-store/.test(readFileSync(join(root, 'package.json'), 'utf8')));
}

console.log(`\n${pass} passed, ${fail} failed  (src/js/chat/store.js)`);
process.exit(fail ? 1 : 0);
