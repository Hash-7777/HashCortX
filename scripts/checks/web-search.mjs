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
const sandbox = { window: {}, encodeURIComponent, decodeURIComponent, URL, JSON, Set, AbortSignal };
vm.createContext(sandbox);
vm.runInContext(src('js', 'page-facts.js'), sandbox, { filename: 'page-facts.js' });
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

console.log('\nKeenable:');
{
  const r = recorder(() => json({ results: [{ title: 'Node', snippet: 'x'.repeat(900), url: 'https://nodejs.org' }] }));
  const out = await W.keenable('latest node version', 5, { key: 'kn_test', fetch: r.fetch });
  ok('sends only search words and max_results to keyed endpoint with no referrer', r.asked[0].url === 'https://api.keenable.ai/v1/search' && r.asked[0].init.headers['X-API-Key'] === 'kn_test' && r.asked[0].init.referrerPolicy === 'no-referrer' && Object.keys(r.asked[0].body).sort().join(',') === 'max_results,query' && r.asked[0].body.query === 'latest node version' && r.asked[0].body.max_results === 5);
  ok('results come back with snippet cut to size', out.length === 1 && out[0].url === 'https://nodejs.org' && out[0].snippet.length === 400);
  ok('no key, no request', (await W.keenable('x', 5, { fetch: async () => { throw new Error('asked'); } })) === null);
  ok('a refusal is "no answer", so the next search is tried', (await W.keenable('x', 5, { key: 'kn_test', fetch: async () => json({}, 400) })) === null);
  const asked = [];
  const both = await W.search('node', {
    keys: { tavily: 'tv', keenable: 'kn' },
    ask: async (url) => { asked.push(url); return true; },
    fetch: async (url) => url.includes('tavily') ? json({ results: [{ title: 'T', content: 't', url: 'https://t' }] }) : json({ results: [{ title: 'K', snippet: 'k', url: 'https://k' }] }),
  });
  ok('Tavily runs before Keenable when both keys are set', both.source === 'tavily' && asked.length === 1 && asked[0].startsWith('https://api.tavily.com/search'));
  const askedK = [];
  const onlyK = await W.search('node', {
    keys: { keenable: 'kn' },
    ask: async (url) => { askedK.push(url); return true; },
    fetch: async () => json({ results: [{ title: 'K', snippet: 'k', url: 'https://k' }] }),
  });
  ok('Keenable asks first and answers when only its key is set', onlyK.source === 'keenable' && askedK.length === 1 && askedK[0].startsWith('https://api.keenable.ai/v1/search'));
  const declined = await W.search('node', {
    keys: { keenable: 'kn' },
    ask: async () => false,
    fetch: async () => { throw new Error('must not fetch'); },
  });
  ok('a "no" to Keenable sends nothing and stops', declined.declined === true);
}

console.log('\nKeenable is skipped where it would fetch a page:');
{
  const addresses = [
    'https://example.com',
    'http://example.com/docs?q=node#start',
    '  HTTPS://example.com/docs \n',
    'site:example.com/docs',
    'SITE:example.com/docs/',
    'site:https://example.com/docs',
  ];
  for (const query of addresses) {
    const r = recorder(() => json({ results: [] }));
    const asked = [];
    const label = JSON.stringify(query);
    const direct = await W.keenable(query, 5, { key: 'keen_test', fetch: r.fetch });
    ok(label + ': a direct Keenable call sends nothing', direct === null && r.asked.length === 0);

    const wiki = recorder((url) => url.includes('list=search')
      ? json({ query: { search: [{ title: 'Example' }] } })
      : json({ query: { pages: { 1: { title: 'Example', extract: 'An example page.' } } } }));
    const out = await W.search(query, {
      keys: { tavily: 'tv', keenable: 'keen_test' },
      ask: async (url) => { asked.push(url); return true; },
      fetch: wiki.fetch,
    });
    ok(label + ': Tavily goes first, Keenable is neither asked about nor reached, and the next services answer',
      out.source === 'wiki' && asked[0]?.startsWith('https://api.tavily.com/search') &&
      !asked.some((u) => u.startsWith('https://api.keenable.ai')) &&
      !wiki.asked.some((a) => a.url.startsWith('https://api.keenable.ai')));

    const google = recorder(() => json({ items: [{ title: 'G', snippet: 's', link: 'https://example.org' }] }));
    const googleAsked = [];
    const next = await W.search(query, {
      keys: { keenable: 'keen_test', google: 'g', cx: 'c' },
      now: new Date(2026, 11, 20).getTime(),
      ask: async (url) => { googleAsked.push(url); return true; },
      fetch: google.fetch,
    });
    ok(label + ': with no other result before it, Google is the first service asked',
      next.source === 'google' && google.asked.length === 1 && google.asked[0].url.startsWith('https://customsearch.googleapis.com/') &&
      googleAsked.length === 1);
  }

  for (const query of [
    'node release notes',
    'site:example.com',
    'site:https://example.com',
    'installation site:example.com/docs',
    'site:example.com/docs site:example.org/docs',
    'what is https://example.com/docs',
  ]) {
    const r = recorder(() => json({ results: [{ title: 'K', snippet: 'k', url: 'https://example.org' }] }));
    const asked = [];
    const out = await W.search(query, { keys: { keenable: 'keen_test' }, ask: async (url) => { asked.push(url); return true; }, fetch: r.fetch });
    ok(JSON.stringify(query) + ': still searched with Keenable after asking',
      out.source === 'keenable' && asked.length === 1 && r.asked.length === 1 &&
      r.asked[0].url === 'https://api.keenable.ai/v1/search' && r.asked[0].body.query === query);
  }
  ok('Settings shows the keen_ prefix for a Keenable key', /<input[^>]*id="keenableKey"[^>]*placeholder="keen_…"/.test(src('core', 'settings', 'panel.html')));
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
  const now = new Date(2026, 11, 20).getTime();   // while Google still answers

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
  const refused = await W.search('latest node', { keys, now, ask: no.ask, busy: no.busy, fetch: s2.fetch });
  ok('a "no" sends nothing at all', refused.declined === true && s2.asked.length === 0);
  ok('... and is not asked again for the next service', no.questions.length === 1);

  const thenNo = person((host) => !host.startsWith(W.HOSTS.google));
  const s3 = services({});
  const half = await W.search('latest node', { keys, now, ask: thenNo.ask, busy: thenNo.busy, fetch: s3.fetch });
  ok('a "no" to a later service stops there', half.declined === true && thenNo.questions.length === 2 && s3.asked.every((a) => a.url.startsWith('https://api.tavily.com')));

  const plain = person(true);
  const s4 = services({ wiki: true });
  const wiki = await W.search('node', { keys: {}, ask: plain.ask, busy: plain.busy, fetch: s4.fetch });
  ok('with no key and no way to read a page, only Wikipedia is asked about, and reached', plain.questions.length === 1 && plain.questions[0].host.startsWith(`${W.HOSTS.wiki}?q=`) && wiki.source === 'wiki' && /^Wikipedia only/.test(wiki.note));
  ok('every address a search reaches is the one its question named', s4.asked.every((a) => a.url.startsWith(W.HOSTS.wiki)));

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

console.log('\nA search with no key, and one after Google has closed:');
{
  const row = (n, host = 'example.org') => `<div class="result results_links web-result"><h2><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(`https://${host}/${n}`)}&amp;rut=x">Title ${n}</a></h2><a class="result__snippet" href="#">${'words '.repeat(100)}${n}</a></div>`;
  const PAGE = `<html><body>${[1, 2, 3, 4, 5, 6, 7].map((n) => row(n)).join('')}</body></html>`;
  // A world in which each service answers or not, and every question, request and page read is kept.
  const world = ({ page = PAGE, google = null, tavily = null, wiki = true, says = () => true } = {}) => {
    const w = { questions: [], sent: [], read: [] };
    w.opts = (keys, now, more = {}) => ({
      keys, now, ask: async (to) => { w.questions.push(to); return says(to); },
      read: async (url) => { w.read.push(url); return typeof page === 'function' ? page() : page === null ? null : { html: page, url }; },
      fetch: async (url) => {
        w.sent.push(url);
        if (url.startsWith(W.HOSTS.tavily)) return json({ results: tavily || [] });
        if (url.startsWith(W.HOSTS.google)) return google ? json({ items: google }) : json({}, 403);
        return url.includes('list=search') ? json({ query: { search: wiki ? [{ title: 'Node.js' }] : [] } }) : json({ query: { pages: { 1: { title: 'Node.js', extract: 'A runtime.' } } } });
      },
      ...more,
    });
    return w;
  };
  const before = new Date(2026, 11, 31, 23, 59, 59).getTime(), after = new Date(2027, 0, 1).getTime();
  const G = { google: 'g', cx: 'c' };

  ok('Google is open through 31 December 2026 and closed from the first of January', W.googleClosed(before) === false && W.googleClosed(after) === true);

  const free = world();
  const got = await W.search('latest  node site:nodejs.org', free.opts({}, before));
  ok('with no key the web is searched, through DuckDuckGo', got.source === 'duckduckgo' && got.results[0].url === 'https://example.org/1' && got.results[0].title === 'Title 1');
  ok('... after one question, naming the address that is then read', free.questions.length === 1 && free.questions[0] === `${W.HOSTS.duckduckgo}?q=latest+node+site%3Anodejs.org` && free.read.length === 1 && free.read[0].startsWith(`${W.HOSTS.duckduckgo}?q=`));
  ok('... the site a query names kept, since this search reads it', /site%3Anodejs\.org/.test(free.read[0]));
  ok('... and nothing sent to any other service', free.sent.length === 0);
  ok('five results at most, each snippet cut to size', got.results.length === 5 && got.results.every((r) => r.snippet.length <= 400));
  ok('the model is told a result is not the page', /not the whole page/.test(got.note));
  ok('a person who never had a Google key is told nothing about Google', !('googleClosed' in got) && !('searched' in got));

  const no = world({ says: () => false });
  ok('a "no" reads nothing and ends the search there', (await W.search('node', no.opts({}, before))).declined === true && no.read.length === 0 && no.sent.length === 0 && no.questions.length === 1);

  for (const [name, page] of [['a page with no results', '<html></html>'], ['a page that could not be read', null], ['a page that says it was refused', () => ({ refused: 'no', status: 403 })], ['a reader that throws', () => { throw new Error('offline'); }]]) {
    const w = world({ page });
    const r = await W.search('node', w.opts({}, before));
    ok(`${name} leaves Wikipedia, asked about in its turn`, r.source === 'wiki' && w.questions.length === 2 && w.questions[1].startsWith(W.HOSTS.wiki) && /gave nothing/.test(r.note));
  }

  const open = world({ google: [{ title: 'T', snippet: 's', link: 'https://a.b' }] });
  const viaGoogle = await W.search('node', open.opts(G, before));
  ok('while Google answers it is used, and nothing is said about it', viaGoogle.source === 'google' && open.read.length === 0 && !('googleClosed' in viaGoogle));
  const down = world();
  const notClosed = await W.search('node', down.opts(G, before));
  ok('Google failing before it closes is not called closed', notClosed.source === 'duckduckgo' && !('googleClosed' in notClosed));

  const shut = world({ google: [{ title: 'T', snippet: 's', link: 'https://a.b' }] });
  const viaDuck = await W.search('node', shut.opts(G, after));
  ok('once closed, Google is not asked about, and its key is sent nowhere', shut.questions.length === 1 && !shut.questions.some((q) => q.startsWith(W.HOSTS.google)) && shut.sent.length === 0);
  ok('... DuckDuckGo answers, and the reply can say why', viaDuck.source === 'duckduckgo' && viaDuck.googleClosed === true && viaDuck.searched === 'DuckDuckGo');
  const wikiOnly = await W.search('node', world({ page: null }).opts(G, after));
  ok('... or Wikipedia, said the same way', wikiOnly.source === 'wiki' && wikiOnly.googleClosed === true && wikiOnly.searched === 'Wikipedia');
  const nothing = await W.search('node', world({ page: null, wiki: false }).opts(G, after));
  ok('... or nothing at all', nothing.source === 'none' && nothing.results.length === 0 && nothing.googleClosed === true && nothing.searched === '');
  const both = await W.search('node', world().opts({ ...G, tavily: 't' }, after));
  ok('a person with a Tavily key is not told to add one', both.source === 'duckduckgo' && !('googleClosed' in both));
  ok('no figure or date goes to the model with it, so none can pass for something it read', !/\d/.test(viaDuck.note + viaDuck.searched + wikiOnly.note));

  const noWiki = world({ page: null });
  const left = await W.search('node', noWiki.opts({}, before, { wiki: false }));
  ok('an agent that looks Wikipedia up by itself is not sent there twice', left.source === 'none' && noWiki.sent.length === 0 && noWiki.questions.length === 1);

  const timer = new AbortController();
  setTimeout(() => timer.abort(), 20);
  const slow = W.duckduckgo('node', 5, { read: () => new Promise(() => {}), signal: timer.signal });
  ok('a page that never comes is left when the time is up', (await slow).length === 0);
}

console.log('\nHow the chat uses it:');
{
  const app = src('js', 'app.js');
  ok('each key is read at the moment of asking', /HCWebSearch\.tavily\(query, limit, \{ key: \(tavilyKeyEl\.value/.test(app) && /HCWebSearch\.keenable\(query, limit, \{ key: \(keenableKeyEl\.value/.test(app) && /const searchWith = \(\) => \(\{ keys: \{ tavily: \(tavilyKeyEl\.value \|\| ""\)\.trim\(\), keenable: \(keenableKeyEl\.value \|\| ""\)\.trim\(\), google: googleKeyEl\.value\.trim\(\), cx: googleCxEl\.value\.trim\(\) \}/.test(app));
  ok('the results page is read through the app\'s own checked page reader', /const searchWith = [^\n]*read: \(url\) => fetchUrl\(url, \{ raw: true \}\)/.test(app));
  ok('the order of the services is written once: both kinds of agent go through it', (app.match(/HCWebSearch\.search\(/g) || []).length === 2 && !/HCWebSearch\.google\(/.test(app));
  ok('an agent that searches before it answers asks before DuckDuckGo and before Keenable', /ask: \(to, why\) => !\(to\.startsWith\(HCWebSearch\.HOSTS\.duckduckgo\) \|\| to\.startsWith\(HCWebSearch\.HOSTS\.keenable\)\) \|\| searchAsks\.ask\(to, why\)/.test(app));
  {
    // The same rule, run: with only a Keenable key, the person's own message is not sent until the question is answered.
    const rule = (app.match(/ask: \(to, why\) => !\(([^\n]*?)\) \|\| searchAsks\.ask\(to, why\) \}/) || [])[1];
    const asksFirst = rule ? new Function('HCWebSearch', 'to', 'return ' + rule + ';').bind(null, W) : () => false;
    const before = async (allow) => {
      const asked = [], sent = [];
      const fetchFn = async (url) => { sent.push(String(url)); return { ok: true, json: async () => ({ results: [{ title: 'Doc', snippet: 'text', url: 'https://example.org/d' }] }) }; };
      const ask = async (to) => { if (!asksFirst(to)) return true; asked.push(to); return allow; };
      const out = await W.search('my own words', { keys: { keenable: 'kn' }, ask, fetch: fetchFn, read: async () => '' });
      return { asked, sent, out };
    };
    const yes = await before(true);
    ok('... so a Keenable search there asks first, naming Keenable and the words, and goes out once allowed',
      yes.asked.length === 1 && yes.asked[0].startsWith('https://api.keenable.ai/v1/search?q=my+own+words') && yes.sent.length === 1 && yes.out.source === 'keenable');
    const no = await before(false);
    ok('... and a "no" to it sends nothing', no.asked.length === 1 && no.sent.length === 0 && no.out.declined === true);
    ok('... while Tavily and Google there still go out without a question, as before', !asksFirst(W.HOSTS.tavily) && !asksFirst(W.HOSTS.google) && asksFirst(W.HOSTS.duckduckgo));
  }
  ok('the agent\'s web search, Wikipedia and PubMed tools each ask first', /HCWebSearch\.search\(query, \{ \.\.\.searchWith\(\), \.\.\.searchAsks \}\)/.test(app)
    && /HCWebSearch\.asking\("wiki", query,[^\n]*searchAsks\)/.test(app) && /HCWebSearch\.asking\("pubmed", query,[^\n]*searchAsks\)/.test(app));
  ok('... through the permission bar, as a web page does', /const searchAsks = \{ ask: \(host, why\) => \(window\.HC\?\.guard \? HC\.guard\.request\("fetch", host, why\)/.test(app));
  ok('... and wait on the answer rather than racing it', ['web_search', 'wikipedia', 'pubmed_search'].every((t) => /^\s*ownLimit: true/m.test(app.slice(app.indexOf(`    ${t}: {`), app.indexOf('async execute', app.indexOf(`    ${t}: {`))))));
  ok('a "no" reaches the model as the person\'s choice', (app.match(/if \((found|wiki|papers)\.declined\) return \{ error: "The user declined this search\." \};/g) || []).length === 3);
  ok('... and says under its answer which search was used once Google has closed', /if \(view && googleClosed\) window\.HCChatViewModel\.toolResult\(view, "web_search", \{ results: \[\], searched, googleClosed \}\)/.test(app) && /runAgentTools\(agent, userText, assistant\.view\)/.test(app));
  ok('the agent editor says what a search uses, not one service alone', (() => { const t = src('core', 'agents', 'panel.html'); return /DuckDuckGo/.test(t) && /Tavily/.test(t) && !/via Google Custom Search/.test(t); })());
  ok('it loads before the chat', src('boot.js').indexOf("'/js/chat/web-search.js'") > 0 && src('boot.js').indexOf("'/js/chat/web-search.js'") < src('boot.js').indexOf("'/js/app.js'"));
}

console.log(`\n${pass} passed, ${fail} failed  (src/js/chat/web-search.js)`);
process.exit(fail ? 1 : 0);
