// ==============================================================
// A backup file of each system, every day it changes, without asking
//
// A backup a person has to remember to make is one most people never make.
// In the desktop app, a little after records change, the system that changed
// is written as the same file "Backup (JSON)" saves — which "Restore a
// backup" reads — to a folder of its own on this computer: one file a day,
// replaced with the latest state each time that day, the newest 30 days kept
// (src-tauri/src/commands/erp_backup.rs). A day with no change writes
// nothing, because the day before already holds it.
//
// Waiting a little after a change means a run of edits is one write, not one
// per keystroke; a change made while a write is under way is written after
// it. The Export menu says when the last one was written, or why it was not,
// and opens the folder.
//
// In a browser, or in an exported system, there is no such folder, so this
// does nothing and the menu item stays hidden.
//
// Published as window.HCSystemsAutoBackup. Checked by
// scripts/checks/systems-auto-backup.mjs.
// ==============================================================

(function () {
  'use strict';

  /** How long after the last change the backup is written. */
  const WAIT_MS = 8000;

  const pending = new Map();     // system id → { timer, make }
  const status = { at: 0, error: '', file: '' };
  let host = null;               // the Export menu's item, kept in step with status
  let deps = null;

  // The desktop's bridge (HC.erpBackups in src/platform/index.js), or none.
  const native = () => (deps ? deps.native : (typeof window !== 'undefined' && window.HC && window.HC.erpBackups) || null);
  const now = () => (deps && deps.now ? deps.now() : new Date());

  /**
   * The folder name a system's backups go in: its id, with anything but
   * letters, digits, _ and - made a _, which is all the native side takes.
   * An id written by a model or an older version can hold other characters.
   */
  const folderOf = (id) => String(id).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80) || 'system';

  /** Today as YYYY-MM-DD, on this computer's calendar. */
  function dayOf(d) {
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  function draw() {
    if (!host) return;
    const meta = host.querySelector('[data-backup-status]');
    if (!meta) return;
    meta.textContent = status.error
      ? `Last backup not written: ${status.error}`
      : status.at
        ? `Last written ${new Date(status.at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`
        : 'Written a little after each change';
  }

  async function write(systemId) {
    const job = pending.get(systemId);
    if (!job) return;
    pending.delete(systemId);
    const HC = native();
    if (!HC) return;
    try {
      const backup = job.make();
      if (!backup) return;
      status.file = await HC.write(folderOf(systemId), dayOf(now()), JSON.stringify(backup));
      status.at = now().getTime(); status.error = '';
    } catch (e) {
      status.error = String((e && e.message) || e).slice(0, 140);
      console.warn('[ERP] backup not written:', status.error);
    }
    draw();
  }

  /**
   * Ask for a backup of a system soon. `make` returns the backup object; it is
   * called when the backup is written, so it holds the records as they are
   * then, not as they were when it was asked for.
   */
  function soon(spec, make) {
    if (!spec || !spec.id || typeof make !== 'function' || !native()) return;
    const was = pending.get(spec.id);
    if (was) clearTimeout(was.timer);
    const timer = setTimeout(() => { write(spec.id); }, (deps && deps.wait != null) ? deps.wait : WAIT_MS);
    pending.set(spec.id, { timer, make });
  }

  /** Write every backup that is waiting, now. */
  async function flush() {
    for (const [id, job] of [...pending]) { clearTimeout(job.timer); await write(id); }
  }

  /** Open the folder the backups are in. */
  async function reveal() {
    const HC = native();
    if (!HC) return;
    try { await HC.reveal(); }
    catch (e) { status.error = String((e && e.message) || e).slice(0, 140); draw(); }
  }

  /** Show the Export menu's item, in the desktop app only, and keep it current. */
  function attach(item) {
    host = item || null;
    if (host) host.hidden = !native();
    if (host && host.addEventListener) host.addEventListener('click', () => { reveal(); });
    draw();
  }

  /** For checks: a stand-in for the desktop, a clock and the wait. */
  function use(d) { deps = d || null; }

  // Closing the app inside the wait still writes what was waiting, where the page is given time to.
  if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('pagehide', () => { flush(); });

  window.HCSystemsAutoBackup = { WAIT_MS, dayOf, folderOf, soon, flush, reveal, attach, status, use };
})();
