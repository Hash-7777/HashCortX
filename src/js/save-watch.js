// ==============================================================
// Saving what the person keeps, and saying so when a save fails
//
// Provider keys are kept in the web view's own storage, which holds only a
// few megabytes for the whole app; conversations are kept in IndexedDB
// (js/chat/store.js), or in that same small storage when IndexedDB cannot be
// opened. A write either refuses used to be caught and dropped, so saving
// could stop with nothing said at the time.
//
// A write to the small storage goes through put(); one made elsewhere is
// reported to note(). A refusal is remembered under its
// key and shown at once, in every mode, as a bar at the top of the window:
// what could not be saved, why, and, for conversations, a button that saves
// a backup file of everything the app still holds. The bar goes when every
// remembered write has since been kept. What a key is never appears in it.
//
// Conversations kept earlier that cannot be opened (kind 'unopened') are said
// in the same bar, with a button that reloads the app to try again.
//
// Published as window.HCSaveWatch. Checked by scripts/checks/save-watch.mjs.
// ==============================================================
(function () {
  'use strict';

  /** What each kind of value is called in the bar. */
  const LABELS = { conversations: 'Your conversations', keys: 'Your provider keys', unopened: 'Your saved conversations' };

  const failed = new Map();   // key -> { kind, why }
  const listeners = new Set();
  const backups = new Map();  // kind -> () => { name, text }
  let bar = null;

  const store = () => { try { return window.localStorage || null; } catch { return null; } };

  /** The reason a write was refused, in a few plain words. */
  function reasonOf(err) {
    const s = String((err && (err.name + ' ' + err.message)) || err || '');
    if (/quota/i.test(s)) return 'the storage is full';
    return s.replace(/\s+/g, ' ').trim().slice(0, 120).replace(/[.\s]+$/, '');
  }

  /** Write `text` under `key`, as a value of `kind`. True when it was kept. */
  function put(key, text, kind) {
    const s = store();
    let why = '';
    if (!s) why = 'the storage cannot be reached';
    else { try { s.setItem(key, text); } catch (e) { why = reasonOf(e) || 'the storage refused it'; } }
    note(key, kind, why);
    return !why;
  }

  /** What became of a write made elsewhere (js/chat/store.js): `why` it was refused, or '' when it was kept. */
  function note(key, kind, why) {
    const had = failed.has(key);
    if (why) failed.set(key, { kind: LABELS[kind] ? kind : 'conversations', why: String(why) });
    else failed.delete(key);
    if (why || had) changed();
  }

  /** What the bar says for what is failing now, or '' when nothing is. */
  function message(all = [...failed.values()]) {
    const closed = all.find((f) => f.kind === 'unopened');
    const closedLine = closed ? `${LABELS.unopened} could not be opened${closed.why ? ` (${closed.why})` : ''}. Nothing was deleted. Reload the app to try again; what you write until then is added to them.` : '';
    const list = all.filter((f) => f.kind !== 'unopened');
    if (!list.length) return closedLine;
    const kinds = [...new Set(list.map((f) => f.kind))].sort((a, b) => (a === 'keys' ? -1 : b === 'keys' ? 1 : 0));
    const why = list[0].why;
    const what = kinds.map((k) => LABELS[k]).join(' and ');
    const keysLine = kinds.includes('keys') ? ' The keys work until the app is closed; enter them again after you make room.' : '';
    const chatsLine = kinds.includes('conversations') ? ' Save a backup file now, then delete conversations you no longer need.' : '';
    return `${closedLine ? `${closedLine} ` : ''}${what} could not be saved${why ? ` (${why})` : ''}.${keysLine}${chatsLine}`;
  }

  /** Called with the current message each time what is failing changes. */
  function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }

  /** A backup for a kind of value: `make()` gives { name, text }. */
  function backupFor(kind, make) { if (typeof make === 'function') backups.set(kind, make); }

  async function saveBackup() {
    const parts = [...failed.values()].map((f) => f.kind).filter((k, i, a) => a.indexOf(k) === i && backups.has(k));
    for (const kind of parts) {
      const { name, text } = backups.get(kind)();
      const save = window.HC && window.HC.save && window.HC.save.file;
      if (typeof save !== 'function') return false;
      try { await save(name, new Blob([text], { type: 'application/json' }), { mime: 'application/json' }); } catch { return false; }
    }
    return true;
  }

  // ── The bar ────────────────────────────────────────────────────────────

  function draw(text) {
    if (typeof document === 'undefined' || !document.body) return;
    if (!bar) {
      bar = document.createElement('div');
      bar.className = 'hc-save-alert';
      bar.setAttribute('role', 'alert');
      bar.hidden = true;
      bar.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.5 14 13H2z"/><path d="M8 6.5v3"/><path d="M8 11.5v.01"/></svg><span class="hc-save-alert-text"></span><button class="hc-save-alert-btn" type="button" data-do="backup">Save a backup file</button><button class="hc-save-alert-btn" type="button" data-do="reload">Reload the app</button>';
      bar.querySelector('[data-do="backup"]').addEventListener('click', () => { saveBackup(); });
      bar.querySelector('[data-do="reload"]').addEventListener('click', () => { window.location.reload(); });
      document.body.appendChild(bar);
    }
    bar.querySelector('.hc-save-alert-text').textContent = text;
    const canBackup = [...failed.values()].some((f) => backups.has(f.kind));
    bar.querySelector('[data-do="backup"]').hidden = !canBackup;
    bar.querySelector('[data-do="reload"]').hidden = ![...failed.values()].some((f) => f.kind === 'unopened');
    bar.hidden = !text;
  }

  function changed() {
    const text = message();
    draw(text);
    listeners.forEach((fn) => { try { fn(text); } catch { /* a listener's fault is its own */ } });
  }

  window.HCSaveWatch = { LABELS, put, note, message, reasonOf, onChange, backupFor, saveBackup, failing: () => [...failed.entries()].map(([key, f]) => ({ key, ...f })) };
})();
