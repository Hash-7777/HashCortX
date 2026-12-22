// ==============================================================
// platform/tauri/browser.js — HashGentic's link to the person's own Chrome
//
// The commands in src-tauri/src/commands/browser, by name. Settings uses the
// first six to connect Chrome and keep the site list; HashGentic's browser
// tool uses the last three for its steps and to stop or end them. Every step
// is checked against the person's list in Rust before it reaches Chrome.
//
// Published as HC.browser.
// ==============================================================

(function () {
  'use strict';
  if (!window.HC) window.HC = {};
  /** Chrome is linked from the desktop app only; anywhere else every call says so. */
  const app = () => {
    if (!(HC.isTauri && HC.invoke)) throw new Error('Chrome can be linked from the HashCortX app only.');
    return HC;
  };
  const wrap = (fn) => (...a) => { try { return fn(...a); } catch (e) { return Promise.reject(e); } };

  HC.browser = {
    status: wrap(() => app().invoke('browser_status')),
    connect: wrap(() => app().invoke('browser_connect')),
    disconnect: wrap(() => app().invoke('browser_disconnect')),
    showExtension: wrap(() => app().invoke('browser_extension_show')),
    saveSites: wrap((sites) => app().invoke('browser_sites_save', { sites })),
    checkSite: wrap((site) => app().invoke('browser_site_check', { site })),
    act: wrap((run, step) => app().invoke('browser_act', { run, step })),
    stop: wrap((run) => app().invoke('browser_stop', { run })),
    end: wrap((run) => app().invoke('browser_end', { run })),
  };
})();
