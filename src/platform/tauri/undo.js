// ==============================================================
// platform/tauri/undo.js — taking back a change the agent made
//
// The Coder panel shows a row for every file the agent writes or deletes. That
// row offered Accept and Reject, and Reject only relabelled itself: the file
// was written before the row appeared, and nothing put it back. A user who
// clicked it was told the change was rejected while it stayed on disk.
//
// This records what a file held immediately before each change, so Reject can
// mean it. Records are written by the Rust `checkpoint_*` commands into
// `~/.hashcortx/checkpoints/` — a directory the agent's own denylist refuses,
// so an agent cannot reach or erase the history of what it overwrote.
//
// WHY THIS IS NOT IN hashgentic.js
// -------------------------------
// Everything in `HC.code` is a tool a language model can call, and every one of
// them must pass HC.guard.request before it touches the machine —
// `scripts/checks/native-surface.mjs` enforces exactly that by counting. Undo
// is not a tool: nothing here is reachable from a model, every call starts with
// the user clicking a button, and the capture happens on a path the user has
// already approved writing. Keeping it in its own file means the rule over
// hashgentic.js stays as strict as it was rather than being relaxed to fit.
//
// Loaded after guard.js and before hashgentic.js, published as window.HC.undo.
// ==============================================================

(function () {
  'use strict';

  if (!window.HC) { window.HC = {}; }

  // The most recent checkpoint for each path. Keyed by path because that is all
  // a tool result carries; a later write to the same file replaces the entry,
  // which is what "undo this change" should mean.
  const _lastByPath = new Map();

  HC.undo = {
    /**
     * Remember what `path` holds right now.
     *
     * Never throws. Failing to record must not stop a write the user already
     * approved — but the record then carries the reason, and the panel shows no
     * undo rather than a button that would not work.
     */
    async capture(path) {
      let record;
      try {
        record = await HC.invoke('checkpoint_save', { path });
      } catch (e) {
        record = {
          id: null,
          path,
          content: null,
          existed: false,
          unrestorable: String(e?.message || e || 'the previous contents could not be saved'),
        };
      }
      _lastByPath.set(path, record);
      return record;
    },

    lastFor(path) {
      return _lastByPath.get(path) || null;
    },

    /**
     * Remember what the file looks like now, just after the change, so Undo
     * can tell whether it has changed since. Never throws: without it, Undo
     * simply does not ask.
     */
    async seal(record) {
      if (!record?.id) return;
      try { await HC.invoke('checkpoint_seal', { id: record.id }); } catch { /* Undo will not ask */ }
    },

    /** true when the file has changed since the change, false when not, null when unknown. */
    async changedSince(record) {
      if (!record?.id) return null;
      try {
        const changed = await HC.invoke('checkpoint_changed', { id: record.id });
        return typeof changed === 'boolean' ? changed : null;
      } catch {
        return null;
      }
    },

    /**
     * Every change still waiting to be kept or undone, newest first.
     *
     * The records were always written to disk and never read back: the panel
     * found them through the map above, which starts empty. So closing the app
     * with a change pending lost the button while the copy of the file stayed
     * on disk, and neither the user nor the app could reach it again.
     *
     * Summaries only — no file contents. This runs at startup over everything
     * unanswered, and a record can hold megabytes.
     */
    async pending() {
      if (!HC.isTauri) return [];
      try {
        const list = await HC.invoke('checkpoint_list');
        return Array.isArray(list) ? list : [];
      } catch {
        return [];
      }
    },

    /**
     * Pending changes gathered by file, the file changed most recently first:
     * { path, records, existed, unrestorable }, its records newest first. A
     * run edits one file many times, and a row for each edit said nothing a
     * row for the file does not. `existed` is whether the file was there
     * before the first of them; `unrestorable` the first reason one of them
     * cannot be undone, or null.
     */
    byFile(list) {
      const files = new Map();
      for (const r of Array.isArray(list) ? list : []) {
        if (!r || !r.path) continue;
        if (!files.has(r.path)) files.set(r.path, { path: r.path, records: [] });
        files.get(r.path).records.push(r);
      }
      return [...files.values()].map((f) => ({
        ...f,
        existed: !!f.records[f.records.length - 1].existed,
        unrestorable: (f.records.find((r) => r.unrestorable) || {}).unrestorable || null,
      }));
    },

    /**
     * The pending changes one conversation made: those whose ids it kept
     * (`ids`), and, for a conversation saved before ids were kept, every one
     * saved before it was put away (`upTo`, a time in ms). A change belongs
     * to the conversation that made it, so a new one starts with none.
     */
    ofSession(list, { ids = [], upTo = 0 } = {}) {
      const own = new Set(Array.isArray(ids) ? ids : []);
      return (Array.isArray(list) ? list : []).filter((r) => r && (own.has(r.id) || (upTo > 0 && Date.parse(r.saved_at) <= upTo)));
    },

    /**
     * The full record for an id, contents and all.
     *
     * Fetched when someone asks to see or undo a change, rather than for every
     * row drawn. Kept in the map afterwards so a second look costs nothing.
     */
    async load(id) {
      if (!id || !HC.isTauri) return null;
      try {
        const record = await HC.invoke('checkpoint_read', { id });
        if (record?.path) _lastByPath.set(record.path, record);
        return record;
      } catch {
        return null;
      }
    },

    /**
     * Whether this change can be put back.
     *
     * False for a file that was binary, too large, or unreadable. Restoring one
     * of those would mean writing something that is not what was there, which
     * is worse than saying so.
     */
    canRestore(record) {
      return !!(record && !record.unrestorable);
    },

    /**
     * Put the file back the way it was.
     *
     * The write goes through `fs_write_file`, so a restore passes the same
     * denylist as any other write — a checkpoint cannot be used to place
     * content somewhere the app would otherwise refuse. It raises no permission
     * dialog: the user clicking the button is the permission, and asking them
     * to approve undoing a change they just refused would be absurd.
     *
     * One question it does ask, through `ask(message)`: when the file has
     * changed since the agent's change, because putting the old contents back
     * also removes what changed since. A no, or no `ask` to put it through,
     * throws an error marked `cancelled` and changes nothing.
     */
    async restore(record, { ask } = {}) {
      if (!HC.undo.canRestore(record)) {
        throw new Error(record?.unrestorable || 'There is nothing recorded for that change.');
      }
      if (await HC.undo.changedSince(record)) {
        const name = String(record.path || '').split(/[\\/]/).pop() || 'This file';
        const message = `"${name}" has changed since the agent's change. Undo puts back what was there before that change, and what has changed since is lost. Undo anyway?`;
        if (!ask || !(await ask(message))) {
          throw Object.assign(new Error(`Not undone: "${name}" has changed since the agent's change.`), { cancelled: true });
        }
      }
      // A row drawn from `pending()` carries a summary, not the file. Fetch the
      // contents before writing anything, or an undo of a file that had text in
      // it would empty the file instead of putting it back.
      if (record.existed && record.content == null && record.id) {
        const full = await HC.undo.load(record.id);
        if (!full || (full.existed && full.content == null)) {
          throw new Error('That change can no longer be undone — its saved copy is gone.');
        }
        record = full;
      }
      if (record.existed && record.office) {
        // A Word or Excel file goes back byte for byte, from the copy kept beside its record.
        await HC.invoke('checkpoint_put_back', { id: record.id });
      } else if (!record.existed) {
        // The change created this file, so undoing it means removing it again.
        await HC.invoke('fs_delete_file', { path: record.path });
      } else {
        // A UTF-16 file is written back as UTF-16, even where it is no longer there.
        await HC.invoke('fs_write_file', { path: record.path, content: record.content ?? '', ...(record.encoding ? { encoding: record.encoding } : {}) });
      }
      await HC.undo.drop(record);
      return true;
    },

    /**
     * Put back a change that was undone: what the change wrote (`record.after`)
     * is written again.
     *
     * What the file holds now is saved first, as for any change, so the redone
     * change can be undone again; that new record is handed back. When the file
     * is not what the undo left (someone changed it since), `ask(message)` is
     * asked first, and a no, or no `ask`, throws an error marked `cancelled`,
     * writes nothing and leaves no copy behind. Like a restore, the write goes
     * through `fs_write_file` and its denylist, and the click is the permission.
     * Only an edit or a new file is redone: a deletion writes no text to put back.
     */
    async redo(record, { ask } = {}) {
      if (!record || !record.path || typeof record.after !== 'string') {
        throw new Error('There is nothing recorded to put back for that change.');
      }
      const fresh = await HC.undo.capture(record.path);
      const asLeft = record.existed ? !!fresh.existed && fresh.content === record.content : !fresh.existed;
      if (!asLeft) {
        const name = String(record.path).split(/[\\/]/).pop() || 'This file';
        const message = `"${name}" has changed since it was undone. Redo puts the agent's change back, and what has changed since is lost. Redo anyway?`;
        if (!ask || !(await ask(message))) {
          await HC.undo.drop(fresh);
          throw Object.assign(new Error(`Not redone: "${name}" has changed since it was undone.`), { cancelled: true });
        }
      }
      if (record.office) {
        // The same request on the same file, or on the one kept in its place (js/code/office.js).
        const asked = record.asked ?? record.after;
        let done;
        try { done = await HC.invoke('office_change', { path: record.path, was: fresh.content, now: asked }); }
        catch (e) { await HC.undo.drop(fresh); throw e; }
        fresh.asked = asked;
        record.after = done.text;
      } else {
        await HC.invoke('fs_write_file', { path: record.path, content: record.after });
      }
      await HC.undo.seal(fresh);
      fresh.after = record.after;
      return fresh;
    },

    /** Forget a record — the change was kept, so the copy is dead weight. */
    async drop(record) {
      if (record?.id) {
        try { await HC.invoke('checkpoint_drop', { id: record.id }); } catch { /* already gone */ }
      }
      if (record?.path && _lastByPath.get(record.path) === record) {
        _lastByPath.delete(record.path);
      }
    },
  };
})();
