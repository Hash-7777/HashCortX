// ==============================================================
// HashCortX extension: HashGentic's hands in the person's own Chrome
//
// A lasting link to the HashCortX app on this computer (Chrome's native
// messaging; no network) waits for one step at a time, carries it out in
// HashGentic's own tabs, and answers:
//
//   tabs          HashGentic's tabs, numbered 1 to 4
//   open, go      a page on a listed site, in a new tab or in tab n
//   read          the text from where the screen is, and its controls, numbered
//   scroll        one screen down or up, then read
//   type, press   control n of the last reading, after the person said yes
//   close         one of HashGentic's tabs
//   show          a tab brought to the front, for the person to look at
//
// Held here, and again in the app: only sites on the person's list, typing
// and pressing only where their switch is on, a short pause between pages,
// a sign-in or a check that a person is there stops the step and is never
// got round, and every tab HashGentic works in is in a tab group named
// HashGentic and carries the frame, the card with Stop and the cursor.
// HashGentic never touches a tab it did not open.
// ==============================================================

import './sites.js';

const S = globalThis.__hashcortxSites;
const HOST = 'com.hashcortx.browser';
const MAX_TABS = 4;
const PACE = 1500;
const LOAD_WAIT = 20_000;

let port = null;
let req = 0;
const answers = new Map();
const tabs = new Map();   // HashGentic's number -> Chrome's tab id
let groupId = null;
let sites = [];
let lastPage = 0;
let count = 0;
let lastText = '';
let linked = false;
let offline = false;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// ── The link to the app ─────────────────────────────────────────────────

/** One message to the app; resolves to its answer. */
function call(message, wait = 40_000) {
  if (!port) return Promise.resolve({ ok: false, offline: true });
  const n = ++req;
  return new Promise((resolve) => {
    const timer = setTimeout(() => { answers.delete(n); resolve({ ok: false, error: 'HashCortX did not answer.' }); }, wait);
    answers.set(n, (a) => { clearTimeout(timer); resolve(a); });
    try { port.postMessage({ ...message, req: n }); } catch { answers.delete(n); clearTimeout(timer); resolve({ ok: false, offline: true }); }
  });
}

function unlink() {
  const open = port;
  port = null;
  linked = false;
  for (const done of answers.values()) done({ ok: false, offline: true });
  answers.clear();
  try { open?.disconnect(); } catch { /* already closed */ }
  finish();
  // HashCortX is closed, or not connected yet: look again in a minute.
  chrome.alarms.create('link', { delayInMinutes: 1 });
}

/** Opens the lasting link and waits for HashGentic's steps until the app goes away. */
function link() {
  if (port) return;
  try { port = chrome.runtime.connectNative(HOST); } catch { port = null; offline = true; unlink(); return; }
  port.onMessage.addListener((a) => {
    const done = answers.get(a?.req);
    if (done) { answers.delete(a.req); done(a); }
  });
  port.onDisconnect.addListener(() => { void chrome.runtime.lastError; if (port) { offline = true; unlink(); } });
  work();
}

async function work() {
  const mine = port;
  const hello = await call({ type: 'hello' });
  if (!hello.ok) { offline = Boolean(hello.offline); if (port === mine) unlink(); return; }
  linked = true;
  offline = false;
  sites = Array.isArray(hello.sites) ? hello.sites : [];
  while (port && port === mine) {
    const next = await call({ type: 'poll' }, 35_000);
    if (next.offline) { offline = true; unlink(); return; }
    if (!next.ok) { await sleep(3000); continue; }
    if (Array.isArray(next.sites)) sites = next.sites;
    if (next.end) { finish(); continue; }
    if (!next.step) continue;
    let result;
    try { result = await run(next.step.do || {}); } catch (e) { result = { ok: false, error: String(e?.message ?? e).slice(0, 300) }; }
    await call({ type: 'result', id: next.step.id, result });
  }
}

chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'link') link(); });
chrome.runtime.onStartup.addListener(link);
chrome.runtime.onInstalled.addListener(link);
link();

// ── HashGentic's tabs ────────────────────────────────────────────────────

chrome.tabs.onRemoved.addListener((id) => {
  for (const [n, t] of tabs) if (t === id) tabs.delete(n);
});

function freeNumber() {
  for (let n = 1; n <= MAX_TABS; n++) if (!tabs.has(n)) return n;
  return 0;
}

async function tabOf(n) {
  const id = tabs.get(Number(n));
  if (!id) throw Error(`There is no HashGentic tab ${n}. Use tabs to see them, or open a page.`);
  try { return await chrome.tabs.get(id); } catch { tabs.delete(Number(n)); throw Error(`Tab ${n} was closed.`); }
}

/** Chrome has let the extension into this site, so its pages can be read. */
async function granted(url) {
  const site = S.siteFor(S.hostOf(url), sites);
  if (!site) return false;
  return chrome.permissions.contains({ origins: S.originsFor(site) });
}

async function check(url, need) {
  if (!S.allows(url, need, sites)) {
    const host = S.hostOf(url);
    if (!host) throw Error('Only plain http and https web pages are used.');
    throw Error(need === 'read' ? `${host} is not on the list of sites HashGentic may use.` : `HashGentic may not ${need} on ${host}: that switch is off in HashCortX.`);
  }
  if (!(await granted(url))) throw Error(`Chrome has not let the HashCortX extension into ${S.hostOf(url)} yet. The person opens the extension in Chrome and presses Allow beside it.`);
}

/** Waits for the tab's page to finish loading, or for LOAD_WAIT. */
function loaded(id) {
  return new Promise((resolve) => {
    let done = false;
    const end = () => { if (!done) { done = true; chrome.tabs.onUpdated.removeListener(on); clearTimeout(timer); resolve(); } };
    const on = (tid, info) => { if (tid === id && info.status === 'complete') end(); };
    const timer = setTimeout(end, LOAD_WAIT);
    chrome.tabs.onUpdated.addListener(on);
    chrome.tabs.get(id).then((t) => { if (t.status === 'complete') end(); }).catch(end);
  });
}

async function pace() {
  const wait = lastPage + PACE - Date.now();
  if (wait > 0) await sleep(wait);
  lastPage = Date.now();
}

async function intoGroup(id) {
  try {
    if (groupId != null) {
      await chrome.tabs.group({ groupId, tabIds: [id] });
    } else {
      groupId = await chrome.tabs.group({ tabIds: [id] });
      await chrome.tabGroups.update(groupId, { title: 'HashGentic', color: 'green' });
    }
  } catch {
    groupId = await chrome.tabs.group({ tabIds: [id] });
    await chrome.tabGroups.update(groupId, { title: 'HashGentic', color: 'green' });
  }
}

/** Runs `fn` with `args` inside the tab's page, after the reader is put there. */
async function inPage(tab, fn, args = []) {
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['sites.js', 'page.js'] });
  const [first] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: fn, args });
  return first?.result;
}

const describe = {
  open: (s) => `Opening ${S.hostOf(s.url)}`,
  go: (s) => `Opening ${S.hostOf(s.url)}`,
  read: () => 'Reading the page',
  scroll: (s) => `Scrolling ${s.way}`,
  type: (s) => `Typing "${String(s.text).slice(0, 60)}" into box ${s.control}`,
  press: (s) => `Pressing control ${s.control}`,
};

/** The frame, the card and the cursor on the tab, with what HashGentic is doing. */
async function mark(tab, text) {
  lastText = text;
  await inPage(tab, (step) => globalThis.__hashcortxPage.show(step, () => chrome.runtime.sendMessage({ type: 'stop' })), [{ count, text }]);
}

/** HashGentic's work is over: the frames and cards leave its tabs; the tabs stay. */
async function finish() {
  count = 0;
  lastText = '';
  for (const id of tabs.values()) {
    chrome.scripting.executeScript({ target: { tabId: id }, func: () => globalThis.__hashcortxPage?.hide() }).catch(() => {});
  }
}

const reading = (tab) => inPage(tab, () => globalThis.__hashcortxPage.read());

const MOVED = 'The page moved to a site that is not on the list, so it was not read.';
/** Whether the page a tab is on now may be read: a listed site can send it on to another. */
const mayRead = async (tab) => S.allows(tab.url || '', 'read', sites) && granted(tab.url || '');

/** The page a tab came to, read when it may be. */
async function landed(n, step) {
  const tab = await tabOf(n);
  if (!(await mayRead(tab))) return { ok: false, tab: Number(n), url: tab.url, error: MOVED };
  return withTab(tab, n, step, () => reading(tab));
}

async function withTab(tab, n, step, act) {
  count += 1;
  await mark(tab, describe[step.action]?.(step) || 'Working');
  const out = await act();
  const now = await chrome.tabs.get(tab.id);
  return { tab: n, url: now.url, ...out };
}

async function run(step) {
  switch (step.action) {
    case 'tabs': {
      const list = [];
      for (const [n] of [...tabs].sort((a, b) => a[0] - b[0])) {
        try { const t = await tabOf(n); list.push({ tab: n, url: t.url || '', title: t.title || '' }); } catch { /* closed */ }
      }
      return { ok: true, tabs: list };
    }
    case 'open': {
      await check(step.url, 'read');
      const n = freeNumber();
      if (!n) throw Error(`HashGentic keeps at most ${MAX_TABS} tabs. Close one first.`);
      await pace();
      const tab = await chrome.tabs.create({ url: step.url, active: true });
      tabs.set(n, tab.id);
      await intoGroup(tab.id);
      await loaded(tab.id);
      return landed(n, step);
    }
    case 'go': {
      await check(step.url, 'read');
      const tab = await tabOf(step.tab);
      await pace();
      await chrome.tabs.update(tab.id, { url: step.url });
      await sleep(300);
      await loaded(tab.id);
      return landed(step.tab, step);
    }
    case 'read':
    case 'scroll': {
      const tab = await tabOf(step.tab);
      await check(tab.url || '', 'read');
      return withTab(tab, step.tab, step, () => (step.action === 'read' ? reading(tab) : inPage(tab, (way) => globalThis.__hashcortxPage.scroll(way), [step.way])));
    }
    case 'type': {
      const tab = await tabOf(step.tab);
      await check(tab.url || '', 'type');
      return withTab(tab, step.tab, step, async () => {
        const did = await inPage(tab, (n, text) => globalThis.__hashcortxPage.type(n, text).catch((e) => ({ ok: false, error: String(e.message || e) })), [step.control, step.text]);
        if (!did?.ok) return did;
        const now = await chrome.tabs.get(tab.id);
        return (await mayRead(now)) ? { ...(await reading(now)), typed: true } : { ok: true, typed: true, error: MOVED };
      });
    }
    case 'press': {
      const tab = await tabOf(step.tab);
      await check(tab.url || '', 'press');
      const before = tab.url;
      return withTab(tab, step.tab, step, async () => {
        const did = await inPage(tab, (n, list) => globalThis.__hashcortxPage.press(n, list).catch((e) => ({ ok: false, error: String(e.message || e) })), [step.control, sites]);
        if (!did?.ok) return did;
        await sleep(600);
        await loaded(tab.id);
        const now = await chrome.tabs.get(tab.id);
        if (!(await mayRead(now))) return { ok: true, pressed: true, error: MOVED };
        if (now.url !== before) await mark(now, 'Reading the new page');
        return { ...(await reading(now)), pressed: true };
      });
    }
    case 'show': {
      const tab = await tabOf(step.tab);
      await chrome.tabs.update(tab.id, { active: true });
      await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
      return { ok: true, tab: Number(step.tab) };
    }
    case 'close': {
      const tab = await tabOf(step.tab);
      tabs.delete(Number(step.tab));
      await chrome.tabs.remove(tab.id);
      return { ok: true, tab: Number(step.tab), closed: true };
    }
    default:
      throw Error('Unknown step.');
  }
}

// ── The popup, and Stop pressed on a page ───────────────────────────────

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  // Only the extension's own pages and the reader it put into HashGentic's tabs.
  if (sender.id !== chrome.runtime.id) return false;
  if (m?.type === 'stop') {
    if (sender.tab && ![...tabs.values()].includes(sender.tab.id)) return false;
    call({ type: 'stop' }).finally(() => finish());
    reply({ ok: true });
    return false;
  }
  if (m?.type === 'state') {
    if (!port) link();
    reply({ linked, offline, sites, count, text: lastText, tabs: tabs.size });
    return false;
  }
  return false;
});
