// ==============================================================
// Settings — HashGentic in your own Chrome
//
// The Browser part of Settings → HashGentic: adding the HashCortX extension to
// Chrome, connecting Chrome to this app, and the list of sites HashGentic may
// use, each with its three switches. The list starts empty. Typing and
// pressing are still asked about each time; a switch says only that the
// question may be put on that site.
//
// Everything here goes through HC.browser (platform/tauri/browser.js); the
// list is checked again in Rust before it is kept. Built with DOM nodes and
// text, never markup, so a site name is shown as text.
//
// Loaded with the other settings panes, after the panel is in the page.
// Published as window.HCBrowserPane. Checked by scripts/checks/browser-pane.mjs.
// ==============================================================
(function () {
  'use strict';

  const host = document.getElementById('cdrBrowser');
  const B = () => window.HC?.browser;
  let sites = [];
  let busy = false;

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const button = (text, onClick, extra = '') => {
    const b = el('button', `ghost set-btn${extra ? ' ' + extra : ''}`, text);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  };

  /** What the line under the buttons says about Chrome now. */
  function stateText(s) {
    if (!s) return 'Chrome can be linked from the HashCortX app only.';
    if (!s.chrome) return 'Chrome was not found for this account. Open Chrome once, then come back.';
    if (!s.connected) return 'Not connected. Press Connect Chrome.';
    if (!s.linked) return 'Connected. Waiting for the extension: open Chrome with the HashCortX extension added.';
    return 'Linked. HashGentic can use Chrome on the sites below.';
  }

  async function storeSites(next) {
    if (busy || !B()) return;
    busy = true;
    try {
      sites = await B().saveSites(next);
    } catch (e) {
      setNote(String(e?.message || e));
    } finally {
      busy = false;
    }
    draw(last);
  }

  let last = null;
  let note = '';
  const setNote = (text) => { note = text; };

  function siteRow(site, i) {
    const row = el('div', 'browser-site');
    row.append(el('span', 'browser-site-host', site.host));
    const can = el('span', 'browser-site-can');
    for (const [key, word, help] of [['read', 'Read', 'Read its pages'], ['type', 'Type', 'Type into its boxes, asking you each time'], ['press', 'Press', 'Press its buttons and links, asking you each time']]) {
      const label = el('label', 'browser-switch');
      label.title = help;
      const box = el('input', 'check-box');
      box.type = 'checkbox';
      box.checked = site[key] === true;
      box.disabled = key !== 'read' && !site.read;
      box.setAttribute('aria-label', `${help} on ${site.host}`);
      box.addEventListener('change', () => storeSites(sites.map((s, j) => (j === i ? { ...s, [key]: box.checked } : s))));
      label.append(box, el('span', null, word));
      can.append(label);
    }
    row.append(can, button('Remove', () => storeSites(sites.filter((_, j) => j !== i)), 'set-btn-danger'));
    return row;
  }

  function draw(s) {
    if (!host) return;
    last = s;
    host.replaceChildren();
    host.append(el('div', 'field-note', 'Let HashGentic use your own Chrome on sites you list. It reads their pages; before it types into a box or presses a button it asks you, each time. A page asking you to sign in, or to prove you are a person, stops it and hands the tab back to you.'));

    const steps = el('div', 'host-row');
    steps.append(
      button('Show the extension folder', async () => {
        try { await B().showExtension(); setNote('In Chrome, open the Extensions page, switch on Developer mode, and drag this folder onto the page.'); }
        catch (e) { setNote(String(e?.message || e)); }
        draw(last);
      }),
      s?.connected
        ? button('Disconnect Chrome', async () => { try { await B().disconnect(); note = ''; } catch (e) { setNote(String(e?.message || e)); } refresh(); }, 'set-btn-danger')
        : button('Connect Chrome', async () => { try { await B().connect(); note = ''; } catch (e) { setNote(String(e?.message || e)); } refresh(); }),
    );
    host.append(steps);
    host.append(el('div', 'field-note browser-state', stateText(s)));
    if (note) host.append(el('div', 'field-note browser-note', note));

    host.append(el('div', 'browser-sites-title', 'Sites HashGentic may use'));
    if (!sites.length) host.append(el('div', 'field-note', 'None yet. Add a site, such as shop.example, or a development server with its port, such as dev.example:5173.'));
    sites.forEach((site, i) => host.append(siteRow(site, i)));

    const add = el('form', 'host-row browser-add');
    const input = el('input', 'control');
    input.placeholder = 'Add a site, such as shop.example';
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.setAttribute('aria-label', 'Site address');
    add.append(input, button('Add', () => add.requestSubmit()));
    add.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!input.value.trim() || !B()) return;
      try {
        const host = await B().checkSite(input.value);
        if (sites.some((x) => x.host === host)) { setNote(`${host} is on the list already.`); draw(last); return; }
        note = '';
        await storeSites([...sites, { host, read: true, type: false, press: false }]);
      } catch (err) {
        setNote(String(err?.message || err));
        draw(last);
      }
    });
    host.append(add);
  }

  /** Reads Chrome's state and the list again, and redraws. */
  async function refresh() {
    let s = null;
    try { s = B() ? await B().status() : null; } catch { s = null; }
    if (s && Array.isArray(s.sites)) sites = s.sites;
    draw(s);
  }

  draw(null);
  window.HCBrowserPane = { refresh, stateText };
})();
