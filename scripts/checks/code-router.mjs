// ==============================================================
// Where a HashGentic run goes when its model will not answer — checks
//
// Loads the REAL src/js/code/router.js with the real rules beside it
// (js/model-routes.js, js/chat/failover.js) and runs it against scripted
// models. Holds that the model the person chose is asked first and its own
// failure is what they are told, whoever else failed after it; that a model
// found gone is moved off at once and not asked again; that a model that cannot
// read pictures is not tried while one is sent; that every move is said; that a
// job on a model on this computer stays on it; and that the Coder is wired to
// all of this and to nothing of its own.
//
// Run with: npm run check:code-router
// ==============================================================
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const src = (...p) => readFileSync(join(here, '..', '..', 'src', ...p), 'utf8');

let pass = 0;
let fail = 0;
function ok(label, cond, detail = '') {
  if (cond) { pass++; console.log(`  ok    ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`); }
}

function world() {
  const data = new Map();
  const box = { window: {}, JSON, Math, Number, String, Array, Object, Map, Set, Promise, Error, Date, RegExp };
  box.localStorage = { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)), removeItem: (k) => data.delete(k) };
  vm.createContext(box);
  for (const f of [['js', 'chat', 'failover.js'], ['js', 'model-routes.js'], ['js', 'model-limits.js'], ['js', 'code', 'router.js']]) vm.runInContext(src(...f), box, { filename: f.join('/') });
  box.window.HCModelRoutes.forgetCooling();
  return box.window;
}

const MODELS = [
  { value: 'cloud:gemini:gemini-3.8-flash', label: 'Gemini 3.8 Flash' },
  { value: 'cloud:gemini:gemini-3.7-flash', label: 'Gemini 3.7 Flash' },
  { value: 'cloud:groq:llama-3.3-70b-versatile', label: 'Groq Llama 3.3 70B' },
  { value: 'cloud:cerebras:gpt-oss-120b', label: 'Cerebras GPT OSS 120B' },
  { value: 'cloud:openrouter:meta-llama/llama-4-maverick:free', label: 'OpenRouter Llama 4 Maverick' },
  { value: 'cloud:nvidia:nemotron-3-super', label: 'NVIDIA Nemotron 3 Super' },
  { value: 'cloud:openai:gpt-4o', label: 'GPT-4o' },
];
const SEES_PICTURES = (value) => !/cloud:(groq|cerebras)/.test(value);

/**
 * A run against scripted models: `says[value]` is what that model does, an
 * Error to fail with or anything else to answer with. Records every call.
 */
function run(W, selected, says, { messages = [{ role: 'user', content: 'hi' }], models = MODELS } = {}) {
  const calls = [];
  const told = [];
  const waits = [];
  const router = W.HCCodeRouter.create({
    selected,
    send: async (request) => {
      calls.push(request.modelValue);
      const doing = says[request.modelValue];
      if (typeof doing === 'function') return doing(calls.filter((c) => c === request.modelValue).length);
      if (doing instanceof Error) throw doing;
      return doing === undefined ? { content: `answered by ${request.modelValue}` } : doing;
    },
    adapterOf: (v) => ({ kind: 'openai', model: v }),
    available: () => models, readsImages: SEES_PICTURES,
    failover: W.HCChatFailover, routes: W.HCModelRoutes,
    say: (text) => told.push(text), wait: async (ms) => { waits.push(ms); },
  });
  return { router, calls, told, waits, messages, turn: (extra = {}) => router.turn({ messages, tools: [], temperature: 0.2, ...extra }) };
}
const fails = (message, extra = {}) => Object.assign(new Error(message), extra);
const error = async (promise) => { try { await promise; return null; } catch (e) { return e; } };

console.log('A model whose budget the request does not fit is passed over before it is asked:');
{
  const three = [
    { value: 'cloud:gemini:gemini-3.8-flash', label: 'Gemini 3.8 Flash' },
    { value: 'cloud:groq:llama-3.3-70b-versatile', label: 'Groq Llama 3.3 70B' },
    { value: 'cloud:cerebras:gpt-oss-120b', label: 'Cerebras GPT OSS 120B' },
  ];
  const budget = (W) => W.HCModelLimits.learn('cloud:groq:llama-3.3-70b-versatile', fails('Groq error 413: Request too large for model `llama-3.3-70b-versatile` service tier `on_demand` on input tokens per minute (ITPM): Limit 8000, Requested 12000'), 12000, 1024);
  const big = [{ role: 'user', content: 'x'.repeat(36000) }];
  const W = world();
  budget(W);
  const r = run(W, 'cloud:gemini:gemini-3.8-flash', { 'cloud:gemini:gemini-3.8-flash': fails('Google Gemini is overloaded right now. Try again in a few seconds.'), 'cloud:groq:llama-3.3-70b-versatile': fails('Groq error 413: Request too large') }, { messages: big, models: three });
  const answer = await r.turn();
  ok('a request larger than a model\'s learnt budget goes to one it fits, and the small one is never asked', answer.content === 'answered by cloud:cerebras:gpt-oss-120b' && !r.calls.includes('cloud:groq:llama-3.3-70b-versatile'), r.calls.join(' > '));
  const W2 = world();
  budget(W2);
  const r2 = run(W2, 'cloud:gemini:gemini-3.8-flash', { 'cloud:gemini:gemini-3.8-flash': fails('Google Gemini is overloaded right now. Try again in a few seconds.'), 'cloud:cerebras:gpt-oss-120b': fails('Cerebras is overloaded right now.') }, { models: three });
  const small = await r2.turn();
  ok('... while a request that fits it is still given to it', small.content === 'answered by cloud:groq:llama-3.3-70b-versatile', r2.calls.join(' > '));
  const routerSrc = src('js', 'code', 'router.js');
  ok('the request in flight is measured each turn, and the run passes over what it does not fit', /now\.input = window\.HCModelLimits \? window\.HCModelLimits\.estimateTokens\(\[request && request\.messages, request && request\.tools\]\) : 0;/.test(routerSrc) && /fits: \(v\) => !window\.HCModelLimits \|\| window\.HCModelLimits\.canHold\(v, now\.input, 1024\)/.test(routerSrc));
}

console.log('The model the person chose is the one they are told about:');
{
  // Chose Gemini; its quota was spent, and so was every other account's.
  const W = world();
  const r = run(W, 'cloud:gemini:gemini-3.8-flash', {
    'cloud:gemini:gemini-3.8-flash': fails('Gemini rate limit reached: quota exceeded for gemini-3.8-flash'),
    'cloud:gemini:gemini-3.7-flash': fails('Gemini rate limit reached: quota exceeded for gemini-3.7-flash'),
    'cloud:groq:llama-3.3-70b-versatile': fails('429 rate limit exceeded: tokens per minute'),
    'cloud:cerebras:gpt-oss-120b': fails('Cerebras has no credit left on this account, so it refused the request.', { status: 402 }),
    'cloud:openrouter:meta-llama/llama-4-maverick:free': fails('OpenRouter quota limit: free-models-per-day'),
    'cloud:nvidia:nemotron-3-super': fails('429 too many requests'),
    'cloud:openai:gpt-4o': fails('429 You exceeded your current quota'),
  });
  const e = await error(r.turn());
  ok('with nothing left to take over, the message begins with the model that was chosen', !!e && /^Gemini 3\.8 Flash did not answer:/.test(e.message), e && e.message);
  ok('in its own words', /did not answer: Gemini rate limit reached: quota exceeded for gemini-3\.8-flash\./.test(e.message), e.message);
  ok('and does not begin with whichever was tried last', !/^(Cerebras|OpenRouter|GPT)/.test(e.message));
  ok('what was tried after it is named, gathered by the reason in a few words', /No other model you have set up could take over: OpenRouter Llama 4 Maverick, GPT-4o, Gemini 3\.7 Flash and 2 more \(this account is out of quota\)\./.test(e.message), e.message);
  ok('and the person is told what to do', /Pick another model, or put right the account named first\./.test(e.message));
  ok('the original failure is kept for anyone who needs it', e.cause instanceof Error);
}
{
  // Chose Nemotron; Cerebras, with no credit, must not be the answer.
  const W = world();
  const r = run(W, 'cloud:nvidia:nemotron-3-super', {
    'cloud:nvidia:nemotron-3-super': fails('NVIDIA 429: rate limit reached for this model'),
    'cloud:cerebras:gpt-oss-120b': fails('Cerebras has no credit left on this account, so it refused the request.', { status: 402 }),
    'cloud:groq:llama-3.3-70b-versatile': fails('429 rate limit'),
    'cloud:gemini:gemini-3.8-flash': fails('429 quota'),
    'cloud:gemini:gemini-3.7-flash': fails('429 quota'),
    'cloud:openrouter:meta-llama/llama-4-maverick:free': fails('429 quota'),
    'cloud:openai:gpt-4o': fails('429 quota'),
  });
  const e = await error(r.turn());
  ok('a failure of the chosen Nemotron is reported as Nemotron\'s', /^NVIDIA Nemotron 3 Super did not answer: NVIDIA 429/.test(e.message) && !/^Cerebras/.test(e.message), e.message);
}

console.log('\nWhen another model can take over, it does, and it is said:');
{
  const W = world();
  const r = run(W, 'cloud:gemini:gemini-3.8-flash', { 'cloud:gemini:gemini-3.8-flash': fails('429 rate limit exceeded') });
  const got = await r.turn();
  ok('the run is answered by another model', got.content !== undefined && /^answered by /.test(got.content) && !/gemini-3\.8-flash/.test(got.content), got.content);
  ok('the chosen model was asked first', r.calls[0] === 'cloud:gemini:gemini-3.8-flash' && r.calls.length === 2);
  ok('the move is said: who failed, why, and who took over', r.told.length === 1 && /^Gemini 3\.8 Flash: this account is out of quota\. Carrying on with /.test(r.told[0]), r.told.join(' | '));
  ok('the run knows which model it is on', r.router.model === r.calls[1]);
  await r.turn();
  ok('and stays on it: the next step does not ask the failed model again', r.calls.length === 3 && r.calls[2] === r.calls[1]);
}
{
  // A model that is only busy: asked once more, and nothing else is troubled.
  const W = world();
  const r = run(W, 'cloud:gemini:gemini-3.8-flash', { 'cloud:gemini:gemini-3.8-flash': (n) => { if (n === 1) throw fails('fetch failed'); return { content: 'fine' }; } });
  const got = await r.turn();
  ok('a dropped connection is asked again on the same model, after a short wait', got.content === 'fine' && r.calls.length === 2 && r.calls[0] === r.calls[1] && r.waits.length === 1);
  ok('and is not said to be a move, or counted as a failure', r.told.length === 0 && r.router.model === 'cloud:gemini:gemini-3.8-flash');
}

console.log('\nA model that is gone is moved off, and not asked again:');
{
  const W = world();
  const gone = 'cloud:gemini:gemini-3.7-flash';
  const r = run(W, gone, { [gone]: fails('This model has been discontinued. Please migrate to gemini-3.8-flash.') });
  const got = await r.turn().catch((e) => ({ content: `it ended: ${e.message}` }));
  ok('"discontinued" is the provider saying it is gone', W.HCModelRoutes.failureKind(fails('models/gemini-3.7-flash is discontinued')) === 'retired');
  ok('the same provider\'s other model is tried first: the account works', r.calls[1] === 'cloud:gemini:gemini-3.8-flash' && /gemini-3\.8-flash/.test(got.content), r.calls.join());
  ok('it is said to be gone', r.told.some((t) => /Gemini 3\.7 Flash is gone/.test(t)), r.told.join(' | '));
  ok('and remembered, so no later run asks it', W.HCModelRoutes.isRetired(gone));
  const again = run(W, gone, {});
  await again.turn();
  ok('a run that chose it begins on another model, and never asks it', again.calls.length === 1 && again.calls[0] !== gone, again.calls.join());
  ok('and says why', again.told.some((t) => /Gemini 3\.7 Flash was reported gone — using /.test(t)), again.told.join(' | '));
}

console.log('\nA model that cannot read pictures is not tried while one is sent:');
{
  const W = world();
  const pictures = [{ role: 'user', content: 'see this', images: ['abc'] }];
  // The only model besides the chosen one that can see is a small one, and the
  // two that cannot rank above it. A model that cannot see answers with an
  // error no other model can mend, which ends a run that reaches it.
  const shortList = [
    { value: 'cloud:gemini:gemini-3.8-flash', label: 'Gemini 3.8 Flash' },
    { value: 'cloud:groq:llama-3.3-70b-versatile', label: 'Groq Llama 3.3 70B' },
    { value: 'cloud:cerebras:gpt-oss-120b', label: 'Cerebras GPT OSS 120B' },
    { value: 'cloud:gemini:gemini-2.0-flash-lite', label: 'Gemini 2.0 Flash Lite' },
  ];
  const says = {
    'cloud:gemini:gemini-3.8-flash': fails('429 rate limit exceeded'),
    'cloud:groq:llama-3.3-70b-versatile': fails('cloud:groq cannot read pictures. Pick a model that can.'),
    'cloud:cerebras:gpt-oss-120b': fails('cloud:cerebras cannot read pictures. Pick a model that can.'),
  };
  const r = run(W, 'cloud:gemini:gemini-3.8-flash', says, { messages: pictures, models: shortList });
  const got = await r.turn().catch((e) => ({ content: `it ended: ${e.message}` }));
  ok('the models that cannot see are never asked', !r.calls.some((c) => /groq|cerebras/.test(c)), r.calls.join());
  ok('and the one that can takes over', got.content === 'answered by cloud:gemini:gemini-2.0-flash-lite', got.content);
  W.HCModelRoutes.forgetCooling();
  const plain = run(W, 'cloud:gemini:gemini-3.8-flash', says, { models: shortList });
  const e = await error(plain.turn());
  ok('with no picture they are offered, as before', plain.calls.some((c) => /groq|cerebras/.test(c)), plain.calls.join());
  ok('which messages hold a picture is read from the conversation', W.HCCodeRouter.hasPictures(pictures) && !W.HCCodeRouter.hasPictures([{ role: 'user', content: 'x' }]) && !W.HCCodeRouter.hasPictures(null));
  ok('and which models are offered while one is sent', W.HCCodeRouter.optionsFor(MODELS, { pictures: true, readsImages: SEES_PICTURES }).every((m) => SEES_PICTURES(m.value)) && W.HCCodeRouter.optionsFor(MODELS, {}).length === MODELS.length);
}

console.log('\nA picture sent to a chosen model that cannot read it:');
{
  const W = world();
  const pictures = [{ role: 'user', content: 'see this', images: ['abc'] }];
  const list = [
    { value: 'cloud:cerebras:gpt-oss-120b', label: 'Cerebras GPT OSS 120B' },
    { value: 'cloud:gemini:gemini-3.8-flash', label: 'Gemini 3.8 Flash' },
    { value: 'cloud:groq:llama-3.3-70b-versatile', label: 'Groq Llama 3.3 70B' },
  ];
  const says = { 'cloud:cerebras:gpt-oss-120b': fails('cloud:cerebras cannot read pictures. Pick a model that can.') };
  const r = run(W, 'cloud:cerebras:gpt-oss-120b', says, { messages: pictures, models: list });
  const got = await r.turn().catch((e) => ({ content: `it ended: ${e.message}` }));
  // A picture is the person's to place: when the model they chose cannot read
  // it, the run says so in plain words and sends nothing to another company.
  ok('a chosen model that cannot read pictures is asked once and says so', r.calls.join() === 'cloud:cerebras:gpt-oss-120b', r.calls.join());
  ok('the person is told, in its own plain words, to pick one that can', /cannot read pictures\. Pick a model that can/.test(got.content), got.content);
  ok('and the picture is not handed to another provider behind their back', !r.calls.some((c) => /gemini|groq/.test(c)) && r.told.length === 0, r.told.join());
}

console.log('\nWhat does not move:');
{
  const W = world();
  const local = run(W, 'qwen2.5-coder:3b', { 'qwen2.5-coder:3b': fails('429 rate limit exceeded') });
  const e = await error(local.turn());
  ok('a job on a model on this computer stays there, and ends with its own error', !!e && e.message === '429 rate limit exceeded' && local.calls.length === 1 && local.told.length === 0);
  // A cloud job is not handed to a model on this computer either, with one installed and every cloud model failing.
  const locals = [{ value: 'qwen2.5-coder:3b', label: 'qwen2.5-coder:3b' }, { value: 'local:lmstudio:qwen2.5-7b', label: 'qwen2.5-7b' }];
  const withLocal = [...MODELS.slice(0, 2), ...locals];   // two cloud models and two on this computer
  const downAll = Object.fromEntries(MODELS.map((m) => [m.value, fails('503 service unavailable')]));
  const W2 = world();   // what one run finds spent is shared with every run of the same world
  const cloudOnly = run(W2, 'cloud:gemini:gemini-3.8-flash', downAll, { models: withLocal });
  const noLocal = await error(cloudOnly.turn());
  ok('a job on a cloud model is never handed to one on this computer, even when every cloud model has failed', !!noLocal && cloudOnly.calls.every((c) => c.startsWith('cloud:')) && !cloudOnly.calls.includes('qwen2.5-coder:3b') && !cloudOnly.told.some((t) => /qwen2\.5/.test(t)), cloudOnly.calls.join());
  const W3 = world();
  const spent = run(W3, 'cloud:gemini:gemini-3.8-flash', { 'cloud:gemini:gemini-3.8-flash': fails('429 rate limit exceeded') }, { models: withLocal });
  await spent.turn();
  ok('...but another cloud model still takes over', spent.calls.length === 2 && spent.calls[1].startsWith('cloud:') && !/qwen/.test(spent.calls.join()), spent.calls.join());
  const bad = run(W, 'cloud:gemini:gemini-3.8-flash', { 'cloud:gemini:gemini-3.8-flash': fails('400 invalid argument: the request body is wrong') });
  const f = await error(bad.turn());
  ok('a failure no other model could fix is the model\'s own, as it said it', !!f && f.message === '400 invalid argument: the request body is wrong' && bad.calls.length === 1);
  const stop = new AbortController();
  stop.abort();
  const stopped = run(W, 'cloud:gemini:gemini-3.8-flash', { 'cloud:gemini:gemini-3.8-flash': Object.assign(new Error('aborted'), { name: 'AbortError' }) });
  const g = await error(stopped.turn({ signal: stop.signal }));
  ok('pressing Stop ends the run at once, with nothing said and nothing else asked', !!g && g.name === 'AbortError' && stopped.calls.length === 1 && stopped.told.length === 0);
}

console.log('\nThe message when no model could answer:');
{
  const W = world();
  const R = W.HCCodeRouter;
  const label = (v) => ({ a: 'Alpha', b: 'Beta', c: 'Gamma' }[v] || v);
  const kindOf = W.HCModelRoutes.failureKind, reasonOf = W.HCModelRoutes.reasonText;
  ok('one failure is nobody\'s to explain: it is thrown as it was', R.explain({ hops: [{ model: 'a', error: new Error('x') }], label, kindOf, reasonOf }) === null && R.explain({ hops: [], label, kindOf, reasonOf }) === null);
  const text = R.explain({ hops: [{ model: 'a', error: new Error('Error: 429 slow down') }, { model: 'b', error: new Error('503 overloaded') }, { model: 'c', error: new Error('model not found') }], label, kindOf, reasonOf });
  ok('the first is quoted, the rest named with a reason', /^Alpha did not answer: 429 slow down\. No other model you have set up could take over: Beta \(the provider is overloaded\); Gamma \(the provider says this model is gone\)\. Pick another model, or put right the account named first\.$/.test(text), text);
  const grouped = R.explain({ hops: [{ model: 'a', error: new Error('Provider server error (504). Try again shortly.') }, { model: 'b', error: new Error('429 quota exceeded') }, { model: 'c', error: new Error('401 invalid key') }, { model: 'd', error: new Error('429 quota exceeded') }], label, kindOf, reasonOf });
  ok('those that failed for the same reason are named together, once', /Beta and d \(this account is out of quota\); Gamma \(the key was refused\)\./.test(grouped), grouped);
  ok('a passing trouble at the provider says to try again in a moment, and does not say it twice', /^Alpha did not answer: Provider server error \(504\)\. /.test(grouped) && /try again in a moment, or pick another model\.$/.test(grouped) && (grouped.match(/try again/gi) || []).length === 1, grouped);
  const many = R.explain({ hops: Array.from({ length: 9 }, (_, i) => ({ model: `m${i}`, error: new Error('429') })), label, kindOf, reasonOf });
  ok('a long list is cut: three named, then how many more', /m1, m2, m3 and 5 more/.test(many) && !/m4/.test(many), many);
  ok('names are listed as a sentence lists them', R.listed(['A']) === 'A' && R.listed(['A', 'B']) === 'A and B' && R.listed(['A', 'B', 'C']) === 'A, B and C' && R.listed([]) === '');
  ok('an error after the run changed files says what it made is kept, each file once', R.keptNote(['index.html', 'style.css', 'index.html']) === 'What it changed before this is kept: index.html and style.css. Send a message to carry on from there.');
  ok('and says nothing when it changed nothing', R.keptNote([]) === '' && R.keptNote(null) === '');
  const long = R.explain({ hops: [{ model: 'a', error: new Error('word '.repeat(200)) }, { model: 'b', error: new Error('x') }], label, kindOf, reasonOf });
  ok('what the first said is cut to a sentence or two, not a page', long.length < 600, String(long.length));
}

console.log('\nThe Coder is wired to it:');
{
  const modeSrc = (readFileSync(join(here, '..', '..', 'src', 'modes', 'code', 'mode.js'), 'utf8') + '\n' + readFileSync(join(here, '..', '..', 'src', 'js', 'agent-loop.js'), 'utf8'))   /* HashGentic: the mode and its loop */;
  ok('an error that ends a run says which files it had changed are kept, unless the person stopped it', /ui\.error\(e, signal\?\.aborted \? '' : window\.HCCodeRouter\.keptNote\(proof \? proof\.changed\.map\(baseName\) : \[\]\)\);/.test(modeSrc) && /error: \(e, kept\) => \{/.test(modeSrc) && /\$\{kept \? `<br><br>\$\{esc\(kept\)\}` : ''\}/.test(modeSrc));
  const mode = (src('modes', 'code', 'mode.js') + '\n' + src('js', 'agent-loop.js'))   /* HashGentic: the mode and its loop */;
  ok('the run is routed by the shared routing, with the model chosen first', /window\.HCCodeRouter\.create\(\{/.test(mode) && /failover: window\.HCChatFailover, routes: window\.HCModelRoutes/.test(mode));
  ok('the panel keeps no list of providers or chain of its own', !/ROUTER_FALLBACKS|buildRouterChain|sortChainByQuality|_routerStreaks|withFallbacks/.test(mode));
  ok('each run starts again from the model chosen', /routing = null;[^\n]*\/\/ each run starts again from the model chosen/.test(mode));
  ok('a move and a model found gone are said in the conversation and the trace', /routeNotice = \(text\) => \{[\s\S]{0,260}cdrTraceAdd\('Model', text, 'warn'\)[\s\S]{0,200}HCCodeSteps\.add\(activeContentEl/.test(mode));
  ok('the picker stops offering a model that is gone', /isRetired\(opt\.value\)/.test(mode) && /populateModelPicker\(\)/.test(mode));
  const boot = src('boot.js');
  const routerSrc = src('js', 'code', 'router.js');
  ok('the router loads before the panel, and uses the shared rules only as they are handed to it', boot.indexOf("'/js/code/router.js'") > -1 && boot.indexOf("'/js/code/router.js'") < boot.indexOf("'/js/app.js'") && !/window\.(HCChatFailover|HCModelRoutes)/.test(routerSrc));
  ok('a model that cannot read pictures is told in plain words where each one was, and the run goes on', !/PDF page images/.test(src('js', 'app.js')) && /HCAgentShape\.withPictures\(messages, textMessages, HCProviders\.readsImages\(provider, model\)/.test(src('js', 'app.js')) && /cannot see pictures, so it was not sent/.test(src('js', 'agent-shape.js')));
  ok('this check is part of npm run check', /npm run check:code-router/.test(readFileSync(join(here, '..', '..', 'package.json'), 'utf8')));
}

console.log('\nNo code changes the model a person chose, mid-conversation, by choice:');
{
  const mode = src('modes', 'code', 'mode.js'), loop = src('js', 'agent-loop.js');
  const sets = [...mode.matchAll(/^.*\bcoderModel = .*$/gm)].map((m) => m[0]);
  const assigned = (mode.replace(/\blet coderModel\s*=\s*null;/, '').match(/\bcoderModel\s*=(?!=)/g) || []).length;   // each assignment after its one declaration, however many share a line
  ok('the model is set in two places only: the person picking one, and the picker restored after a restart', assigned === 2 && sets.length === 2 && /coderModel = modelPicker\.value \|\| null; cdrSavePrefs\(\{ model: coderModel \|\| '' \}\);/.test(sets[0]) && /const wanted = coderModel \|\| cdrPrefs\(\)\.model \|\| null; coderModel = wanted && /.test(sets[1]), sets.join('\n'));
  ok('the loop never sets it, and reads it again at every call so a pick mid-run is the one used', !/coderModel\s*=(?!=)/.test(loop) && !/\bcoderModel\b/.test(loop));
  ok('a model that took over on a failure is the run\'s alone: the next run starts again from the one chosen', /startRun clears it, so the next\n\s*\/\/ run starts again from the model chosen\./.test(mode));
}

console.log(`\n${pass} passed, ${fail} failed  (src/js/code/router.js)`);
process.exit(fail ? 1 : 0);
