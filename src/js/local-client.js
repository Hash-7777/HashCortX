// ============================================================
// local-client.js — one way of talking to a model on this computer
//
// The chat, the side-by-side view, the agents and every mode each wrote out
// their own request to Ollama and their own reading of its reply. Each read
// only the words, so a model that thinks before it answers sat silent for as
// long as it thought, with its thinking thrown away; a failure Ollama reports
// part-way through a reply was never read at all; and each copy chose its own
// window and its own lifetime for the model.
//
// A model is kept loaded for as long as Ollama keeps any model after a
// request — five minutes unless the person set it otherwise, here in Settings
// (js/local-keep.js) or on the server — and never for good. A caller working
// through steps, such as HashGentic or an agent, may ask for longer when the
// person has not chosen (`keepFor`): Ollama keeps what it has read of a
// conversation only while the model is loaded, and a pause to read an answer
// or wait on a test otherwise starts the next step from nothing. Held for good, a model marked to make room for another was kept by the
// next request to it, and on a computer short of memory the other model
// waited until it was given up on.
//
// There is one request and one reading of the reply now. The reply is read as
// it arrives: the words, the thinking, and the tool calls, each handed to the
// caller as it comes, and the whole returned at the end with Ollama's own
// counts. A model that writes its thinking into its words between think tags
// has it taken out of the answer the same way.
//
// Where the model runs, on the graphics chip, in main memory or wherever
// Ollama decides, is the person's choice in Settings (js/local-place.js), and
// every request and warm-up carries it.
//
// A REPLY THAT ENDS WITH NOTHING IN IT IS A SERVER THAT STOPPED. When a model
// runs out of memory part-way, Ollama ends the reply at once: no word, and
// none of the closing line it ends every reply with. That was read as a model
// with nothing to say, and HashGentic stopped with "No response from model".
// A model asked to sit on the graphics chip alone runs out of it at a window
// that holds more than the chip does, so such a request is made once more
// with Ollama placing the model itself, once the model that failed has been
// let go (asked straight away, it reached the failed one again and came back
// empty at once), and the window is remembered for that
// model: later requests and warm-ups at it or above are placed by Ollama too,
// and js/local-fit.js says what runs on the processor. Anywhere else the
// failure is said for what it is.
//
// `warm` loads a model ahead of the request that needs it, at the window that
// request will use, so the first answer does not wait for the load.
//
// Pure apart from the network call it is given. Published as window.HCLocal.
// Checked by scripts/checks/local-client.mjs.
// ============================================================
(function () {
  "use strict";

  /** The body of one request to Ollama's chat. */
  function body({ model, messages, stream = true, temperature, numCtx, numPredict, json, tools, keepAlive, keepFor, think, ollamaPlaces = false }) {
    const options = {};
    if (Number.isFinite(numCtx)) options.num_ctx = numCtx;
    // An answer held to a schema can only end when its JSON closes, and a small
    // model can keep adding to a list without end; its length is bounded.
    // Every other answer ends where its window does. Left unbounded, Ollama
    // makes room by dropping the start of the conversation and writes on, so
    // a small model repeating itself never stopped: an agent on a 3B model
    // wrote for its whole five minutes and was given up on.
    const C = typeof window !== "undefined" && window.HCLocalContext;
    const room = C && Number.isFinite(numCtx) && Array.isArray(messages) && messages.length
      ? Math.max(1024, numCtx - C.tokensOf(Array.isArray(tools) && tools.length ? [...messages, { content: JSON.stringify(tools) }] : messages))
      : 0;
    const limit = Number.isFinite(numPredict) && numPredict > 0 ? numPredict : room;
    if (limit) options.num_predict = limit;
    if (Number.isFinite(temperature)) options.temperature = temperature;
    // Where it runs, if the person chose (js/local-place.js); otherwise, or when the chip alone cannot hold it, Ollama decides.
    const P = typeof window !== "undefined" && window.HCLocalPlace;
    if (P && !ollamaPlaces) Object.assign(options, P.options());
    // A time the caller asks for wins; otherwise the one the person chose in
    // Settings, if they chose one (js/local-keep.js); otherwise the caller's
    // preference for work in steps; otherwise Ollama's own.
    const K = typeof window !== "undefined" && window.HCLocalKeep;
    const kept = keepAlive !== undefined ? keepAlive : (K && K.value()) || keepFor || undefined;
    return {
      model,
      messages,
      stream,
      ...(kept !== undefined ? { keep_alive: kept } : {}),
      ...(json ? { format: json === true ? "json" : json } : {}),
      ...(Array.isArray(tools) && tools.length ? { tools } : {}),
      ...(typeof think === "boolean" ? { think } : {}),
      options,
    };
  }

  /**
   * Thinking a model writes into its words, between <think> tags at the very
   * start, taken out as it streams. Only a reply that opens on the tag counts,
   * so an answer that talks about the tag is left alone.
   */
  function thinkTags() {
    let state = "start";   // start | inside | answer
    let held = "";
    return function feed(delta) {
      const out = { answer: "", thinking: "" };
      if (state === "answer") { out.answer = delta; return out; }
      held += delta;
      if (state === "start") {
        const lead = held.replace(/^\s+/, "");
        if (!lead) return out;
        if ("<think>".startsWith(lead)) return out;          // could still be the tag
        if (!lead.startsWith("<think>")) { state = "answer"; out.answer = held; held = ""; return out; }
        state = "inside";
        held = lead.slice("<think>".length);
      }
      const end = held.indexOf("</think>");
      if (end < 0) {
        // Keep back what could be the start of the closing tag.
        let keep = 0;
        for (let k = Math.min(7, held.length); k > 0; k--) if ("</think>".startsWith(held.slice(-k))) { keep = k; break; }
        out.thinking = held.slice(0, held.length - keep);
        held = held.slice(held.length - keep);
        return out;
      }
      out.thinking = held.slice(0, end);
      out.answer = held.slice(end + "</think>".length).replace(/^\s+/, "");
      held = "";
      state = "answer";
      return out;
    };
  }

  /**
   * A streamed reply read to its end. `lines` are Ollama's events in order.
   * Words and thinking are handed on as they come; the result is the whole.
   */
  async function read(lines, { onToken, onThinking } = {}) {
    const split = thinkTags();
    let content = "";
    let thinking = "";
    let last = null;
    const calls = [];
    const think = (text) => {
      if (!text) return;
      thinking += text;
      if (onThinking) onThinking(text, thinking);
    };
    for await (const evt of lines) {
      if (!evt || typeof evt !== "object") continue;
      if (evt.error) throw new Error(`Ollama: ${typeof evt.error === "string" ? evt.error : JSON.stringify(evt.error)}`);
      const m = evt.message || {};
      think(m.thinking);
      if (m.content) {
        const part = split(m.content);
        think(part.thinking);
        if (part.answer) {
          content += part.answer;
          if (onToken) onToken(part.answer, content);
        }
      }
      if (Array.isArray(m.tool_calls)) calls.push(...m.tool_calls);
      if (evt.done) last = evt;
    }
    return { content, thinking, tool_calls: calls, last };
  }

  /**
   * One request to a local model, read as it arrives. `request` is what
   * `body` takes; `lineReader` turns the response body into events.
   */
  function chat(host, request, options) {
    // Counted while it runs, so the title bar names the model answering (js/model-now.js).
    const now = typeof window !== "undefined" && window.HCModelNow;
    return now ? now.around(request && request.model, () => ask(host, request, options)) : ask(host, request, options);
  }

  /** The smallest window at which each model was found not to fit on the graphics chip alone: host|model -> window. */
  const offChip = new Map();
  const onChipOnly = () => { const P = typeof window !== "undefined" && window.HCLocalPlace; return !!P && P.value() === "gpu"; };
  /** Whether Ollama places the model for a request at `numCtx`: the chip alone was asked for and is known not to hold it there. */
  function ollamaPlacesAt(host, model, numCtx) {
    const at = offChip.get(`${host}|${model}`);
    return onChipOnly() && at !== undefined && (!Number.isFinite(numCtx) || numCtx >= at);
  }

  /** What is said when the model server ended a reply with nothing in it. */
  const STOPPED = "Ollama ended the reply before writing anything, which it does when the model runs out of memory part-way. " +
    "Try a smaller model, or close other apps to free memory, and send it again.";

  /**
   * Let a model that failed go, and wait until Ollama no longer lists it, so
   * the next request loads it afresh: at most `tries` looks, `gap` ms apart.
   */
  async function letGo(host, model, { fetchFn, wait = (ms) => new Promise((r) => setTimeout(r, ms)), tries = 10, gap = 500 } = {}) {
    await fetchFn(`${host}/api/generate`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model, keep_alive: 0 }) }).catch(() => null);
    for (let i = 0; i < tries; i++) {
      const listed = await fetchFn(`${host}/api/ps`).then((r) => (r && r.ok && r.json ? r.json() : null), () => null);
      if (!listed || !(listed.models || []).some((m) => m && (m.model === model || m.name === model))) return true;
      await wait(gap);
    }
    return false;
  }

  async function ask(host, request, { signal, onToken, onThinking, fetchFn = (...a) => fetch(...a), lineReader, wait } = {}) {
    // A model on another local app is reached its own way (js/local-apps.js).
    const apps = typeof window !== "undefined" && window.HCLocalApps;
    if (apps && apps.isLocalApp(request.model)) return apps.chat(request.model, request, { signal, onToken, onThinking });
    const ollamaPlaces = !!request.ollamaPlaces || ollamaPlacesAt(host, request.model, request.numCtx);
    const res = await fetchFn(`${host}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body({ ...request, ollamaPlaces, stream: true })),
      signal,
    });
    if (!res.ok) throw placed(new Error(`Ollama HTTP ${res.status}: ${String(await res.text()).slice(0, 300)}`));
    const lines = (lineReader || window.HCStreamSSE.jsonLines)(res.body);
    let reply;
    try { reply = await read(lines, { onToken, onThinking }); } catch (err) { throw placed(err); }
    if (!reply.last && !reply.content && !reply.tool_calls.length && !(signal && signal.aborted)) {
      // Asked again only when nothing arrived at all: thinking already shown would be shown twice.
      if (onChipOnly() && !ollamaPlaces && !reply.thinking) {
        const key = `${host}|${request.model}`;
        if (Number.isFinite(request.numCtx)) offChip.set(key, Math.min(offChip.get(key) ?? Infinity, request.numCtx));
        else offChip.set(key, 0);
        await letGo(host, request.model, { fetchFn, wait });
        return ask(host, { ...request, ollamaPlaces: true }, { signal, onToken, onThinking, fetchFn, lineReader, wait });
      }
      throw new Error(STOPPED);
    }
    // How fast it wrote, kept for the steps that cost more where a model is slow (js/local-speed.js).
    const S = typeof window !== "undefined" && window.HCLocalSpeed;
    if (S && reply.last) S.record(host, request.model, reply.last);
    // Where the model sat at this window, for the next window chosen (js/local-context.js).
    const C = typeof window !== "undefined" && window.HCLocalContext;
    if (C && C.measure) C.measure(host, request.model, request.numCtx, fetchFn).catch(() => null);
    return reply;
  }

  /** A failure, with a way back added when the graphics chip alone could not hold the model. */
  function placed(err) {
    const P = typeof window !== "undefined" && window.HCLocalPlace;
    const hint = P && err instanceof Error ? P.tooBigHint(err.message) : "";
    if (hint) { try { err.message = `${err.message} ${hint}`; } catch {} }
    return err;
  }

  const warming = new Map();   // host|model|window|place -> when it was last asked for

  /**
   * Load a model at the window its next request will use, so that request
   * does not wait for it. Asked at most once a minute for the same window and
   * the same place to run;
   * a model already loaded at it answers at once. It stays loaded as long as
   * any model does, and no longer (see above).
   */
  function warm(host, model, numCtx, { fetchFn = (...a) => fetch(...a), now = Date.now() } = {}) {
    if (!host || !model || /^(?:cloud|local):/.test(String(model))) return Promise.resolve(false);
    const P = typeof window !== "undefined" && window.HCLocalPlace;
    const ollamaPlaces = ollamaPlacesAt(host, model, numCtx);
    const key = `${host}|${model}|${numCtx}|${P && !ollamaPlaces ? P.value() : ""}`;
    if (warming.has(key) && now - warming.get(key) < 60000) return Promise.resolve(false);
    warming.set(key, now);
    return fetchFn(`${host}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body({ model, messages: [], stream: false, numCtx, ollamaPlaces })),
    }).then((r) => !!(r && r.ok), () => false);
  }

  /**
   * What to tell the person when the local model app answered 403: it is
   * running, and refused this app's page, which is not the same as being
   * off. Ollama answers a page only from the addresses it allows, and on
   * Windows this app's page comes from one it does not allow by default,
   * http://tauri.localhost; the app said only "Local host offline". '' for
   * any other answer.
   */
  function refusedHint(status, origin) {
    if (Number(status) !== 403) return "";
    const from = /^https?:\/\/[^\s"]+$/.test(String(origin || "")) ? String(origin) : "";
    if (!from) return "The local model app is running but refused this app. Allow this app's address in its OLLAMA_ORIGINS setting, then restart it.";
    return `The local model app is running but refused this app, whose address is ${from}. Allow it by setting OLLAMA_ORIGINS to ${from} and restarting Ollama; ` +
      `on Windows, run setx OLLAMA_ORIGINS "${from}" and reopen Ollama.`;
  }

  /**
   * Whether something is listening at `url`, when a request to it failed with
   * no answer to read. A page cannot see the answer of a server that did not
   * allow it (Ollama's 403 to an address it does not know arrives as "Failed
   * to fetch"), so a refusal and an app that is off look the same. A request
   * that asks for no answer at all succeeds exactly when something answers,
   * and fails when nothing does.
   */
  function probe(url, { fetchFn = (...a) => fetch(...a), ms = 3000 } = {}) {
    const stop = typeof AbortController === "function" ? new AbortController() : null;
    const timer = stop ? setTimeout(() => stop.abort(), ms) : null;
    return fetchFn(url, { mode: "no-cors", cache: "no-store", ...(stop ? { signal: stop.signal } : {}) })
      .then(() => true, () => false)
      .finally(() => { if (timer) clearTimeout(timer); });
  }

  window.HCLocal = { body, thinkTags, read, chat, warm, refusedHint, probe, ollamaPlacesAt, letGo, STOPPED };
})();
