// ============================================================
// chat/web-search.js — the searches an agent's web_search tool makes
//
// Tavily first (built for models: clean snippets and an answer of its own),
// then Keenable (only with the person's own key), then Google's Custom Search,
// then DuckDuckGo's plain results page and Wikipedia, which need no key.
// Each answers with a list of { title, snippet,
// url }, or with nothing when it has no key or cannot be reached, so the tool
// can move on to the next.
//
// GOOGLE CLOSES its Custom Search on 1 January 2027. From that day it is not
// asked, its key is sent nowhere, and a person who relied on it is told under
// the answer which search was used instead (js/chat/view.js). Settings reads
// the day from here too (core/settings/search-pane.js).
//
// A QUERY WRITTEN FOR A SEARCH BOX. Models write "site:nodejs.org" the way a
// person would. Tavily has a field for the site and refuses a query that is
// nothing but that (HTTP 400), which the agent read as "no results" and so
// searched again, and again, until it ran out of steps. The site now goes in
// that field, and the rest of the words are the query.
//
// Every key is sent only to the service it belongs to, and each request goes
// without a referrer. The hosts are the ones the CSP names. When a model
// chose the words, `search` and `asking` put a question to the person before
// each service is reached.
//
// `fetch`, `read` (the app's checked page reader) and the signal are handed
// in, so these run in the checks with no network. Published as
// window.HCWebSearch.
// Run the checks with: npm run check:web-search
// ============================================================
(function () {
  "use strict";

  const SNIPPET = 400;
  /** The first moment of 1 January 2027 where the person is. */
  const GOOGLE_CLOSES = new Date(2027, 0, 1).getTime();
  const googleClosed = (now = Date.now()) => now >= GOOGLE_CLOSES;
  const SITE = /\bsite:(\S+)/gi;

  /** A query as a search box would read it: its words, and the sites it names. */
  function queryOf(query) {
    const text = String(query || "");
    const sites = [...text.matchAll(SITE)].map((m) => m[1].replace(/^https?:\/\//i, ""));
    const words = text.replace(SITE, " ").replace(/\s+/g, " ").trim()
      || sites.map((s) => s.replace(/[/._-]+/g, " ")).join(" ").trim();
    const domains = [...new Set(sites.map((s) => s.split("/")[0].toLowerCase()).filter(Boolean))];
    return { words, domains };
  }

  const get = (fetchFn) => fetchFn || ((...a) => fetch(...a));

  async function tavily(query, limit = 5, { key, signal, fetch: fetchFn } = {}) {
    if (!key) return null;
    const { words, domains } = queryOf(query);
    if (!words) return null;
    try {
      const r = await get(fetchFn)("https://api.tavily.com/search", {
        method: "POST",
        referrerPolicy: "no-referrer",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          api_key: key,
          query: words,
          ...(domains.length ? { include_domains: domains } : {}),
          search_depth: "basic",
          include_answer: true,
          max_results: limit,
        }),
        signal,
      });
      if (!r.ok) return null;
      const data = await r.json();
      return {
        answer: data.answer || "",
        results: (data.results || []).map((it) => ({
          title: it.title || "",
          snippet: (it.content || "").slice(0, SNIPPET),
          url: it.url || "",
          score: it.score ?? null,
        })),
      };
    } catch { return null; }
  }

  // Keenable fetches a query that is only a URL, or a single site: with a
  // path, instead of searching for it. Those queries skip Keenable and
  // go to the next service.
  function keenableWouldFetch(query) {
    const words = String(query || "").replace(/\s+/g, " ").trim();
    if (!words || /\s/.test(words)) return false;
    if (/^https?:\/\//i.test(words)) return true;
    if (/^site:/i.test(words)) {
      const site = words.slice(5).replace(/^https?:\/\//i, "");
      return /[/\\?#]/.test(site);
    }
    return false;
  }

  async function keenable(query, limit = 5, { key, signal, fetch: fetchFn } = {}) {
    if (!key) return null;
    const words = String(query || "").replace(/\s+/g, " ").trim();
    if (!words || keenableWouldFetch(words)) return null;
    try {
      const r = await get(fetchFn)("https://api.keenable.ai/v1/search", {
        method: "POST",
        referrerPolicy: "no-referrer",
        headers: { "Content-Type": "application/json", "X-API-Key": key },
        body: JSON.stringify({ query: words, max_results: limit }),
        signal,
      });
      if (!r.ok) return null;
      const data = await r.json();
      return (data.results || []).map((it) => ({
        title: it.title || "",
        snippet: (it.snippet || "").slice(0, SNIPPET),
        url: it.url || "",
      }));
    } catch { return null; }
  }

  async function google(query, limit = 5, { key, cx, signal, fetch: fetchFn } = {}) {
    if (!key || !cx) return null;
    try {
      // Not www.googleapis.com: connect-src permits only this name. The key
      // goes in a header, never the address, which a failed request prints.
      const url = `https://customsearch.googleapis.com/customsearch/v1?cx=${encodeURIComponent(cx)}&q=${encodeURIComponent(query)}&num=${limit}`;
      const r = await get(fetchFn)(url, { referrerPolicy: "no-referrer", headers: { "x-goog-api-key": key }, signal });
      if (!r.ok) return null;
      const data = await r.json();
      return (data.items || []).map((it) => ({ title: it.title, snippet: it.snippet || "", url: it.link }));
    } catch { return null; }
  }

  /**
   * DuckDuckGo's plain results page, which needs no key and reads a site
   * filter itself. It is read as any web page is, by the reader handed in,
   * and left when `signal` says the time is up. A page that is not results
   * (a check that a person is asking, say) holds none, and that is the end of
   * it: it is not asked again and not got round.
   */
  async function duckduckgo(query, limit = 5, { read, signal } = {}) {
    const words = String(query || "").replace(/\s+/g, " ").trim();
    if (!read || !words) return [];
    try {
      const late = new Promise((done) => { signal?.addEventListener("abort", () => done(null), { once: true }); });
      const page = await Promise.race([read(`${HOSTS.duckduckgo}?q=${encodeURIComponent(words)}`), late]);
      return page?.html ? window.HCPageFacts.searchResults(page.html, limit).map((r) => ({ ...r, snippet: r.snippet.slice(0, SNIPPET) })) : [];
    } catch { return []; }
  }

  async function wikipedia(query, limit = 3, { signal, fetch: fetchFn } = {}) {
    const f = get(fetchFn);
    try {
      const searchUrl = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(queryOf(query).words)}&format=json&origin=*&srlimit=${limit}&utf8=1`;
      const r = await f(searchUrl, { referrerPolicy: "no-referrer", signal });
      if (!r.ok) return [];
      const data = await r.json();
      const titles = (data.query?.search || []).map((s) => s.title);
      if (!titles.length) return [];
      // The extracts in one call.
      const extractUrl = `https://en.wikipedia.org/w/api.php?action=query&prop=extracts&exintro=1&explaintext=1&titles=${encodeURIComponent(titles.join("|"))}&format=json&origin=*`;
      const e = await f(extractUrl, { referrerPolicy: "no-referrer", signal });
      const ed = await e.json();
      return Object.values(ed.query?.pages || {}).map((p) => ({
        title: p.title,
        snippet: (p.extract || "").slice(0, SNIPPET),
        url: `https://en.wikipedia.org/wiki/${encodeURIComponent((p.title || "").replace(/ /g, "_"))}`,
      })).filter((x) => x.snippet);
    } catch { return []; }
  }

  // Where each search goes, as the question about it names it.
  const HOSTS = {
    tavily: "https://api.tavily.com/search",
    keenable: "https://api.keenable.ai/v1/search",
    google: "https://customsearch.googleapis.com/customsearch/v1",
    duckduckgo: "https://html.duckduckgo.com/html/",
    wiki: "https://en.wikipedia.org/w/api.php",
    pubmed: "https://www.ebi.ac.uk/europepmc/webservices/rest/search",
  };
  const ASKS = { tavily: "Searching the web", keenable: "Searching the web", google: "Searching the web", duckduckgo: "Searching the web", wiki: "Looking up on Wikipedia", pubmed: "Searching Europe PMC" };
  const LIMIT_MS = 12000;

  /**
   * One search whose words a model chose. The words go to a search service,
   * so the person is asked first, as for a web page; `ask(address, why)`
   * resolves true when allowed. The address names the service and the words,
   * so "allow for session" covers the service while a "no", which the guard
   * keeps for the session, covers only that search. Each search keeps its
   * own time, since a question may be on screen for longer than any tool is
   * given. Resolves to what `run(signal)` found, or to { declined: true }.
   */
  async function asking(service, query, run, { ask = async () => true, busy = () => null } = {}) {
    const words = String(query || "").replace(/\s+/g, " ").trim();
    const shown = words.length > 80 ? `${words.slice(0, 80)}...` : words;
    const address = `${HOSTS[service]}?q=${encodeURIComponent(words).replace(/%20/g, "+")}`;
    if (!(await ask(address, `${ASKS[service]} for "${shown}"`))) return { declined: true };
    const job = busy(address);
    try { return await run(typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(LIMIT_MS) : undefined); }
    finally { job?.done?.(); }
  }

  /**
   * The agent's web_search: Tavily, then Keenable, then Google until it closes,
   * then DuckDuckGo, then Wikipedia, each asked about before it is reached,
   * Tavily, Keenable and Google only with their keys, DuckDuckGo only with a
   * page reader. A "no" ends the search there rather than asking about the next service.
   * `wiki: false` leaves Wikipedia to an agent that looks it up by itself.
   *
   * Resolves to { source, answer?, results, note? } or { declined: true }. A
   * person with a Google key and no Tavily one, once Google has closed, also
   * gets { googleClosed: true, searched }: the search that answered, by name.
   */
  async function search(query, { keys = {}, ask, busy, fetch: fetchFn, read, wiki = true, now = Date.now() } = {}) {
    const via = { ask, busy };
    const hasGoogle = !!(keys.google && keys.cx), closed = hasGoogle && googleClosed(now);
    const told = (found, searched) => (closed && !keys.tavily && !keys.keenable ? { ...found, searched, googleClosed: true } : found);
    if (keys.tavily) {
      const t = await asking("tavily", query, (signal) => tavily(query, 5, { key: keys.tavily, signal, fetch: fetchFn }), via);
      if (t?.declined) return t;
      if (t && (t.results.length || t.answer)) return { source: "tavily", answer: t.answer || null, results: t.results.map(({ title, snippet, url }) => ({ title, snippet, url })) };
    }
    if (keys.keenable && !keenableWouldFetch(query)) {
      const k = await asking("keenable", query, (signal) => keenable(query, 5, { key: keys.keenable, signal, fetch: fetchFn }), via);
      if (k?.declined) return k;
      if (k && k.length) return { source: "keenable", results: k };
    }
    if (hasGoogle && !closed) {
      const g = await asking("google", query, (signal) => google(query, 5, { key: keys.google, cx: keys.cx, signal, fetch: fetchFn }), via);
      if (g?.declined) return g;
      if (g && g.length) return { source: "google", results: g };
    }
    if (read) {
      const d = await asking("duckduckgo", query, (signal) => duckduckgo(query, 5, { read, signal }), via);
      if (d?.declined) return d;
      if (d.length) return told({ source: "duckduckgo", results: d, note: "Each result is a title and a snippet, not the whole page." }, "DuckDuckGo");
    }
    const w = wiki ? await asking("wiki", query, (signal) => wikipedia(query, 3, { signal, fetch: fetchFn }), via) : [];
    if (w?.declined) return w;
    if (w.length) return told({ source: "wiki", results: w, note: "Wikipedia only: the web search gave nothing." }, "Wikipedia");
    return told({ source: "none", results: [], note: "No results." }, "");
  }

  window.HCWebSearch = { queryOf, tavily, keenable, keenableWouldFetch, google, duckduckgo, wikipedia, asking, search, googleClosed, HOSTS };
})();
