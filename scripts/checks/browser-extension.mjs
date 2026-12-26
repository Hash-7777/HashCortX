// ==============================================================
// The HashCortX extension for Chrome — checks
//
// Holds what the extension may ask Chrome for, that it runs only its own
// code and reaches nothing but the app on this computer, its reading of the
// person's site list (extension/sites.js, the same rule as the app's), and
// the page reader's two refusals: boxes it never types into, and pages that
// stop the work (a sign-in, a check that a person is there).
//
// The extension driving a real Chrome is not run here: CI has no Chrome
// with a person to grant a site. Those runs are made by hand against
// invented local pages.
//
// Run with: npm run check:browser-extension
// ==============================================================
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const ext = (...p) => readFileSync(join(root, 'extension', ...p), 'utf8');

let pass = 0, fail = 0;
function ok(label, cond, detail = '') {
  if (cond === true) { pass++; console.log(`  ok    ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`); }
}
const json = (x) => JSON.stringify(x);

console.log('\nWhat the extension asks Chrome for:');
const m = JSON.parse(ext('manifest.json'));
ok('Manifest V3', m.manifest_version === 3);
ok('four permissions and no more: the link to the app, putting the reader into a page, the tab group, and a timer to look for the app again', json([...m.permissions].sort()) === json(['alarms', 'nativeMessaging', 'scripting', 'tabGroups']), json(m.permissions));
ok('no site is granted at install: each is asked for, one at a time, from the popup', m.host_permissions === undefined && json(m.optional_host_permissions) === json(['https://*/*', 'http://*/*']));
ok('nothing runs on pages by itself, and no page or other extension can message it', m.content_scripts === undefined && m.externally_connectable === undefined && m.web_accessible_resources === undefined);
const csp = m.content_security_policy?.extension_pages || '';
ok("its pages run only the extension's own scripts", /script-src 'self'(;|$)/.test(csp) && /object-src 'none'/.test(csp) && !/unsafe|http/.test(csp), csp);
ok('the background is the module background.js', m.background?.service_worker === 'background.js' && m.background?.type === 'module');
const id = [...createHash('sha256').update(Buffer.from(m.key || '', 'base64')).digest('hex').slice(0, 32)].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
ok('the public key fixes the id the app lets start its helper', id === 'ecagldkhndpmohbciblledbjpabehfbi', id);

console.log('\nIt runs only its own code and reaches only the app:');
const scripts = readdirSync(join(root, 'extension')).filter((f) => f.endsWith('.js'));
const code = Object.fromEntries(scripts.map((f) => [f, ext(f)]));
for (const [f, text] of Object.entries(code)) {
  ok(`${f}: no network request, no code made from text`, !/\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|\beval\s*\(|new Function\s*\(|importScripts/.test(text));
}
ok('it talks to one native helper, by name', /const HOST = 'com\.hashcortx\.browser';/.test(code['background.js']) && (code['background.js'].match(/connectNative\(/g) || []).length === 1);
ok('it reads no cookies, site storage or history', !/chrome\.(cookies|history|storage|webRequest|downloads)/.test(Object.values(code).join('\n')));
ok("Stop from a page counts only from a tab HashGentic opened", /if \(sender\.tab && !\[\.\.\.tabs\.values\(\)\]\.includes\(sender\.tab\.id\)\) return false;/.test(code['background.js']));
ok('Stop on the page answers only a real press', /if \(e\.isTrusted\) onStop\(\)/.test(code['page.js']) && /attachShadow\(\{ mode: 'closed' \}\)/.test(code['page.js']));
ok('every step that acts on a page checks the site and its switch first', ['read', 'type', 'press'].every((need) => new RegExp(`await check\\([^)]*'${need}'\\)`).test(code['background.js'])));

console.log('\nThe site list, read as the app reads it:');
const sb = { console, URL };
sb.globalThis = sb;
vm.createContext(sb);
vm.runInContext(code['sites.js'], sb, { filename: 'sites.js' });
const S = sb.__hashcortxSites;
ok('a page gives its host, with a port only when it is not the usual one', S.hostOf('https://www.shop.example/a') === 'www.shop.example' && S.hostOf('https://shop.example:443/') === 'shop.example' && S.hostOf('http://dev.example:5173/x') === 'dev.example:5173');
ok('anything but a plain web page gives no host', ['file:///etc/hosts', 'chrome://settings', 'javascript:void 0', 'https://user@shop.example/', 'https://[::1]/'].every((u) => S.hostOf(u) === ''));
const list = [{ host: 'shop.example', read: true, type: false, press: true }, { host: 'dev.example:5173', read: true, type: true, press: true }, { host: 'docs.example', read: false, type: true, press: true }];
ok('a site covers itself and the hosts under it, and only its own port', S.siteFor('www.shop.example', list)?.host === 'shop.example' && !S.siteFor('myshop.example', list) && !S.siteFor('shop.example:8080', list) && !S.siteFor('dev.example:3000', list));
ok('each switch holds, and typing or pressing needs reading on too', S.allows('https://shop.example/', 'read', list) && !S.allows('https://shop.example/', 'type', list) && S.allows('https://shop.example/', 'press', list) && !S.allows('https://docs.example/', 'type', list) && !S.allows('https://other.example/', 'read', list));
ok('what Chrome is asked for covers the site and the hosts under it', json(S.originsFor({ host: 'dev.example:5173' })) === json(['https://dev.example/*', 'http://dev.example/*', 'https://*.dev.example/*', 'http://*.dev.example/*']));
const pop = code['popup.js'].match(/function originsFor\(site\) \{[\s\S]*?\n\}/)?.[0] || '';
const ps = { console }; vm.createContext(ps); vm.runInContext(`${pop}; this.o = originsFor;`, ps);
ok('the popup asks Chrome for exactly what the background checks', json(ps.o({ host: 'shop.example' })) === json(S.originsFor({ host: 'shop.example' })));

{
  const wide = { host: 'shop.example', read: true, type: true, press: true }, own = { host: 'admin.shop.example', read: true, type: false, press: false };
  ok("a site's own switches count over those of the site it is under, in either order", [[wide, own], [own, wide]].every((l) => S.allows('https://admin.shop.example/', 'read', l) && !S.allows('https://admin.shop.example/', 'press', l) && !S.allows('https://x.admin.shop.example/', 'type', l) && S.allows('https://www.shop.example/', 'press', l)));
}

console.log('\nThe page reader never types into a secret box, and stops where a person must act:');
class El { constructor(p) { Object.assign(this, { name: '', id: '', placeholder: '', labels: [], attrs: {} }, p); } getAttribute(k) { return this.attrs[k] ?? null; } }
class HTMLInputElement extends El {}
class HTMLTextAreaElement extends El {}
const pb = { console, HTMLInputElement, HTMLTextAreaElement, Element: El, location: { href: '' }, innerHeight: 800, innerWidth: 1200 };
pb.globalThis = pb;
let page = { inputs: [], frames: [], text: '' };
pb.document = {
  getElementById: () => null,
  querySelectorAll: (sel) => (sel.includes('password') ? page.inputs : sel === 'iframe' ? page.frames : []),
  get body() { return { innerText: page.text }; },
};
pb.getComputedStyle = () => ({ visibility: 'visible', display: 'block', opacity: '1' });
vm.createContext(pb);
vm.runInContext(code['page.js'], pb, { filename: 'page.js' });
const P = pb.__hashcortxPage;
const input = (p) => new HTMLInputElement({ type: 'text', ...p });
ok('a password box', P.secretBox(input({ type: 'password' })) === true);
ok('a box the page marks for a card number, a security code or a one-time code', ['cc-number', 'cc-csc', 'one-time-code', 'current-password'].every((a) => P.secretBox(input({ attrs: { autocomplete: a } }))));
ok('a box named or labelled for a card, a code or a password', ['cardnumber', 'cvv', 'otp', 'user_password', 'iban'].every((n) => P.secretBox(input({ name: n }))) && P.secretBox(input({ attrs: { 'aria-label': 'Card number' } })));
ok('a file chooser', P.secretBox(input({ type: 'file' })) === true);
ok('...and not an ordinary box', [input({ name: 'q', attrs: { 'aria-label': 'Search orders' } }), input({ name: 'note' }), new HTMLTextAreaElement({ name: 'message' })].every((e) => P.secretBox(e) === false));
const shown = { getBoundingClientRect: () => ({ width: 200, height: 30, top: 10, bottom: 40, left: 0, right: 200 }) };
Object.setPrototypeOf(shown, El.prototype);
page = { inputs: [shown], frames: [], text: 'Sign in' };
ok('a page showing a password box is a sign-in: the work stops', P.stopReason() === 'sign-in');
page = { inputs: [], frames: [], text: 'Please verify you are human to continue.' };
ok('a page asking to prove a person is there: the work stops', P.stopReason() === 'check');
page = { inputs: [], frames: [Object.assign(Object.create(El.prototype), shown, { src: 'https://www.recaptcha.net/recaptcha/api2/anchor' })], text: 'Orders' };
ok('...and so does one showing a check in a frame', P.stopReason() === 'check');
page = { inputs: [], frames: [], text: 'Orders for May. Search orders.' };
ok('an ordinary page does not stop the work', P.stopReason() === '');

console.log('\nA listed site can send a tab on to one that is not listed, and that page is not read:');
{
  // The background as it is, with a stand-in for Chrome and for the app: `goesTo` is where a page ends up.
  const drive = async (steps, goesTo, allowed = () => true) => {
    const tabs = new Map(), got = [], read = []; let hear = null, next = 0;
    const on = { addListener() {}, removeListener() {} };
    const say = (m, more) => setTimeout(() => hear({ req: m.req, ok: true, ...more }), 0);
    const chrome = {
      runtime: { id: 'x', onMessage: on, onStartup: on, onInstalled: on, sendMessage() {}, connectNative: () => ({
        onMessage: { addListener: (f) => { hear = f; } }, onDisconnect: on, disconnect() {},
        postMessage(m) {
          if (m.type === 'hello') say(m, { sites: [{ host: 'shop.example', read: true, type: true, press: true }] });
          if (m.type === 'poll' && steps.length) say(m, { step: { id: ++next, do: steps.shift() } });
          if (m.type === 'result') { got.push(m.result); say(m, {}); }
        } }) },
      alarms: { create() {}, onAlarm: on },
      tabs: { onRemoved: on, onUpdated: on, group: async () => 1,
        create: async ({ url }) => { const t = { id: tabs.size + 10, url: goesTo(url), status: 'complete' }; tabs.set(t.id, t); return { ...t, url }; },
        update: async (id, { url }) => { if (url) tabs.get(id).url = goesTo(url); }, get: async (id) => ({ ...tabs.get(id) }) },
      tabGroups: { update: async () => {} }, permissions: { contains: async (o) => allowed(o) },
      scripting: { executeScript: async ({ target, func }) => {
        const t = tabs.get(target.tabId); if (func) read.push(t.url);
        if (/\.type\(/.test(String(func))) { t.url = goesTo('typed:' + t.url); return [{ result: { ok: true } }]; }
        return [{ result: { ok: true, text: `words of ${t.url}` } }];
      } },
    };
    // Its pauses are made short. Its wait for the app's answer is not: on a busy computer the stand-in's answer came after 5 ms, and was dropped.
    const box = { console, URL, chrome, setTimeout: (f, ms) => setTimeout(f, /did not answer/.test(String(f)) ? ms : Math.min(ms, 5)), clearTimeout, Date: { now: () => 1e12 } };
    box.globalThis = box; vm.createContext(box); vm.runInContext(code['sites.js'], box);
    vm.runInContext(code['background.js'].replace(/^import .*$/m, ''), box);
    const want = steps.length; for (let i = 0; i < 400 && got.length < want; i++) await new Promise((r) => setTimeout(r, 5));
    return { got, read };
  };
  const stays = await drive([{ action: 'open', url: 'https://shop.example/a' }, { action: 'read', tab: 1 }], (u) => u);
  ok('a page that stays on its site is read', stays.got.length === 2 && stays.got.every((r) => r.ok && r.text === 'words of https://shop.example/a'), json(stays.got));
  const away = (u) => 'https://other.example/';
  const opened = await drive([{ action: 'open', url: 'https://shop.example/a' }, { action: 'read', tab: 1 }], away);
  ok('opened and sent on: nothing is run in that page, though Chrome would let it', opened.read.length === 0 && opened.got.every((r) => r.ok === false && r.text === undefined) && /not on the list/.test(opened.got[0].error), json(opened));
  const went = await drive([{ action: 'open', url: 'https://shop.example/a' }, { action: 'go', tab: 1, url: 'https://shop.example/b' }], (u) => (/\/b$/.test(u) ? away() : u));
  ok('the same for a tab taken to another page', went.got[0].ok === true && went.got[1].ok === false && !went.read.some((u) => /other/.test(u)), json(went));
  const typed = await drive([{ action: 'open', url: 'https://shop.example/a' }, { action: 'type', tab: 1, control: 1, text: 'x' }], (u) => (u.startsWith('typed:') ? away() : u));
  ok('and for a page that moves on when it is typed into', typed.got[1].typed === true && typed.got[1].text === undefined && !typed.read.some((u) => /other/.test(u)), json(typed));
  ok('nor is one Chrome has not let the extension into', (await drive([{ action: 'open', url: 'https://shop.example/a' }], (u) => u, () => false)).read.length === 0);
}

console.log('\nWhere it is wired:');
ok('it is part of npm run check', /npm run check:browser-extension\b/.test(readFileSync(join(root, 'package.json'), 'utf8')));
ok('the emoji check reads the extension too', /const ROOTS = \[[^\]]*'extension'/.test(readFileSync(join(here, 'no-emoji.mjs'), 'utf8')));

console.log(`\n${pass} passed, ${fail} failed  (extension/)`);
process.exit(fail ? 1 : 0);
