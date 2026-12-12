// ==============================================================
// The warning a person sees when the ERP could not keep a change
//
// A save that fails has to be seen at the moment it fails, by the person
// working, while what they typed is still on screen — not found the next
// morning as a missing day of sales. So a write the store could not keep
// (js/systems/store.js) puts a bar over the system saying so, in words, with
// the reason and one thing to do about it: save a backup file, which holds
// everything the app still has in memory. The bar goes away by itself once a
// later change is kept.
//
// Pure apart from the one element it is given. Published as
// window.HCSystemsSaveAlert. Checked by scripts/checks/systems-store.mjs.
// ==============================================================

(function () {
  'use strict';

  /** What the bar says for a reason the store gave. */
  function message(why) {
    // A full store is said plainly; any other reason is the browser's own words, tidied.
    const reason = /quota/i.test(String(why)) ? 'the storage is full' : String(why || '').replace(/\s+/g, ' ').trim().slice(0, 160).replace(/[.\s]+$/, '');
    return `Your last change could not be saved${reason ? ` (${reason})` : ''}. Save a backup file now so nothing is lost.`;
  }

  /**
   * Keep `host` showing the store's state: hidden while every change is kept,
   * the warning while one is not. `onBackup` is what the button does.
   */
  function watch({ store, host, onBackup }) {
    if (!store || !host) return () => {};
    const text = host.querySelector('[data-save-alert-text]');
    const button = host.querySelector('[data-save-alert-backup]');
    if (button && onBackup) button.addEventListener('click', () => onBackup());
    const show = (why) => {
      host.hidden = !why;
      if (why && text) text.textContent = message(why);
    };
    show('');
    return store.onError(show);
  }

  window.HCSystemsSaveAlert = { message, watch };
})();
