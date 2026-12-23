// ==============================================================
// Asking each provider what models it has — checks
//
// Loads the REAL src/js/cloud-model-fetch.js and runs every fetcher against
// recorded answers shaped the way each provider answers, with no network and
// no app around them.
//
// Three things are held here:
//
//  - The whole list is read. Google pages its answer and Anthropic can too;
//    only the first page used to be read.
//  - Each model keeps the limits its list gave — how much it reads, the
//    longest answer it can write, whether it calls tools — because every
//    request to it is sized by them (js/model-limits.js).
//  - A list is cut down to what can hold a conversation through the interface
//    this app uses, and no further. A filter written as "the current
//    generation" empties itself the day the next one ships, silently, so every
//    fetcher is asked about a model from a generation that does not exist yet.
//
// Run with: npm run check:cloud-model-fetch
// ==============================================================
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');

let pass = 0;
let fail = 0;
function ok(label, cond, detail = '') {
  if (cond) { pass++; console.log(`  ok    ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`); }
}

// Answers by address. Set per test; every request is recorded.
let routes = [];
const calls = [];
const respond = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});
const sandbox = {
  window: {},
  fetch: async (url, init = {}) => {
    calls.push({ url: String(url), headers: init.headers || {} });
    for (const [re, answer] of routes) if (re.test(String(url))) return typeof answer === 'function' ? answer(String(url)) : answer;
    return respond(404, { error: { message: 'no such address in this test' } });
  },
};
vm.createContext(sandbox);
vm.runInContext(readFileSync(join(root, 'src', 'js', 'cloud-model-fetch.js'), 'utf8'), sandbox, { filename: 'cloud-model-fetch.js' });

const F = sandbox.window.HCCloudModelFetch.create({
  prettify: (id) => String(id),
  isExcluded: () => false,
  moonshotApi: async (path, key, init) => {
    const res = await sandbox.fetch(`https://api.moonshot.ai/v1${path}`, init());
    return { res };
  },
  sortMoonshotIds: (ids) => ids.slice().sort(),
  kimiCodeKey: (k) => /^sk-ki/.test(k),
  // What the app's own route would answer, by the address provider.rs fixes
  // for each provider — recorded like every other request here.
  bridge: async (provider, route, key) => {
    const at = { samba: 'https://api.sambanova.ai/v1', nvidia: 'https://integrate.api.nvidia.com/v1', 'kimi-code': 'https://api.kimi.com/coding/v1' }[provider];
    bridged.push({ provider, route, key });
    return sandbox.fetch(`${at}/${route}`, {});
  },
});
const bridged = [];
const on = (...pairs) => { routes = pairs; calls.length = 0; };
const ids = (list) => list.map((m) => m.value);
const find = (list, id) => list.find((m) => m.value.endsWith(`:${id}`));

console.log('Every provider the app can reach has a fetcher:');
for (const p of ['groq', 'gemini', 'openrouter', 'cerebras', 'openai', 'anthropic', 'moonshot', 'deepseek', 'mistral', 'samba', 'nvidia']) ok(p, typeof F[p] === 'function');

console.log('\nGroq — limits carried, only chat models kept:');
{
  on([/api\.groq\.com\/openai\/v1\/models$/, respond(200, { data: [
    { id: 'zeta-120b', active: true, context_window: 131072, max_completion_tokens: 65536 },
    { id: 'alpha-99-enormous', active: true, context_window: 262144, max_completion_tokens: 32768 },
    { id: 'retired-one', active: false, context_window: 8192 },
    { id: 'whisper-large-v3', active: true },
    { id: 'meta-llama/llama-prompt-guard-2', active: true },
    { id: 'playai-tts', active: true },
  ] })]);
  const got = await F.groq('k');
  ok('chat models come back, ordered', ids(got).join() === 'cloud:groq:alpha-99-enormous,cloud:groq:zeta-120b');
  ok('each keeps its context and longest answer', find(got, 'zeta-120b').ctx === 131072 && find(got, 'zeta-120b').out === 65536);
  ok('a model Groq marks inactive is left out', !find(got, 'retired-one'));
  ok('speech, guard and voice models are left out', got.length === 2);
  ok('the key goes in the Authorization header', calls[0].headers.Authorization === 'Bearer k');
}

console.log('\nGoogle — every page read, limits carried:');
{
  const model = (id, extra = {}) => ({ name: `models/${id}`, displayName: id.toUpperCase(), supportedGenerationMethods: ['generateContent'], inputTokenLimit: 1048576, outputTokenLimit: 65536, ...extra });
  on([/models\?pageSize=1000$/, respond(200, { models: [model('gemini-2.5-pro'), model('gemini-1.5-pro'), model('text-embedding-004', { supportedGenerationMethods: ['embedContent'] })], nextPageToken: 'P2' })],
    [/pageToken=P2/, respond(200, { models: [model('gemini-99-ultra'), model('gemma-4-31b-it', { inputTokenLimit: 131072, outputTokenLimit: 8192 }), model('gemini-3.1-flash-image-preview'), model('gemini-2.5-flash-preview-tts'), model('gemini-2.5-flash-native-audio')] })]);
  const got = await F.gemini('k');
  ok('it asks for a thousand to a page', /pageSize=1000/.test(calls[0].url));
  ok('the key goes in Google\'s own header, on every page', calls.every((c) => c.headers['x-goog-api-key'] === 'k'));
  ok('... and never in the address, which a failed request prints', calls.every((c) => !/[?&]key=/.test(c.url)));
  ok('it reads the second page', calls.length === 2 && /pageToken=P2/.test(calls[1].url));
  ok('a model on the second page is offered', !!find(got, 'gemini-99-ultra'));
  ok('the models/ prefix is stripped and Google\'s own name used', !!find(got, 'gemini-2.5-pro') && find(got, 'gemini-2.5-pro').shortLabel === 'GEMINI-2.5-PRO');
  ok('each keeps its limits', find(got, 'gemini-2.5-pro').ctx === 1048576 && find(got, 'gemini-2.5-pro').out === 65536 && find(got, 'gemma-4-31b-it').out === 8192);
  ok('the retired 1.x generation is left out', !find(got, 'gemini-1.5-pro'));
  ok('a model that cannot hold a conversation is left out', !find(got, 'text-embedding-004'));
  ok('speech and live-audio models are left out', !find(got, 'gemini-2.5-flash-preview-tts') && !find(got, 'gemini-2.5-flash-native-audio'));
  ok('Gemma is marked as taking no tools', find(got, 'gemma-4-31b-it').tools === false && find(got, 'gemini-2.5-pro').tools === true);
  ok('an image model is marked and listed last', got[got.length - 1].value.endsWith('image-preview') && got[got.length - 1].imageGen === true);
}

console.log('\nOpenRouter — paid models only when the key can pay:');
{
  const list = { data: [
    { id: 'vendor/free-one:free', name: 'Free One (free)', context_length: 131072, top_provider: { context_length: 131072, max_completion_tokens: 32768 }, supported_parameters: ['tools', 'max_tokens'], architecture: { output_modalities: ['text'] }, pricing: { prompt: '0', completion: '0' } },
    { id: 'vendor/paid-one', name: 'Paid One', context_length: 400000, top_provider: { context_length: 400000, max_completion_tokens: 128000 }, supported_parameters: ['max_tokens'], architecture: { output_modalities: ['text'] }, pricing: { prompt: '0.000001', completion: '0.000004' } },
    { id: '~vendor/latest', name: 'Alias', pricing: { prompt: '0', completion: '0' } },
    { id: 'vendor/expired:free', name: 'Old', expiration_date: '2000-01-01', pricing: { prompt: '0', completion: '0' } },
    { id: 'vendor/pictures:free', name: 'Pictures', architecture: { output_modalities: ['image'] }, pricing: { prompt: '0', completion: '0' } },
    { id: 'vendor/music-preview', name: 'Music', architecture: { output_modalities: ['text', 'audio'] }, pricing: { prompt: '0', completion: '0' } },
    { id: 'vendor/captioned-pictures', name: 'Captioned pictures', architecture: { output_modalities: ['image', 'text'] }, pricing: { prompt: '0', completion: '0' } },
    { id: 'vendor/content-safety:free', name: 'Classifier', pricing: { prompt: '0', completion: '0' } },
    { id: 'no-slash', name: 'Malformed', pricing: { prompt: '0', completion: '0' } },
  ] };
  on([/openrouter\.ai\/api\/v1\/models$/, respond(200, list)], [/openrouter\.ai\/api\/v1\/key$/, respond(200, { data: { is_free_tier: true, limit_remaining: null } })]);
  const free = await F.openrouter('k');
  const chat = (list) => list.filter((m) => !m.imageGen);
  ok('a key without credit gets the free models only', ids(chat(free)).join() === 'cloud:openrouter:vendor/free-one:free');
  ok('a free model that answers with pictures is offered as a picture model, after the chat ones', ids(free.filter((m) => m.imageGen)).join() === 'cloud:openrouter:vendor/captioned-pictures,cloud:openrouter:vendor/pictures:free' && free[0].value.endsWith('free-one:free'));
  ok('...and one that answers with sound is not offered at all', !find(free, 'vendor/music-preview'));
  ok('... and says why', /free models only — this key has no credit/.test(free.note));
  ok('a free model keeps its limits and whether it calls tools', free[0].ctx === 131072 && free[0].out === 32768 && free[0].tools === true && free[0].free === true);
  ok('the key is used to ask what it can pay for', calls.some((c) => /\/key$/.test(c.url) && c.headers.Authorization === 'Bearer k'));
  on([/openrouter\.ai\/api\/v1\/models$/, respond(200, list)], [/openrouter\.ai\/api\/v1\/key$/, respond(200, { data: { is_free_tier: false, limit_remaining: 12.5 } })]);
  const paid = await F.openrouter('k');
  ok('a key with credit gets the paid models too', ids(chat(paid)).join() === 'cloud:openrouter:vendor/free-one:free,cloud:openrouter:vendor/paid-one');
  ok('... free first, with the paid one\'s limits', paid[1].out === 128000 && paid[1].tools === false && /paid models included/.test(paid.note));
  on([/openrouter\.ai\/api\/v1\/models$/, respond(200, list)], [/openrouter\.ai\/api\/v1\/key$/, respond(200, { data: { is_free_tier: false, limit_remaining: 0 } })]);
  ok('a key whose spending limit is used up gets the free ones', chat(await F.openrouter('k')).length === 1);
  on([/openrouter\.ai\/api\/v1\/models$/, respond(200, list)]);
  const keyless = await F.openrouter('');
  ok('with no key the free list is still read', chat(keyless).length === 1 && /add a key/.test(keyless.note) && !calls.some((c) => /\/key$/.test(c.url)));
  on([/openrouter\.ai\/api\/v1\/models$/, respond(200, list)], [/openrouter\.ai\/api\/v1\/key$/, respond(500, 'down')]);
  ok('a key check that fails leaves the free list', chat(await F.openrouter('k')).length === 1);
}

console.log('\nOpenAI — everything that answers the chat interface:');
{
  on([/api\.openai\.com\/v1\/models$/, respond(200, { data: [
    { id: 'gpt-4o', created: 100 }, { id: 'gpt-9-turbo', created: 900 }, { id: 'o9-mini', created: 800 }, { id: 'chatgpt-4o-latest', created: 50 },
    { id: 'gpt-5-codex', created: 700 }, { id: 'o3-pro', created: 600 }, { id: 'gpt-4o-realtime-preview', created: 1 }, { id: 'gpt-4o-audio-preview', created: 1 },
    { id: 'gpt-4o-mini-transcribe', created: 1 }, { id: 'gpt-image-1', created: 1 }, { id: 'gpt-4o-search-preview', created: 1 }, { id: 'text-embedding-3-large', created: 1 },
    { id: 'gpt-3.5-turbo-instruct', created: 1 }, { id: 'dall-e-3', created: 1 }, { id: 'omni-moderation-latest', created: 1 }, { id: 'computer-use-preview', created: 1 },
  ] })]);
  const got = await F.openai('k');
  ok('chat models come back, newest first', ids(got.filter((m) => !m.imageGen)).join() === 'cloud:openai:gpt-9-turbo,cloud:openai:o9-mini,cloud:openai:gpt-4o,cloud:openai:chatgpt-4o-latest');
  ok('the picture models come last, marked as picture models', ids(got.filter((m) => m.imageGen)).join() === 'cloud:openai:dall-e-3,cloud:openai:gpt-image-1' && got[got.length - 1].imageGen === true);
  ok('...a GPT one marked as reading the picture it changes, the older one not', find(got, 'gpt-image-1').sees === true && find(got, 'dall-e-3').sees === false);
  ok('models that only answer the Responses interface are left out', !find(got, 'gpt-5-codex') && !find(got, 'o3-pro'));
}

console.log('\nAnthropic — asked with the header a web page needs, every page read:');
{
  on([/v1\/models\?limit=1000$/, respond(200, { data: [{ id: 'claude-fictional-9', display_name: 'Claude Fictional 9', created_at: '2099-01-01T00:00:00Z', max_input_tokens: 1000000, max_tokens: 128000 }], has_more: true, last_id: 'claude-fictional-9' })],
    [/after_id=claude-fictional-9/, respond(200, { data: [{ id: 'claude-old-1', created_at: '2024-01-01T00:00:00Z', max_input_tokens: 0, max_tokens: null }], has_more: false, last_id: 'claude-old-1' })]);
  const got = await F.anthropic('k');
  ok('the browser-access header is sent, or the request never leaves', calls[0].headers['anthropic-dangerous-direct-browser-access'] === 'true' && calls[0].headers['x-api-key'] === 'k');
  ok('the second page is read', ids(got).includes('cloud:anthropic:claude-old-1'));
  ok('newest first, by Anthropic\'s own name', got[0].value === 'cloud:anthropic:claude-fictional-9' && got[0].shortLabel === 'Claude Fictional 9');
  ok('each keeps its limits', got[0].ctx === 1000000 && got[0].out === 128000);
  ok('a limit given as zero or nothing is not a limit', got[1].ctx === undefined && got[1].out === undefined && got[1].shortLabel === 'claude-old-1');
}

console.log('\nMistral — what it says of each model is used:');
{
  on([/api\.mistral\.ai\/v1\/models$/, respond(200, { data: [
    { id: 'mistral-enormous-2099', max_context_length: 256000, capabilities: { completion_chat: true, function_calling: true } },
    { id: 'mistral-enormous-2099', max_context_length: 256000, capabilities: { completion_chat: true, function_calling: true } },
    { id: 'codestral-fim', capabilities: { completion_chat: false } },
    { id: 'mistral-archived', archived: true, capabilities: { completion_chat: true } },
    { id: 'mistral-leaving', deprecation: '2000-01-01', capabilities: { completion_chat: true } },
    { id: 'mistral-leaving-later', deprecation: '2999-01-01', capabilities: { completion_chat: true, function_calling: false } },
    { id: 'mistral-embed', capabilities: { completion_chat: false } },
    { id: 'mistral-ocr-latest', capabilities: { completion_chat: true } },
  ] })]);
  const got = await F.mistral('k');
  ok('chat models come back once each', ids(got).join() === 'cloud:mistral:mistral-enormous-2099,cloud:mistral:mistral-leaving-later');
  ok('context and tools are carried', got[0].ctx === 256000 && got[0].tools === true && got[1].tools === false);
}

console.log('\nThe OpenAI-shaped rest:');
{
  on([/api\.cerebras\.ai/, respond(200, { data: [{ id: 'llama-99-enormous' }, { id: 'some-embed-model' }] })]);
  ok('Cerebras', ids(await F.cerebras('k')).join() === 'cloud:cerebras:llama-99-enormous');
  on([/api\.deepseek\.com/, respond(200, { data: [{ id: 'deepseek-v9' }] })]);
  ok('DeepSeek', ids(await F.deepseek('k')).join() === 'cloud:deepseek:deepseek-v9');
  on([/api\.moonshot\.ai/, respond(200, { data: [{ id: 'kimi-k9', context_length: 262144 }, { id: 'moonshot-v1-embedding' }] })]);
  const kimi = await F.moonshot('k');
  ok('Kimi, with a context length when it gives one', ids(kimi).join() === 'cloud:moonshot:kimi-k9' && kimi[0].ctx === 262144);
  on([/api\.kimi\.com\/coding\/v1\/models$/, respond(200, { data: [{ id: 'kimi-for-coding', display_name: 'Kimi for Coding', context_length: 262144 }] })]);
  bridged.length = 0;
  const code = await F.moonshot('sk-kimi-x');
  ok('a Kimi Code key lists what Kimi Code serves', ids(code).join() === 'cloud:moonshot:kimi-for-coding' && code[0].ctx === 262144 && code[0].shortLabel === 'Kimi for Coding');
  ok('... asked for through the app, with the key, never from the page', bridged.length === 1 && bridged[0].provider === 'kimi-code' && bridged[0].route === 'models' && bridged[0].key === 'sk-kimi-x' && !calls.some((c) => /moonshot/.test(c.url)));
}

console.log('\nThe two lists the app asks for itself:');
{
  on([/api\.sambanova\.ai\/v1\/models$/, respond(200, { data: [
    { id: 'Enormous-99B-Instruct', context_length: 131072, max_completion_tokens: 7168 },
    { id: 'Some-Embedding-Model' },
  ] })]);
  bridged.length = 0;
  const samba = await F.samba('k');
  ok('SambaNova, chat models only, with both limits', ids(samba).join() === 'cloud:samba:Enormous-99B-Instruct' && samba[0].ctx === 131072 && samba[0].out === 7168);
  ok('... through the app', bridged.length === 1 && bridged[0].provider === 'samba' && bridged[0].route === 'models');
  on([/integrate\.api\.nvidia\.com\/v1\/models$/, respond(200, { object: 'list', data: [
    { id: 'vendor/enormous-99b-instruct' }, { id: 'nvidia/some-embed-qa' }, { id: 'nvidia/some-reward-model' },
    { id: 'nvidia/some-content-safety' }, { id: 'nvidia/some-document-parse' }, { id: 'vendor/future-model-9' },
  ] })]);
  const nv = await F.nvidia('k');
  ok('NVIDIA, less the scoring, search, safety and document models', ids(nv).join() === 'cloud:nvidia:vendor/enormous-99b-instruct,cloud:nvidia:vendor/future-model-9', ids(nv).join());
}

console.log('\nWhether a model reads pictures is kept where a list says so, and left unsaid where it does not:');
{
  on([/openrouter\.ai\/api\/v1\/models$/, respond(200, { data: [
    { id: 'vendor/sees:free', name: 'Sees', architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] }, pricing: { prompt: '0', completion: '0' } },
    { id: 'vendor/words:free', name: 'Words', architecture: { input_modalities: ['text'], output_modalities: ['text'] }, pricing: { prompt: '0', completion: '0' } },
    { id: 'vendor/unsaid:free', name: 'Unsaid', pricing: { prompt: '0', completion: '0' } },
  ] })]);
  const or = await F.openrouter('');
  ok('OpenRouter: a model listed as taking pictures sees, one listed as words only does not', find(or, 'vendor/sees:free').sees === true && find(or, 'vendor/words:free').sees === false);
  ok('...and a model listed with no inputs is left to its name', find(or, 'vendor/unsaid:free').sees === undefined);
  on([/api\.moonshot\.ai/, respond(200, { data: [{ id: 'kimi-sees', supports_image_in: true }, { id: 'kimi-words', supports_image_in: false }, { id: 'kimi-unsaid' }] })]);
  const kimi = await F.moonshot('k');
  ok('Kimi, by supports_image_in', find(kimi, 'kimi-sees').sees === true && find(kimi, 'kimi-words').sees === false && find(kimi, 'kimi-unsaid').sees === undefined);
  on([/api\.kimi\.com\/coding\/v1\/models$/, respond(200, { data: [{ id: 'kimi-for-coding', supports_image_in: true }] })]);
  ok('...a Kimi Code key\'s list as well', (await F.moonshot('sk-kimi-x'))[0].sees === true);
  on([/api\.mistral\.ai\/v1\/models$/, respond(200, { data: [{ id: 'mistral-sees', capabilities: { completion_chat: true, vision: true } }, { id: 'mistral-words', capabilities: { completion_chat: true, vision: false } }] })]);
  const mis = await F.mistral('k');
  ok('Mistral, by its vision capability', find(mis, 'mistral-sees').sees === true && find(mis, 'mistral-words').sees === false);
  on([/api\.fireworks\.ai/, respond(200, { data: [{ id: 'fw/sees', supports_image_input: true }, { id: 'fw/words', supports_image_input: false }] })]);
  const fw = await F.fireworks('k');
  ok('Fireworks, by supports_image_input', find(fw, 'fw/sees').sees === true && find(fw, 'fw/words').sees === false);
  on([/api\.venice\.ai/, respond(200, { data: [{ id: 'venice-sees', type: 'text', model_spec: { capabilities: { supportsVision: true } } }, { id: 'venice-words', type: 'text', model_spec: { capabilities: { supportsVision: false } } }] })]);
  const ven = await F.venice('k');
  ok('Venice, by supportsVision', find(ven, 'venice-sees').sees === true && find(ven, 'venice-words').sees === false);
  on([/api\.aimlapi\.com\/v1\/models\?include=capabilities&type=openai%2Fchat-completions$/, respond(200, { data: [
    { id: 'lab/chat-sees', type: 'openai/chat-completions', capabilities: ['streaming', 'tools', 'vision'], info: { contextLength: 128000 } },
    { id: 'lab/chat-sees', type: 'anthropic/messages', capabilities: ['tools', 'vision'] },
    { id: 'lab/chat-words', type: 'openai/chat-completions', capabilities: ['streaming'], info: { contextLength: 32000 } },
    { id: 'lab/picture-maker', type: 'openai/image-generations' },
    { id: 'lab/two-4-5', type: 'openai/chat-completions', capabilities: [] },
    { id: 'lab/two-4.5', type: 'openai/chat-completions', capabilities: [] },
  ] })]);
  const aiml = await F.aimlapi('k');
  ok('AI/ML API: only its chat-completions rows, each model once', ids(aiml).join() === 'cloud:aimlapi:lab/chat-sees,cloud:aimlapi:lab/chat-words,cloud:aimlapi:lab/two-4-5', ids(aiml).join());
  ok('...with tools, pictures and context as the list says', find(aiml, 'lab/chat-sees').sees === true && find(aiml, 'lab/chat-sees').tools === true && find(aiml, 'lab/chat-sees').ctx === 128000 && find(aiml, 'lab/chat-words').sees === false && find(aiml, 'lab/chat-words').tools === false);
  on([/api\.deepinfra\.com/, respond(200, { data: [{ id: 'di/sees', metadata: { tags: ['chat', 'vision'] } }, { id: 'di/words', metadata: { tags: ['chat'] } }] })]);
  const di = await F.deepinfra('k');
  ok('DeepInfra, by its vision tag, leaving the rest to their names', find(di, 'di/sees').sees === true && find(di, 'di/words').sees === undefined);
  on([/v1\/models\?limit=1000$/, respond(200, { data: [{ id: 'claude-fictional-9', created_at: '2099-01-01T00:00:00Z' }], has_more: false })]);
  ok('every Claude model sees', (await F.anthropic('k'))[0].sees === true);
  const model = (id) => ({ name: `models/${id}`, supportedGenerationMethods: ['generateContent'] });
  on([/models\?pageSize=1000$/, respond(200, { models: [model('gemini-9-pro'), model('gemma-4-31b-it')] })]);
  const gem = await F.gemini('k');
  ok('every Gemini model sees; Gemma is left to its name', find(gem, 'gemini-9-pro').sees === true && find(gem, 'gemma-4-31b-it').sees === undefined);
  on([/api\.deepseek\.com/, respond(200, { data: [{ id: 'deepseek-v9' }] })]);
  ok('a list that says nothing says nothing', (await F.deepseek('k'))[0].sees === undefined);

  // And what the lists said reaches the place readsImages asks, and survives a restart.
  const store = new Map();
  const memBox = { window: {}, localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) } };
  vm.createContext(memBox);
  vm.runInContext(readFileSync(join(root, 'src', 'js', 'cloud-model-memory.js'), 'utf8'), memBox, { filename: 'cloud-model-memory.js' });
  vm.runInContext(readFileSync(join(root, 'src', 'js', 'model-limits.js'), 'utf8'), memBox, { filename: 'model-limits.js' });
  memBox.window.HCCloudModelMemory.remember('openrouter', or);
  const back = memBox.window.HCCloudModelMemory.recall('openrouter') || [];
  ok('a saved list keeps whether each model sees', back.find((m) => m.value.endsWith(':vendor/sees:free'))?.sees === true && back.find((m) => m.value.endsWith(':vendor/words:free'))?.sees === false && !('sees' in (back.find((m) => m.value.endsWith(':vendor/unsaid:free')) || { sees: 1 })));
  const L = memBox.window.HCModelLimits;
  for (const m of or) L.remember(m.value, m);
  ok('the limits module answers what the list said, and nothing for a model it did not speak of', L.seesOf('cloud:openrouter:vendor/sees:free') === true && L.seesOf('cloud:openrouter:vendor/words:free') === false && L.seesOf('cloud:openrouter:vendor/unsaid:free') === undefined);
}

console.log('\nA provider that refuses says why, rather than answering with nothing:');
for (const p of ['groq', 'gemini', 'openrouter', 'cerebras', 'openai', 'anthropic', 'moonshot', 'deepseek', 'mistral', 'samba', 'nvidia']) {
  on([/./, respond(401, { error: { message: 'Invalid API Key' } })]);
  let err = null;
  try { await F[p]('k'); } catch (e) { err = e; }
  ok(`${p}`, !!err && /HTTP 401/.test(err.message) && /Invalid API Key/.test(err.message), err ? err.message : 'no error');
}

console.log('\nNames as the providers give them now:');
{
  const chat = (list) => list.filter((m) => !m.imageGen);
  const gem = (id) => ({ name: `models/${id}`, displayName: id, supportedGenerationMethods: ['generateContent'] });
  on([/generativelanguage/, respond(200, { models: ['gemini-4-carbon', 'gemini-helium', 'gemini-nano-banana-3', 'gemini-omni-flash', 'gemini-live-1', 'gemini-transcribe-1'].map(gem) })]);
  const g = await F.gemini('k');
  ok('Google\'s picture models are told apart by either of their names, and its video, live and speech ones left out',
    ids(chat(g)).join() === 'cloud:gemini:gemini-4-carbon,cloud:gemini:gemini-helium' && ids(g.filter((m) => m.imageGen)).join() === 'cloud:gemini:gemini-nano-banana-3', ids(g).join());
  on([/api\.openai\.com/, respond(200, { data: ['gpt-6.2-sol', 'gpt-live-1.2', 'gpt-realtime-translate', 'gpt-live-transcribe'].map((id, i) => ({ id, created: i })) })]);
  ok('OpenAI\'s live and translating models are left out', ids(await F.openai('k')).join() === 'cloud:openai:gpt-6.2-sol');
  const { chatIds } = sandbox.window.HCCloudModelFetch;
  ok('the ids a question can be sent to: the ones that hold a conversation, the app\'s own first', chatIds('nvidia', ['nvidia/nv-embedqa-1b', 'a/one', 'nvidia/nvclip', 'b/two'], ['cloud:nvidia:b/two']).join() === 'b/two,a/one');
}

console.log(`\n${pass} passed, ${fail} failed  (asking each provider)`);
process.exit(fail ? 1 : 0);
