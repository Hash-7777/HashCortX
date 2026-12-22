// ==============================================================
// Whether a provider's key works
//
// The Test button beside each key in Settings, APIs. A key is proved only by
// an address that refuses a wrong one, and most providers' model lists do.
// Some hand their list to anybody, so a list that arrives there says the app
// can reach them and nothing about the key. Those are asked in another way:
//
//   an address about the key itself, where the provider has one (`testUrl`);
//   or its chat address, sent a question with nothing in it (`empty`). The key
//   is looked at first, so a wrong one is refused as a wrong key; a right one
//   gets a complaint about the question instead. No model runs, so nothing is
//   spent.
//
// SambaNova and NVIDIA, which the app asks through Rust, look at the model
// before the key, so theirs names a model from the list they just gave. A
// model on that list can still be one they will not serve; the next is tried.
//
// What a test finds is kept while the app is open, for the key it was found
// with, so the dot beside a key that failed does not go back to green when
// Settings is opened again.
//
// Everything that reaches the network is passed in. Published as
// window.HCKeyTest. Checked by scripts/checks/key-test.mjs.
// ==============================================================
(function () {
  'use strict';

  /** How many of a provider's own models are tried before saying the test could not tell. */
  const MODELS_TRIED = 3;
  /** A complaint about the question that is really about the key, for a service that answers 400 to both. */
  const ABOUT_THE_KEY = /\b(?:api[ _-]?key|token|credentials?)\b[^.]{0,40}\b(?:invalid|incorrect|not valid|missing|expired|required)\b|\b(?:invalid|incorrect|missing|expired)\b[^.]{0,20}\b(?:api[ _-]?key|token|credentials?)\b/i;

  const cannotTell = (row) => ({ ok: false, error: `${row.name} answered, but did not say whether this key is right. Send one message with it to find out.` });
  const said = (e) => ({ ok: false, error: (e && e.message) || 'Network error' });
  const textOf = (r) => r.text().catch(() => '');

  /**
   * What an answer to an empty question says of the key: true, false, or null
   * when it says nothing of it — an address or a model that is not there.
   */
  function keyAccepted(status, body) {
    if (status === 401 || status === 403) return false;
    if (status === 404) return null;
    if (status === 400 || status === 422) return !ABOUT_THE_KEY.test(String(body || ''));
    return status >= 200 && status < 300 ? true : undefined;
  }

  /**
   * deps:
   *   fetch(url, init), signal(ms)
   *   bridge(via, route, { key, body, signal })   a provider only the app can reach
   *   bridgeFor(provider, key)                    which of those a key goes through, or null
   *   moonshot(key, signal)                       => the words for the address that answered
   *   httpError(provider, status, body)           a refusal, in words
   *   chatModels(provider, ids)                   the ids a question can be sent to, the likeliest first
   */
  function create(deps) {
    const found = new Map();
    const refused = async (row, r, body) => ({ ok: false, error: deps.httpError(row.id, r.status, body === undefined ? await textOf(r) : body) });

    /** SambaNova, NVIDIA, Cloudflare and Kimi Code, through the app. */
    async function throughTheApp(row, via, key) {
      const r = await deps.bridge(via, 'models', { key, signal: deps.signal(8000) });
      if (!r.ok) return refused(row, r);
      if (!row.empty) return { ok: true, note: via === 'kimi-code' ? 'Connected to Kimi Code' : 'The key works' };
      const list = await r.json().catch(() => null);
      const ids = ((list && list.data) || []).map((m) => m && m.id).filter((id) => typeof id === 'string');
      for (const model of deps.chatModels(row.id, ids).slice(0, MODELS_TRIED)) {
        const a = await deps.bridge(via, 'chat', { key, body: JSON.stringify({ model, messages: [], max_tokens: 1 }), signal: deps.signal(8000) });
        const body = await textOf(a);
        const good = keyAccepted(a.status, body);
        if (good === true) return { ok: true, note: 'The key works' };
        if (good !== null) return refused(row, a, body);
      }
      return cannotTell(row);
    }

    async function ask(row, key) {
      const via = deps.bridgeFor(row.id, key);
      if (via) return throughTheApp(row, via, key);
      if (row.auth === 'moonshot') return { ok: true, note: `Connected via ${await deps.moonshot(key, deps.signal(8000))}` };
      if (!row.testUrl) return { ok: false, error: `${row.name} has no way to test a key. Send one message with it to find out.` };
      // A key never goes in the address, which a failed request prints to the console.
      const headers = row.auth === 'google' ? { 'x-goog-api-key': key }
        : row.auth === 'anthropic' ? { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' }
          : { Authorization: `Bearer ${key}` };
      const init = { method: 'GET', referrerPolicy: 'no-referrer', headers, signal: deps.signal(8000) };
      if (!row.empty) {
        const r = await deps.fetch(row.testUrl, init);
        return r.ok ? { ok: true, note: 'The key works' } : refused(row, r);
      }
      const r = await deps.fetch(row.testUrl, { ...init, method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: '{}' });
      const body = await textOf(r);
      const good = keyAccepted(r.status, body);
      return good === true ? { ok: true, note: 'The key works' } : good === null ? cannotTell(row) : refused(row, r, body);
    }

    return {
      /** Ask a provider whether this key works: `{ ok, note }` or `{ ok: false, error }`. */
      async test(row, typed) {
        const key = String(typed || '').trim();
        if (!key) return { ok: false, error: 'No API key entered' };
        const result = await ask(row, key).catch(said);
        found.set(row.id, { key, ok: result.ok });
        return result;
      },
      /** The dot beside a key: 'err' after a test this key failed, 'ok' for any other key, '' for none. */
      dot(row, typed) {
        const key = String(typed || '').trim();
        const last = found.get(row.id);
        return !key ? '' : last && last.key === key && !last.ok ? 'err' : 'ok';
      },
    };
  }

  window.HCKeyTest = { create, keyAccepted, MODELS_TRIED };
})();
