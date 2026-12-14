// ==============================================================
// Where conversations are kept
//
// The conversations of Chats, HashCoder and 3D Forge were each one value
// in localStorage, which holds a few megabytes for the whole app, the provider
// keys included. Long conversations and the pictures in them fill it, and then
// nothing more is kept.
//
// They are kept in IndexedDB now, which has room for them, under the same
// three names and in the same shape. app.js reads and writes them as before,
// through getItem and setItem on a copy held in memory, so a read never waits;
// each write goes to IndexedDB behind it, one after another, and one it
// refuses is shown at once by js/save-watch.js.
//
// Moving across, on the first start, is careful with what it moves: a value
// is written, its transaction seen to finish, read back and compared, and only
// then taken out of localStorage. If any step fails the old copy stays where it
// was and is used. A value found in localStorage after the move (written by an
// older build of the app) is merged with what is kept here, conversation by
// conversation, the one changed last winning, so neither side loses one.
//
// If IndexedDB cannot be opened, or does not answer within OPEN_WAIT_MS, the
// conversations stay in localStorage for that session, as before.
//
// The app waits for ready() before its own code runs (src/boot.js), so nothing
// is read or written before what is kept has been taken in. It never fails.
// Published as window.HCChatStore. Checked by scripts/checks/chat-store.mjs.
// ==============================================================
(function () {
  'use strict';

  const DB_NAME = 'hashcortx_chats';
  const STORE = 'kv';
  const KEYS = ['atelier_chats', 'atelier_code_chats', 'atelier_forge_chats'];
  const OPEN_WAIT_MS = 4000;

  const held = new Map();
  let db = null, opening = null, chain = Promise.resolve(), mode = 'opening';
  const local = () => { try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; } };
  const done = (req) => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
  const note = (key, why) => { try { window.HCSaveWatch && window.HCSaveWatch.note(key, 'conversations', why); } catch { /* the bar is a help, not a need */ } };

  function openDb() {
    return new Promise((resolve, reject) => {
      const idb = typeof indexedDB !== 'undefined' ? indexedDB : null;
      if (!idb) { reject(new Error('IndexedDB is not here')); return; }
      let settledOpen = false;
      const timer = setTimeout(() => { if (!settledOpen) { settledOpen = true; reject(new Error('IndexedDB did not answer')); } }, OPEN_WAIT_MS);
      const req = idb.open(DB_NAME, 1);
      req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE); };
      req.onsuccess = () => {
        if (settledOpen) { try { req.result.close(); } catch { /* given up on */ } return; }
        settledOpen = true; clearTimeout(timer); resolve(req.result);
      };
      req.onerror = () => { if (!settledOpen) { settledOpen = true; clearTimeout(timer); reject(req.error); } };
    });
  }

  const read = (key) => done(db.transaction(STORE, 'readonly').objectStore(STORE).get(key));
  /** A write that resolves only once its transaction has finished. */
  const write = (key, text) => new Promise((resolve, reject) => {
    const t = db.transaction(STORE, 'readwrite');
    t.objectStore(STORE).put(text, key);
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error || new Error('the write failed'));
    t.onabort = () => reject(t.error || new Error('the write was stopped'));
  });

  /**
   * Two lists of conversations made one: every conversation in either, once,
   * the one changed last where both hold it. `kept`'s order stays; those only
   * in `found` go first, newest first. Text that is not a list is passed over.
   */
  function merge(keptText, foundText) {
    const list = (t) => { try { const v = JSON.parse(t); return Array.isArray(v) ? v.filter((c) => c && typeof c === 'object') : null; } catch { return null; } };
    const kept = list(keptText), found = list(foundText);
    if (!kept) return found ? JSON.stringify(found) : keptText;
    if (!found) return keptText;
    const when = (c) => (Number.isFinite(c.updatedAt) ? c.updatedAt : 0);
    const byId = new Map(found.filter((c) => c.id != null).map((c) => [c.id, c]));
    const out = kept.map((c) => { const f = c.id != null ? byId.get(c.id) : null; if (f) byId.delete(c.id); return f && when(f) > when(c) ? f : c; });
    const onlyFound = found.filter((c) => c.id == null || byId.has(c.id)).sort((a, b) => when(b) - when(a));
    return JSON.stringify([...onlyFound, ...out]);
  }

  /** Open the store, take in what it holds, and move across what localStorage still holds. Never fails. */
  function ready() {
    if (opening) return opening;
    opening = (async () => {
      const ls = local();
      try {
        db = await openDb();
        for (const key of KEYS) {
          const kept = await read(key);
          const old = ls ? ls.getItem(key) : null;
          if (old == null) { if (typeof kept === 'string') held.set(key, kept); continue; }
          const next = typeof kept === 'string' ? merge(kept, old) : old;
          await write(key, next);
          const back = await read(key);
          held.set(key, next);
          if (back === next) { try { ls.removeItem(key); } catch { /* left where it was */ } }   // taken out only once it is kept and read back here
        }
        mode = 'indexeddb';
      } catch (e) {
        db = null;
        mode = `localStorage: ${String((e && e.message) || e)}`;
        // What localStorage holds is used; a list already moved before the failure keeps what was read.
        for (const key of KEYS) { const old = ls ? ls.getItem(key) : null; if (old != null) held.set(key, old); }
      }
      try { if (db && typeof navigator !== 'undefined' && navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); } catch { /* the browser decides */ }
    })();
    return opening;
  }

  /** Each write after the store has opened and after the one before it, so the last one made is the one kept. */
  function behind(key, job) {
    chain = chain.then(ready).then(job).then(() => note(key, ''), (e) => {
      const why = /quota/i.test(String((e && (e.name + ' ' + e.message)) || e)) ? 'the storage is full' : String((e && e.message) || e).slice(0, 120);
      note(key, why || 'the storage refused it');
    });
    return chain;
  }

  function getItem(key) { return held.has(key) ? held.get(key) : null; }

  function setItem(key, value) {
    const text = String(value);
    held.set(key, text);
    return behind(key, () => { if (db) return write(key, text); const ls = local(); if (!ls) throw new Error('the storage cannot be reached'); ls.setItem(key, text); });
  }

  /** Where conversations are kept this session: 'indexeddb', 'opening', or 'localStorage: why'. */
  const where = () => mode;
  /** Every write made so far, finished. */
  const settled = () => chain;

  window.HCChatStore = { DB_NAME, KEYS, OPEN_WAIT_MS, ready, getItem, setItem, merge, where, settled };
  ready();
})();
