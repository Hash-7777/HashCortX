// ==============================================================
// HashCortX extension: the small window from Chrome's toolbar
//
// Says whether the HashCortX app is linked, what HashGentic is doing, and
// offers Stop. Lists the sites the person allowed in HashCortX, with what
// HashGentic may do on each, and lets Chrome be asked, once per site, to let
// the extension read that site's pages: Chrome only asks after a press, which
// is why that press is here and not in the app.
// ==============================================================

'use strict';

const $ = (id) => document.getElementById(id);

function originsFor(site) {
  const host = String(site.host || '').split(':')[0];
  return [`https://${host}/*`, `http://${host}/*`, `https://*.${host}/*`, `http://*.${host}/*`];
}

function can(site) {
  const words = [];
  if (site.read) words.push('read');
  if (site.read && site.type) words.push('type');
  if (site.read && site.press) words.push('press');
  return words.length ? words.join(', ') : 'nothing';
}

async function sitesList(sites) {
  const list = $('sites');
  list.replaceChildren();
  for (const site of sites) {
    const li = document.createElement('li');
    const host = document.createElement('span');
    host.className = 'host';
    host.textContent = site.host;
    host.title = `HashGentic may ${can(site)} here. Typing and pressing are asked about each time.`;
    li.append(host);
    const has = await chrome.permissions.contains({ origins: originsFor(site) });
    if (has) {
      const given = document.createElement('span');
      given.className = 'given';
      given.textContent = 'Allowed';
      li.append(given);
    } else if (site.read) {
      const allow = document.createElement('button');
      allow.className = 'btn allow';
      allow.type = 'button';
      allow.textContent = 'Allow';
      allow.addEventListener('click', async () => {
        await chrome.permissions.request({ origins: originsFor(site) }).catch(() => false);
        show();
      });
      li.append(allow);
    } else {
      const off = document.createElement('span');
      off.className = 'can';
      off.textContent = 'Reading is off';
      li.append(off);
    }
    list.append(li);
  }
  $('sitesBox').hidden = sites.length === 0;
}

async function show() {
  const s = await chrome.runtime.sendMessage({ type: 'state' }).catch(() => null);
  const state = $('state');
  state.className = 'state';
  if (!s || !s.linked) {
    state.textContent = 'Not linked';
    $('work').hidden = true;
    $('help').hidden = false;
    $('helpText').textContent = 'Open HashCortX. If it is open, go to Settings, HashGentic, Browser, and press Connect Chrome; then close this window and open it again.';
    $('sitesBox').hidden = true;
    return;
  }
  state.className = 'state on';
  state.textContent = s.count ? `Step ${s.count}` : 'Linked';
  $('work').hidden = !s.count;
  $('doing').textContent = s.text || 'Working';
  $('help').hidden = s.sites.length > 0;
  $('helpText').textContent = 'No sites yet. Add the sites HashGentic may use in HashCortX, in Settings, HashGentic, under Browser.';
  await sitesList(s.sites || []);
}

$('stop').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'stop' }).catch(() => null);
  show();
});

show();
