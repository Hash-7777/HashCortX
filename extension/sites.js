// ==============================================================
// HashCortX extension: the person's site list, read the way the app reads it
//
// The same rule as the app's (src-tauri/src/commands/browser/sites.rs): a
// site is a host, with a port when it needs one; it covers that host and the
// hosts under it; a site without a port covers the usual ports only. Typing
// and pressing each need their own switch, and reading too.
//
// The app checks every step before it is sent; the extension checks again
// before it acts, against the list the app last gave it.
// Loaded by the background script and put into pages with page.js.
// ==============================================================

(() => {
  'use strict';
  if (globalThis.__hashcortxSites) return;

  /** The host of a page address, with its port when it is not the usual one; '' when it is not a plain web page. */
  function hostOf(url) {
    let u;
    try { u = new URL(url); } catch { return ''; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    if (u.username || u.password || u.hostname.startsWith('[')) return '';
    const host = u.hostname.replace(/\.$/, '').toLowerCase();
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(host)) return '';
    return u.port ? `${host}:${u.port}` : host;
  }

  /** The site on the list that covers `host`, the one that names it most closely, or null. */
  function siteFor(host, sites) {
    const [h, port = ''] = host.split(':');
    return (sites || []).filter((s) => {
      const [sh, sport = ''] = String(s.host || '').split(':');
      return sport === port && sh && (h === sh || h.endsWith(`.${sh}`));
    }).sort((a, b) => b.host.length - a.host.length)[0] || null;
  }

  /** Whether the list lets HashGentic `need` ("read", "type" or "press") on the page at `url`. */
  function allows(url, need, sites) {
    const site = siteFor(hostOf(url), sites);
    if (!site || !site.read) return false;
    return need === 'read' || site[need] === true;
  }

  /** What Chrome needs granted to put the reader into a site's pages: every port of the host and of the hosts under it. */
  function originsFor(site) {
    const host = String(site.host || '').split(':')[0];
    return [`https://${host}/*`, `http://${host}/*`, `https://*.${host}/*`, `http://*.${host}/*`];
  }

  globalThis.__hashcortxSites = { hostOf, siteFor, allows, originsFor };
})();
