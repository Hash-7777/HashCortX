// ==============================================================
// Where the ERP keeps its systems and records — checks
//
// Loads the real src/js/systems/store.js into a Node VM with a small stand-in
// for IndexedDB and a localStorage with a quota, and holds it to its word:
// what localStorage held under the ERP's keys is moved across once and
// removed there only after it is kept, and nothing else there is touched;
// reads come from memory at once; writes are kept in the order made; a record
// set larger than localStorage's quota is kept whole; a write that is not
// kept is heard by every listener, and the all-clear once one is; where
// IndexedDB cannot be opened, localStorage is used as before. Then the
// warning bar (src/js/systems/save-alert.js) and where the mode uses both.
//
// Run with: npm run check:systems-store
// ==============================================================
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const src = (...p) => readFileSync(join(here, '..', '..', 'src', ...p), 'utf8');
let pass = 0, fail = 0;
function ok(label, cond, detail = '') {
  if (cond) { pass++; console.log(`  ok    ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? `\n        ${String(detail).slice(0, 300)}` : ''}`); }
}

/** A localStorage that refuses a write past `quota` characters, as a browser's does, and can be walked by index. */
function makeLocal(quota = Infinity, start = {}) {
  const m = new Map(Object.entries(start));
  const used = () => [...m].reduce((n, [k, v]) => n + k.length + v.length, 0);
  return { map: m, get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => (m.has(k) ? m.get(k) : null), removeItem: (k) => m.delete(k),
    setItem: (k, v) => { const was = m.get(k); m.set(k, String(v)); if (used() > quota) { if (was == null) m.delete(k); else m.set(k, was); throw new Error('QuotaExceededError'); } } };
}

/** Enough of IndexedDB for the store: one database, object stores of key and value, requests answered later. */
function makeIdb({ failOpen = false, failPut = () => false } = {}) {
  const stores = new Map();
  const later = (req, fn) => setTimeout(() => { try { req.result = fn(); req.onsuccess && req.onsuccess(); } catch (e) { req.error = e; req.onerror && req.onerror(); } }, 1);
  const store = (name) => ({
    getAllKeys: () => { const r = {}; later(r, () => [...stores.get(name).keys()]); return r; },
    getAll: () => { const r = {}; later(r, () => [...stores.get(name).values()]); return r; },
    put: (v, k) => { const r = {}; later(r, () => { if (failPut(k, v)) throw new Error('disk full'); stores.get(name).set(k, v); return k; }); return r; },
    delete: (k) => { const r = {}; later(r, () => { stores.get(name).delete(k); }); return r; },
  });
  const db = { objectStoreNames: { contains: (n) => stores.has(n) }, createObjectStore: (n) => { stores.set(n, new Map()); }, transaction: (n) => ({ objectStore: () => store(n) }) };
  return { stores, open: () => { const r = {}; setTimeout(() => { if (failOpen) { r.error = new Error('not allowed'); r.onerror && r.onerror(); return; } r.result = db; if (!stores.size) r.onupgradeneeded && r.onupgradeneeded(); r.onsuccess && r.onsuccess(); }, 1); return r; } };
}

function load({ ls, idb, persist }) {
  const box = { console: { warn: () => {}, log: console.log }, setTimeout, Promise };
  box.window = box;
  box.localStorage = ls;
  if (idb) box.indexedDB = idb;
  if (persist) box.navigator = { storage: { persist } };
  vm.createContext(box);
  vm.runInContext(src('js', 'systems', 'store.js'), box, { filename: 'store.js' });
  return box.HCSystemsStore;
}

const LIST = 'hashui_system_specs_v1', DATA = 'hashui_system_data_sys_1', FILE = 'hcx_app_sys_9';

console.log('Which keys are the ERP\'s:');
{
  const St = load({ ls: makeLocal(), idb: makeIdb() });
  ok('the list of systems, each system\'s records and an exported file\'s keys', St.owns(LIST) && St.owns(DATA) && St.owns(FILE) && St.owns(`${FILE}_exported`));
  ok('nothing else: provider keys, other modes, the ERP\'s retired panel record', !St.owns('hc_api_bundle_v2') && !St.owns('hashui_coder_state') && !St.owns('hashui_system_ui_v1') && !St.owns('x_hashui_system_data_1'));
}

console.log('\nMoving across once:');
{
  const ls = makeLocal(Infinity, { [LIST]: '[{"id":"sys_1"}]', [DATA]: '{"orders":[1,2]}', hc_api_bundle_v2: 'keys', other: 'x' });
  const idb = makeIdb(); const St = load({ ls, idb });
  await St.ready();
  ok('what localStorage held is read back the same', St.getItem(LIST) === '[{"id":"sys_1"}]' && St.getItem(DATA) === '{"orders":[1,2]}');
  ok('...is kept in IndexedDB', idb.stores.get('kv').get(LIST) === '[{"id":"sys_1"}]' && idb.stores.get('kv').get(DATA) === '{"orders":[1,2]}');
  ok('...and removed from localStorage, and nothing else there is touched', ls.getItem(LIST) === null && ls.getItem(DATA) === null && ls.getItem('hc_api_bundle_v2') === 'keys' && ls.getItem('other') === 'x');
  const St2 = load({ ls, idb }); await St2.ready();
  ok('the next start reads it from IndexedDB', St2.getItem(DATA) === '{"orders":[1,2]}');
  ok('a key it never held reads as none, as localStorage says', St2.getItem('hashui_system_data_none') === null);
}
{
  const idb = makeIdb(); const first = load({ ls: makeLocal(), idb }); await first.ready();
  first.setItem(DATA, 'older, in IndexedDB'); await first.settled();
  const ls = makeLocal(Infinity, { [DATA]: 'newer, written while IndexedDB could not be opened' });
  const St = load({ ls, idb }); await St.ready();
  ok('a copy left in localStorage is the newer one, and is the one kept', St.getItem(DATA) === 'newer, written while IndexedDB could not be opened' && idb.stores.get('kv').get(DATA) === St.getItem(DATA) && ls.getItem(DATA) === null);
}
{
  let asked = 0;
  const St = load({ ls: makeLocal(), idb: makeIdb(), persist: () => { asked++; return new Promise(() => {}); } });
  const opened = await Promise.race([St.ready().then(() => 'opened'), new Promise((r) => setTimeout(() => r('waited'), 200))]);
  ok('the browser is asked to keep the data, and opening never waits on its answer', asked === 1 && opened === 'opened');
}

console.log('\nWriting:');
{
  const ls = makeLocal(); const idb = makeIdb(); const St = load({ ls, idb });
  await St.ready();
  St.setItem(DATA, 'one'); St.setItem(DATA, 'two'); St.setItem(DATA, 'three');
  ok('a read after a write gives it at once, before it is kept', St.getItem(DATA) === 'three');
  await St.settled();
  ok('writes are kept in the order made: the last one is what is kept', idb.stores.get('kv').get(DATA) === 'three' && St.lastError() === '');
  St.removeItem(DATA); await St.settled();
  ok('a key removed is gone from both', St.getItem(DATA) === null && !idb.stores.get('kv').has(DATA));
  ok('nothing is written to localStorage', ls.map.size === 0);
}
{
  const ls = makeLocal(Infinity, { [DATA]: 'from before' }); const idb = makeIdb(); const St = load({ ls, idb });
  St.setItem(DATA, 'written while it opened');
  await St.ready(); await St.settled();
  ok('a write made before the store opened is not overwritten by what it held', St.getItem(DATA) === 'written while it opened' && idb.stores.get('kv').get(DATA) === 'written while it opened');
}

console.log('\nA shop\'s records, larger than localStorage has room for:');
{
  const QUOTA = 200000;
  const orders = Array.from({ length: 3000 }, (_, i) => ({ id: `o${i}`, order_number: `INV-${1000 + i}`, customer: 'Customer 4', total: 120.5, status: 'Paid', date: '2026-11-02' }));
  const big = JSON.stringify({ orders });
  const ls = makeLocal(QUOTA); let refused = false; try { ls.setItem(DATA, big); } catch { refused = true; }
  ok('localStorage refuses it (the stand-in has a browser\'s kind of quota)', refused && ls.getItem(DATA) === null);
  const idb = makeIdb(); const St = load({ ls, idb }); await St.ready();
  St.setItem(DATA, big); await St.settled();
  const back = load({ ls, idb }); await back.ready();
  ok('kept whole, every record, and read back whole on the next start', JSON.parse(back.getItem(DATA)).orders.length === 3000 && back.getItem(DATA) === big && St.lastError() === '');
}

console.log('\nA write that is not kept is heard:');
{
  let refuse = true;
  const St = load({ ls: makeLocal(), idb: makeIdb({ failPut: () => refuse }) }); await St.ready();
  const heard = []; const stop = St.onError((why) => heard.push(why));
  St.setItem(DATA, 'x'); await St.settled();
  ok('the listener hears why, and the record is still there to read', heard.length === 1 && /disk full/.test(heard[0]) && St.getItem(DATA) === 'x' && /disk full/.test(St.lastError()));
  St.setItem(DATA, 'y'); await St.settled();
  ok('a second refusal for the same reason is not said twice', heard.length === 1);
  refuse = false; St.setItem(DATA, 'z'); await St.settled();
  ok('the next write that is kept says so, with the all-clear', heard.length === 2 && heard[1] === '' && St.lastError() === '');
  stop(); refuse = true; St.setItem(DATA, 'w'); await St.settled();
  ok('a listener that stopped hears nothing more', heard.length === 2);
}
{
  const QUOTA = 50;
  const ls = makeLocal(QUOTA); const St = load({ ls, idb: makeIdb({ failOpen: true }) }); await St.ready();
  const heard = []; St.onError((why) => heard.push(why));
  St.setItem(DATA, 'x'.repeat(200)); await St.settled();
  ok('kept in localStorage and refused there: heard, never dropped in silence', heard.length === 1 && /Quota/.test(heard[0]));
}

console.log('\nWhere IndexedDB cannot be opened:');
{
  const ls = makeLocal(Infinity, { [LIST]: '[1]' }); const St = load({ ls, idb: makeIdb({ failOpen: true }) });
  const heard = []; St.onError((why) => heard.push(why));
  await St.ready();
  ok('what localStorage holds is read as before, and left there', St.getItem(LIST) === '[1]' && ls.getItem(LIST) === '[1]');
  ok('...the reason is kept, but nothing is lost, so no warning is raised', /localStorage instead/.test(St.lastError()) && heard.length === 0, St.lastError());
  St.setItem(LIST, '[2]'); await St.settled();
  ok('...and writes go to localStorage', ls.getItem(LIST) === '[2]');
  const none = load({ ls: makeLocal(), idb: null }); await none.ready();
  ok('with no IndexedDB at all, it starts all the same', none.getItem(LIST) === null);
}

console.log('\nThe warning bar:');
{
  const box = {}; box.window = box; vm.createContext(box);
  vm.runInContext(src('js', 'systems', 'save-alert.js'), box, { filename: 'save-alert.js' });
  const A = box.HCSystemsSaveAlert;
  ok('it says the change was not saved, why, and what to do', /could not be saved \(disk full\)\. Save a backup file now/.test(A.message('disk full')));
  ok('a full store is said plainly, not in the browser\'s words', /could not be saved \(the storage is full\)\./.test(A.message('QuotaExceededError: The quota has been exceeded.')));
  ok('a reason that ends in a full stop does not end in two', !/\.\)\./.test(A.message('Disk error.')));
  ok('a long or ragged reason is cut and tidied', A.message('a\n\n' + 'b'.repeat(400)).length < 260 && !/\n/.test(A.message('a\nb')));
  let listener = null, backups = 0;
  const text = { textContent: '' }, button = { addEventListener: (_, fn) => { button.click = fn; } };
  const host = { hidden: false, querySelector: (s) => (s === '[data-save-alert-text]' ? text : s === '[data-save-alert-backup]' ? button : null) };
  A.watch({ store: { onError: (fn) => { listener = fn; return () => {}; } }, host, onBackup: () => backups++ });
  ok('hidden while every change is kept', host.hidden === true);
  listener('disk full');
  ok('shown, in words, when one is not', host.hidden === false && /could not be saved \(disk full\)/.test(text.textContent));
  button.click();
  ok('its button saves a backup file', backups === 1);
  listener('');
  ok('gone again once a change is kept', host.hidden === true);
  ok('with nothing to watch, it does nothing', typeof A.watch({}) === 'function');
}

console.log('\nWhere it is used:');
{
  const mode = src('modes', 'systems', 'mode.js'), boot = src('boot.js'), panel = src('modes', 'systems', 'panel.html'), exp = src('js', 'systems', 'export-app.js');
  ok('the ERP reads and writes only through the store, and nowhere in localStorage directly', /KEEP = window\.HCSystemsStore \|\| localStorage;/.test(mode) && !/localStorage\.(get|set|remove)Item\(/.test(mode));
  ok('...the list of systems, each system\'s records, and the reset', /KEEP\.setItem\(STORE_KEY, JSON\.stringify\(systems\)\)/.test(mode) && /KEEP\.getItem\(dataKey\(spec\.id\)\)/.test(mode) && /KEEP\.setItem\(dataKey\(spec\.id\), /.test(mode) && /KEEP\.removeItem\(dataKey\(spec\.id\)\)/.test(mode));
  ok('a save that throws is said in the console, never swallowed whole', !/KEEP\.setItem\([^;]+\); \} catch \{\}/.test(mode));
  ok('nothing is read before what was kept is in', /Promise\.resolve\(KEEP\.ready\?\.\(\)\)\.then\(\(\) => \{ loadSystems\(\); mount\(\); \}\)/.test(mode) && (mode.match(/loadSystems\(\)/g) || []).length === 2);
  ok('the warning bar is watched, and its button saves a backup of the open system', /HCSystemsSaveAlert\?\.watch\(\{ store: KEEP\.onError \? KEEP : null, host: \$\("sysSaveAlert"\), onBackup: \(\) => getActive\(\) && exportJSON\(getActive\(\)\) \}\)/.test(mode));
  ok('the bar is in the panel, announced when it appears, hidden until needed', /id="sysSaveAlert" role="alert" hidden/.test(panel) && /data-save-alert-text/.test(panel) && /data-save-alert-backup/.test(panel));
  ok('both are loaded before the mode', boot.indexOf("'/js/systems/store.js'") > 0 && boot.indexOf("'/js/systems/save-alert.js'") > 0 && boot.indexOf("'/js/systems/save-alert.js'") < boot.indexOf("'/modes/boot.js'"));
  ok('an exported system carries the store, before the mode', exp.indexOf("'/js/systems/store.js'") > 0 && exp.indexOf("'/js/systems/store.js'") < exp.indexOf("'/modes/systems/mode.js'"));
  ok('it is part of npm run check', /npm run check:systems-store\b/.test(readFileSync(join(here, '..', '..', 'package.json'), 'utf8')));
}

console.log(`\n${pass} passed, ${fail} failed  (src/js/systems/store.js)`);
process.exit(fail ? 1 : 0);
