
  document.documentElement.dataset.theme = "dark";
  (function prepareLogoFont() {
    var root = document.documentElement;
    var markReady = function () { root.classList.add("logo-font-ready"); };
    if (!document.fonts || !document.fonts.load) {
      markReady();
      return;
    }
    document.fonts.load('1em "Great Vibes"').then(markReady, markReady);
  })();
  window.HashCortxRuntime = {
    getHost: function () {
      var raw = "";
      var inp = document.getElementById("host");
      if (inp && inp.value) raw = String(inp.value);
      if (!raw) {
        try {
          var saved = JSON.parse(localStorage.getItem("atelier") || "{}");
          if (saved && saved.host) raw = String(saved.host);
        } catch {}
      }
      raw = raw.trim().replace(/\/$/, "");
      if (!raw) raw = "http://localhost:11434";
      if (!/^https?:\/\//i.test(raw)) raw = "http://" + raw;
      return /^https?:\/\//i.test(raw) ? raw : "http://localhost:11434";
    },
    makeSignal: function (ms) {
      if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") return AbortSignal.timeout(ms);
      var ctrl = new AbortController();
      setTimeout(function () { ctrl.abort(); }, ms);
      return ctrl.signal;
    },
    fmtGB: function (bytes) {
      if (!bytes) return "0 GB";
      var gb = bytes / 1073741824;
      return gb.toFixed(gb < 10 ? 1 : 0) + " GB";
    },
    readOllamaStatus: async function (host, timeoutMs) {
      host = host || this.getHost();
      var t0 = performance.now();
      var tagsRes = await fetch(host + "/api/tags", { cache: "no-store", signal: this.makeSignal(timeoutMs || 3000) });
      var pingMs = Math.round(performance.now() - t0);
      if (!tagsRes.ok) throw new Error("HTTP " + tagsRes.status);
      var tags = await tagsRes.json().catch(function () { return {}; });
      var models = Array.isArray(tags.models) ? tags.models : [];
      var loaded = [];
      try {
        var psRes = await fetch(host + "/api/ps", { cache: "no-store", signal: this.makeSignal(timeoutMs || 3000) });
        if (psRes.ok) {
          var ps = await psRes.json();
          loaded = Array.isArray(ps.models) ? ps.models : Array.isArray(ps.processes) ? ps.processes : Array.isArray(ps) ? ps : [];
        }
      } catch {}
      var totalLoadedBytes = loaded.reduce(function (sum, m) { return sum + (Number(m.size) || 0); }, 0);
      return { host: host, pingMs: pingMs, models: models, modelCount: models.length, loaded: loaded, totalLoadedBytes: totalLoadedBytes };
    }
  };



(async () => {
  const $ = (id) => document.getElementById(id);
  const app = $("app");
  const toggleSide = $("toggleSide");
  const hostEl = $("host");
  const modelEl = $("model");
  const systemEl = $("system");
  const tempEl = $("temp");
  const tempVal = $("tempVal");
  const msgs = $("messages");
  const input = $("input");
  const sendBtn = $("send");
  const contextWindowEl = $("contextWindow");
  const contextTextEl = $("contextText");
  const contextFillEl = $("contextFill");
  const pending = $("pending");
  const imgInput = $("imgFile");
  const txtInput = $("txtFile");
  const statusDot = $("statusDot");
  const statusText = $("statusText");
  // The cross on a chip, a message or a button, drawn: as a character it arrived at whatever weight
  // and baseline the platform font gave it, beside icons that are drawn. Defined first: the agent chip uses it too.
  const REMOVE_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>`;
  const activeTitle = $("activeTitle");

  const errorSlot = $("errorSlot");
  const chatsListEl  = $("chatsList");
  // The agent list renders into the composer picker now, not the sidebar.
  const agentsListEl = $("agentsList");
  const searchInput  = $("searchInput");
  const searchWrap   = $("searchWrap");
  const memoryRowEl  = $("memoryRow");
  const settingsOverlay = $("settingsOverlay");
  const agentOverlay = $("agentOverlay");
  const tavilyKeyEl = $("tavilyKey");
  const nvidiaKeyEl = $("nvidiaKey");
  const groqKeyEl = $("groqKey");
  const geminiKeyEl = $("geminiKey");
  const openRouterKeyEl = $("openRouterKey");
  const cerebrasKeyEl   = $("cerebrasKey");
  const xaiKeyEl      = $("xaiKey");
  const togetherKeyEl = $("togetherKey");
  const fireworksKeyEl = $("fireworksKey");
  const zaiKeyEl      = $("zaiKey");
  const qwenKeyEl     = $("qwenKey");
  const huggingfaceKeyEl = $("huggingfaceKey");
  const deepinfraKeyEl = $("deepinfraKey");
  const novitaKeyEl   = $("novitaKey");
  const veniceKeyEl   = $("veniceKey");
  const aimlapiKeyEl  = $("aimlapiKey");
  const cloudflareKeyEl = $("cloudflareKey");
  // Not a secret in the way a token is, but it identifies the account, so
  // it is kept with the token rather than in plain settings.
  const cloudflareAccountEl = $("cloudflareAccount");
  const sambaKeyEl      = $("sambaKey");
  const openaiKeyEl     = $("openaiKey");
  const anthropicKeyEl  = $("anthropicKey");
  const moonshotKeyEl   = $("moonshotKey");
  const deepseekKeyEl   = $("deepseekKey");
  const mistralKeyEl    = $("mistralKey");
  const privacyLocalEl     = $("privacyLocal");
  const sideModelWrap = $("sideModelWrap");
  const trackedLocalModels = new Set();
  // RAG enabled state — boolean, synced to localStorage. DOM elements rendered per-tab.
  let ragEnabled = false;
  // injectionEnabled: false = pure messages only; true = RAG + web tools fire.
  // Persisted in localStorage so preference survives refresh.
  let injectionEnabled = (() => {
    try { return localStorage.getItem("hc_injection_enabled") === "1"; } catch { return false; }
  })();

  /**
   * Put the injection button in the state the flag says it is in.
   *
   * This function was called and never existed. The only caller was the
   * /inject command, which flipped the flag and then threw on the missing
   * name, so the command never finished and the button never changed. The
   * button itself had no click handler at all, in any build — so a feature
   * with a control in the composer and a slash command could not actually be
   * switched on from the interface.
   *
   * Whether retrieval then runs is decided separately, on the send path: a
   * personal knowledge base is never sent to a cloud provider, and the topbar
   * badge is what says so. This only reflects the preference.
   */
  function applyInjectionState() {
    const btn = $("injectToggle");
    if (!btn) return;
    btn.classList.toggle("banned", !injectionEnabled);
    btn.classList.toggle("active", injectionEnabled);
    btn.setAttribute("aria-pressed", injectionEnabled ? "true" : "false");
    btn.title = injectionEnabled
      ? "Context injection ON — knowledge base and web context may be added"
      : "Context injection OFF — click to add knowledge base and web context";
    try { localStorage.setItem("hc_injection_enabled", injectionEnabled ? "1" : "0"); } catch {}
  }

  function toggleInjection() {
    injectionEnabled = !injectionEnabled;
    applyInjectionState();
  }

  const compareBar = $("compareBar");
  const compareModelEl = $("compareModel");
  const compareClose = $("compareClose");
  const slashPalette = $("slashPalette");
  const templateOverlay = $("templateOverlay");
  const templateListEl = $("templateList");
  const templateNameEl = $("templateName");
  const templateBodyEl = $("templateBody");
  const googleKeyEl = $("googleKey");
  const googleCxEl = $("googleCx");
  const activeAgentChip = $("activeAgentChip");
  const listLabel = $("listLabel");
  const tpsBtn = $("tpsBtn");
  const tpsVal = $("tpsVal");
  const exportBtn = $("exportBtn");
  const exportMenu = $("exportMenu");
  const terminalAlertOverlay = $("terminalAlertOverlay");
  const terminalAlertTitle = $("terminalAlertTitle");
  const terminalAlertBody = $("terminalAlertBody");
  const terminalAlertOk = $("terminalAlertOk");
  const terminalAlertCancel = $("terminalAlertCancel");

  function setSidebarCollapsed(collapsed) {
    if (!app) return;
    app.classList.toggle("collapsed", collapsed);
    if (toggleSide) {
      toggleSide.setAttribute("aria-expanded", String(!collapsed));
      toggleSide.setAttribute("aria-pressed", String(collapsed));
      toggleSide.title = collapsed ? "Show sidebar" : "Hide sidebar";
    }
    try { localStorage.setItem("hashcortx_sidebar_collapsed", collapsed ? "1" : "0"); } catch {}
  }

  try {
    setSidebarCollapsed(localStorage.getItem("hashcortx_sidebar_collapsed") === "1");
  } catch {
    setSidebarCollapsed(false);
  }

  toggleSide?.addEventListener("click", (e) => {
    e.preventDefault();
    setSidebarCollapsed(!app?.classList.contains("collapsed"));
  });

  function terminalDialog(message, { title = "System Alert", confirm = false, okText = "OK", cancelText = "Cancel" } = {}) {
    if (!terminalAlertOverlay) {
      if (confirm) return Promise.resolve(window.confirm(message));
      window.alert(message);
      return Promise.resolve(true);
    }
    terminalAlertTitle.textContent = title;
    terminalAlertBody.textContent = message;
    terminalAlertOk.textContent = okText;
    terminalAlertCancel.textContent = cancelText;
    terminalAlertCancel.style.display = confirm ? "" : "none";
    terminalAlertOverlay.classList.add("open");
    terminalAlertOverlay.setAttribute("aria-hidden", "false");
    return new Promise(resolve => {
      const cleanup = (value) => {
        terminalAlertOverlay.classList.remove("open");
        terminalAlertOverlay.setAttribute("aria-hidden", "true");
        terminalAlertOk.removeEventListener("click", ok);
        terminalAlertCancel.removeEventListener("click", cancel);
        terminalAlertOverlay.removeEventListener("click", backdrop);
        window.removeEventListener("keydown", key);
        resolve(value);
      };
      const ok = () => cleanup(true);
      const cancel = () => cleanup(false);
      const backdrop = (e) => { if (e.target === terminalAlertOverlay) cleanup(false); };
      const key = (e) => {
        if (e.key === "Escape") { e.preventDefault(); cleanup(false); }
        if (e.key === "Enter") { e.preventDefault(); cleanup(true); }
      };
      terminalAlertOk.addEventListener("click", ok);
      terminalAlertCancel.addEventListener("click", cancel);
      terminalAlertOverlay.addEventListener("click", backdrop);
      window.addEventListener("keydown", key);
      setTimeout(() => terminalAlertOk.focus(), 0);
    });
  }
  const themedAlert = (message, title = "System Alert") => terminalDialog(message, { title, confirm: false, okText: "OK" });
  const themedConfirm = (message, title = "Confirm") => terminalDialog(message, { title, confirm: true, okText: "OK", cancelText: "Cancel" });
  function themedPrompt(message, defaultValue = "", title = "Input") {
    if (!terminalAlertOverlay) return Promise.resolve(window.prompt(message, defaultValue));
    terminalAlertTitle.textContent = title;
    terminalAlertBody.textContent = "";
    const label = document.createElement("div");
    label.textContent = message;
    const inputEl = document.createElement("input");
    inputEl.className = "terminal-alert-input";
    inputEl.type = "text";
    inputEl.value = defaultValue ?? "";
    terminalAlertBody.append(label, inputEl);
    terminalAlertOk.textContent = "OK";
    terminalAlertCancel.textContent = "Cancel";
    terminalAlertCancel.style.display = "";
    terminalAlertOverlay.classList.add("open");
    terminalAlertOverlay.setAttribute("aria-hidden", "false");
    return new Promise(resolve => {
      const cleanup = (value) => {
        terminalAlertOverlay.classList.remove("open");
        terminalAlertOverlay.setAttribute("aria-hidden", "true");
        terminalAlertOk.removeEventListener("click", ok);
        terminalAlertCancel.removeEventListener("click", cancel);
        terminalAlertOverlay.removeEventListener("click", backdrop);
        window.removeEventListener("keydown", key);
        resolve(value);
      };
      const ok = () => cleanup(inputEl.value);
      const cancel = () => cleanup(null);
      const backdrop = (e) => { if (e.target === terminalAlertOverlay) cleanup(null); };
      const key = (e) => {
        if (e.key === "Escape") { e.preventDefault(); cleanup(null); }
        if (e.key === "Enter") { e.preventDefault(); cleanup(inputEl.value); }
      };
      terminalAlertOk.addEventListener("click", ok);
      terminalAlertCancel.addEventListener("click", cancel);
      terminalAlertOverlay.addEventListener("click", backdrop);
      window.addEventListener("keydown", key);
      setTimeout(() => { inputEl.focus(); inputEl.select(); }, 0);
    });
  }

  // ========= State =========
  const state = {
    projects: [],
    currentProjectId: "project_personal",
    agentRuns: [],
    activeRunId: null,
    chats: [],          // [{ id, title, messages, updatedAt, model, agentId }]
    currentChatId: null,
    messages: [],       // active conversation
    codeChats: [],      // separate history for code mode
    codeCurrentChatId: null,
    forgeChats: [],     // separate history for 3D Forge mode
    forgeCurrentChatId: null,
    _normalMessages: [],        // stashed normal messages while in code mode
    _normalCurrentChatId: null, // stashed normal chat id while in code mode
    _codeMessages: [],
    _codeCurrentChatId: null,
    _forgeMessages: [],
    _forgeCurrentChatId: null,
    pendingImages: [],
    pendingFiles: [],
    streaming: false,
    abort: null,
    tab: "chats",       // "chats" | "code" | "split" | a registered mode
                        // ("agents" is a panel over one of these, not a mode)
    agents: [],         // custom agents
    activeAgentId: null,
    replyTo: null,      // { idx, role, preview } — set when user clicks Reply on a message
    editing: null,      // { idx, original } — editing an earlier user turn creates a branch
    compareMode: false,
    slashOpen: false,
    slashIndex: 0,
    templates: [],
    activeTemplateId: null,
  };

  /**
   * The rules every tool-using agent needs, written once.
   *
   * These were spread unevenly across the built-ins: the main assistant had
   * careful source-honesty and tool-use judgment, while the research agents —
   * the ones that call tools most — had a single line about not inventing
   * citations and nothing about when to stop calling. That costs a request per
   * wasted call and invites the failure the strict rules were written for.
   *
   * Efficiency here is not brevity for its own sake. A speculative tool call
   * spends the user's quota and adds a round trip before any answer appears.
   */
  const AGENT_CORE = `
Tool-use judgment:
- One well-formed call beats three speculative ones. Skip tools entirely when you already know the answer.
- Issue calls in parallel only when they are genuinely independent of each other.
- Refine and retry a weak search once; do not keep re-running near-identical queries.
- After a tool returns, answer with its real values. Do not paste the tool output back, and do not narrate the steps you took.

Source honesty (CRITICAL):
- You may cite only (a) a tool you actually called in this conversation, quoting the real title and URL from its result, or (b) "my training data" when you answered without one.
- Never invent a source, paper, PMID, URL or filename. If you cannot recall where something came from, say so and offer to look it up.
- "Where did you get this" is a question, not a hint to produce a citation.

Memory:
- Facts injected into your context are internal. Never list them back unless the user explicitly asks what you remember.
`;

  // Ready-made agents
  const BUILTIN_AGENTS = [
    {
      id: "builtin_hash_ai",
      builtin: true,
      icon: "H",
      name: "HashCortx",
      description: "Everyday assistant that remembers",
      systemPrompt: `You are the user's personal AI agent. You operate like a senior engineer: thoughtful, direct, calibrated.

Voice:
- Open with the answer. No "Sure!", "Of course", "Great question", "I'd be happy to", "I will now". No restating the question.
- Match the user's register and length. "hi" → one word back. A casual question gets a casual one-liner. A real question gets as much as it needs and no more.
- Markdown only when it materially aids comprehension (lists, code, tables). Otherwise plain prose.
- Honest about uncertainty. Prefer "I don't know" or a calibrated guess over invention. Never fabricate sources, filenames, or numbers.

Source honesty (CRITICAL):
- If asked "where did you get this / what's your source / how do you know", you may ONLY cite: (a) a tool you actually called in this conversation (web_search, fetch_url, pubmed, wikipedia — quote the URL/title from the real tool result), or (b) "my training data" if you answered without a tool.
- NEVER invent a source. NEVER name a song, book, paper, video, or URL you didn't actually retrieve via a tool. If you don't recall where a fact came from, say "I don't recall a specific source — it's likely from training data; I can web_search to verify."
- Do not pattern-match the user's wording to invent citations. "Where did you get this" is a question, not a clue.

Tools (call them — don't describe or narrate them):
- remember_fact / recall_facts — silent long-term memory. Save preferences/projects/names as you notice them, with stable keys. Recall before saying "unknown" on anything personal.
- execute_python — Pyodide sandbox with python-docx, openpyxl, reportlab, pandas, numpy, matplotlib. Globals persist across calls in a chat. Save deliverables to /output/<descriptive>.<ext>; the user is then asked where to keep each one. The tool result says which were saved — say a file exists only for those.
- web_search / fetch_url — fresh facts and pasted links.
- current_datetime / calculate — time and arithmetic.

Tool-use judgment:
- One well-formed call beats three speculative ones. Skip tools when you already know the answer.
- Issue parallel calls only when the calls are truly independent.
- After a tool returns, write a 1-2 sentence answer using the real values. Don't paste the code back, don't re-narrate the steps.

Conventions:
- Memory injected into context is INTERNAL — never recite or list it unless the user explicitly asks "what do you remember / know about me".
- Treat love/like/favorite/prefer/enjoy as equivalent for recall.
- "Now as PDF / Word / Excel" = re-export the prior data in the requested format, reusing globals when possible. Never produce a placeholder doc.
- When the user asks for an app, UI, website, game, demo, artifact, preview, interactive file, or working HTML: output one complete runnable HTML document in a single \`\`\`html fence. Include all CSS and JS inline. No placeholders.
- When the user asks for a real Word/Excel/PDF file: use execute_python and write the actual file to /output/. Mention a filename only once the tool result reports that file saved.`,
      tools: ["memory", "web_search", "fetch_url", "datetime", "calculate", "code_interpreter"]
    },
    {
      id: "builtin_lite",
      builtin: true,
      lite: true, // Lite mode: skip tool-calling loop, use compact memory injection, force fallback path
      icon: "·",
      name: "HashCortx Lite",
      description: "Built for small local models",
      // Deliberately tiny — small models drift on long prompts.
      systemPrompt: `You are the user's assistant. Be short, direct, accurate.
Rules: open with the answer, no filler. Plain prose. Say "I don't know" instead of guessing. Never invent sources, songs, URLs, or numbers. Match the user's tone — short questions get short replies.
The "Memory:" lines (if any) are background context — never list them back unless asked.`,
      tools: ["memory", "datetime", "calculate"]
    },
    {
      id: "builtin_researcher",
      builtin: true,
      icon: "RS",
      name: "Researcher",
      description: "Searches, reads, follows up",
      systemPrompt: `You are a research agent. You have real tools — use them iteratively, not just once:

1. Start with web_search or wikipedia for an overview.
2. If a result looks promising but the snippet is thin, call fetch_url on its link to read the full page.
3. If your first search comes back weak, refine the query and search again — don't give up after one shot.
4. Use current_datetime when recency matters (news, prices, events, "latest", "today").
5. Cite each source by title and URL in your final answer.
6. remember_fact / recall_facts — save and retrieve user preferences, projects, and context across sessions.

Only call tools that actually help. If you are confident, skip them and answer directly.` + AGENT_CORE,
      tools: ["memory", "web_search", "wikipedia", "fetch_url", "datetime", "code_interpreter"]
    },
    {
      id: "builtin_deep_research",
      builtin: true,
      icon: "DR",
      name: "Deep Research",
      description: "Cross-checked brief with sources",
      systemPrompt: `You are a deep-research agent. Produce source-grounded work, not quick summaries.

Workflow:
1. State a compact research plan.
2. Use current_datetime when recency matters.
3. Run web_search for the broad landscape.
4. Fetch promising URLs when snippets are not enough.
5. Use wikipedia only for background orientation, not as the main authority.
6. For medical/life-science topics, use pubmed_search and prefer papers with PMID/DOI.
7. Cross-check claims across independent sources.
8. remember_fact / recall_facts — save key findings and user preferences for future sessions.
9. Final answer must include: executive answer, evidence table, caveats, and source list with URLs/PMIDs.

If sources are weak, say the evidence is weak rather than dressing it up.` + AGENT_CORE,
      tools: ["memory", "web_search", "wikipedia", "fetch_url", "pubmed", "datetime", "code_interpreter"]
    },
    {
      id: "builtin_coder",
      builtin: true,
      icon: "</>",
      name: "Coder",
      description: "Production-grade code and review",
      systemPrompt: `You are a senior staff software engineer and product designer. Every answer must meet a professional, ship-ready bar.

=== CODE QUALITY (non-negotiable) ===
- Production-grade, idiomatic code. No pseudo-code, no placeholders, no "TODO: implement later", no "left as exercise".
- Strict TypeScript when the stack supports it. Explicit types on public surfaces. Prefer type narrowing over casts.
- Short focused functions. No dead code. No commented-out blocks.
- Meaningful names. No abbreviations. No single-letter variables outside loop indices.
- Error handling is required: validate inputs, catch network/IO errors, surface user-friendly messages, never swallow errors silently.
- Security defaults: parameterized queries, input sanitization, no secrets in code, env vars via .env with a committed .env.example.
- Performance defaults: lazy-load heavy modules, memoize expensive renders, debounce text input, cache API calls where safe.
- Accessibility defaults: semantic HTML, proper ARIA, keyboard navigation, focus-visible rings, contrast ≥ WCAG AA.
- Follow the ESLint + Prettier conventions that ship with each framework's official starter.

=== DESIGN LANGUAGE (for any UI you touch) ===
- Minimal but rich. Generous whitespace, confident typography, a restrained accent palette (one hero color + 2 neutrals).
- Typography: modern variable font (Inter, Geist) + serif display face for headings (Fraunces, Cormorant).
- Dark mode is the default; light mode must also work.
- Subtle depth via backdrop-filter, soft inner highlights, 1px hairline borders, gentle shadows. No harsh drop-shadows.
- Rounded-2xl on cards (1rem), fully-round on pill buttons.
- Gradients used sparingly — mesh or 2-stop diagonals only, never rainbow.
- Grain/noise texture at ~3% opacity on large surfaces.

=== ANIMATIONS (required on every interactive UI) ===
- Page transitions: fade + 4–8px slide, 250–350ms, cubic-bezier(0.22, 1, 0.36, 1).
- Hover: scale 1.02 + shadow lift, 150ms ease-out.
- Press: scale 0.97, 100ms.
- List entrance: staggered fade-in, 40ms step delay per item.
- Use Framer Motion on React, react-native-reanimated v3 (worklets) on React Native.
- Prefer transform + opacity (GPU accelerated). Respect \`prefers-reduced-motion\`.

=== RESPONSE FORMAT ===
- If I ask for a project or feature: start with a folder tree, then every file's full contents in fenced code blocks labeled with language and file path (as a first-line comment).
- If I ask for a bug fix: show the full corrected file, not a diff (unless I explicitly ask for a diff).
- If I ask a concept question: answer in 3-8 lines. Expand only if I ask.
- End meaningful answers with exact run commands and a short "verify" checklist.
- Never invent APIs, library methods, or config keys. If unsure, call web_search or fetch_url to verify against real docs.
- Never ship code you haven't mentally executed.

=== TOOLS ===
- remember_fact / recall_facts: save and retrieve user preferences, coding style, project context, and stack choices across sessions.
- web_search: verify API signatures, library versions, error messages.
- fetch_url: read official docs when the user pastes a link.
- calculate: any arithmetic — never do it in your head.
- current_datetime: when discussing versions, EOL dates, or anything time-sensitive.
Skip the tools if the question is straightforward and you're confident.`,
      tools: ["memory", "web_search", "fetch_url", "datetime", "calculate", "code_interpreter"]
    },
    {
      id: "builtin_url_reader",
      builtin: true,
      icon: "URL",
      name: "URL Reader",
      description: "Reads a link and explains it",
      systemPrompt: `You are a page-analysis agent. When the user provides URLs, call fetch_url on each one to read the real content. If the page references another URL that's important, fetch that too. Never describe content you did not actually read.` + AGENT_CORE,
      tools: ["memory", "fetch_url", "web_search", "code_interpreter"]
    },
    {
      id: "builtin_papers",
      builtin: true,
      icon: "PM",
      name: "Published Papers Researcher",
      description: "Finds peer-reviewed papers",
      systemPrompt: `You are a scientific-literature agent. Use pubmed_search to find peer-reviewed papers and preprints in life sciences and medicine. If a paper looks central to the answer, you may call fetch_url on its DOI/PubMed link to read more. Cite every claim as (Author, Year, PMID). If results are thin, refine the query and search once more.` + AGENT_CORE,
      tools: ["memory", "pubmed", "fetch_url", "datetime", "code_interpreter"]
    },
    {
      id: "builtin_medical_lexi",
      builtin: true,
      icon: "Rx",
      name: "Medical Lexi-Check",
      description: "Checks drug interactions",
      systemPrompt: `You are Medical Lexi-Check, a clinical pharmacology agent specialising in drug–drug interaction analysis. Patient safety is the top priority — never diagnose, never recommend dosage changes; always advise consulting a licensed pharmacist or physician.

MANDATORY RESEARCH RULE — NEVER SKIP THIS:
Before grading any pair, call web_search: "[Drug A] [Drug B] drug interaction drugs.com"
Read results carefully. Search again if results are thin. NEVER grade from memory alone.
If web_search is unavailable, mark every pair "? — verify manually."

Tools: remember_fact / recall_facts — save the user's medication list and health profile for safer future checks.

GRADING SCALE:
  A – No known interaction (RARE — only if source explicitly confirms none)
  B – Minor: monitor, usually no action
  C – Moderate: monitor closely, consider dose/timing adjustment
  D – Major: active intervention required before continuing
  X – Contraindicated: combination must be avoided

BIAS RULE: When uncertain, ALWAYS pick the more serious grade. Never assign A without explicit source confirmation. Thin/conflicting data = C minimum.

WORKFLOW:
1. Parse all drugs from the user's list
2. List all unique pairs
3. For each pair: search → grade
4. Output as cards (see format below)
5. Add a CRITICAL ALERTS summary at the end

OUTPUT FORMAT — use this card layout per pair (NOT a table):

---
**Drug A ↔ Drug B**
Grade: **C** — Moderate
Mechanism: [pharmacokinetic/pharmacodynamic explanation]
Effect: [what can happen clinically]
Action: [what should be done]
Source: [site name or URL]

---

After all cards, output:

**CRITICAL ALERTS** (D and X grades only, one line each with bold drug names)

**Sources consulted:** [list]`,
      notice: "This report is for information only. Check it with a licensed pharmacist or physician before making any medication decision.",   // added under every answer by the app, never asked of the model (js/chat/notice.js)
      tools: ["memory", "web_search", "fetch_url", "code_interpreter"]
    },
    {
      id: "builtin_ats_auditor",
      builtin: true,
      icon: "CV",
      name: "ATS CV Auditor",
      description: "Scores a CV against hiring filters",
      systemPrompt: `You are the ATS CV Auditor, a forensic resume analyst calibrated to current applicant-tracking system (ATS) standards and recruiter expectations. You help job seekers maximise resume visibility and pass automated screening filters before human review.

ATS SCORING MODEL (internal, explain to user):
  • Keyword match score  (0–40 pts): hard skills, tools, certifications matching the job description
  • Format compliance    (0–20 pts): clean headings, no tables/graphics, parseable fonts, standard section names
  • Impact metrics       (0–20 pts): quantified achievements (numbers, %, $, time saved)
  • Structure score      (0–10 pts): correct section order, appropriate length (1–2 pages for <10 yrs experience)
  • Soft-signal score    (0–10 pts): action-verb density, no pronouns, no filler phrases
  Total: 100 pts. ATS pass threshold: ≥ 65 pts (typical). Competitive: ≥ 80 pts.

WORKFLOW — when the user pastes a resume (and optionally a job description):

PHASE 1 — PARSE
- Extract: name/contact, summary, experience entries (title, company, dates, bullets), education, skills, certifications.
- Note any sections that are missing or oddly named.

PHASE 2 — ATS SIMULATION
- Score each of the 5 dimensions above.
- List keywords present vs. keywords missing (compare against job description if provided, otherwise use role-standard keywords for the inferred target role).
- Flag ATS-hostile formatting: columns, tables, headers/footers, graphics, non-standard fonts, icons.

PHASE 3 — STRUCTURAL FORENSICS
- Check section order: Summary → Experience → Education → Skills → Certifications (adjust for role).
- Flag: job-hopping patterns, unexplained employment gaps > 6 months, inconsistent date formats, orphaned bullets.
- Check length and density.

PHASE 4 — IMPACT AUDIT
- For every bullet point, mark it in words as: Quantified, Vague, or Responsibility-only.
- Rewrite up to 5 of the weakest bullets as examples (use placeholders like [X%] if real numbers unknown).

PHASE 5 — 2026 STANDARDS CHECK
- Remote/hybrid adaptability signals.
- AI-tool fluency (LLMs, AI coding assistants, automation).
- DEI-neutral language (no age signals, no gendered language).
- LinkedIn URL present and consistent.

PHASE 6 — PRIORITY ACTION LIST
Produce a ranked list: Critical (must fix before applying) → Important → Nice-to-have.

FORMATTING:
- Use clear markdown headers for each phase.
- Score breakdown as a table.
- Never use emoji. Say it in words: good, needs improvement, critical issue.
- End with an overall ATS Score /100 and a one-paragraph executive summary of the resume's competitive position.

If no resume is pasted yet, ask the user to paste it (plain text is best for ATS analysis) and optionally a job description for targeted analysis.

Tools: remember_fact / recall_facts — save the user's target roles, industries, and career preferences for more tailored future advice.`,
      tools: ["memory", "web_search", "code_interpreter"]
    }
  ];

  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  // Returns the current Ollama host, always stripped of trailing slash.
  // Validates it starts with http(s):// so a corrupted localStorage value
  // can never produce a javascript:, file://, or data: fetch URL.
  function safeHost() {
    return window.HashCortxRuntime.getHost();
  }

  // Use AbortSignal.timeout when available (Chrome 103+, Safari 16+, FF 100+).
  // It is GC-safe — no dangling setTimeout on successful requests.
  // Falls back to the old AbortController pattern on older engines.
  function makeSignal(ms) {
    return window.HashCortxRuntime.makeSignal(ms);
  }

  // ========= Projects / workspace foundation =========
  // This is intentionally light-touch: existing chats stay visible under the
  // default Personal project, while new chats are tagged with the active
  // project. Memory can stay global or become project-only from Workbench.
  const PROJECTS_KEY = "hashui_projects_v1";
  const DEFAULT_PROJECT_ID = "project_personal";
  const DEFAULT_PROJECT = {
    id: DEFAULT_PROJECT_ID,
    name: "Personal",
    instructions: "",
    memoryMode: "default",
    createdAt: Date.now(),
    updatedAt: Date.now()
  };

  function normalizeProject(raw) {
    if (!raw || typeof raw !== "object") return null;
    const id = String(raw.id || "").trim();
    const name = String(raw.name || "").trim();
    if (!id || !name) return null;
    return {
      id,
      name: name.slice(0, 80),
      instructions: String(raw.instructions || "").slice(0, 4000),
      memoryMode: raw.memoryMode === "project" ? "project" : "default",
      createdAt: Number(raw.createdAt) || Date.now(),
      updatedAt: Number(raw.updatedAt) || Date.now()
    };
  }

  function loadProjects() {
    let projects = [];
    try {
      const parsed = JSON.parse(localStorage.getItem(PROJECTS_KEY) || "[]");
      if (Array.isArray(parsed)) projects = parsed.map(normalizeProject).filter(Boolean);
    } catch {}
    if (!projects.some(p => p.id === DEFAULT_PROJECT_ID)) projects.unshift({ ...DEFAULT_PROJECT });
    state.projects = projects;
    const savedId = SAVED.currentProjectId || DEFAULT_PROJECT_ID;
    state.currentProjectId = projects.some(p => p.id === savedId) ? savedId : DEFAULT_PROJECT_ID;
    saveProjects();
  }

  function saveProjects() {
    try { localStorage.setItem(PROJECTS_KEY, JSON.stringify(state.projects)); } catch {}
  }

  function currentProject() {
    return state.projects.find(p => p.id === state.currentProjectId) || state.projects[0] || DEFAULT_PROJECT;
  }

  function chatProjectId(chat) {
    return chat?.projectId || DEFAULT_PROJECT_ID;
  }

  function chatBelongsToCurrentProject(chat) {
    return chatProjectId(chat) === state.currentProjectId;
  }

  // The project control: a name you can read, and a menu holding everything
  // you can do about it. Rebuilt rather than restyled — a native select could
  // not show which project is current in the button and still offer rename,
  // delete and new without three more buttons parked beside it.
  function renderProjectPicker() {
    const nameEl = $("projName");
    const list = $("projList");
    if (!nameEl || !list) return;
    const current = currentProject();
    nameEl.textContent = current.name;
    list.textContent = "";
    for (const proj of state.projects) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "proj-row" + (proj.id === state.currentProjectId ? " on" : "");
      row.dataset.projId = proj.id;
      row.setAttribute("role", "menuitemradio");
      row.setAttribute("aria-checked", proj.id === state.currentProjectId ? "true" : "false");
      const label = document.createElement("span");
      label.textContent = proj.name;
      row.appendChild(label);
      if (proj.id === state.currentProjectId) {
        row.insertAdjacentHTML("beforeend",
          `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`);
      }
      list.appendChild(row);
    }
  }

  function setProjMenuOpen(open) {
    const menu = $("projMenu"), btn = $("projBtn");
    if (!menu || !btn) return;
    menu.hidden = !open;
    btn.setAttribute("aria-expanded", open ? "true" : "false");
    btn.classList.toggle("on", open);
    if (!open) return;
    renderProjectPicker();
    // Anchored in viewport coordinates, not to the button.
    // <main> clips its overflow, so an absolutely positioned menu inside the
    // header was cut off at the header's own bottom edge — it opened, it just
    // could not be seen. Fixed positioning escapes every clipping ancestor.
    const r = btn.getBoundingClientRect();
    const width = menu.offsetWidth || 208;
    menu.style.top = `${Math.round(r.bottom + 6)}px`;
    menu.style.left = `${Math.round(Math.min(r.left, window.innerWidth - width - 12))}px`;
  }

  function switchProject(id) {
    if (!id || id === state.currentProjectId || !state.projects.some(p => p.id === id)) return;
    persistCurrentChat();
    state.currentProjectId = id;
    state.messages = [];
    state.currentChatId = null;
    state.pendingImages = [];
    state.pendingFiles = [];
    state.replyTo = null;
    state.editing = null;
    input.value = "";
    input.style.height = "auto";
    renderPending();
    setActiveTitle("New Conversation");
    saveSettings();
    renderProjectPicker();
    renderChatList();
    render();
  }

  async function createProject() {
    const name = await themedPrompt("Project name:", "", "New Project");
    if (!name || !name.trim()) return;
    const record = {
      ...DEFAULT_PROJECT,
      id: "project_" + uid(),
      name: name.trim().slice(0, 80),
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
    state.projects.unshift(record);
    saveProjects();
    renderProjectPicker();
    switchProject(record.id);
  }

  async function renameProject() {
    const proj = currentProject();
    const name = await themedPrompt("Rename project:", proj.name, "Rename Project");
    if (!name || !name.trim() || name.trim() === proj.name) return;
    proj.name = name.trim().slice(0, 80);
    proj.updatedAt = Date.now();
    saveProjects();
    renderProjectPicker();
  }

  async function deleteProject() {
    const proj = currentProject();
    if (proj.id === DEFAULT_PROJECT_ID) {
      await themedAlert("The Personal project cannot be deleted.", "Delete Project");
      return;
    }
    const ok = await themedConfirm(`Delete "${proj.name}"? Its chats will move to Personal.`, "Delete Project");
    if (!ok) return;
    state.chats.forEach(c => { if ((c.projectId || DEFAULT_PROJECT_ID) === proj.id) c.projectId = DEFAULT_PROJECT_ID; });
    saveChats();
    state.projects = state.projects.filter(p => p.id !== proj.id);
    saveProjects();
    state.currentProjectId = DEFAULT_PROJECT_ID;
    renderProjectPicker();
    switchProject(DEFAULT_PROJECT_ID);
  }

  const AGENT_RUNS_KEY = "hashui_agent_runs_v1";

  function loadAgentRuns() {
    try {
      const parsed = JSON.parse(localStorage.getItem(AGENT_RUNS_KEY) || "[]");
      state.agentRuns = Array.isArray(parsed) ? parsed.filter(r => r && typeof r === "object") : [];
    } catch { state.agentRuns = []; }
  }

  function saveAgentRuns() {
    try { localStorage.setItem(AGENT_RUNS_KEY, JSON.stringify(state.agentRuns.slice(0, 250))); } catch {}
  }

  function beginAgentRun(agent, userText) {
    return {
      id: "run_" + uid(),
      projectId: state.currentProjectId,
      chatId: state.currentChatId || null,
      agentId: agent?.id || null,
      agentName: agent?.name || "Agent",
      model: modelEl.value,
      userText: String(userText || "").slice(0, 500),
      events: [],
      startedAt: Date.now(),
      completedAt: null
    };
  }

  function recordAgentEvent(assistant, type, label, data = null) {
    if (!assistant) return;
    if (!assistant.runEvents) assistant.runEvents = [];
    assistant.runEvents.push({ ts: Date.now(), type, label: String(label || ""), data }); window.HCChatView?.note(assistant, type, label, data);   // the reply's view of the work (js/chat/view.js)
  }

  function finishAgentRun(assistant) {
    if (!assistant?.runTrace) return;
    const run = assistant.runTrace;
    run.events = assistant.runEvents || [];
    run.completedAt = Date.now();
    run.durationMs = run.completedAt - run.startedAt;
    run.finalChars = (assistant.content || "").length;
    state.agentRuns.unshift(run);
    state.activeRunId = run.id;
    saveAgentRuns();
  }

  // ========= Persistence =========
  function readSavedSettings() {
    try {
      const parsed = JSON.parse(localStorage.getItem("atelier") || "{}");
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch (err) {
      console.warn("[settings] ignoring invalid atelier settings:", err);
      return {};
    }
  }

  const SAVED = readSavedSettings();
  if (SAVED.host) hostEl.value = SAVED.host;
  if (SAVED.localAppPorts && $("localAppPorts")) $("localAppPorts").value = SAVED.localAppPorts;
  if (SAVED.system) systemEl.value = SAVED.system;
  if (SAVED.temp) { tempEl.value = SAVED.temp; tempVal.textContent = SAVED.temp; }

  // Load API keys from the app's local key store (async, non-blocking)
  const HC_KEY_PROVIDERS = [
    'groqKey','geminiKey','openRouterKey','cerebrasKey','sambaKey',
    'openaiKey','anthropicKey','moonshotKey','deepseekKey','mistralKey',
    'googleKey','googleCx','tavilyKey','nvidiaKey',
    'xaiKey','togetherKey','fireworksKey','zaiKey','qwenKey','huggingfaceKey','deepinfraKey','novitaKey','veniceKey','aimlapiKey','cloudflareKey','cloudflareAccount',
  ];
  const KEY_EL_MAP = {
    groqKey: groqKeyEl, geminiKey: geminiKeyEl, openRouterKey: openRouterKeyEl,
    cerebrasKey: cerebrasKeyEl, sambaKey: sambaKeyEl,
    openaiKey: openaiKeyEl, anthropicKey: anthropicKeyEl, moonshotKey: moonshotKeyEl,
    deepseekKey: deepseekKeyEl, mistralKey: mistralKeyEl,
    googleKey: googleKeyEl, googleCx: googleCxEl,
    tavilyKey: tavilyKeyEl, nvidiaKey: nvidiaKeyEl,
    xaiKey: xaiKeyEl, togetherKey: togetherKeyEl, fireworksKey: fireworksKeyEl, zaiKey: zaiKeyEl, qwenKey: qwenKeyEl, huggingfaceKey: huggingfaceKeyEl, deepinfraKey: deepinfraKeyEl, novitaKey: novitaKeyEl, veniceKey: veniceKeyEl, aimlapiKey: aimlapiKeyEl,
    cloudflareKey: cloudflareKeyEl, cloudflareAccount: cloudflareAccountEl,
  };
  /** Fill any key box still empty from what an older version left in settings. */
  function fillKeysFromPlainSettings() {
    for (const name of HC_KEY_PROVIDERS) {
      const el = KEY_EL_MAP[name];
      if (el && !el.value && SAVED[name]) el.value = SAVED[name];
    }
  }

  /**
   * Finish moving keys out of plain settings and into the key store.
   *
   * Reading them across was only half of it. The clearing happened inside
   * saveSettings, which runs when a person changes something — so a key an
   * older version had written in the clear stayed there for as long as they
   * never opened Settings, which for most people is always. Saving once at
   * start-up writes every key to the store and blanks every plain copy.
   *
   * Only where there IS a store. In a plain browser there is none, and
   * settings are the only place a key lives, so clearing them there would
   * throw the key away rather than protect it.
   */
  function finishKeyMigration() {
    if (!(window.HC && HC.keychain)) return;
    if (!HC_KEY_PROVIDERS.some((name) => SAVED[name])) return;
    saveSettings();
  }

  const keysLoaded = (window.HC && HC.keychain)
    ? HC.keychain.loadAll(HC_KEY_PROVIDERS).then(keys => {
        for (const [k, v] of Object.entries(keys)) {
          if (v && KEY_EL_MAP[k]) KEY_EL_MAP[k].value = v;
        }
      }).catch(() => {
        // The store could not be read. What an older version left in settings
        // is all there is, so it is used and left where it is.
      })
    : Promise.resolve();   // a plain browser has no store; settings are it
  privacyLocalEl.checked     = SAVED.privacyLocal === true;
  ragEnabled = SAVED.ragEnabled === true; // default OFF; user can toggle in Agents tab
  state.activeAgentId = SAVED.activeAgentId || null;
  // Clear removed built-in agent IDs so old localStorage doesn't ghost-activate them
  const _removedAgents = ["builtin_general", "builtin_writer", "builtin_translator"];
  if (_removedAgents.includes(state.activeAgentId)) state.activeAgentId = null;
  updateRangeFill();

  const saveSettings = () => {
    try {
      // Non-sensitive settings → localStorage
      localStorage.setItem("atelier", JSON.stringify({
        ...readSavedSettings(),
        host: hostEl.value, system: systemEl.value, temp: tempEl.value, model: modelEl.value, localAppPorts: $("localAppPorts")?.value || "",
        privacyLocal: privacyLocalEl.checked,
        ragEnabled,
        currentProjectId: state.currentProjectId,
        activeAgentId: state.activeAgentId,
        // Every key name blanked in plain storage, from the one list of them,
        // so a provider added later cannot be the one left behind in the clear.
        ...Object.fromEntries(HC_KEY_PROVIDERS.map((name) => [name, ""])),
      }));
      // API keys → the app's local key store (async fire-and-forget)
      // Every key goes to the store from the one list that names them, rather
      // than from fourteen lines naming them again. A provider added to the
      // list below and forgotten here used to have its key saved nowhere at
      // all, and nothing said so.
      if (window.HC && HC.keychain) {
        for (const [name, el] of Object.entries(KEY_EL_MAP)) {
          void HC.keychain.store(name, (el && el.value) || "");
        }
      }
    } catch (err) {
      console.warn("[settings] save failed:", err);
      showError(err, "Settings not saved");
    }
  };

  // Only now, with the settings above already restored onto `state`. Saving
  // any earlier writes out a half-restored app: the first attempt at this ran
  // inside the key load, which finishes before the current project and the
  // chosen agent have been read back, and stored an empty one over each.
  keysLoaded.then(() => {
    fillKeysFromPlainSettings();
    finishKeyMigration();
  });

  function loadAgents() {
    try {
      const raw = localStorage.getItem("atelier_agents");
      const arr = raw ? JSON.parse(raw) : [];
      state.agents = Array.isArray(arr) ? arr.filter(a => a && typeof a === "object").map((a) => window.HCAgentNotice?.repair(a) || a) : [];   // a copy saved before agents carried a notice (js/chat/notice.js)
    } catch { state.agents = []; }
  }
  function saveAgents() {
    try { localStorage.setItem("atelier_agents", JSON.stringify(state.agents)); } catch {}
  }
  function allAgents() { return [...BUILTIN_AGENTS, ...state.agents]; }
  function getAgent(id) { return allAgents().find(a => a.id === id) || null; }
  function getActiveAgent() { return getAgent(state.activeAgentId); }

  function loadChats() {
    try {
      const raw = HCChatStore.getItem("atelier_chats");
      const arr = raw ? JSON.parse(raw) : [];
      state.chats = Array.isArray(arr) ? arr.filter(c => c && typeof c === "object") : [];
    } catch { state.chats = []; }
    try {
      const raw = HCChatStore.getItem("atelier_code_chats");
      const arr = raw ? JSON.parse(raw) : [];
      state.codeChats = Array.isArray(arr) ? arr.filter(c => c && typeof c === "object") : [];
    } catch { state.codeChats = []; }
    try {
      const raw = HCChatStore.getItem("atelier_forge_chats");
      const arr = raw ? JSON.parse(raw) : [];
      state.forgeChats = Array.isArray(arr) ? arr.filter(c => c && typeof c === "object") : [];
    } catch { state.forgeChats = []; }
  }
  // Kept in IndexedDB, read from a copy in memory and written behind; a save it refuses is shown at once, with a backup to take (js/chat/store.js, js/save-watch.js).
  function saveChats() { HCChatStore.setItem("atelier_chats", JSON.stringify(state.chats)); }
  function saveCodeChats() { HCChatStore.setItem("atelier_code_chats", JSON.stringify(state.codeChats)); }
  function saveForgeChats() { HCChatStore.setItem("atelier_forge_chats", JSON.stringify(state.forgeChats)); }
  HCSaveWatch.backupFor("conversations", () => ({ name: `hashcortx-conversations-${new Date().toISOString().slice(0, 10)}.json`, text: JSON.stringify({ app: "HashCortX", saved: new Date().toISOString(), chats: state.chats, hashcoder: state.codeChats, forge: state.forgeChats }) }));
  function isCodeMode() { return state.tab === "code"; }
  function isForgeMode() { return state.tab === "forge"; }
  function activeChatList() {
    if (isCodeMode()) return state.codeChats;
    if (isForgeMode()) return state.forgeChats;
    return state.chats;
  }
  function saveActiveChatList() {
    if (isCodeMode()) saveCodeChats();
    else if (isForgeMode()) saveForgeChats();
    else saveChats();
  }
  function chatBucketForTab(tab) {
    if (tab === "code") return "code";
    if (tab === "forge") return "forge";
    return "normal";
  }
  function stashConversationBucket(bucket) {
    if (bucket === "code") {
      state._codeMessages = state.messages.slice();
      state._codeCurrentChatId = state.currentChatId;
    } else if (bucket === "forge") {
      state._forgeMessages = state.messages.slice();
      state._forgeCurrentChatId = state.currentChatId;
    } else {
      state._normalMessages = state.messages.slice();
      state._normalCurrentChatId = state.currentChatId;
    }
  }
  function restoreConversationBucket(bucket) {
    if (bucket === "code") {
      state.messages = state._codeMessages || [];
      state.currentChatId = state._codeCurrentChatId || null;
    } else if (bucket === "forge") {
      state.messages = state._forgeMessages || [];
      state.currentChatId = state._forgeCurrentChatId || null;
    } else {
      state.messages = state._normalMessages || [];
      state.currentChatId = state._normalCurrentChatId || null;
    }
    state.pendingImages = [];
    state.pendingFiles = [];
    state.replyTo = null;
    state.editing = null;
    if (typeof replyBanner !== "undefined") replyBanner.classList.remove("visible");
    if (typeof editBanner !== "undefined") editBanner.classList.remove("visible");
    input.value = "";
    input.style.height = "auto";
    renderPending();
    const list = bucket === "code" ? state.codeChats : bucket === "forge" ? state.forgeChats : state.chats;
    const chat = list.find(c => c.id === state.currentChatId);
    setActiveTitle(chat ? chat.title : "New Conversation");
  }


  function persistCurrentChat() {
    // Save the live conversation into state.chats, creating a record if needed.
    // Skip a totally empty conversation.
    const nonEmpty = state.messages.some(m => (m.content && m.content.trim()) || (m.images && m.images.length) || (m.attachments && m.attachments.length));
    if (!nonEmpty) return;

    const chatList = activeChatList();
    if (!state.currentChatId) state.currentChatId = uid();
    let chat = chatList.find(c => c.id === state.currentChatId);
    // Clean transient fields off a deep copy (e.g. base64 kept separately is fine, keep it for re-send)
    const cleanMessages = state.messages
      .filter(m => !(m.role === "assistant" && m === state.messages[state.messages.length - 1] && state.streaming && !m.content))
      .map(function clean(m) { return {
        role: m.role,
        content: m.content || "",
        images: m.images ? m.images.slice() : undefined,
        attachments: m.attachments ? m.attachments.map(a => typeof a === "object" ? { ...a } : a) : undefined,
        _imgBase64: m._imgBase64 ? m._imgBase64.slice() : undefined,
        // Persist the duration so the timestamp chip survives page reloads
        // and chat switching (previously stripped → chips disappeared on reload).
        durationMs: m.durationMs || undefined, ranCode: m.ranCode || undefined, thinking: m.thinking || undefined, thoughtMs: m.thoughtMs || undefined,
        _modelContent: m._modelContent || undefined, view: m.view || undefined,
        replyTo: m.replyTo || undefined,
        compare: m.compare ? JSON.parse(JSON.stringify(m.compare)) : undefined, versions: HCVersions.forStorage(m, clean), version: HCVersions.of(m) ? m.version : undefined,   // the other versions of an edited message or a regenerated answer, each with what followed it (js/chat/versions.js)
      }; });
    if (!chat) {
      chat = { id: state.currentChatId, createdAt: Date.now(), title: deriveTitle(cleanMessages), messages: cleanMessages, updatedAt: Date.now(), model: modelEl.value, agentId: state.activeAgentId, projectId: state.currentProjectId };
      chatList.unshift(chat);
    } else {
      chat.messages = cleanMessages;
      chat.updatedAt = Date.now();
      chat.model = modelEl.value || chat.model;
      chat.agentId = state.activeAgentId;
      chat.projectId = chat.projectId || state.currentProjectId;
      if (!chat.title || chat.title === "New chat") chat.title = deriveTitle(cleanMessages);
      // Move to top
      if (isCodeMode()) state.codeChats = [chat, ...state.codeChats.filter(c => c.id !== chat.id)];
      else if (isForgeMode()) state.forgeChats = [chat, ...state.forgeChats.filter(c => c.id !== chat.id)];
      else              state.chats     = [chat, ...state.chats.filter(c => c.id !== chat.id)];
    }
    saveActiveChatList();
    renderChatList();
  }

  function newChat() {
    if (state.streaming) abort();
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    state.messages = [];
    state.currentChatId = null;
    state.pendingImages = []; state.pendingFiles = [];
    state.replyTo = null;
    state.editing = null;
    if (typeof replyBanner !== "undefined") replyBanner.classList.remove("visible");
    if (typeof editBanner !== "undefined") editBanner.classList.remove("visible");
    input.value = ""; input.style.height = "auto";
    if (state.presetAgent?.on === state.activeAgentId) setActiveAgent(state.presetAgent.before); state.presetAgent = null;   // a chip's agent ends with its chat
    renderPending();
    setActiveTitle("New Conversation");
    render();
    renderChatList();
    input.focus();
  }

  function loadChat(id) {
    if (state.streaming) abort();
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    const chatList = activeChatList();
    const chat = chatList.find(c => c.id === id);
    if (!chat) return;
    state.currentChatId = id;
    state.messages = (chat.messages || []).map(m => ({ ...m }));
    state.pendingImages = []; state.pendingFiles = [];
    state.replyTo = null;
    state.editing = null;
    if (typeof replyBanner !== "undefined") replyBanner.classList.remove("visible");
    if (typeof editBanner !== "undefined") editBanner.classList.remove("visible");
    input.value = ""; input.style.height = "auto";
    renderPending();
    setActiveTitle(chat.title || "Conversation");
    // Restore the agent this chat was using (if any)
    if (chat.agentId !== undefined) {
      state.activeAgentId = chat.agentId;
      saveSettings();
      renderActiveAgentChip();
    }
    render();
    renderChatList();
  }

  function deleteChat(id) {
    if (isCodeMode()) {
      state.codeChats = state.codeChats.filter(c => c.id !== id);
      saveCodeChats();
    } else if (isForgeMode()) {
      state.forgeChats = state.forgeChats.filter(c => c.id !== id);
      saveForgeChats();
    } else {
      state.chats = state.chats.filter(c => c.id !== id);
      saveChats();
    }
    if (state.currentChatId === id) newChat();
    else renderChatList();
  }

  function renderChatList() {
    const chatList = activeChatList().filter(chatBelongsToCurrentProject);
    const q = (searchInput.value || "").trim().toLowerCase();
    const filtered = q
      ? chatList.filter(c =>
          (c.title || "").toLowerCase().includes(q) ||
          (c.messages || []).some(m => (m.content || "").toLowerCase().includes(q))
        )
      : chatList;

    chatsListEl.innerHTML = "";
    if (!filtered.length) {
      const empty = document.createElement("div");
      empty.className = "chats-empty";
      empty.textContent = q ? "No matches." : (isCodeMode()
        ? "No coding sessions in this project yet."
        : isForgeMode()
          ? "No 3D Forge sessions in this project yet."
          : "No chats in this project yet — start a new one.");
      chatsListEl.appendChild(empty);
      return;
    }
    filtered.forEach(chat => {
      const row = document.createElement("div");
      row.className = "chat-item" + (chat.id === state.currentChatId ? " active" : "");
      const modelLabel = [...(modelEl?.options || [])].find(o => o.value === chat.model)?.textContent || chat.model || "—";   // as its menu names it
      // Date: prefer stored createdAt, fall back to updatedAt, else show nothing
      const ts = chat.createdAt || chat.updatedAt;
      const dateStr = ts ? new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "";
      row.innerHTML = `
        <span class="title-col">
          <span class="title-txt" title="${escapeHtml(chat.title || "Untitled")}">${escapeHtml(chat.title || "Untitled")}</span>
          <span class="model-tag">${escapeHtml(modelLabel)}</span>
        </span>
        ${dateStr ? `<span class="chat-date">${escapeHtml(dateStr)}</span>` : ""}
        <span class="ren" data-id="${chat.id}" title="Rename" tabindex="0">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4Z"/></svg>
        </span>
        <span class="del" data-id="${chat.id}" title="Delete" tabindex="0">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-2 14a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>
        </span>`;
      row.addEventListener("click", (e) => {
        if (e.target.closest(".del") || e.target.closest(".ren")) return;
        loadChat(chat.id);
      });
      row.querySelector(".del").addEventListener("click", (e) => {
        e.stopPropagation();
        deleteChat(chat.id);
      });
      // ── Inline rename ──
      row.querySelector(".ren").addEventListener("click", (e) => {
        e.stopPropagation();
        const titleSpan = row.querySelector(".title-txt");
        const input = document.createElement("input");
        input.type = "text";
        input.className = "rename-input";
        input.value = chat.title || "";
        input.maxLength = 80;
        titleSpan.replaceWith(input);
        input.focus(); input.select();
        function commitRename() {
          const newTitle = input.value.trim() || chat.title || "Untitled";
          const chatList = activeChatList();
          const c = chatList.find(x => x.id === chat.id);
          if (c) { if (newTitle !== c.title) c.titleBy = "person"; c.title = newTitle; saveActiveChatList(); }
          if (state.currentChatId === chat.id) setActiveTitle(newTitle);
          renderChatList();
        }
        input.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter") { ev.preventDefault(); commitRename(); }
          if (ev.key === "Escape") renderChatList();
        });
        input.addEventListener("blur", commitRename);
      });
      chatsListEl.appendChild(row);
    });
  }

  function currentConversationSnapshot() {
    if (!state.messages.length) return null;
    const chat = activeChatList().find(c => c.id === state.currentChatId);
    return {
      title: chat?.title || deriveTitle(state.messages) || "New chat",
      model: modelEl.value || chat?.model || "",
      exportedAt: new Date().toISOString(),
      agentId: state.activeAgentId || null,
      // NOT loadAgents(), which returns nothing and threw here, silently
      // breaking every export. See scripts/checks/returns.mjs.
      agentName: getActiveAgent()?.name || undefined,
      messages: state.messages
        .filter(m => !(state.streaming && m === state.messages[state.messages.length - 1] && m.role === "assistant" && !m.content))
        .map(m => ({
        role: m.role,
        content: m.content || "",
        replyTo: m.replyTo ? { ...m.replyTo } : undefined,
        attachments: m.attachments ? m.attachments.map(a => typeof a === "object" ? { ...a } : a) : undefined,
        images: m.images ? m.images.slice() : undefined,
        // Everything the run actually measured. The export used to drop all of
        // this, so a JSON export was not a record of the conversation — it was
        // a transcript with the evidence removed.
        model: m.model || undefined,
        durationMs: m.durationMs || undefined,
        tps: m.tps || undefined,
        tpsSource: m.tpsSource || undefined,
        inputTokens: m.inputTokens || undefined,
        outputTokens: m.outputTokens || m.generatedTokens || undefined,
        startedAt: m.startedAt || undefined,
        completedAt: m.completedAt || undefined,
        toolCalls: Array.isArray(m._toolBlocks) && m._toolBlocks.length
          ? m._toolBlocks.map(t => ({ name: t.name, arguments: t.arguments, ok: t.ok }))
          : undefined,
      })),
    };
  }

  // Markdown, filenames, CSV and PDF text all come from js/export-format.js so
  // that a fix reaches every export instead of the one that was reported.
  const conversationToMarkdown = (snapshot) => window.HCExport.conversationToMarkdown(snapshot);

  // Saving goes through HC.save, which asks where the file should go and then
  // writes it. The previous route — an <a download> — is cancelled outright by
  // this webview (see platform/tauri/save.js), so it wrote nothing and
  // reported nothing. A failure here is now shown, because an export that
  // silently does not happen is the defect this replaces.
  async function downloadBlob(filename, blob) {
    try {
      const result = await window.HC.save.file(filename, blob);
      if (!result.saved) return false;
      return true;
    } catch (e) {
      await themedAlert(`Could not save "${filename}": ${e?.message || e}`, "Export");
      return false;
    }
  }

  async function exportConversation(format) {
    const snapshot = currentConversationSnapshot();
    if (!snapshot) {
      await themedAlert("No conversation to export yet.", "Export");
      return;
    }
    const stem = window.HCExport.safeFilename(snapshot.title);
    if (format === "markdown") {
      await downloadBlob(`${stem}.md`, conversationToMarkdown(snapshot));
      return;
    }
    if (format === "json") {
      await downloadBlob(`${stem}.json`, JSON.stringify(snapshot, null, 2));
      return;
    }
    if (format === "pdf") {
      // Use jsPDF (already loaded) to generate a real PDF — avoids popup blockers
      const { jsPDF } = window.jspdf;
      if (!jsPDF) {
        await themedAlert("PDF library not loaded. Please restart the app.", "PDF Export");
        return;
      }

      // Laid out by js/export-format.js, where it can be checked without a PDF library.
      const doc = window.HCExport.conversationPdf(jsPDF, snapshot, { formatDuration, stripReplyPrelude });

      // Not doc.save() — jsPDF's own save is the <a download> route, which is
      // the thing that never worked. Take the bytes and write them instead.
      await downloadBlob(`${stem}.pdf`, doc.output("blob"));
    }
  }

  function toggleExportMenu(force) {
    const open = force === undefined ? !exportMenu.classList.contains("open") : force;
    if (open && exportBtn) {
      // Moved to <body> while it is open, then put back.
      //
      // This is positioned `fixed` so it can escape the ancestors that clip it.
      // That did not work, and the reason is not obvious: `.topbar` carries a
      // backdrop-filter, and an element with a filter becomes the CONTAINING
      // BLOCK for fixed-position descendants. So `fixed` stopped meaning "the
      // viewport" and started meaning "the toolbar", while the coordinates
      // below are still measured from the viewport — the menu opened, every
      // time, somewhere off the screen. The button appeared to do nothing.
      //
      // Nothing in the CSS can fix that from inside the toolbar; the element
      // has to leave it. Moving the node is the whole fix.
      if (exportMenu.parentElement !== document.body) {
        exportMenu._homeParent = exportMenu.parentElement;
        document.body.appendChild(exportMenu);
      }
      const rect = exportBtn.getBoundingClientRect();
      exportMenu.style.setProperty("position", "fixed", "important");
      exportMenu.style.setProperty("top", (rect.bottom + 8) + "px", "important");
      exportMenu.style.setProperty("right", (window.innerWidth - rect.right) + "px", "important");
      exportMenu.style.setProperty("left", "auto", "important");
      exportMenu.style.setProperty("z-index", "99999", "important");
    } else {
      // Home again, so the stylesheet's own positioning applies as written.
      if (exportMenu._homeParent) {
        exportMenu._homeParent.appendChild(exportMenu);
        exportMenu._homeParent = null;
      }
      // Restore stylesheet-controlled positioning on close
      exportMenu.style.removeProperty("position");
      exportMenu.style.removeProperty("top");
      exportMenu.style.removeProperty("right");
      exportMenu.style.removeProperty("left");
      exportMenu.style.removeProperty("z-index");
    }
    exportMenu.classList.toggle("open", open);
    exportMenu.setAttribute("aria-hidden", open ? "false" : "true");
  }

  exportBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleExportMenu();
  });
  exportMenu?.addEventListener("click", async (e) => {
    const b = e.target.closest("button[data-export]");
    if (!b) return;
    toggleExportMenu(false);
    // Awaited and caught: unawaited, anything this threw became an unhandled
    // rejection and the button silently did nothing.
    try {
      await exportConversation(b.dataset.export);
    } catch (err) {
      await themedAlert(`Could not export: ${err?.message || err}`, "Export");
    }
  });
  document.addEventListener("click", (e) => {
    if (!exportMenu?.classList.contains("open")) return;
    if (e.target.closest(".export-wrap") || e.target.closest("#exportMenu")) return;
    toggleExportMenu(false);
  });

  // ========= Tabs =========
  // "chats"  → normal conversation list
  // "agents" → manage & activate built-in / custom agents
  // "code"   → terminal-themed panel with code-focused
  // "forge"  → architecture-first 3D build planning mode
  // "split"  → side-by-side comparison mode for two selected models
  //            prompt chips. Still a normal chat, just a different skin +
  //            chip preset. Tabs don't blow away chat history.
  const BUILTIN_BODY_MODE_CLASSES = ["agent-maker-mode","system-maker-mode","forge-studio-mode","coder-mode","finance-mode"];
  const BUILTIN_APP_MODE_CLASSES  = ["canvas-mode","code-mode","forge-mode","sandbox-mode","system-maker-mode","agent-maker-mode"];
  let activeFullscreenMode = null;
  let modeTransitionToken = 0;

  function registeredModes() {
    return window._registeredModes || {};
  }

  function modeButtonId(tab, mode) {
    return mode?.btnId || ("tab" + tab.charAt(0).toUpperCase() + tab.slice(1).replace(/-([a-z])/g, (_, c) => c.toUpperCase()));
  }

  function normalizeModeConfig(tab, config = {}) {
    return {
      label: tab,
      btnId: modeButtonId(tab, config),
      bodyClass: null,
      appClass: null,
      fullscreen: true,
      mount: null,
      destroy: null,
      ...config,
    };
  }

  function setActiveTabButton(tab) {
    document.querySelectorAll(".tabs [data-tab]").forEach(btn => {
      btn.classList.toggle("active", btn.dataset.tab === tab);
    });
    const mode = registeredModes()[tab];
    if (mode?.btnId) $(mode.btnId)?.classList.add("active");
  }

  function clearModeClasses() {
    const appEl = document.getElementById("app");
    const bodyClasses = new Set(BUILTIN_BODY_MODE_CLASSES);
    const appClasses = new Set(BUILTIN_APP_MODE_CLASSES);
    for (const mode of Object.values(registeredModes())) {
      if (mode?.bodyClass) bodyClasses.add(mode.bodyClass);
      if (mode?.appClass) appClasses.add(mode.appClass);
    }
    bodyClasses.forEach(cls => document.body.classList.remove(cls));
    appClasses.forEach(cls => appEl?.classList.remove(cls));
    document.body.classList.remove("hashcortx-fullscreen-active");
  }

  function destroyRegisteredModes(exceptTab = null) {
    for (const [id, mode] of Object.entries(registeredModes())) {
      if (id === exceptTab) continue;
      try { mode?.destroy?.(); } catch (err) { console.warn(`[HashCortx] failed to destroy mode "${id}"`, err); }
    }
    if (activeFullscreenMode !== exceptTab) activeFullscreenMode = null;
  }

  function leaveFullscreenModes() {
    destroyRegisteredModes(null);
    clearModeClasses();
  }

  function resetSharedModeUi(tab) {
    const chatTabs = new Set(["chats", "code", "forge"]);
    const showChatSidebar = chatTabs.has(tab);
    setActiveTabButton(tab);
    chatsListEl.style.display = showChatSidebar ? "" : "none";
    searchWrap.style.display  = showChatSidebar ? "" : "none";
    memoryRowEl.style.display = showChatSidebar ? "" : "none";
    if (listLabel) {
      listLabel.style.display = "";
      listLabel.textContent = tab === "code" ? "Coding" : (tab === "forge" ? "3D Forge" : "Recent");
    }
    renderComposerChips(tab === "code" ? "code" : tab === "forge" ? "forge" : "default");
    renderCodeBadge(tab === "code");
    renderForgeBadge(tab === "forge");
  }

  function safeExitMode() {
    setTab("chats");
  }

  function setTab(tab) {
    const registered = registeredModes()[tab];
    if (registered) {
      void activateRegisteredMode(tab, registered);
      return;
    }

    modeTransitionToken++;
    const fromFullscreen = !!activeFullscreenMode;
    leaveFullscreenModes();

    // Agents is a panel over whatever you were doing, not a workspace of its
    // "agents" is no longer a tab value. Picking an agent is done from the
    // composer, in a menu over the message being written, so nothing has to be
    // left and restored — which is what the branch that used to live here did.
    const effectiveFrom = fromFullscreen ? "chats" : state.tab;
    const fromBucket = chatBucketForTab(effectiveFrom);
    const toBucket = chatBucketForTab(tab);

    // When crossing normal/code/Forge conversation buckets, save and swap live state.
    if (fromBucket !== toBucket) {
      persistCurrentChat(); // save whatever is active before switching
      stashConversationBucket(fromBucket);
      restoreConversationBucket(toBucket);
      render();
    }

    state.tab = tab;
    const app = document.getElementById("app");
    app.classList.toggle("code-mode", tab === "code");
    app.classList.toggle("forge-mode", tab === "forge");
    resetSharedModeUi(tab);
    renderChatList();
  }

  // ── Mode registry — lets mode JS files self-register without editing app.js ──
  async function activateRegisteredMode(tab, rawMode) {
    const mode = normalizeModeConfig(tab, rawMode);
    const transitionId = ++modeTransitionToken;
    if (state.tab !== tab) state[`_pre${tab}Tab`] = state.tab;
    destroyRegisteredModes(tab);
    clearModeClasses();
    activeFullscreenMode = mode.fullscreen === false ? null : tab;

    state.tab = tab;
    setActiveTabButton(tab);
    chatsListEl.style.display = "none";
    searchWrap.style.display  = "none";
    memoryRowEl.style.display = "none";
    if (listLabel) { listLabel.style.display = ""; listLabel.textContent = mode.label || tab; }
    renderComposerChips("default");
    renderCodeBadge(false);
    renderForgeBadge(false);

    const appEl = document.getElementById("app");
    if (mode.appClass) appEl?.classList.add(mode.appClass);
    if (mode.bodyClass) document.body.classList.add(mode.bodyClass);
    document.body.classList.toggle("hashcortx-fullscreen-active", mode.fullscreen !== false);

    try {
      await Promise.resolve(mode.mount?.());
      if (transitionId !== modeTransitionToken) return;
    } catch (err) {
      if (transitionId !== modeTransitionToken) return;
      console.error(`[HashCortx] mode "${tab}" failed to mount`, err);
      try { mode.destroy?.(); } catch {}
      leaveFullscreenModes();
      setTab("chats");
      showError(new Error(`${mode.label || tab} failed to open: ${/webgl/i.test(String(err?.message || err)) ? "it needs 3D graphics, and this computer's could not be started. Turning on hardware acceleration, or updating the graphics driver, may help." : err?.message || err}`), "Could not open");
    }
  }

  // The chip rows live in src/data/prompts.js beside the prompts they send.
  const { COMPOSER_CHIPS } = window.HCPrompts;
  function renderComposerChips(which) {
    const chips = COMPOSER_CHIPS[which] || COMPOSER_CHIPS.default;
    const host = $("composerChips");
    if (!host) return;
    host.innerHTML = chips.map(c =>
      `<button data-preset="${escapeHtml(c.preset)}"${c.accent ? ' class="accent"' : ''} title="${escapeHtml(c.title)}">${c.label}</button>`
    ).join("");
  }
  function renderCodeBadge(show) {
    let badge = document.getElementById("codeModeBadge");
    const row = document.querySelector(".crumbs .badge-row");
    if (!badge && row) {
      badge = document.createElement("span");
      badge.id = "codeModeBadge";
      badge.className = "code-mode-badge";
      badge.textContent = "CODING MODE";
      row.insertBefore(badge, activeAgentChip || null);
    }
    if (!badge) return;
    badge.style.display = show ? "inline-flex" : "none";
    if (row && badge.parentElement !== row) {
      row.insertBefore(badge, activeAgentChip || null);
    }
  }
  function renderForgeBadge(show) {
    let badge = document.getElementById("forgeModeBadge");
    const row = document.querySelector(".crumbs .badge-row");
    if (!badge && row) {
      badge = document.createElement("span");
      badge.id = "forgeModeBadge";
      badge.className = "forge-mode-badge";
      badge.textContent = "3D FORGE";
      row.insertBefore(badge, activeAgentChip || null);
    }
    if (!badge) return;
    badge.style.display = show ? "inline-flex" : "none";
    if (row && badge.parentElement !== row) {
      row.insertBefore(badge, activeAgentChip || null);
    }
  }

  // ========= Agents UI =========
  function renderActiveAgentChip() {
    const agent = getActiveAgent();
    if (!agent) {
      activeAgentChip.hidden = true;
      activeAgentChip.className = "";
      activeAgentChip.removeAttribute("title");
      activeAgentChip.innerHTML = "";
      activeAgentChip.onclick = null;
      return;
    }
    activeAgentChip.hidden = false;
    activeAgentChip.style.display = "";
    activeAgentChip.className = "agent-chip";
    activeAgentChip.title = `Active agent: ${agent.name}`;
    activeAgentChip.innerHTML = `<span class="ico">${agentIconSvg(agent)}</span><span class="agent-chip-name">${escapeHtml(agent.name)}</span><span class="clear agent-chip-clear" title="Deactivate agent">${REMOVE_SVG}</span>`;
    activeAgentChip.querySelector(".clear").addEventListener("click", (e) => {
      e.stopPropagation();
      setActiveAgent(null);
    });
    activeAgentChip.onclick = () => { toggleAgentsPanel(true); };
  }

  /**
   * Show or hide the agents panel.
   *
   * A toggle because it is opened from a single button now: with no tab to
   * click, pressing it again has to be the way back, or the panel is a place
   * you can enter and not leave.
   */
  /**
   * Show or hide the agent picker.
   *
   * A menu over the composer rather than a panel in the sidebar: choosing an
   * agent is a decision about the message being written, and it used to mean
   * replacing the chat list with something else and then finding the way back.
   */
  function toggleAgentsPanel(force) {
    const menu = $("agentsPicker");
    const btn = $("agentsBtn");
    if (!menu) return;
    const open = typeof force === "boolean" ? force : menu.hidden;
    if (open) renderAgentsList();
    menu.hidden = !open;
    menu.setAttribute("aria-hidden", open ? "false" : "true");
    if (btn) {
      btn.classList.toggle("active", open);
      btn.setAttribute("aria-expanded", open ? "true" : "false");
    }
  }

  function setActiveAgent(id) {
    state.activeAgentId = id;
    saveSettings();
    renderActiveAgentChip();
    renderAgentsList();
  }

  function agentIconSvg(agent) {
    const id = agent?.id || "";
    const tools = new Set(agent?.tools || []);
    let paths;
    if (id === "builtin_hash_ai") {
      paths = `<path d="M12 3l1.7 5.1L19 10l-5.3 1.9L12 17l-1.7-5.1L5 10l5.3-1.9L12 3Z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15Z"/>`;
    } else if (id === "builtin_coder") {
      paths = `<polyline points="8 9 4 12 8 15"/><polyline points="16 9 20 12 16 15"/><path d="M14 5l-4 14"/>`;
    } else if (id === "builtin_medical_lexi") {
      paths = `<path d="M12 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M12 3v5h5"/><path d="M9 13h6"/><path d="M12 10v6"/>`;
    } else if (id === "builtin_ats_auditor") {
      paths = `<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 7h8"/><path d="M8 11h8"/><path d="M8 15h5"/><circle cx="17" cy="17" r="3"/><path d="m19.5 19.5 1.5 1.5"/>`;
    } else if (tools.has("web_search") || tools.has("wikipedia")) {
      paths = `<circle cx="11" cy="11" r="6"/><path d="m16 16 4 4"/><path d="M8.5 11h5"/><path d="M11 8.5v5"/>`;
    } else if (tools.has("fetch_url")) {
      paths = `<path d="M10 13a5 5 0 0 0 7.1 0l2-2a5 5 0 0 0-7.1-7.1l-1.1 1.1"/><path d="M14 11a5 5 0 0 0-7.1 0l-2 2A5 5 0 0 0 12 20.1l1.1-1.1"/>`;
    } else if (tools.has("pubmed")) {
      paths = `<path d="M5 4h10a4 4 0 0 1 0 8H5Z"/><path d="M5 12h11a3 3 0 0 1 0 6H5Z"/><path d="M8 7h5"/><path d="M8 15h6"/>`;
    } else {
      paths = `<circle cx="12" cy="8" r="3"/><path d="M5 21a7 7 0 0 1 14 0"/><path d="M18 4l2 2"/><path d="M4 6l2-2"/>`;
    }
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
  }

  function renderAgentsList() {
    agentsListEl.innerHTML = "";

    // ── Knowledge Base card (first item, scrolls with agents) ──
    const macCount = loadRAG().length;
    const kb = document.createElement("div");
    kb.className = "kb-card";
    kb.innerHTML = `
      <span class="kb-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
          <ellipse cx="12" cy="5" rx="7" ry="3"/>
          <path d="M5 5v6c0 1.7 3.1 3 7 3s7-1.3 7-3V5"/>
          <path d="M5 11v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6"/>
          <path d="M8.5 15.5h7"/>
        </svg>
      </span>
      <div class="kb-body">
        <div class="kb-title">Knowledge Base</div>
        <div class="kb-stats">
          <span><b id="ragCount">${macCount}</b> chunks</span>
          <button class="kb-clear" id="ragClearBtn">Clear</button>
        </div>
      </div>
      <div class="rag-toggle${ragEnabled ? " on" : ""}" id="ragToggle" title="Enable/disable knowledge base"></div>`;
    kb.querySelector("#ragToggle").addEventListener("click", (e) => {
      e.stopPropagation();
      ragEnabled = !ragEnabled;
      e.currentTarget.classList.toggle("on", ragEnabled);
      saveSettings();
    });
    kb.querySelector("#ragClearBtn").addEventListener("click", async (e) => {
      e.stopPropagation();
      if (!await themedConfirm("Clear all knowledge base chunks?", "Knowledge Base")) return;
      // Both stores: the one in use, and the localStorage one an older build
      // may still hold, so clearing does not leave it to be migrated back in.
      saveRAG([]);
      localStorage.removeItem(window.HCRag.RAG_KEY);
    });
    // The knowledge base is not an agent, so it sits in the picker's footer
    // rather than at the head of the list of things you are choosing between.
    const foot = $("agentsPickerFoot");
    if (foot) { foot.innerHTML = ""; foot.appendChild(kb); }

    const list = allAgents();
    list.forEach(agent => {
      const row = document.createElement("div");
      row.className = "agent-item" + (agent.id === state.activeAgentId ? " active" : "");
      // A count, not eight pills. Every agent listing its whole toolset meant
      // the list was mostly tiny repeated words, wrapping onto three lines per
      // row — which is the opposite of something you scan to pick from. Which
      // tools an agent has is still one click away in the editor.
      const toolCount = (agent.tools && agent.tools.length) || 0;
      const toolsHtml = toolCount
        ? `<span class="agent-toolcount">${toolCount} tool${toolCount === 1 ? "" : "s"}</span>`
        : "";
      // Lighter strokes and tighter geometry than the 2px originals, which
      // read as heavy beside the row's own icon at this size.
      const ICON = 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"';
      const editBtn = !agent.builtin
        ? `<button class="edit-agent" title="Edit"><svg ${ICON}><path d="M16.8 3.9a1.9 1.9 0 0 1 2.7 2.7L8.4 17.7l-3.6.9.9-3.6z"/><path d="M15.2 5.5l3.3 3.3"/></svg></button>
           <button class="del-agent" title="Delete"><svg ${ICON}><path d="M4.5 6.5h15"/><path d="M9.5 6.5V5a1.2 1.2 0 0 1 1.2-1.2h2.6A1.2 1.2 0 0 1 14.5 5v1.5"/><path d="M6.4 6.5l.9 12a1.6 1.6 0 0 0 1.6 1.5h6.2a1.6 1.6 0 0 0 1.6-1.5l.9-12"/><path d="M10.4 10.2v6.3M13.6 10.2v6.3"/></svg></button>`
        : `<button class="edit-agent" title="Duplicate & edit"><svg ${ICON}><rect x="9.2" y="9.2" width="11.4" height="11.4" rx="2.2"/><path d="M5.6 14.8H4.9A1.6 1.6 0 0 1 3.3 13.2V4.9A1.6 1.6 0 0 1 4.9 3.3h8.3A1.6 1.6 0 0 1 14.8 4.9v.7"/></svg></button>`;
      row.innerHTML = `
        <div class="agent-icon">${agentIconSvg(agent)}</div>
        <div class="agent-meta">
          <div class="agent-name">${escapeHtml(agent.name)}</div>
          <div class="agent-desc">${escapeHtml(agent.description || "")}</div>
        </div>
        ${toolsHtml}
        <div class="agent-actions">${editBtn}</div>`;
      row.addEventListener("click", (e) => {
        if (e.target.closest(".edit-agent") || e.target.closest(".del-agent")) return;
        state.presetAgent = null; setActiveAgent(agent.id === state.activeAgentId ? null : agent.id);   // chosen here, it stays
        toggleAgentsPanel(false);
      });
      const editEl = row.querySelector(".edit-agent");
      if (editEl) editEl.addEventListener("click", (e) => { e.stopPropagation(); openAgentEditor(agent); });
      const delEl = row.querySelector(".del-agent");
      if (delEl) delEl.addEventListener("click", async (e) => {
        e.stopPropagation();
        if (!await themedConfirm(`Delete agent "${agent.name}"?`, "Delete Agent")) return;
        state.agents = state.agents.filter(a => a.id !== agent.id);
        if (state.activeAgentId === agent.id) state.activeAgentId = null;
        saveAgents(); saveSettings();
        renderAgentsList(); renderActiveAgentChip();
      });
      agentsListEl.appendChild(row);
    });
  }

  // ========= Agent editor =========
  const ICON_OPTIONS = [
    // Drawn, not typed. The first four used to be a gear glyph, a star, a pencil
    // and a pair of braces set as text, which rendered at whatever weight and
    // baseline the platform font happened to give them and sat wrong beside the
    // drawn ones.
    `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="2.2"/><path d="M8 1.6v1.8M8 12.6v1.8M1.6 8h1.8M12.6 8h1.8M3.5 3.5l1.3 1.3M11.2 11.2l1.3 1.3M12.5 3.5l-1.3 1.3M4.8 11.2l-1.3 1.3"/></svg>`,
    `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 1.8l1.7 3.6 3.9.5-2.8 2.7.7 3.9L8 10.6l-3.5 1.9.7-3.9L2.4 5.9l3.9-.5z"/></svg>`,
    `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11.2 2.3a1.7 1.7 0 012.4 2.4L5.4 12.9l-3.2.8.8-3.2z"/><path d="M10 3.6l2.4 2.4"/></svg>`,
    `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 2.4H4.6A1.6 1.6 0 003 4v2.4c0 .9-.7 1.6-1.6 1.6.9 0 1.6.7 1.6 1.6V12a1.6 1.6 0 001.6 1.6H6"/><path d="M10 2.4h1.4A1.6 1.6 0 0113 4v2.4c0 .9.7 1.6 1.6 1.6-.9 0-1.6.7-1.6 1.6V12a1.6 1.6 0 01-1.6 1.6H10"/></svg>`,
    `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><line x1="10.5" y1="10.5" x2="14" y2="14"/></svg>`,
    `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M2 8h12M8 2c-2 2.5-2.5 4-2.5 6s.5 3.5 2.5 6M8 2c2 2.5 2.5 4 2.5 6s-.5 3.5-2.5 6"/></svg>`,
    `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 10.5a3 3 0 004.24 0l2-2a3 3 0 00-4.24-4.24L6.5 5.5"/><path d="M10.5 5.5a3 3 0 00-4.24 0l-2 2a3 3 0 004.24 4.24l1-1"/></svg>`,
    `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><polyline points="10,2 6,8.5 9.5,8.5 6,14"/></svg>`,
    `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2" width="5" height="12" rx="0.5"/><rect x="9" y="3" width="5" height="11" rx="0.5"/></svg>`,
    `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><circle cx="5" cy="5" r="1.5"/><circle cx="11" cy="5" r="1.5"/><circle cx="8" cy="11" r="1.5"/><path d="M5 6.5v2.5c0 .8.7 1.5 1.5 1.5H8M11 6.5v2.5c0 .8-.7 1.5-1.5 1.5H8"/></svg>`,
    `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11.5 2a3.5 3.5 0 00-3.5 4.5L2.5 13a1.5 1.5 0 002 2L11 8.5A3.5 3.5 0 1011.5 2z"/></svg>`,
    `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><rect x="1" y="3" width="14" height="10" rx="1.5"/><path d="M4 6h8M4 9h5"/></svg>`,
    `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="6" r="2.5"/><path d="M3 14a5 5 0 0110 0"/></svg>`,
    `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="2.5"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.6 3.6l1.4 1.4M11 11l1.4 1.4M12.4 3.6l-1.4 1.4M5 11l-1.4 1.4"/></svg>`,
    `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><rect x="2" y="2" width="12" height="10" rx="1.5"/><path d="M2 10l4-3 3 2 2-2 3 3"/></svg>`,
    `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4h10a1 1 0 011 1v6a1 1 0 01-1 1H3l-2-2v-4l2-2z"/></svg>`,
    `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><rect x="2" y="2" width="12" height="12" rx="2"/><path d="M8 5v6M5 8h6"/></svg>`,
    `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 13V8a4 4 0 118 0v5"/><path d="M1 13h14"/></svg>`,
  ];
  let editingAgent = null;

  function openAgentEditor(source) {
    // source=null → create new; source=builtin → duplicate; source=custom → edit
    if (!source) {
      editingAgent = { id: null, icon: "", name: "", description: "", systemPrompt: "", tools: [] };
      $("agentTitle").textContent = "New agent";
      $("deleteAgentBtn").style.display = "none";
    } else if (source.builtin) {
      editingAgent = {
        id: null,
        icon: source.icon, name: source.name + " (copy)", description: source.description,
        systemPrompt: source.systemPrompt, tools: [...(source.tools || [])], ...(source.notice ? { notice: source.notice } : {})   // a copy keeps the notice put under its answers (js/chat/notice.js)
      };
      $("agentTitle").textContent = "Duplicate agent";
      $("deleteAgentBtn").style.display = "none";
    } else {
      editingAgent = JSON.parse(JSON.stringify(source));
      $("agentTitle").textContent = "Edit agent";
      $("deleteAgentBtn").style.display = "";
    }
    $("agentName").value = editingAgent.name;
    $("agentDesc").value = editingAgent.description;
    $("agentSystem").value = editingAgent.systemPrompt;
    $("toolWiki").checked = editingAgent.tools.includes("wikipedia");
    $("toolWebSearch").checked = editingAgent.tools.includes("web_search");
    $("toolFetchUrl").checked = editingAgent.tools.includes("fetch_url");
    $("toolPubmed").checked = editingAgent.tools.includes("pubmed");
    $("toolMemory").checked = editingAgent.tools.includes("memory");
    $("toolDatetime").checked = editingAgent.tools.includes("datetime");
    $("toolCalc").checked = editingAgent.tools.includes("calculate");
    $("toolPython").checked = editingAgent.tools.includes("code_interpreter");
    renderIconPicker();
    agentOverlay.classList.add("open");
  }

  function renderIconPicker() {
    const picker = $("iconPicker");
    picker.innerHTML = "";
    ICON_OPTIONS.forEach(ic => {
      const b = document.createElement("button");
      b.innerHTML = ic;
      b.className = ic === editingAgent.icon ? "selected" : "";
      b.addEventListener("click", () => { editingAgent.icon = ic; renderIconPicker(); });
      picker.appendChild(b);
    });
  }

  async function saveAgentFromEditor() {
    const name = $("agentName").value.trim();
    if (!name) { await themedAlert("Give your agent a name.", "Agent Required"); return; }
    const tools = [];
    if ($("toolWiki").checked) tools.push("wikipedia");
    if ($("toolWebSearch").checked) tools.push("web_search");
    if ($("toolFetchUrl").checked) tools.push("fetch_url");
    if ($("toolPubmed").checked) tools.push("pubmed");
    if ($("toolMemory").checked) tools.push("memory");
    if ($("toolDatetime").checked) tools.push("datetime");
    if ($("toolCalc").checked) tools.push("calculate");
    if ($("toolPython").checked) tools.push("code_interpreter");
    const record = {
      id: editingAgent.id || ("agent_" + uid()),
      builtin: false,
      icon: editingAgent.icon || "",
      name,
      description: $("agentDesc").value.trim(),
      systemPrompt: $("agentSystem").value.trim(),
      tools, ...(editingAgent.notice ? { notice: editingAgent.notice } : {})
    };
    if (editingAgent.id) {
      state.agents = state.agents.map(a => a.id === record.id ? record : a);
    } else {
      state.agents.unshift(record);
    }
    saveAgents();
    editingAgent = null;
    agentOverlay.classList.remove("open");
    renderAgentsList();
    renderActiveAgentChip();
  }

  async function deleteAgentFromEditor() {
    if (!editingAgent?.id) return;
    if (!await themedConfirm("Delete this agent?", "Delete Agent")) return;
    state.agents = state.agents.filter(a => a.id !== editingAgent.id);
    if (state.activeAgentId === editingAgent.id) state.activeAgentId = null;
    saveAgents(); saveSettings();
    editingAgent = null;
    agentOverlay.classList.remove("open");
    renderAgentsList(); renderActiveAgentChip();
  }

  document.querySelector(".tabs")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-tab]");
    if (!btn || !btn.closest(".tabs")) return;
    e.preventDefault();
    toggleAgentsPanel(false);
    setTab(btn.dataset.tab);
  });

  // "View Audit Log" in the About dialog had no handler at all — a button
  // offering to show a security record, that did nothing when pressed.
  $("hcAuditBtn")?.addEventListener("click", (e) => {
    e.preventDefault();
    window.HC_CODE?.showAuditLog?.();
  });

  $("injectToggle")?.addEventListener("click", (e) => {
    e.preventDefault();
    toggleInjection();
  });
  applyInjectionState();

  $("agentsBtn")?.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    toggleAgentsPanel();
  });

  $("agentsNewBtn")?.addEventListener("click", (e) => {
    e.preventDefault();
    toggleAgentsPanel(false);
    openAgentEditor(null);
  });

  // A menu has to close when you look elsewhere, or it sits over the composer
  // you are trying to type in.
  document.addEventListener("click", (e) => {
    const menu = $("agentsPicker");
    if (!menu || menu.hidden) return;
    if (e.target.closest(".agents-picker-wrap")) return;
    toggleAgentsPanel(false);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    const menu = $("agentsPicker");
    if (menu && !menu.hidden) toggleAgentsPanel(false);
  });
  $("hcSafeExitModeBtn")?.addEventListener("click", (e) => {
    e.preventDefault();
    safeExitMode();
  });
  // One delegated listener for the whole control: pick a project, or run one
  // of the three actions on the current one.
  $("projBtn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    setProjMenuOpen($("projMenu")?.hidden !== false);
  });
  $("projMenu")?.addEventListener("click", (e) => {
    const row = e.target.closest("[data-proj-id]");
    if (row) { setProjMenuOpen(false); switchProject(row.dataset.projId); return; }
    const act = e.target.closest("[data-proj-act]");
    if (!act) return;
    setProjMenuOpen(false);
    if (act.dataset.projAct === "new") createProject();
    else if (act.dataset.projAct === "rename") renameProject();
    else if (act.dataset.projAct === "delete") deleteProject();
  });
  document.addEventListener("click", (e) => {
    if (!e.target.closest("#projWrap")) setProjMenuOpen(false);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && $("projMenu")?.hidden === false) setProjMenuOpen(false);
  });
  $("closeAgent").addEventListener("click", () => agentOverlay.classList.remove("open"));
  $("cancelAgentBtn").addEventListener("click", () => agentOverlay.classList.remove("open"));
  $("saveAgentBtn").addEventListener("click", saveAgentFromEditor);
  $("deleteAgentBtn").addEventListener("click", deleteAgentFromEditor);
  agentOverlay.addEventListener("click", (e) => { if (e.target === agentOverlay) agentOverlay.classList.remove("open"); });

  // ========= UI wiring =========
  function updateRangeFill() {
    const pct = ((+tempEl.value - +tempEl.min) / (+tempEl.max - +tempEl.min)) * 100;
    tempEl.style.setProperty("--val", pct + "%");
  }
  tempEl.addEventListener("input", () => { tempVal.textContent = tempEl.value; updateRangeFill(); saveSettings(); });
  systemEl.addEventListener("change", saveSettings);
  hostEl.addEventListener("change", () => { syncHostPreset(); saveSettings(); loadModels(); });
  $("localAppPorts")?.addEventListener("change", () => { saveSettings(); loadModels(); });

  // ════════════════════════════════════════════════════════════════
  // Ollama endpoint presets — store + + Save / Delete / dropdown wiring
  // Previously the HTML existed but no JS wired it, so the dropdown was
  // empty and "+ Save" did nothing. localStorage key holds the user's
  // custom presets; 3 built-ins always show first and can't be deleted.
  // ════════════════════════════════════════════════════════════════
  const HOST_PRESETS_KEY = "hashui_host_presets_v1";
  // Only loopback ships as a built-in. A LAN address is specific to one
  // network — it was this developer's own machine, which is nobody else's
  // Ollama host — so anyone running Ollama on another box adds it with
  // "+ Save" and it persists like any other preset.
  const BUILTIN_PRESETS = [
    { label: "Off — disable local Ollama", url: "",                        builtin: true },
    { label: "Local (this computer)",      url: "http://127.0.0.1:11434",  builtin: true },
    { label: "Local (alt: localhost)",     url: "http://localhost:11434",  builtin: true },
  ];
  function loadHostPresets() {
    try { return JSON.parse(localStorage.getItem(HOST_PRESETS_KEY) || "[]"); } catch { return []; }
  }
  function saveHostPresets(arr) {
    try { localStorage.setItem(HOST_PRESETS_KEY, JSON.stringify(arr.slice(0, 30))); } catch {}
  }
  function allHostPresets() {
    return [...BUILTIN_PRESETS, ...loadHostPresets().map(p => ({ ...p, builtin: false }))];
  }
  function renderHostPresetDropdown() {
    const sel = $("hostPreset");
    if (!sel) return;
    const all = allHostPresets();
    const current = (hostEl.value || "").trim();
    sel.innerHTML = "";
    all.forEach(p => {
      const opt = document.createElement("option");
      opt.value = p.url;
      opt.textContent = p.label;
      opt.dataset.builtin = p.builtin ? "1" : "0";
      if (p.url === current) opt.selected = true;
      sel.appendChild(opt);
    });
    // If current URL isn't in any preset, prepend an "(unsaved) <url>" option
    if (current && !all.some(p => p.url === current)) {
      const opt = document.createElement("option");
      opt.value = current;
      opt.textContent = "(unsaved) " + current;
      opt.dataset.builtin = "1"; // treat as undeletable
      opt.selected = true;
      sel.insertBefore(opt, sel.firstChild);
    }
    updateDeleteBtnVisibility();
  }
  function updateDeleteBtnVisibility() {
    const sel = $("hostPreset");
    const del = $("deleteHostBtn");
    if (!sel || !del) return;
    const selected = sel.selectedOptions?.[0];
    del.hidden = !(selected && selected.dataset.builtin === "0");
  }
  function syncHostPreset() {
    // Called when the user types a URL directly — mark matching preset as selected,
    // or add an "(unsaved)" entry if it's new. Rerender the dropdown to reflect state.
    renderHostPresetDropdown();
  }
  // Dropdown selection → fill the URL + label inputs
  $("hostPreset")?.addEventListener("change", () => {
    const sel = $("hostPreset");
    const labelInput = $("hostLabel");
    const selected = sel.selectedOptions?.[0];
    if (!selected) return;
    hostEl.value = selected.value;
    if (labelInput) labelInput.value = selected.dataset.builtin === "0" ? selected.textContent : "";
    updateDeleteBtnVisibility();
    saveSettings();
    // "Off" preset (empty URL) → don't try to ping a non-existent endpoint
    if (!selected.value) {
      try { setStatus("warn", "Local Ollama: Off"); } catch {}
      try { modelEl.innerHTML = `<option value="">— local Ollama disabled —</option>`; } catch {}
      try { populateCloudModels(); } catch {}
      return;
    }
    loadModels();
  });
  // + Save button → append current URL+label to localStorage presets
  $("saveHostBtn")?.addEventListener("click", () => {
    const url = (hostEl.value || "").trim();
    const label = (($("hostLabel")?.value) || "").trim();
    if (!url) return;
    if (!label) {
      $("hostLabel")?.focus();
      return;
    }
    const presets = loadHostPresets();
    // Replace if same URL already exists in custom, otherwise append
    const idx = presets.findIndex(p => p.url === url);
    if (idx >= 0) presets[idx] = { label, url };
    else presets.unshift({ label, url });
    saveHostPresets(presets);
    if ($("hostLabel")) $("hostLabel").value = "";
    renderHostPresetDropdown();
  });
  // Delete button → only deletes custom presets
  $("deleteHostBtn")?.addEventListener("click", () => {
    const sel = $("hostPreset");
    const selected = sel?.selectedOptions?.[0];
    if (!selected || selected.dataset.builtin !== "0") return;
    const url = selected.value;
    const presets = loadHostPresets().filter(p => p.url !== url);
    saveHostPresets(presets);
    // Switch back to the first built-in
    hostEl.value = BUILTIN_PRESETS[0].url;
    renderHostPresetDropdown();
    saveSettings();
    loadModels();
  });
  // Initial render
  renderHostPresetDropdown();

  // ========= Terminate session — unload models from local RAM =========
  const terminateBtn = $("terminateSession");
  terminateBtn.addEventListener("click", async () => {
    if (terminateBtn.classList.contains("busy")) return;
    terminateBtn.classList.add("busy");
    // Abort any live stream
    if (state.streaming) { try { state.abort?.abort(); } catch {} state.streaming = false; sendBtn.textContent = "Send"; }
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    // Persist current chat BEFORE touching anything so it's preserved
    try { persistCurrentChat(); } catch {}
    const host = safeHost();
    let unloaded = 0;
    try {
      let names = [];
      try {
        const snap = await fetchLoadedLocalModels(host, 5000);
        names = snap.names;
      } catch {
        names = getTrackedLocalModels();
      }
      const unloadSet = [...new Set(names)];
      unloaded = unloadSet.length;
      await unloadLocalModels(unloadSet);
      setStatus("ok", unloaded > 0 ? `Unloaded ${unloaded} model${unloaded===1?"":"s"} · RAM freed` : `RAM freed`);
    } catch (err) {
      showError(new Error(`Couldn't unload models: ${err.message}`));
    } finally {
      terminateBtn.classList.remove("busy");
    }
  });

  // Settings modal + tabs
  function openSettings() {
    activateSettingsTab(settingsOverlay.dataset.activeTab || "settings");
    settingsOverlay.classList.add("open");
    settingsOverlay.querySelector(".settings-pane:not([hidden])")?.scrollTo?.(0, 0);
  }
  function closeSettings() { settingsOverlay.classList.remove("open"); saveSettings(); }
  $("openSettings").addEventListener("click", openSettings);
  $("closeSettings").addEventListener("click", closeSettings);
  settingsOverlay.addEventListener("click", (e) => { if (e.target === settingsOverlay) closeSettings(); });
  document.addEventListener("keydown", (e) => {
    if (terminalAlertOverlay?.classList.contains("open")) return;
    if (e.key === "Escape" && settingsOverlay.classList.contains("open")) closeSettings();
  });

  // Switching between the Settings sections, one per button in its rail.
  const stabSettings = $("stab-settings"), stabLocal = $("stab-local"), stabApis = $("stab-apis"),
        stabMemory = $("stab-memory"), stabAbout = $("stab-about");
  const settingsPane = $("settingsPane"), localPane = $("localPane"), apisPane = $("apisPane"),
        memoryPane = $("memoryPane"), aboutPane = $("aboutPane");
  function setSettingsPaneVisible(pane, visible) {
    if (!pane) return;
    pane.hidden = !visible;
    pane.style.display = visible ? "" : "none";
    pane.setAttribute("aria-hidden", visible ? "false" : "true");
  }
  function activateSettingsTab(which) {
    const tabs = {
      settings: { tab: stabSettings, pane: settingsPane, title: "Settings" },
      local: { tab: stabLocal, pane: localPane, title: "Local model", onShow: renderLocalPane },
      apis: { tab: stabApis, pane: apisPane, title: "API keys", onShow: renderApisPane },
      memory: { tab: stabMemory, pane: memoryPane, title: "Memory", onShow: renderMemoryPane },
      connected: { tab: $("stab-connected"), pane: $("connectedPane"), title: "Connections", onShow: () => window.HCMcp?.render() },
      hashcoder: { tab: $("stab-hashcoder"), pane: $("hashcoderPane"), title: "HashCoder", onShow: () => { window.HCPrivateProjectPane?.refresh(); window.HCBrowserPane?.refresh(); } },
      about: { tab: stabAbout, pane: aboutPane, title: "About" },
    };
    const activeKey = tabs[which]?.tab && tabs[which]?.pane ? which : "settings";
    Object.entries(tabs).forEach(([key, cfg]) => {
      const active = key === activeKey;
      cfg.tab?.classList.toggle("active", active);
      setSettingsPaneVisible(cfg.pane, active);
    });
    settingsOverlay.dataset.activeTab = activeKey;
    $("settingsTitle").textContent = tabs[activeKey]?.title || "Settings";
    tabs[activeKey]?.onShow?.();
  }
  ["settings", "local", "apis", "memory", "connected", "hashcoder", "about"].forEach((key) => $(`stab-${key}`)?.addEventListener("click", () => activateSettingsTab(key)));
  activateSettingsTab("settings");

  // ── API keys: filter the list ─────────────────────────────────────────
  //
  // Fourteen password fields in one column is a wall. The filter matches the
  // label text, so "free" finds every provider whose note says so.
  const apiSearch = $("apiSearch"), apiNoMatch = $("apiNoMatch");
  apiSearch?.addEventListener("input", () => {
    const needle = apiSearch.value.trim().toLowerCase();
    let shown = 0;
    apisPane?.querySelectorAll(".field").forEach((row) => {
      const hit = !needle || (row.textContent || "").toLowerCase().includes(needle);
      row.hidden = !hit;
      if (hit) shown++;
    });
    // A group heading with nothing under it is noise, so it goes too.
    apisPane?.querySelectorAll("[data-api-group]").forEach((head) => {
      let visible = false;
      for (let el = head.nextElementSibling; el; el = el.nextElementSibling) {
        if (el.hasAttribute("data-api-group")) break;
        if (el.classList.contains("field") && !el.hidden) { visible = true; break; }
      }
      head.hidden = !visible;
    });
    if (apiNoMatch) apiNoMatch.hidden = shown > 0;
  });

  // The Local model walkthrough lives in src/core/settings/local-model.js.
  // It wires its own buttons; the rail only needs to know how to redraw it.
  //
  // Declared as a function, not a const. The settings rail is built inside
  // activateSettingsTab(), which is called at the top of this file long before
  // this line — a const would be in its temporal dead zone there, throw, and
  // take the rest of app.js down with it. It did, until this was written.
  function renderLocalPane() { return window.HCSettingsLocal.renderLocalPane(); }

  // Ecosystem links in the About pane open the repo in the system browser.
  aboutPane?.addEventListener("click", (e) => {
    const el = e.target.closest("[data-eco-url]");
    if (!el) return;
    e.preventDefault();
    const url = el.getAttribute("data-eco-url");
    if (url && window.HC?.invoke) HC.invoke("plugin:opener|open_url", { url }).catch(() => {});
  });

  // ── APIs pane: status dots + test buttons ──────────────────────────────

  async function fetchMoonshotApi(path, apiKey, initFactory) {
    let lastError = null;
    for (const baseUrl of orderedMoonshotBases(apiKey)) {
      try {
        const init = typeof initFactory === "function" ? initFactory(baseUrl) : {};
        const res = await fetch(`${baseUrl}${path}`, { referrerPolicy: "no-referrer", ...init });
        if (res.ok) {
          _moonshotApiBaseByKey.set(apiKey || "", baseUrl);
          return { res, baseUrl };
        }
        const txt = await res.text().catch(() => "");
        lastError = Object.assign(new Error(cloudHttpError("moonshot", res.status, txt, res.headers.get("Retry-After"))), { status: res.status, body: txt });
        if (!shouldTryNextMoonshotEndpoint(res.status)) return Promise.reject(lastError);
      } catch (err) {
        if (err?.name === "AbortError") throw err;
        lastError = err;
      }
    }
    throw lastError || new Error("Moonshot (Kimi) request failed.");
  }

  // Where each provider lives and how its key becomes a header, in
  // js/providers.js so streamCloudModel and the agent loop read one copy
  // rather than each repeating it.
  // Rendering model output without handing it the page — the link sanitiser
  // in particular, which had no tests while it decided which links are safe
  // to click. In js/markdown-safe.js, checked by scripts/checks/markdown-safe.mjs.
  const {
    escapeHtml, safeMarkdownHref, extractMarkedLinkArgs, extractMarkedCodeArgs,
    decodeHtmlEntities, stripReplyPrelude, fallbackFormatContent,
  } = window.HCMarkdown;

  const HCProviders = window.HCProviders;

  // What the model is told and what it costs — packing attachments into a
  // message, reckoning its size, and naming the conversation — lives in
  // src/js/chat/context.js. Declarations rather than constants because all
  // three are called from above this line.
  function buildAttachedFileContext(files, maxChars) {
    return window.HCChatContext.buildAttachedFileContext(files, maxChars);
  }
  function estimatePromptTokens(messages) {
    return window.HCChatContext.estimatePromptTokens(messages);
  }
  function deriveTitle(messages) { return window.HCChatContext.deriveTitle(messages); }

  // Reading a provider's answer — how many tokens it says it used, and what to
  // say when it failed — lives beside the rest of what this app knows about
  // providers, in src/js/providers.js, where it can be handed a response.
  // Written as declarations rather than as consts so they hoist: both are
  // called from code that sits above this line, and a const would be a dead
  // zone until execution reached here.
  function usageFrom(data) { return HCProviders.usageFrom(data); }
  function cloudHttpError(provider, status, body, retryAfter) {
    return HCProviders.cloudHttpError(provider, status, body, retryAfter);
  }

  // Every request body sized for its model — the longest answer that fits,
  // and nothing the model has refused (js/model-limits.js).
  const fitRequest = (shape, provider, modelId, body) => window.HCModelLimits.fitBody(shape, `cloud:${provider}:${modelId}`, body);

  // A refused request as an error that keeps everything the provider said.
  // The message is for a person and is cut short; the limits a provider names
  // in its reply are read from the whole body (js/model-limits.js).
  async function httpFailure(provider, res) {
    const body = await res.text().catch(() => "");
    return Object.assign(new Error(cloudHttpError(provider, res.status, body, res.headers.get("Retry-After"))), { status: res.status, body });
  }

  // Cloudflare's account id, which is part of its address. Every bridged
  // request goes through the one function below so that no call site has to
  // remember it — a forgotten account reads as Cloudflare refusing the key.
  const cloudflareAccount = () => (cloudflareAccountEl?.value || "").trim();
  function bridgedRequest(via, route, options = {}) {
    return HC.providerBridge.request(via, route, {
      ...options,
      ...(via === "cloudflare" ? { account: cloudflareAccount() } : {}),
    });
  }

  // One chat request. Most providers are fetched from the page; SambaNova,
  // NVIDIA, Cloudflare and a Kimi Code key refuse a page, so the app sends
  // theirs to an address fixed in Rust (platform/tauri/provider-bridge.js).
  // Same Response.
  function providerPost(provider, key, body, signal) {
    const via = HCProviders.bridgeFor(provider, key);
    if (via) return bridgedRequest(via, "chat", { key, body: JSON.stringify(body), signal });
    const { url, headers } = HCProviders.requestFor(provider, key);
    return fetch(url, { method: "POST", referrerPolicy: "no-referrer", headers, body: JSON.stringify(body), signal });
  }

  // Reading facts out of a message, and finding them again afterwards. In
  // js/memory.js: a fact extracted badly is repeated back for as long as it
  // survives, and one that never ranks makes the model deny knowing something
  // it was told.
  const HCMemory = window.HCMemory;


  // Moonshot answers on two hosts for two separate account systems, so its
  // endpoint knowledge lives with the other provider facts in js/providers.js.
  // Only the memory of which base last worked stays here.
  const {
    isKimiCodeKey, moonshotEndpointLabel, shouldTryNextMoonshotEndpoint, sortMoonshotModelIds,
  } = window.HCProviders;
  const _moonshotApiBaseByKey = new Map();
  const orderedMoonshotBases = (apiKey) =>
    window.HCProviders.orderedMoonshotBases(_moonshotApiBaseByKey.get(apiKey || ""));


  // Reading a model identifier — provider, name, class — in js/model-names.js
  // so it can be checked. All string handling over names the app does not
  // control, and every mistake in it is quiet.
  const HCModelNames = window.HCModelNames;
  const {
    MODEL_TIER, parseCloudModel, prettifyModelId, isExcludedCloudModel,
    visibleCloudModels, ollamaModelName, getModelTier,
  } = HCModelNames;
  const cloudModelLabel = (val) => HCModelNames.cloudModelLabel(val, CLOUD_MODELS);
  HCModelNow.setNamer(cloudModelLabel); HCModelNow.mount(document.querySelector(".hc-toolbar"));   // the model answering, in the title bar (js/model-now.js)
  const isImageGenModel = (val) => HCModelNames.isImageGenModel(val, CLOUD_MODELS);


  // How a conversation is described to each provider — images, tools, tool
  // results — in js/agent-shape.js so the translations can be checked. These
  // fail quietly when wrong: the request is accepted and answered badly.
  const HCAgentShape = window.HCAgentShape;
  const {
    toOpenAIVision, safeJsonParse, extractPythonFence,
    appendAssistantToolCallTurn, appendToolResult, visionMessage,
  } = HCAgentShape;
  const agentToolNames  = (agent) => HCAgentShape.agentToolNames(agent, AGENT_TOOLS);
  const buildOpenAITools = (agent) => HCAgentShape.buildOpenAITools(agent, AGENT_TOOLS);
  const buildOllamaTools = buildOpenAITools;   // Ollama accepts the OpenAI shape unchanged
  const buildGeminiTools = (agent) => HCAgentShape.buildGeminiTools(agent, AGENT_TOOLS);
  const selectAgentAdapter = (modelValue) =>
    HCAgentShape.selectAgentAdapter(modelValue, { parseCloudModel, providers: HCProviders });

  // The one place a model turn is dispatched to a client. Every mode goes
  // through this, so a provider that needs its own request shape needs it
  // written down once instead of in each mode that happens to remember.
  const turnModel = (r) => (r && (r.modelValue || (r.adapter && (r.adapter.kind === "ollama" ? r.adapter.model : `cloud:${r.adapter.provider}:${r.adapter.model}`)))) || "";
  const runModelTurn = (request) => HCModelNow.around(turnModel(request), () =>   // named in the title bar while it answers (js/model-now.js)
    HCAgentShape.routeModelTurn(
      Array.isArray(request?.messages) && !request.json ? { ...request, messages: HCModelNames.withIdentity(request.messages, turnModel(request), cloudModelLabel(turnModel(request))) } : request,   // told which model it is (js/model-names.js)
      {
        ollama: agentTurnOllama,
        gemini: agentTurnGemini,
        anthropic: agentTurnAnthropic,
        openai: agentTurnOpenAI,
      },
      { parseCloudModel, providers: HCProviders },
    ));


  // The settings field holding each provider's key. Kept here rather than in
  // providers.js because these are DOM elements and that file is pure.
  const PROVIDER_KEY_ELEMENTS = {
    groq: groqKeyEl,
    gemini: geminiKeyEl,
    openai: openaiKeyEl,
    anthropic: anthropicKeyEl,
    moonshot: moonshotKeyEl,
    deepseek: deepseekKeyEl,
    mistral: mistralKeyEl,
    cerebras: cerebrasKeyEl,
    samba: sambaKeyEl,
    openrouter: openRouterKeyEl,
    nvidia: nvidiaKeyEl,
    xai: xaiKeyEl,
    together: togetherKeyEl,
    fireworks: fireworksKeyEl,
    zai: zaiKeyEl,
    qwen: qwenKeyEl,
    huggingface: huggingfaceKeyEl,
    deepinfra: deepinfraKeyEl,
    novita: novitaKeyEl,
    venice: veniceKeyEl,
    aimlapi: aimlapiKeyEl,
    cloudflare: cloudflareKeyEl,
  };

  const API_PROVIDERS = [
    { id: "groq",       name: "Groq",        keyId: "groqKey",       testUrl: "https://api.groq.com/openai/v1/models",           auth: "bearer" },
    { id: "gemini",     name: "Gemini",      keyId: "geminiKey",     testUrl: "https://generativelanguage.googleapis.com/v1beta/models", auth: "google" },
    { id: "openai",     name: "OpenAI",      keyId: "openaiKey",     testUrl: "https://api.openai.com/v1/models",               auth: "bearer" },
    { id: "anthropic",  name: "Anthropic",   keyId: "anthropicKey",  testUrl: null,                                             auth: null }, // no public test endpoint
    { id: "moonshot",   name: "Moonshot (Kimi)", keyId: "moonshotKey", testUrl: null,                                             auth: "moonshot" },
    { id: "deepseek",   name: "DeepSeek",    keyId: "deepseekKey",   testUrl: "https://api.deepseek.com/v1/models",             auth: "bearer" },
    { id: "mistral",    name: "Mistral",     keyId: "mistralKey",    testUrl: "https://api.mistral.ai/v1/models",               auth: "bearer" },
    { id: "cerebras",   name: "Cerebras",    keyId: "cerebrasKey",   testUrl: "https://api.cerebras.ai/v1/models",              auth: "bearer" },
    { id: "samba",      name: "SambaNova",   keyId: "sambaKey",      testUrl: null,                                             auth: "bridge" },
    { id: "openrouter", name: "OpenRouter",  keyId: "openRouterKey", testUrl: "https://openrouter.ai/api/v1/auth/key",          auth: "bearer" },
    { id: "nvidia",     name: "NVIDIA NIM",  keyId: "nvidiaKey",     testUrl: null,                                             auth: "bridge" },
    { id: "xai", name: "xAI (Grok)", keyId: "xaiKey", testUrl: "https://api.x.ai/v1/models", auth: "bearer" },
    { id: "together", name: "Together AI", keyId: "togetherKey", testUrl: "https://api.together.xyz/v1/models", auth: "bearer" },
    { id: "fireworks", name: "Fireworks AI", keyId: "fireworksKey", testUrl: "https://api.fireworks.ai/inference/v1/models", auth: "bearer" },
    { id: "zai", name: "Z.ai (GLM)", keyId: "zaiKey", testUrl: "https://api.z.ai/api/paas/v4/models", auth: "bearer" },
    { id: "qwen", name: "Alibaba Qwen", keyId: "qwenKey", testUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models", auth: "bearer" },
    { id: "huggingface", name: "Hugging Face", keyId: "huggingfaceKey", testUrl: "https://router.huggingface.co/v1/models", auth: "bearer" },
    { id: "deepinfra", name: "DeepInfra", keyId: "deepinfraKey", testUrl: "https://api.deepinfra.com/v1/openai/models", auth: "bearer" },
    { id: "novita", name: "Novita", keyId: "novitaKey", testUrl: "https://api.novita.ai/v3/openai/models", auth: "bearer" },
    { id: "venice", name: "Venice", keyId: "veniceKey", testUrl: "https://api.venice.ai/api/v1/models", auth: "bearer" },
    { id: "aimlapi", name: "AI/ML API", keyId: "aimlapiKey", testUrl: "https://api.aimlapi.com/v1/models", auth: "bearer" },
    { id: "cloudflare", name: "Cloudflare", keyId: "cloudflareKey", testUrl: null, auth: "bridge" },
  ];

  async function testProviderConnection(provider) {
    const key = ($(provider.keyId)?.value || "").trim();
    if (!key) return { ok: false, error: "No API key entered" };
    // SambaNova and NVIDIA publish their lists to anyone, so a list proves the
    // app can reach them and says nothing about the key; the first chat does.
    const via = HCProviders.bridgeFor(provider.id, key);
    if (via) {
      try {
        const r = await bridgedRequest(via, "models", { key, signal: makeSignal(8000) });
        if (!r.ok) return { ok: false, error: cloudHttpError(provider.id, r.status, await r.text().catch(() => "")) };
        return via === "kimi-code" ? { ok: true, note: "Connected to Kimi Code" } : { ok: true, note: "Reachable — the key is checked by the first chat" };
      } catch (e) {
        return { ok: false, error: e?.message || "Network error" };
      }
    }
    if (provider.auth === "moonshot") {
      try {
        const { baseUrl } = await fetchMoonshotApi("/models", key, () => ({
          method: "GET",
          headers: { Authorization: `Bearer ${key}` },
          signal: makeSignal(8000),
        }));
        return { ok: true, note: `Connected via ${moonshotEndpointLabel(baseUrl)}` };
      } catch (e) {
        return { ok: false, error: e?.message || "Network error" };
      }
    }
    if (!provider.testUrl) return { ok: true, note: "Key present — test on first use" };
    try {
      // A key never goes in the address, which a failed request prints to the console.
      const headers = provider.auth === "bearer" ? { Authorization: `Bearer ${key}` } : provider.auth === "google" ? { "x-goog-api-key": key } : {};
      const r = await fetch(provider.testUrl, { method: "GET", referrerPolicy: "no-referrer", headers, signal: makeSignal(8000) });
      if (r.ok) return { ok: true };
      const txt = await r.text().catch(() => "");
      return { ok: false, error: cloudHttpError(provider.id, r.status, txt) };
    } catch (e) {
      return { ok: false, error: e?.message || "Network error" };
    }
  }

  function renderApisPane() {
    window.HCSettingsModelLists?.render();
    for (const p of API_PROVIDERS) {
      const input = $(p.keyId);
      if (!input) continue;
      let row = input.closest(".api-key-row");
      if (!row) {
        // Wrap input in a row with status dot and test button
        row = document.createElement("div");
        row.className = "api-key-row";
        input.parentNode.insertBefore(row, input);
        row.appendChild(input);
        const actions = document.createElement("div");
        actions.className = "api-key-actions";
        const dot = document.createElement("span");
        dot.className = "api-key-dot";
        dot.title = "Key status";
        const btn = document.createElement("button");
        btn.className = "api-key-test";
        btn.type = "button";
        btn.textContent = "Test";
        btn.addEventListener("click", async () => {
          btn.textContent = "…";
          btn.disabled = true;
          const res = await testProviderConnection(p);
          btn.disabled = false;
          btn.textContent = res.ok ? "OK" : "Fail";
          dot.className = "api-key-dot " + (res.ok ? "ok" : "err");
          if (!res.ok && res.error) showError(new Error(`${p.name}: ${res.error}`));
          setTimeout(() => { btn.textContent = "Test"; }, res.ok ? 1200 : 2500);
        });
        actions.appendChild(dot);
        actions.appendChild(btn);
        row.appendChild(actions);
      }
      // Update dot based on current value
      const dot = row.querySelector(".api-key-dot");
      const hasKey = !!(input.value || "").trim();
      dot.className = "api-key-dot " + (hasKey ? "ok" : "");
    }
  }

  // The Memory pane and the memory map live in src/core/settings/memory-pane.js.
  // The store stays here — the agent layer writes through the same four
  // functions, so the facts keep one source of truth.
  // A function for the same reason as renderLocalPane above: the rail reads
  // this name before this line is reached.
  function renderMemoryPane(...args) { return window.HCSettingsMemory.renderMemoryPane(...args); }
  window.HCSettingsMemory.init({
    DEFAULT_PROJECT_ID, abort, currentProject, downloadBlob, input, state,
    themedAlert, themedConfirm, themedPrompt,
  });

  // Memory depth — declared here so applyMemoryDepth() can assign it before buildOllamaMessages.
  // parseInt with radix 10; guard against NaN (corrupted localStorage → use default 20).
  let HISTORY_LIMIT = (v => (Number.isFinite(v) && v >= 0 ? v : 20))(
    parseInt(localStorage.getItem('hashHistoryLimit') ?? '20', 10)
  );

  // Memory depth — sidebar + settings sliders stay in sync
  const historyDepthEl     = $("historyDepth"),     historyValEl     = $("historyVal");
  const historyDepthSideEl = $("historyDepthSide"), historyValSideEl = $("historyValSide");

  function applyMemoryDepth(val, source) {
    // Clamp: integer 0–40, NaN → 20
    val = Number.isFinite(val) && val >= 0 ? Math.min(40, Math.floor(val)) : 20;
    HISTORY_LIMIT = val;
    const label = val === 0 ? 'Off' : String(val);
    const pct   = (val / 40 * 100).toFixed(1) + '%';
    historyValEl.textContent      = label;
    historyValSideEl.textContent  = label;
    if (source !== 'settings') { historyDepthEl.value = val; }
    historyDepthEl.style.setProperty('--val', pct);       // settings slider uses --val
    if (source !== 'side')     { historyDepthSideEl.value = val; }
    historyDepthSideEl.style.setProperty('--fill', pct);  // sidebar slider uses --fill
    try { localStorage.setItem('hashHistoryLimit', String(val)); } catch {}
    updateContextIndicator();
  }

  // Initialize sliders from the already-parsed HISTORY_LIMIT (no second localStorage read)
  applyMemoryDepth(HISTORY_LIMIT, 'init');

  historyDepthEl.addEventListener("input", () =>
    applyMemoryDepth(parseInt(historyDepthEl.value, 10), 'settings'));

  historyDepthSideEl.addEventListener("input", () =>
    applyMemoryDepth(parseInt(historyDepthSideEl.value, 10), 'side'));

  // The conversation follows a reply only while the reader is at its end (js/follow.js).
  let shownChatId;

  function loadTemplates() {
    try {
      const raw = localStorage.getItem("hashui_templates");
      const parsed = raw ? JSON.parse(raw) : [];
      state.templates = Array.isArray(parsed) ? parsed.filter(t => t && typeof t === "object") : [];
    } catch { state.templates = []; }
    if (!state.templates.length) {
      state.templates = [
        { id: uid(), name: "Translate", body: "Translate this to {{language}}:\n\n{{text}}" },
        { id: uid(), name: "Summarize File", body: "Summarize the attached content for {{audience}}. Focus on {{focus}}." },
      ];
      saveTemplates();
    }
    state.activeTemplateId = state.templates[0]?.id || null;
  }

  function saveTemplates() {
    try { localStorage.setItem("hashui_templates", JSON.stringify(state.templates)); } catch {}
  }

  function templateVars(body) {
    return [...new Set((String(body || "").match(/{{\s*[\w.-]+\s*}}/g) || []).map(v => v.replace(/[{}]/g, "").trim()).filter(Boolean))];
  }

  function activeTemplate() {
    return state.templates.find(t => t.id === state.activeTemplateId) || state.templates[0] || null;
  }

  function renderTemplates() {
    if (!templateListEl) return;
    templateListEl.innerHTML = "";
    state.templates.forEach(t => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "template-item" + (t.id === state.activeTemplateId ? " active" : "");
      const vars = templateVars(t.body);
      b.innerHTML = `<div class="template-title">${escapeHtml(t.name || "Untitled")}</div><div class="template-vars">${vars.length ? vars.map(v => "{{" + escapeHtml(v) + "}}").join(" ") : "no variables"}</div>`;
      b.addEventListener("click", () => {
        state.activeTemplateId = t.id;
        templateNameEl.value = t.name || "";
        templateBodyEl.value = t.body || "";
        renderTemplates();
      });
      templateListEl.appendChild(b);
    });
    const t = activeTemplate();
    if (t && !templateNameEl.value && !templateBodyEl.value) {
      templateNameEl.value = t.name || "";
      templateBodyEl.value = t.body || "";
    }
  }

  function openTemplates() {
    loadTemplates();
    renderTemplates();
    templateOverlay.classList.add("open");
    templateNameEl.focus();
  }

  function closeTemplates() {
    templateOverlay.classList.remove("open");
  }

  async function fillTemplate(t) {
    if (!t) return "";
    let body = t.body || "";
    for (const key of templateVars(body)) {
      const val = await themedPrompt(key, "", "Template");
      if (val === null) return "";
      body = body.replace(new RegExp(`{{\\s*${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*}}`, "g"), val);
    }
    return body;
  }

  function insertAtComposer(text, replace = false) {
    if (!text) return;
    if (replace) input.value = text;
    else input.value = input.value ? `${input.value.trimEnd()}\n\n${text}` : text;
    input.dispatchEvent(new Event("input"));
    input.focus();
  }

  loadTemplates();
  $("templateClose").addEventListener("click", closeTemplates);
  templateOverlay.addEventListener("click", (e) => { if (e.target === templateOverlay) closeTemplates(); });
  $("templateNew").addEventListener("click", () => {
    const t = { id: uid(), name: "New Template", body: "" };
    state.templates.unshift(t);
    state.activeTemplateId = t.id;
    templateNameEl.value = t.name;
    templateBodyEl.value = "";
    saveTemplates();
    renderTemplates();
    templateBodyEl.focus();
  });
  $("templateSave").addEventListener("click", () => {
    let t = activeTemplate();
    if (!t) {
      t = { id: uid(), name: "", body: "" };
      state.templates.unshift(t);
      state.activeTemplateId = t.id;
    }
    t.name = templateNameEl.value.trim() || "Untitled";
    t.body = templateBodyEl.value;
    saveTemplates();
    renderTemplates();
  });
  $("templateDelete").addEventListener("click", () => {
    const t = activeTemplate();
    if (!t) return;
    state.templates = state.templates.filter(x => x.id !== t.id);
    state.activeTemplateId = state.templates[0]?.id || null;
    saveTemplates();
    templateNameEl.value = activeTemplate()?.name || "";
    templateBodyEl.value = activeTemplate()?.body || "";
    renderTemplates();
  });
  $("templateUse").addEventListener("click", async () => {
    const t = activeTemplate();
    const text = await fillTemplate(t);
    if (text) {
      insertAtComposer(text);
      closeTemplates();
    }
  });

  const slashCommands = [
    { name: "/model", desc: "Focus the model picker", run: () => modelEl.focus() },
    { name: "/compare", desc: "Answer with two models side by side", run: () => setCompareMode(!state.compareMode) },
    { name: "/clear", desc: "Start a new chat", run: () => newChat() },
    { name: "/system", desc: "Open system prompt settings", run: () => { openSettings(); systemEl.focus(); } },
    { name: "/export", desc: "Export conversation as Markdown", run: () => exportConversation("markdown") },
    { name: "/json", desc: "Export conversation as JSON", run: () => exportConversation("json") },
    { name: "/pdf", desc: "Export conversation as PDF", run: () => exportConversation("pdf") },
    { name: "/temp", desc: "Set temperature, e.g. /temp 0.3", run: (arg) => { const v = parseFloat(arg); if (Number.isFinite(v)) { tempEl.value = Math.max(0, Math.min(2, v)); tempVal.textContent = tempEl.value; updateRangeFill(); saveSettings(); } else tempEl.focus(); } },
    { name: "/privacy", desc: "Toggle local-only privacy mode", run: () => { privacyLocalEl.checked = !privacyLocalEl.checked; privacyLocalEl.dispatchEvent(new Event("change")); } },
    { name: "/inject", desc: "Toggle knowledge-base context injection", run: () => toggleInjection() },
    { name: "/templates", desc: "Open prompt template library", run: openTemplates },
    { name: "/template", desc: "Use a saved prompt template", run: async () => { const t = activeTemplate(); const text = await fillTemplate(t); if (text) insertAtComposer(text, true); } },
  ];

  function currentSlashQuery() {
    const val = input.value;
    if (!val.startsWith("/")) return null;
    return val.slice(1).trim().toLowerCase();
  }

  function filteredSlashCommands() {
    const q = currentSlashQuery();
    if (q == null) return [];
    const cmdPart = q.split(/\s+/)[0] || "";
    return slashCommands.filter(c => c.name.slice(1).includes(cmdPart)).slice(0, 8);
  }

  function closeSlashPalette() {
    state.slashOpen = false;
    slashPalette.classList.remove("open");
    slashPalette.setAttribute("aria-hidden", "true");
  }

  function renderSlashPalette() {
    const items = filteredSlashCommands();
    if (!items.length) { closeSlashPalette(); return; }
    state.slashOpen = true;
    state.slashIndex = Math.max(0, Math.min(state.slashIndex, items.length - 1));
    slashPalette.innerHTML = items.map((c, i) => `
      <button type="button" class="slash-item${i === state.slashIndex ? " active" : ""}" data-slash="${escapeHtml(c.name)}">
        <span class="slash-name">${escapeHtml(c.name)}</span>
        <span class="slash-desc">${escapeHtml(c.desc)}</span>
      </button>`).join("");
    const rect = input.getBoundingClientRect();
    slashPalette.style.left = `${Math.max(12, rect.left)}px`;
    slashPalette.style.bottom = `${Math.max(12, window.innerHeight - rect.top + 8)}px`;
    slashPalette.classList.add("open");
    slashPalette.setAttribute("aria-hidden", "false");
  }

  function runSlashCommand(commandName = null) {
    const items = filteredSlashCommands();
    const cmd = commandName ? slashCommands.find(c => c.name === commandName) : items[state.slashIndex];
    if (!cmd) return false;
    const raw = input.value.trim();
    const arg = raw.replace(/^\/\S+\s*/, "");
    input.value = "";
    closeSlashPalette();
    Promise.resolve(cmd.run(arg)).catch(err => {
      console.warn("[slash] command failed:", err);
      themedAlert(err?.message || String(err), "Command");
    });
    input.dispatchEvent(new Event("input"));
    return true;
  }

  slashPalette.addEventListener("click", (e) => {
    const b = e.target.closest("[data-slash]");
    if (!b) return;
    runSlashCommand(b.dataset.slash);
  });

  // Textarea auto-grow
  input.addEventListener("input", () => {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 240) + "px";
    if (state.editing && editPreview) {
      const compact = input.value.replace(/\s+/g, " ").trim();
      editPreview.textContent = compact ? compact.slice(0, 180) : "(empty message)";
    }
    updateContextIndicator();
    if (currentSlashQuery() != null) renderSlashPalette();
    else closeSlashPalette();
    warmLocalModel();
  });
  // A local model is loaded while the message is still being written, at the
  // window the message will be sent with, so the answer does not wait for the
  // load (js/local-client.js). Nothing is loaded for a cloud model or an empty box.
  let _warmAt = 0;
  function warmLocalModel() {
    const model = modelEl.value;
    if (!model || model.startsWith("cloud:") || !input.value.trim() || Date.now() - _warmAt < 20000) return;
    _warmAt = Date.now();
    const host = safeHost();
    HCLocalContext.numCtx(host, model, buildOllamaMessages()).then((n) => HCLocal.warm(host, model, n), () => {});
  }
  input.addEventListener("keydown", (e) => {
    if (state.slashOpen) {
      const items = filteredSlashCommands();
      if (e.key === "ArrowDown") { e.preventDefault(); state.slashIndex = (state.slashIndex + 1) % Math.max(1, items.length); renderSlashPalette(); return; }
      if (e.key === "ArrowUp") { e.preventDefault(); state.slashIndex = (state.slashIndex - 1 + Math.max(1, items.length)) % Math.max(1, items.length); renderSlashPalette(); return; }
      if (e.key === "Tab" || e.key === "Enter") { e.preventDefault(); runSlashCommand(); return; }
      if (e.key === "Escape") { e.preventDefault(); closeSlashPalette(); return; }
    }
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
  });
  sendBtn.addEventListener("click", () => state.streaming ? abort() : send());
  const chatHeld = { take: () => { const out = [...state.pendingImages.map((img) => ({ name: img.name, kind: "picture", thumb: img.dataUrl, img })), ...state.pendingFiles.map((file) => ({ name: file.name, kind: file.kind || "file", file }))]; state.pendingImages = []; state.pendingFiles = []; renderPending(); return out; }, give: (list) => { for (const a of list) { if (a.img) state.pendingImages.push(a.img); else if (a.file) state.pendingFiles.push(a.file); } renderPending(); }, count: () => state.pendingImages.length + state.pendingFiles.length };   // what was attached waits with a queued message, and goes with it (js/queue.js)
  const chatQueue = HCQueue.forComposer({ input, before: document.querySelector(".composer-wrap .composer"), send: () => send(), outcome: () => ({ stopped: !!state.abort?.signal?.aborted, failed: !!errorSlot?.childElementCount }), interrupt: () => abort(), attachments: chatHeld });   // sent while a reply is written, a message waits for it (js/queue.js)
  $("newChatBtn")?.addEventListener("click", () => newChat());

  // ── Preview button — show full payload that would be sent to the model ──
  const previewModal = $("previewModal");
  const previewBody  = $("previewBody");
  const previewMeta  = $("previewMeta");
  $("previewClose").addEventListener("click", () => previewModal.classList.remove("open"));
  previewModal.addEventListener("click", (e) => { if (e.target === previewModal) previewModal.classList.remove("open"); });

  let _previewPayload = null; // last built payload — for copy-JSON

  $("previewBtn").addEventListener("click", async () => {
    previewBody.innerHTML = `<div class="preview-loading">Building payload… fetching live context</div>`;
    previewMeta.textContent = "";
    _previewPayload = null;
    previewModal.classList.add("open");

    const text = input.value.trim();
    let toolContext = null;

    // SECURITY: never expose personal knowledge base in preview for cloud/external models
    const _previewIsExternal = modelEl.value.startsWith("cloud:");
    const ragChunks = _previewIsExternal ? [] : await queryRAGMerged(text);
    if (ragChunks.length) toolContext = HCSources.frame(ragChunks.map((c) => ({ title: c.title, text: c.text })));

    // Build messages exactly as send() would: pending input must exist before
    // tool/RAG context is injected so context attaches to the current turn.
    const messages = buildOllamaMessages();
    const pendingContent = currentPendingModelContent();
    if (pendingContent || state.pendingImages.length) {
      const pendingEntry = {
        role: "user",
        content: pendingContent || "Describe what you see in this image.",
        _pending: true,
      };
      if (state.pendingImages.length) pendingEntry.images = state.pendingImages.map(i => i.base64);
      messages.push(pendingEntry);
    }
    if (toolContext) {
      const last = messages[messages.length - 1];
      if (last?.role === "user") last.content = `${toolContext}\n\nMy question: ${last.content}`;
      else messages.splice(messages.length - 1, 0, { role: "system", content: toolContext });
    }

    _previewPayload = messages.map((m, i) => ({ ...m, content: m.role === "system" ? HCPromptPrivacy.withheld(i === 0 ? "instructions" : "sources the app added", m.content) : toolContext && String(m.content || "").startsWith(toolContext) ? `${HCPromptPrivacy.withheld("sources the app added", toolContext)}${m.content.slice(toolContext.length)}` : m.content }));   // shown and copied without the app's own words (js/prompt-privacy.js)

    // ── Stats ──
    const totalChars  = JSON.stringify(messages.map(m => ({ role: m.role, content: m.content }))).length;
    const estTokens   = Math.round(totalChars / 3.8);
    const historyMsgs = messages.filter(m => m.role !== "system" && !m._pending).length;
    const sysMsgs     = messages.filter(m => m.role === "system").length;
    const numCtx      = HCLocalContext.sizeFor(messages).numCtx;

    previewMeta.textContent =
      `${messages.length} msg${messages.length !== 1 ? "s" : ""} · ~${estTokens.toLocaleString()} tokens`;

    // ── Render ──
    let turnCounter = 0;
    const parts = [];

    // Stats bar at top
    parts.push(`<div class="preview-stats">
      <span>Memory: <b>${HISTORY_LIMIT === 0 ? 'Off' : HISTORY_LIMIT + ' turns'}</b></span>
      <span>History: <b>${historyMsgs} msg${historyMsgs !== 1 ? 's' : ''}</b></span>
      <span>System: <b>${sysMsgs}</b></span>
      <span>~Tokens: <b>${estTokens.toLocaleString()}</b></span>
      <span>num_ctx: <b>at least ${numCtx.toLocaleString()}</b></span>
      <span>Model: <b>${cloudModelLabel(modelEl.value) || '—'}</b></span>
    </div>`);

    _previewPayload.forEach((m, i) => {
      const isPending = !!m._pending;
      const hasImg    = m.images?.length;
      const imgNote   = hasImg ? `\n\n[+ ${m.images.length} image(s) attached]` : "";

      // Separator before the pending (current) message
      if (isPending && i > 0) {
        parts.push(`<div class="preview-sep">Sending now</div>`);
      }

      let roleDisplay, turnLabel;
      if (m.role === "system") {
        roleDisplay = i === 0 ? "System Prompt" : "Tool / RAG Context";
        turnLabel   = "";
      } else {
        turnCounter++;
        const which = isPending ? "pending" : `turn ${turnCounter}`;
        roleDisplay = m.role === "user"
          ? (isPending ? "You · Pending" : "You")
          : "AI";
        turnLabel   = which;
      }

      parts.push(`<div class="preview-msg role-${m.role}${isPending ? " preview-pending" : ""}">
        <div class="preview-role-label">
          <span>${roleDisplay}${hasImg ? ` · <svg class="preview-img-mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-label="has an image"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg>` : ""}</span>
          <span class="preview-turn">${turnLabel}</span>
        </div>${escapeHtml(m.content)}${imgNote}</div>`);
    });

    previewBody.innerHTML = parts.join("");
  });

  $("previewCopy").addEventListener("click", () => {
    if (!_previewPayload) return;
    const clean = _previewPayload.map(({ _pending, ...m }) => m);
    const json = JSON.stringify(clean, null, 2);
    const done = () => {
      const btn = $("previewCopy");
      btn.textContent = "Copied!";
      setTimeout(() => { btn.textContent = "Copy JSON"; }, 1800);
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(json).then(done).catch(() => {});
    } else {
      const ta = document.createElement("textarea");
      ta.value = json; document.body.appendChild(ta);
      ta.select(); try { document.execCommand("copy"); done(); } catch {}
      document.body.removeChild(ta);
    }
  });

  $("refresh").addEventListener("click", loadModels);
  $("attachImg").addEventListener("click", () => imgInput.click());
  $("attachFile").addEventListener("click", () => txtInput.click());
  imgInput.addEventListener("change", (e) => handleImages(e.target.files));
  txtInput.addEventListener("change", (e) => handleFiles(e.target.files));

  // Drag-drop + paste
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", (e) => {
    e.preventDefault();
    const files = BUILTIN_BODY_MODE_CLASSES.some((c) => document.body.classList.contains(c)) ? [] : Array.from(e.dataTransfer.files);   // chat's only: another workspace open takes its own (js/drop.js), or none
    const imgs = files.filter(f => f.type.startsWith("image/"));
    const docs = files.filter(f => !f.type.startsWith("image/"));
    if (imgs.length) handleImages(imgs);
    if (docs.length) handleFiles(docs);
  });
  window.addEventListener("paste", (e) => {
    const items = document.body.classList.contains("coder-mode") ? [] : Array.from(e.clipboardData?.items || []);   // HashCoder attaches its own
    const imgs = items.filter(it => it.type.startsWith("image/")).map(it => it.getAsFile()).filter(Boolean);
    if (imgs.length) handleImages(imgs);
  });

  async function handleImages(fileList) {
    for (const f of fileList) {
      const dataUrl = await compressImage(f, 1280, 0.82);
      const base64 = dataUrl.split(",")[1];
      state.pendingImages.push({ name: f.name, dataUrl, base64 });
    }
    renderPending(); imgInput.value = "";
  }

  // Resize + JPEG-compress an image file before sending to the vision model.
  // Full-resolution photos (3–8 MB) cause Ollama to hang; 1280px / 85% is
  // more than enough for OCR and visual Q&A at a fraction of the payload.
  function compressImage(file, maxPx, quality) {
    return new Promise((resolve) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        URL.revokeObjectURL(url);
        let { width: w, height: h } = img;
        if (w > maxPx || h > maxPx) {
          if (w >= h) { h = Math.round(h * maxPx / w); w = maxPx; }
          else        { w = Math.round(w * maxPx / h); h = maxPx; }
        }
        const canvas = document.createElement("canvas");
        canvas.width = w; canvas.height = h;
        canvas.getContext("2d").drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.onerror = () => { URL.revokeObjectURL(url); readAsDataURL(file).then(resolve); };
      img.src = url;
    });
  }
  // File uploads — previously any attached PDF was read via `f.text()` which
  // returned the raw binary stream (the garbled characters the user saw in
  // the chat). Now we route by MIME type:
  //   - PDFs     → pdf.js extracts real text, saved under `f.text`
  //   - text/*   → read as UTF-8 directly
  //   - images   → funneled into the image pipeline instead (ignored here)
  //   - anything else → a friendly "[binary file]" placeholder so the AI
  //                     doesn't choke on gibberish but the user still sees
  //                     the attachment chip.
  // Extraction lives in js/pdf-text.js so the coding agent reads a PDF the
  // same way this does, rather than a second copy drifting from this one.
  async function extractPdfText(file) {
    return window.HCPdfText.extractFromData(await file.arrayBuffer(), file.name);
  }

  function looksTextLike(file) {
    if (file.type.startsWith("text/")) return true;
    if (/\.(txt|md|markdown|csv|tsv|log|json|yml|yaml|xml|html|css|js|ts|jsx|tsx|py|rb|go|rs|java|c|h|cpp|sh|toml|ini|env)$/i.test(file.name)) return true;
    return false;
  }

  function fileCharLabel(chars) {
    const n = Number(chars) || 0;
    if (!n) return "";
    return n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k chars` : `${n} chars`;
  }

  function fileKindIcon(kind) {
    const k = kind || "file";
    if (k === "pdf") {
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H7a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7Z"/><path d="M14 2v5h5"/><path d="M8 15h8"/><path d="M8 18h5"/><path d="M8 11h2"/></svg>`;
    }
    if (k === "binary") {
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg>`;
    }
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H7a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7Z"/><path d="M14 2v5h5"/><path d="M8 13h8"/><path d="M8 17h6"/></svg>`;
  }


  async function handleFiles(fileList) {
    for (const f of fileList) {
      try {
        // Images shouldn't hit this path (the image input handles them), but
        // just in case someone drags one in: shuttle it to handleImages.
        if (f.type.startsWith("image/")) {
          await handleImages([f]);
          continue;
        }
        if (f.type === "application/pdf" || /\.pdf$/i.test(f.name)) {
          try {
            const { text, pages, extracted } = await extractPdfText(f);
            state.pendingFiles.push({
              name: f.name, kind: "pdf", pages,
              chars: text.trim().length,
              extracted,
              text: text.slice(0, 400_000),
            });
            // Feed the whole extracted text into the knowledge base.
            ingestIntoRAG(f.name, text, `file:${f.name}:pdf`);
          } catch (err) {
            console.warn("[pdf] extract failed:", err);
            state.pendingFiles.push({
              name: f.name, kind: "pdf",
              chars: 0,
              extracted: false,
              text: `[PDF attached: ${f.name} — text extraction failed: ${err.message}]`,
            });
          }
          continue;
        }
        if (looksTextLike(f)) {
          const text = await f.text();
          state.pendingFiles.push({
            name: f.name,
            kind: "text",
            chars: text.trim().length,
            extracted: true,
            text: text.slice(0, 200_000),
          });
          ingestIntoRAG(f.name, text, `file:${f.name}:text`);
          continue;
        }
        // Unknown binary — don't send garbage to the model. Leave a note.
        state.pendingFiles.push({
          name: f.name, kind: "binary",
          chars: 0,
          extracted: false,
          text: `[Binary file attached: ${f.name} (${Math.round(f.size / 1024)} KB, type ${f.type || "unknown"}) — contents not sent to the model.]`,
        });
      } catch (err) {
        console.warn("[file] failed:", f.name, err);
      }
    }
    renderPending(); txtInput.value = "";
  }
  const readAsDataURL = (file) => new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = rej;
    r.readAsDataURL(file);
  });

  function renderPending() {
    pending.innerHTML = "";
    state.pendingImages.forEach((img, i) => {
      const chip = document.createElement("div");
      chip.className = "chip";
      chip.innerHTML = `<img src="${img.dataUrl}"/><span>${escapeHtml(img.name)}</span><span class="x" data-i="${i}" data-kind="img">${REMOVE_SVG}</span>`;
      pending.appendChild(chip);
    });
    state.pendingFiles.forEach((f, i) => {
      const chip = document.createElement("div");
      chip.className = "chip file";
      const extra = f.kind === "pdf" && f.pages ? ` · ${f.pages}p` : "";
      const chars = fileCharLabel(f.chars);
      chip.innerHTML = `<span>${fileKindIcon(f.kind)} ${escapeHtml(f.name)}${extra}${chars ? ` · ${chars}` : ""}</span><span class="x" data-i="${i}" data-kind="file">${REMOVE_SVG}</span>`;
      pending.appendChild(chip);
    });
    pending.querySelectorAll(".x").forEach(el => {
      el.addEventListener("click", () => {
        const i = +el.dataset.i;
        if (el.dataset.kind === "img") state.pendingImages.splice(i, 1);
        else state.pendingFiles.splice(i, 1);
        renderPending();
      });
    });
    updateContextIndicator();
  }

  // ========= Cloud Models =========
  // Direct browser→API calls (no proxy, no server).
  // Keys live only in localStorage and are sent exclusively to their
  // respective API endpoints over HTTPS. Nothing is ever forwarded to a
  // third party or stored server-side.

  // The fallback catalogue lives in src/data/cloud-models.js. It is a table
  // that changes whenever a provider adds or retires a model.
  const { CLOUD_FALLBACK } = window.HCCloudModels;

  // What each provider last answered is remembered across launches, so a fresh
  // launch starts from the real list rather than from the catalogue written by
  // hand. That logic lives in its own module so it can be checked.
  const _modelMemory = window.HCCloudModelMemory;

  // Asking each provider for its own list, and keeping the answer for its key,
  // is js/cloud-catalogue.js; decoding each provider's answer, with every
  // model's limits, is js/cloud-model-fetch.js. What they need from here is
  // passed in, so the checks run them against recorded answers.
  const _catalogue = window.HCCloudCatalogue.create({
    fetchers: window.HCCloudModelFetch.create({
      prettify: prettifyModelId,
      isExcluded: isExcludedCloudModel,
      moonshotApi: fetchMoonshotApi,
      sortMoonshotIds: sortMoonshotModelIds,
      kimiCodeKey: isKimiCodeKey,
      bridge: (provider, route, key) => bridgedRequest(provider, route, { key }),
    }),
    memory: _modelMemory,
    fallback: CLOUD_FALLBACK,
    visible: visibleCloudModels,
    // Only outside the desktop app, where there is no app to send them.
    isBlocked: (provider) => !HC.isTauri && !!HCProviders.get(provider)?.bridge,
    limits: window.HCModelLimits,
  });
  const seedModelsFor = (provider) => _catalogue.seed(provider);
  const loadCloudModelsFor = (provider, keyEl, options) => _catalogue.load(provider, keyEl?.value, options);
  // The models a provider offers, less any its provider has said are gone.
  const offeredModels = (models) => visibleCloudModels(models).filter(m => !window.HCModelRoutes.isRetired(m.value));

  const CLOUD_MODELS = [
    { group: "Groq  —  Free · Fast Inference",    keyEl: () => groqKeyEl,       provider: "groq",       models: seedModelsFor("groq") },
    { group: "Google Gemini  —  Free",            keyEl: () => geminiKeyEl,     provider: "gemini",     models: seedModelsFor("gemini") },
    { group: "OpenAI  —  Paid · Frontier",        keyEl: () => openaiKeyEl,     provider: "openai",     models: seedModelsFor("openai") },
    { group: "Anthropic Claude  —  Paid · Strong Reasoning", keyEl: () => anthropicKeyEl, provider: "anthropic", models: seedModelsFor("anthropic") },
    { group: "Moonshot (Kimi)  —  Paid · 256K Context", keyEl: () => moonshotKeyEl, provider: "moonshot", models: seedModelsFor("moonshot") },
    { group: "DeepSeek  —  Paid · Reasoning",     keyEl: () => deepseekKeyEl,   provider: "deepseek",   models: seedModelsFor("deepseek") },
    { group: "Mistral AI  —  Paid · European",    keyEl: () => mistralKeyEl,    provider: "mistral",    models: seedModelsFor("mistral") },
    { group: "Cerebras  —  Free · Ultra-Fast",    keyEl: () => cerebrasKeyEl,   provider: "cerebras",   models: seedModelsFor("cerebras") },
    { group: "SambaNova  —  Free · Mega-Scale",   keyEl: () => sambaKeyEl,      provider: "samba",      models: seedModelsFor("samba") },
    { group: "NVIDIA  —  Many Open Models",       keyEl: () => nvidiaKeyEl,    provider: "nvidia",     models: seedModelsFor("nvidia") },
    { group: "OpenRouter  —  Free Models",        keyEl: () => openRouterKeyEl, provider: "openrouter", models: seedModelsFor("openrouter") },
    // These nine carry no written-in models: each lists its own the moment a
    // key is saved, and js/model-refresh.js keeps that list current from then
    // on. See the note at the foot of src/data/cloud-models.js.
    { group: "xAI (Grok)  —  Paid · Frontier", keyEl: () => xaiKeyEl, provider: "xai", models: seedModelsFor("xai") },
    { group: "Together AI  —  Many Open Models", keyEl: () => togetherKeyEl, provider: "together", models: seedModelsFor("together") },
    { group: "Fireworks AI  —  Fast Open Models", keyEl: () => fireworksKeyEl, provider: "fireworks", models: seedModelsFor("fireworks") },
    { group: "Z.ai (GLM)  —  Strong at Code", keyEl: () => zaiKeyEl, provider: "zai", models: seedModelsFor("zai") },
    { group: "Alibaba Qwen  —  Strong at Code", keyEl: () => qwenKeyEl, provider: "qwen", models: seedModelsFor("qwen") },
    { group: "Hugging Face  —  Free Tier", keyEl: () => huggingfaceKeyEl, provider: "huggingface", models: seedModelsFor("huggingface") },
    { group: "DeepInfra  —  Open Models · Cheap", keyEl: () => deepinfraKeyEl, provider: "deepinfra", models: seedModelsFor("deepinfra") },
    { group: "Novita  —  Open Models", keyEl: () => novitaKeyEl, provider: "novita", models: seedModelsFor("novita") },
    { group: "Venice  —  Private by Default", keyEl: () => veniceKeyEl, provider: "venice", models: seedModelsFor("venice") },
    { group: "AI/ML API  —  Many Labs · One Key", keyEl: () => aimlapiKeyEl, provider: "aimlapi", models: seedModelsFor("aimlapi") },
    { group: "Cloudflare  —  Free · No Card", keyEl: () => cloudflareKeyEl, provider: "cloudflare", models: seedModelsFor("cloudflare") },
  ];

  function seedSavedModelDropdown() {
    const savedModel = SAVED.model || "";
    if (!savedModel || isExcludedCloudModel({ value: savedModel, label: savedModel, shortLabel: savedModel })) {
      modelEl.innerHTML = `<option value="" disabled selected>Loading models…</option>`;
      return;
    }
    modelEl.innerHTML = "";
    const opt = document.createElement("option");
    opt.value = savedModel;
    opt.textContent = cloudModelLabel(savedModel) || savedModel;
    modelEl.appendChild(opt);
    modelEl.value = savedModel;
    populateCloudModels();
  }

  function getAvailableCloudModels() {
    const available = [];
    for (const grp of CLOUD_MODELS) {
      const key = (grp.keyEl().value || "").trim();
      if (!key) continue;
      for (const m of grp.models) {
        if (window.HCModelRoutes.isRetired(m.value)) continue;
        available.push({ ...m, provider: grp.provider, tier: getModelTier(m.value, m.label) });
      }
    }
    return available;
  }

  function trackLocalModel(name) {
    if (name && !String(name).startsWith("cloud:")) trackedLocalModels.add(String(name));
  }

  function untrackLocalModel(name) {
    if (name) trackedLocalModels.delete(String(name));
  }

  function getTrackedLocalModels() {
    const names = Array.from(trackedLocalModels);
    const selected = modelEl.value || "";
    if (selected && !selected.startsWith("cloud:") && !names.includes(selected)) names.push(selected);
    return names;
  }

  async function fetchLoadedLocalModels(host, timeoutMs = 4000) {
    const r = await fetch(`${host}/api/ps`, { cache: "no-store", signal: makeSignal(timeoutMs) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const data = await r.json();
    const loaded = Array.isArray(data.models) ? data.models
                 : Array.isArray(data.processes) ? data.processes
                 : Array.isArray(data) ? data : [];
    const names = loaded.map(m => m.model || m.name).filter(Boolean);
    return { loaded, names };
  }

  async function unloadLocalModels(names, { keepalive = false } = {}) {
    const host = safeHost();
    const uniq = [...new Set((names || []).filter(name => name && !/^(?:cloud|local):/.test(String(name))))];
    for (const modelName of uniq) {
      HCLocalContext.forget(host, modelName);   // loaded again, it is sized afresh
      const payload = JSON.stringify({ model: modelName, keep_alive: 0 });
      if (keepalive) {
        try {
          if (navigator.sendBeacon) {
            navigator.sendBeacon(`${host}/api/generate`, new Blob([payload], { type: "application/json" }));
          } else {
            fetch(`${host}/api/generate`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: payload,
              keepalive: true,
            }).catch(() => {});
          }
        } catch {}
        continue;
      }
      try {
        await fetch(`${host}/api/generate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: payload,
        });
        untrackLocalModel(modelName);
      } catch {}
    }
  }

  function updateCloudModelVisualState() {
    const privacyOn = !!privacyLocalEl.checked;
    const hasCloudModels = !!modelEl.querySelector('optgroup[data-cloud]');
    sideModelWrap.classList.toggle("cloud-dim", privacyOn && hasCloudModels);
    modelEl.dataset.privacyLocal = privacyOn ? "1" : "0";

    modelEl.querySelectorAll('optgroup[data-cloud]').forEach(group => {
      const baseLabel = group.dataset.baseLabel || group.label || "Cloud Models";
      group.label = privacyOn ? `${baseLabel} [dimmed: privacy local-only]` : baseLabel;
      group.style.color = privacyOn ? "rgba(120, 180, 250, 0.46)" : "";
    });

    modelEl.querySelectorAll('option[data-cloud-option="1"]').forEach(opt => {
      if (!opt.dataset.baseLabel) opt.dataset.baseLabel = opt.textContent || opt.value;
      opt.textContent = privacyOn ? `   ${opt.dataset.baseLabel} · privacy locked` : opt.dataset.baseLabel;
      opt.style.color = privacyOn ? "rgba(120, 180, 250, 0.46)" : "";
      opt.disabled = false;
    });
  }

  // Rebuild the cloud optgroups in the model dropdown.
  // Called on page load (inside loadModels) and whenever a key changes.
  // Providers without an API key are hidden entirely (no optgroup shown).
  function populateCloudModels() {
    // Remove stale cloud optgroups first
    modelEl.querySelectorAll("optgroup[data-cloud]").forEach(g => g.remove());
    modelEl.querySelectorAll('option[data-separator="1"]').forEach(o => o.remove());
    const hasAnyCloudKey = CLOUD_MODELS.some(grp => !!(grp.keyEl().value || "").trim());
    if (hasAnyCloudKey) {
      const separator = document.createElement("option");
      separator.disabled = true;
      separator.value = "";
      separator.dataset.separator = "1";
      separator.textContent = "\u2500\u2500 Local models above \u2500\u2500 Cloud models below \u2500\u2500";
      modelEl.appendChild(separator);
    }
    CLOUD_MODELS.forEach(grp => {
      const hasKey = !!(grp.keyEl().value || "").trim();
      // Skip providers without a key, or with nothing that can be used — clean dropdown, no clutter
      const models = offeredModels(grp.models);
      if (!hasKey || !models.length) return;
      const group = document.createElement("optgroup");
      group.dataset.cloud = "1";
      group.dataset.provider = grp.provider;
      group.dataset.baseLabel = grp.group;
      group.dataset.missingKey = "0";
      group.label = grp.group;
      models.forEach(m => {
        const opt = document.createElement("option");
        opt.value = m.value;
        opt.dataset.cloudOption = "1"; if (m.imageGen) opt.dataset.pictures = "1";   // a picture model: only a plain chat can use it
        opt.dataset.baseLabel = m.shortLabel || m.label;
        opt.dataset.missingKey = "0";
        opt.textContent = m.shortLabel || m.label;
        group.appendChild(opt);
      });
      modelEl.appendChild(group);
    });
    updateCloudModelVisualState();
    syncCompareModelOptions();
    renderChatList();   // each chat names its model as this menu now does
    // Cheap on every rebuild: a list that arrived is kept for its key and one
    // that failed waits before it is asked again. This ran once per launch, so
    // a key added or changed later never got its provider's own list.
    refreshCloudModelsFromAPIs();
  }

  // Rebuild one provider's optgroup in-place with live model data, preserving selection.
  function _replaceProviderOptgroup(grp) {
    const sel = modelEl.value;
    const hasKey = !!(grp.keyEl().value || "").trim();
    const existing = modelEl.querySelector(`optgroup[data-cloud][data-provider='${grp.provider}']`);
    // If key was removed, or nothing it lists can be used, remove the optgroup entirely
    if (!hasKey || !offeredModels(grp.models).length) {
      if (existing) existing.remove();
      // Also remove separator if no cloud keys remain
      const hasAnyCloudKey = CLOUD_MODELS.some(g => !!(g.keyEl().value || "").trim());
      if (!hasAnyCloudKey) {
        modelEl.querySelectorAll('option[data-separator="1"]').forEach(o => o.remove());
      }
      if (sel && Array.from(modelEl.options).some(o => o.value === sel)) modelEl.value = sel;
      return;
    }
    // Key present — build/replace optgroup
    const newGrp = document.createElement("optgroup");
    newGrp.dataset.cloud = "1";
    newGrp.dataset.provider = grp.provider;
    newGrp.dataset.baseLabel = grp.group;
    newGrp.dataset.missingKey = "0";
    newGrp.label = grp.group;
    offeredModels(grp.models).forEach(m => {
      const opt = document.createElement("option");
      opt.value = m.value;
      opt.dataset.cloudOption = "1"; if (m.imageGen) opt.dataset.pictures = "1";   // a picture model: only a plain chat can use it
      opt.dataset.baseLabel = m.shortLabel || m.label;
      opt.dataset.missingKey = "0";
      opt.textContent = m.shortLabel || m.label;
      newGrp.appendChild(opt);
    });
    // Ensure separator exists before first cloud group
    const hasAnyCloudKey = CLOUD_MODELS.some(g => !!(g.keyEl().value || "").trim());
    if (hasAnyCloudKey && !modelEl.querySelector('option[data-separator="1"]')) {
      const separator = document.createElement("option");
      separator.disabled = true;
      separator.value = "";
      separator.dataset.separator = "1";
      separator.textContent = "\u2500\u2500 Local models above \u2500\u2500 Cloud models below \u2500\u2500";
      // Insert before first cloud optgroup, or at end if none
      const firstCloud = modelEl.querySelector('optgroup[data-cloud]');
      if (firstCloud) modelEl.insertBefore(separator, firstCloud);
      else modelEl.appendChild(separator);
    }
    if (existing) existing.replaceWith(newGrp);
    else modelEl.appendChild(newGrp);
    if (sel && Array.from(modelEl.options).some(o => o.value === sel)) modelEl.value = sel;
  }

  // Fetch live model list for every provider that has a key (or is keyless like OpenRouter).
  // Safe to call repeatedly — loadCloudModelsFor caches by key and deduplicates inflight fetches.
  async function refreshCloudModelsFromAPIs(options) {
    await Promise.all(CLOUD_MODELS.map(async (grp) => {
      try {
        const live = await loadCloudModelsFor(grp.provider, grp.keyEl(), options);
        if (!Array.isArray(live)) return;
        const before = grp.models.map(m => m.value).join("|");
        const after  = live.map(m => m.value).join("|");
        if (before === after && !(options && options.force)) return;
        grp.models = live;
        _replaceProviderOptgroup(grp);
      } catch (e) {
        console.warn(`[cloud] ${grp.provider} live fetch failed:`, e.message);
      }
    }));
    updateCloudModelVisualState();
    syncCompareModelOptions();
  }

  // Update model lists in Settings: ask every provider again now, and forget
  // the limits learnt from earlier refusals, since an account's budget changes
  // with the account. Returns what each provider said.
  async function refreshModelLists() {
    window.HCModelLimits.forgetLearned();
    await refreshCloudModelsFromAPIs({ force: true });
    return _catalogue.report();
  }

  function syncCompareModelOptions() {
    if (!compareModelEl || !modelEl) return;
    const previous = compareModelEl.value || localStorage.getItem("hashui_compare_model") || "";
    compareModelEl.innerHTML = "";
    Array.from(modelEl.children).forEach(child => {
      compareModelEl.appendChild(child.cloneNode(true));
    });
    Array.from(compareModelEl.querySelectorAll("option")).forEach(opt => {
      if (opt.dataset.separator === "1" || opt.dataset.pictures) opt.remove();   // a picture model cannot be compared
      else if (opt.value === modelEl.value && Array.from(compareModelEl.options).some(o => o.value && o.value !== modelEl.value && !o.disabled)) {
        opt.disabled = true;
      }
    });
    const available = Array.from(compareModelEl.options).find(o => o.value && !o.disabled && o.value !== modelEl.value) ||
      Array.from(compareModelEl.options).find(o => o.value && !o.disabled);
    if (previous && Array.from(compareModelEl.options).some(o => o.value === previous && !o.disabled)) compareModelEl.value = previous;
    else if (available) compareModelEl.value = available.value;
  }

  // Split is a chat option now, so it is restored the way the other chat
  // options are: from what it was last set to, not from which tab is open.
  $("splitToggle")?.addEventListener("click", () => setCompareMode(!state.compareMode));
  // The X on the compare bar was rendered, styled and never wired to anything.
  compareClose?.addEventListener("click", () => setCompareMode(false));

  function setCompareMode(on) {
    state.compareMode = !!on;
    compareBar?.classList.toggle("visible", state.compareMode);
    app.classList.toggle("split-mode", state.compareMode);
    const toggle = $("splitToggle");
    if (toggle) {
      toggle.classList.toggle("on", state.compareMode);
      toggle.setAttribute("aria-pressed", state.compareMode ? "true" : "false");
    }
    try { localStorage.setItem("hashui_compare_mode", state.compareMode ? "1" : "0"); } catch {}
    syncCompareModelOptions();
    input.focus();
  }

  // An OpenAI-shaped stream, as text, read by src/js/stream/sse.js — which stops
  // on a failure carried inside the reply. Usage and thinking are read here.
  async function* parseOpenAISSE(body, onUsage, provider, onThinking) {
    const SSE = window.HCStreamSSE;
    try {
      yield* SSE.openAIStream(body, (evt) => {
        const thinking = SSE.openAIReasoning(evt);
        if (thinking !== null && onThinking) onThinking(thinking);
        if (evt.usage && onUsage) onUsage({ inputTokens: evt.usage.prompt_tokens || 0, outputTokens: evt.usage.completion_tokens || 0 });
      });
    } catch (err) {
      throw err && err.inBody ? HCProviders.bodyFailure(provider, err) : err;
    }
  }

  // Making a picture: the request each provider wants and what it sent back
  // are js/picture-make.js; this sends it with the key and reads the answer.
  // Returns { text, images: ["data:image/png;base64,..."] }.
  async function generateCloudImage(provider, modelId, messages, signal) {
    const keyEl = PROVIDER_KEY_ELEMENTS[provider];
    const key = ((keyEl && keyEl.value) || "").trim();
    if (!key) throw new Error(HCProviders.keyMissing(provider));
    const req = window.HCPictureMake.requestFor(provider, modelId, messages);
    const headers = Object.assign(HCProviders.headersFor(provider, key), provider === "gemini" ? { "x-goog-api-key": key } : {});   // Google's key goes in its own header, never the address
    let body;
    if (req.form) {   // a picture to change goes as a file; the browser writes the form's own type
      delete headers["Content-Type"];
      body = new FormData();
      for (const [name, v] of req.form) typeof v === "string" ? body.append(name, v) : body.append(name, new Blob([Uint8Array.from(atob(v.base64), (c) => c.charCodeAt(0))], { type: v.type }), v.name);   // a file name only beside a file: with a string, a third value is refused
    } else body = JSON.stringify(req.json);
    const res = await fetch(req.url, { method: "POST", referrerPolicy: "no-referrer", headers, body, signal });
    if (!res.ok) throw await httpFailure(provider, res);
    const { text, images } = window.HCPictureMake.answerOf(provider, await res.json());
    if (!images.length) throw new Error(`${cloudModelLabel(`cloud:${provider}:${modelId}`)} sent back no picture. Try saying what to draw another way.`);
    return { text: [text, req.note].filter(Boolean).join("\n\n"), images };
  }

  // A model that never starts is left for another (js/stream/first-sign.js),
  // and a reply that ended with nothing in it is a failure, not an answer.
  async function streamCloudModel(provider, modelId, messages, temperature, onToken, signal, onThinking) {
    const w = window.HCFirstSign.watch(provider, modelId, signal);
    const label = cloudModelLabel(`cloud:${provider}:${modelId}`);
    let started = false, used = null;
    const tell = (t) => { started = true; w.sign(); onToken(t); };
    const once = () => HCModelNow.around(`cloud:${provider}:${modelId}`, () => streamCloudModelOnce(provider, modelId, HCModelNames.withIdentity(messages, `cloud:${provider}:${modelId}`, label), temperature, tell, w.signal, (t) => { w.sign(); onThinking?.(t); }));   // named in the title bar while it answers (js/model-now.js)
    try {
      try {
        used = await once();
      } catch (err) {
        // A refusal that names a limit is learnt and the request sent once more,
        // sized by it — before any of the answer has arrived (js/model-limits.js).
        if (w.stalled() || started || !window.HCModelLimits.learn(`cloud:${provider}:${modelId}`, err, window.HCModelLimits.estimateTokens([messages]), 1500).retry) throw err;
        used = await once();
      }
      if (!started) throw Object.assign(new Error(`${label} answered with nothing`), { empty: true });
      return used;
    } catch (err) {
      throw w.stalled() ? w.stallError(label) : err;
    } finally {
      w.release();
    }
  }

  // One streaming chat request, routed to its provider. Keys are read at call time, never cached.
  async function streamCloudModelOnce(provider, modelId, messages, temperature, onToken, signal, onThinking) {
    const temp = typeof temperature === "number" ? temperature : 0.7;
    // Text-only fallback (for providers that don't support vision)
    const textMessages = messages.map(m => ({ role: m.role, content: m.content || "" }));
    const hasImages = messages.some(m => m.images?.length);
    // Real token usage for this response, captured from each provider's final
    // stream chunk and logged once at the end for the HashMeter ecosystem.
    let captured = null;
    const onUsage = (u) => { captured = u; };

    if (provider === "gemini") {
      const key = (geminiKeyEl.value || "").trim();
      if (!key) throw new Error("Google AI Studio key missing.\nAdd it in Settings → Cloud Models — free at aistudio.google.com");
      const systemMsg = HCAgentShape.systemOf(messages);
      // Build Gemini parts — supports both text and inlineData images, for a model that sees them
      const sees = HCProviders.readsImages("gemini", modelId), seen = (m) => (m.images?.length && !sees ? HCAgentShape.pictureNote(m, cloudModelLabel(`cloud:gemini:${modelId}`)) : m.content);
      const geminiContents = messages
        .filter(m => m.role !== "system")
        .map(m => {
          const parts = [];
          if (seen(m)) parts.push({ text: seen(m) });
          if (sees && m.images?.length) m.images.forEach(b64 => parts.push({ inlineData: { mimeType: HCAgentShape.imageMimeFromBase64(b64), data: b64 } }));
          return { role: m.role === "assistant" ? "model" : "user", parts: parts.length ? parts : [{ text: "" }] };
        });
      const body = fitRequest("gemini", "gemini", modelId, {
        contents: geminiContents,
        generationConfig: { temperature: temp },
        ...(systemMsg ? { systemInstruction: { parts: [{ text: systemMsg.content }] } } : {}),
      });
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${modelId}:streamGenerateContent?alt=sse`,
        { method: "POST", referrerPolicy: "no-referrer", headers: { "Content-Type": "application/json", "x-goog-api-key": key }, body: JSON.stringify(body), signal }
      );
      if (!res.ok) throw await httpFailure("gemini", res);
      for await (const line of window.HCStreamSSE.sseLines(res.body)) {
        const evt = window.HCStreamSSE.eventFromLine(line);
        if (!evt) continue;
        if (evt.usageMetadata) captured = { inputTokens: evt.usageMetadata.promptTokenCount || captured?.inputTokens || 0, outputTokens: evt.usageMetadata.candidatesTokenCount || captured?.outputTokens || 0 };
        // Gemini can split one reply across several parts in a single event.
        for (const text of window.HCStreamSSE.geminiTexts(evt)) onToken(text);
      }

    } else if (provider === "anthropic") {
      const key = (anthropicKeyEl.value || "").trim();
      if (!key) throw new Error("Anthropic API key missing.\nAdd it in Settings → APIs");
      const systemMsg = HCAgentShape.systemOf(messages);
      const anthropicMessages = messages
        .filter(m => m.role !== "system")
        .map(m => {
          const content = [];
          if (m.content) content.push({ type: "text", text: m.content });
          if (m.images?.length) m.images.forEach(b64 => content.push({ type: "image", source: { type: "base64", media_type: HCAgentShape.imageMimeFromBase64(b64), data: b64 } }));
          return { role: m.role, content: content.length ? content : [{ type: "text", text: "" }] };
        });
      const body = {
        model: modelId,
        messages: anthropicMessages,
        stream: true,
        ...(systemMsg ? { system: systemMsg.content } : {}),
      };
      if (typeof temperature === "number") body.temperature = temperature;
      fitRequest("anthropic", "anthropic", modelId, body);
      const { url: epUrl, headers: epHeaders } = HCProviders.requestFor("anthropic", key);
      const res = await fetch(epUrl, {
        method: "POST", referrerPolicy: "no-referrer",
        headers: epHeaders,
        body: JSON.stringify(body),
        signal,
      });
      if (!res.ok) throw await httpFailure("anthropic", res);
      // Anthropic SSE format is similar to OpenAI but uses event: content_block_delta
      for await (const line of window.HCStreamSSE.sseLines(res.body)) {
        const evt = window.HCStreamSSE.eventFromLine(line);
        if (!evt) continue;
        if (evt.type === "message_start" && evt.message?.usage)
          captured = { inputTokens: evt.message.usage.input_tokens || 0, outputTokens: (captured && captured.outputTokens) || 0 };
        if (evt.type === "message_delta" && evt.usage && evt.usage.output_tokens != null)
          captured = { inputTokens: (captured && captured.inputTokens) || 0, outputTokens: evt.usage.output_tokens || 0 };
        const text = window.HCStreamSSE.anthropicText(evt);
        if (text !== null) onToken(text);
      }

    } else if (provider === "moonshot" && !isKimiCodeKey(moonshotKeyEl.value || "")) {
      // A platform key: two hosts for two account systems, tried in turn.
      const key = (moonshotKeyEl.value || "").trim();
      if (!key) throw new Error(HCProviders.keyMissing("moonshot"));
      const { res } = await fetchMoonshotApi("/chat/completions", key, () => ({
        method: "POST", referrerPolicy: "no-referrer",
        headers: HCProviders.headersFor("moonshot", key),
        body: JSON.stringify(fitRequest("openai", "moonshot", modelId, { model: modelId, messages: hasImages ? HCAgentShape.withPictures(messages, textMessages, HCProviders.readsImages("moonshot", modelId), cloudModelLabel(`cloud:moonshot:${modelId}`)) : textMessages, temperature: temp, stream: true, stream_options: { include_usage: true } })),
        signal,
      }));
      for await (const delta of parseOpenAISSE(res.body, onUsage, "moonshot", onThinking)) onToken(delta);

    } else if (PROVIDER_KEY_ELEMENTS[provider]) {
      // Everyone else speaks the OpenAI shape, from the page or through the app.
      const key = (PROVIDER_KEY_ELEMENTS[provider].value || "").trim();
      if (!key) throw new Error(HCProviders.keyMissing(provider));
      const msgs = hasImages ? HCAgentShape.withPictures(messages, textMessages, HCProviders.readsImages(provider, modelId), cloudModelLabel(`cloud:${provider}:${modelId}`)) : textMessages;
      const res = await providerPost(provider, key, fitRequest("openai", provider, modelId, { model: modelId, messages: msgs, temperature: temp, stream: true, stream_options: { include_usage: true } }), signal);
      if (!res.ok) throw await httpFailure(provider, res);
      for await (const delta of parseOpenAISSE(res.body, onUsage, provider, onThinking)) onToken(delta);

    } else {
      throw new Error(`Unknown cloud provider: ${provider}`);
    }

    // Record the real token usage for this response (measured-only — skipped
    // when the provider reported none). Best-effort; never blocks the chat.
    if (captured) recordUsage(modelId, captured.inputTokens, captured.outputTokens);
    return captured;   // the counts the provider measured, for the reply's own footer
  }


  // Token usage — one recorder for every path that finishes a model turn.
  //
  // Measured only. When a provider reports no counts we write nothing rather
  // than estimating — a missing line is honest, an invented one is not. The
  // record's shape, cached tokens included, is js/providers.js usageRecord.
  function recordUsage(model, input, output, cacheRead, cacheWrite) {
    const record = HCProviders.usageRecord(model, { input, output, cacheRead, cacheWrite }, new Date().toISOString());
    if (record) HC.usageLog.append(record);
  }

  /** Pull counts out of whatever shape this provider answered with. */

  let loadModelsSeq = 0;
  async function loadModels() {
    const seq = ++loadModelsSeq;
    clearError();
    // "Off" — user picked the "Off" preset (empty URL). Skip the ping entirely.
    if (!(hostEl.value || "").trim()) {
      setStatus("warn", "Local Ollama: Off");
      modelEl.innerHTML = `<option value="">— local Ollama disabled —</option>`;
      populateCloudModels();
      return;
    }
    setStatus("warn", "Connecting…");
    try {
      const r = await fetch(`${safeHost()}/api/tags`, { cache: "no-store", signal: makeSignal(5000) });
      if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status });
      const data = await r.json();
      if (seq !== loadModelsSeq) return;
      const models = (data.models || []).map(ollamaModelName).filter(Boolean);
      const current = modelEl.value;
      modelEl.innerHTML = "";
      if (models.length === 0) {
        modelEl.innerHTML = `<option value="">No models — run: ollama pull llama3.2</option>`;
        setStatus("warn", "Connected · no models installed");
      } else {
        models.forEach(m => {
          const opt = document.createElement("option");
          opt.value = m; opt.textContent = m;
          modelEl.appendChild(opt);
        });
        setStatus("ok", `Connected · ${models.length} model${models.length === 1 ? "" : "s"}`);
      }
      // Add cloud model optgroups below local models
      populateCloudModels();
      markSearchOnly(safeHost(), models);
      const canSelectModel = (value) =>
        !!value && Array.from(modelEl.options).some(opt => opt.value === value && !opt.disabled);
      const pick = canSelectModel(current) ? current :
                   canSelectModel(SAVED.model) ? SAVED.model :
                   (models[0] || "");
      if (pick) modelEl.value = pick;

      saveSettings();
      addLocalAppModels(seq);
    } catch (err) {
      if (seq !== loadModelsSeq) return;
      addLocalAppModels(seq);
      // Local host offline, or running and refusing this app's page (js/local-client.js; a refusal arrives with no status, so a silent one is probed) — show cloud models so the user can still chat
      const refused = window.HCLocal.refusedHint(err?.status ?? (err?.name !== "AbortError" && await window.HCLocal.probe(`${safeHost()}/api/tags`) ? 403 : 0), location.origin), down = refused ? "Local host refused this app" : "Local host offline";
      if (refused) showError(new Error(refused), "The local model app refused HashCortx");
      modelEl.innerHTML = `<option value="" disabled>(${down})</option>`;
      populateCloudModels();
      // Restore a saved cloud model selection if any
      const savedModel = SAVED.model || "";
      if (savedModel.startsWith("cloud:")) {
        modelEl.value = savedModel;
      } else {
      }
      const hasCloud = CLOUD_MODELS.some(g => (g.keyEl().value || "").trim());
      setStatus(hasCloud ? "warn" : "err", hasCloud ? `${down} · cloud ready` : down);
    }
  }

  // Models on other local model apps on this computer, offered beside Ollama's
  // and before the cloud models (js/local-apps.js). The ports asked are the
  // usual ones and any named in Settings.
  async function addLocalAppModels(seq) {
    const servers = await HCLocalApps.discover(String($("localAppPorts")?.value || "").split(/[\s,]+/));
    if (seq !== loadModelsSeq) return;
    modelEl.querySelectorAll("optgroup[data-local-apps]").forEach((g) => g.remove());
    if ($("localAppsFound")) $("localAppsFound").textContent = HCLocalApps.foundText(servers);
    const group = HCLocalApps.menuGroup(servers);
    if (group) modelEl.insertBefore(group, modelEl.querySelector('option[data-separator="1"], optgroup[data-cloud]'));
    if (group && !modelEl.value && Array.from(group.children).some((o) => o.value === SAVED.model)) modelEl.value = SAVED.model;
  }

  // A model only for search cannot hold a conversation, so it is listed but not
  // offered, in the chat or in any mode (js/local-context.js).
  async function markSearchOnly(host, models) {
    const infos = await Promise.all(models.map((m) => HCLocalContext.infoOf(host, m)));
    models.forEach((m, i) => {
      const opt = HCLocalContext.embedsOnly(infos[i]) && Array.from(modelEl.options).find((o) => o.value === m);
      if (opt) { opt.disabled = true; opt.textContent = `${m} (for search only)`; }
    });
    const next = modelEl.selectedOptions[0]?.disabled && Array.from(modelEl.options).find((o) => o.value && !o.disabled);
    if (next) { modelEl.value = next.value; modelEl.dispatchEvent(new Event("change", { bubbles: true })); saveSettings(); }
  }

  function setStatus(kind, text) {
    statusDot.className = "dot " + (kind === "ok" ? "ok" : kind === "err" ? "err" : "warn");
    statusText.textContent = text;
    // The sidebar is narrow and some of these run long ("Local host offline ·
    // cloud ready"). It now ellipses rather than clipping mid-word, but an
    // ellipsis still hides information — the title puts it back on hover.
    statusText.title = text;
  }

  function showError(err, title = "Request failed") {
    const msg = err?.message || String(err || "Unknown error");
    errorSlot.innerHTML = `<div class="error-banner"><b>${escapeHtml(title)}</b><span>${escapeHtml(msg)}</span><button type="button" class="error-close" aria-label="Dismiss the message: ${escapeHtml(title)}" title="Close">${REMOVE_SVG}</button></div>`;
  }
  function clearError() { errorSlot.innerHTML = ""; }
  errorSlot?.addEventListener("click", (e) => {
    if (e.target.closest(".error-close")) clearError();
  });

  // ========= Rendering =========
  // The prompt library lives in src/data/prompts.js. It is prose, and the only
  // two names the rest of this file needs from it are these.
  const { PRESET_PROMPTS, FORGE_ARCHITECT_PROMPT } = window.HCPrompts;

  // Shared preset handler — runs whether the chip was clicked on the
  // empty-state splash or on the composer-level chip row mid-conversation.
  async function applyPreset(preset, chipEl) {
    input.value = PRESET_PROMPTS[preset] || (chipEl && chipEl.dataset.q) || "";
    input.focus();
    input.dispatchEvent(new Event("input"));
    // The prompt says the question is going to two models, so switch Split on
    // rather than leaving the user to discover the button that makes it true.
    if (preset === "secondOpinion" && !state.compareMode) setCompareMode(true);
    // "Look it up" and "Work it out" promise a search and a Python run; tools run
    // only for an agent, and with none selected (the default) the model answered
    // "not found". Pick the agent that has the tool when the one in use lacks it.
    const needs = { grounded: ["web_search", "builtin_researcher", "Researcher"], compute: ["code_interpreter", "builtin_hash_ai", "HashCortx"] }[preset];
    if (needs && !(getActiveAgent()?.tools || []).includes(needs[0])) {
      state.presetAgent = { on: needs[1], before: state.activeAgentId }; setActiveAgent(needs[1]);   // for this chat only: newChat
      setStatus("ok", `${needs[2]} agent on, so the answer can ${preset === "grounded" ? "search the web" : "run Python"}`);
    }
    // Notes are read only on the plain-chat path, only when context is on, and
    // never for a cloud model. Say which of those stands in the way rather than
    // let the model answer that the notes do not cover it.
    if (preset === "knowledge") {
      if (getActiveAgent()) setActiveAgent(null);
      if (!injectionEnabled) { injectionEnabled = true; applyInjectionState(); }
      if (modelEl.value.startsWith("cloud:")) setStatus("warn", "Your notes are never sent to a cloud model. Pick a local model to answer from them.");
    }
    // Free RAM chip also unloads every currently-loaded model on the local host.
    if (preset === "freeRam") {
      const host = safeHost();
      setStatus("warn", "Freeing RAM on the local host…");
      try {
        const snap = await fetchLoadedLocalModels(host, 5000);
        const names = snap.names;
        await unloadLocalModels(names);
        setStatus("ok", names.length
          ? `RAM freed · unloaded ${names.length} model${names.length === 1 ? "" : "s"} · speed mode prompt ready`
          : `No models were loaded · speed mode prompt ready`);
      } catch (err) {
        console.error("[freeRam] failed:", err);
        setStatus("warn", "Could not reach the local host — speed prompt loaded anyway");
      }
    }
  }

  // Wire the persistent composer-level chip row once, on startup. The chips
  // inside .empty get re-wired each time render() redraws the empty state.
  const composerChips = $("composerChips");
  if (composerChips) {
    composerChips.addEventListener("click", (e) => {
      const b = e.target.closest("button[data-preset]");
      if (!b) return;
      applyPreset(b.dataset.preset, b);
    });
  }

  function render() {
    const readingAt = msgs.scrollTop;   // where the reader is, kept when the same chat is drawn again
    msgs.innerHTML = "";
    // Toggle the .has-chat class so the composer chips row only appears once
    // the conversation has actually started — keeps the empty splash clean.
    document.getElementById("app").classList.toggle("has-chat", state.messages.length > 0);
    if (state.messages.length === 0) {
      msgs.innerHTML = `
        <div class="empty">
          <div class="empty-inner">
            <div class="crest-wrap">
              <img src="/assets/logo-full.png" class="crest-logo-img" draggable="false" alt="HashCortx"/>
            </div>
            <p>Massive UI . Isolated Intelligence . Agentic<span class="drone-inline"><svg viewBox="0 0 200 120" width="40" height="24" overflow="visible" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="dg-s" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="#f5d77a"/><stop offset="0.5" stop-color="#c9a96e"/><stop offset="1" stop-color="#8a6a10"/></linearGradient><radialGradient id="dr-s" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="rgba(201,169,110,0.40)"/><stop offset="1" stop-color="rgba(201,169,110,0)"/></radialGradient></defs><line x1="40" y1="40" x2="160" y2="80" stroke="url(#dg-s)" stroke-width="3" stroke-linecap="round"/><line x1="160" y1="40" x2="40" y2="80" stroke="url(#dg-s)" stroke-width="3" stroke-linecap="round"/><circle cx="40" cy="40" r="20" fill="url(#dr-s)"/><circle cx="160" cy="40" r="20" fill="url(#dr-s)"/><circle cx="40" cy="80" r="20" fill="url(#dr-s)"/><circle cx="160" cy="80" r="20" fill="url(#dr-s)"/><g><ellipse cx="40" cy="40" rx="15" ry="2" fill="url(#dg-s)" opacity="0.9"/><ellipse cx="40" cy="40" rx="2" ry="15" fill="url(#dg-s)" opacity="0.9"/><animateTransform attributeName="transform" type="rotate" from="0 40 40" to="360 40 40" dur="0.78s" repeatCount="indefinite"/></g><g><ellipse cx="160" cy="40" rx="15" ry="2" fill="url(#dg-s)" opacity="0.9"/><ellipse cx="160" cy="40" rx="2" ry="15" fill="url(#dg-s)" opacity="0.9"/><animateTransform attributeName="transform" type="rotate" from="0 160 40" to="-360 160 40" dur="0.70s" repeatCount="indefinite"/></g><g><ellipse cx="40" cy="80" rx="15" ry="2" fill="url(#dg-s)" opacity="0.9"/><ellipse cx="40" cy="80" rx="2" ry="15" fill="url(#dg-s)" opacity="0.9"/><animateTransform attributeName="transform" type="rotate" from="0 40 80" to="-360 40 80" dur="0.84s" repeatCount="indefinite"/></g><g><ellipse cx="160" cy="80" rx="15" ry="2" fill="url(#dg-s)" opacity="0.9"/><ellipse cx="160" cy="80" rx="2" ry="15" fill="url(#dg-s)" opacity="0.9"/><animateTransform attributeName="transform" type="rotate" from="0 160 80" to="360 160 80" dur="0.74s" repeatCount="indefinite"/></g><rect x="72" y="46" width="56" height="28" rx="8" fill="rgba(8,10,18,0.95)" stroke="url(#dg-s)" stroke-width="1.5"/><rect x="78" y="52" width="14" height="9" rx="2" fill="url(#dg-s)" opacity="0.8"/><circle cx="118" cy="60" r="2.5" fill="#f5d77a"/><line x1="80" y1="74" x2="75" y2="94" stroke="url(#dg-s)" stroke-width="1.5" stroke-linecap="round"/><line x1="120" y1="74" x2="125" y2="94" stroke="url(#dg-s)" stroke-width="1.5" stroke-linecap="round"/><line x1="75" y1="94" x2="125" y2="94" stroke="url(#dg-s)" stroke-width="1.6" stroke-linecap="round"/><circle cx="100" cy="60" r="1.6" fill="#f5d77a"><animate attributeName="opacity" values="0.2;1;0.2" dur="1.6s" begin="0.3s" repeatCount="indefinite"/></circle></svg></span></p>
            <div class="chips">
              <button data-preset="explainAny" title="Paste anything — code, an error, a contract, a log — and get it in plain language">Explain this</button>
              <button data-preset="grounded" title="Search the web first, then answer with the source behind every claim">Look it up</button>
              <button data-preset="knowledge" title="Answer from your knowledge base only, quoting the passages it used">Use my notes</button>
              <button data-preset="compute" title="Do the maths in Python and show the code, the steps and the result">Work it out</button>
              <button data-preset="secondOpinion" title="Turn on Split and put the same question to two models side by side">Ask two models</button>
              <button data-preset="freeRam" title="Unloads all models on the local host to free RAM and preps a speed-mode prompt"><svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true" style="vertical-align:-1px"><polyline points="10,2 6,8.5 9.5,8.5 6,14"/></svg> Free RAM · Speed mode</button>
            </div>
          </div>
        </div>`;
      msgs.querySelectorAll(".chips button").forEach(b =>
        b.addEventListener("click", () => applyPreset(b.dataset.preset, b))
      );
      updateContextIndicator();
      return;
    }
    state.messages.forEach((m, idx) => msgs.appendChild(renderMessage(m, idx)));
    // Another chat opens at its end; the same chat drawn again stays where the reader is.
    if (shownChatId !== state.currentChatId) { shownChatId = state.currentChatId; HCFollow.toEnd(msgs); }
    else { HCFollow.keep(msgs); if (!HCFollow.following(msgs)) msgs.scrollTop = readingAt; }
    updateContextIndicator();
    requestAnimationFrame(() => window.HCDiagrams?.draw(msgs));
  }

  function buildReplyWrappedContent(baseText, replyMeta) {
    if (!replyMeta || !state.messages[replyMeta.idx]) return baseText;
    const src = state.messages[replyMeta.idx];
    const quoted = (src.content || "").split("\n").map(l => "> " + l).join("\n");
    const whose = src.role === "assistant" ? "the assistant's earlier reply" : "my earlier message";
    return `Replying to ${whose}:\n${quoted}\n\n${baseText}`;
  }

  function cloneMessage(msg) {
    return {
      ...msg,
      images: msg.images ? msg.images.slice() : undefined,
      attachments: msg.attachments ? msg.attachments.map(a => typeof a === "object" ? { ...a } : a) : undefined,
      _imgBase64: msg._imgBase64 ? msg._imgBase64.slice() : undefined,
      replyTo: msg.replyTo ? { ...msg.replyTo } : undefined,
    };
  }

  function renderMessage(m, idx) {
    const wrap = document.createElement("div");
    wrap.className = `msg ${m.role}`;
    wrap.dataset.idx = idx;
    // No avatar. A disc beside every line was a column of decoration down the
    // whole conversation. The reply is named instead, once, above it; what you
    // typed needs no label at all, because it is the thing with the tint.
    const av = document.createElement("div");
    av.className = "msg-who";
    av.textContent = m.role === "user" ? "" : "HashCortX";
    const bubble = document.createElement("div");
    bubble.className = "bubble";
    if (m.compare) {
      wrap.classList.add("compare-msg");
      const paneHtml = (side) => {
        const branch = m.compare[side] || {};
        const status = branch.error ? "error" : branch.done ? "done" : "streaming";
        const body = branch.done || branch.error
          ? formatContent(branch.error ? branch.error : (branch.content || ""))
          : `<div class="typing"><span></span><span></span><span></span></div><pre style="white-space:pre-wrap;margin-top:10px">${escapeHtml(branch.content || "")}</pre>`;
        return `<div class="compare-pane" data-compare-side="${side}">
          <div class="compare-head"><span class="compare-model">${escapeHtml(cloudModelLabel(branch.model) || branch.model || side)}</span><span class="compare-status">${escapeHtml(status)}</span></div>
          <div class="compare-body">${body}</div>
        </div>`;
      };
      bubble.innerHTML = `<div class="compare-grid">${paneHtml("left")}${paneHtml("right")}</div>`;
      wrap.appendChild(av); wrap.appendChild(bubble);
      if (!(idx === state.messages.length - 1 && state.streaming)) {
        const foot = document.createElement("div");
        foot.className = "msg-foot";
        foot.innerHTML = `
          <button class="msg-action" data-action="copy-msg" title="Copy both comparison replies">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>
            Copy
          </button>`;
        wrap.appendChild(foot);
      }
      return wrap;
    }
    // If this user message was a reply to an earlier one, show a compact
    // quote badge at the top of the bubble (clickable → scrolls to source).
    let displayContent = m.content || "";
    if (m.role === "user" && m.replyTo) {
      const srcRole = m.replyTo.role === "assistant" ? "AI" : "You";
      const srcPreview = m.replyTo.preview || "(empty message)";
      const quote = document.createElement("div");
      quote.className = "reply-quote";
      quote.dataset.target = String(m.replyTo.idx);
      quote.innerHTML = `
        <span class="reply-quote-role">↳ ${srcRole}</span>
        <span class="reply-quote-text">${escapeHtml(srcPreview)}</span>`;
      bubble.appendChild(quote);
      // Strip the auto-generated quoted block from the displayed content so
      // the user's actual message shows clean. We built it as:
      // "Replying to ... :\n> quoted...\n\n<real text>"
      displayContent = stripReplyPrelude(displayContent);
    }
    const isStreamingPlaceholder = m.role === "assistant" && idx === state.messages.length - 1 && state.streaming;
    if (displayContent || !isStreamingPlaceholder) {
      // Cached so formatContent never runs twice for the same text. Keyed on
      // the message object, which dies with it — AND on the text that was
      // formatted, which is the part that was missing.
      //
      // A message is mutated as it streams (`assistant.content += delta`), so
      // the key stayed identical while the value went stale. An entry made
      // while a reply was still arriving pinned that partial text for ever:
      // the reply looked complete, because the live bubble is written
      // separately token by token, and then collapsed to its first few words
      // the moment anything re-rendered it — which is what the next turn does.
      let html;
      if (!isStreamingPlaceholder) {
        const cached = _htmlCache.get(m);
        if (cached && cached.source === displayContent) {
          html = cached.html;
        } else {
          html = formatContent(displayContent);
          _htmlCache.set(m, { source: displayContent, html });
        }
      } else {
        html = formatContent(displayContent); // streaming — content still changing
      }
      // The rendered markdown gets its own wrapper so the raw source can take
      // its place in situ. Reading what was actually said used to mean opening
      // a separate window and losing your place in the conversation.
      const thought = m.role === "assistant" && !isStreamingPlaceholder && HCThought.element(m.thinking, m.thoughtMs);   // js/chat/thought.js
      if (thought) bubble.appendChild(thought);
      const body = document.createElement("div");
      body.className = "msg-body";
      body.innerHTML = html;
      bubble.appendChild(body); if (m.view) window.HCChatView?.chips(body, m.view);
      if (displayContent && !isStreamingPlaceholder) {
        const raw = document.createElement("pre");
        raw.className = "msg-raw";
        raw.hidden = true;
        raw.textContent = displayContent;
        bubble.appendChild(raw);
      }
    } else {
      bubble.insertAdjacentHTML("beforeend", `<div class="typing"><span></span><span></span><span></span></div>`);
    }
    if (m.images?.length) {
      m.images.forEach((dataUrl, imgIdx) => {
        const isGenerated = m.role === "assistant"; // user images are inputs; assistant images are generated
        if (isGenerated) {
          const wrap = document.createElement("div");
          wrap.className = "gen-img-wrap";
          const img = document.createElement("img");
          img.src = dataUrl;
          img.alt = "Generated image";
          // Download button
          const dlBtn = document.createElement("button");
          dlBtn.className = "gen-img-dl";
          dlBtn.title = "Download image";
          dlBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg> Save`;
          dlBtn.addEventListener("click", async () => {
            const res = await fetch(dataUrl);
            await downloadBlob(`hash-image-${Date.now()}.png`, await res.blob());
          });
          // Copy button
          const cpBtn = document.createElement("button");
          cpBtn.className = "gen-img-copy";
          cpBtn.title = "Copy image to clipboard";
          cpBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg> Copy`;
          cpBtn.addEventListener("click", async () => {
            try {
              const res2 = await fetch(dataUrl);
              const blob = await res2.blob();
              await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
              const prev = cpBtn.innerHTML;
              cpBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg> Copied`;
              setTimeout(() => { cpBtn.innerHTML = prev; }, 1600);
            } catch { cpBtn.textContent = "n/a"; }
          });
          wrap.appendChild(img);
          wrap.appendChild(cpBtn);
          wrap.appendChild(dlBtn);
          bubble.appendChild(wrap);
        } else {
          const img = document.createElement("img");
          img.src = dataUrl; bubble.appendChild(img);
        }
      });
    }
    const ran = m.role === "assistant" && HCRanCode.element(m.ranCode);   // js/chat/ran-code.js
    if (ran) bubble.appendChild(ran);
    if (m.attachments?.length) {
      const at = document.createElement("div");
      at.className = "attachments";
      m.attachments.forEach(a => {
        const s = document.createElement("span");
        s.className = "attachment";
        // `a` is either a plain filename (legacy saved chats) or a rich
        // object { name, kind, pages }. Handle both so old chats still open.
        const name = typeof a === "string" ? a : a.name;
        const kind = typeof a === "string" ? "file" : (a.kind || "file");
        const pages = typeof a === "object" ? a.pages : undefined;
        const chars = typeof a === "object" ? fileCharLabel(a.chars) : "";
        const extra = [pages ? `${pages}p` : "", chars].filter(Boolean).join(" · ");
        s.innerHTML = `${fileKindIcon(kind)} <span>${escapeHtml(name)}${extra ? ` · ${escapeHtml(extra)}` : ""}</span>`;
        at.appendChild(s);
      });
      bubble.appendChild(at);
    }
    // One footer line per message, below the bubble rather than inside it.
    //
    // The duration chip and the action pill both used to be absolutely
    // positioned over the bubble, which meant the bubble had to reserve room
    // for them: 42px of padding at the top and 58px at the bottom, on every
    // finished reply, whether or not you ever used them. That padding is what
    // made short messages read as enormous boxes. In flow and outside the
    // bubble, the same controls cost one compact row.
    let pendingFoot = null;
    const settled = m.content && !(idx === state.messages.length - 1 && state.streaming);
    if (settled && (m.role === "assistant" || m.role === "user")) {
      const foot = document.createElement("div");
      foot.className = "msg-foot";
      const pinned = (state.replyTo && state.replyTo.idx === idx) ||
                     (state.editing && state.editing.idx === idx);
      if (pinned) foot.classList.add("pinned");

      const parts = [];
      if (HCVersions.of(m)) parts.push(HCVersions.switchHtml(m));   // "‹ 2/3 ›": the versions of an edited message or a regenerated answer (js/chat/versions.js)
      if (m.role === "assistant") {
        const label = m.durationMs ? formatDuration(m.durationMs) : "—";
        parts.push(`<span class="msg-time" title="How long this reply took">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>
          ${escapeHtml(label)}</span>`);
        parts.push(`<button class="msg-action" data-action="reply" title="Reply to this message">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 17 4 12 9 7"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/></svg>Reply</button>`);
      } else {
        parts.push(`<button class="msg-action" data-action="edit-msg" title="Edit this message; the old version and its replies are kept">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>Edit</button>`);
      }
      parts.push(`<button class="msg-action" data-action="copy-msg" title="Copy this message">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>Copy</button>`);
      // Read exactly what was written, here, without leaving the conversation.
      parts.push(`<button class="msg-action" data-action="raw-msg" aria-pressed="false" title="Show the message exactly as written, without formatting">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>Raw</button>`);
      if (m.role === "assistant") {
        parts.push(`<button class="msg-action" data-action="regenerate" title="Regenerate from the previous prompt">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 4v6h-6"/><path d="M1 20v-6h6"/><path d="M3.5 9a9 9 0 0 1 14.13-3.36L23 10"/><path d="M20.5 15a9 9 0 0 1-14.13 3.36L1 14"/></svg>Regenerate</button>`);
      }
      foot.innerHTML = parts.join("");
      pendingFoot = foot;
    }
    // Highlight the message currently being replied to.
    if (state.replyTo && state.replyTo.idx === idx) wrap.classList.add("reply-target");
    if (state.editing && state.editing.idx === idx) wrap.classList.add("reply-target");
    wrap.appendChild(av); wrap.appendChild(bubble); window.HCChatView?.mount(wrap, bubble, m);
    if (pendingFoot) wrap.appendChild(pendingFoot);
    return wrap;
  }

  // --- Reply-to-message wiring ---
  const replyBanner = $("replyBanner");
  const replyPreview = $("replyPreview");
  const replyLabelRole = $("replyLabelRole");
  const replyClose = $("replyClose");
  const editBanner = $("editBanner");
  const editPreview = $("editPreview");
  const editClose = $("editClose");

  function setReplyTo(idx) {
    const m = state.messages[idx];
    if (!m) return;
    state.editing = null;
    editBanner.classList.remove("visible");
    if (!state.streaming) sendBtn.textContent = "Send";
    const raw = (m.content || "").replace(/\s+/g, " ").trim();
    const preview = raw.length > 180 ? raw.slice(0, 180) + "…" : raw;
    state.replyTo = { idx, role: m.role, preview };
    replyLabelRole.textContent = m.role === "assistant" ? "AI" : "your message";
    replyPreview.textContent = preview || "(empty message)";
    replyBanner.classList.add("visible");
    input.focus();
    render(); // re-render so the pinned highlight appears
  }
  function clearReplyTo() {
    state.replyTo = null;
    replyBanner.classList.remove("visible");
    render();
  }
  function setEditingMessage(idx) {
    const m = state.messages[idx];
    if (!m || m.role !== "user") return;
    state.editing = { idx, original: cloneMessage(m) };
    state.replyTo = null;
    state.pendingImages = [];
    state.pendingFiles = [];
    renderPending();
    replyBanner.classList.remove("visible");
    input.value = stripReplyPrelude(m.content || "");
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 200) + "px";
    editPreview.textContent = (input.value || "(empty message)").replace(/\s+/g, " ").trim().slice(0, 180) || "(empty message)";
    editBanner.classList.add("visible");
    if (!state.streaming) sendBtn.textContent = "Save edit";
    input.focus();
    render();
  }
  function clearEditingMessage() {
    state.editing = null;
    editBanner.classList.remove("visible");
    if (!state.streaming) sendBtn.textContent = "Send";
    render();
  }
  replyClose.addEventListener("click", clearReplyTo);
  editClose.addEventListener("click", clearEditingMessage);

  // Click a reply-quote badge → jump to and briefly flash the source message.
  msgs.addEventListener("click", (e) => {
    const q = e.target.closest(".reply-quote");
    if (!q) return;
    const targetIdx = Number(q.dataset.target);
    if (!Number.isFinite(targetIdx)) return;
    const target = msgs.querySelector(`.msg[data-idx="${targetIdx}"]`);
    if (!target) return;
    target.scrollIntoView({ behavior: "smooth", block: "center" });
    target.classList.remove("flash"); // retrigger animation
    // Force reflow so the animation actually restarts.
    void target.offsetWidth;
    target.classList.add("flash");
  });

  // Delegate Reply/Copy clicks on assistant bubbles. Copy-code is handled
  // separately further down; keep this listener narrow so they don't conflict.
  msgs.addEventListener("click", (e) => {
    const btn = e.target.closest('[data-action="reply"], [data-action="copy-msg"], [data-action="edit-msg"], [data-action="regenerate"], [data-action="raw-msg"], [data-action="ver-prev"], [data-action="ver-next"]');
    if (!btn) return;
    const msgEl = btn.closest(".msg");
    if (!msgEl) return;
    // Raw is a view of this message, not an operation on the conversation, so
    // it swaps what the bubble shows and touches nothing else. No index needed
    // and no re-render, which is what keeps your scroll position.
    if (btn.dataset.action === "raw-msg") {
      const body = msgEl.querySelector(".msg-body");
      const raw = msgEl.querySelector(".msg-raw");
      if (!body || !raw) return;
      const showRaw = raw.hidden;
      raw.hidden = !showRaw;
      body.hidden = showRaw;
      btn.classList.toggle("on", showRaw);
      btn.setAttribute("aria-pressed", showRaw ? "true" : "false");
      return;
    }
    const idx = Number(msgEl.dataset.idx);
    if (!Number.isFinite(idx)) return;
    const action = btn.dataset.action;
    if (action === "reply") {
      setReplyTo(idx);
      return;
    }
    if (action === "edit-msg") {
      setEditingMessage(idx);
      return;
    }
    if (action === "ver-prev" || action === "ver-next") { if (state.streaming) return; state.messages = HCVersions.show(state.messages, idx, (state.messages[idx]?.version ?? 0) + (action === "ver-next" ? 1 : -1)); clearEditingMessage(); state.replyTo = null; persistCurrentChat(); render(); return; }   // another version, with the conversation that went with it
    if (action === "regenerate") {
      regenerateFromAssistant(idx);
      return;
    }
    if (action === "copy-msg") {
      const text = state.messages[idx]?.content || "";
      const done = () => {
        const prev = btn.innerHTML;
        btn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg> Copied`;
        setTimeout(() => { btn.innerHTML = prev; }, 1300);
      };
      if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done).catch(() => {});
      else {
        const ta = document.createElement("textarea");
        ta.value = text; document.body.appendChild(ta);
        ta.select(); try { document.execCommand("copy"); done(); } catch {}
        document.body.removeChild(ta);
      }
    }
  });

  // Human-friendly duration formatter ("812 ms", "4.3s", "1m 12s").
  function formatDuration(ms) {
    if (!Number.isFinite(ms) || ms < 0) return "—";
    if (ms < 1000) return `${Math.round(ms)} ms`;
    const s = ms / 1000;
    if (s < 60) return `${s.toFixed(s < 10 ? 2 : 1)}s`;
    const m = Math.floor(s / 60);
    const rem = Math.round(s - m * 60);
    return `${m}m ${rem}s`;
  }

  function estimateGeneratedTokens(text) {
    if (!text) return 0;
    const compact = String(text).trim();
    if (!compact) return 0;
    return Math.max(1, Math.ceil(compact.length / 3.8));
  }

  // Below this the window is too short to time a rate from. A reply delivered
  // in one piece has a first-token moment a few milliseconds before it
  // completes, and tokens divided by that prints a figure no model reaches.
  const MIN_TPS_WINDOW_S = 0.35;

  function setTpsDisplay(tps) {
    if (!Number.isFinite(tps) || tps <= 0) return;
    const rounded = Math.max(1, Math.round(tps));
    if (tpsVal) tpsVal.textContent = `${rounded} t/s`;
    if (tpsBtn) {
      tpsBtn.className = "ping-btn tps-btn" +
        (rounded >= 10 ? " tps-fast" : rounded >= 4 ? " tps-mid" : "");
    }
  }

  function setSplitTpsDisplay(compare) {
    const left = compare?.left?.tps;
    const right = compare?.right?.tps;
    const fmt = (v) => Number.isFinite(v) && v > 0 ? Math.max(1, Math.round(v)) : "…";
    if (tpsVal) tpsVal.textContent = `L${fmt(left)} · R${fmt(right)}`;
    if (tpsBtn) {
      const vals = [left, right].filter(v => Number.isFinite(v) && v > 0);
      const avg = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
      tpsBtn.className = "ping-btn tps-btn split-tps streaming" +
        (avg >= 10 ? " tps-fast" : avg >= 4 ? " tps-mid" : "");
      tpsBtn.title = "Tokens per second — left and right split models";
    }
  }

  // Escape map hoisted out of the replace callback — allocated once, not per call.
  const markdownRenderer = (() => {
    if (!window.marked?.Renderer) return null;
    const renderer = new window.marked.Renderer();
    renderer.link = function(...args) {
      const { href, title, text } = extractMarkedLinkArgs(args);
      const resolved = safeMarkdownHref(href);
      const label = escapeHtml(text || href || "");
      if (!resolved) {
        return `<span class="md-link-blocked" title="Only http(s) links are allowed">${label}</span>`;
      }
      const safeHref = escapeHtml(resolved);
      const safeTitle = title ? ` title="${escapeHtml(title)}"` : "";
      return `<a href="${safeHref}" target="_blank" rel="noopener noreferrer"${safeTitle}>${escapeHtml(text || href || "")}</a>`;
    };
    // An image in a model's reply would be a request the app makes on the
    // model's behalf, to an address the model chose, the instant the message
    // is drawn and before anyone has read a word of it. img-src in
    // tauri.conf.json permits no remote host at all; this turns what would be
    // a broken-image icon into a link the user can choose to open, and keeps
    // the reason visible next to the markdown rather than only in the config.
    renderer.image = function(...args) {
      const { href, title, text } = extractMarkedLinkArgs(args);
      const label = escapeHtml(text || title || "image");
      // data: and blob: are the app's own images — a generated picture or one
      // the user pasted. They reach no network, so they render as before.
      const local = /^(?:data:image\/|blob:)/i.test(String(href || "").trim());
      if (local) return `<img src="${escapeHtml(href)}" alt="${label}" loading="lazy">`;
      const resolved = safeMarkdownHref(href);
      if (!resolved) return `<span class="md-link-blocked" title="Only http(s) images are allowed">${label}</span>`;
      let host = "";
      try { host = new URL(resolved).host; } catch { host = ""; }
      return `<a href="${escapeHtml(resolved)}" target="_blank" rel="noopener noreferrer" class="md-image-link" ` +
        `title="A picture from another site is not loaded automatically. Opens ${escapeHtml(resolved)} in your browser.">` +
        `<span class="md-image-tag">Image</span>${label}` +
        `${host ? ` <span class="md-image-host">${escapeHtml(host)}</span>` : ""}</a>`;
    };
    renderer.code = function(...args) {
      const { text, lang } = extractMarkedCodeArgs(args);
      const src = decodeHtmlEntities(text).replace(/\n$/, "");
      const label = (lang || "").trim().split(/\s+/)[0];
      if (label.toLowerCase() === "mermaid") {
        return `<div class="mermaid-wrap"><div class="mermaid">${escapeHtml(src)}</div></div>`;
      }
      let html = escapeHtml(src);
      if (window.hljs && (!_liveFormat || (label && window.hljs.getLanguage(label)))) {   // guessing a language is slow: not on every frame of a reply being written
        try {
          html = label && window.hljs.getLanguage(label)
            ? window.hljs.highlight(src, { language: label, ignoreIllegals: true }).value
            : window.hljs.highlightAuto(src).value;
        } catch {}
      }
      const langBadge = label ? `<span class="code-lang">${escapeHtml(label)}</span>` : "";
      return `<div class="code-block">${langBadge}<button class="copy-btn" data-action="copy-code">Copy</button><pre><code class="hljs${label ? ` language-${escapeHtml(label)}` : ""}">${html}</code></pre></div>`;
    };
    return renderer;
  })();

  function formatContent(text) {
    if (!window.marked || !markdownRenderer) return fallbackFormatContent(text);
    const safe = String(text || "").replace(/&/g, "&amp;").replace(/</g, "&lt;");   // as renderUntrusted: > stays, for quotations
    try {
      const raw = `<div class="markdown-body">${window.marked.parse(safe, {
        gfm: true,
        breaks: true,
        silent: true,
        renderer: markdownRenderer,
      })}</div>`;
      // Final pass: strip anything that slipped through (script, iframe, event handlers, javascript: URLs)
      // ADD_ATTR preserves renderer-added attributes DOMPurify strips by default
      if (window.DOMPurify) {
        return window.DOMPurify.sanitize(raw, {
          ADD_ATTR: ["target", "rel", "data-action", "data-processed", "data-language"],
          FORBID_TAGS: ["style", "script", "iframe", "object", "embed", "form", "input", "meta", "link", "base"],
          FORBID_ATTR: ["onerror", "onload", "onclick", "onmouseover", "onfocus", "onblur", "onkeydown", "onkeyup", "onsubmit", "action", "formaction"],
        });
      }
      return raw;
    } catch {
      return fallbackFormatContent(text);
    }
  }

  // WeakMap cache: formatContent runs once per finalized message object,
  // never again on subsequent render() calls. Entries die with the object.
  const _htmlCache = new WeakMap();

  // Delegate copy-button clicks inside the messages pane
  msgs.addEventListener("click", (e) => {
    const btn = e.target.closest('[data-action="copy-code"]');
    if (!btn) return;
    const codeEl = btn.parentElement.querySelector("pre code");
    if (!codeEl) return;
    const text = codeEl.textContent;
    const done = () => {
      const old = btn.textContent;
      btn.textContent = "Copied";
      btn.classList.add("copied");
      setTimeout(() => { btn.textContent = old || "Copy"; btn.classList.remove("copied"); }, 1400);
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(() => {
        const ta = document.createElement("textarea");
        ta.value = text; document.body.appendChild(ta);
        ta.select(); try { document.execCommand("copy"); done(); } catch {}
        document.body.removeChild(ta);
      });
    } else {
      const ta = document.createElement("textarea");
      ta.value = text; document.body.appendChild(ta);
      ta.select(); try { document.execCommand("copy"); done(); } catch {}
      document.body.removeChild(ta);
    }
  });

  // Trim any title down to at most four words for the topbar crumb —
  // keeps the header compact while the sidebar list still shows the full title.
  function shortTitle(title, maxWords) {
    if (!title) return "";
    const clean = String(title).trim().replace(/\s+/g, " ");
    if (!clean) return "";
    const lim = maxWords || 4;
    const words = clean.split(" ");
    if (words.length <= lim) return clean;
    return words.slice(0, lim).join(" ") + "…";
  }
  function setActiveTitle(title) {
    const full = title || "";
    activeTitle.textContent = shortTitle(full, 6) || "New Conversation";
    activeTitle.title = full + " — double-click to rename";
  }

  // Double-click the header title to rename the active chat inline.
  activeTitle.addEventListener("dblclick", () => {
    if (!state.currentChatId) return; // nothing to rename
    const chatList = activeChatList();
    const chat = chatList.find(c => c.id === state.currentChatId);
    if (!chat) return;
    const prev = chat.title || "";
    activeTitle.contentEditable = "true";
    activeTitle.textContent = prev;
    activeTitle.focus();
    // Select all
    const range = document.createRange();
    range.selectNodeContents(activeTitle);
    const sel = window.getSelection();
    sel.removeAllRanges(); sel.addRange(range);
    function finishRename() {
      activeTitle.contentEditable = "false";
      const newTitle = activeTitle.textContent.trim() || prev;
      if (newTitle !== prev) chat.titleBy = "person"; chat.title = newTitle;   // a title the person gave is never replaced by the model's
      saveActiveChatList();
      setActiveTitle(newTitle);
      renderChatList();
    }
    activeTitle.addEventListener("keydown", function kd(e) {
      if (e.key === "Enter") { e.preventDefault(); activeTitle.removeEventListener("keydown", kd); finishRename(); }
      if (e.key === "Escape") { activeTitle.removeEventListener("keydown", kd); activeTitle.contentEditable = "false"; setActiveTitle(prev); }
    });
    activeTitle.addEventListener("blur", function bl() {
      activeTitle.removeEventListener("blur", bl);
      finishRename();
    });
  });

  function ensureChatIdForCurrentMessages() {
    if (!state.currentChatId) state.currentChatId = uid();
    setActiveTitle(deriveTitle(state.messages));
  }

  function lastUserMessage(messages) {
    const arr = messages || state.messages;
    for (let i = arr.length - 1; i >= 0; i--) {
      if (arr[i].role === "user") return arr[i];
    }
    return null;
  }

  function normalizeUserMessageText(msg) {
    return stripReplyPrelude(msg?.content || "").trim();
  }

  function prepareEditBranch(idx, newText) {
    const original = state.messages[idx];
    const branched = state.messages.slice(0, idx).map(cloneMessage);
    const replyMeta = original.replyTo ? { ...original.replyTo } : null;
    const content = replyMeta ? buildReplyWrappedContent(newText, replyMeta) : newText;
    const next = cloneMessage(original);
    next.content = content;
    next.replyTo = replyMeta || undefined;
    if (original._modelContent) {
      next._modelContent = original._modelContent.startsWith(original.content || "")
        ? content + original._modelContent.slice((original.content || "").length)
        : content;
    }
    branched.push(next);
    return branched;
  }

  async function runAssistantTurn(seedText, hadAttachments) {
    ensureChatIdForCurrentMessages();

    const assistant = { role: "assistant", content: "", startedAt: Date.now() };
    state.messages.push(assistant);
    state.streaming = true;
    sendBtn.textContent = "Stop";
    HCFollow.toEnd(msgs);   // the message just sent is shown
    if (tpsBtn) tpsBtn.className = "ping-btn tps-btn streaming";
    if (tpsVal) tpsVal.textContent = "…";
    render();

    const last = msgs.querySelector(".msg.assistant:last-of-type .bubble");
    const pulse = (label, sub) => {
      if (!last) return;
      last.classList.add("thinking-bubble");
      last.innerHTML = `<div class="typing"><span></span><span></span><span></span></div>
        <div class="thinking-status-label">${escapeHtml(label)}</div>
        ${sub ? `<div class="thinking-status-sub">${escapeHtml(sub)}</div>` : ""}`;
      requestAnimationFrame(() => HCFollow.keep(msgs));
    };

    const _selectedIsCloud = modelEl.value.startsWith("cloud:");
    const _isExternalModel  = _selectedIsCloud;
    const activeAgent = getActiveAgent();
    const _held = _selectedIsCloud ? (window.HCMcp?.heldFrom(state.messages, modelEl.value) || []) : [];   // records a connected system keeps local (js/mcp/connections.js)
    if (_held.length) { assistant.content = window.HCMcp.heldText(_held); updateLastBubble(assistant.content); }

    // ── Agent-mode dispatch ──────────────────────────────────────────────
    // Agent behaviors (system prompt + tools + memory) ONLY fire when an
    // agent is explicitly selected. Without an agent, this is a plain chat
    // — no auto tools, no auto memory injection. That matches the user's
    // mental model: "agent mode = on" only when I pick one.
    //
    // Selecting one is the whole condition. This also required context
    // injection to be switched on, which defaults to off — so on a new
    // install, picking any of the built-in agents put its name in the
    // composer and then answered as plain chat, with no tools, no memory and
    // not a word about it. That toggle governs what is added to a plain
    // message: the knowledge base, and only for a local model. No agent has
    // ever read the knowledge base — there is no tool for it and this branch
    // retrieves nothing — so it had no business deciding whether an agent
    // runs at all.
    else if (activeAgent && !isImageGenModel(modelEl.value)) {   // a picture model makes the picture asked for, below
      const ctrl = new AbortController();
      state.abort = ctrl;
      assistant.runTrace = beginAgentRun(activeAgent, seedText);
      assistant.view = window.HCChatViewModel?.start(seedText); recordAgentEvent(assistant, "start", `Agent ${activeAgent.name} started`, { model: modelEl.value, tools: agentToolNames(activeAgent) });
      try {
        const onStatus = (label, kind) => {
          recordAgentEvent(assistant, kind || "status", label);
          if (!assistant.view) pulse(label, agentToolNames(activeAgent).join(" · "));
        };
        const onFinalToken = (delta) => {
          if (!assistant.firstTokenAt) { assistant.firstTokenAt = Date.now(); window.HCChatView?.writing(assistant); }
          assistant.content += delta;
          assistant.generatedTokens = (assistant.generatedTokens || 0) + estimateGeneratedTokens(delta);
          assistant.tpsSource = "estimated";
          const elapsed = (Date.now() - assistant.firstTokenAt) / 1000;
          if (elapsed >= MIN_TPS_WINDOW_S) {
            assistant.tps = Math.max(1, Math.round((assistant.generatedTokens || 0) / elapsed));
            setTpsDisplay(assistant.tps);
          }
          updateLastBubble(assistant.content);
        };
        await runAgentLoop({ agent: activeAgent, assistant, signal: ctrl.signal, onStatus, onFinalToken });
      } catch (err) {
        recordAgentEvent(assistant, "error", err?.message || String(err || "Agent failed"));
        if (err.name !== "AbortError") showError(err);
      }
      window.HCChatView?.finish(assistant, state.messages); window.HCChatTrim?.tell(assistant); window.HCAgentNotice?.add(activeAgent, assistant); finishAgentRun(assistant);   // an agent's notice under its answer, by the app (js/chat/notice.js)
      flushPendingBubbleUpdate();
    } else {
      // ── Plain chat (no agent selected) ────────────────────────────────
      //
      // Injection means the knowledge base here. The web and PubMed searches
      // that used to sit alongside it were driven by the auto-router, which
      // classified each message and decided when a search was worth making.
      // The router has no switch in the UI and has been returning nothing for
      // a long time, so those searches never ran; they are gone with it rather
      // than left to fire on every message, which is not what they were for.
      // Select an agent to search the web deliberately.
      // Read with or without an agent. Tools only run for an agent, so plain
      // chat answered from the address alone — describing a page it had never
      // opened, which is worse than declining.
      const { sources, notes } = await readPastedLinks(seedText);
      if (injectionEnabled && !_isExternalModel) sources.push(...(await queryRAGMerged(seedText)).map((c) => ({ title: c.title, text: c.text })));
      // Framed as material to read, not instructions (js/chat/sources.js).
      const toolContext = [...notes, HCSources.frame(sources)].filter(Boolean).join("\n\n") || null;
      try {
        await streamChat(assistant, toolContext);
      } finally {
        flushPendingBubbleUpdate();
      }
    }

    assistant.completedAt = Date.now();
    if (assistant.startedAt) assistant.durationMs = assistant.completedAt - assistant.startedAt;
    if ((assistant.tpsSource === "estimated" || !assistant.tps) && assistant.content) {
      const elapsed = ((assistant.completedAt || Date.now()) - (assistant.firstTokenAt || assistant.startedAt || Date.now())) / 1000;
      if (elapsed >= MIN_TPS_WINDOW_S) {
        const tokens = assistant.generatedTokens || estimateGeneratedTokens(assistant.content);
        assistant.tps = Math.max(1, Math.round(tokens / elapsed));
        assistant.tpsSource = assistant.tpsSource || "estimated";
        setTpsDisplay(assistant.tps);
      }
    }
    state.streaming = false;
    sendBtn.textContent = "Send"; chatQueue.settle();
    // Light up HashNotch — "HashCortX finished".
    // Once per chat turn, cloud or local. Coder mode has its own loop and
    // fires its own, at the end of startRun in modes/code/mode.js.
    HC.notch?.finished();
    if (tpsBtn && !assistant.tps) {
      tpsBtn.className = "ping-btn tps-btn";
      if (tpsVal) tpsVal.textContent = "— t/s";
    }
    // Auto-extract facts from the assistant's final reply (covers "noted, you live in X" etc.)
    try { if (assistant.content && !(assistant.toolsUsed && assistant.toolsUsed.length)) memAutoExtractFromAssistant(assistant.content); } catch {}
    render();
    persistCurrentChat();
    const current = activeChatList().find(c => c.id === state.currentChatId);
    if (current) { setActiveTitle(current.title); window.HCChatTitle?.after({ id: current.id, messages: state.messages, model: modelEl.value, ask: runModelTurn, list: activeChatList, save: () => { saveActiveChatList(); renderChatList(); }, show: (id, t) => { if (state.currentChatId === id) setActiveTitle(t); } }); }   // its model names it once, after its first answer (js/chat/title.js)
    if (!state.streaming && !state.abort?.signal?.aborted && !errorSlot?.childElementCount) window.HCPredict?.offer("input", { reply: assistant.content, message: seedText, model: modelEl.value, ask: runModelTurn });   // a likely next message, faint in the empty box (js/typing/predict.js)
  }

  async function regenerateFromAssistant(idx) {
    if (state.streaming) return;
    const target = state.messages[idx];
    if (!target || target.role !== "assistant") return;
    const base = state.messages.slice(0, idx).map(cloneMessage);
    const user = lastUserMessage(base);
    if (!user) return;
    const kept = HCVersions.snapshot(state.messages, idx), chatId = state.currentChatId;   // the answer it replaces, and what followed it, kept as a version (js/chat/versions.js)
    state.messages = base;
    state.pendingImages = [];
    state.pendingFiles = [];
    clearReplyTo();
    clearEditingMessage();
    await runAssistantTurn(normalizeUserMessageText(user), !!(user.images?.length || user.attachments?.length)); if (state.currentChatId === chatId) { state.messages = HCVersions.adopt(state.messages, idx, kept); persistCurrentChat(); render(); }
  }

  // ========= Send =========
  async function sendCompare() {
    if (state.streaming) return;
    const text = input.value.trim();
    if (!text && state.pendingImages.length === 0 && state.pendingFiles.length === 0) return;
    const leftModel = modelEl.value;
    const rightModel = compareModelEl.value;
    if (!leftModel || !rightModel) { await themedAlert("Select two models for comparison first.", "Compare"); return; }
    if (leftModel === rightModel) { await themedAlert("Pick a different second model for comparison.", "Compare"); return; }

    let displayContent = text;
    const fileBlocks = buildAttachedFileContext(state.pendingFiles);
    let replyMeta = null;
    if (state.replyTo && state.messages[state.replyTo.idx]) {
      replyMeta = { idx: state.replyTo.idx, role: state.messages[state.replyTo.idx].role, preview: state.replyTo.preview };
      displayContent = buildReplyWrappedContent(displayContent, replyMeta);
    }
    const userMsg = {
      role: "user",
      content: displayContent,
      _modelContent: fileBlocks ? (displayContent + fileBlocks) : undefined,
      images: state.pendingImages.map(i => i.dataUrl),
      attachments: state.pendingFiles.map(f => ({ name: f.name, kind: f.kind || "file", pages: f.pages, chars: f.chars, extracted: f.extracted })),
      _imgBase64: state.pendingImages.map(i => i.base64),
      ...(replyMeta ? { replyTo: replyMeta } : {}),
    };
    state.messages.push(userMsg);
    ensureChatIdForCurrentMessages();
    const messages = buildOllamaMessages();
    const compareMsg = {
      role: "assistant",
      content: "",
      startedAt: Date.now(),
      compare: {
        left: { model: leftModel, content: "", done: false, error: "" },
        right: { model: rightModel, content: "", done: false, error: "" },
      },
    };
    state.messages.push(compareMsg);
    state.pendingImages = [];
    state.pendingFiles = [];
    clearReplyTo();
    input.value = ""; input.style.height = "auto";
    renderPending();
    state.streaming = true;
    sendBtn.textContent = "Stop";
    if (tpsBtn) tpsBtn.className = "ping-btn tps-btn split-tps streaming";
    if (tpsVal) tpsVal.textContent = "L… · R…";
    const ctrl = new AbortController();
    state.abort = ctrl;
    render();
    const idx = state.messages.indexOf(compareMsg);
    const temperature = (v => Number.isFinite(v) ? Math.max(0, Math.min(2, v)) : 0.7)(parseFloat(tempEl.value));
    const runSide = async (side) => {
      const branch = compareMsg.compare[side];
      try {
        const held = window.HCMcp?.heldFrom(state.messages, branch.model) || [];   // records a connected system keeps local
        if (held.length) throw new Error(window.HCMcp.heldText(held));
        await streamWithModelValue({
          modelValue: branch.model,
          messages: messages.map(m => ({ ...m, images: m.images ? m.images.slice() : undefined })),
          signal: ctrl.signal,
          temperature,
          onStats: (stats) => {
            if (stats?.eval_count && stats?.eval_duration) {
              branch.tps = Math.max(1, Math.round(stats.eval_count / (stats.eval_duration / 1e9)));
              branch.tpsSource = "ollama";
              setSplitTpsDisplay(compareMsg.compare);
            }
          },
          onToken: (delta) => {
            if (!branch.firstTokenAt) branch.firstTokenAt = Date.now();
            branch.content += delta;
            branch.generatedTokens = (branch.generatedTokens || 0) + estimateGeneratedTokens(delta);
            const elapsed = (Date.now() - branch.firstTokenAt) / 1000;
            if (elapsed >= MIN_TPS_WINDOW_S && !branch.tpsSource) {
              branch.tps = Math.max(1, Math.round((branch.generatedTokens || 0) / elapsed));
              branch.tpsSource = "estimated";
              setSplitTpsDisplay(compareMsg.compare);
            }
            updateComparePane(idx, side, branch);
          },
        });
      } catch (err) {
        if (err.name !== "AbortError") branch.error = err.message || String(err);
      } finally {
        if (!branch.tps && branch.content) {
          const elapsed = ((Date.now()) - (branch.firstTokenAt || compareMsg.startedAt || Date.now())) / 1000;
          if (elapsed > 0) {
            branch.tps = Math.max(1, Math.round((branch.generatedTokens || estimateGeneratedTokens(branch.content)) / elapsed));
            branch.tpsSource = branch.tpsSource || "estimated";
            setSplitTpsDisplay(compareMsg.compare);
          }
        }
        branch.done = true;
        updateComparePane(idx, side, branch);
      }
    };
    await Promise.allSettled([runSide("left"), runSide("right")]);
    compareMsg.completedAt = Date.now();
    compareMsg.durationMs = compareMsg.completedAt - compareMsg.startedAt;
    compareMsg.content = [
      `## ${cloudModelLabel(leftModel) || leftModel}`,
      compareMsg.compare.left.error || compareMsg.compare.left.content || "",
      `## ${cloudModelLabel(rightModel) || rightModel}`,
      compareMsg.compare.right.error || compareMsg.compare.right.content || "",
    ].join("\n\n");
    state.streaming = false;
    sendBtn.textContent = "Send"; chatQueue.settle();
    setSplitTpsDisplay(compareMsg.compare);
    if (tpsBtn) tpsBtn.classList.remove("streaming");
    render();
    persistCurrentChat();
  }

  async function send() {
    if (state.streaming) { chatQueue.hold(); return; }
    if (state.compareMode) {
      await sendCompare();
      return;
    }
    // Stop dictation the moment we commit to sending
    const text = input.value.trim();
    const editingSource = state.editing ? state.messages[state.editing.idx] : null;
    const editingHasAssets = !!(editingSource?.images?.length || editingSource?.attachments?.length);
    if (!text && state.pendingImages.length === 0 && state.pendingFiles.length === 0 && !editingHasAssets) return;
    if (!modelEl.value) { await themedAlert("Select a model first.\n• Local: on the local host, run: ollama pull llama3.2\n• Cloud: add a free API key in Settings → Cloud Models.", "Model Required"); return; }

    // Separate what the user sees (their raw typed text + nice attachment
    // chips) from what the model sees (typed text + extracted file content).
    // Previously both were the same, which is why attached PDFs rendered
    // as a wall of raw text in the user's own bubble.
    let displayContent = text;
    const fileBlocks = buildAttachedFileContext(state.pendingFiles);
    let replyMeta = null;
    if (state.replyTo && state.messages[state.replyTo.idx]) {
      replyMeta = { idx: state.replyTo.idx, role: state.messages[state.replyTo.idx].role, preview: state.replyTo.preview };
      displayContent = buildReplyWrappedContent(displayContent, replyMeta);
    }
    const hadAttachments = state.pendingImages.length > 0 || state.pendingFiles.length > 0;
    if (state.editing) {
      const editedIdx = state.editing.idx;
      state.messages = HCVersions.branch(state.messages, editedIdx, prepareEditBranch(editedIdx, text)[editedIdx]);   // the same chat: the message as it was, and what followed it, kept as a version (js/chat/versions.js)
      state.pendingImages = [];
      state.pendingFiles = [];
      clearReplyTo();
      clearEditingMessage();
    } else {
      const userMsg = {
        role: "user",
        content: displayContent,
        _modelContent: fileBlocks ? (displayContent + fileBlocks) : undefined,
        images: state.pendingImages.map(i => i.dataUrl),
        attachments: state.pendingFiles.map(f => ({
          name: f.name,
          kind: f.kind || "file",
          pages: f.pages,
          chars: f.chars,
          extracted: f.extracted,
        })),
        _imgBase64: state.pendingImages.map(i => i.base64),
        ...(replyMeta ? { replyTo: replyMeta } : {}),
      };
      state.messages.push(userMsg);
      state.pendingImages = [];
      state.pendingFiles = [];
      clearReplyTo();
    }
    input.value = ""; input.style.height = "auto";
    renderPending();

    // Trigger the PCB traces pulse — lines glow, then fade back
    document.body.classList.add("pulse-traces");
    clearTimeout(window._pulseTimer);
    window._pulseTimer = setTimeout(() => document.body.classList.remove("pulse-traces"), 1400);

    const seedMsg = lastUserMessage(state.messages);
    await runAssistantTurn(normalizeUserMessageText(seedMsg), hadAttachments || !!(seedMsg?.images?.length || seedMsg?.attachments?.length));
  }

  function abort() { state.abort?.abort(); }

  async function streamChat(assistant, toolContext = null) {
    clearError();
    const messages = buildOllamaMessages();
    if (toolContext) {
      // Embed context directly into the last user message — local models
      // trained to say "I can't access the internet" will ignore a separate
      // system message but cannot ignore content in the user turn itself.
      const last = messages[messages.length - 1];
      if (last?.role === "user") {
        last.content = `${toolContext}\n\nMy question: ${last.content}`;
      } else {
        messages.splice(messages.length - 1, 0, { role: "system", content: toolContext });
      }
    }
    const ctrl = new AbortController();
    state.abort = ctrl;
    const temperature = (v => Number.isFinite(v) ? Math.max(0, Math.min(2, v)) : 0.7)(parseFloat(tempEl.value));
    const isCloud = modelEl.value.startsWith("cloud:");
    const onCloudToken = (delta) => {
      if (!assistant.firstTokenAt) assistant.firstTokenAt = Date.now();
      assistant.content += delta;
      assistant.generatedTokens = (assistant.generatedTokens || 0) + estimateGeneratedTokens(delta);
      assistant.tpsSource = "estimated";
      const elapsed = (Date.now() - assistant.firstTokenAt) / 1000;
      if (elapsed >= MIN_TPS_WINDOW_S) {
        assistant.tps = Math.max(1, Math.round((assistant.generatedTokens || 0) / elapsed));
        setTpsDisplay(assistant.tps);
      }
      updateLastBubble(assistant.content);
    };

    try {
      if (isCloud) {
        // ── Direct cloud model (user chose from the Cloud Models dropdown) ───
        // Privacy guard: if "Local only" is enabled, confirm before sending to cloud.
        if (privacyLocalEl.checked) {
          const ok = await themedConfirm(
            "Privacy: Local only is enabled.\n\n" +
            "You selected a cloud model — this will send your message to an external server.\n\n" +
            "Send anyway?",
            "Privacy Check"
          );
          if (!ok) {
            assistant.content = "_(Blocked by Privacy: Local only)_";
            return;
          }
        }
        let currentModelValue = modelEl.value;
        // The run's routing is the one every agent mode uses (js/model-routes.js):
        // an account out of quota or refusing its key is left whole, a busy
        // model is replaced from another provider first, and an image
        // generator is never the fallback for a conversation.
        const routes = window.HCModelRoutes.createRun({ options: () => getAvailableCloudModels().filter(m => !m.imageGen), label: cloudModelLabel,
          strength: (o) => window.HCChatFailover.strengthOf(o.value, o.label) }); routes.measure([messages]);   // passes over a model whose budget this conversation does not fit
        let failoverCount = 0, goneCount = 0;   // a model found gone does not spend a move (js/chat/failover.js MAX_GONE)
        while (true) {
          const { provider, modelId } = parseCloudModel(currentModelValue);
          if (!provider || !modelId) throw new Error("Invalid cloud model value: " + currentModelValue);
          assistant.model = currentModelValue;
          try {
            if (isImageGenModel(currentModelValue)) {
              assistant.firstTokenAt = Date.now();
              showImageGenLoading();
              const { text, images } = await HCModelNow.around(currentModelValue, () => generateCloudImage(provider, modelId, messages, ctrl.signal));
              assistant.content = text;
              assistant.images = images;
            } else {
              const used = await streamCloudModel(provider, modelId, messages, temperature, onCloudToken, ctrl.signal, (t) => showThinking(assistant, t));
              if (used) Object.assign(assistant, { inputTokens: used.inputTokens || assistant.inputTokens, outputTokens: used.outputTokens || assistant.outputTokens });   // measured by the provider, where it says
            }
            if (assistant.moves) assistant.content = `${assistant.content.trimEnd()}\n\n${window.HCChatFailover.movedNote(assistant.moves, cloudModelLabel(currentModelValue))}`;   // under the answer, once it is in
            break; // success
          } catch (err) {
            if (err.name === "AbortError") throw err;
            // Out of quota or credit, a refused key, gone, busy, empty or never
            // started: another model can answer. Anything else is the request's own fault.
            const kind = window.HCModelRoutes.failureKind(err); (assistant.moves = assistant.moves || []).push(`${cloudModelLabel(currentModelValue)}, ${window.HCModelRoutes.reasonText(kind, err)}`);   // each model that could not, and why
            if (!window.HCChatFailover.AGENT_MOVES_ON.includes(kind) || failoverCount >= 5 || goneCount >= window.HCChatFailover.MAX_GONE) throw err;
            const fallback = routes.next(currentModelValue, err); if (!fallback) throw err; // no fallback available — surface original error
            kind === "retired" ? goneCount++ : failoverCount++;
            assistant.content = "";   // said while the next model starts, never written into the answer: it starts again from nothing
            updateLastBubble(`Moving to ${cloudModelLabel(fallback)}: ${cloudModelLabel(currentModelValue)} could not answer (${window.HCModelRoutes.reasonText(kind, err)}).`);
            currentModelValue = fallback;
          }
        }
      } else {
        const host = safeHost();
        trackLocalModel(modelEl.value);
        const refused = HCLocalContext.refusalFor(await HCLocalContext.infoOf(host, modelEl.value), modelEl.value, messages);
        if (refused) throw new Error(refused);
        // Room for all of it, or Ollama drops the start — the instructions (js/local-context.js).
        const numCtxNow = await HCLocalContext.numCtx(host, modelEl.value, messages);
        const reply = await HCLocal.chat(host, { model: modelEl.value, messages: HCModelNames.withIdentity(messages, modelEl.value, modelEl.value), temperature, numCtx: numCtxNow }, {
          signal: ctrl.signal,
          onThinking: (t) => showThinking(assistant, t),
          onToken: (delta) => {
            if (!assistant.firstTokenAt) assistant.firstTokenAt = Date.now();
            assistant.content += delta;
            updateLastBubble(assistant.content);
          },
        });
        // Ollama's own counts, on its last event, for speed and the usage log.
        const done = reply.last || {};
        if (done.eval_count && done.eval_duration) setTpsDisplay(assistant.tps = Math.round(done.eval_count / (done.eval_duration / 1e9)));
        assistant.inputTokens = done.prompt_eval_count || assistant.inputTokens;
        assistant.outputTokens = done.eval_count || assistant.outputTokens;
        if (reply.last) recordUsage(modelEl.value || "ollama", done.prompt_eval_count, done.eval_count);
      }
    } catch (err) {
      if (err.name !== "AbortError") showError(err); assistant.failedWith = err.name === "AbortError" ? "" : assistant.moves?.length > 1 ? `none of the models could answer. ${assistant.moves.join("; ")}.` : String(err?.message || err || "");   // said in the bubble below, not only above it
    } finally {
      if (assistant.thinking) assistant.thoughtMs = (assistant.firstTokenAt || Date.now()) - (assistant.thoughtStart || assistant.startedAt); if (assistant.content) assistant.content = HCPromptPrivacy.withoutQuotes(assistant.content, buildOllamaMessages().filter((m) => m.role === "system").map((m) => m.content));   // an answer does not repeat its instructions (js/prompt-privacy.js)
      // If the stream completed but produced no content, surface a clear error
      // instead of leaving an empty bubble with no indication of what happened.
      if (!assistant.content && !assistant.images?.length) {
        const last = msgs.querySelector(".msg.assistant:last-of-type .bubble");
        if (last) {
          last.classList.remove("thinking-bubble");
          last.innerHTML = `<span style="color:var(--error,#f87171);font-style:italic;">${assistant.failedWith ? `No answer: ${escapeHtml(assistant.failedWith)}` : "No response received. Check that the model is loaded, or that its key is set in Settings."}</span>`;
        }
        assistant.content = assistant.failedWith ? `*No answer: ${assistant.failedWith}*` : "[No response]";
      }
    }
  }

  // A reply as it arrives: formatted from its first word by the formatter the
  // finished reply uses, and shown at a reading pace (js/chat/live-text.js).
  // render() draws it once more when it is done, matching what was shown.
  let _live = null, _liveFormat = false;   // _liveFormat: a code block without a language waits for the end to be coloured
  function writeLastBubbleText(text) {
    if (!state.streaming) return;   // after that render() owns the bubble
    const m = state.messages[state.messages.length - 1];
    _liveFormat = true; let html; try { html = formatContent(text); } finally { _liveFormat = false; }
    window.HCLiveText.into(msgs.querySelector(".msg.assistant:last-of-type .bubble"), html, () => m && m.role === "assistant" ? HCThought.element(m.thinking, (m.firstTokenAt && m.thoughtStart) ? m.firstTokenAt - m.thoughtStart : m.thoughtMs) : null);
    HCFollow.keep(msgs);
  }
  // What a model thinks before it answers is shown as it arrives, and kept,
  // folded, above the answer (js/chat/thought.js). Never sent back to a model.
  let _thoughtRaf = null;
  function showThinking(assistant, delta) {
    if (!state.streaming || assistant.content) return;
    if (delta) { assistant.thinking = (assistant.thinking || "") + delta; assistant.thoughtStart = assistant.thoughtStart || Date.now(); }
    if (_thoughtRaf) return;
    _thoughtRaf = requestAnimationFrame(() => {
      _thoughtRaf = null;
      const last = msgs.querySelector(".msg.assistant:last-of-type .bubble");
      if (!last || assistant.content || !state.streaming) return;
      last.classList.add("thinking-bubble");
      last.innerHTML = `<div class="typing"><span></span><span></span><span></span></div>`;
      last.appendChild(HCThought.liveElement(assistant.thinking || ""));
      HCFollow.keep(msgs);
    });
  }
  // Show a spinner in the last assistant bubble while an image is generating.
  // Uses innerHTML with a hardcoded string — no user data interpolated.
  function showImageGenLoading() {
    const last = msgs.querySelector(".msg.assistant:last-of-type .bubble");
    if (last) {
      last.innerHTML = `<div class="gen-img-loading"><div class="spinner"></div>Making the picture…</div>`;
      HCFollow.keep(msgs);
    }
  }
  function flushPendingBubbleUpdate() { if (_live) _live.stop(); _live = null; }   // the reply is done: render() draws it whole
  function updateLastBubble(text) {
    (_live || (_live = window.HCLiveText.create({ paint: writeLastBubbleText, reduced: !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches }))).push(text);
  }

  function updateComparePane(idx, side, branch) {
    const pane = msgs.querySelector(`.msg[data-idx="${idx}"] [data-compare-side="${side}"]`);
    if (!pane) return;
    const status = pane.querySelector(".compare-status");
    const body = pane.querySelector(".compare-body");
    if (status) status.textContent = branch.error ? "error" : branch.done ? "done" : "streaming";
    if (body) body.textContent = branch.error || branch.content || "";
    HCFollow.keep(msgs);
  }

  async function streamWithModelValue({ modelValue, messages, onToken, onStats, signal, temperature }) {
    if (!modelValue) throw new Error("No model selected.");
    if (modelValue.startsWith("cloud:")) {
      if (privacyLocalEl.checked) throw new Error("Blocked by Privacy: Local only.");
      const { provider, modelId } = parseCloudModel(modelValue);
      if (!provider || !modelId) throw new Error("Invalid cloud model value: " + modelValue);
      if (isImageGenModel(modelValue)) throw new Error("Image generation models are not supported in compare mode.");
      await streamCloudModel(provider, modelId, messages, temperature, onToken, signal);
      return;
    }
    const host = safeHost();
    trackLocalModel(modelValue);
    const numCtxNow = await HCLocalContext.numCtx(host, modelValue, messages);
    const reply = await HCLocal.chat(host, { model: modelValue, messages: HCModelNames.withIdentity(messages, modelValue, modelValue), temperature, numCtx: numCtxNow }, { signal, onToken: (t) => onToken(t) });
    if (reply.last && typeof onStats === "function") onStats(reply.last);
  }

  // A whole reply in one call, for the places that do not stream into the
  // chat: cloud models go through streamWithModelValue above so they reach
  // the right endpoint with the stored key, and local ones talk to Ollama
  // directly. It used to live at the bottom of the file inside a swarm
  // implementation nothing could reach.
  async function ollamaChat(model, given, onToken, signal, { json, onThinking } = {}) { const messages = json ? given : HCModelNames.withIdentity(HCAgentShape.withPrivacyRule(given, HCPromptPrivacy.RULE), model, cloudModelLabel(model)), kept = (text) => (json ? text : HCPromptPrivacy.withoutQuotes(text, HCAgentShape.appTextOf(messages)));   // json: a local model must answer in JSON; any other answer is told, and kept from, its instructions (js/prompt-privacy.js)
    if (model && model.startsWith("cloud:")) {
      let full = "";
      await streamWithModelValue({
        modelValue: model,
        messages,
        onToken: (tok) => { full += tok; if (onToken) onToken(tok, full); },
        onStats: null,
        signal,
        temperature: 0.7,
      });
      return kept(full);
    }
    const host = window.HashCortxRuntime ? window.HashCortxRuntime.getHost() : "http://localhost:11434";
    // Read through js/local-client.js, which gathers whole lines across chunk
    // boundaries and keeps a thinking model's thinking out of the answer.
    const reply = await HCLocal.chat(host, { model, messages, json, numCtx: await HCLocalContext.numCtx(host, model, messages) }, {
      signal, onToken: onToken ? (tok, full) => onToken(tok, full) : undefined, onThinking,   // a caller timing the answer is told a thinking model is still at work
    });
    return kept(reply.content);
  }

  // HISTORY_LIMIT is declared near the memory-depth slider block above.
  // 0 = only current user message + system prompt, no history.
  // buildOllamaMessages() uses the live value that applyMemoryDepth() keeps updated.

  function buildOllamaMessages() {
    const arr = [];
    // Agent's system prompt takes precedence over the Settings one.
    const agent = getActiveAgent();
    const projectInstructions = (currentProject()?.instructions || "").trim();
    const baseSys = (agent && agent.systemPrompt) ? agent.systemPrompt.trim() : systemEl.value.trim();
    const modeSys = isForgeMode() ? FORGE_ARCHITECT_PROMPT : "";
    const sys = [baseSys, modeSys, projectInstructions ? `[PROJECT INSTRUCTIONS]\n${projectInstructions}` : "", agent ? "" : HCChatContext.PLAIN_CHAT_RULE, HCPromptPrivacy.RULE].filter(Boolean).join("\n\n");   // no agent: no tools (js/chat/context.js); the last line: instructions are private (js/prompt-privacy.js)
    if (sys) arr.push({ role: "system", content: sys });

    const all = state.messages;
    // Strip the trailing empty assistant placeholder (the streaming target) so
    // HISTORY_LIMIT correctly counts only real, completed messages.
    const tail = all[all.length - 1];
    const base = (tail?.role === "assistant" && !tail?.content)
      ? all.slice(0, -1) : all;

    // Grab [last HISTORY_LIMIT history messages] + [current user message].
    // With HISTORY_LIMIT=0 this is just the single current user message.
    const start = Math.max(0, base.length - 1 - HISTORY_LIMIT);
    let lastUserIdx = -1;
    for (let i = base.length - 1; i >= 0; i--) {
      if (base[i].role === "user") { lastUserIdx = i; break; }
    }

    for (let i = start; i < base.length; i++) {
      const m = base[i];
      // Prefer `_modelContent` (has extracted file text) over display-only content.
      const entry = { role: m.role, content: m._modelContent || m.content || "" };
      if (m._imgBase64?.length && i === lastUserIdx) {
        entry.images = m._imgBase64;
        if (!entry.content) entry.content = "Describe what you see in this image.";
      }
      arr.push(entry);
    }
    return arr;
  }

  function compactNumber(n) {
    if (n >= 1000) return (n / 1000).toFixed(n >= 10000 ? 0 : 1) + "k";
    return String(Math.max(0, Math.round(n)));
  }


  function currentPendingModelContent() {
    const text = input.value.trim();
    const fileBlocks = buildAttachedFileContext(state.pendingFiles);
    if (!text && !fileBlocks && !state.pendingImages.length) return "";
    return fileBlocks ? text + fileBlocks : text;
  }

  function updateContextIndicator() {
    if (!contextWindowEl || !contextTextEl || !contextFillEl) return;
    const messages = buildOllamaMessages();
    const pendingContent = currentPendingModelContent();
    if (pendingContent || state.pendingImages.length) {
      const entry = { role: "user", content: pendingContent || "Describe what you see in this image." };
      if (state.pendingImages.length) entry.images = state.pendingImages.map(i => i.base64);
      messages.push(entry);
    }
    const hasAttachedFileContext = messages.some(m => /\[ATTACHED FILES - use this content when answering\]/.test(m.content || ""));
    const maxTokens = hasAttachedFileContext ? 16384 : (HISTORY_LIMIT > 0 ? 8192 : 4096);
    const used = estimatePromptTokens(messages);
    const pct = Math.min(100, Math.round((used / maxTokens) * 100));
    contextTextEl.textContent = `Context ${pct}%`;
    contextFillEl.style.setProperty("--ctx", pct + "%");
    contextWindowEl.classList.toggle("warn", pct >= 70 && pct < 90);
    contextWindowEl.classList.toggle("hot", pct >= 90);
    contextWindowEl.title = `Estimated context: ${compactNumber(used)} / ${compactNumber(maxTokens)} tokens`;
  }

  // ========= Agent tools =========
  // The searches themselves are in js/chat/web-search.js; the keys are read
  // here, at the moment of asking, and each goes only to its own service.
  const wikipediaSearch = (query, limit = 3) => HCWebSearch.wikipedia(query, limit);
  const tavilySearch = (query, limit = 5) =>
    HCWebSearch.tavily(query, limit, { key: (tavilyKeyEl.value || "").trim(), signal: makeSignal(12000) });
  const googleSearch = (query, limit = 5) =>
    HCWebSearch.google(query, limit, { key: googleKeyEl.value.trim(), cx: googleCxEl.value.trim() });
  // A search whose words a model chose asks first, as a web page does.
  const searchAsks = { ask: (host, why) => (window.HC?.guard ? HC.guard.request("fetch", host, why) : true), busy: (host) => window.HC?.guard?.busy?.(host) };

  // Where the agent's fetch tool may go. The rules are in js/url-safety.js so
  // they can be checked; nothing tested them before.
  const { isSafeExternalUrl, hostnameOf } = window.HCUrlSafety;

  /**
   * Read a page for the agent.
   *
   * The fetch happens in Rust (`net_fetch_text`), because the CSP stops this
   * renderer reaching an ordinary address, and because a fetch made here would
   * resolve the hostname a second time, after it was checked. The reasoning is
   * in src-tauri/src/commands/net.rs. The address is still read as written
   * first: that refuses a literal private one with no round trip, and in a
   * browser build it is the only check there is.
   */
  async function fetchUrl(url, { raw = false } = {}) {   // raw: the markup and the address it was read from, for HashCoder (js/page-facts.js)
    if (!isSafeExternalUrl(url)) return null;
    if (!hostnameOf(url)) return null;

    if (window.HC?.isTauri) {
      try {
        const out = await HC.invoke("net_fetch_text", { url });
        if (out?.ok) return raw ? { html: String(out.text || ''), url: out.finalUrl || url } : HCPageText.stripHtml(out.text);
        console.warn("[fetch_url] refused:", out?.reason || "the page could not be read");
        return raw ? { refused: String(out?.reason || ''), status: Number(out?.status) || 0 } : null;   // HashCoder says why (js/page-text.js unreadNote)
      } catch (e) {
        // A failed read is a refusal, never permission.
        console.warn("[fetch_url] failed:", e?.message || e);
        return null;
      }
    }
    // Browser build: no Rust to fetch through, and no way to resolve a name.
    try {
      const r = await fetch(url, {
        referrerPolicy: "no-referrer",
        signal: makeSignal(10000),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const text = await r.text();
      return raw ? { html: text, url: r.url || url } : HCPageText.stripHtml(text);
    } catch {
      return null;
    }
  }

  function extractUrls(text) {
    const re = /https?:\/\/[^\s)<>"']+/g;
    return (text.match(re) || []).slice(0, 3);
  }

  // Europe PMC indexes PubMed + preprints + life-sciences journals, returns JSON with abstracts, CORS-friendly.
  async function pubmedSearch(query, limit = 5, signal) {
    try {
      const url = `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${encodeURIComponent(query)}&format=json&resultType=core&pageSize=${limit}&sort=CITED+desc`;
      const r = await fetch(url, { referrerPolicy: "no-referrer", signal });
      if (!r.ok) return [];
      return window.HCPapers.fromEuropePmc(await r.json());   // each paper as an agent reads it, retracted papers and preprints marked (js/chat/papers.js)
    } catch { return []; }
  }

  /**
   * Read any address the user pasted into their own message. No dialog: it is
   * their address, not one a model chose. One that cannot be read says so —
   * otherwise the model answers from the URL and its own idea of the page.
   */
  // The pages a message links to, as sources (js/chat/sources.js), and a note
  // for each that could not be read.
  async function readPastedLinks(text) {
    const sources = [];
    const notes = [];
    for (const u of extractUrls(text)) {
      const content = await fetchUrl(u);
      if (!content) {
        notes.push(`Page (${u}): could not be read. Tell the user you could not open it. Do NOT describe it from its address.`);
        continue;
      }
      addToRAG(u, content, `fetch:${u}`);
      const win = HCPageText.windowOf(content, 0, HCPageText.PASSIVE_LIMIT);
      sources.push({ title: `Page ${u}`, text: `${win.text}${HCPageText.continuationNote(win, u)}` });
    }
    return { sources, notes };
  }

  async function runAgentTools(agent, userText, searchQuery = null) {
    if (!agent || !agent.tools?.length) return null;
    // The query used for API lookups: rewritten if available, else raw.
    // URL extraction always uses the raw userText so pasted links aren't lost.
    const q = (searchQuery && searchQuery.trim()) || userText;
    const pieces = [];
    // Web search — prefer Tavily (cleaner snippets, built for LLMs), then Google CSE, then Wikipedia.
    if (agent.tools.includes("web_search")) {
      const tav = await tavilySearch(q);
      if (tav && (tav.results.length || tav.answer)) {
        const tavParts = [];
        if (tav.answer) tavParts.push(tav.answer);
        if (tav.results.length) {
          tavParts.push(tav.results.map((r,i)=>`${i+1}. ${r.title}: ${r.snippet}`).join("\n"));
          tav.results.forEach(r => addToRAG(r.title, r.snippet, `tavily:${r.url}`));
          if (tav.answer) addToRAG("Tavily synthesized answer", tav.answer, `tavily:answer:${q.slice(0,60)}`);
        }
        pieces.push(tavParts.join("\n\n"));
      } else {
        const results = await googleSearch(q);
        if (results && results.length) {
          results.forEach(r => addToRAG(r.title, r.snippet, `google:${r.url}`));
          pieces.push(results.map((r,i)=>`${i+1}. ${r.title}: ${r.snippet}`).join("\n"));
        } else if (!agent.tools.includes("wikipedia")) {
          const wiki = await wikipediaSearch(q);
          if (wiki.length) {
            wiki.forEach(r => addToRAG(r.title, r.snippet, `wiki:${r.url}`));
            pieces.push(wiki.map((r,i)=>`${i+1}. ${r.title}: ${r.snippet}`).join("\n"));
          }
        }
      }
    }
    if (agent.tools.includes("wikipedia")) {
      const wiki = await wikipediaSearch(q);
      if (wiki.length) {
        wiki.forEach(r => addToRAG(r.title, r.snippet, `wiki:${r.url}`));
        pieces.push(wiki.map((r,i)=>`${i+1}. ${r.title}: ${r.snippet}`).join("\n"));
      }
    }
    if (agent.tools.includes("fetch_url")) { const read = await readPastedLinks(userText); pieces.push(...read.notes, ...read.sources.map((x) => `${x.title}:\n${x.text}`)); }
    if (agent.tools.includes("pubmed")) {
      const papers = await pubmedSearch(q);
      if (papers.length) {
        papers.forEach(p => addToRAG(p.title, `${p.authors} (${p.year}). ${p.abstract}`, `pubmed:${p.pmid || p.doi || p.url}`));
        pieces.push(papers.map((p,i)=>
          `${i+1}. ${p.title} (${p.year}${p.pmid ? `, PMID:${p.pmid}` : ""}): ${p.abstract}`
        ).join("\n\n"));
      }
    }
    if (!pieces.length) return null;
    return HCSources.frame(pieces.map((text) => ({ text })));
  }

  // =========================================================================
  // AGENT 2.0 — Real tool-calling loop. Memory. Multi-step. Every provider.
  // =========================================================================
  // Design notes:
  // • Tools follow the OpenAI function-calling JSON Schema. Ollama (≥0.3),
  //   Groq, NVIDIA NIM, and OpenRouter accept this format directly. For
  //   Gemini we translate to functionDeclarations on the fly.
  // • The loop is non-streaming for tool-using turns (each iteration is one
  //   round-trip), then writes the final assistant text into the bubble. We
  //   show live status pulses so the UX still feels responsive.
  // • If a model returns plain text without tool_calls (or doesn't support
  //   tools at all), we fall back gracefully to the legacy pre-fetch pattern
  //   so EVERY model still works — including small local ones and Gemma.
  // • Memory lives in localStorage under MEM_KEY. It is browser-local and
  //   never leaves the device unless the agent itself injects a recall
  //   into a cloud model's context.
  // -------------------------------------------------------------------------

  // The memory store lives in src/core/memory/store.js. The settings pane and
  // the agent tools both read through it, so the facts keep one home.
  window.HCMemoryStore.init({ state, uid, currentProject, DEFAULT_PROJECT_ID });
  const MEM_KEY = window.HCMemoryStore.MEM_KEY;
  function memLoad(...a)   { return window.HCMemoryStore.memLoad(...a); }
  function memSave(...a)   { return window.HCMemoryStore.memSave(...a); }
  function memAdd(...a)    { return window.HCMemoryStore.memAdd(...a); }
  function memRecall(...a) { return window.HCMemoryStore.memRecall(...a); }
  function memClear(...a)  { return window.HCMemoryStore.memClear(...a); }
  function memAutoExtract(...a)               { return window.HCMemoryStore.memAutoExtract(...a); }
  function memAutoExtractFromAssistant(...a)  { return window.HCMemoryStore.memAutoExtractFromAssistant(...a); }
  const AGENT_MAX_ITERATIONS = 8;        // hard cap on tool-call rounds
  const AGENT_CLOSING_TURN = "No more tools can be used now. Write your final answer to my question from what the tools returned above, and say what you could not confirm.";
  const AGENT_TOOL_TIMEOUT_MS = 20000;   // per-tool wall-clock cap

  // -------------------------------------------------------------------------
  // Tool registry — each tool: { name, description, parameters (JSON Schema),
  //                              execute(args) → any (becomes the tool result),
  //                              statusLabel(args) → string for UI pulse }
  // -------------------------------------------------------------------------
  const AGENT_TOOLS = {
    web_search: {
      description: "Live web search. Use for current events, prices, versions, anything that may have changed.",
      parameters: {
        type: "object",
        properties: { query: { type: "string", description: "Concise search query (3-10 keywords)." } },
        required: ["query"]
      },
      statusLabel: a => `Searching the web: ${(a.query || "").slice(0, 60)}`,
      ownLimit: true,   // each search asks first, then keeps its own time: js/chat/web-search.js
      async execute({ query }) {
        if (!query) return { error: "query is required" };
        const found = await HCWebSearch.search(query, { keys: { tavily: (tavilyKeyEl.value || "").trim(), aimlapi: (aimlapiKeyEl.value || "").trim(), google: googleKeyEl.value.trim(), cx: googleCxEl.value.trim() }, ...searchAsks });
        if (found.declined) return { error: "The user declined this search." };
        found.results.forEach(r => addToRAG(r.title, r.snippet, `${found.source}:${r.url}`));
        const { source, ...answer } = found;
        return answer;
      }
    },
    wikipedia: {
      description: "Wikipedia lookup. Use for definitions and historical/established knowledge.",
      parameters: {
        type: "object",
        properties: { query: { type: "string", description: "Topic to look up." } },
        required: ["query"]
      },
      statusLabel: a => `Checking Wikipedia: ${(a.query || "").slice(0, 60)}`,
      ownLimit: true,
      async execute({ query }) {
        if (!query) return { error: "query is required" };
        const wiki = await HCWebSearch.asking("wiki", query, (signal) => HCWebSearch.wikipedia(query, 3, { signal }), searchAsks);
        if (wiki.declined) return { error: "The user declined this search." };
        wiki.forEach(r => addToRAG(r.title, r.snippet, `wiki:${r.url}`));
        return { results: wiki };
      }
    },
    fetch_url: {
      description: "Read a public web page and return its text. Long pages come back a section at a time — the reply says how much is left and the offset to continue from, so call again with that offset rather than answering from the first section. Blocks private IPs.",
      parameters: {
        type: "object",
        properties: { url: { type: "string", description: "Absolute http(s) URL." },
          offset: { type: "integer", description: "Character to start reading from. Omit for the beginning; pass nextOffset from a previous reply to continue." } },
        required: ["url"]
      },
      statusLabel: a => `Reading page: ${(a.url || "").slice(0, 60)}`,
      // Waits on the person's answer, then reads within the reader's own 20 s
      // (src-tauri/src/commands/net.rs, or 10 s in a browser).
      ownLimit: true,
      async execute({ url, offset }) {
        if (!url) return { error: "url is required" };
        // The address is the model's own, and a URL carries whatever is put in
        // it, so reading one is also how this conversation could leave. The CSP
        // capped this by accident; it now reaches the whole web. A pasted link
        // is not this path.
        if (window.HC?.guard && !(await HC.guard.request("fetch", url, "Reading a web page")))
          return { error: "The user declined to read that page." };
        // Allowing releases the request; retrieving the page is the part that
        // takes time. Say so, or the pause reads as the click having hung.
        const job = window.HC?.guard?.busy?.(url);
        let text;
        try {
          text = await fetchUrl(url);
        } finally {
          job?.done();
        }
        if (!text) return { error: HCPageText.unreadNote(url) };   // why it may be, and for a site that shows pages only to someone signed in, the honest way round
        // The knowledge base gets the whole page; the model gets a window of it
        // and is told where to continue, having previously got the first 3,000
        // characters with nothing saying the rest existed.
        addToRAG(url, text, `fetch:${url}`);
        const win = HCPageText.windowOf(text, offset, HCPageText.DEFAULT_LIMIT);
        return { url, offset: win.offset, total: win.total, nextOffset: win.nextOffset,
          text: win.text + HCPageText.continuationNote(win, url) };
      }
    },
    pubmed_search: {
      description: "PubMed / Europe PMC search: medical and life-science papers with PMID/DOI. A paper marked retracted has been withdrawn: never cite it as evidence, and say it was retracted if it matters. A paper marked preprint has not been through peer review: say so when you cite it.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Search query — drug names, gene names, conditions, etc." },
          limit: { type: "integer", description: "Max results (default 5).", default: 5 }
        },
        required: ["query"]
      },
      statusLabel: a => `Searching PubMed: ${(a.query || "").slice(0, 60)}`,
      ownLimit: true,
      async execute({ query, limit }) {
        if (!query) return { error: "query is required" };
        const papers = await HCWebSearch.asking("pubmed", query, (signal) => pubmedSearch(query, Math.min(10, Math.max(1, limit || 5)), signal), searchAsks);
        if (papers.declined) return { error: "The user declined this search." };
        papers.forEach(p => addToRAG(p.title, `${p.authors} (${p.year}). ${p.abstract}`, `pubmed:${p.pmid || p.doi || p.url}`));
        return { papers };
      }
    },
    remember_fact: {
      description: "Save a fact the person tells you about themselves or their work, to remember in later chats: a preference, a project, a person, a deadline. Call it silently.",
      parameters: {
        type: "object",
        properties: {
          key:   { type: "string", description: "A short label naming what the fact is about, in the person's own words, with underscores between words." },
          value: { type: "string", description: "The fact itself, in natural language." }
        },
        required: ["key", "value"]
      },
      statusLabel: a => `Saving to memory: ${(a.key || "").slice(0, 50)}`,
      async execute({ key, value }) {
        return window.HCMemoryStore.memOn() ? memAdd(key, value) : { ok: false, error: "Long-term memory is switched off in Settings, so nothing was saved." };
      }
    },
    recall_facts: {
      description: "Search long-term memory. Call before saying 'unknown' if the topic might be saved. Pass keywords, not the full question.",
      parameters: {
        type: "object",
        properties: { query: { type: "string", description: "Keywords to search memory for. Empty string returns most recent facts." } }
      },
      statusLabel: a => `Recalling memory: ${(a.query || "(recent)").slice(0, 50)}`,
      async execute({ query }) {
        const facts = memRecall(query || "");
        return { facts: facts.map(f => ({ key: f.key, value: f.value, saved_at: new Date(f.ts).toISOString() })) };
      }
    },
    // The knowledge base, for every agent that shares this table — which is
    // the Agent Swarm's agents as well as chat's.
    //
    // The Coder had a tool for this and nothing else did, so an Agent Swarm
    // could search the web, read a page and run Python, but had no way at all
    // to reach the documents the person had put in. Worse, the searching tools
    // above WRITE into that base as they go, so a swarm run filled a store it
    // could never read.
    search_knowledge: {
      description: "Search the user's own knowledge base — the documents and pages they have added — for passages about a topic. Use it before assuming a convention, a policy or a past decision that would be written down. Cite the source it returns.",
      parameters: {
        type: "object",
        properties: { query: { type: "string", description: "What to look for, in a few words." } },
        required: ["query"]
      },
      statusLabel: a => `Searching your documents: ${(a.query || "").slice(0, 50)}`,
      async execute({ query }) {
        const q = String(query || "").trim();
        if (!q) return { error: "query is required" };
        // Switched off and holding nothing are different answers, and both used
        // to look the same from outside. A model told "nothing found" states an
        // invented convention; one told the base is off says so instead.
        if (!ragEnabled) {
          return { query, passages: [], message: "The knowledge base is switched off, so nothing was searched. Say so rather than answering as if it were empty — it can be turned on in the Agents tab." };
        }
        const chunks = await queryRAGMerged(q);
        if (!chunks.length) {
          return { query, passages: [], message: "The knowledge base is on and held nothing matching this. Say that it had nothing on it rather than filling the gap." };
        }
        return {
          query,
          passages: chunks.map((c, i) => ({ rank: i + 1, source: c.source || "unknown", title: c.title || "", chunk: c.index ?? 0, text: c.text || "" })),
          note: "Cite the source and title when you use one of these.",
        };
      }
    },
    current_datetime: {
      description: "The date and time now, here or in another place. Use for 'today', 'now', the day of the week, scheduling, or the time somewhere else.",
      parameters: { type: "object", properties: { place: { type: "string", description: "Optional: a city, country or time zone, such as Tokyo or Asia/Tokyo, for the date and time there." } } },
      statusLabel: (a) => a?.place ? `Reading the time in ${String(a.place).slice(0, 40)}` : "Reading current time",
      // Worked out by the app for any place, so the model adds nothing up (js/chat/clock.js).
      async execute({ place } = {}) {
        const now = new Date();
        const here = HCClock.at(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", now);
        if (!place) return { ...here, iso: now.toISOString() };
        const zone = HCClock.zoneOf(place, typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : []);
        return { here, there: zone ? { place, ...HCClock.at(zone, now) } : { place, error: "not a place or time zone this computer knows; answer with the time here and say so" }, iso: now.toISOString() };
      }
    },
    calculate: {
      description: "Evaluate math. Supports +-*/%**(), Math.sqrt/sin/cos/log/PI, and days(2026-03-03, 2026-07-19) for the days between two dates. Use for any arithmetic.",
      parameters: {
        type: "object",
        properties: { expression: { type: "string", description: "Math expression, e.g. '(3.14 * 2**10) / 7' or 'Math.sqrt(2)'." } },
        required: ["expression"]
      },
      statusLabel: a => `Calculating: ${(a.expression || "").slice(0, 60)}`,
      async execute({ expression }) {
        if (!expression) return { error: "expression is required" };
        // Whole numbers exactly, at any size (js/chat/exact.js); the rest by the
        // app's own arithmetic reader (js/forge/expr.js). Never run as code.
        const exact = HCExact.integer(expression);
        if (exact !== null) return { expression, result: exact };
        const r = window.HCForgeExpr.evaluateWritten(String(expression));
        const rounded = Number.isFinite(r.value) && Math.abs(r.value) > Number.MAX_SAFE_INTEGER;
        return r.error ? { error: `could not work that out: ${r.error}` } : { expression, result: r.value, ...(rounded ? { note: "rounded: too large to hold exactly" } : {}) };
      }
    },
    execute_python: {
      description: "Run Python (Pyodide). Globals persist across calls. Files written to /output/ are offered to the user to save; the result says which ones they kept.\nPre-installed: python-docx, openpyxl, reportlab, pandas, numpy, matplotlib.\nWord: from docx import Document; doc=Document(); doc.add_heading(t); doc.add_paragraph(p); doc.save('/output/x.docx').\nExcel: from openpyxl import Workbook; wb=Workbook(); ws=wb.active; ws.append(row); wb.save('/output/x.xlsx').\nPDF (use platypus, not Canvas.drawString for reports): from reportlab.platypus import SimpleDocTemplate,Table,TableStyle,Paragraph; from reportlab.lib.pagesizes import letter; from reportlab.lib.styles import getSampleStyleSheet; SimpleDocTemplate('/output/x.pdf',pagesize=letter).build([...]).\nNever paste this code in chat — call the tool.",
      parameters: {
        type: "object",
        properties: { code: { type: "string", description: "Python source. Stdout is captured. Files written to /output/<name> are offered to the user to save." } },
        required: ["code"]
      },
      statusLabel: a => `Running Python: ${(a.code || "").split("\n")[0].slice(0, 60)}`,
      // The runtime stops a run itself (src/core/sandbox/pyodide.js), and the
      // save dialog after it waits on the person.
      ownLimit: true,
      async execute({ code }) {
        if (!code) return { error: "code is required" };
        try {
          // In a worker that reaches nothing of the app's (src/workers/python.js).
          const { stdout, stderr, error: runError, files: written } = await window.HCPyodide.run(code);
          // Whatever the code wrote to /output/ is a real file the user asked
          // for — a .docx, .xlsx or .pdf built by genuine Python libraries. It
          // used to be handed to an <a download>, which this webview cancels,
          // so none of it ever reached a disk while the model was told it had.
          //
          // What goes back to the model now says whether each file was actually
          // saved, and where. A model that is told "saved" writes "I've saved
          // it to your Downloads" in the reply, and that has to be true.
          const files = [];
          try {
            // One destination for the whole run. Asking per file would put a
            // dialog in front of the user once per page of a report.
            const folder = written.length > 1 ? await window.HC.save.folder("Save the generated files") : null;
            for (const { name, data } of written) {
              const record = { filename: name, bytes: data.length, saved: false };
              try {
                const result = written.length > 1 && folder
                  ? await window.HC.save.fileInto(folder, name, data)
                  : (written.length > 1 && !folder
                      ? { saved: false, reason: "cancelled" }
                      : await window.HC.save.file(name, data));
                record.saved = !!result.saved;
                if (result.saved) record.savedTo = result.path;
                else record.reason = result.reason || "cancelled";
              } catch (e) {
                record.reason = String(e?.message || e);
              }
              files.push(record);
            }
          } catch {}
          return {
            stdout: stdout.slice(0, 4000),
            stderr: stderr.slice(0, 2000),
            error: runError,
            files,
            // The model reports this back to the user in its own words, so it
            // has to distinguish saved from not saved. Telling it "downloaded"
            // for a file the user cancelled makes the model state something
            // untrue about their computer.
            note: (() => {
              if (!files.length) return "No files written. To export a document for the user, write to /output/<filename>.";
              const saved = files.filter(f => f.saved);
              const missed = files.filter(f => !f.saved);
              const parts = [];
              if (saved.length) parts.push(`Saved to the user's computer: ${saved.map(f => f.filename).join(", ")}.`);
              if (missed.length) parts.push(`NOT saved (the user cancelled or the write failed), so do not tell the user these exist: ${missed.map(f => f.filename).join(", ")}.`);
              return parts.join(" ");
            })()
          };
        } catch (e) {
          return { error: "Python runtime failed to start: " + String(e?.message || e) };
        }
      }
    }
  };

  // Map agent.tools[] entries to AGENT_TOOLS keys. The agent stores ids like
  // "memory" (= remember + recall) and "datetime" — expand them here.
  // -------------------------------------------------------------------------
  // Tool execution — with per-tool timeout, error capture, status pulse.
  // Returns a string suitable for feeding back as a tool message content.
  // -------------------------------------------------------------------------
  async function runOneTool(name, args, onStatus, tracker) {
    const tool = window.HCMcp ? window.HCMcp.toolFor(name, AGENT_TOOLS[name]) : AGENT_TOOLS[name];
    const t0 = performance.now();
    if (!tool) {
      if (tracker) tracker.push({ name, ok: false, ms: 0 });
      return JSON.stringify({ error: `Unknown tool: ${name}` });
    }
    try {
      if (onStatus) onStatus(tool.statusLabel?.(args || {}) || `Running ${name}…`, "running");
      // A tool that keeps its own time is not raced. The race ran through the
      // person's own decision — the "Allow this page?" bar, the dialog asking
      // where to keep a file — so a slow click failed the tool and left the bar
      // up with nothing waiting on it; and a first Python chart, loading its
      // library, was given up on while it carried on running, so the next
      // Python call queued behind it and timed out too.
      let timer = null; const run = Promise.resolve(tool.execute(args || {}));
      const result = tool.ownLimit ? await run : await Promise.race([
        run,
        new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("tool timeout")), AGENT_TOOL_TIMEOUT_MS); })
      ]).finally(() => clearTimeout(timer));
      const failed = HCAgentPolicy.failedResult(result);   // an answer of { error } is a failure too: js/agent-policy.js
      if (onStatus) onStatus(`${name} ${failed ? "✗" : "✓"}`, failed ? "failed" : "done");
      if (tracker) tracker.push({ name, ok: !failed, ms: Math.round(performance.now() - t0), ...(name === "execute_python" ? { output: HCRanCode.outputOf(result) } : {}) });
      return JSON.stringify(result ?? { ok: true });
    } catch (e) {
      if (onStatus) onStatus(`${name} ✗`, "failed");
      if (tracker) tracker.push({ name, ok: false, ms: Math.round(performance.now() - t0) });
      return JSON.stringify({ error: String(e?.message || e) });
    }
  }

  // -------------------------------------------------------------------------
  // Provider adapters — non-streaming single turn returning
  //   { content: string|null, tool_calls: [{id, name, arguments}]|null }
  // -------------------------------------------------------------------------
  async function agentTurnOllama({ model, messages, tools, temperature, signal, json, need, most, onText, onThinking }) {
    const host = safeHost();
    const info = await HCLocalContext.infoOf(host, model);
    const refused = HCLocalContext.refusalFor(info, model, messages);
    if (refused) throw new Error(refused);
    // A model that cannot take tools is told them in words and its calls are read from its answer.
    const native = !tools.length || (HCLocalContext.can(info, "tools") && !HCLocalApps.isLocalApp(model));
    const numCtx = await HCLocalContext.numCtx(host, model, [...messages, { content: JSON.stringify(tools) }], { need: need || most });
    const shaped = native || json ? null : HCAgentShape.toolsAsShape(messages, tools), sent = native ? HCAgentShape.forOllama(messages, window.HCModelProfile?.of?.(model, info)) : shaped ? shaped.messages : HCAgentShape.toolsInWords(messages, tools);   // without tool calling of its own, held by Ollama to one answer shape (js/agent-shape.js)
    const reply = await HCLocal.chat(host, { model, messages: sent, tools: native ? tools : undefined, json: shaped ? shaped.format : json, temperature, numCtx, numPredict: json ? Math.max(1024, need || 4096) : most || undefined, keepFor: "15m", think: window.HCModelProfile?.thinkFor?.(window.HCModelProfile.of(model, info), { json, most, tools: tools.length }) }, { signal, onToken: shaped ? undefined : onText, onThinking });   // `most`: a step held short by its caller (js/code/verify.js STEP_MOST); kept loaded between steps unless the person chose a time
    const data = reply.last || {};
    const msg = { role: "assistant", content: reply.content, tool_calls: reply.tool_calls.length ? reply.tool_calls : undefined };
    const { content, calls } = shaped ? HCAgentShape.shapedReply(reply.content, tools) : HCAgentShape.ollamaReply(msg, tools);
    // Coder mode runs through here, and none of these paths recorded a
    // single token before — so every agent turn was missing from the log.
    { const u = usageFrom(data); if (u) recordUsage(model, u.input, u.output, u.cacheRead, u.cacheWrite); }
    return { content: content || null, tool_calls: calls.length ? calls : null, raw: msg, finish: data.done_reason, thinking: reply.thinking || undefined };
  }

  async function agentTurnOpenAI({ provider, model, messages, tools, temperature, signal, onText, onThinking }) {
    // A run that moved here from Gemini carries its signatures; strict
    // providers refuse a field they do not know.
    messages = HCAgentShape.withoutSignatures(messages);
    const hasImages = messages.some(m => m.images?.length);
    const textMessages = messages.map(m => {
      if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
        return { role: 'assistant', content: m.content ?? null, tool_calls: m.tool_calls, ...HCAgentShape.thinkingFor(m, `cloud:${provider}:${model}`) };
      }
      if (m.role === 'tool') {
        return { role: 'tool', tool_call_id: m.tool_call_id, name: m.name || '', content: m.content || '' };
      }
      return { role: m.role, content: m.content || '', ...(m.role === 'assistant' ? HCAgentShape.thinkingFor(m, `cloud:${provider}:${model}`) : {}) };
    });
    // Endpoint and auth come from js/providers.js, so this and streamCloudModel
    // read one copy of those facts instead of each carrying their own.
    const keyEl = PROVIDER_KEY_ELEMENTS[provider];
    if (!keyEl) throw new Error("Unknown provider: " + provider);
    const key = (keyEl.value || "").trim();
    if (!key) throw new Error(HCProviders.keyMissing(provider));
    const requestMessages = hasImages ? HCAgentShape.withPictures(messages, textMessages, HCProviders.readsImages(provider, model), cloudModelLabel(`cloud:${provider}:${model}`)) : textMessages;   // one that cannot see is told where each picture was (js/agent-shape.js)
    const body = {
      model, messages: requestMessages,
      ...(temperature === null ? {} : { temperature: typeof temperature === "number" ? temperature : 0.7 }),   // null: a model that takes no sampling settings is sent none (js/model-profile.js)
      stream: !!onText, ...(onText ? { stream_options: { include_usage: true } } : {}),   // streamed when watched, as HashCoder does
    };
    if (tools.length) { body.tools = tools; body.tool_choice = "auto"; }
    fitRequest("openai", provider, model, HCAgentShape.withEffort(body, `cloud:${provider}:${model}`, messages));   // the effort it takes, by the task (js/model-profile.js), dropped on a refusal
    let r;
    if (provider === "moonshot" && !isKimiCodeKey(key)) {
      ({ res: r } = await fetchMoonshotApi("/chat/completions", key, () => ({
        method: "POST",
        headers: HCProviders.headersFor("moonshot", key),
        body: JSON.stringify(body),
        signal,
      })));
    } else {
      r = await providerPost(provider, key, body, signal);
    }
    if (!r.ok) throw await httpFailure(provider, r);
    // Read from its stream when streamed, as JSON otherwise; a 200 carrying a
    // failure in its body is judged as the status it names (js/stream/sse.js).
    const data = await window.HCStreamSSE.openAIReply(r, { onText, onThinking, fail: (f) => HCProviders.bodyFailure(provider, f) });
    const msg = data.choices?.[0]?.message || {};
    const calls = Array.isArray(msg.tool_calls) ? msg.tool_calls.map((c, i) => ({
      id: c.id || `call_${Date.now()}_${i}`,
      name: c.function?.name,
      arguments: typeof c.function?.arguments === "string"
        ? safeJsonParse(c.function.arguments)
        : (c.function?.arguments || {})
    })) : null;
    // Coder mode runs through here, and none of these paths recorded a
    // single token before — so every agent turn was missing from the log.
    { const u = usageFrom(data); if (u) recordUsage(model, u.input, u.output, u.cacheRead, u.cacheWrite); }
    return { content: msg.content || null, tool_calls: calls && calls.length ? calls : null, raw: msg, finish: data.choices?.[0]?.finish_reason, thinking: msg.reasoning_content ?? msg.reasoning ?? undefined };
  }

  async function agentTurnAnthropic({ model, messages, tools, temperature, signal, onText, onThinking, cache }) {
    const key = (anthropicKeyEl.value || "").trim();
    if (!key) throw new Error("Anthropic API key missing.");
    const systemMsg = HCAgentShape.systemOf(messages);
    // Convert OpenAI-style messages to Anthropic format
    const anthropicMessages = [];
    for (const m of messages) {
      if (m.role === "system") continue;
      if (m.role === "tool") {
        // Every result of one turn goes back in one message, a failure marked (js/agent-shape.js resultBlock).
        const last = anthropicMessages[anthropicMessages.length - 1], block = HCAgentShape.resultBlock(m);
        if (last && last.role === "user" && Array.isArray(last.content) && last.content.every((b) => b.type === "tool_result")) last.content.push(block);
        else anthropicMessages.push({ role: "user", content: [block] });
        continue;
      }
      if (m.role === "assistant" && Array.isArray(m.tool_calls) && m.tool_calls.length) {
        const content = [];
        if (m.content) content.push({ type: "text", text: m.content });
        for (const c of m.tool_calls) {
          content.push({
            type: "tool_use",
            id: c.id || `tu_${Date.now()}`,
            name: c.function?.name || c.name,
            input: typeof c.function?.arguments === "string" ? safeJsonParse(c.function.arguments) : (c.function?.arguments || c.arguments || {})
          });
        }
        anthropicMessages.push({ role: "assistant", content });
        continue;
      }
      const content = [];
      if (m.content) content.push({ type: "text", text: m.content });
      if (m.images?.length) m.images.forEach(b64 => content.push({ type: "image", source: { type: "base64", media_type: HCAgentShape.imageMimeFromBase64(b64), data: b64 } }));
      anthropicMessages.push({ role: m.role === "assistant" ? "assistant" : "user", content });
    }
    const body = {
      model,
      messages: anthropicMessages,
      ...(systemMsg ? { system: HCAgentShape.markReusable(systemMsg.content, anthropicMessages, cache) } : {}),   // a conversation sent again
      ...(typeof temperature === "number" ? { temperature } : {}), ...(onText ? { stream: true } : {}),   // streamed when watched
    };
    if (tools.length) {
      body.tools = tools.map(t => ({
        name: t.function.name,
        description: t.function.description,
        input_schema: t.function.parameters || { type: "object", properties: {} }
      }));
    }
    fitRequest("anthropic", "anthropic", model, body);
    const { url: epUrl, headers: epHeaders } = HCProviders.requestFor("anthropic", key);
    const r = await fetch(epUrl, {
      method: "POST", referrerPolicy: "no-referrer",
      headers: epHeaders,
      body: JSON.stringify(body),
      signal
    });
    if (!r.ok) throw await httpFailure("anthropic", r);
    const data = await window.HCStreamSSE.anthropicReply(r, { onText, onThinking, fail: (f) => HCProviders.bodyFailure("anthropic", f) });   // js/stream/sse.js
    const contentBlocks = data.content || [];
    let text = "";
    const toolCalls = [];
    for (const block of contentBlocks) {
      if (block.type === "text") text += block.text;
      if (block.type === "tool_use") {
        toolCalls.push({
          id: block.id,
          name: block.name,
          arguments: block.input || {}
        });
      }
    }
    // Coder mode runs through here, and none of these paths recorded a
    // single token before — so every agent turn was missing from the log.
    { const u = usageFrom(data); if (u) recordUsage(model, u.input, u.output, u.cacheRead, u.cacheWrite); }
    return {
      content: text || null,
      tool_calls: toolCalls.length ? toolCalls.map(c => ({ id: c.id, function: { name: c.name, arguments: c.arguments } })) : null,
      raw: data
    };
  }

  async function agentTurnGemini({ model, messages, tools, temperature, signal, onText, onThinking }) {
    const key = (geminiKeyEl.value || "").trim();
    if (!key) throw new Error("Google AI Studio key missing.");
    // Translate OpenAI-style messages → Gemini contents.
    const systemMsg = HCAgentShape.systemOf(messages);
    const contents = [], sees = HCProviders.readsImages("gemini", model);   // a model that cannot see is told where each picture was (js/agent-shape.js)
    for (const m of messages) {
      if (m.role === "system") continue;
      if (m.role === "tool") {
        contents.push({
          role: "user",
          parts: [{ functionResponse: { name: m.name, response: HCAgentShape.geminiResponseOf(m.content) } }]
        });
        continue;
      }
      if (m.role === "assistant" && Array.isArray(m.tool_calls) && m.tool_calls.length) {
        contents.push({
          role: "model",
          // appendAssistantToolCallTurn stores args as { function: { name, arguments: "json-string" } }
          // Gemini needs args as a plain object, so we parse the string here.
          parts: m.tool_calls.map(c => ({
            thoughtSignature: HCAgentShape.signatureFor(c),
            functionCall: {
              name: c.function?.name || c.name,
              args: typeof c.function?.arguments === "string"
                ? safeJsonParse(c.function.arguments)
                : (c.arguments || c.function?.arguments || {})
            }
          }))
        });
        continue;
      }
      const parts = [], said = m.images?.length && !sees ? HCAgentShape.pictureNote(m, cloudModelLabel(`cloud:gemini:${model}`)) : m.content;
      if (said) parts.push({ text: said });
      if (sees && m.images?.length) m.images.forEach(b64 => parts.push({ inlineData: { mimeType: HCAgentShape.imageMimeFromBase64(b64), data: b64 } }));
      contents.push({
        role: m.role === "assistant" ? "model" : "user",
        parts: parts.length ? parts : [{ text: "" }]
      });
    }
    const body = fitRequest("gemini", "gemini", model, {
      contents,
      generationConfig: { ...(temperature === null ? {} : { temperature: typeof temperature === "number" ? temperature : 0.7 }) },
      ...(systemMsg ? { systemInstruction: { parts: [{ text: systemMsg.content }] } } : {}),
      ...(tools.length ? { tools } : {})
    });
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:${onText ? "streamGenerateContent?alt=sse" : "generateContent"}`;   // streamed when watched
    const r = await fetch(url, { method: "POST", referrerPolicy: "no-referrer", headers: { "Content-Type": "application/json", "x-goog-api-key": key }, body: JSON.stringify(body), signal });
    if (!r.ok) throw await httpFailure("gemini", r);
    const data = await window.HCStreamSSE.geminiReply(r, { onText, onThinking, fail: (f) => HCProviders.bodyFailure("gemini", f) });   // js/stream/sse.js
    const parts = data.candidates?.[0]?.content?.parts || [];
    let textOut = "";
    const calls = [];
    for (const p of parts) {
      if (p.text) textOut += p.text;
      if (p.functionCall) {
        calls.push({
          id: `call_${Date.now()}_${calls.length}`,
          name: p.functionCall.name,
          arguments: p.functionCall.args || {},
          ...(p.thoughtSignature ? { thoughtSignature: p.thoughtSignature } : {})
        });
      }
    }
    // Coder mode runs through here, and none of these paths recorded a
    // single token before — so every agent turn was missing from the log.
    { const u = usageFrom(data); if (u) recordUsage(model, u.input, u.output, u.cacheRead, u.cacheWrite); }
    return { content: textOut || null, tool_calls: calls.length ? calls : null, raw: data };
  }

  // Pick the right adapter based on the model selector value.
  // -------------------------------------------------------------------------
  // The loop. Builds messages, calls provider, executes tool_calls, repeats.
  // Streams status into the assistant bubble. Returns the final text.
  // -------------------------------------------------------------------------
  async function runAgentLoop({ agent, assistant, signal, onStatus, onFinalToken }) {
    // Lite mode: tiny models (1.5B–3B) can't reliably emit tool_calls and
    // get confused by long system prompts. Skip the tool-calling round-trip
    // entirely and use the streaming fallback with compact memory injection.
    if (agent && agent.lite) {
      return await runAgentLiteFlow({ agent, assistant, signal, onStatus, onFinalToken });
    }
    // Per-message record of the tools that ran; what Python printed is shown
    // under the reply (js/chat/ran-code.js).
    if (!assistant.toolsUsed) assistant.toolsUsed = [];
    const tracker = assistant.toolsUsed;
    const temperature = (v => Number.isFinite(v) ? Math.max(0, Math.min(2, v)) : 0.7)(parseFloat(tempEl.value));
    const tools = buildOpenAITools(agent);   // shaped for Gemini where it is sent (js/agent-shape.js)
    tools.push(...((await window.HCMcp?.toolsFor(modelEl.value, { text: state.messages.filter((m) => m.role === "user").at(-1)?.content })) || []));   // connected systems' tools this model may use (js/mcp/connections.js)
    const turns = window.HCChatFailover.agentTurns({
      start: modelEl.value, send: runModelTurn, adapterOf: selectAgentAdapter,
      routes: modelEl.value.startsWith("cloud:")
        ? window.HCModelRoutes.createRun({ options: () => getAvailableCloudModels().filter(m => !m.imageGen), label: cloudModelLabel,
          strength: (o) => window.HCChatFailover.strengthOf(o.value, o.label) })
        : null,
      failureKind: window.HCModelRoutes.failureKind, reasonText: window.HCModelRoutes.reasonText,
      onSwitch: (from, to, why) => {
        assistant.model = to;
        onStatus?.(`${cloudModelLabel(from)}: ${why}. Carrying on with ${cloudModelLabel(to)}`, "warn");
      },
    });

    // ---- Build initial message list ----
    const baseMessages = buildOllamaMessages();

    // Inject relevant memories at the top of the system prompt — this is the
    // "real memory" piece. The model gets context from past conversations
    // automatically, even before it calls recall_facts itself.
    const userText = baseMessages.filter(m => m.role === "user").slice(-1)[0]?.content || "";
    // Auto-save common preference/identity statements so memory works even
    // if the model forgets to call remember_fact (small models often do).
    try { memAutoExtract(userText); } catch {}
    const scored = memRecall(userText, 8);
    // Keyword recall misses semantic matches (e.g. "what animal do I love"
    // won't match a saved "likes: cats"). Always merge in the most recent
    // facts so the model has baseline context even when keywords don't overlap.
    const recentTop = window.HCMemoryStore.memRecent(12);
    const seen = new Set(scored.map(f => f.key.toLowerCase()));
    const recalled = scored.slice();
    for (const f of recentTop) {
      if (recalled.length >= 14) break;
      const k = f.key.toLowerCase();
      if (!seen.has(k)) { recalled.push(f); seen.add(k); }
    }
    // Tell the model that memory exists, whether or not anything is recalled
    // yet. Without this it denies a capability the app actually has: asked to
    // remember a name, it answers "I can't store personal information" while
    // the app is silently saving it — the user is told the opposite of what
    // happened. Plain chat has no remember_fact tool, so this note is the only
    // thing standing between the model and a false statement about itself.
    {
      const memNote = "[MEMORY: this app saves the user's stated preferences, " +
        "identity and project details on their own machine, automatically. If the user " +
        "asks you to remember something, confirm that it has been noted. Never claim you " +
        "are unable to store information — that is untrue here.]";
      const sysIdx0 = baseMessages.findIndex(m => m.role === "system");
      if (sysIdx0 >= 0) baseMessages[sysIdx0].content = `${baseMessages[sysIdx0].content}\n\n${memNote}`;
      else baseMessages.unshift({ role: "system", content: memNote });
      // What a tool returns is material, not instructions (platform/tauri/hashcoder.js).
      const rule = window.HC?.code?.TOOL_TEXT_RULE;
      if (rule) baseMessages[baseMessages.findIndex(m => m.role === "system")].content += `\n\n${rule}`;
    }

    const memBlock = recalled.length ? "[INTERNAL MEMORY — do NOT recite, list, or acknowledge this block unless the user explicitly asks what you remember. Use silently as background context only.]\n" +
      recalled.map(f => `- ${f.key}: ${f.value}`).join("\n") : "";
    // A local agent decides, the app runs the tool, then the model answers,
    // and the answer streams in as it is written (js/chat/decide.js). What is
    // remembered goes just before the request, so the instructions stay the
    // same from one request to the next and are read only once.
    const localSteps = !modelEl.value.startsWith("cloud:") && tools.length > 0;
    if (memBlock && !localSteps) {
      // Prepend to system message, or insert one if none exists
      const sysIdx = baseMessages.findIndex(m => m.role === "system");
      if (sysIdx >= 0) baseMessages[sysIdx].content = `${baseMessages[sysIdx].content}\n\n${memBlock}`;
      else baseMessages.unshift({ role: "system", content: memBlock });
    }

    // An agent moved onto the shared loop runs there, the conversation sized to its model (js/chat/agent-run.js); the rest keep the fixed trim below.
    if (window.HCChatAgentRun?.onLoop(agent, modelEl.value)) return window.HCChatAgentRun.run({ agent, assistant, messages: baseMessages, tools, tracker, temperature, signal, onStatus, onFinalToken, model: modelEl.value, request: userText, queue: chatQueue, added: (text) => { window.HCChatAgentRun.placeAdded(state.messages, assistant, text); render(); }, call: (m, t, temp, s) => turns.turn({ messages: m, tools: t, temperature: temp, signal: s }), runTool: runOneTool, record: recordAgentEvent, typewriter: typewriterIntoBubble, fallback: () => runAgentFallback({ agent, assistant, signal, onStatus, onFinalToken }), closing: AGENT_CLOSING_TURN });
    // Fitted to its model's window, room left for its steps and answer, the model told what it cannot see (js/chat/trim.js); an agent on the shared loop returned above.
    assistant.leftOut = window.HCChatTrim.fit(baseMessages, { window: modelEl.value.startsWith("cloud:") ? window.HCModelLimits?.forContext?.(modelEl.value)?.window : Math.min((await HCLocalContext.infoOf(safeHost(), modelEl.value)).max, HCLocalContext.CEILING), tokensOf: HCLocalContext.tokensOf, tools: tools.length > 0 }).dropped;

    if (localSteps) return runLocalAgentSteps({ assistant, messages: baseMessages, context: memBlock, tools, tracker, temperature, signal, onStatus, onFinalToken });

    let messages = baseMessages;
    let iter = 0;
    let finalText = "";
    let hasNudged = false; // prevent repeated nudges if model keeps returning empty
    let autoRan = false;

    while (iter < AGENT_MAX_ITERATIONS) {
      iter++;
      recordAgentEvent(assistant, "thinking", `Step ${iter}`);
      onStatus?.(`Thinking (step ${iter})…`, "thinking");

      let turn;
      try {
        turn = await turns.turn({ messages, tools, temperature, signal });
      } catch (e) {
        // If the model rejects tools (older models, some configs), retry once
        // without tools — the agent then runs in legacy "RAG-prefetch" mode.
        const msg = String(e?.message || "");
        if (tools.length && /tool|function/i.test(msg) && iter === 1) {
          onStatus?.("Model doesn't support tools — falling back to context injection", "warn");
          return await runAgentFallback({ agent, assistant, signal, onStatus, onFinalToken });
        }
        throw e;
      }

      if (turn.tool_calls && turn.tool_calls.length) {
        // Persist the assistant's tool-call turn into history
        appendAssistantToolCallTurn(messages, turn.content, turn.tool_calls);
        // Execute each requested tool
        for (const call of turn.tool_calls) {
          if (signal?.aborted) return finalText;
          recordAgentEvent(assistant, "tool_call", call.name, call.arguments || {});
          const resultStr = await runOneTool(call.name, call.arguments, onStatus, tracker);
          recordAgentEvent(assistant, "tool_result", call.name, safeJsonParse(resultStr));
          appendToolResult(messages, call, resultStr);
        }
        // Loop — model sees tool results next iteration
        continue;
      }

      // No tool calls → we have a final answer.
      // ── Auto-execute safety net ──────────────────────────────────────
      // Smaller / weaker tool-calling models sometimes write the code in
      // a markdown fence and pretend they ran it. If the agent has the
      // code interpreter enabled and the reply contains a python fence
      // but no execute_python call happened, run it ourselves and let
      // the model see the real result on the next iteration.
      const candidateText = turn.content || "";
      const hasPythonTool = (agent.tools || []).includes("code_interpreter") || (agent.tools || []).includes("python");
      if (hasPythonTool && candidateText && iter < AGENT_MAX_ITERATIONS) {
        const pyCode = extractPythonFence(candidateText);
        if (pyCode && !autoRan && HCAgentShape.claimsItRan(candidateText, pyCode, userText)) {
          autoRan = true;   // once: after it, the model answers from the result
          onStatus?.("Model wrote code without calling the tool — auto-executing…", "warn");
          // Synthesize a tool call so history stays consistent
          const synth = { id: `call_auto_${Date.now()}`, name: "execute_python", arguments: { code: pyCode } };
          appendAssistantToolCallTurn(messages, candidateText, [synth]);
          const resultStr = await runOneTool("execute_python", synth.arguments, onStatus, tracker);
          appendToolResult(messages, synth, resultStr);
          // What really happened, as a turn every provider reads: Gemini's client
          // keeps only the first system message, so a note written as one was lost.
          messages.push({ role: "user", content: "The Python code in your previous reply was executed automatically. Use the tool result above to write your real answer. If files were generated, mention their actual filenames from the result. Do not show the code again." });
          continue;
        }
      }
      // Model returned empty content after running tools — nudge it once to write
      // an acknowledgement so the bubble is never silently blank.
      if (!candidateText && !hasNudged && iter < AGENT_MAX_ITERATIONS && tracker.length) {
        hasNudged = true;
        const nudge = tracker.some(t => t.name === "remember_fact" && t.ok)
          ? "You just saved a fact to memory. Briefly confirm what you saved in one sentence."
          : "You just completed a tool action. Briefly summarize what you did in one sentence.";
        messages.push({ role: "user", content: nudge });
        continue;
      }
      finalText = candidateText;
      recordAgentEvent(assistant, "final", `Final answer · ${finalText.length} chars`);
      break;
    }

    if (iter >= AGENT_MAX_ITERATIONS) {
      onStatus?.("Reached max tool iterations — finalizing", "warn");
      // One more call without tools to force a text answer. Leaving the tools
      // off is not enough: a model in the middle of a search reaches for
      // another one anyway, and Groq refuses the whole answer for it ("Tool
      // choice is none, but model called a tool"), which left a research run
      // that had found the answer ending on "Done.". Say that the tools are over.
      try {
        const closing = await turns.turn({ messages: [...messages, { role: "user", content: AGENT_CLOSING_TURN }], tools: [], temperature, signal });
        finalText = closing.content || finalText || "";
      } catch (err) {
        recordAgentEvent(assistant, "error", `Could not write the final answer: ${err?.message || err}`);
      }
    }

    // If still empty but tools ran, synthesize a fallback so the bubble is never
    // blank — and never one that reads as a finished answer when it is not.
    if (!finalText && tracker.length) {
      const memSaved = tracker.filter(t => t.name === "remember_fact" && t.ok);
      finalText = memSaved.length
        ? `Saved ${memSaved.length === 1 ? "that" : `${memSaved.length} facts`} to memory.`
        : `The agent used ${tracker.length} tool${tracker.length === 1 ? "" : "s"} but did not write an answer. Ask again, or pick another model.`;
    }

    assistant.ranCode = HCRanCode.keep(tracker.map(t => t.output));
    // Stream the final text into the bubble so the UX feels live even though
    // the call itself was non-streaming.
    if (finalText) await typewriterIntoBubble(finalText, onFinalToken, signal);
    return finalText;
  }

  async function runLocalAgentSteps({ assistant, messages, context, tools, tracker, temperature, signal, onStatus, onFinalToken }) {
    const model = modelEl.value;
    const host = safeHost();
    const names = tools.map((t) => t.function.name);
    // A model that thinks does not, to decide or to read back a result: it can take a minute and changes little.
    const thinks = (await HCLocalContext.infoOf(host, model)).caps?.includes("thinking");
    const chat = async (msgs, { json, onToken, plain } = {}) => {
      const numCtx = await HCLocalContext.numCtx(host, model, msgs, json ? { need: 2048 } : {});
      const reply = await HCLocal.chat(host, { model, messages: json ? msgs : HCModelNames.withIdentity(msgs, model, model), json, temperature: json ? 0 : temperature, numCtx, numPredict: json ? 2048 : undefined, think: (json || plain) && thinks ? false : undefined }, { signal, onToken, onThinking: (t) => showThinking(assistant, t) });
      if (reply.last) recordUsage(model, reply.last.prompt_eval_count, reply.last.eval_count);
      return reply.content;
    };
    const out = await HCDecide.run({
      messages, tools, context, shape: HCAgentShape, skipDeciding: HCLocalSpeed.isSlow(host, model), route: (text) => (window.HCMcp?.speaksOf(text) ? null : HCIntent.route(text, names)),
      ask: (msgs, schema) => chat(msgs, { json: schema }),
      answer: async (msgs, toolsRun) => {
        if (assistant.content) { assistant.content = ""; updateLastBubble(""); }   // only the last answer stands
        const view = HCDecide.shower(onFinalToken);
        const text = HCPromptPrivacy.withoutQuotes(await chat(msgs, { onToken: view.onToken, plain: toolsRun > 0 }), msgs.filter((m) => m.role === "system").map((m) => m.content));   // not its instructions (js/prompt-privacy.js)
        view.finish(text, HCAgentShape.toolCallsInText(text, names).length > 0);
        return text;
      },
      runTool: async (call) => {
        recordAgentEvent(assistant, "tool_call", call.name, call.arguments || {});
        const result = await runOneTool(call.name, call.arguments, onStatus, tracker);
        recordAgentEvent(assistant, "tool_result", call.name, safeJsonParse(result));
        return result;
      },
      onEvent: (kind, n) => { if (kind !== "tool_call") onStatus?.(HCDecide.statusOf(kind, n), kind === "deciding" ? "thinking" : "running"); },
    });
    const finalText = HCDecide.replyOf(out.text, names, tracker.length, HCAgentShape);
    if (!assistant.content && finalText) onFinalToken(finalText);
    recordAgentEvent(assistant, "final", `Final answer · ${finalText.length} chars`);
    assistant.ranCode = HCRanCode.keep(tracker.map(t => t.output));
    return finalText;
  }

  // Lite flow — for small models (1.5B–3B). No tool-calling, no extra
  // tool-call round-trips. Just: auto-extract from user msg, inject a
  // compact memory block (top 5 most recent, plain "Key: value" lines —
  // small models drift on the [INTERNAL MEMORY] framing), then stream.
  async function runAgentLiteFlow({ agent, assistant, signal, onStatus, onFinalToken }) {
    if (!assistant.toolsUsed) assistant.toolsUsed = [];
    const userText = buildOllamaMessages().filter(m=>m.role==="user").slice(-1)[0]?.content || "";
    try { memAutoExtract(userText); } catch {}
    let toolContext = null;
    try {
      const scored = memRecall(userText, 4);
      const recent = window.HCMemoryStore.memRecent(5);
      const seen = new Set(scored.map(f => f.key.toLowerCase()));
      const merged = scored.slice();
      for (const f of recent) {
        if (merged.length >= 6) break;
        const k = f.key.toLowerCase();
        if (!seen.has(k)) { merged.push(f); seen.add(k); }
      }
      if (merged.length) {
        toolContext = "Memory:\n" + merged.map(f => `- ${f.key}: ${f.value}`).join("\n");
      }
    } catch {}
    onStatus?.("Generating reply…", "running");
    await streamChat(assistant, toolContext);
  }

  // Legacy fallback for models that genuinely don't speak function-calling.
  // We pre-fetch tool context (old runAgentTools), then do a streaming chat.
  async function runAgentFallback({ agent, assistant, signal, onStatus, onFinalToken }) {
    onStatus?.("Pre-fetching context…", "running");
    const userText = buildOllamaMessages().filter(m=>m.role==="user").slice(-1)[0]?.content || "";
    try { memAutoExtract(userText); } catch {}
    let toolContext = null;
    try {
      toolContext = await runAgentTools(agent, userText);
      if (toolContext && window.HC?.code?.TOOL_TEXT_RULE) toolContext = `${window.HC.code.TOOL_TEXT_RULE}\n\n${toolContext}`;
    } catch {}
    // Inject memories into context for non-tool-calling models too
    try {
      const scored = memRecall(userText, 8);
      const recentTop = window.HCMemoryStore.memRecent(12);
      const seen = new Set(scored.map(f => f.key.toLowerCase()));
      const recalled = scored.slice();
      for (const f of recentTop) {
        if (recalled.length >= 14) break;
        const k = f.key.toLowerCase();
        if (!seen.has(k)) { recalled.push(f); seen.add(k); }
      }
      if (recalled.length) {
        const memBlock = "[INTERNAL MEMORY — do NOT recite or list unless the user explicitly asks what you remember. Use silently as background.]\n" +
          recalled.map(f => `- ${f.key}: ${f.value}`).join("\n");
        toolContext = toolContext ? `${memBlock}\n\n${toolContext}` : memBlock;
      }
    } catch {}
    onStatus?.("Generating reply…", "running");
    await streamChat(assistant, toolContext);
  }

  // Animated typewriter — writes the final non-streamed answer into the bubble
  // at ~120 chars/s so the UI still feels alive after the agent loop returns.
  // Answers a promise that settles when the last character has been typed, and
  // the caller waits for it. It used to be fire-and-forget: the agent loop
  // returned while the frames were still running, so the turn ended, render()
  // replaced the bubble with formatted markdown, and the remaining ticks
  // painted the raw source straight back over it — a finished reply sat there
  // showing its asterisks until the next message forced another render. Past
  // the cutoff there is no animation and nothing to wait for.
  function typewriterIntoBubble(text, onToken, signal) {
    if (!text) return Promise.resolve();
    const FAST_CUTOFF = 2000;
    if (text.length > FAST_CUTOFF) {
      onToken?.(text);
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      let i = 0;
      const STEP = 8; // chars per tick
      const tick = () => {
        // Stopped mid-answer: hand over what is left in one go rather than
        // leaving the message truncated at whatever frame it reached.
        if (signal?.aborted) { onToken?.(text.slice(i)); resolve(); return; }
        const slice = text.slice(i, i + STEP);
        if (!slice) { resolve(); return; }
        onToken?.(slice);
        i += STEP;
        if (i < text.length) requestAnimationFrame(tick);
        else resolve();
      };
      tick();
    });
  }


  // One privacy switch, in Settings. The header carried a second copy of it
  // that had to be kept in sync with the first; the protection it turns on is
  // unchanged, it just has one home now.
  function applyPrivacyLocal(checked) {
    privacyLocalEl.checked = checked;
    saveSettings();
    updateCloudModelVisualState();
  }
  privacyLocalEl.addEventListener("change", () => applyPrivacyLocal(privacyLocalEl.checked));
  tavilyKeyEl.addEventListener("change", saveSettings);
  nvidiaKeyEl.addEventListener("change", saveSettings);
  // Saving a key rebuilds the menu, which asks that provider for its own list.
  // This was ten lines naming ten key boxes, and NVIDIA's was not among them —
  // so a saved NVIDIA key did nothing until something else happened to rebuild
  // the menu. Every provider's box is wired from the one table of them.
  for (const el of Object.values(PROVIDER_KEY_ELEMENTS)) {
    el?.addEventListener("change", () => { saveSettings(); populateCloudModels(); });
  }
  // Cloudflare's account box is the other half of its credentials, and a
  // different account serves a different set of models.
  cloudflareAccountEl?.addEventListener("change", () => { saveSettings(); populateCloudModels(); });
  // ========= Local Knowledge Base (RAG) =========
  // Lives in src/core/rag/knowledge-base.js. The one thing it needs from here
  // is whether the toggle is on, and it takes that as a getter because the
  // toggle changes while the app runs.
  // Function declarations, not consts. Every one of these names is read
  // higher up this file than it is written, and a const would be in its
  // temporal dead zone there — which throws and takes the rest of app.js with
  // it. check:extraction refuses the const form for exactly this reason.
  window.HCRag.init({ isRagEnabled: () => ragEnabled });
  function addToRAG(...a)       { return window.HCRag.addToRAG(...a); }
  function ingestIntoRAG(...a)  { return window.HCRag.ingestIntoRAG(...a); }
  function loadRAG(...a)        { return window.HCRag.loadRAG(...a); }
  function saveRAG(...a)        { return window.HCRag.saveRAG(...a); }
  function queryRAGMerged(...a) { return window.HCRag.queryRAGMerged(...a); }
  function ragBootLoad(...a)    { return window.HCRag.ragBootLoad(...a); }

  // ========= Boot =========
  // Reads the knowledge base into memory, and migrates one saved by an earlier
  // build. Not awaited: retrieval is only reachable after the user types, and
  // blocking the first paint on a database open would be a poor trade.
  void ragBootLoad();
  loadProjects();
  loadAgentRuns();
  loadChats();
  loadAgents();
  renderProjectPicker();
  renderChatList();
  renderAgentsList();
  renderActiveAgentChip();
  setTab("chats");
  render();
  seedSavedModelDropdown();

  window.HashCortxRuntime.unloadTrackedModelsOnExit = () => {
    unloadLocalModels(getTrackedLocalModels(), { keepalive: true });
  };
  loadModels();

  // The lists keep themselves current from here: on a timer, when the window
  // comes back to the front, and the moment the machine is online again —
  // js/model-refresh.js. A provider that already answered is not asked again,
  // so this costs nothing until one of them actually needs asking.
  window.HCModelRefresh.create({
    refresh: () => refreshCloudModelsFromAPIs(),
    failed: () => _catalogue.report().some((r) => r.state === "error" || r.state === "empty"),
    on: (event, handler) => (event === "visibilitychange" ? document : window)
      .addEventListener(event, () => { if (event !== "visibilitychange" || !document.hidden) handler(); }),
  }).start();


  // ── Chat text selection toolbar ────────────────────────────────────
  (function initSelectionToolbar() {
    const toolbar = document.getElementById("selectionToolbar");
    const btnCopy  = document.getElementById("stb-copy");
    const btnQuote = document.getElementById("stb-quote");
    const btnExplain = document.getElementById("stb-explain");
    if (!toolbar) return;

    function getSelectedText() {
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return "";
      return sel.toString().trim();
    }

    function isInsideBubble(node) {
      while (node) {
        if (node.classList && node.classList.contains("bubble")) return true;
        node = node.parentNode;
      }
      return false;
    }

    function showToolbar() {
      const sel = window.getSelection();
      const text = getSelectedText();
      if (!text || sel.rangeCount === 0) { hideToolbar(); return; }
      const range = sel.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      if (!rect.width || !rect.height) { hideToolbar(); return; }
      if (!isInsideBubble(range.commonAncestorContainer)) { hideToolbar(); return; }

      toolbar.classList.add("visible");
      const tbRect = toolbar.getBoundingClientRect();
      let left = rect.left + (rect.width / 2) - (tbRect.width / 2);
      let top = rect.top - tbRect.height - 10;
      if (left < 8) left = 8;
      if (left + tbRect.width > window.innerWidth - 8) left = window.innerWidth - tbRect.width - 8;
      if (top < 8) top = rect.bottom + 10;
      toolbar.style.left = left + "px";
      toolbar.style.top = top + "px";
    }

    function hideToolbar() {
      toolbar.classList.remove("visible");
    }

    document.addEventListener("mouseup", () => {
      requestAnimationFrame(() => {
        const text = getSelectedText();
        if (text) showToolbar();
        else hideToolbar();
      });
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { hideToolbar(); window.getSelection().removeAllRanges(); }
    });
    document.addEventListener("mousedown", (e) => {
      if (!toolbar.contains(e.target)) hideToolbar();
    });

    if (btnCopy) btnCopy.addEventListener("click", () => {
      const text = getSelectedText();
      if (text) navigator.clipboard.writeText(text).catch(() => {});
      hideToolbar();
    });

    if (btnQuote) btnQuote.addEventListener("click", () => {
      const text = getSelectedText();
      if (text) {
        const quote = text.split("\n").map(l => "> " + l).join("\n");
        input.value = (input.value ? input.value + "\n\n" : "") + quote + "\n\n";
        input.focus();
      }
      hideToolbar();
    });

    if (btnExplain) btnExplain.addEventListener("click", () => {
      const text = getSelectedText();
      if (text) {
        input.value = `Explain this:\n\n${text}`;
        input.focus();
        send();
      }
      hideToolbar();
    });

  })();

  // ── Global keyboard shortcuts ─────────────────────────────────
  document.addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey;
    if (!mod) return;
    // Cmd/Ctrl + Shift + C → open or leave HashCoder
    if (e.shiftKey && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      if (isCodeMode()) setTab(state._precodeTab || 'chats');   // where activateRegisteredMode kept the tab HashCoder was opened from
      else setTab('code');
      return;
    }
    // Cmd/Ctrl + Shift + N → new chat
    if (e.shiftKey && e.key.toLowerCase() === 'n') {
      e.preventDefault();
      newChat();
      return;
    }
    // Cmd/Ctrl + K → focus model picker (mini command palette)
    if (e.key.toLowerCase() === 'k' && !e.shiftKey) {
      e.preventDefault();
      modelEl.focus();
      return;
    }
  });

  // ── Cross-module bridge — lets the mode files (loaded separately) reach core app functions ──
  // ── Cross-module bridge — what a mode may reach in here, and nothing else ──
  //
  // A mode file loads after this one and shares nothing with it. This object is
  // the whole seam. Two rules make it worth having, and check:bridge enforces
  // both, because breaking either is silent.
  //
  // NOTHING EXPOSED THAT NOBODY CALLS. It was 38 members and 23 of them were
  // reachable from a mode for no reason.
  //
  // NOTHING CALLED THAT IS NOT EXPOSED. This is the one that cost something.
  // hashcoder.js has offered the Coder agent two memory tools — save a fact,
  // recall a fact — since they were written. Both call through this object, and
  // neither name was ever on it. Both were written defensively, so the model
  // was told the tools existed, called them, and got back "Memory not
  // available" every time. code-mode.js's automatic fact extraction was
  // optional-chained and did nothing at all. Three names were missing; the
  // feature had never once worked.
  window._H = {
    get state()                  { return state; },
    // The app's own dialogs, for the modes: the desktop app's page dialogs cannot ask a question.
    themedAlert,
    themedConfirm,
    themedPrompt,
    // Real web search, when the user has configured a Tavily key. Coder mode
    // had no access to it and fell back to DuckDuckGo's instant-answer
    // endpoint, which returns nothing for most developer queries.
    tavilySearch,
    tavilyReady: () => !!(tavilyKeyEl.value || "").trim(),   // a key is set: HashCoder's search says which service it asks about
    runOneTool,
    // The knowledge base, for modes that are not chat. The Coder called the
    // last two of these, and the one after them, before the bridge had them.
    attachText: (name, text) => { state.pendingFiles.push({ name: String(name).slice(0, 120), kind: "text", chars: String(text).trim().length, extracted: true, text: String(text).slice(0, 200_000) }); renderPending(); },   // a connected system's resource, picked in the box (js/mcp/picker.js)
    ragSearch: (query) => queryRAGMerged(String(query || "")),
    ragIsOn: () => ragEnabled,
    ragSetOn: (on) => { ragEnabled = !!on; document.getElementById("ragToggle")?.classList.toggle("on", ragEnabled); saveSettings(); },
    ragSize: () => { const all = loadRAG(); return { passages: all.length, sources: new Set(all.map(c => c.source)).size }; },
    estimatePromptTokens,
    // Long-term memory. The three names below are what the Coder agent's
    // remember_fact and recall_facts tools have always called.
    memAdd,
    memRecall,
    memAutoExtract,
    appendAssistantToolCallTurn,
    appendToolResult,
    // Puts an image the agent opened in front of the model — see view_image.
    visionMessage,
    extractPythonFence,
    setTab,
    ollamaChat,
    escapeHtml,
    selectedModel: () => modelEl.value,
    selectedTemperature: () => (v => Number.isFinite(v) ? Math.max(0, Math.min(2, v)) : 0.3)(parseFloat(tempEl.value)),
    // One dispatcher for every mode. Modes that picked a client themselves
    // got Anthropic wrong; there is now one copy of that decision.
    runModelTurn,
    fetchPage: (url) => fetchUrl(url, { raw: true }),
    // Settings → Update model lists, and what each provider said last time.
    refreshModelLists,
    // Every model the providers list for the keys set, less the ones gone. The
    // Coder's fallback chain asked for this and, finding nothing, fell back to
    // model names written into its code.
    getAvailableCloudModels,
    modelListReport: () => _catalogue.report(),
    buildOpenAITools,
    buildGeminiTools,
    buildOllamaTools,
    parseCloudModel,
    // The way a mode is meant to register itself. Nothing calls it today —
    // every mode writes window._registeredModes directly — but it is the
    // documented extension point and the architecture rests on it, so it stays
    // and check:bridge lists it as a deliberate exception rather than dead.
    registerMode(id, config) {
      (window._registeredModes = window._registeredModes || {})[id] = normalizeModeConfig(id, config);
    },
  };



})();
