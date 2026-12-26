// ==============================================================
// Settings, Web search — checks
//
// Loads the real src/core/settings/search-pane.js on a stand-in page and
// holds what it does with Google's search, which closes on 1 January 2027:
// its two boxes are shown, folded, only to a person who saved a key; the
// row says when it closes, and that it has; the filter above the keys still
// finds them; and nothing here empties a saved key. Also holds that the
// chat's button lands on the Tavily box.
//
// Run with: npm run check:search-pane
// ==============================================================
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const src = (...p) => readFileSync(join(here, '..', '..', 'src', ...p), 'utf8');

let pass = 0, fail = 0;
function ok(label, cond, detail = '') {
  if (cond === true) { pass++; console.log(`  ok    ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`); }
}

/** A page with the few elements the pane reads, each recording what is done to it. */
function page({ google = '', cx = '' } = {}) {
  const made = {};
  const el = (id, more = {}) => (made[id] = { id, hidden: false, open: false, value: '', textContent: '', dataset: {}, done: [], click() { this.done.push('click'); }, focus() { this.done.push('focus'); }, scrollIntoView() { this.done.push('scroll'); }, ...more });
  el('googleFold', { hidden: true, textContent: 'Google Search key Google search engine ID' });
  el('apiSearch', { dispatchEvent() { this.done.push('told'); } });
  el('googleFoldWhen'); el('googleFoldNote'); el('tavilyKey'); el('openSettings'); el('stab-apis');
  el('googleKey', { value: google }); el('googleCx', { value: cx });
  const sandbox = { window: {}, document: { getElementById: (id) => made[id] || null }, requestAnimationFrame: (f) => f(), Event: class { constructor(type) { this.type = type; } } };
  vm.createContext(sandbox);
  vm.runInContext(src('js', 'chat', 'web-search.js'), sandbox, { filename: 'web-search.js' });
  vm.runInContext(src('core', 'settings', 'search-pane.js'), sandbox, { filename: 'search-pane.js' });
  return { made, P: sandbox.window.HCSearchPane };
}
const before = new Date(2026, 11, 20).getTime(), after = new Date(2027, 0, 1).getTime();

console.log('Who sees Google in Settings:');
{
  const none = page(); none.P.refresh(before);
  ok('a person with no Google key does not', none.made.googleFold.hidden === true);
  const has = page({ google: 'k', cx: 'c' }); has.P.refresh(before);
  ok('a person who saved one does, folded', has.made.googleFold.hidden === false && has.made.googleFold.open === false);
  ok('...as does one who saved half of it', (() => { const p = page({ cx: 'c' }); p.P.refresh(before); return p.made.googleFold.hidden === false; })());
  ok('it stays while its box is emptied, until Settings is opened again', (() => { has.made.googleKey.value = ''; has.made.googleCx.value = ''; return has.made.googleFold.hidden === false; })());
  has.P.refresh(before);
  ok('...and is gone then', has.made.googleFold.hidden === true);
}

console.log('\nWhat its row says:');
{
  const p = page({ google: 'k', cx: 'c' }); p.P.refresh(before);
  ok('when it closes', p.made.googleFoldWhen.textContent === 'Closes on 1 January 2027', p.made.googleFoldWhen.textContent);
  const notes = [p.made.googleFoldNote.textContent];
  p.P.refresh(after);
  ok('that it has closed, from the day it does', p.made.googleFoldWhen.textContent === 'Closed on 1 January 2027', p.made.googleFoldWhen.textContent);
  notes.push(p.made.googleFoldNote.textContent);
  ok('and what the key does now, which changes with it', notes[0] !== notes[1] && notes.every((n) => n.length > 10), notes.join(' | '));
  ok('a saved key is left as it was', p.made.googleKey.value === 'k' && p.made.googleCx.value === 'c');
}

console.log('\nThe filter above the keys:');
{
  const p = page({ google: 'k', cx: 'c' }); p.P.refresh(before);
  ok('a word it holds opens it', p.P.filter('google') === true && p.made.googleFold.hidden === false && p.made.googleFold.open === true);
  ok('a word it does not hold puts it away', p.P.filter('mistral') === false && p.made.googleFold.hidden === true);
  ok('no word folds it again', p.P.filter('') === true && p.made.googleFold.hidden === false && p.made.googleFold.open === false);
  const none = page(); none.P.refresh(before);
  ok('a word still in the box is kept to when the keys are shown again', (() => { p.made.apiSearch.value = 'mistral'; p.P.refresh(before); return p.made.googleFold.hidden === true; })());
  ok('it is never found by a person who has no key there', none.P.filter('google') === false && none.made.googleFold.hidden === true);
}

console.log('\nThe chat\'s button:');
{
  const p = page(); p.P.open();
  ok('opens Settings, at the keys, on the Tavily box', p.made.openSettings.done.join() === 'click' && p.made['stab-apis'].done.join() === 'click' && p.made.tavilyKey.done.join() === 'scroll,focus', JSON.stringify(p.made.tavilyKey.done));
  const typed = page(); typed.made.apiSearch.value = 'mistral'; typed.P.open();
  ok('...with a filter that could hide it taken away', typed.made.apiSearch.value === '' && typed.made.apiSearch.done.join() === 'told');
}

console.log('\nWhere the app wires it:');
{
  const app = src('js', 'app.js'), html = src('core', 'settings', 'panel.html'), boot = src('boot.js');
  const fold = html.slice(html.indexOf('id="googleFold"'), html.indexOf('</details>', html.indexOf('id="googleFold"')));
  ok('both boxes are inside the row, and still there to be read and saved', /id="googleKey"/.test(fold) && /id="googleCx"/.test(fold) && (html.match(/id="googleKey"/g) || []).length === 1);
  ok('it starts hidden, so nobody sees it flash', /id="googleFold"[^>]*\bhidden\b/.test(html));
  ok('it is brought up to date when the keys are shown', /function renderApisPane\(\) \{\s*\n[^\n]*HCSearchPane\?\.refresh\(\)/.test(app));
  ok('the filter asks it, and counts it', /HCSearchPane\?\.filter\(needle\)/.test(app));
  ok('it loads after the search it asks for the day', boot.indexOf("'/core/settings/search-pane.js'") > boot.indexOf("'/js/chat/web-search.js'"));
  ok('the Tavily note says what is used without a key', /id="tavilyKey"/.test(html) && /for="tavilyKey"[^\n]*DuckDuckGo/.test(html));
}

console.log(`\n${pass} passed, ${fail} failed  (src/core/settings/search-pane.js)`);
process.exit(fail ? 1 : 0);
