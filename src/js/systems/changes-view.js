// ==============================================================
// The list of changes to a system's records, and putting one back
//
// Opened from Changes in the ERP's bar: the newest change first, each saying
// in a line who did what to which record — "You changed Blue Shirt in
// Products" — when, and which fields moved from what to what. Each has a
// button that puts it back: a removed record returns, an edit is undone
// field by field, an added record is taken out. What came of it is said at
// the top of the list, including any field left alone because it was changed
// again since.
//
// Every value is written into the markup escaped. The records themselves are
// kept and compared in js/systems/changes.js; this only draws them and hands
// a pressed button's change to the mode.
//
// Published as window.HCSystemsChangesView. Checked by
// scripts/checks/systems-changes.mjs.
// ==============================================================

(function () {
  'use strict';

  /** The most changes drawn at once; the rest are kept, and counted. */
  const SHOWN = 200;
  const VERB = { add: ['added', 'to'], edit: ['changed', 'in'], delete: ['deleted', 'from'] };
  const BUTTON = { add: 'Remove', edit: 'Put back', delete: 'Put back' };

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const short = (v) => {
    if (v === null || v === undefined || v === '') return 'empty';
    const text = typeof v === 'object' ? JSON.stringify(v) : String(v);
    return text.length > 40 ? `${text.slice(0, 39)}…` : text;
  };

  function when(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  }

  /** The words for one change. */
  function line(entry, spec, who) {
    const entity = spec && spec.entities && spec.entities[entry.table];
    const table = (entity && entity.name) || entry.table;
    const [verb, prep] = VERB[entry.action] || ['changed', 'in'];
    const by = (who && who[entry.by]) || 'You';
    const head = `${by} ${verb} ${entry.name || 'a record'} ${prep} ${table}`;
    const label = (id) => ((entity && entity.fields || []).find((f) => f && f.id === id) || {}).label || id;
    const fields = entry.action === 'edit'
      ? Object.entries(entry.fields || {}).map(([id, [was, got]]) => `${label(id)}: ${short(was)} → ${short(got)}`)
      : [];
    return { head, fields };
  }

  /** The list's markup, newest first. `note` is said above it. */
  function render(entries, spec, who, note = '') {
    const list = (entries || []).slice().reverse();
    const top = note ? `<div class="sys-menu-note sys-change-note" role="status">${esc(note)}</div>` : '';
    if (!list.length) return `${top}<div class="sys-menu-note">No changes yet. Every record added, changed or deleted is kept here, and can be put back.</div>`;
    const rows = list.slice(0, SHOWN).map((e) => {
      const { head, fields } = line(e, spec, who);
      return `<div class="sys-change" role="menuitem">
        <div class="sys-change-text">
          <div class="sys-change-head">${esc(head)}</div>
          <div class="sys-card-meta">${esc(when(e.at))}${fields.length ? ` · ${esc(fields.join(' · '))}` : ''}</div>
        </div>
        <button class="sys-bar-btn sys-change-btn" type="button" data-change-seq="${esc(e.seq)}">${esc(BUTTON[e.action] || 'Put back')}</button>
      </div>`;
    }).join('');
    const more = list.length > SHOWN ? `<div class="sys-menu-note">and ${list.length - SHOWN} earlier, kept.</div>` : '';
    return top + rows + more;
  }

  /**
   * Draw the list into `list` whenever `button` opens it, and hand a pressed
   * change to `onPutBack(entry)`, which returns { ok, reason, skipped }.
   */
  function wire({ button, list, getSpec, read, who, onPutBack }) {
    if (!button || !list) return;
    const draw = (note) => { const spec = getSpec(); list.innerHTML = render(spec ? read(spec.id) : [], spec, who, note); };
    button.addEventListener('click', () => draw(''));
    list.addEventListener('click', (e) => {
      const btn = e.target.closest && e.target.closest('[data-change-seq]');
      if (!btn) return;
      e.stopPropagation();
      const spec = getSpec();
      const entry = spec && read(spec.id).find((x) => String(x.seq) === btn.dataset.changeSeq);
      if (!entry) { draw('That change is no longer kept.'); return; }
      const r = onPutBack(entry) || {};
      const fields = (spec.entities && spec.entities[entry.table] && spec.entities[entry.table].fields) || [];
      const named = (r.skipped || []).map((id) => (fields.find((f) => f && f.id === id) || {}).label || id);
      const skipped = named.length ? ` Left alone, changed again since: ${named.join(', ')}.` : '';
      draw(r.ok ? `Done.${skipped}` : (r.reason || 'It could not be put back.'));
    });
  }

  window.HCSystemsChangesView = { SHOWN, line, render, wire, when };
})();
