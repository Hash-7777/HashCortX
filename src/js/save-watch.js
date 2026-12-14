// ==============================================================
// Saving to the web view's storage, and saying so when it fails
//
// Conversations and provider keys are kept in the web view's own storage,
// which holds only a few megabytes for the whole app. A write it refuses
// (full, most often) used to be caught and dropped, so new conversations
// simply stopped being kept and a newly entered key could be gone after a
// restart, with nothing said at the time.
//
// Every such write goes through put(). A refusal is remembered under its
// key and shown at once, in every mode, as a bar at the top of the window:
// what could not be saved, why, and, for conversations, a button that saves
// a backup file of everything the app still holds. The bar goes when every
// remembered write has since been kept. What a key is never appears in it.
//
// Published as window.HCSaveWatch. Checked by scripts/checks/save-watch.mjs.
// ==============================================================
(function () {
  'use strict';

  /** What each kind of value is called in the bar. */
  const LABELS = { conversations: 'Your conversations', keys: 'Your provider keys' };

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
    const had = failed.has(key);
    if (why) failed.set(key, { kind: LABELS[kind] ? kind : 'conversations', why });
    else failed.delete(key);
    if (why || had) changed();
    return !why;
  }

  /** What the bar says for what is failing now, or '' when nothing is. */
  function message(list = [...failed.values()]) {
    if (!list.length) return '';
    const kinds = [...new Set(list.map((f) => f.kind))].sort((a, b) => (a === 'keys' ? -1 : b === 'keys' ? 1 : 0));
    const why = list[0].why;
    const what = kinds.map((k) => LABELS[k]).join(' and ');
    const keysLine = kinds.includes('keys') ? ' The keys work until the app is closed; enter them again after you make room.' : '';
    const chatsLine = kinds.includes('conversations') ? ' Save a backup file now, then delete conversations you no longer need.' : '';
    return `${what} could not be saved${why ? ` (${why})` : ''}.${keysLine}${chatsLine}`;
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
      bar.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.5 14 13H2z"/><path d="M8 6.5v3"/><path d="M8 11.5v.01"/></svg><span class="hc-save-alert-text"></span><button class="hc-save-alert-btn" type="button">Save a backup file</button>';
      bar.querySelector('button').addEventListener('click', () => { saveBackup(); });
      document.body.appendChild(bar);
    }
    bar.querySelector('.hc-save-alert-text').textContent = text;
    const canBackup = [...failed.values()].some((f) => backups.has(f.kind));
    bar.querySelector('button').hidden = !canBackup;
    bar.hidden = !text;
  }

  function changed() {
    const text = message();
    draw(text);
    listeners.forEach((fn) => { try { fn(text); } catch { /* a listener's fault is its own */ } });
  }

  window.HCSaveWatch = { LABELS, put, message, reasonOf, onChange, backupFor, saveBackup, failing: () => [...failed.entries()].map(([key, f]) => ({ key, ...f })) };
})();
