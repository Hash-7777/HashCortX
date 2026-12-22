// ==============================================================
// Word and Excel files, read and changed like any other file
//
// read_file shows a .docx or an .xlsx as lines, a paragraph or a cell each,
// and patch_file changes those lines, so a model needs no tool of its own for
// them and no Python that would make the file anew and lose what it does not
// know about. The lines are made, and put back into the file, on the native
// side (src-tauri/src/office), which writes only what the changed lines
// stand for and hands nothing back that does not say what was asked.
//
// A change goes the way of every other: what the request says to leave alone
// is left, the Permission Guard is asked, the file as it was is saved first,
// and the change row shows the lines with Keep and Undo. Undo puts back the
// file itself, byte for byte.
//
// Loaded after the Coder's tools and published as window.HCCodeOffice.
// Checked by scripts/checks/code-office.mjs.
// ==============================================================

(function () {
  'use strict';

  const WORD = /\.(?:docx|docm)$/i;
  const EXCEL = /\.(?:xlsx|xlsm)$/i;

  const kind = (path) => (WORD.test(String(path || '')) ? 'word' : EXCEL.test(String(path || '')) ? 'excel' : '');
  const is = (path) => !!kind(path);
  const nameOf = (path) => String(path || '').split(/[\\/]/).pop() || String(path || '');

  /** The file as lines. Never asks: whoever calls has asked, or reads only where no question is needed. */
  const text = (path) => HC.invoke('office_text', { path });

  /** What stands before the lines, so that whoever reads them knows how to change them. */
  function guide(path) {
    return kind(path) === 'word'
      ? `[Word document: ${nameOf(path)}. Each line is a paragraph, or a row of a table. Change it with patch_file, as any file: a changed line keeps its look, and a new one looks like the lines beside it. "# " starts a heading, "- " a list item, "| a | b |" is a table row, ↵ a line break, **words** makes new words bold. A mark such as [picture] stays in its line.]`
      : `[Excel workbook: ${nameOf(path)}. Each line is a cell and what it holds. Change it with patch_file, as any file: change a line, add one to fill a cell, take one away to empty it, and add "=== Name ===" for a new sheet. A formula starts with =, a date is written 2026-12-22, a text that looks like a number stands in quotation marks, ↵ is a line break. "(= 120)" after a formula is its result, not part of it: write the formula alone.]`;
  }

  /** The lines as read_file gives them: a long file a window at a time, numbered. */
  function shown(path, lines, start = null, end = null) {
    const P = window.HCCodePatch;
    const windowed = P && (start != null || end != null || P.isLong(lines));
    return `${guide(path)}\n\n${windowed ? P.linesWindow(lines, start, end, nameOf(path)) : lines || '(nothing is written in it)'}`;
  }

  /**
   * The file with its lines changed from `before` to `next`. Answers what
   * write_file answers, with what the change left to say.
   */
  async function change(path, before, next, reason) {
    HC.code.leaveAlone(path);   // what the request says to leave as it is (js/code/keep.js)
    if (next === before) throw new Error(`Nothing was changed: ${nameOf(path)} already says exactly this. Make the change the request needs, or, if the file is already as it should be, say so; never say it was changed.`);
    if (!(await HC.guard.request('write', path, reason))) throw await HC.code.refused('write', path);
    const record = await HC.undo.capture(path);
    if (record?.unrestorable && !(await HC.guard.request('replace', path, `Undo cannot restore this file (${record.unrestorable}). Change it anyway?`))) {
      await HC.undo.drop(record);
      throw new Error(`Permission denied: change ${path}, which Undo could not restore`);
    }
    let done;
    try { done = await HC.invoke('office_change', { path, was: before, now: next }); }
    catch (e) { await HC.undo.drop(record); throw e; }
    window.HCCodeSeen?.stamp(path, done.text);   // what the run wrote is what it has seen (js/code/seen.js)
    await HC.undo.seal(record);
    if (record) Object.assign(record, { after: done.text, asked: next });   // the lines for the change row, and the request itself for Redo
    return JSON.stringify({ ok: true, path, bytes: done.bytes, changed: `${done.count} ${done.what}${done.count === 1 ? '' : 's'}`, ...(done.notes?.length ? { notes: done.notes.join('; ') } : {}) });
  }

  window.HCCodeOffice = { is, kind, text, guide, shown, change };
})();
