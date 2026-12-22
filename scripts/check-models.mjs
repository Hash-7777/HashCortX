// ==============================================================
// Ask each provider whether the models this app offers still exist
//
//     npm run models
//
// NOT part of `npm run check`. It talks to the network, and a check that
// fails because someone's wifi dropped teaches people to ignore checks.
//
// WHY IT EXISTS. src/data/cloud-models.js is the list the model picker shows
// before any provider has been asked — on a first run, with no key, with the
// network down, or when a provider answers with something unusable. It is a
// table of other people's decisions, and it goes stale on their schedule, not
// ours: some of it had gone each time this was run.
//
// The app survives that — a model the provider says is gone is marked retired
// and the run moves to another (js/model-routes.js) — but the first call still
// fails, and a first run is where trust is won or lost.
//
// HOW IT CHECKS. OpenRouter, SambaNova and NVIDIA publish their catalogues with
// no key. The others need one: this reads it from the environment when it is
// there, and otherwise looks for each model on the provider's own public page
// about its models (`pages`), leaving out the part that lists what is
// deprecated. A page is weaker than a catalogue — a model named there may be
// for some accounts only — so the report says which of the two it went by. It
// never reads the app's stored keys — those belong to whoever is using the
// app, not to a script.
// ==============================================================
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const sandbox = { window: {} };
vm.createContext(sandbox);
vm.runInContext(readFileSync(join(root, 'src', 'data', 'cloud-models.js'), 'utf8'), sandbox, { filename: 'cloud-models.js' });
const FALLBACK = sandbox.window.HCCloudModels.CLOUD_FALLBACK;

/** The model id inside a "cloud:<provider>:<id>" value, which may hold colons. */
const idOf = (value) => String(value).split(':').slice(2).join(':');

// How to ask each provider for its catalogue, and how to read the answer.
// `key` names the environment variable; with none set, `pages` are read
// instead, each up to the heading `until` where it has one. A provider that
// cannot be asked either way is skipped with a word about why rather than
// being reported as healthy.
const PROVIDERS = {
  openrouter: {
    url: 'https://openrouter.ai/api/v1/models',
    key: null,   // public
    ids: (json) => (json.data || []).map((m) => m.id),
  },
  // These two refuse a request from a web page, which is why the app asks for
  // them through Rust — but their catalogues are public, so this can read them
  // directly.
  samba: {
    url: 'https://api.sambanova.ai/v1/models',
    key: null,
    ids: (json) => (json.data || []).map((m) => m.id),
  },
  nvidia: {
    url: 'https://integrate.api.nvidia.com/v1/models',
    key: null,
    ids: (json) => (json.data || []).map((m) => m.id),
  },
  cerebras: {
    url: 'https://api.cerebras.ai/v1/models',
    key: 'CEREBRAS_API_KEY',
    pages: ['https://inference-docs.cerebras.ai/models/overview.md'],
    headers: (k) => ({ authorization: `Bearer ${k}` }),
    ids: (json) => (json.data || []).map((m) => m.id),
  },
  gemini: {
    url: 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000',
    key: 'GEMINI_API_KEY',
    pages: ['https://ai.google.dev/gemini-api/docs/models.md.txt'],
    // Google names a model "models/gemini-2.5-flash"; the app stores the tail.
    headers: (k) => ({ 'x-goog-api-key': k }),
    ids: (json) => (json.models || []).map((m) => String(m.name || '').replace(/^models\//, '')),
  },
  anthropic: {
    url: 'https://api.anthropic.com/v1/models?limit=1000',
    key: 'ANTHROPIC_API_KEY',
    pages: ['https://platform.claude.com/docs/en/about-claude/models/overview.md'],
    headers: (k) => ({ 'x-api-key': k, 'anthropic-version': '2023-06-01' }),
    ids: (json) => (json.data || []).map((m) => m.id),
  },
  openai: {
    url: 'https://api.openai.com/v1/models',
    key: 'OPENAI_API_KEY',
    pages: ['https://developers.openai.com/api/docs/models/all.md'],
    until: /^## Deprecated models/m,
    headers: (k) => ({ authorization: `Bearer ${k}` }),
    ids: (json) => (json.data || []).map((m) => m.id),
  },
  groq: {
    url: 'https://api.groq.com/openai/v1/models',
    key: 'GROQ_API_KEY',
    pages: ['https://console.groq.com/docs/models.md'],
    headers: (k) => ({ authorization: `Bearer ${k}` }),
    ids: (json) => (json.data || []).map((m) => m.id),
  },
  mistral: {
    url: 'https://api.mistral.ai/v1/models',
    key: 'MISTRAL_API_KEY',
    pages: ['https://mistral.ai/cloud/inference/'],
    headers: (k) => ({ authorization: `Bearer ${k}` }),
    ids: (json) => (json.data || []).map((m) => m.id),
  },
  deepseek: {
    url: 'https://api.deepseek.com/models',
    key: 'DEEPSEEK_API_KEY',
    pages: ['https://api-docs.deepseek.com/quick_start/pricing'],
    headers: (k) => ({ authorization: `Bearer ${k}` }),
    ids: (json) => (json.data || []).map((m) => m.id),
  },
  moonshot: {
    url: 'https://api.moonshot.ai/v1/models',
    key: 'MOONSHOT_API_KEY',
    pages: ['https://platform.kimi.ai/docs/models.md', 'https://platform.kimi.ai/docs/api/models-overview.md'],
    until: /^## Deprecated Models/m,
    headers: (k) => ({ authorization: `Bearer ${k}` }),
    ids: (json) => (json.data || []).map((m) => m.id),
  },
};

/** The provider's public pages about its models, as one text, without what they list as deprecated. */
async function pagesOf(how) {
  const texts = await Promise.all(how.pages.map(async (url) => {
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    const end = how.until ? text.search(how.until) : -1;
    return end < 0 ? text : text.slice(0, end);
  }));
  return texts.join('\n');
}

/** Whether a page names this model: the whole id, not one that only begins or ends with it. */
const names = (page, id) => new RegExp(`(?<![\\w.-])${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!-?\\w|\\.\\d)`).test(page);

async function upstreamIds(name, how) {
  const key = how.key ? process.env[how.key] : null;
  if (how.key && !key) {
    if (!how.pages) return { skipped: `no ${how.key} in the environment` };
    try { return { page: await pagesOf(how) }; } catch (err) { return { skipped: `no ${how.key} in the environment, and its page could not be read: ${String(err.message || err).slice(0, 60)}` }; }
  }
  try {
    const res = await fetch(how.url, {
      headers: { accept: 'application/json', ...(how.headers && key ? how.headers(key) : {}) },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) return { skipped: `${name} answered ${res.status}` };
    return { ids: new Set(how.ids(await res.json())) };
  } catch (err) {
    return { skipped: `could not reach ${name}: ${String(err.message || err).slice(0, 60)}` };
  }
}

let dead = 0;
let checked = 0;
const skipped = [];

console.log('Asking each provider whether the models this app offers still exist.\n');

// Only the providers with models written in: the rest list their own, so there is nothing to go stale.
const written = Object.entries(FALLBACK).filter(([, models]) => models.length);
const answers = await Promise.all(written.map(([name]) => (PROVIDERS[name] ? upstreamIds(name, PROVIDERS[name]) : { skipped: 'no way to ask it is written here' })));

for (const [i, [name, models]] of written.entries()) {
  const answer = answers[i];
  if (answer.skipped) { skipped.push(`${name} — ${answer.skipped}`); continue; }
  checked++;
  const gone = models.filter((m) => (answer.ids ? !answer.ids.has(idOf(m.value)) : !names(answer.page, idOf(m.value))));
  dead += gone.length;
  console.log(`  ${name} … ${models.length} offered, ${answer.ids ? `${answer.ids.size} in its catalogue` : 'read from its public page'}` + (gone.length ? ` — ${gone.length} ${answer.ids ? 'GONE' : 'NOT NAMED THERE'}` : ' — all live'));
  for (const m of gone) console.log(`      ${answer.ids ? 'gone' : 'not named'}: ${idOf(m.value)}`);
}

if (skipped.length) {
  console.log('\nNot checked:');
  for (const s of skipped) console.log(`  ${s}`);
}

console.log(dead
  ? `\n${dead} model(s) this app offers are gone, or no longer named by their provider. Look at each, and replace it in src/data/cloud-models.js.`
  : `\nEvery model checked across ${checked} provider(s) still exists.`);
process.exit(dead ? 1 : 0);
