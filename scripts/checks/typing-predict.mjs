// ==============================================================
// Typing prediction in the message boxes — checks
//
// Loads the real src/js/typing/predict.js into a Node VM and holds it to its
// word: a reply that offers something gets a yes with no model, in its own
// language; a real choice is left to a model, and only a model the settings
// allow is asked; what a model answers is shown only as one short line with
// no address and no long number; a message that looks like it holds a key is
// never kept; what is kept stays newest first, once each, and within its
// limits; a completion comes from the person's own past messages, at a word's
// start, and stays short. Then where the app loads it, its Settings and its
// styles.
//
// Run with: npm run check:typing-predict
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

const kept = new Map();
const localStorage = { getItem: (k) => (kept.has(k) ? kept.get(k) : null), setItem: (k, v) => kept.set(k, String(v)), removeItem: (k) => kept.delete(k) };
const box = { console, JSON, Math, Promise, setTimeout, clearTimeout, AbortController, localStorage };
box.window = box;
vm.createContext(box);
vm.runInContext(src('js', 'secret-shapes.js'), box, { filename: 'secret-shapes.js' });
vm.runInContext(src('js', 'typing', 'predict.js'), box, { filename: 'predict.js' });
const P = box.HCPredict;

console.log('What a reply waits for:');
{
  ok('an offer that ends the reply is read as one', P.invites('Done. Want me to also add a stock warning?') === 'offer');
  ok('a question with a real choice is left to a model', P.invites('Should the warning show on the till or in the reports?') === 'question');
  ok('a question that offers nothing is still a question', P.invites('Which supplier is this for?') === 'question');
  ok('a reply that asks nothing waits for nothing', P.invites('Done. The receipt now shows the tax line.') === '' && P.invites('') === '' && P.invites(null) === '');
  ok('only the last sentence counts', P.invites('Want me to add it? I added it anyway. All set.') === '');
  ok('an Arabic offer and its question mark are read', P.invites('تم. هل تريد أن أضيف تنبيها للمخزون؟') === 'offer');
  ok('the yes is made here, in the reply\'s language', P.yesFor('Want me to go on?') === 'Yes, go ahead' && P.yesFor('هل تريد أن أكمل؟') === 'نعم، تابع');
}

console.log('Asking a model for a guess:');
{
  const req = P.ideaRequest('add a discount field', 'x'.repeat(2000) + ' Should it be a percent or an amount?');
  ok('the request is the rule and one short quote', req.length === 2 && req[0].role === 'system' && req[0].content === P.RULE && req[1].content.length < 1000);
  ok('the quote keeps the end of the reply, where the question is', /percent or an amount\?$/.test(req[1].content));
  const masked = P.ideaRequest('x', 'Use sk-ant-' + 'b'.repeat(40) + ' here, or the other one?');
  ok('anything shaped like a key is masked out of the quote', !/sk-ant-b{10}/.test(masked[1].content));
  const turn = P.turnOf([{ role: 'user', content: 'first' }, { role: 'assistant', content: 'one' }, { role: 'user', content: 'second' }, { role: 'assistant', content: [{ type: 'text' }] }, { role: 'assistant', content: 'Want me to go on?' }, { role: 'tool', content: 'data' }]);
  ok('the last exchange is read from a conversation, text only', turn.message === 'second' && turn.reply === 'Want me to go on?');
  ok('an empty conversation gives an empty exchange', P.turnOf(null).message === '' && P.turnOf([]).reply === '');
  ok('a model answer becomes one short line', P.cleanIdea('"A percent"\nbecause it is simpler') === 'A percent');
  ok('NONE, nothing, and thinking with no answer show nothing', P.cleanIdea('NONE') === '' && P.cleanIdea('') === '' && P.cleanIdea('<think>hmm') === '');
  ok('thinking before the answer is taken off', P.cleanIdea('<think>a or b</think>Only in the reports') === 'Only in the reports');
  ok('a line past the limit is dropped', P.cleanIdea('word '.repeat(30)) === '');
  for (const bad of ['Open https://shop.example/x', 'Go to www.example.org', 'Use shop.example.com', 'Mail sam@example.com', 'Call 020 7946 0123', '12345']) {
    ok(`"${bad}" is never shown`, P.cleanIdea(bad) === '');
  }
  ok('a local model may always be asked', P.mayAsk('llama3.2:3b', { localOnly: true, freeOnly: true }));
  ok('a cloud model is never asked under Local only', !P.mayAsk('cloud:openrouter:some/model:free', { localOnly: true }));
  ok('with free-only on, only a free cloud model is asked', P.mayAsk('cloud:openrouter:some/model:free', { freeOnly: true }) && !P.mayAsk('cloud:openai:some-model', { freeOnly: true }));
  ok('with both off, the box\'s own model is asked', P.mayAsk('cloud:openai:some-model', {}));
  ok('no model, no request', !P.mayAsk('', {}));
}

console.log('What is kept from past messages:');
{
  ok('a message is kept on one line, trimmed', P.keepable('  show me\n this week  ') === 'show me this week');
  ok('too short, or a / command, is not kept', P.keepable('ok') === '' && P.keepable('/privacy') === '');
  ok('a message holding something shaped like a key is not kept', P.keepable('use sk-ant-' + 'a'.repeat(40) + ' for this') === '');
  ok('a long message is kept only in part', P.keepable('word '.repeat(200)).length === P.KEEP_CHARS);
  let list = P.learn([], 'show me the sales');
  list = P.learn(list, 'add a supplier column');
  list = P.learn(list, 'Show me the sales');
  ok('newest first, and once each whatever the case', list.length === 2 && list[0] === 'Show me the sales' && list[1] === 'add a supplier column');
  let many = [];
  for (let i = 0; i < P.KEEP + 20; i++) many = P.learn(many, `message number ${i}`);
  ok('at most KEEP are kept, the oldest go first', many.length === P.KEEP && many[0] === `message number ${P.KEEP + 19}`);
  ok('learning something not kept leaves the list as it was', P.learn(['a past one'], 'ok').length === 1);
}

console.log('Completing what is typed:');
{
  const past = ["show me this week's sales by item", 'add a discount field to the till', 'export the day close as a file'];
  ok('a past message that begins the same way finishes the word and a few more', P.complete(past, "Show me this week's sa") === 'les by item');
  ok('the last words typed are found inside a past message', P.complete(past, 'please add a disc') === 'ount field to the');
  ok('at most MOST_WORDS words, the one being finished included', P.complete(['open the report of the month for the shop'], 'open the r').split(/\s+/).filter(Boolean).length === P.MOST_WORDS);
  ok('a word is finished from one used before', P.complete(past, 'what about expo') === 'rt');
  ok('a match must start a word', P.complete(['reshow the list'], 'show') === '');
  ok('too little typed, a new line, or nothing kept: nothing', P.complete(past, 's') === '' && P.complete(past, 'show\n') === '' && P.complete([], 'show me') === '');
  ok('nothing when the message is already whole', P.complete(past, 'export the day close as a file') === '');
  ok('it stops at the end of a sentence', P.complete(['check the stock. then print it'], 'check the st') === 'ock.');
}

console.log('Settings, and what is stored:');
{
  kept.clear();
  ok('on by default, free-only off by default', P.prefs(null).on === true && P.prefs(null).freeOnly === false);
  P.remember('chats', 'show me the sales');
  ok('what is learned is stored for its own box', P.listFor('chats')[0] === 'show me the sales' && P.listFor('coder').length === 0);
  ok('it is stored under its own key', kept.has(P.STORE_KEY) && JSON.parse(kept.get(P.STORE_KEY)).chats.length === 1);
  P.forget();
  ok('Clear forgets every box', !kept.has(P.STORE_KEY) && P.listFor('chats').length === 0);
  ok('the five boxes are named, each with its own store', Object.keys(P.BOXES).join() === 'input,cdrTaskInput,sysAgentInput,amkGodTextarea,amkWsMessage' && new Set(Object.values(P.BOXES)).size === 5);
}

console.log('Where the app wires it:');
{
  const boot = src('boot.js');
  ok('it loads after the secret shapes and the / and @ list it reads', boot.indexOf("'/js/typing/predict.js'") > boot.indexOf("'/js/mcp/picker.js'") && boot.indexOf("'/js/secret-shapes.js'") < boot.indexOf("'/js/typing/predict.js'"));
  const panel = src('core', 'settings', 'panel.html');
  ok('Settings has the switch, the free-only switch and Clear', /id="typingOn"[^>]*checked/.test(panel) && /id="typingFreeOnly"/.test(panel) && /id="typingClear"/.test(panel));
  const code = src('js', 'typing', 'predict.js');
  ok('the keys run before the box\'s own, so Enter sends what was filled in', /addEventListener\('keydown', \(e\) => \{[\s\S]*?\}, true\);/.test(code));
  ok('nothing shows while the / or @ list is in use', /tokenAt/.test(code) && /\^\\\//.test(code));
  ok('the faint text is set as text, never as markup', !/ghost\.innerHTML|own\.innerHTML/.test(code));
  const app = src('js', 'app.js');
  ok('Chats offers an idea after a reply that was not stopped, failed or followed by a waiting message', /if \(!state\.streaming && !state\.abort\?\.signal\?\.aborted && !errorSlot\?\.childElementCount\) window\.HCPredict\?\.offer\("input", \{ reply: assistant\.content, message: seedText, model: modelEl\.value, ask: runModelTurn \}\)/.test(app));
  const coder = src('modes', 'code', 'mode.js');
  ok('HashGentic offers one after a run that ended well with nothing waiting', /!outcome\.stopped && !outcome\.failed && !\(coderQueue\?\.items \|\| \[\]\)\.length\) window\.HCPredict\?\.offer\('cdrTaskInput'/.test(coder));
  const erp = src('js', 'systems', 'agent-chat.js');
  ok('the ERP agent offers one, and never sends a connected system\'s answer to a model for it', /if \(!busy && !stopped && !\(queue\?\.items \|\| \[\]\)\.length\) offerNext\(\)/.test(erp) && /ask: answer\.from \? null : window\._H\?\.runModelTurn/.test(erp));
  ok('the ERP agent is told which model it uses', /model: \(\) => \$\("sysModelSelect"\)\?\.value \|\| \$\("model"\)\?\.value \|\| ""/.test(src('modes', 'systems', 'mode.js')));
  const css = src('css', 'composer.css');
  ok('the layer takes no click and draws no text of its own', /\.hc-predict \{[^}]*pointer-events: none;[^}]*color: transparent;/.test(css));
  ok('the box\'s own hint is hidden under an idea, outranking every mode\'s hint colour', /\.hc-predicting\.hc-predicting\.hc-predicting\.hc-predicting::placeholder \{ color: transparent; \}/.test(css));
  ok('the faint text uses the muted colour of the theme', /\.hc-predict-ghost \{ color: var\(--muted\); \}/.test(css));
  ok('it is part of npm run check', /npm run check:typing-predict/.test(readFileSync(join(root, 'package.json'), 'utf8')));
}

console.log(`\n${pass} passed, ${fail} failed  (src/js/typing/predict.js)`);
process.exit(fail ? 1 : 0);
