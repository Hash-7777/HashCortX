// ==============================================================
// Cloud provider checks
//
// Loads the REAL src/js/providers.js, and reads the real Content Security
// Policy out of src-tauri/tauri.conf.json.
//
// The check that earns this file: every endpoint the page calls must be
// inside the CSP's connect-src list — and the three the app sends for itself
// must not be. If it is not, the request is blocked by
// the webview — not with an error naming the policy, but as a failed fetch
// that the app reports as the provider being unreachable. That is a very
// convincing way to look broken, and nothing else in the repository would
// catch it before a user did.
//
// It also checks the reverse: every provider the settings screen offers must
// exist in the table, so adding a provider to the UI and forgetting the
// endpoint fails here rather than at runtime.
//
// Run with: npm run check:providers
// ==============================================================
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');

const src = readFileSync(join(root, 'src', 'js', 'providers.js'), 'utf8');
const sandbox = { window: {}, URL };
vm.createContext(sandbox);
vm.runInContext(src, sandbox, { filename: 'providers.js' });
const P = sandbox.window.HCProviders;

let pass = 0;
let fail = 0;
function ok(label, cond, detail = '') {
  if (cond) { pass++; console.log(`  ok    ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`); }
}

// ── The CSP, read from the real config ───────────────────────────────────────
const conf = readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8');
const cspLine = /"csp"\s*:\s*"([^"]+)"/.exec(conf);
const connectSrc = cspLine
  ? (/connect-src ([^;"]+)/.exec(cspLine[1])?.[1] || '').trim().split(/\s+/)
  : [];

console.log('\nThe policy was found and read:');
ok('tauri.conf.json has a csp', !!cspLine);
ok('it has a connect-src list', connectSrc.length > 0, `${connectSrc.length} entries`);

function cspAllows(origin) {
  const { protocol, hostname } = new URL(origin);
  return connectSrc.some((entry) => {
    if (entry === "'self'" || entry === '*') return entry === '*';
    let e = entry;
    if (!/^[a-z]+:/.test(e)) e = `${protocol}//${e}`;
    let parsed;
    try { parsed = new URL(e); } catch { return false; }
    if (parsed.protocol !== protocol) return false;
    if (parsed.hostname === hostname) return true;
    // A wildcard entry such as http://*:11434 matches any host on that port.
    if (parsed.hostname === '*') return true;
    if (parsed.hostname.startsWith('*.')) return hostname.endsWith(parsed.hostname.slice(1));
    return false;
  });
}

console.log('\nEvery provider endpoint is inside connect-src:');
for (const origin of P.allHosts()) {
  ok(`reachable: ${origin}`, cspAllows(origin),
    'the webview would block this — add it to connect-src in tauri.conf.json');
}

console.log('\nEvery provider the settings screen offers is in the table:');
{
  // Read the list the UI actually builds from, rather than a copy of it.
  const app = readFileSync(join(root, 'src', 'js', 'app.js'), 'utf8');
  const block = /const API_PROVIDERS = \[([\s\S]*?)\n  \];/.exec(app);
  ok('API_PROVIDERS was found in app.js', !!block);
  const offered = block ? [...block[1].matchAll(/\{\s*id:\s*"([a-z]+)"/g)].map(m => m[1]) : [];
  ok('it lists providers', offered.length > 0, `${offered.length} found`);
  for (const id of offered) {
    ok(`in the table: ${id}`, !!P.get(id), 'the settings screen offers it but nothing knows its endpoint');
  }
}

console.log('\nEvery entry in the table is complete:');
for (const [id, p] of Object.entries(P.PROVIDERS)) {
  ok(`${id} has a label`, typeof p.label === 'string' && p.label.length > 0);
  ok(`${id} says how it authenticates`, ['bearer', 'anthropic', 'google'].includes(p.auth), `got ${p.auth}`);
  ok(`${id} names somewhere to reach it`, !!(p.chatUrl || p.host || (p.hosts && p.hosts.length) || p.bridge));
  if (p.chatUrl) ok(`${id} uses https`, new URL(p.chatUrl).protocol === 'https:');
}

// ── The providers the app sends for itself ───────────────────────────────
// Their servers refuse a web page, so src-tauri/src/commands/provider.rs sends
// their requests to a fixed table of addresses. The page must have no way to
// build one of those requests itself, and the policy must not grant their
// hosts: the page never calls them, and a granted host with no caller is reach
// for no feature.
const rust = readFileSync(join(root, 'src-tauri', 'src', 'commands', 'provider.rs'), 'utf8');
const rustRows = [...rust.matchAll(/\("([a-z-]+)", "([a-z]+)"\) => Some\("(https:\/\/[^"]+)"\)/g)]
  .map((m) => ({ provider: m[1], route: m[2], url: m[3] }));
// Cloudflare is not in that table and cannot be: its account id is part of the
// path, so its two addresses are built from a template beside it. Read from
// there, and checked below for the one thing that makes that safe — that the
// id is held to thirty-two hex digits before it goes anywhere near a URL.
const cfRows = [...rust.matchAll(/"([a-z]+)" => "(ai\/[^"]+)"/g)]
  .map((m) => ({ provider: 'cloudflare', route: m[1], url: `https://api.cloudflare.com/client/v4/accounts/<account>/${m[2]}` }));
console.log('\nThe one address with a piece that comes from the caller:');
{
  // Cloudflare puts the account id in the path, so one segment of one address
  // is not written in the source. This is what keeps that from being a hole.
  ok('the account id is checked before it is used', /fn check_account/.test(rust));
  ok('it must be exactly thirty-two characters', /account\.len\(\) == 32/.test(rust));
  ok('and every one of them a hex digit', /is_ascii_digit\(\) \|\| \(b'a'\.\.=b'f'\)/.test(rust));
  ok('the host and the rest of the path are still written in the source',
    /https:\/\/api\.cloudflare\.com\/client\/v4\/accounts\/\{account\}\//.test(rust));
  ok('a bad id refuses the request rather than sending it',
    /if let Err\(e\) = check_account\(&account\)[\s\S]{0,80}return fail\(e\)/.test(rust));
  ok('the account is ignored for every other provider',
    /if provider == "cloudflare"[\s\S]{0,600}\} else \{[\s\S]{0,200}endpoint\(&provider, &route\)/.test(rust));
  ok('Cloudflare is not in the fixed table', !rustRows.some((r) => r.provider === 'cloudflare'));
  ok('and its two routes were read from the template', cfRows.length === 2, `${cfRows.length} rows`);
}

console.log('\nThe providers the app sends for itself:');
{
  ok('the fixed table was read out of provider.rs', rustRows.length >= 6, `${rustRows.length} rows`);
  const bridged = Object.entries(P.PROVIDERS).filter(([, p]) => p.bridge);
  ok('SambaNova, NVIDIA and Cloudflare are among them', bridged.map(([id]) => id).sort().join() === 'cloudflare,nvidia,samba');
  const inRust = new Set([...rustRows, ...cfRows].map((r) => r.provider));
  const allRows = [...rustRows, ...cfRows];
  for (const [id, p] of bridged) {
    ok(`${id} names a route the app really has`, inRust.has(p.bridge) &&
      allRows.some((r) => r.provider === p.bridge && r.route === 'chat') &&
      allRows.some((r) => r.provider === p.bridge && r.route === 'models'));
    ok(`${id} gives the page no address to fetch`, !p.chatUrl && !p.host && !p.hosts);
    let threw = false;
    try { P.requestFor(id, 'k'); } catch { threw = true; }
    ok(`${id} cannot be turned into a page request by mistake`, threw);
  }
  // Every route the Rust table has is one something here asks for.
  const asked = new Set([...bridged.map(([, p]) => p.bridge), P.bridgeFor('moonshot', 'sk-kimi-x')]);
  ok('every provider in the Rust table is one the app sends for', [...inRust].every((r) => asked.has(r)),
    [...inRust].filter((r) => !asked.has(r)).join(', '));
  for (const row of rustRows) {
    ok(`not granted to the page: ${new URL(row.url).origin}`, !cspAllows(new URL(row.url).origin),
      'the page never calls this host; remove it from connect-src');
  }
  ok('SambaNova always goes through the app', P.bridgeFor('samba', 'anything') === 'samba');
  ok('NVIDIA always goes through the app', P.bridgeFor('nvidia', '') === 'nvidia');
  ok('a Kimi Code key goes through the app', P.bridgeFor('moonshot', 'sk-kimi-abc') === 'kimi-code');
  ok('a Moonshot platform key does not', P.bridgeFor('moonshot', 'sk-abcdef') === null);
  ok('nor does any other provider', ['groq', 'openai', 'anthropic', 'gemini', 'openrouter', 'mistral', 'deepseek', 'cerebras']
    .every((p) => P.bridgeFor(p, 'sk-kimi-abc') === null));
  ok('nor one nobody knows', P.bridgeFor('nope', 'k') === null);
}

console.log('\nA request with no key says whose key and where to get one:');
{
  ok('it names the provider', /^Groq API key missing/.test(P.keyMissing('groq')));
  ok('and where its keys are made', /console\.groq\.com/.test(P.keyMissing('nvidia') + P.keyMissing('groq')) && /build\.nvidia\.com/.test(P.keyMissing('nvidia')));
  ok('a provider nobody listed is still named', /^nope API key missing/.test(P.keyMissing('nope')));
}

console.log('\nPictures go only to models that read them:');
{
  const sees = (p, id) => P.readsImages(p, id) === true;
  const blind = (p, id) => P.readsImages(p, id) === false;
  ok('every Claude model since the third generation', sees('anthropic', 'claude-sonnet-5') && sees('anthropic', 'claude-3-haiku-20240307') && blind('anthropic', 'claude-instant-1.2'));
  ok('every Gemini model, and Gemma 3 but not its smallest size', sees('gemini', 'gemini-3-flash') && sees('gemini', 'gemma-3-27b-it') && blind('gemini', 'gemma-3-1b-it') && blind('gemini', 'gemma-2-9b-it'));
  ok('the OpenAI models that take pictures', ['gpt-4o', 'gpt-4o-mini', 'gpt-4.1-nano', 'gpt-5', 'gpt-5-mini', 'o1', 'o3', 'o4-mini', 'chatgpt-4o-latest', 'gpt-4-turbo'].every((id) => sees('openai', id)));
  ok('... every GPT-6, and not the cyber ones', ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna', 'gpt-10-x'].every((id) => sees('openai', id)) && blind('openai', 'gpt-6.2-cyber') && sees('openrouter', 'openai/gpt-6-luna'));
  ok('...and not the ones that read words only', ['gpt-3.5-turbo', 'gpt-4', 'gpt-oss-120b', 'o1-mini', 'o3-mini'].every((id) => blind('openai', id)));
  ok('DeepSeek Flash, and none of the other DeepSeek models', sees('deepseek', 'deepseek-flash') && sees('deepseek', 'deepseek-v4-flash-vision-exp') && blind('deepseek', 'deepseek-v4-pro') && blind('deepseek', 'deepseek-chat') && blind('deepseek', 'deepseek-reasoner'));
  ok('Grok 4 and the Grok vision models, not Grok 3 or the code model', sees('xai', 'grok-4') && sees('xai', 'grok-4-fast-reasoning') && sees('xai', 'grok-2-vision-1212') && blind('xai', 'grok-3') && blind('xai', 'grok-code-fast-1'));
  ok('whoever serves them, models named as seeing', [['groq', 'meta-llama/llama-4-scout-17b-16e-instruct'], ['nvidia', 'meta/llama-3.2-11b-vision-instruct'], ['nvidia', 'nvidia/nemotron-nano-12b-v2-vl'], ['qwen', 'qwen2.5-vl-72b-instruct'], ['qwen', 'qvq-max'], ['zai', 'glm-4.5v'], ['mistral', 'pixtral-large-latest'], ['together', 'Qwen/Qwen2.5-VL-72B-Instruct'], ['samba', 'Llama-4-Maverick-17B-128E-Instruct'], ['cloudflare', '@cf/llava-hf/llava-1.5-7b-hf']].every(([p, id]) => sees(p, id)));
  ok('...and words only for a model whose name says nothing of pictures', [['groq', 'llama-3.3-70b-versatile'], ['nvidia', 'meta/llama-3.1-405b-instruct'], ['cerebras', 'qwen-3-32b'], ['zai', 'glm-4.6'], ['mistral', 'mistral-large-latest'], ['moonshot', 'kimi-k2-0905-preview'], ['openrouter', 'some/model']].every(([p, id]) => blind(p, id)));
  ok('a reseller\'s id is read by its maker\'s naming', sees('openrouter', 'openai/gpt-4o') && sees('openrouter', 'anthropic/claude-sonnet-4.5') && sees('openrouter', 'google/gemini-2.5-flash') && sees('nvidia', 'deepseek/deepseek-flash') && blind('openrouter', 'openai/gpt-oss-120b') && blind('openrouter', 'deepseek/deepseek-v4-pro'));
  ok('a version number is not read as a vision model', blind('together', 'some-model-v1') && blind('nvidia', 'nvidia/llama-3.1-nemotron-70b-instruct'));

  // What a provider's own list said comes first, both ways.
  const said = new Map([['cloud:openrouter:some/model', true], ['cloud:mistral:pixtral-large-latest', false]]);
  const before = sandbox.window.HCModelLimits;
  sandbox.window.HCModelLimits = { seesOf: (v) => said.get(v) };
  ok('a model its provider\'s list says sees, sees', sees('openrouter', 'some/model'));
  ok('a model its provider\'s list says does not, does not, whatever its name', blind('mistral', 'pixtral-large-latest'));
  ok('a model no list spoke of falls back to its name', sees('openai', 'gpt-4o') && blind('openai', 'gpt-3.5-turbo'));
  sandbox.window.HCModelLimits = before;
}

console.log('\nHeaders carry the key the way each provider expects:');
{
  const bearer = P.headersFor('groq', 'KEY123');
  ok('bearer providers send Authorization', bearer.Authorization === 'Bearer KEY123');
  ok('and a JSON content type', bearer['Content-Type'] === 'application/json');

  const anthropic = P.headersFor('anthropic', 'KEY123');
  ok('anthropic sends x-api-key, not Authorization', anthropic['x-api-key'] === 'KEY123' && !anthropic.Authorization);
  ok('anthropic sends its required version header', !!anthropic['anthropic-version']);

  const gemini = P.headersFor('gemini', 'KEY123');
  ok('a query-auth provider puts no key in the headers',
    !gemini.Authorization && !gemini['x-api-key'] && !JSON.stringify(gemini).includes('KEY123'));

  const router = P.headersFor('openrouter', 'KEY123');
  ok('openrouter keeps its attribution headers', router['X-Title'] === 'HashCortx' && !!router['HTTP-Referer']);

  const aiml = P.requestFor('aimlapi', 'KEY123');
  ok('AI/ML API is asked at its own host, with the key as a bearer token', new URL(aiml.url).host === 'api.aimlapi.com' && aiml.url === 'https://api.aimlapi.com/v1/chat/completions' && aiml.headers.Authorization === 'Bearer KEY123');
  ok('... and sends nothing beyond the key and the content type', Object.keys(aiml.headers).sort().join() === 'Authorization,Content-Type');
  ok('... while no other provider\'s request goes to its host', Object.entries(P.PROVIDERS).filter(([id]) => id !== 'aimlapi').every(([, p]) => !String(p.chatUrl || p.host || '').includes('aimlapi')));
}

console.log('\nAn unknown provider fails loudly rather than plausibly:');
{
  let threw = false;
  try { P.headersFor('nope', 'k'); } catch { threw = true; }
  ok('headersFor throws', threw);
  threw = false;
  try { P.requestFor('nope', 'k'); } catch { threw = true; }
  ok('requestFor throws', threw);
  threw = false;
  // Gemini builds its own URL; asking for a ready-made one is a mistake worth
  // reporting rather than papering over.
  try { P.requestFor('gemini', 'k'); } catch { threw = true; }
  ok('requestFor refuses a provider that builds its own URL', threw);
  ok('get() returns null for an unknown provider', P.get('nope') === null);
}

console.log('\nA ready-made request has both halves:');
{
  const r = P.requestFor('openai', 'KEY123');
  ok('it has the endpoint', r.url === 'https://api.openai.com/v1/chat/completions');
  ok('it has the headers', r.headers.Authorization === 'Bearer KEY123');
}

console.log('\nMoonshot answers on two hosts, and the order matters:');
{
  ok('both OpenAI-compatible bases are listed', P.MOONSHOT_API_BASES.length === 2);
  ok('every base is https', P.MOONSHOT_API_BASES.every((b) => b.startsWith('https://')));
  ok('all of them are inside connect-src', P.MOONSHOT_API_BASES.every((b) => cspAllows(new URL(b).origin)));
  // api.kimi.com/v1 and api.kimi.ai/v1 answer 404 and refuse a page; they sat
  // at the front of this list, so every request began with two failures.
  ok('neither host that has no API is tried', !P.MOONSHOT_API_BASES.some((b) => /kimi\.(com|ai)/.test(b)));

  const base = P.MOONSHOT_API_BASES[1];
  const ordered = P.orderedMoonshotBases(base);
  ok('a base that worked before is tried first', ordered[0] === base);
  ok('and the rest still follow it', ordered.length === P.MOONSHOT_API_BASES.length);
  ok('no base is lost or repeated', new Set(ordered).size === P.MOONSHOT_API_BASES.length);
  ok('with nothing remembered, the default order stands',
    P.orderedMoonshotBases(null)[0] === P.MOONSHOT_API_BASES[0]);
  ok('a remembered base that is not one of ours is ignored',
    P.orderedMoonshotBases('https://elsewhere.example/v1')[0] === P.MOONSHOT_API_BASES[0]);
}

console.log('\nA key refused by the wrong platform is not treated as a bad key:');
{
  // kimi.com and the older Moonshot platforms are separate account systems, so
  // a valid key returns 401 on the wrong one. Stopping there would report a
  // working key as broken.
  ok('401 tries the next host', P.shouldTryNextMoonshotEndpoint(401) === true);
  ok('403 tries the next host', P.shouldTryNextMoonshotEndpoint(403) === true);
  ok('404 tries the next host', P.shouldTryNextMoonshotEndpoint(404) === true);
  ok('500 does not — that is the host failing, not the wrong host',
    P.shouldTryNextMoonshotEndpoint(500) === false);
  ok('429 does not — sweeping hosts would just spend the rate limit again',
    P.shouldTryNextMoonshotEndpoint(429) === false);
  ok('200 does not', P.shouldTryNextMoonshotEndpoint(200) === false);
}

console.log('\nA Kimi Code key is recognised, since it works at another address:');
{
  ok('sk-kimi is recognised', P.isKimiCodeKey('sk-kimi-abc123') === true);
  ok('as is the shorter prefix the app has always accepted', P.isKimiCodeKey('sk-ki-abc123') === true);
  ok('whatever the case', P.isKimiCodeKey('SK-KI-ABC') === true);
  ok('and with stray spaces', P.isKimiCodeKey('  sk-ki-abc  ') === true);
  ok('an ordinary Moonshot key is not', P.isKimiCodeKey('sk-abcdef') === false);
  ok('nothing is not', P.isKimiCodeKey('') === false && P.isKimiCodeKey(null) === false);
}

console.log('\nEach host is named the way a user would recognise it:');
{
  ok('moonshot.cn', P.moonshotEndpointLabel('https://api.moonshot.cn/v1') === 'api.moonshot.cn');
  ok('moonshot.ai', P.moonshotEndpointLabel('https://api.moonshot.ai/v1') === 'api.moonshot.ai');
  ok('every base maps to its own label',
    new Set(P.MOONSHOT_API_BASES.map((b) => P.moonshotEndpointLabel(b))).size === P.MOONSHOT_API_BASES.length);
}

console.log('\nMoonshot models are offered newest first, and none is dropped:');
{
  const listed = P.sortMoonshotModelIds(['moonshot-v1-8k', 'kimi-k2.6', 'kimi-k2-thinking']);
  ok('the newest comes first', listed[0] === 'kimi-k2.6');
  ok('the oldest comes last', listed[listed.length - 1] === 'moonshot-v1-8k');
  // A model released after this list was written must still appear.
  const withUnknown = P.sortMoonshotModelIds(['zzz-future-model', 'kimi-k2.6']);
  ok('an unlisted model still appears', withUnknown.includes('zzz-future-model'));
  ok('and sorts after the known ones', withUnknown[1] === 'zzz-future-model');
  ok('nothing is lost', P.sortMoonshotModelIds(['a', 'b', 'c']).length === 3);
  ok('the input is not modified', (() => {
    const input = ['moonshot-v1-8k', 'kimi-k2.6'];
    P.sortMoonshotModelIds(input);
    return input[0] === 'moonshot-v1-8k';
  })());
  ok('an empty list is safe', P.sortMoonshotModelIds([]).length === 0);
  ok('undefined is safe', P.sortMoonshotModelIds(undefined).length === 0);
}

// ── What came back ───────────────────────────────────────────────────────
console.log('\nHow many tokens a provider says it used, whichever way it says it:');
{
  const U = P.usageFrom;
  // The OpenAI spelling, which most providers follow.
  ok('the common spelling is read',
    JSON.stringify(U({ usage: { prompt_tokens: 12, completion_tokens: 5 } })) === '{"input":12,"output":5}');
  ok("Anthropic's is read too",
    JSON.stringify(U({ usage: { input_tokens: 7, output_tokens: 3 } })) === '{"input":7,"output":3}');
  ok("Gemini's is read too",
    JSON.stringify(U({ usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 4 } })) === '{"input":9,"output":4}');
  ok("and the pair Ollama puts on its final object",
    JSON.stringify(U({ prompt_eval_count: 20, eval_count: 6 })) === '{"input":20,"output":6}');

  // These numbers go into a log a SEPARATE application reads. A response that
  // does not report usage must not be recorded as having cost nothing —
  // silence and zero are different, and only one of them is a measurement.
  ok('a response that says nothing about usage reports nothing', U({ choices: [] }) === null);
  ok('and so does an answer that is not an object at all',
    U(null) === null && U('text') === null && U(undefined) === null);
  ok('a genuine zero is still a zero, not silence',
    JSON.stringify(U({ usage: { prompt_tokens: 0, completion_tokens: 0 } })) === '{"input":0,"output":0}');
  // An empty usage object is a provider saying nothing in a longer way.
  ok('an empty usage object falls through rather than reporting nothing used',
    U({ usage: {}, usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 1 } }) !== null);
  ok('half an answer is still read', JSON.stringify(U({ usage: { completion_tokens: 4 } })) === '{"output":4}');
}

console.log('\nWhat somebody is told when a request failed:');
{
  const E = P.cloudHttpError;
  // Almost all of what a person sees on a bad day. A rate limit is not a
  // broken key, and being told the wrong one sends them to regenerate a key
  // that was working.
  const limited = E('groq', 429, '', null);
  ok('a rate limit is named as one', /rate limit/i.test(limited));
  // The single most confusing thing about these providers: a request that
  // FAILED still counts, so retrying a failure spends the budget.
  ok('and says that failed requests count against the quota too',
    /failed requests count/i.test(limited));
  ok('with somewhere to go and look', /console\.groq\.com/.test(limited));
  ok('a stated wait is used when the provider gave one',
    /Try again in 30s/.test(E('groq', 429, '', 30)));
  ok('and a sensible one when it did not', /~60s/.test(E('groq', 429, '', null)));

  const rejected = E('gemini', 401, 'invalid key', null);
  ok('a rejected key says the key was rejected', /rejected the API key/i.test(rejected));
  ok('and does not call it a rate limit', !/rate limit/i.test(rejected));
  ok('and points at where that provider makes keys', /aistudio\.google\.com/.test(rejected));
  ok('what the server said is passed on', /invalid key/.test(rejected));
  ok('403 is treated the same as 401', /rejected the API key/i.test(E('gemini', 403, '', null)));

  ok('a missing model says the model is missing', /model not found/i.test(E('openrouter', 404, '', null)));
  ok('an overloaded provider is not called broken', /overloaded/i.test(E('anthropic', 529, '', null)));
  ok('a server fault is named as theirs', /server error/i.test(E('samba', 500, '', null)));
  ok('and anything else still says which provider and what code',
    /Cerebras error 418/.test(E('cerebras', 418, '', null)));

  // ── An account out of credit ───────────────────────────────────────────
  //
  // The body below is the one a person actually met. 402 had no branch, so it
  // fell to the bottom of the function and the first hundred and twenty
  // characters of that JSON went on screen — braces, a balance field and half
  // a URL — for what is one of the simplest things to say plainly.
  const SPENT = '{"error": {"balance_units":0,"billing_portal_url":"https://cloud.sambanova.ai/plans/billing","code":"insufficient_balance","message":"You have run out of balance units."}}';
  const spent = E('samba', 402, SPENT, null);
  ok('an account with no credit is told so in words', /no credit left/i.test(spent));
  ok('and not called a rate limit', !/rate limit/i.test(spent));
  ok('and not called a bad key', !/rejected the API key/i.test(spent));
  ok('it says waiting will not help', /waiting will not help/i.test(spent));
  ok('and what will — another provider', /another provider/i.test(spent));
  ok('the provider\'s own sentence is passed on', /run out of balance units/.test(spent));
  const orgLimited = E('groq', 413, JSON.stringify({ error: { message: 'Request too large for model `m` in organization `org_example000000` service tier `on_demand` on tokens per minute (TPM): Limit 8000, Requested 14573' } }), null);
  ok('the account\'s own identifiers are taken out of it, and what the limit was is kept', !/org_|organization/.test(orgLimited) && /Limit 8000, Requested 14573/.test(orgLimited));
  ok('but never the JSON it arrived in', !/[{}]|balance_units|"code"/.test(spent));
  ok('nor an address the provider put in its answer', !/https?:\/\//.test(spent),
    'a link from a server rendered into the app reads as something the app said');
  ok('where to go comes from this file instead', /cloud\.sambanova\.ai/.test(spent));
  ok('a 402 from any provider reads the same way',
    /no credit left/i.test(E('openai', 402, '{"error":{"message":"Payment required."}}', null)));
  const spent403 = E('aimlapi', 403, JSON.stringify({ message: "You've run out of credits. Please top up your balance or update your payment method to continue: https://example.com/billing/" }), null);
  ok('no credit answered with 403 is said as that, and not as a wrong key', /no credit left/i.test(spent403) && !/rejected the API key/.test(spent403) && !/https?:/.test(spent403), spent403);
  ok('... while any other 403 is still a refused key', ['', '{"message":"This key has no billing set up"}', '{"message":"Usage policy restriction: account"}'].every((b) => /rejected the API key/.test(E('aimlapi', 403, b, null))));

  // Every other unhandled status went the same way, so the reading is shared.
  ok('an unknown status passes on the sentence, not the JSON',
    E('groq', 418, '{"error":{"message":"I am a teapot"}}', null) === 'Groq error 418: I am a teapot');
  ok('and says just the code when there is no sentence in it',
    E('groq', 418, '{"weird":[1,2,3]}', null) === 'Groq error 418');
  ok('a body that is not JSON at all is still passed on',
    /Service Unavailable/.test(E('groq', 418, 'Service Unavailable', null)));
  // A server fault says so without its body: a 5xx page is noise, and the one
  // useful thing about it is that it is theirs and worth retrying.
  ok('a server fault still says only that', E('groq', 504, 'a whole HTML error page', null) === 'Groq server error (504). Try again shortly.');

  // Every provider the app can talk to must have a name a person recognises
  // and somewhere to look, or the message is worse than no message.
  const named = ['groq', 'gemini', 'openrouter', 'cerebras', 'samba', 'nvidia', 'openai', 'anthropic', 'moonshot', 'deepseek', 'mistral'];
  ok('every provider has a readable name',
    named.every((p) => !new RegExp(`^${p} `).test(E(p, 500, '', null))),
    named.filter((p) => new RegExp(`^${p} `).test(E(p, 500, '', null))).join(', '));
  ok('and somewhere to check its quota',
    named.every((p) => /\w+\.\w+/.test(E(p, 429, '', null))));
  // A provider nobody listed still produces a message rather than "undefined"
  // — it is named by its own identifier, which is worse than a proper label
  // and far better than nothing.
  ok('a provider nobody listed is still named in its message',
    E('something', 500, '', null).startsWith('something')
    && E('something', 418, '', null).startsWith('something'));
  // Every message must name the provider and then say something — either what
  // went wrong or, for a code nobody has a sentence for, the code itself.
  ok('and every status says the provider and then something more',
    [429, 401, 404, 503, 500, 418].every((code) => {
      const message = E('something', code, '', null);
      return message.startsWith('something ') && message.length > 'something '.length + 5;
    }));
  // A wall of provider HTML in an error box helps nobody.
  ok('a long server response is cut down',
    E('groq', 400, 'x'.repeat(5000), null).length < 300);
}

// A failed request's address is printed to the web view's console, and from
// there into any log or report that copies it, so no request the app makes
// may carry a key in its address. Every script the app ships is read.
console.log('\nNo key travels in an address:');
{
  const { readdirSync, statSync } = await import('node:fs');
  const walk = (dir) => readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (n === 'vendor') return [];
    return statSync(p).isDirectory() ? walk(p) : /\.(js|html)$/.test(n) ? [p] : [];
  });
  const found = [];
  for (const file of walk(join(root, 'src'))) {
    readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      if (/[?&](key|api_key|apikey|token|access_token)=\$\{|[?&](key|api_key|apikey)="\s*\+/i.test(line)) found.push(`${file.slice(root.length + 1)}:${i + 1}`);
    });
  }
  ok('no script builds an address with a key in it', found.length === 0, found.join(', '));
}

console.log('\nWhat a refusal says is a sentence or nothing:');
{
  const page = P.cloudHttpError('huggingface', 401, '<!DOCTYPE html><html><head><title>401</title></head></html>');
  ok('a web page sent as an answer is not shown as one', !/DOCTYPE|</.test(page) && /rejected the API key/.test(page), page);
  ok('Kimi lists its newest first', P.sortMoonshotModelIds(['kimi-k2.6', 'zz-new', 'kimi-k3', 'kimi-k3.1-pro']).join() === 'kimi-k3.1-pro,kimi-k3,kimi-k2.6,zz-new');
}

console.log(`\n${pass} passed, ${fail} failed  (src/js/providers.js)`);
process.exit(fail ? 1 : 0);
