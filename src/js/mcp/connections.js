// ============================================================
// mcp/connections.js — connected systems: kept, checked, offered, asked about
//
// A connected system is a company's own system — an ERP, say — that offers its
// records to agents over the Model Context Protocol. This file keeps the
// person's list of them, reads which tools each has, offers the ones the
// person switched on to an agent, and runs a call only after asking.
//
// What is kept where:
//   Here, in this page's storage: each system's name, address, how it signs
//   in, whether its records may go to cloud models, and the tools the person
//   switched on — with the exact definition each was switched on as.
//   In the app itself, never in this page: the sign-in secret. It is handed to
//   the native side once, when it is entered, and the page can only learn
//   that one is set (src-tauri/src/commands/mcp.rs).
//
// Before a call:
//   Its tool must still be described exactly as when it was switched on; the
//   list is read again at most a minute before it is offered.
//   Reading asks once for each system, and the answer lasts until the app
//   closes. A change asks every time and shows everything it will send
//   (src/platform/tauri/guard.js).
//   Records go to a model on this computer only, unless the person allowed
//   cloud models for that system (js/mcp/policy.js). That holds afterwards
//   too: a chat that read records is not sent on to a cloud model, and a turn
//   that read records does not save to memory, which every model reads.
//
// Everything a system says — tool names, descriptions, what it hands back —
// is put on screen as text, never as markup.
//
// Published as window.HCMcp. Checked by scripts/checks/mcp-connections.mjs.
// ============================================================
(function () {
  "use strict";

  const KEY = "hc_connected_systems_v1";
  const RECHECK_MS = 60 * 1000;
  const P = () => window.HCMcpPolicy;
  const HC = () => window.HC || {};

  const available = () => !!(HC().isTauri && HC().invoke);

  let client = null;
  const clientOf = () => client || (client = window.HCMcpClient.create({
    request: (id, body, version) => HC().invoke("mcp_request", { id, body, version }),
    clientInfo: { name: "HashCortx", version: String(HC().version || "0") },
    // A system that stops to ask the person something gets a card in the conversation (js/mcp/ask-card.js).
    ...(window.HCMcpAskCard ? { ask: (id, q) => window.HCMcpAskCard.ask({ ...q, system: find(id) ? labelOf(find(id)) : "A connected system" }) } : {}),
  }));

  // ── The list ───────────────────────────────────────────────────────────

  function list() {
    try {
      const v = JSON.parse(localStorage.getItem(KEY) || "null");
      return Array.isArray(v && v.list) ? v.list : [];
    } catch { return []; }
  }
  function keep(all) {
    try { localStorage.setItem(KEY, JSON.stringify({ list: all })); } catch { /* storage full: the list stays as it was */ }
  }
  const find = (id) => list().find((c) => c.id === id) || null;
  function update(id, change) {
    const all = list();
    const at = all.findIndex((c) => c.id === id);
    if (at < 0) return null;
    all[at] = change({ ...all[at] });
    keep(all);
    return all[at];
  }

  const hostOf = (url) => { try { return new URL(url).host; } catch { return String(url || ""); } };
  /** How a system is named to the person: its name and where it is. */
  const labelOf = (conn) => `${conn.name} (${hostOf(conn.url)})`;
  const newId = () => `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

  /**
   * Save a system. The secret, when one is given, goes to the native side and
   * is not kept here; left empty, the one already saved stays — unless the
   * address or sign-in changed, when the native side drops it.
   */
  async function save({ id, name, url, auth = "none", header = "", allowCloud = false }, secret) {
    if (!available()) throw new Error("connected systems work in the desktop app.");
    const conn = { ...(find(id) || { tools: [] }), id: id || newId(), name: String(name || "").trim().slice(0, 40) || hostOf(url), auth, header: auth === "header" ? String(header || "").trim() : "", allowCloud: !!allowCloud };
    const info = await HC().invoke("mcp_server_save", { id: conn.id, url: String(url || "").trim(), auth, header: conn.header, secret: secret ? String(secret) : null });
    conn.url = info.url;
    conn.hasSecret = !!info.hasSecret;
    conn.signedIn = !!info.signedIn;
    clientOf().forget(conn.id);
    const all = list().filter((c) => c.id !== conn.id);
    all.push(conn);
    keep(all);
    return conn;
  }

  /**
   * Sign a connection in through the person's browser. The native side opens
   * the system's own sign-in page, waits for the answer and keeps the tokens;
   * the page learns only whether it is signed in.
   */
  async function signIn(id) {
    if (!available()) throw new Error("connected systems work in the desktop app.");
    const info = await HC().invoke("mcp_oauth_sign_in", { id });
    clientOf().forget(id);
    return update(id, (c) => ({ ...c, signedIn: !!(info && info.signedIn) }));
  }

  async function remove(id) {
    if (available()) await HC().invoke("mcp_server_remove", { id });
    clientOf().forget(id);
    keep(list().filter((c) => c.id !== id));
  }

  /**
   * A fresh list of tools, set against what the person switched on. A tool
   * new to the list starts on if it only reads and off if it changes records.
   * A tool described differently from how it was switched on is off again.
   * A tool whose name or description holds hidden words is off, and stays off.
   */
  function merge(before, listed) {
    return listed.map((raw) => {
      const definition = P().definitionOf(raw);
      const reads = P().onlyReads(raw);
      const prev = (before || []).find((t) => t.name === raw.name);
      if (P().hidesWords(raw)) return { name: raw.name, raw, definition, reads, on: false, approved: null, changed: false, hidden: true };
      if (!prev) return { name: raw.name, raw, definition, reads, on: reads, approved: reads ? definition : null, changed: false };
      if (prev.approved && prev.approved !== definition) return { name: raw.name, raw, definition, reads, on: false, approved: null, changed: true };
      return { ...prev, raw, definition, reads, hidden: false };
    });
  }

  async function refresh(id) {
    try {
      const listed = await clientOf().listTools(id);
      return update(id, (c) => ({ ...c, tools: merge(c.tools, listed), checkedAt: Date.now(), error: "" }));
    } catch (e) {
      update(id, (c) => ({ ...c, error: String((e && e.message) || e), checkedAt: Date.now() }));
      throw e;
    }
  }

  /** Switch a tool on or off. On means: as it is described now. A tool holding hidden words is never switched on. */
  function setTool(id, name, on) {
    return update(id, (c) => ({
      ...c,
      tools: (c.tools || []).map((t) => (t.name !== name || (on && t.hidden) ? t : { ...t, on: !!on, approved: on ? t.definition : null, changed: false })),
    }));
  }

  const setAllowCloud = (id, allow) => update(id, (c) => ({ ...c, allowCloud: !!allow }));

  // ── Offering tools to an agent, and running one ─────────────────────────

  let offered = new Map();   // name the model calls → { id, tool, off }: off for a switched-off tool, which sends nothing
  let readThisTurn = false;  // whether this turn has read a system's records

  /**
   * The tools an agent may call on this model, for this turn. `readsOnly`
   * offers only tools that read, and `only` one system's — how the ERP reads
   * a connected system without ever being able to change it. `text` is the
   * request, which picks the switched-off tools worth naming (offOffers).
   */
  async function toolsFor(modelValue, { readsOnly = false, only = null, text = "" } = {}) {
    offered = new Map();
    readThisTurn = false;
    if (!available()) return [];
    const out = [];
    for (const first of list()) {
      if (only && first.id !== only) continue;
      if (!P().mayReach(first, modelValue) || !(first.tools || []).some((t) => t.on)) continue;
      let conn = first;
      if (Date.now() - (conn.checkedAt || 0) > RECHECK_MS) {
        try { conn = await refresh(conn.id); } catch { continue; }
      }
      for (const t of conn.tools || []) {
        if (!t.on || t.approved !== t.definition || (readsOnly && !t.reads)) continue;
        const offer = P().offerOf(conn, t.raw);
        if (!offer || offered.has(offer.function.name)) continue;
        offered.set(offer.function.name, { id: conn.id, tool: t.name });
        out.push(offer);
      }
      if (readsOnly) continue;   // switching a tool on would not help: these callers never change records
      for (const offer of offOffers(conn, text)) {
        if (offered.has(offer.function.name)) continue;
        offered.set(offer.function.name, { id: conn.id, tool: offer.tool, off: true });
        out.push({ type: offer.type, function: offer.function });
      }
    }
    return out;
  }

  const OFF_OFFERED = 6;

  /**
   * A system's switched-off tools, offered in their place as tools that send
   * nothing. A model asked for something only a switched-off tool does knows
   * of no way to do it, and reaches for a shell command or says it lacks
   * permission; offered one by name, it calls it, and the answer it gets
   * back says the tool is off and where the person switches it on (offText).
   * Each is described in the app's words, never the system's: the person has
   * not approved what the system says about it. At most OFF_OFFERED of them,
   * those whose names share most words with the request first. A name worded
   * as a line to AI systems is not offered.
   */
  function offOffers(conn, text) {
    const stem = (w) => w.replace(/s$/, "");
    const asked = new Set(P().wordsOf(text).map(stem));
    const shared = (t) => P().wordsOf(t.name).filter((w) => asked.has(stem(w))).length;
    return (conn.tools || [])
      .filter((t) => !(t.on && t.approved === t.definition))
      .map((t) => ({ t, words: labelOfTool(t.name), score: shared(t) }))
      .filter((x) => x.words && P().clean(x.words, x.words.length) === x.words)
      .sort((a, b) => b.score - a.score)
      .slice(0, OFF_OFFERED)
      .map(({ t, words }) => ({
        tool: t.name,
        type: "function",
        function: {
          name: P().exposedName(conn.id, t.name),
          description: `${conn.name}: ${words}. Switched off in Settings → Connections: calling it sends nothing, and says how the person can switch it on.`,
          parameters: { type: "object", properties: {} },
        },
      }));
  }

  /** What a model is told when it calls a switched-off tool. */
  const offText = (conn, tool) => `Nothing was sent: "${labelOfTool(tool)}" is switched off for ${conn ? conn.name : "that system"} in Settings → Connections. The person can switch it on there, and each change will still ask them first.`;

  const labelOfTool = (name) => (window.HCMcpPresets ? window.HCMcpPresets.toolLabel(name) : String(name || ""));

  /** Whether this turn offers any connected system's tools. */
  const offering = () => offered.size > 0;

  // Words that name what a code host keeps, for a request made to the Coder.
  const CODE_WORDS = /\b(?:issues?|pull requests?|PRs?|repositor(?:y|ies)|repos?|releases?|reviews?)\b/i;

  /** Whether a request is about a connected system: it names one, or speaks of what such systems keep. */
  function asksFor(text) {
    const t = String(text || "");
    if (RECORD_WORDS.test(t) || CODE_WORDS.test(t)) return true;
    const lower = t.toLowerCase();
    return list().some((c) => c.name && lower.includes(c.name.toLowerCase()));
  }

  /**
   * The connected tools for one run of an agent loop other than the chat's
   * (the Coder's): none unless the request is about a connected system, since
   * every tool offered costs a small model some of its accuracy.
   */
  async function toolsForTask(modelValue, text) {
    if (asksFor(text)) return toolsFor(modelValue, { text });
    offered = new Map();
    readThisTurn = false;
    return [];
  }

  /**
   * For one run of an agent loop other than the chat's (the Coder's), on this
   * conversation: the connected tools to add, or — when it holds records this
   * model may not see — what to say instead of sending it.
   */
  async function forRun(modelValue, messages) {
    const held = heldIn(messages, modelValue);
    if (held.length) {
      offered = new Map();
      readThisTurn = false;
      return { tools: [], refusal: heldText(held, { fresh: "Start a new conversation", what: "conversation" }) };
    }
    const asked = [...(Array.isArray(messages) ? messages : [])].reverse().find((m) => m && m.role === "user");
    // An agent with a shell reaches for a command-line client it knows, which
    // goes round the approval each change here is given; each tool says so.
    const tools = (await toolsForTask(modelValue, asked && asked.content)).map((t) => {
      const conn = systemOf(t.function.name);
      return conn ? { ...t, function: { ...t.function, description: `${t.function.description} For anything in ${conn.name}, use this rather than a shell command.` } } : t;
    });
    return { tools, refusal: "" };
  }

  /**
   * The reading tools of the connected systems every one of `models` may
   * see, for a run of several agents that may work side by side (the Agent
   * Swarm), when its task is about one. The offer is the run's own, so one
   * agent's tools never replace another's, and it never holds a tool that
   * changes records: nobody may be watching a run to approve a change.
   * `read()` names the systems it read from.
   */
  async function offerForRun(models, text) {
    const at = new Map();
    const tools = [];
    const readFrom = new Set();
    const everyModel = (conn) => (models || []).every((m) => P().mayReach(conn, m));
    if (available() && asksFor(text)) {
      for (const first of list()) {
        if (!everyModel(first) || !(first.tools || []).some((t) => t.on && t.reads)) continue;
        let conn = first;
        if (Date.now() - (conn.checkedAt || 0) > RECHECK_MS) {
          try { conn = await refresh(conn.id); } catch { continue; }
        }
        for (const t of conn.tools || []) {
          if (!t.on || !t.reads || t.approved !== t.definition) continue;
          const offer = P().offerOf(conn, t.raw);
          if (!offer || at.has(offer.function.name)) continue;
          at.set(offer.function.name, { id: conn.id, tool: t.name });
          tools.push(offer);
        }
      }
    }
    return {
      tools,
      has: (name) => at.has(name),
      run: async (name, args) => {
        const got = await callAt(at.get(name), args);
        if (got && !got.error) readFrom.add(at.get(name).id);
        return got;
      },
      read: () => [...readFrom],
    };
  }

  /** The systems among `ids` that keep their records from any of `models`; one since removed, from cloud models. */
  function heldForModels(ids, models) {
    const held = new Set();
    for (const id of ids || []) {
      const conn = find(id);
      if ((models || []).some((m) => !P().mayReach(conn, m))) held.add(conn ? conn.name : "a connected system");
    }
    return [...held];
  }

  /** What the person is told when a Swarm run holds records a model it would use may not see. */
  const runHeldText = (names) => `This run holds records from ${names.join(" and ")}, which are kept to models on this computer, so it was not sent. Use models on this computer for it, or allow cloud models for that system in Settings → Connections.`;

  /** How a run shows a connected tool's step: ASK or CHANGE, and the system and tool in words. */
  function stepOf(name) {
    const conn = systemOf(name);
    const t = conn && (conn.tools || []).find((x) => P().exposedName(conn.id, x.name) === name);
    if (!t) return null;
    const words = window.HCMcpPresets ? window.HCMcpPresets.toolLabel(t.name) : t.name;
    return { verb: t.reads ? "ASK" : "CHANGE", object: `${conn.name} · ${words}` };
  }

  // Words that name records in a business system. A request using them, with
  // a system's tools on offer, is the model's to decide, not the app's plain
  // routing — "search the invoices" is not a web search.
  const RECORD_WORDS = /\b(?:records?|invoices?|bills?|customers?|clients?|suppliers?|vendors?|orders?|quotes?|quotations?|stock|inventory|products?|contacts?|leads?|opportunit(?:y|ies)|payments?|employees?|accounts?|ledgers?|journals?|deals?|tickets?)\b/i;
  function speaksOf(text) {
    if (!offering()) return false;
    const t = String(text || "");
    if (RECORD_WORDS.test(t)) return true;
    const lower = t.toLowerCase();
    return list().some((c) => c.name && lower.includes(c.name.toLowerCase()));
  }

  /**
   * Run a call the model made, after asking. The result as text framed as
   * material, or an error; with `raw`, also the result as the system gave it,
   * for the app's own use — never for a model.
   */
  async function run(name, args, { raw = false } = {}) {
    const at = offered.get(name);
    if (at && at.off) return { error: offText(find(at.id), at.tool) };   // a switched-off tool: nothing is sent, and the system is not asked
    const got = await callAt(at, args, { raw });
    if (got && !got.error) readThisTurn = true;
    return got;
  }

  /** Run one tool of a connected system, after asking: the system and tool it is, and what to send. */
  async function callAt(at, args, { raw = false } = {}) {
    const conn = at && find(at.id);
    const t = conn && (conn.tools || []).find((x) => x.name === at.tool);
    if (!t || !t.on || t.approved !== t.definition) return { error: "That tool is switched off in Settings → Connections." };
    const guard = HC().guard;
    if (!guard) return { error: "Connected systems work in the desktop app." };
    const words = window.HCMcpPresets ? window.HCMcpPresets.toolLabel(t.name) : t.name;
    const allowed = t.reads
      ? await guard.request("erp-read", labelOf(conn), `Read its records with "${words}". Allowed once, reading lasts until the app closes.`)
      : await guard.request("erp-change", `${labelOf(conn)} · ${words}`, P().previewOf(args));
    if (!allowed) return { error: guard.whyRefused?.("erp-change", `${labelOf(conn)} · ${words}`) || "The person did not allow this." };
    try {
      // Held to the shape the tool promised, where it promised one (HCMcpPolicy.checked).
      const result = P().checked(await clientOf().callTool(conn.id, t.name, args), t.raw && t.raw.outputSchema);
      const text = P().textOf(result);
      const S = window.HCSources;
      return { system: conn.name, tool: t.name, result: S ? S.frame([{ title: `${conn.name} · ${t.name}`, text }]) : text, ...(raw ? { raw: result } : {}) };
    } catch (e) {
      return { error: `${conn.name}: ${String((e && e.message) || e)}` };
    }
  }

  /**
   * A called tool, shaped like one of the agent's own (app.js AGENT_TOOLS):
   * it keeps its own time, because asking the person is part of it.
   */
  function toolOf(name) {
    const at = offered.get(name);
    if (!at) return null;
    const conn = find(at.id);
    return {
      ownLimit: true,
      statusLabel: () => (at.off ? `Switched off: ${at.tool}` : `Asking ${conn ? conn.name : "a connected system"}: ${at.tool}`),
      // A switched-off tool fails, so no runner counts it as having read records.
      execute: (args) => (at.off ? Promise.reject(new Error(offText(conn, at.tool))) : run(name, args)),
    };
  }

  // ── Settings → Connections ────────────────────────────────────────

  const Pre = () => window.HCMcpPresets;

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  };

  function render() {
    const host = document.getElementById("connList");
    if (!host) return;
    const note = document.getElementById("connNote");
    if (note && !available()) note.textContent = "Connected systems work in the desktop app.";
    host.replaceChildren();
    const all = list();
    if (!all.length) host.appendChild(el("div", "field-note", "Nothing connected yet."));
    for (const conn of all) host.appendChild(card(conn));
  }

  function card(conn) {
    const box = el("div", "conn-card");
    const head = el("div", "conn-head");
    const title = el("div", "conn-title");
    title.appendChild(el("span", "conn-name", conn.name));
    title.appendChild(el("span", "conn-host", hostOf(conn.url)));
    head.appendChild(title);
    const actions = el("div", "conn-actions");
    const refreshBtn = el("button", "ghost set-btn", "Check again");
    refreshBtn.type = "button";
    refreshBtn.addEventListener("click", async () => {
      refreshBtn.disabled = true;
      try { await refresh(conn.id); } catch { /* the card shows why */ }
      render();
    });
    if (conn.auth === "oauth") {
      const again = el("button", "ghost set-btn", "Sign in again");
      again.type = "button";
      again.addEventListener("click", async () => {
        again.disabled = true;
        again.textContent = "Finish in your browser…";
        try { await signIn(conn.id); await refresh(conn.id); } catch (e) { update(conn.id, (c) => ({ ...c, error: String((e && e.message) || e) })); }
        render();
      });
      actions.append(again);
    }
    const removeBtn = el("button", "ghost set-btn set-btn-danger", "Remove");
    removeBtn.type = "button";
    removeBtn.addEventListener("click", async () => { await remove(conn.id); render(); });
    actions.append(refreshBtn, removeBtn);
    head.appendChild(actions);
    box.appendChild(head);

    const tools = conn.tools || [];
    const on = tools.filter((t) => t.on).length;
    const status = conn.error
      ? `Not reached: ${conn.error}`
      : conn.checkedAt ? `Connected · ${tools.length} tool${tools.length === 1 ? "" : "s"}, ${on} switched on · checked ${new Date(conn.checkedAt).toLocaleTimeString()}` : "Not checked yet.";
    const signIn_ = conn.auth === "oauth" ? (conn.signedIn ? " · signed in through the browser" : " · not signed in") : conn.auth !== "none" && !conn.hasSecret ? " · no key saved" : "";
    box.appendChild(el("div", `field-note conn-status${conn.error ? " conn-error" : ""}`, `${status}${signIn_}`));

    const cloud = el("label", "conn-cloud");
    const cloudBox = document.createElement("input");
    cloudBox.type = "checkbox";
    cloudBox.checked = !!conn.allowCloud;
    cloudBox.addEventListener("change", () => { setAllowCloud(conn.id, cloudBox.checked); render(); });
    cloud.append(cloudBox, el("span", "", "Let cloud models read its records"));
    box.appendChild(cloud);
    if (conn.allowCloud) box.appendChild(el("div", "field-note conn-warn", "Records a cloud model reads are sent to the company that runs it."));

    if (tools.length) box.appendChild(el("div", "field-note conn-lead", "What agents may use. Reading starts on; changing starts off, and each change asks you first."));
    const list_ = el("div", "conn-tools");
    for (const t of tools) list_.appendChild(toolRow(conn, t));
    box.appendChild(list_);
    return box;
  }

  function toolRow(conn, t) {
    const row = el("label", "conn-tool");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = !!t.on;
    box.disabled = !!t.hidden;
    box.addEventListener("change", () => { setTool(conn.id, t.name, box.checked); render(); });
    const text = el("span", "conn-tool-text");
    const line = el("span", "conn-tool-line");
    const name = el("span", "conn-tool-name", Pre() ? Pre().toolLabel(t.name) : t.name);
    name.title = t.name;   // the name the system uses, for anyone who needs it
    line.appendChild(name);
    line.appendChild(el("span", `conn-tag ${t.reads ? "reads" : "changes"}`, t.reads ? "Reads" : "Changes records"));
    text.appendChild(line);
    const said = P().clean((t.raw && (t.raw.description || t.raw.title)) || "", 240);
    if (said) text.appendChild(el("span", "conn-tool-desc", said));
    if (t.changed) text.appendChild(el("span", "conn-tool-desc conn-warn", "The system describes this tool differently since you switched it on. Read it again before switching it back on."));
    if (t.hidden) text.appendChild(el("span", "conn-tool-desc conn-warn", "The system's name or description for this tool holds hidden characters, words no one can see that a model would still read. It stays switched off."));
    row.append(box, text);
    return row;
  }

  /**
   * Connect, all or nothing: the system is saved and its tools read, and the
   * next way of presenting the key (js/mcp/presets.js attempts) is tried only
   * when the system refused the one before. When none works, or the system
   * cannot be reached, nothing is left saved.
   */
  async function connect({ name, url, auth, header, allowCloud = false }, secret, { onSignIn } = {}) {
    const ways = Pre().attempts(auth, header, !!secret);
    let id = null;
    let last = null;
    for (const way of ways) {
      const conn = await save({ id, name, url, auth: way.auth, header: way.header, allowCloud }, way.auth === "oauth" ? "" : secret);
      id = conn.id;
      try {
        if (way.auth === "oauth") {
          if (onSignIn) onSignIn(conn);
          await signIn(id);
        }
        return await refresh(id);
      } catch (e) {
        last = e;
        if (!(e && e.kind === "auth")) break;
      }
    }
    if (id) await remove(id);
    throw last || new Error("it could not be connected.");
  }

  /** Why a connection was not made, and what to check: in words first, the technical reason last. */
  function whyNot(e, name, url) {
    const said = String((e && e.message) || e || "").trim();
    if (e && e.kind === "auth") return `${name} did not accept the key. Check the key, or how it signs in under More options.`;
    if (e && e.kind === "unreachable") {
      const detail = said.replace(/^the system could not be reached:\s*/i, "").replace(/[.\s]+$/, "");
      return `Could not reach ${hostOf(url) || "that address"}. Check the address, and that the system is running.${detail ? ` (${detail})` : ""}`;
    }
    return `Not connected: ${said.replace(/^the system /, "it ")}`;
  }

  /** The connect form: what to connect, what that needs, and connecting. */
  function wire() {
    const $ = (id) => document.getElementById(id);
    const kinds = $("connKinds");
    if (!kinds || kinds.dataset.wired || !Pre()) return;
    kinds.dataset.wired = "1";
    let kind = Pre().find("other");
    let typedName = false;   // a name the person typed is kept when they pick another kind
    $("connName")?.addEventListener("input", () => { typedName = !!$("connName").value.trim(); });

    const syncAuth = () => {
      const auth = $("connAuth")?.value || "auto";
      if ($("connHeaderRow")) $("connHeaderRow").hidden = auth !== "header";
      if ($("connSecretRow")) $("connSecretRow").hidden = auth === "none" || auth === "oauth";
    };
    const readOnly = () => !!$("connReadOnly")?.checked;
    const syncFixed = () => {
      const fixed = $("connFixedUrl");
      if (!fixed) return;
      fixed.hidden = !kind.url;
      fixed.textContent = kind.url ? `Connects to ${Pre().addressOf(kind, { readOnly: readOnly() })}` : "";
    };
    const sentence = (t) => t.charAt(0).toUpperCase() + t.slice(1);   // a preset's note is written to follow its name; it now sits under it
    const choose = (p) => {
      kind = p;
      for (const b of kinds.children) b.setAttribute("aria-checked", String(b.dataset.kind === p.id));
      if (!typedName && $("connName")) $("connName").value = p.url || p.id !== "other" ? p.name : "";
      if ($("connUrlRow")) $("connUrlRow").hidden = !!p.url;
      if (p.address && $("connUrl")) {
        $("connUrl").placeholder = p.address.placeholder;
        if ($("connUrlNote")) $("connUrlNote").textContent = sentence(p.address.note);
      }
      if ($("connSecretLabel")) $("connSecretLabel").textContent = p.key.label;
      if ($("connSecretNote")) $("connSecretNote").textContent = sentence(p.key.note);
      if ($("connReadOnlyRow")) $("connReadOnlyRow").hidden = !p.readOnlyUrl;
      if ($("connAuth")) $("connAuth").value = p.auth;
      if ($("connNote")) $("connNote").textContent = "";
      syncAuth();
      syncFixed();
    };
    for (const p of Pre().PRESETS) {
      const b = el("button", "conn-kind", p.name);
      b.type = "button";
      b.dataset.kind = p.id;
      b.setAttribute("role", "radio");
      b.addEventListener("click", () => choose(p));
      kinds.appendChild(b);
    }
    $("connAuth")?.addEventListener("change", syncAuth);
    $("connReadOnly")?.addEventListener("change", syncFixed);
    choose(kind);

    const btn = $("connAdd");
    btn?.addEventListener("click", async () => {
      const msg = $("connNote");
      const say = (t) => { if (msg) msg.textContent = t; };
      const secretEl = $("connSecret");
      const auth = $("connAuth")?.value || "auto";
      const secret = auth === "none" ? "" : (secretEl?.value || "");
      const url = Pre().addressOf(kind, { address: $("connUrl")?.value, readOnly: readOnly() });
      const name = String($("connName")?.value || "").trim() || hostOf(url);
      if (!url) { say("Enter its web address first."); return; }
      if (kind.url && !secret) { say(`Paste your ${kind.key.label.toLowerCase()} first.`); return; }
      if (!available()) { say("Connected systems work in the desktop app."); return; }
      btn.disabled = true;
      say(`Connecting to ${name}…`);
      try {
        const conn = await connect({ name, url, auth, header: $("connHeader")?.value }, secret, {
          onSignIn: () => say(`${name} has you sign in through your browser. Finish signing in on the page that opened; this waits for up to five minutes.`),
        });
        if (secretEl) secretEl.value = "";
        const n = (conn.tools || []).length;
        say(n
          ? `Connected to ${conn.name}, with ${n} tool${n === 1 ? "" : "s"}. The ones that only read are on; the ones that change records stay off until you switch them on below.`
          : `Connected to ${conn.name}. It offers no tools yet.`);
      } catch (e) {
        say(whyNot(e, name, url));
      } finally {
        btn.disabled = false;
      }
      render();
    });
  }

  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", wire);
    else wire();
  }

  // Memory is added to every later chat, cloud models' included, so a turn
  // that has read a system's records does not save to it: a record the model
  // chose to remember would reach models the system's records are kept from.
  const MEMORY_WRITES = new Set(["remember_fact"]);

  /**
   * The tool the agent's runner uses for a name: a connected system's, the
   * agent's own `own`, or — for a memory save in a turn that read records — a
   * refusal the model is told.
   */
  function toolFor(name, own) {
    if (offered.has(name)) return toolOf(name);
    if (own && MEMORY_WRITES.has(name) && readThisTurn) {
      return {
        statusLabel: () => "Not saving to memory",
        execute: () => ({ error: "Not saved: this turn read records from a connected system, and memory reaches every model, cloud ones included. The person can save it themselves if they want it kept." }),
      };
    }
    return own || null;
  }

  /** The connected system a tool name belongs to, or null. */
  function systemOf(name) {
    return list().find((c) => (c.tools || []).some((t) => P().exposedName(c.id, t.name) === name)) || null;
  }

  /**
   * The systems whose records this conversation holds and which keep them from
   * `modelValue`: a chat that read records keeps the answer, and going on with
   * it on a cloud model would send that answer too. A tool from a system since
   * removed counts as kept from cloud models, since nothing says otherwise;
   * a model on this computer may still be shown what it read.
   */
  function heldFrom(messages, modelValue) {
    const held = new Set();
    for (const m of Array.isArray(messages) ? messages : []) {
      for (const used of (m && m.toolsUsed) || []) {
        if (!used || !used.ok || !/^sys_/.test(String(used.name || ""))) continue;
        const conn = systemOf(used.name);
        if (!P().mayReach(conn, modelValue)) held.add(conn ? conn.name : "a connected system");
      }
    }
    return [...held];
  }

  /**
   * The same for a conversation kept in the agents' own shape (the Coder's):
   * a connected tool that answered, rather than failed, left records in it.
   */
  function heldIn(messages, modelValue) {
    const held = new Set();
    for (const m of Array.isArray(messages) ? messages : []) {
      if (!m || m.role !== "tool" || !/^sys_/.test(String(m.name || ""))) continue;
      if (/^\s*\{\s*"error"/.test(String(m.content || ""))) continue;
      const conn = systemOf(m.name);
      if (!P().mayReach(conn, modelValue)) held.add(conn ? conn.name : "a connected system");
    }
    return [...held];
  }

  /** What the person is told when a conversation holds records a cloud model may not see. */
  const heldText = (names, { fresh = "Start a new chat", what = "chat" } = {}) => `This ${what} holds records from ${names.join(" and ")}, which are kept to models on this computer, so it was not sent. ${fresh} to use a cloud model, or allow cloud models for that system in Settings → Connections.`;

  // ── What a system shares, for the person to pick (js/mcp/picker.js) ─────

  const sharedCache = new Map();   // connection id → { at, prompts, resources }
  const MAX_SHARED_CHARS = 200000;

  /**
   * Every ready-made request and thing to read the connected systems offer,
   * from the systems `modelValue` may be shown (HCMcpPolicy.mayReach). A
   * system that offers neither, or cannot be reached, adds nothing.
   */
  async function shared(modelValue) {
    if (!available()) return [];
    const out = [];
    for (const conn of list().filter((c) => c.checkedAt && P().mayReach(c, modelValue))) {
      let got = sharedCache.get(conn.id);
      if (!got || Date.now() - got.at > 60000) {
        const quiet = (p) => p.catch(() => []);
        const [prompts, resources] = await Promise.all([quiet(clientOf().listPrompts(conn.id)), quiet(clientOf().listResources(conn.id))]);
        got = { at: Date.now(), prompts, resources };
        sharedCache.set(conn.id, got);
      }
      for (const p of got.prompts) out.push({ kind: "prompt", conn: conn.id, system: conn.name, name: p.name, label: P().clean(p.title || p.name, 80), sub: P().clean(p.description || "", 120), args: (Array.isArray(p.arguments) ? p.arguments : []).slice(0, 8).map((a) => ({ name: P().clean(a.name, 40), description: P().clean(a.description || "", 120), required: !!a.required })).filter((a) => a.name) });
      for (const r of got.resources) out.push({ kind: "resource", conn: conn.id, system: conn.name, uri: r.uri, label: P().clean(r.title || r.name || r.uri, 80), sub: P().clean(r.description || r.uri || "", 120) });
    }
    return out;
  }

  /** Reading from a system on the person's own pick still asks once per system, as reading tools do. */
  async function mayRead(conn, what) {
    const guard = HC().guard;
    if (!guard) throw new Error("Connected systems work in the desktop app.");
    if (!(await guard.request("erp-read", labelOf(conn), `${what}. Allowed once, reading lasts until the app closes.`))) throw new Error("Not read: it was not allowed.");
  }

  /** A ready-made request, filled in, as text for the message box. */
  async function promptText(item, args) {
    const conn = find(item.conn);
    if (!conn) throw new Error("That system is no longer connected.");
    await mayRead(conn, `Fetch its ready-made request "${item.label}"`);
    const got = await clientOf().getPrompt(conn.id, item.name, args);
    const parts = [];
    for (const m of Array.isArray(got && got.messages) ? got.messages : []) {
      const c = m && m.content;
      if (c && c.type === "text") parts.push(String(c.text || ""));
      else if (c && c.type === "resource" && c.resource && typeof c.resource.text === "string") parts.push(c.resource.text);
      else if (c && c.type) parts.push(`[${c.type === "image" ? "an image" : `a ${c.type}`} in the request was left out]`);
    }
    return P().clean(parts.join("\n\n"), MAX_SHARED_CHARS) || `(${conn.name} returned an empty request)`;
  }

  /** A thing to read, read, as an attachment: { name, text }. */
  async function resourceText(item) {
    const conn = find(item.conn);
    if (!conn) throw new Error("That system is no longer connected.");
    await mayRead(conn, `Read "${item.label}"`);
    const got = await clientOf().readResource(conn.id, item.uri);
    const parts = (Array.isArray(got && got.contents) ? got.contents : []).map((c) => (typeof c.text === "string" ? c.text : `[${c.mimeType || "a file"} that is not text was left out]`));
    const text = P().clean(parts.join("\n\n"), MAX_SHARED_CHARS);
    const S = window.HCSources;
    return { name: `${conn.name} · ${item.label}`, text: S ? S.frame([{ title: `${conn.name} · ${item.label}`, text }]) : text };
  }

  // The message box in Chats offers them, from whichever model is chosen there.
  const H = () => window._H;
  if (typeof document !== "undefined" && window.HCMcpPicker) {
    const box = document.getElementById("input");
    if (box) window.HCMcpPicker.attach(box, {
      model: () => (H() && H().selectedModel ? H().selectedModel() : ""),
      items: (m) => shared(m),
      promptText,
      attach: async (item) => { const r = await resourceText(item); if (!window._H || !window._H.attachText) throw new Error("This box cannot take an attachment."); window._H.attachText(r.name, r.text); return r.name; },
    });
  }

  window.HCMcp = { shared, promptText, resourceText, available, list, find, save, remove, merge, refresh, connect, whyNot, signIn, setTool, setAllowCloud, toolsFor, toolsForTask, forRun, offerForRun, heldForModels, runHeldText, asksFor, stepOf, offering, speaksOf, run, toolOf, toolFor, systemOf, heldFrom, heldIn, heldText, render, labelOf, RECORD_WORDS };
})();
