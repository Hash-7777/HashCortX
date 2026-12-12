// ==============================================================
// Every change to a system's records, kept, and able to be put back
//
// A record deleted in the ERP was gone: one click, no question, no way back.
// A price changed by mistake left no trace of what it had been, and when the
// agent changed records, the only record of it was one Undo for its last
// request. A business needs to be able to answer "who changed this, when,
// and what was it before" — and to put it back.
//
// So every save is compared with what was kept before it, table by table and
// record by record, and what differs is written down: a record added (whole),
// a record removed (whole, so it can come back), or the fields of a record
// that changed, each with the value it had and the value it got. Each entry
// says who did it — you, the agent, an import, an undo — and when. The books
// are left out: they are worked out from the sales on every save, so they
// change whenever a sale does and are not anyone's edit.
//
// Because it is worked out from the save itself, nothing that changes records
// can forget to write it down: the form, a delete, a stage moved on a board,
// the agent's work, an import, a restore.
//
// Putting a change back is itself a change, and is written down like one.
// A field is put back only while it still holds the value the change gave
// it; one changed again since is left alone and named, so putting back an
// old change never undoes a newer one without saying so.
//
// Pure apart from the store it is handed. Published as window.HCSystemsChanges.
// Checked by scripts/checks/systems-changes.mjs.
// ==============================================================

(function () {
  'use strict';

  /** The most entries kept per system; the oldest go first. */
  const MAX_ENTRIES = 5000;
  const KEY_PREFIX = 'hashui_system_log_';
  const WHO = { you: 'You', agent: 'Agent', import: 'Import', undo: 'Undo', restore: 'Restore', reset: 'Reset' };

  const keyFor = (systemId) => KEY_PREFIX + systemId;
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const copy = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const parse = (text) => { try { const v = JSON.parse(text); return v && typeof v === 'object' ? v : null; } catch { return null; } };
  const rowsOf = (data, table) => (Array.isArray(data && data[table]) ? data[table] : []);

  /** A record's name, as a person would know it. */
  function nameOf(record) {
    if (!record || typeof record !== 'object') return '';
    for (const k of ['name', 'title', 'order_number', 'invoice_number', 'number', 'sku', 'label']) {
      if (record[k] != null && String(record[k]).trim()) return String(record[k]).trim().slice(0, 80);
    }
    // A line or a stock move is known by its product, and what it was.
    if (record.product != null && String(record.product).trim()) {
      const what = record.reason || record.sale || record.purchase;
      return `${String(record.product).trim().slice(0, 60)}${what ? ` (${String(what).trim().slice(0, 30)})` : ''}`;
    }
    return String(record.id || '');
  }

  /**
   * What differs between two record sets. `skip` names tables that are worked
   * out rather than kept (the books) — a list of table ids, or
   * { tables, fields } where fields names, by table, the fields the app works
   * out (a sale's total from its lines, a product's stock from its moves),
   * which change as a consequence and are nobody's edit. Records are matched
   * by id.
   */
  function diff(before, after, skip = []) {
    const out = [];
    const skipTables = Array.isArray(skip) ? skip : (skip && skip.tables) || [];
    const skipFields = (!Array.isArray(skip) && skip && skip.fields) || {};
    const tables = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
    for (const table of tables) {
      if (skipTables.includes(table)) continue;
      const worked = new Set(skipFields[table] || []);
      const was = new Map(rowsOf(before, table).filter((r) => r && r.id != null).map((r) => [String(r.id), r]));
      const now = new Map(rowsOf(after, table).filter((r) => r && r.id != null).map((r) => [String(r.id), r]));
      for (const [id, rec] of now) {
        const old = was.get(id);
        if (!old) { out.push({ action: 'add', table, id, name: nameOf(rec), record: copy(rec) }); continue; }
        if (same(old, rec)) continue;
        const fields = {};
        for (const f of new Set([...Object.keys(old), ...Object.keys(rec)])) {
          if (f !== 'id' && !worked.has(f) && !same(old[f], rec[f])) fields[f] = [copy(old[f]) ?? null, copy(rec[f]) ?? null];
        }
        if (Object.keys(fields).length) out.push({ action: 'edit', table, id, name: nameOf(rec), fields });
      }
      for (const [id, rec] of was) {
        if (!now.has(id)) out.push({ action: 'delete', table, id, name: nameOf(rec), record: copy(rec) });
      }
    }
    return out;
  }

  /** The entries kept for a system, oldest first. */
  function read(store, systemId) {
    const list = store && systemId ? parse(store.getItem(keyFor(systemId))) : null;
    return Array.isArray(list) ? list : [];
  }

  /**
   * Write down what a save changed. `beforeText` is what was kept before it,
   * as text; with nothing kept before (a new system's first save) there is
   * nothing it changed. Returns the entries written.
   */
  function note(store, spec, beforeText, after, by = 'you', skip = [], at = Date.now()) {
    if (!store || !spec || !spec.id || beforeText == null) return [];
    const before = parse(beforeText);
    if (!before) return [];
    const found = diff(before, after, skip);
    if (!found.length) return [];
    const who = WHO[by] ? by : 'you';
    const stamp = new Date(at).toISOString();
    const list = read(store, spec.id);
    let seq = list.length ? Number(list[list.length - 1].seq) || list.length : 0;
    const added = found.map((e) => ({ ...e, seq: ++seq, at: stamp, by: who }));
    const kept = list.concat(added).slice(-MAX_ENTRIES);
    store.setItem(keyFor(spec.id), JSON.stringify(kept));
    return added;
  }

  /**
   * A change and the ones that go with it: a sale or purchase added or deleted
   * in one save together with its lines, which are entries of their own. Put
   * back alone, the sale would leave its lines naming a sale that is not there.
   */
  function withLines(entries, entry) {
    const lines = { sales: ['sale_lines', 'sale'], purchases: ['purchase_lines', 'purchase'] }[entry && entry.table];
    if (!lines || !['add', 'delete'].includes(entry.action) || !entry.record) return [entry];
    const names = new Set([entry.id, entry.record.number].filter((v) => v != null && v !== '').map(String));
    const mine = (entries || []).filter((e) => e !== entry && e.at === entry.at && e.action === entry.action && e.table === lines[0] && e.record && names.has(String(e.record[lines[1]])));
    return [entry, ...mine];
  }

  /** Put back a change with those that go with it, in one go. */
  function putBackAll(list, data) {
    let out = data, done = 0;
    const skipped = [];
    let reason = '';
    for (const e of list) {
      const r = putBack(e, out);
      if (r.ok) { out = r.data; done++; skipped.push(...r.skipped); } else if (!reason) reason = r.reason;
    }
    return done ? { ok: true, data: out, reason: '', skipped } : { ok: false, data, reason, skipped };
  }

  /** Forget a system's changes, when the system itself is deleted. */
  function forget(store, systemId) { if (store && systemId) store.removeItem(keyFor(systemId)); }

  /**
   * Put one change back on the records as they are now. Returns
   * { ok, data, reason, skipped } — data is a new record set; the one given is
   * not touched.
   */
  function putBack(entry, data) {
    const next = copy(data || {}) || {};
    const fail = (reason) => ({ ok: false, data: data, reason, skipped: [] });
    if (!entry || !entry.table || entry.id == null) return fail('That change cannot be read.');
    const rows = Array.isArray(next[entry.table]) ? next[entry.table] : (next[entry.table] = []);
    const at = rows.findIndex((r) => r && String(r.id) === String(entry.id));
    if (entry.action === 'delete') {
      if (at !== -1) return fail(`${entry.name || 'That record'} is already there.`);
      rows.unshift(copy(entry.record));
      return { ok: true, data: next, reason: '', skipped: [] };
    }
    if (at === -1) return fail(`${entry.name || 'That record'} is not there any more.`);
    if (entry.action === 'add') {
      rows.splice(at, 1);
      return { ok: true, data: next, reason: '', skipped: [] };
    }
    if (entry.action === 'edit') {
      const rec = rows[at], skipped = [];
      let changed = 0;
      for (const [field, [was, got]] of Object.entries(entry.fields || {})) {
        if (!same(rec[field], got)) { skipped.push(field); continue; }
        if (was === null || was === undefined) delete rec[field]; else rec[field] = copy(was);
        changed++;
      }
      if (!changed) return { ...fail('Every field it changed has been changed again since, so nothing was put back.'), skipped };
      return { ok: true, data: next, reason: '', skipped };
    }
    return fail('That change cannot be put back.');
  }

  window.HCSystemsChanges = { MAX_ENTRIES, KEY_PREFIX, WHO, keyFor, nameOf, diff, read, note, forget, putBack, withLines, putBackAll };
})();
