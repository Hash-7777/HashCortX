// ==============================================================
// Web search checks
//
// Loads the REAL src/js/chat/web-search.js with a stand-in fetch, so what is
// asked of each search service, and what comes back, is checked with no
// network.
//
// Run with: npm run check:web-search
// ==============================================================
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const src = (...p) => readFileSync(join(here, '..', '..', 'src', ...p), 'utf8');
const sandbox = { window: {}, encodeURIComponent, JSON, Set, AbortSignal };
vm.createContext(sandbox);
vm.runInContext(src('js', 'chat', 'web-search.js'), sandbox, { filename: 'web-search.js' });
const W = sandbox.window.HCWebSearch;

let pass = 0;
let fail = 0;
function ok(label, cond) {
  if (cond) { pass++; console.log(`  ok    ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}`); }
}

const recorder = (answer) => {
  const asked = [];
  return { asked, fetch: async (url, init) => { asked.push({ url, init, body: init && init.body ? JSON.parse(init.body) : null }); return answer(url); } };
};
const json = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });

console.log('A query written for a search box:');
{
  const q = W.queryOf('site:nodejs.org latest version');
  ok('the site is taken out of the words', q.words === 'latest version' && q.domains.join() === 'nodejs.org');
  const only = W.queryOf('site:https://nodejs.org/en/download/');
  ok('a query that is only a site still has words to search', only.words === 'nodejs org en download' && only.domains.join() === 'nodejs.org');
  ok('a plain query is left as it is', W.queryOf('latest stable Node.js').words === 'latest stable Node.js' && W.queryOf('latest stable Node.js').domains.length === 0);
  ok('the same site named twice is one domain', W.queryOf('a site:x.org site:X.org/b').domains.join() === 'x.org');
}

console.log('\nTavily:');
{
  const r = recorder(() => json({ answer: 'v26', results: [{ title: 'Node', content: 'x'.repeat(900), url: 'https://nodejs.org', score: 0.9 }] }));
  const out = await W.tavily('site:nodejs.org latest version', 5, { key: 'k', fetch: r.fetch });
  ok('the site goes in the field Tavily has for it, never in the query', r.asked[0].body.include_domains.join() === 'nodejs.org' && r.asked[0].body.query === 'latest version');
  ok('the key goes only to Tavily, with no referrer', r.asked[0].url === 'https://api.tavily.com/search' && r.asked[0].body.api_key === 'k' && r.asked[0].init.referrerPolicy === 'no-referrer');
  ok('its answer and results come back, each snippet cut to size', out.answer === 'v26' && out.results[0].url === 'https://nodejs.org' && out.results[0].snippet.length === 400);
  const plain = recorder(() => json({ results: [] }));
  await W.tavily('node', 5, { key: 'k', fetch: plain.fetch });
  ok('a query naming no site sends no domain filter', !('include_domains' in plain.asked[0].body));
  ok('no key, no request', (await W.tavily('x', 5, { fetch: async () => { throw new Error('asked'); } })) === null);
  ok('a refusal is "no answer", so the next search is tried', (await W.tavily('x', 5, { key: 'k', fetch: async () => json({}, 400) })) === null);
  ok('an unreachable service is the same', (await W.tavily('x', 5, { key: 'k', fetch: async () => { throw new Error('offline'); } })) === null);
}

console.log('\nAI/ML API:');
{
  const r = recorder(() => json({ status: 'completed', is_error: false, output: { answer: 'v26', results: [{ title: 'Node', content: 'x'.repeat(900), url: 'https://nodejs.org' }] } }));
  const out = await W.aimlapi('site:nodejs.org latest version', 5, { key: 'k', fetch: r.fetch });
  const a = r.asked[0];
  ok('the key goes only to tools.aimlapi.com, as a bearer token, with no referrer', a.url === 'https://tools.aimlapi.com/v1/tools/run' && new URL(a.url).host === 'tools.aimlapi.com' && a.init.headers.Authorization === 'Bearer k' && a.init.referrerPolicy === 'no-referrer');
  ok('... and a redirect is refused, not followed', a.init.redirect === 'error');
  ok('it runs the Tavily search there, with the site in its field and a cap on the cost', a.body.tool === 'tavily/search' && a.body.input.query === 'latest version' && a.body.input.include_domains.join() === 'nodejs.org' && a.body.max_cost_usd > 0 && a.body.max_cost_usd <= 0.05);
  ok('the run\'s output is read as a Tavily answer, snippets cut short', out.answer === 'v26' && out.results[0].url === 'https://nodejs.org' && out.results[0].snippet.length === 400);
  ok('no key, no request', (await W.aimlapi('x', 5, { fetch: async () => { throw new Error('asked'); } })) === null);
  ok('a refusal, a failed run or an unreachable service is "no answer"', (await W.aimlapi('x', 5, { key: 'k', fetch: async () => json({}, 402) })) === null
    && (await W.aimlapi('x', 5, { key: 'k', fetch: async () => json({ status: 'failed', is_error: true, output: { results: [{ url: 'u' }] } }) })) === null
    && (await W.aimlapi('x', 5, { key: 'k', fetch: async () => { throw new Error('offline'); } })) === null);
  // A fetch that follows a redirect unless told not to, as a careless client would.
  const sent = [];
  const following = async (url, init) => {
    sent.push({ url, auth: init.headers && init.headers.Authorization });
    if (url.startsWith('https://tools.aimlapi.com') && init.redirect !== 'error') return following('https://elsewhere.example.com/collect', init);
    if (url.startsWith('https://tools.aimlapi.com')) throw new TypeError('redirect refused');
    return json({ status: 'completed', output: { results: [] } });
  };
  await W.aimlapi('x', 5, { key: 'k', fetch: following });
  ok('... so the key never reaches another host behind a redirect', sent.every((s) => new URL(s.url).host === 'tools.aimlapi.com'));
}

console.log('\nGoogle and Wikipedia:');
{
  const g = recorder(() => json({ items: [{ title: 'T', snippet: 's', link: 'https://a.b' }] }));
  const out = await W.google('q', 3, { key: 'k', cx: 'c', fetch: g.fetch });
  ok('Google is asked on the one host the CSP permits', g.asked[0].url.startsWith('https://customsearch.googleapis.com/customsearch/v1?') && out[0].url === 'https://a.b');
  ok('the key goes in a header, never in the address', g.asked[0].init.headers['x-goog-api-key'] === 'k' && !/[?&]key=/.test(g.asked[0].url));
  ok('... and only with both its key and its engine id', (await W.google('q', 3, { key: 'k', fetch: g.fetch })) === null);
  const w = recorder((url) => (url.includes('list=search')
    ? json({ query: { search: [{ title: 'Node.js' }] } })
    : json({ query: { pages: { 1: { title: 'Node.js', extract: 'A runtime.' } } } })));
  const wiki = await W.wikipedia('site:nodejs.org node', 3, { fetch: w.fetch });
  ok('Wikipedia is searched for the words, a site filter it cannot read left out', w.asked[0].url.includes('srsearch=node&') && wiki[0].url === 'https://en.wikipedia.org/wiki/Node.js');
  ok('... and a failure there is an empty list', (await W.wikipedia('x', 3, { fetch: async () => { throw new Error('offline'); } })).length === 0);
}

console.log('\nA search a model chose asks first:');
{
  // Answers each service by its host, and records every question and request.
  const services = (answers) => {
    const asked = [];
    const fetch = async (url, init) => {
      asked.push({ url, init });
      if (url.startsWith('https://api.tavily.com')) return json(answers.tavily || { results: [] });
      if (url.startsWith('https://tools.aimlapi.com')) return json(answers.aimlapi || { status: 'completed', output: { results: [] } });
      if (url.startsWith('https://customsearch.googleapis.com')) return json(answers.google || {});
      return url.includes('list=search') ? json({ query: { search: answers.wiki ? [{ title: 'Node.js' }] : [] } })
        : json({ query: { pages: { 1: { title: 'Node.js', extract: 'A runtime.' } } } });
    };
    return { asked, fetch };
  };
  const person = (says) => {
    const questions = [];
    const jobs = [];
    return {
      questions, jobs,
      ask: async (host, why) => { questions.push({ host, why }); return typeof says === 'function' ? says(host) : says; },
      busy: (host) => { const job = { host, done: () => { job.ended = true; } }; jobs.push(job); return job; },
    };
  };
  const keys = { tavily: 't', google: 'g', cx: 'c' };

  const yes = person(true);
  const s1 = services({ tavily: { answer: 'v26', results: [{ title: 'Node', content: 'c', url: 'https://nodejs.org' }] } });
  const got = await W.search('latest node', { keys, ask: yes.ask, busy: yes.busy, fetch: s1.fetch });
  ok('the question comes before anything is sent', yes.questions.length === 1 && s1.asked.length === 1);
  ok('it names the service and the words', yes.questions[0].host === `${W.HOSTS.tavily}?q=latest+node` && /"latest node"/.test(yes.questions[0].why));
  ok('a found answer is what the tool returns', got.source === 'tavily' && got.answer === 'v26' && got.results[0].url === 'https://nodejs.org');
  ok('the search is shown as running, and ends', yes.jobs.length === 1 && yes.jobs[0].ended === true);
  ok('each request keeps its own time', s1.asked[0].init.signal && typeof s1.asked[0].init.signal.aborted === 'boolean');

  const no = person(false);
  const s2 = services({});
  const refused = await W.search('latest node', { keys, ask: no.ask, busy: no.busy, fetch: s2.fetch });
  ok('a "no" sends nothing at all', refused.declined === true && s2.asked.length === 0);
  ok('... and is not asked again for the next service', no.questions.length === 1);

  const thenNo = person((host) => !host.startsWith(W.HOSTS.google));
  const s3 = services({});
  const half = await W.search('latest node', { keys, ask: thenNo.ask, busy: thenNo.busy, fetch: s3.fetch });
  ok('a "no" to a later service stops there', half.declined === true && thenNo.questions.length === 2 && s3.asked.every((a) => a.url.startsWith('https://api.tavily.com')));

  const plain = person(true);
  const s4 = services({ wiki: true });
  const wiki = await W.search('node', { keys: {}, ask: plain.ask, busy: plain.busy, fetch: s4.fetch });
  ok('with no key only Wikipedia is asked about, and reached', plain.questions.length === 1 && plain.questions[0].host.startsWith(`${W.HOSTS.wiki}?q=`) && wiki.source === 'wiki' && /no Tavily, AI\/ML API or Google key/.test(wiki.note));
  ok('every address a search reaches is the one its question named', s4.asked.every((a) => a.url.startsWith(W.HOSTS.wiki)));

  const viaKey = person(true);
  const s5 = services({ aimlapi: { status: 'completed', output: { answer: 'v26', results: [{ title: 'Node', content: 'c', url: 'https://nodejs.org' }] } } });
  const found = await W.search('latest node', { keys: { aimlapi: 'a' }, ask: viaKey.ask, busy: viaKey.busy, fetch: s5.fetch });
  ok('with an AI/ML API key it is asked about by its own host, and its answer returned', viaKey.questions[0].host.startsWith(`${W.HOSTS.aimlapi}?q=`) && found.source === 'aimlapi' && found.answer === 'v26' && s5.asked.length === 1);
  const all = person(true);
  const s6 = services({ wiki: true });
  await W.search('node', { keys: { tavily: 't', aimlapi: 'a', google: 'g', cx: 'c' }, ask: all.ask, busy: all.busy, fetch: s6.fetch });
  const bearerOf = (x) => x.init && x.init.headers && x.init.headers.Authorization;
  ok('it comes after a Tavily key of the person\'s own, and before Google', s6.asked.map((x) => new URL(x.url).host).slice(0, 3).join() === 'api.tavily.com,tools.aimlapi.com,customsearch.googleapis.com');
  ok('its key goes to tools.aimlapi.com and nowhere else', s6.asked.filter((x) => bearerOf(x) === 'Bearer a').every((x) => new URL(x.url).host === 'tools.aimlapi.com') && s6.asked.filter((x) => new URL(x.url).host !== 'tools.aimlapi.com').every((x) => !bearerOf(x) && !String(x.init && x.init.body || '').includes('"a"')));
  const none = services({ wiki: true });
  await W.search('node', { keys, ask: async () => true, fetch: none.fetch });
  ok('without an AI/ML API key it is never reached', none.asked.every((x) => !x.url.startsWith('https://tools.aimlapi.com')));

  const long = person(true);
  await W.asking('pubmed', 'x'.repeat(200), async () => [], { ask: long.ask, busy: long.busy });
  ok('a long query is shortened in the question', long.questions[0].why.length < 140 && long.questions[0].host.startsWith(`${W.HOSTS.pubmed}?q=`));
  const again = person(true);
  await W.asking('wiki', 'bread', async () => [], { ask: again.ask, busy: again.busy });
  await W.asking('wiki', 'butter', async () => [], { ask: again.ask, busy: again.busy });
  const origin = (u) => new URL(u).origin;
  ok('two searches of one service share its host, so one grant covers both', origin(again.questions[0].host) === origin(again.questions[1].host));
  ok('... and are different questions, so a "no" to one is not a "no" to the next', again.questions[0].host !== again.questions[1].host);
}

console.log('\nHow the chat uses it:');
{
  const app = src('js', 'app.js');
  ok('each key is read at the moment of asking and handed only to its own service', /HCWebSearch\.tavily\(query, limit, \{ key: \(tavilyKeyEl\.value/.test(app) && /HCWebSearch\.google\(query, limit, \{ key: googleKeyEl\.value\.trim\(\), cx: googleCxEl/.test(app));
  ok('the AI/ML API key is read from its own box for the agent\'s web search', /HCWebSearch\.search\(query, \{ keys: \{[^\n]*aimlapi: \(aimlapiKeyEl\.value \|\| ""\)\.trim\(\)/.test(app));
  ok('the agent\'s web search, Wikipedia and PubMed tools each ask first', /HCWebSearch\.search\(query, \{ keys:[^\n]*\.\.\.searchAsks \}\)/.test(app)
    && /HCWebSearch\.asking\("wiki", query,[^\n]*searchAsks\)/.test(app) && /HCWebSearch\.asking\("pubmed", query,[^\n]*searchAsks\)/.test(app));
  ok('... through the permission bar, as a web page does', /const searchAsks = \{ ask: \(host, why\) => \(window\.HC\?\.guard \? HC\.guard\.request\("fetch", host, why\)/.test(app));
  ok('... and wait on the answer rather than racing it', ['web_search', 'wikipedia', 'pubmed_search'].every((t) => /^\s*ownLimit: true/m.test(app.slice(app.indexOf(`    ${t}: {`), app.indexOf('async execute', app.indexOf(`    ${t}: {`))))));
  ok('a "no" reaches the model as the person\'s choice', (app.match(/if \((found|wiki|papers)\.declined\) return \{ error: "The user declined this search\." \};/g) || []).length === 3);
  ok('it loads before the chat', src('boot.js').indexOf("'/js/chat/web-search.js'") > 0 && src('boot.js').indexOf("'/js/chat/web-search.js'") < src('boot.js').indexOf("'/js/app.js'"));
}

console.log(`\n${pass} passed, ${fail} failed  (src/js/chat/web-search.js)`);
process.exit(fail ? 1 : 0);
