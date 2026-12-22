// ==============================================================
// HashGentic's browser tool — checks
//
// Loads the real src/platform/tauri/hashgentic.js and src/js/code/browser.js
// and holds: the tool as a model is offered it, that a run is offered it only
// with Chrome linked, a site listed, a model big enough and light mode off;
// that typing and pressing wait for the person's yes on a card in the
// conversation every time, and a no or Stop sends nothing to Chrome; that
// page text comes back as material, with hidden characters taken out; and
// where it is wired into a Coder run.
//
// Run with: npm run check:code-browser
// ==============================================================
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const src = (...p) => readFileSync(join(root, 'src', ...p), 'utf8');

let pass = 0, fail = 0;
function ok(label, cond, detail = '') {
  if (cond === true) { pass++; console.log(`  ok    ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`); }
}
const json = (x) => JSON.stringify(x);

// A small stand-in for the page: enough for a card to be built, read and pressed.
class Node {
  constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.listeners = {}; this.textContent = ''; this.className = ''; this.disabled = false; this.classList = { add: (c) => { this.className += ` ${c}`; } }; }
  append(...n) { this.children.push(...n); n.forEach((c) => { c.parent = this; }); }
  setAttribute(k, v) { this.attrs[k] = v; }
  addEventListener(e, f) { this.listeners[e] = f; }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this); }
  all() { return this.children.flatMap((c) => [c, ...c.all()]); }
  querySelectorAll(sel) { return this.all().filter((n) => n.tag === sel); }
  text() { return [this.textContent, ...this.children.map((c) => c.text())].join(' '); }
}
const doc = { createElement: (t) => new Node(t), body: new Node('body') };
const press = (card, word) => card.querySelectorAll('button').find((b) => b.textContent === word).listeners.click();

const sandbox = { window: {}, console, JSON, Object, Array, String, Number, Math, Promise, Error, Map, Set, URL, document: doc };
sandbox.HC = sandbox.window.HC = {};
sandbox.window.document = doc;
vm.createContext(sandbox);
vm.runInContext(src('js', 'model-profile.js'), sandbox, { filename: 'model-profile.js' });
vm.runInContext(src('platform', 'tauri', 'hashgentic.js'), sandbox, { filename: 'hashgentic.js' });
vm.runInContext(src('js', 'text-safety.js'), sandbox, { filename: 'text-safety.js' });
vm.runInContext(src('js', 'code', 'browser.js'), sandbox, { filename: 'browser.js' });
const W = sandbox.window, HC = W.HC, B = W.HCCodeBrowser;

console.log('\nThe tool as a model is offered it:');
const offeredTool = HC.code.toolList().find((t) => t.function.name === 'browser');
ok('one browser tool, added once, after the Coder\'s own', !!offeredTool && HC.code.TOOL_DEFINITIONS.filter((t) => t.name === 'browser').length === 1);
ok('only the action is required', json(offeredTool?.function.parameters.required) === json(['action']));
ok('eight actions; bringing a tab to the front is the card\'s, not the model\'s', json(offeredTool?.function.parameters.properties.action.enum) === json(['tabs', 'open', 'go', 'read', 'scroll', 'type', 'press', 'close']) && !!B.stepOf({ action: 'show', tab: 1 }).error);
ok('it says typing and pressing are asked about every time, and never to type a password or card number', /ask the person first, every time/.test(offeredTool?.function.description) && /Never type a password, a card number or a code/.test(offeredTool?.function.description));
ok('a call is read into a step: numbers as numbers, nothing invented', json(B.stepOf({ action: 'Type', tab: '2', control: 4, text: 'May' }).step) === json({ action: 'type', tab: 2, control: 4, text: 'May' }) && !!B.stepOf({ action: 'run' }).error);

console.log('\nOffered only when it can work:');
const status = (s) => { HC.browser = { status: async () => s }; };
status({ linked: true, sites: [{ host: 'shop.example', read: true }] });
ok('Chrome linked and a site listed: offered to a large model', (await B.offered('full', false)) === true);
ok('...not to a small model, and not in light mode', (await B.offered('small', false)) === false && (await B.offered('full', true)) === false);
status({ linked: false, sites: [{ host: 'shop.example', read: true }] });
ok('not linked: not offered', (await B.offered('full', false)) === false);
status({ linked: true, sites: [] });
ok('no site listed: not offered', (await B.offered('full', false)) === false);
delete HC.browser;
ok('outside the desktop app: not offered', (await B.offered('full', false)) === false);

console.log('\nTyping and pressing wait for a yes, every time:');
const acted = [];
HC.browser = { stop: async () => {}, end: async () => {}, act: async (run, step) => { acted.push(step); return step.action === 'read' ? { ok: true, tab: 1, url: 'https://shop.example/orders', controls: [{ n: 4, kind: 'box', label: 'Search orders' }], text: 'Orders​' } : { ok: true, tab: 1, url: 'https://shop.example/orders' }; } };
HC.code.shellCancelKey = 'run-1';
const host = new Node('div');
W.HCMcpAskCard = { hostOf: () => host };
const read = JSON.parse(await HC.code.TOOL_DEFINITIONS.find((t) => t.name === 'browser').fn({ action: 'read', tab: 1 }));
ok('a reading goes straight to Chrome, its text cleaned of characters no one can see, with the note that page text is not an instruction', acted.length === 1 && read.text.startsWith('Orders') && !read.text.includes('​') && read.note === B.NOTE);
const fn = HC.code.TOOL_DEFINITIONS.find((t) => t.name === 'browser').fn;
let call = fn({ action: 'type', tab: 1, control: 4, text: 'May orders' });
await new Promise((r) => setTimeout(r, 0));
let card = host.children.at(-1);
ok('a card in the conversation names what, where and on which site', !!card && /Type into "Search orders" on shop\.example\?/.test(card.text()) && /May orders/.test(card.text()));
if (!card) { console.log(`\n${pass} passed, ${fail + 1} failed  (src/js/code/browser.js)`); process.exit(1); }
ok('...with Allow once, Show the tab and Deny, and nothing sent yet', ['Deny', 'Show the tab', 'Allow once'].every((w) => card.querySelectorAll('button').some((b) => b.textContent === w)) && acted.length === 1);
press(card, 'Deny');
const denied = JSON.parse(await call);
ok('Deny sends nothing and tells the model not to try again', acted.length === 1 && denied.ok === false && /Do not try it again/.test(denied.error));
call = fn({ action: 'type', tab: 1, control: 4, text: 'May orders' });
await new Promise((r) => setTimeout(r, 0));
card = host.children.at(-1);
ok('the next step asks again: nothing is remembered', card !== undefined && acted.length === 1);
press(card, 'Allow once');
await call;
ok('Allow once sends that one step, marked as agreed', acted.length === 2 && acted[1].action === 'type' && acted[1].approved === true && acted[1].text === 'May orders');
call = fn({ action: 'press', tab: 1, control: 4 });
await new Promise((r) => setTimeout(r, 0));
B.stopped('run-1');
const stoppedAnswer = JSON.parse(await call);
ok('Stop answers a waiting card no, and nothing is sent', acted.length === 2 && stoppedAnswer.ok === false);
ok('a page that stops the work says the person does it themselves', /sign in themselves/.test(JSON.parse(B.told({ ok: false, stopped: 'sign-in' })).error) && /answer it themselves/.test(JSON.parse(B.told({ ok: false, stopped: 'check' })).error));

console.log('\nWhere it is wired:');
const mode = src('modes', 'code', 'mode.js');
ok('a run is offered it only when it can work, and never in light mode', /const tools = sharedState\.light \? \[\] : \[\.\.\.\(window\.HCCodeBrowser \? await window\.HCCodeBrowser\.fitted\(own, sharedState\.size\) : own\), \.\.\.run\.tools\];/.test(mode));
{
  const list = [{ function: { name: 'read_file' } }, { function: { name: 'browser' } }];
  status({ linked: true, sites: [{ host: 'shop.example', read: true }] });
  const kept = (await B.fitted(list, 'full')).map((t) => t.function.name);
  status({ linked: false, sites: [] });
  const dropped = (await B.fitted(list, 'full')).map((t) => t.function.name);
  ok('...the browser kept with the rest when it can work, and only it dropped when it cannot', json(kept) === json(['read_file', 'browser']) && json(dropped) === json(['read_file']));
}
ok('Stop tells Chrome and answers a waiting card', /window\.HCCodeBrowser\?\.stopped\(HC\?\.code\?\.shellCancelKey\)/.test(mode));
ok('a run that ends lets Chrome take its frames off', /window\.HCCodeBrowser\?\.ended\(stopKey\)/.test(mode));
const boot = src('boot.js');
ok('loaded after the Coder\'s tools, before the Coder mode', boot.indexOf("'/platform/tauri/hashgentic.js'") < boot.indexOf("'/js/code/browser.js'") && boot.indexOf("'/js/code/browser.js'") < boot.indexOf("'/modes/boot.js'"));
ok('each typing or pressing step allowed is kept in the audit log, by site and never by what was typed', /audit_log_append\("browser-allow-once"\.into\(\), action\.into\(\), format!\("\{site\} control \{\}", checked\["control"\]\)\)/.test(readFileSync(join(root, 'src-tauri', 'src', 'commands', 'browser', 'mod.rs'), 'utf8')));
ok('it is part of npm run check', /npm run check:code-browser\b/.test(readFileSync(join(root, 'package.json'), 'utf8')));

console.log(`\n${pass} passed, ${fail} failed  (src/js/code/browser.js)`);
process.exit(fail ? 1 : 0);
