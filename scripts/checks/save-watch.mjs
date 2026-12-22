// ==============================================================
// Saving conversations and keys, and saying so when it fails — checks
//
// Loads the real src/js/save-watch.js into a Node VM with a stand-in storage
// that can be made full, and holds it to its word: a write that is kept says
// so; a refused one is remembered, named in words with its reason, and goes
// when a later write of the same value is kept; keys are named first and the
// message never carries what a key is; a backup is offered only for what has
// one. Then that every conversation save and the key store go through it,
// and that it loads before them.
//
// Run with: npm run check:save-watch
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
  if (cond) { pass++; console.log(`  ok    ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? `\n        ${String(detail).slice(0, 300)}` : ''}`); }
}

let full = false;
const kept = new Map();
const localStorage = {
  getItem: (k) => (kept.has(k) ? kept.get(k) : null),
  setItem: (k, v) => { if (full) { const e = new Error('The quota has been exceeded.'); e.name = 'QuotaExceededError'; throw e; } kept.set(k, String(v)); },
  removeItem: (k) => kept.delete(k),
};
const box = { console, JSON, Math, Promise, Map, Set, localStorage };
box.window = box;
vm.createContext(box);
vm.runInContext(src('js', 'save-watch.js'), box, { filename: 'save-watch.js' });
const W = box.HCSaveWatch;
const heard = [];
W.onChange((text) => heard.push(text));

console.log('A write that is kept, and one that is not:');
{
  ok('a kept write says so and stores the value', W.put('atelier_chats', '[1]', 'conversations') === true && kept.get('atelier_chats') === '[1]');
  ok('nothing is failing, so nothing is said', W.message() === '' && W.failing().length === 0 && heard.length === 0);
  full = true;
  ok('a refused write says so', W.put('atelier_chats', '[1,2]', 'conversations') === false);
  ok('the old value is left as it was', kept.get('atelier_chats') === '[1]');
  ok('the refusal is remembered and announced at once', W.failing().length === 1 && heard.length === 1);
  ok('the bar says what, why in words, and what to do', heard[0] === 'Your conversations could not be saved (the storage is full). Save a backup file now, then delete conversations you no longer need.', heard[0]);
  W.put('atelier_code_chats', '[]', 'conversations');
  ok('two refused conversation stores are one message', W.message() === heard[0] && W.failing().length === 2);
}

console.log('Keys:');
{
  const secret = 'sk-ant-' + 'k'.repeat(40);
  W.put('made_up_key_bundle', JSON.stringify({ anthropic: secret }), 'keys');
  const m = W.message();
  ok('keys are named first, with what that means', /^Your provider keys and Your conversations could not be saved \(the storage is full\)\. The keys work until the app is closed; enter them again after you make room\./.test(m), m);
  ok('what a key is never appears in the message', !m.includes(secret) && !/sk-ant-/.test(m));
  const stored = box.localStorage;
  box.localStorage = undefined;
  ok('a write with no storage at all is refused and said', W.put('hc_migrated_v2', '1', 'keys') === false && /cannot be reached/.test(W.failing().find((f) => f.key === 'hc_migrated_v2').why));
  box.localStorage = stored;
}

console.log('Recovering:');
{
  full = false;
  W.put('atelier_chats', '[1,2]', 'conversations');
  ok('a later kept write of the same value takes it off the list', !W.failing().some((f) => f.key === 'atelier_chats'));
  W.put('atelier_code_chats', '[]', 'conversations');
  W.put('made_up_key_bundle', '{}', 'keys');
  W.put('hc_migrated_v2', '1', 'keys');
  ok('when every value has been kept, the message is empty and announced', W.message() === '' && heard[heard.length - 1] === '');
  ok('another reason is said in the browser\'s words, cut short', W.reasonOf(new Error('The operation is insecure.')) === 'Error The operation is insecure' && W.reasonOf({ name: 'QuotaExceededError', message: '' }) === 'the storage is full');
}

console.log('Conversations that cannot be opened:');
{
  W.note('made_up_mark', 'unopened', 'their storage did not answer');
  ok('the bar says they could not be opened, that nothing was deleted, and what to do', W.message() === 'Your saved conversations could not be opened (their storage did not answer). Nothing was deleted. Reload the app to try again; what you write until then is added to them.', W.message());
  W.note('atelier_chats', 'conversations', 'the storage is full');
  ok('a save refused as well is said after it, once each', /^Your saved conversations could not be opened .* Your conversations could not be saved \(the storage is full\)\./.test(W.message()) && W.message().split('could not be opened').length === 2, W.message());
  W.note('atelier_chats', 'conversations', '');
  W.note('made_up_mark', 'unopened', '');
  ok('and nothing is left when both are over', W.message() === '');
  const watch = src('js', 'save-watch.js');
  ok('the reload button shows only for them', /\[data-do="reload"\]'\)\.hidden = !\[\.\.\.failed\.values\(\)\]\.some\(\(f\) => f\.kind === 'unopened'\)/.test(watch));
}

console.log('Where the app wires it:');
{
  const app = src('js', 'app.js');
  ok('each conversation store saves through the conversation store, which tells it what became of each write', ['atelier_chats', 'atelier_code_chats', 'atelier_forge_chats'].every((k) => new RegExp(`HCChatStore\\.setItem\\("${k}", JSON\\.stringify\\(state\\.[a-zA-Z]+\\)\\)`).test(app)) && /kind = 'conversations'\) => \{ try \{ window\.HCSaveWatch && window\.HCSaveWatch\.note\(key, kind, why\)/.test(src('js', 'chat', 'store.js')));
  ok('and none of them writes past it', !/localStorage\.setItem\("atelier_(code_|forge_)?chats"/.test(app));
  ok('the backup holds every conversation store', /HCSaveWatch\.backupFor\("conversations", \(\) => \(\{ name: `hashcortx-conversations-\$\{[^}]+\}\.json`, text: JSON\.stringify\(\{ app: "HashCortX", saved: [^,]+, chats: state\.chats, hashgentic: state\.codeChats, forge: state\.forgeChats \}\) \}\)\);/.test(app));
  const keys = src('platform', 'tauri', 'keychain.js');
  ok('the key store saves through it, as keys', /function lsSet\(k, v\) \{ if \(window\.HCSaveWatch\) \{ window\.HCSaveWatch\.put\(k, v, 'keys'\); return; \}/.test(keys));
  const boot = src('boot.js');
  ok('it loads before the key store and the app', boot.indexOf("'/js/save-watch.js'") > 0 && boot.indexOf("'/js/save-watch.js'") < boot.indexOf("'/platform/tauri/keychain.js'") && boot.indexOf("'/js/save-watch.js'") < boot.indexOf("'/js/app.js'"));
  const css = src('css', 'composer.css');
  ok('the bar has a solid ground, so it reads over any mode', /\.hc-save-alert \{[^}]*background: linear-gradient\(var\(--warn-soft\), var\(--warn-soft\)\), var\(--bg-1\);/.test(css));
  ok('it is part of npm run check', /npm run check:save-watch/.test(readFileSync(join(root, 'package.json'), 'utf8')));
}

console.log(`\n${pass} passed, ${fail} failed  (src/js/save-watch.js)`);
process.exit(fail ? 1 : 0);
