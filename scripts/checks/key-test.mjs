// ==============================================================
// The Test button beside a key
//
// Loads the REAL src/js/key-test.js with stand-in servers. Holds the one
// thing the button is for: a wrong key never passes. Most of these servers
// answer the way the real one does to a key that was made up; the list of who
// gives a model list to anybody is what makes that worth writing down.
//
// Run with: npm run check:key-test
// ==============================================================
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const src = (...p) => readFileSync(join(here, '..', '..', 'src', ...p), 'utf8');
const sandbox = { window: {}, URL };
vm.createContext(sandbox);
for (const f of ['providers.js', 'cloud-model-fetch.js', 'key-test.js']) vm.runInContext(src('js', f), sandbox, { filename: f });
vm.runInContext(src('data', 'cloud-models.js'), sandbox, { filename: 'cloud-models.js' });
const { HCKeyTest: T, HCProviders: P, HCCloudModelFetch: F, HCCloudModels: C } = sandbox.window;

let pass = 0, fail = 0;
function ok(label, cond, detail = '') {
  if (cond === true) { pass++; console.log(`  ok    ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`); }
}

const app = src('js', 'app.js');
// The rows the app really uses, read out of it.
const table = /const API_PROVIDERS = (\[[\s\S]*?\n {2}\]);/.exec(app);
const ROWS = vm.runInNewContext(table[1]);
const row = (id) => ROWS.find((r) => r.id === id);

const reply = (status, body = '') => ({ ok: status >= 200 && status < 300, status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)), json: async () => (typeof body === 'string' ? JSON.parse(body) : body) });
/** A tester whose servers are `web(url, init)` and `native(via, route, options)`. */
function rig({ web = () => reply(500), native = () => reply(500), moonshot = async () => 'api.moonshot.ai' } = {}) {
  const sent = [];
  const t = T.create({
    fetch: async (url, init) => { sent.push({ url, init }); return web(url, init); },
    bridge: async (via, route, o) => { sent.push({ via, route, ...o }); return native(via, route, o); },
    signal: (ms) => ms, bridgeFor: P.bridgeFor, httpError: P.cloudHttpError, moonshot,
    chatModels: (p, ids) => F.chatIds(p, ids, (C.CLOUD_FALLBACK[p] || []).map((m) => m.value)),
  });
  return { t, sent };
}
const list = (...ids) => reply(200, { data: ids.map((id) => ({ id })) });

console.log('Every provider in Settings can tell a wrong key:');
{
  ok('the rows were read out of the app', ROWS.length >= 21, String(ROWS.length));
  const untested = ROWS.filter((r) => !r.testUrl && !r.empty && !['moonshot', 'bridge'].includes(r.auth)).map((r) => r.id);
  ok('none is passed without being asked', untested.length === 0, untested.join());
  // Each of these answered 200 to a key that was made up.
  const open = ['https://router.huggingface.co/v1/models', 'https://api.novita.ai/v3/openai/models', 'https://api.venice.ai/api/v1/models', 'https://api.aimlapi.com/v1/models', 'https://openrouter.ai/api/v1/models'];
  const fooled = ROWS.filter((r) => open.includes(String(r.testUrl).split('?')[0])).map((r) => r.id);
  ok('none is asked for a list that is given to anybody', fooled.length === 0, fooled.join());
  ok('SambaNova and NVIDIA, whose lists are given to anybody too, are sent an empty question', row('samba').empty === true && row('nvidia').empty === true);
  const hosts = ROWS.filter((r) => r.testUrl).filter((r) => !P.allHosts().includes(new URL(r.testUrl).origin) && r.id !== 'gemini').map((r) => r.id);
  ok('each address is on a host the app already calls for that provider', hosts.length === 0, hosts.join());
  for (const r of ROWS.filter((x) => x.testUrl)) {
    const bad = rig({ web: () => reply(401, { error: { message: 'Invalid key' } }) });
    const got = await bad.t.test(r, 'wrong');
    if (got.ok || !got.error) ok(`${r.id} refuses a wrong key`, false, JSON.stringify(got));
  }
  ok('and each that is asked from the page fails when its server says 401', true);
}

console.log('\nAn empty question proves a key without running a model:');
{
  const wrong = rig({ web: () => reply(401, '{"error":"Invalid username or password."}') });
  ok('a wrong key is refused', (await wrong.t.test(row('huggingface'), 'hf_x')).ok === false);
  const s = wrong.sent[0];
  ok('what is sent holds no model and no message', s.init.method === 'POST' && s.init.body === '{}' && s.url === 'https://router.huggingface.co/v1/chat/completions', JSON.stringify(s));
  ok('the key goes in a header, never in the address, with no referrer', s.init.headers.Authorization === 'Bearer hf_x' && !s.url.includes('hf_x') && s.init.referrerPolicy === 'no-referrer');
  const right = rig({ web: () => reply(400, '{"error":"model is required"}') });
  ok('a complaint about the question means the key was let in', (await right.t.test(row('huggingface'), 'hf_y')).ok === true);
  ok('... and the same from a service that says 422', (await rig({ web: () => reply(422, '{}') }).t.test(row('novita'), 'k')).ok === true);
  const about = rig({ web: () => reply(400, '{"error":"Incorrect API key provided"}') });
  ok('a 400 that is about the key is a refusal', (await about.t.test(row('novita'), 'k')).ok === false);
  ok('... in either order of words', T.keyAccepted(400, 'API key not valid. Please pass a valid API key.') === false && T.keyAccepted(400, 'invalid token') === false && T.keyAccepted(400, 'max_tokens is required') === true);
  const poor = await rig({ web: () => reply(402, '{"error":"You have exceeded your monthly included credits"}') }).t.test(row('huggingface'), 'k');
  ok('no credit is said as that, not as a wrong key', poor.ok === false && /no credit/i.test(poor.error) && !/rejected the API key/.test(poor.error));
  const many = rig({ web: () => reply(401, '{"message":"This request requires a valid API key."}') });
  ok('AI/ML API refuses a wrong key, asked with an empty question that runs nothing', (await many.t.test(row('aimlapi'), 'k')).ok === false && many.sent.length === 1 && many.sent[0].init.body === '{}' && many.sent[0].url === 'https://api.aimlapi.com/v1/chat/completions');
  const spent = await rig({ web: () => reply(403, '{"message":"You\'ve run out of credits. Please top up your balance."}') }).t.test(row('aimlapi'), 'k');
  ok('... and says no credit when that is the reason', spent.ok === false && /no credit left/i.test(spent.error), spent.error);
  const lost = await rig({ web: () => reply(404, 'nothing here') }).t.test(row('novita'), 'k');
  ok('an address that is not there proves nothing, and the person is told so', lost.ok === false && /did not say whether this key is right/.test(lost.error), lost.error);
  const down = await rig({ web: () => reply(503, '') }).t.test(row('huggingface'), 'k');
  ok('a server in trouble does not pass a key', down.ok === false && /overloaded/i.test(down.error));
}

console.log('\nThe two reached through the app:');
{
  const nv = (status) => (via, route, o) => (route === 'models' ? list('nvidia/nv-embedqa-1b', 'vendor/starcoder', 'z-ai/glm-5.3-flash', 'google/gemma-3-12b-it') : reply(typeof status === 'function' ? status(JSON.parse(o.body).model) : status, 'x'));
  const wrong = rig({ native: nv(403) });
  const got = await wrong.t.test(row('nvidia'), 'nvapi-x');
  ok('a list that arrives does not pass a wrong key', got.ok === false && /rejected the API key/.test(got.error), JSON.stringify(got));
  const body = JSON.parse(wrong.sent[1].body);
  ok('the question names a listed model that holds a conversation, one the app offers first', wrong.sent[1].route === 'chat' && body.model === 'z-ai/glm-5.3-flash', JSON.stringify(body));
  ok('... with no message in it, and room for one token at most', Array.isArray(body.messages) && body.messages.length === 0 && body.max_tokens === 1);
  ok('a right key passes', (await rig({ native: nv(400) }).t.test(row('nvidia'), 'k')).ok === true);
  const skip = rig({ native: nv((m) => (m === 'z-ai/glm-5.3-flash' ? 404 : 403)) });
  ok('a listed model it will not serve is passed over for the next', (await skip.t.test(row('nvidia'), 'k')).ok === false && skip.sent.length === 3);
  const none = rig({ native: nv(404) });
  const r = await none.t.test(row('nvidia'), 'k');
  ok(`after ${T.MODELS_TRIED} at most it says it could not tell`, r.ok === false && /did not say/.test(r.error) && none.sent.length <= 1 + T.MODELS_TRIED);
  const off = await rig({ native: () => reply(503, '') }).t.test(row('samba'), 'k');
  ok('a list that does not arrive is a failure', off.ok === false);
  const cf = rig({ native: () => reply(200, { result: [] }) });
  ok('Cloudflare, whose list needs the key, is asked for that alone', (await cf.t.test(row('cloudflare'), 'k')).ok === true && cf.sent.length === 1);
  const thrown = await rig({ native: () => { throw new Error('offline'); } }).t.test(row('samba'), 'k');
  ok('a request that cannot be sent is a failure, with its reason', thrown.ok === false && thrown.error === 'offline');
}

console.log('\nThe rest:');
{
  const a = rig({ web: () => reply(401, { error: { message: 'invalid x-api-key' } }) });
  ok('Anthropic is asked too, with its own headers', (await a.t.test(row('anthropic'), 'sk')).ok === false && a.sent[0].init.headers['x-api-key'] === 'sk' && a.sent[0].init.headers['anthropic-dangerous-direct-browser-access'] === 'true');
  const g = rig({ web: () => reply(200, {}) });
  ok('Google\'s key goes in its own header', (await g.t.test(row('gemini'), 'AI')).ok === true && g.sent[0].init.headers['x-goog-api-key'] === 'AI' && !('Authorization' in g.sent[0].init.headers));
  ok('Kimi says which address answered', /api\.moonshot\.ai/.test((await rig().t.test(row('moonshot'), 'sk-x')).note));
  ok('... and fails when both refuse', (await rig({ moonshot: async () => { throw new Error('refused'); } }).t.test(row('moonshot'), 'sk-x')).ok === false);
  const empty = rig();
  ok('no key, nothing sent', (await empty.t.test(row('groq'), '  ')).ok === false && empty.sent.length === 0);
}

console.log('\nThe dot beside a key:');
{
  let status = 401;
  const { t } = rig({ web: () => reply(status, '') });
  const g = row('groq');
  ok('none for no key, green for one not tested', t.dot(g, '') === '' && t.dot(g, 'a') === 'ok');
  await t.test(g, 'a');
  ok('red after it failed, whenever Settings is opened again', t.dot(g, 'a') === 'err' && t.dot(g, ' a ') === 'err');
  ok('... until another key is typed', t.dot(g, 'b') === 'ok');
  status = 200; await t.test(g, 'a');
  ok('... or it passes', t.dot(g, 'a') === 'ok');
}

console.log('\nThe app uses it:');
{
  ok('the button tests what is in the box', /const res = await keyTest\.test\(p, input\.value\);/.test(app) && /dot\.className = "api-key-dot " \+ keyTest\.dot\(p, input\.value\);/.test(app));
  ok('no other test of a key is left in app.js', !/testProviderConnection|Key present — test/.test(app));
  const boot = src('boot.js');
  ok('it loads before the app', boot.indexOf("'/js/key-test.js'") > 0 && boot.indexOf("'/js/key-test.js'") < boot.indexOf("'/js/app.js'"));
  ok('it is part of npm run check', /npm run check:key-test/.test(readFileSync(join(here, '..', '..', 'package.json'), 'utf8')));
}

console.log(`\n${pass} passed, ${fail} failed  (src/js/key-test.js)`);
process.exit(fail ? 1 : 0);
