// ==============================================================
// Settings → HashGentic → Browser, and the bridge to Chrome — checks
//
// Holds what the Browser part of Settings says about Chrome in each state,
// that it shows a site's name as text and never as markup, that a new site
// starts with reading only, and how it is wired: the slot in the panel, the
// bridge loaded before the settings, refreshed when HashGentic's settings
// open, and every native command it names registered in Rust.
//
// Run with: npm run check:browser-pane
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

const pane = src('core', 'settings', 'browser-pane.js');
const bridge = src('platform', 'tauri', 'browser.js');
const box = { console, document: { getElementById: () => null } };
box.window = box;
vm.createContext(box);
vm.runInContext(pane, box, { filename: 'browser-pane.js' });
const P = box.HCBrowserPane;

console.log('\nWhat it says about Chrome:');
ok('outside the desktop app', /HashCortX app only/.test(P.stateText(null)));
ok('Chrome not found', /not found/.test(P.stateText({ chrome: false })));
ok('found, not connected: press Connect Chrome', /Press Connect Chrome/.test(P.stateText({ chrome: true, connected: false })));
ok('connected, extension not heard from yet', /Waiting for the extension/.test(P.stateText({ chrome: true, connected: true, linked: false })));
ok('linked', /^Linked\./.test(P.stateText({ chrome: true, connected: true, linked: true })));

console.log('\nWhat it shows, and what a new site may do:');
ok('built with nodes and text, never markup', !/innerHTML|insertAdjacentHTML|outerHTML/.test(pane));
ok('a new site starts with reading only', /\{ host, read: true, type: false, press: false \}/.test(pane));
ok('typing and pressing cannot be switched on while reading is off', /box\.disabled = key !== 'read' && !site\.read;/.test(pane));
ok('a site is checked by the app before it is added, and the list again before it is kept', /await B\(\)\.checkSite\(/.test(pane) && /sites = await B\(\)\.saveSites\(next\)/.test(pane));

console.log('\nWhere it is wired:');
ok('the slot is in Settings → HashGentic, under Browser', /<div class="set-sec">Browser<\/div>\s*<div class="field" id="cdrBrowser"><\/div>/.test(src('core', 'settings', 'panel.html')));
const boot = src('boot.js');
ok('the bridge loads with the platform, and the pane with the other settings panes', boot.indexOf("'/platform/tauri/browser.js'") > 0 && boot.indexOf("'/platform/tauri/browser.js'") < boot.indexOf("'/core/settings/browser-pane.js'") && boot.indexOf("'/core/settings/private-project.js'") < boot.indexOf("'/core/settings/browser-pane.js'"));
ok('it is drawn again whenever HashGentic\'s settings open', /hashgentic: \{[^\n]*window\.HCBrowserPane\?\.refresh\(\)/.test(src('js', 'app.js')));
const lib = readFileSync(join(root, 'src-tauri', 'src', 'lib.rs'), 'utf8');
const named = [...bridge.matchAll(/invoke\('(browser_[a-z_]+)'/g)].map((m) => m[1]);
ok('the bridge names nine commands, each once', named.length === 9 && new Set(named).size === 9, named.join(', '));
ok('...and each is registered in Rust', named.every((n) => new RegExp(`^\\s+${n},$`, 'm').test(lib)), named.filter((n) => !new RegExp(`^\\s+${n},$`, 'm').test(lib)).join(', '));
ok('outside the desktop app, every call refuses rather than throwing', /const wrap = \(fn\) => \(\.\.\.a\) => \{ try \{ return fn\(\.\.\.a\); \} catch \(e\) \{ return Promise\.reject\(e\); \} \};/.test(bridge));
ok('it is part of npm run check', /npm run check:browser-pane\b/.test(readFileSync(join(root, 'package.json'), 'utf8')));

console.log(`\n${pass} passed, ${fail} failed  (core/settings/browser-pane.js)`);
process.exit(fail ? 1 : 0);
