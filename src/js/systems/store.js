// ==============================================================
// Where the ERP keeps its systems and their records
//
// The ERP kept every system and every record in localStorage: the store that
// also holds the provider keys, with a few megabytes for the whole app, which
// throws when it is full. The mode caught that throw and said nothing, so a
// shop that had filled it went on selling, and every sale from then on was
// gone the moment the app closed. Records a business runs on cannot live in a
// store that refuses them in silence.
//
// They are kept in IndexedDB now, which has room for them. The mode reads
// them as it did, through getItem, setItem and removeItem on a copy held in
// memory, so a read is never waited for; each change is written behind it,
// one after another, as text. The keys are the ones the mode always used —
// the list of systems, one record set per system, each system's record of
// changes (js/systems/changes.js), an exported file's own keys — so what was in localStorage is moved across on the first start and
// removed there only after it is written here.
//
// localStorage only ever holds one of these keys if it was written after the
// last move: before the first one, or while IndexedDB could not be opened.
// Either way it is the newer copy, so it is the one moved.
//
// A write that is not kept is never silent. Every listener given to onError
// hears why, and hears '' again once a later write is kept — the mode shows
// that as a warning over the system, with a way to save a backup file.
//
// The browser is asked to keep this data rather than clear it to free room,
// where it offers that.
//
// ready() opens it and must have finished before the first read; it never
// fails. Published as window.HCSystemsStore.
// Checked by scripts/checks/systems-store.mjs.
// ==============================================================

(function () {
  'use strict';

  const DB_NAME = 'hashcortx_erp';
  const STORE = 'kv';
  /** The keys the ERP keeps, under the names they had in localStorage. */
  const owns = (key) => key === 'hashui_system_specs_v1' || /^(hashui_system_data_|hashui_system_log_|hcx_app_)/.test(String(key));

  const held = new Map(), touched = new Set();   // touched: changed before the store had opened, so what it holds is older
  const listeners = new Set();
  let db = null, opening = null, chain = Promise.resolve(), error = '';
  const local = () => { try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; } };
  const done = (req) => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
  const localKeys = (ls) => { const out = []; try { for (let i = 0; i < ls.length; i++) { const k = ls.key(i); if (owns(k)) out.push(k); } } catch { /* none readable */ } return out; };

  function openDb() {
    return new Promise((resolve, reject) => {
      const idb = typeof indexedDB !== 'undefined' ? indexedDB : null;
      if (!idb) { reject(new Error('IndexedDB is not here')); return; }
      const req = idb.open(DB_NAME, 1);
      req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  const tx = (mode) => db.transaction(STORE, mode).objectStore(STORE);
  const put = (key, text) => done(tx('readwrite').put(text, key));
  const drop = (key) => done(tx('readwrite').delete(key));

  function tell(next) {
    if (next === error) return;
    error = next;
    for (const fn of listeners) { try { fn(error); } catch { /* a listener's fault is its own */ } }
  }

  /** Open the store, take in what it holds, and move across what localStorage still holds. Never fails. */
  function ready() {
    if (opening) return opening;
    opening = (async () => {
      const ls = local();
      try {
        db = await openDb();
        const keys = await done(tx('readonly').getAllKeys());
        const values = await done(tx('readonly').getAll());
        keys.forEach((key, i) => { if (owns(key) && !touched.has(key) && typeof values[i] === 'string') held.set(key, values[i]); });
        for (const key of ls ? localKeys(ls) : []) {
          const old = ls.getItem(key);
          if (old != null && !touched.has(key)) { await put(key, old); held.set(key, old); }
          try { ls.removeItem(key); } catch { /* left where it was */ }   // removed only once it is kept here
        }
      } catch (e) {
        db = null;
        error = `kept in localStorage instead: ${String((e && e.message) || e)}`;   // still kept, so no warning: a write it refuses is the one that warns
        for (const key of ls ? localKeys(ls) : []) { const old = ls.getItem(key); if (old != null && !touched.has(key)) held.set(key, old); }
      }
      try { if (db && typeof navigator !== 'undefined' && navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); } catch { /* the browser decides, and nothing waits for it */ }
    })();
    return opening;
  }

  /** Each write after the store has opened and after the one before it, so the last one made is the one kept. */
  function behind(job) {
    chain = chain.then(ready).then(job).then(() => tell(''), (e) => { const why = String((e && e.message) || e); console.warn('[ERP] not kept:', why); tell(why); });
    return chain;
  }

  function getItem(key) { return held.has(key) ? held.get(key) : null; }

  function setItem(key, value) {
    const text = String(value);
    held.set(key, text); touched.add(key);
    return behind(() => { if (db) return put(key, text); const ls = local(); if (!ls) throw new Error('there is nowhere to keep it'); ls.setItem(key, text); });
  }

  function removeItem(key) {
    held.delete(key); touched.add(key);
    return behind(() => { if (db) return drop(key); const ls = local(); if (ls) ls.removeItem(key); });
  }

  /** Why the last write was not kept, or '' when it was. */
  const lastError = () => error;
  /** Every write made so far, finished. */
  const settled = () => chain;
  /** Hear why a write was not kept, and '' once one is again. Returns a function that stops listening. */
  function onError(fn) { listeners.add(fn); return () => listeners.delete(fn); }

  window.HCSystemsStore = { DB_NAME, owns, ready, getItem, setItem, removeItem, lastError, settled, onError };
  ready();
})();
