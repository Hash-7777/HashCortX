// ════════════════════════════════════════════════════════════════════
//  SWARM MAKER — loaded separately from app.js
//  Dependencies are wired through window._H (set by app.js at boot).
// ════════════════════════════════════════════════════════════════════

/* global wrappers — these call the live functions exposed by app.js */
const runOneTool                  = (...a) => window._H.runOneTool(...a);
const appendAssistantToolCallTurn = (...a) => window._H.appendAssistantToolCallTurn(...a);
const appendToolResult            = (...a) => window._H.appendToolResult(...a);
const extractPythonFence          = (...a) => window._H.extractPythonFence(...a);
const setTab                      = (...a) => window._H.setTab(...a);
const buildOpenAITools            = (...a) => window._H.buildOpenAITools(...a);
const buildGeminiTools            = (...a) => window._H.buildGeminiTools(...a);
const buildOllamaTools            = (...a) => window._H.buildOllamaTools(...a);

// ═══════════════════════════════════════════════════════════════════
//  SWARM MAKER — Agent swarm architect studio (Phases 2–6)
// ═══════════════════════════════════════════════════════════════════
const SwarmMaker = (() => {

  // ── State ──────────────────────────────────────────────────────────
  let blueprints = [];
  let activeBlueprintId = null;
  let selectedAgentId   = null;
  let nodePositions     = {};   // { agentId: {x, y} }
  let nodeStatuses      = {};   // { agentId: "idle"|"running"|"done"|"error" }
  let swarmAbortCtrl    = null;
  let traceRunCount     = 0;
  let shiftSelectFrom   = null; // agent id we started edge-drawing from
  let mounted           = false;
  let tplPanelOpen      = false;
  let taskBefore        = null;   // { id, task }: the active blueprint's task when the bar's current edit began

  const STORE_KEY = "hashui_swarm_blueprints";
  const NODE_W = 164, NODE_H = 74, H_GAP = 64, V_GAP = 44;

  // ── Themed dialogs ─────────────────────────────────────────────────
  // ── Keeping a swarm finite ──────────────────────────────────────────────
  //
  // Agents wired to each other are a directed graph, and the one thing it must
  // never contain is a loop — not because the answer would be wrong but
  // because the run would never finish, spending a person's quota until they
  // noticed and stopped it. A blueprint written by a model can easily contain
  // one: "the reviewer checks the writer" and "the writer revises after
  // review" are both sensible sentences.
  //
  // In src/js/swarm/graph.js, where it can be handed a blueprint and asked.
  const GRAPH = () => window.HCSwarmGraph;
  const hasCycle = (agents, edges) => GRAPH().hasCycle(agents, edges);
  const breakCycles = (agents, edges) => GRAPH().breakCycles(agents, edges);

  function autoLayoutBlueprint(bp) {
    nodePositions = GRAPH().positions(bp.agents || [], bp.dag?.edges || [], {
      nodeW: NODE_W, nodeH: NODE_H, gapX: H_GAP, gapY: V_GAP,
    });
  }

  function _amkDialog({ msg, showInput, inputDefault, showCancel }) {
    return new Promise(resolve => {
      const overlay  = document.getElementById("amkDialog");
      const msgEl    = document.getElementById("amkDialogMsg");
      const inputEl  = document.getElementById("amkDialogInput");
      const okBtn    = document.getElementById("amkDialogOk");
      const cancelBtn= document.getElementById("amkDialogCancel");
      if (!overlay) { resolve(showInput ? inputDefault : (showCancel ? true : undefined)); return; }
      msgEl.textContent          = msg;
      inputEl.style.display      = showInput  ? "block" : "none";
      cancelBtn.style.display    = showCancel ? "" : "none";
      if (showInput) { inputEl.value = inputDefault || ""; }
      overlay.classList.add("open");
      if (showInput) setTimeout(() => inputEl.focus(), 80);
      const cleanup = () => { overlay.classList.remove("open"); okBtn.removeEventListener("click", onOk); cancelBtn.removeEventListener("click", onCancel); inputEl.removeEventListener("keydown", onKey); };
      const onOk     = () => { cleanup(); resolve(showInput ? inputEl.value : true); };
      const onCancel = () => { cleanup(); resolve(showInput ? null : false); };
      const onKey    = (e) => { if (e.key === "Enter") onOk(); if (e.key === "Escape") onCancel(); };
      okBtn.addEventListener("click", onOk);
      cancelBtn.addEventListener("click", onCancel);
      inputEl.addEventListener("keydown", onKey);
    });
  }
  const amkAlert   = (msg) => _amkDialog({ msg, showInput: false, showCancel: false });
  const amkConfirm = (msg) => _amkDialog({ msg, showInput: false, showCancel: true });
  const amkPrompt  = (msg, def) => _amkDialog({ msg, showInput: true, inputDefault: def, showCancel: true });

  // ── Canvas zoom/pan state ──────────────────────────────────────────
  let dagZoom = 1.0;
  let dagPan  = { x: 0, y: 0 };
  const DAG_ZOOM_MIN = 0.2, DAG_ZOOM_MAX = 3.0, DAG_ZOOM_STEP = 0.05;
  let nodeDrag = null;   // the agent being dragged on the canvas: { id, g, mx, my, ox, oy }

  function _dagTransform() {
    const g = document.getElementById("amkDagContent");
    const val = document.getElementById("amkZoomVal");
    if (g) g.setAttribute("transform", `translate(${dagPan.x},${dagPan.y}) scale(${dagZoom})`);
    if (val) val.textContent = Math.round(dagZoom * 100) + "%";
  }

  function applyDagZoom(newZ, pivotScreen) {
    const svg = document.getElementById("amkDagSvg");
    if (!svg) return;
    const oldZ = dagZoom;
    const z = Math.min(DAG_ZOOM_MAX, Math.max(DAG_ZOOM_MIN, newZ));
    if (!pivotScreen) {
      const r = svg.getBoundingClientRect();
      pivotScreen = { x: r.width / 2, y: r.height / 2 };
    }
    // Keep world point under pivot fixed
    const wx = (pivotScreen.x - dagPan.x) / oldZ;
    const wy = (pivotScreen.y - dagPan.y) / oldZ;
    dagZoom = z;
    dagPan.x = pivotScreen.x - wx * dagZoom;
    dagPan.y = pivotScreen.y - wy * dagZoom;
    _dagTransform();
  }

  // ── Role colours ────────────────────────────────────────────────────
  const ROLE_COLORS = {
    researcher: "#4ecdc4", writer: "#a78bfa", critic: "#d98a85",
    coder: "#5fb88a", analyst: "#c9a96e", validator: "#e8a94a",
    supervisor: "#7c6af5", custom: "#8899aa"
  };

  // ── Starter templates: src/data/swarm-templates.js ────────────────
  const { TEMPLATES, ALL_TOOL_IDS } = window.HCSwarmTemplates;
  // What kind of task this is, and what that asks of a team: js/swarm/task-kind.js.
  const {
    isCodeBuildTask, isBigAssignment, recommendedAgentBounds, classifyTask, taskRequiresBackend,
  } = window.HCSwarmTaskKind;
  // What a team owes for THIS task, worked out from the task rather than
  // looked up by category: js/swarm/deliverables.js.
  const DELIVERABLES = window.HCSwarmDeliverables;

  // ── Storage ────────────────────────────────────────────────────────
  function loadBlueprints() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      blueprints = raw ? JSON.parse(raw) : [];
    } catch { blueprints = []; }
    // Enforce 2-word limit on all loaded names and persist if anything changed
    let dirty = false;
    blueprints.forEach(bp => {
      const fixed = enforceTwoWordName(bp.name);
      if (fixed !== bp.name) { bp.name = fixed; dirty = true; }
    });
    if (dirty) saveBlueprints();
  }

  function saveBlueprints() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(blueprints)); } catch {}
  }

  // ── Blueprint CRUD ─────────────────────────────────────────────────
  function enforceTwoWordName(raw) {
    const words = (raw || "").trim().split(/\s+/).filter(Boolean);
    return words.slice(0, 2).join(" ") || "My Swarm";
  }

  function createBlueprint(name, fromTemplate) {
    const id = "bp_" + Date.now().toString(36);
    const bp = fromTemplate ? JSON.parse(JSON.stringify(fromTemplate)) : {
      agents: [], dag: { nodes: [], edges: [] }, topology: "pipeline", aggregation: "synthesis"
    };
    bp.id = id;
    bp.name = enforceTwoWordName(name || "Untitled Swarm");
    bp.task = bp.task || "";
    bp.createdAt = Date.now();
    blueprints.unshift(bp);
    saveBlueprints();
    return bp;
  }

  function deleteBlueprint(id) {
    blueprints = blueprints.filter(b => b.id !== id);
    if (activeBlueprintId === id) { activeBlueprintId = null; selectedAgentId = null; }
    saveBlueprints();
  }

  function getActive() { return blueprints.find(b => b.id === activeBlueprintId) || null; }
  const ACTIVE_KEY = STORE_KEY + "_active", readActive = () => { try { return localStorage.getItem(ACTIVE_KEY); } catch { return null; } };

  function setActive(id) {
    activeBlueprintId = id; try { localStorage.setItem(ACTIVE_KEY, id || ""); } catch {}
    selectedAgentId = null;
    nodeStatuses = {};
    dagZoom = 1.0; dagPan = { x: 20, y: 20 }; // reset view on blueprint switch
    const bp = getActive();
    if (bp) {
      autoLayoutBlueprint(bp);
      const taskEl = document.getElementById("amkTaskInput");
      if (taskEl && bp.task != null) taskEl.value = bp.task;
    }
  }

  // ── Agent CRUD ─────────────────────────────────────────────────────

  function addAgentToBlueprint(bp, overrides) {
    const id = "ag_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2,5);
    const agent = {
      id, name: "New Agent", role: "custom",
      systemPrompt: "You are a helpful AI agent. Complete the assigned task thoroughly.",
      tools: [...ALL_TOOL_IDS], memory: "project", timeout: 120, retries: 1, temperature: 0.7,
      model: document.getElementById("model")?.value || "",
      ...overrides
    };
    bp.agents.push(agent);
    bp.dag.nodes.push(id);
    saveBlueprints();
    return agent;
  }

  function removeAgentFromBlueprint(bp, agentId) {
    bp.agents = bp.agents.filter(a => a.id !== agentId);
    bp.dag.nodes = bp.dag.nodes.filter(n => n !== agentId);
    bp.dag.edges = bp.dag.edges.filter(e => e.from !== agentId && e.to !== agentId);
    saveBlueprints();
  }

  function addEdge(bp, fromId, toId) {
    if (fromId === toId) return;
    if (bp.dag.edges.some(e => e.from === fromId && e.to === toId)) return;
    bp.dag.edges.push({ from: fromId, to: toId });
    saveBlueprints();
  }

  function removeEdge(bp, fromId, toId) {
    bp.dag.edges = bp.dag.edges.filter(e => !(e.from === fromId && e.to === toId));
    saveBlueprints();
  }

  // ── LLM call dispatcher ────────────────────────────────────────────
  async function callAgentLLM(modelValue, messages, signal, temperature) {
    const mv = modelValue || document.getElementById("model")?.value || "llama3.2";
    const temp = typeof temperature === "number" ? temperature : 0.7;
    // Build tool definitions from agent config
    const agentObj = arguments[4] || null; // optional 5th arg
    // Routing lives in app.js. This used to send every non-Gemini provider to
    // the OpenAI client, so an Anthropic model failed on every call. Tools are
    // built per client because each takes a different shape.
    return await window._H.runModelTurn({
      modelValue: mv,
      messages,
      temperature: temp,
      signal,
      untilFinished: true, need: agentObj?.need || 0,
      tools: (kind) => {
        if (!agentObj) return [];
        const extra = agentObj.connectedTools || [];   // a connected system's reading tools, for this run
        if (kind === "gemini") return extra.length ? window.HCAgentShape.toGeminiTools([...buildOpenAITools(agentObj), ...extra]) : buildGeminiTools(agentObj);
        if (kind === "ollama") return [...buildOllamaTools(agentObj), ...extra];
        return [...buildOpenAITools(agentObj), ...extra];
      },
    });
  }

  function modelTraceLabel(modelValue) {
    const mv = modelValue || "default";
    if (!mv.startsWith("cloud:")) return `local:${mv}`;
    const [, provider, model] = mv.split(":");
    return `${provider || "cloud"}:${model || "default"}`;
  }

  // Hard incompatibility errors — provider / model can't run this request at all.
  // Treat like a provider failure: failover immediately, no wait.
  function isHardProviderError(err) {
    const msg = err?.message || "";
    return /tool.{0,10}call(ing)?.{0,10}(not supported|unsupported|unavailable|disabled)|function.{0,10}call(ing)?.{0,10}not supported|does not support.{0,10}tool|tools?.{0,10}not.{0,10}supported|invalid_request_error|jsondecodeerror|expecting property name enclosed in double quotes|invalid.{0,20}(tool|function).{0,20}(json|arguments)|context.{0,10}length|maximum.{0,10}token|model.{0,10}not.{0,10}found|no such model/i.test(msg);
  }

  // What a person can run, for js/model-routes.js to choose the next one from.
  // It orders by strength and by why the last one failed; this used to take
  // the FIRST model of each other provider in menu order, whatever it was.
  const menuModels = () => Array.from(document.getElementById("model")?.options || [])
    .filter(o => o.value && !o.disabled && !o.dataset.pictures)
    .map(o => ({ value: o.value, label: o.textContent || o.value }));

  // Extract any useful partial progress from message history before switching models.
  // Returns a concise summary string or "" if nothing found.
  function summariseProgress(messages) {
    // Return partial assistant output directly — no extra LLM round-trip on failover.
    const assistantMsgs = messages.filter(m => m.role === "assistant" && m.content);
    if (!assistantMsgs.length) return "";
    const combined = assistantMsgs.map(m => m.content).join("\n\n").trim();
    return combined ? `[Partial progress from previous attempt]\n${combined.slice(0, 1200)}` : "";
  }

  // Detects and wraps raw unfenced code blocks in an agent's text output.
  // Handles: full-document HTML, inline raw tag blocks, and common code patterns.
  /**
   * Fence the raw code in an agent's answer, in src/js/swarm/output.js.
   *
   * English and code open with the same words, so the rules there are written
   * to leave a sentence alone and can be handed one to prove it.
   */
  function normaliseAgentOutput(text) {
    return window.HCSwarmOutput.normaliseAgentOutput(text);
  }

  // ── Execute a single agent (with tool-calling loop) ────────────────
  async function executeOneAgent(agent, task, depResults, signal, execOptions = {}) {
    const depCharLimit = execOptions.dependencyCharLimit || 2000;
    const finalOwnerId = execOptions.finalOutputAgentId || "";
    const isFinalOwner = finalOwnerId && agent.id === finalOwnerId;
    // On a build, whoever checks or assembles the files gets them whole, not the first few thousand characters.
    const needsWhole = isFinalOwner || (execOptions.codeBuild && /validator|critic|qa|review|supervisor/i.test(`${agent.role} ${agent.name}`));
    // What the agent is shown of the work before it — js/swarm/context.js.
    // An agent that checks or assembles the files is shown the project rather
    // than the transcript: every file once, the latest of each. A cut input
    // says it was cut, and the whole context has a ceiling of its own, because
    // a per-piece limit multiplied by the number of agents is not a limit.
    const context = window.HCSwarmContext.contextFor(depResults, {
      whole: needsWhole,
      perLimit: depCharLimit,
      totalLimit: execOptions.contextCharLimit || window.HCSwarmContext.DEFAULT_TOTAL,
    });
    const hasPyTool = (agent.tools || []).includes("code_interpreter");
    const codeNote = hasPyTool
      ? "\n\nIMPORTANT: When generating files (PDF, Word, Excel, CSV, etc.) you MUST call the execute_python tool and write the file to /output/<filename>. Do NOT write code in text — call the tool directly so the file downloads to the user."
      : "";
    const fenceNote = "\n\nFORMATTING RULE: Always wrap any code you produce in markdown fenced code blocks with the correct language tag. Examples: ```html, ```python, ```javascript, ```css, ```json, ```bash. Never output raw code outside of fences.";
    // The site's files by the team's own names, and who writes which — js/swarm/web-brief.js.
    const webFileNote = window.HCSwarmWebBrief.brief({ task, siteFiles: execOptions.siteFiles, isFinalOwner, bar: execOptions.bar, images: window.HCSwarmPhotos?.briefOf(execOptions.photos) });
    // What a tool returns is material, not instructions (platform/tauri/hashgentic.js).
    const toolNote = (agent.tools || []).length && window.HC?.code?.TOOL_TEXT_RULE ? `\n\n${window.HC.code.TOOL_TEXT_RULE}` : "";
    // Which deliverable is this agent's own, and which belong to the others —
    // js/swarm/deliverables.js. Every agent used to be handed the same list
    // with nothing saying which part of it was its own.
    const ownNote = execOptions.plan
      ? DELIVERABLES.ownershipNote(execOptions.plan, execOptions.agents || [], finalOwnerId, agent.id)
      : "";
    const messages = [
      { role: "system", content: (agent.systemPrompt || `You are ${agent.name}, a ${agent.role || "helpful"} AI agent.`) + codeNote + fenceNote + ownNote + webFileNote + toolNote },
      { role: "user",   content: `Task: ${task}${context}\n\nProvide your output directly.` }
    ];
    // A local model shares one computer with the rest of the team and answers slower; it is given longer.
    const timeoutMs = Math.max((agent.timeout || 120) * 1000, window.HCModelRoutes.providerOf(agent.model || "") === "local" ? 300000 : 0);
    const maxToolRounds = execOptions.maxToolRounds || 8;
    traceAdd(agent.name, `Prepared prompt · role ${agent.role || "custom"} · deps ${Object.values(depResults || {}).filter(Boolean).length}${needsWhole ? " (as the project)" : ""} · tools ${(agent.tools || []).length}`, "wait");
    traceAdd(agent.name, `Timeout ${timeoutMs / 1000}s · max tool rounds ${maxToolRounds} · model ${modelTraceLabel(agent.model)}`, "wait");

    // Failover state
    let activeModel      = agent.model;
    let   failoverLog    = [];   // [{from, to, reason}] — passed to aggregator
    const RETRY_WAIT_MS  = 2000; // wait before same-provider retry (2 s)
    const providerRetries = {};   // provider → number of retries already done
    const MAX_ATTEMPTS = 6;
    let attemptNo = 0, askedForWork = false;
    // Where to go when a model fails, skipping any that cannot hold this job — js/model-routes.js, model-limits.js.
    const need = execOptions.codeBuild ? 6000 : 1500;
    const routes = window.HCModelRoutes.createRun({ options: menuModels, note: (m) => traceAdd(agent.name, m, "warn"), label: modelTraceLabel, fits: (v) => window.HCModelLimits.canHold(v, window.HCModelLimits.estimateTokens([messages]), need) });
    activeModel = routes.start(activeModel);

    while (true) { // try each model in the failover chain
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      attemptNo++;
      traceAdd(agent.name, `Attempt ${attemptNo} using ${modelTraceLabel(activeModel)}`, "run");
      try {
        // Tool-calling loop: LLM → tool call → result → repeat
        for (let round = 0; round < maxToolRounds; round++) {
          // A live line: this await is where an agent spends its time, and on a
          // queued free model it is minutes. The deadline is real, so the line
          // can say when another model will be tried instead of going quiet.
          const waiting = traceLive(agent.name, `LLM round ${round + 1}/${maxToolRounds} · sending ${messages.length} message(s)`, "run",
            { deadlineMs: timeoutMs, queued: window.HCTraceLive?.queued(activeModel) });
          // Cancelled, not abandoned, when time runs out — js/model-routes.js.
          const result = await window.HCModelRoutes.callWithin(timeoutMs, signal, `Agent timeout after ${timeoutMs / 1000}s`, (attemptSignal) =>
            callAgentLLM(activeModel, messages, attemptSignal, agent.temperature, { ...agent, tools: window.HCSwarmTeamShape.toolsFor(agent, isFinalOwner), model: activeModel, need, connectedTools: runConnected?.tools }))
            .finally(() => waiting.done());
          if (result.tool_calls && result.tool_calls.length) {
            traceAdd(agent.name, `LLM requested ${result.tool_calls.length} tool call(s)`, "wait");
            appendAssistantToolCallTurn(messages, result.content, result.tool_calls);
            for (const call of result.tool_calls) {
              if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
              traceAdd(agent.name, `Tool call: ${window.HCMcp?.stepOf(call.name)?.object || call.name}(${JSON.stringify(call.arguments || {}).slice(0, 80)})`, "wait");
              const toolResult = runConnected?.has(call.name) ? JSON.stringify(await runConnected.run(call.name, call.arguments)) : await runOneTool(call.name, call.arguments, null, null);
              traceAdd(agent.name, `${call.name} returned`, "ok");
              // Announce any generated file downloads in the trace
              if (call.name === "execute_python") {
                try {
                  const tr = typeof toolResult === "string" ? JSON.parse(toolResult) : toolResult;
                  if (tr?.files?.length) {
                    tr.files.forEach(f => traceAdd(agent.name, `File ready: ${f.filename} (${(f.bytes/1024).toFixed(1)} KB) — check your Downloads`, "ok"));
                  }
                } catch {}
              }
              appendToolResult(messages, call, toolResult);
              traceAdd(agent.name, `Tool result appended · transcript now ${messages.length} message(s)`, "wait");
            }
          } else {
            if (result.continued || result.cutOff) traceAdd(agent.name, result.cutOff ? `Answer still cut off after ${result.continued} more turn(s) — its last file may be incomplete` : `Answer was cut off; finished in ${result.continued} more turn(s)`, result.cutOff ? "warn" : "ok");
            traceAdd(agent.name, `LLM returned final text · ${(result.content || "").length} chars`, "ok");
            // ── Auto-execute safety net (same as regular chat mode) ───────
            // Weaker models sometimes write Python in a markdown fence and
            // claim they ran it — but never call execute_python. Detect and
            // run it so file downloads actually happen.
            const candidateText = result.content || "";
            const hasPyTool = (agent.tools || []).includes("code_interpreter");
            if (hasPyTool && candidateText && round < maxToolRounds - 1) {
              const pyCode = extractPythonFence(candidateText);
              const claimsRan = /\b(downloaded|saved|created|generated|exported|wrote)\b/i.test(candidateText) && /\/output\//.test(candidateText + pyCode);
              if (pyCode && (claimsRan || /\/output\//.test(pyCode))) {
                traceAdd(agent.name, "Model wrote code without calling tool — auto-executing…", "wait");
                const synth = { id: `call_auto_${Date.now()}`, name: "execute_python", arguments: { code: pyCode } };
                appendAssistantToolCallTurn(messages, candidateText, [synth]);
                const autoResult = await runOneTool("execute_python", synth.arguments, null, null);
                // Surface any downloads in the trace
                try {
                  const parsed = typeof autoResult === "string" ? JSON.parse(autoResult) : autoResult;
                  if (parsed?.files?.length) {
                    parsed.files.forEach(f => traceAdd(agent.name, `File ready: ${f.filename} (${(f.bytes/1024).toFixed(1)} KB) — check your Downloads`, "ok"));
                  }
                } catch {}
                appendToolResult(messages, synth, autoResult);
                messages.push({ role: "user", content: "The Python code was executed automatically. Use the result above to write your final answer. Mention the actual filenames from the result. Do not show the code again." });
                traceAdd(agent.name, `Auto-execution result appended · continuing to final round`, "wait");
                continue;
              }
            }
            // A call to a tool it does not have, or questions for the person: the same model is asked once for the work, before a larger one is loaded; an answer that still asks is then taken.
            if (!askedForWork && round < maxToolRounds - 1 && window.HCSwarmOutput.notTheWork(candidateText)) { const miss = window.HCSwarmOutput.notTheWork(candidateText); askedForWork = true; traceAdd(agent.name, miss === "call" ? "Answered with a call to a tool it does not have · asked for the work itself" : "Asked for details instead of doing the work · asked for the work itself", "warn"); messages.push(...window.HCSwarmOutput.askForTheWork(candidateText, miss)); continue; }
            // An answer with nothing in it, or one declining the task, is a
            // failure, not a result: it used to count as done and stand in for
            // the agent's whole part of the work. Another model is asked.
            if (!candidateText.trim() || window.HCSwarmOutput.isRefusal(candidateText) || window.HCSwarmOutput.isOnlyACall(candidateText)) throw Object.assign(new Error(!candidateText.trim() ? "returned an empty answer" : window.HCSwarmOutput.isOnlyACall(candidateText) ? "answered with a tool call instead of the work" : "declined the task"), { empty: true });
            traceAdd(agent.name, "Normalising final output", "wait");
            // Providers it went through go in the trace, never the answer: a note there shipped inside an unclosed file.
            if (failoverLog.length) traceAdd(agent.name, `Answered after switching ${failoverLog.map(f => `${f.from}→${f.to}`).join(", ")}`, "ok");
            traceAdd(agent.name, "Returning output to orchestrator", "ok");
            return normaliseAgentOutput(candidateText);
          }
        }
        // Fallback if max tool rounds hit
        traceAdd(agent.name, `Max tool rounds reached · using last assistant output`, "warn");
        const rawLast = messages.filter(m => m.role === "assistant").map(m => m.content).filter((c) => String(c || "").trim()).pop();
        if (!rawLast) throw Object.assign(new Error("used every tool round without an answer"), { empty: true });
        return normaliseAgentOutput(rawLast);

      } catch (err) {
        if (err.name === "AbortError" || signal?.aborted) throw err;
        traceAdd(agent.name, `Attempt ${attemptNo} error · ${err.message.slice(0, 120)}`, "warn");

        // What to try next depends on why this one failed — js/model-routes.js.
        const ROUTES = window.HCModelRoutes;
        const kind = ROUTES.failureKind(err);
        const failedProv = ROUTES.providerOf(activeModel);
        // A short burst limit or an overloaded server can clear in seconds, so
        // the same model gets one more try first. A spent quota does not clear.
        const burst = kind === "busy" || (kind === "limit" && !/quota|free.?tier|credits|billing|exceeded|per day/i.test(err.message || ""));
        if (burst && !providerRetries[failedProv]) {
          providerRetries[failedProv] = 1;
          traceAdd(agent.name, `${failedProv} is busy — waiting 2 s before one retry…`, "wait");
          await new Promise(r => setTimeout(r, RETRY_WAIT_MS));
          if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
          continue;
        }
        if (kind === "other" && !isHardProviderError(err)) throw err; // truly unexpected error — propagate
        const progressSummary = summariseProgress(messages);
        const next = attemptNo < MAX_ATTEMPTS ? routes.next(activeModel, err) : null;
        if (!next) {
          traceAdd(agent.name, "No other model left to try — giving up", "err");
          throw new Error(`All providers failed for agent "${agent.name}". Last error: ${err.message}`);
        }
        failoverLog.push({ from: failedProv, to: ROUTES.providerOf(next), reason: err.message.slice(0, 80) });
        traceAdd(agent.name, `Switching to ${modelTraceLabel(next)} — ${ROUTES.reasonText(kind, err)}`, "wait");
        activeModel = next;
        // A clean transcript for the next model, carrying any partial work so it is not cold.
        const sysMsg  = messages.find(m => m.role === "system");
        const userMsg = messages.find(m => m.role === "user");
        messages.length = 0;
        if (sysMsg)  messages.push(sysMsg);
        if (progressSummary) messages.push({ role: "system", content: progressSummary });
        if (userMsg) messages.push(userMsg);
        continue;
      }
    }
  }

  // ── DAG execution engine (Promise.allSettled parallel lanes) ──────
  async function runDAG(bp, task, signal, choice = {}) {
    const agents = bp.agents || [];
    let   edges  = bp.dag?.edges || [];
    if (!agents.length) throw new Error("No agents in blueprint.");
    traceAdd("Orchestrator", `Loaded blueprint "${bp.name || "Untitled"}" with ${agents.length} agent(s)`, "boss");
    if (hasCycle(agents, edges)) {
      edges = breakCycles(agents, edges);
      bp.dag.edges = edges;
      saveBlueprints();
      traceAdd("Orchestrator", `Blueprint had a dependency cycle — auto-removed back-edge(s) and saved fix.`, "warn");
    }

    traceAdd("Orchestrator", `Topology: ${bp.topology || "pipeline"} · ${agents.length} agents · ${edges.length} edges`, "boss");
    // The result comes from an agent nothing else waits on — js/swarm/team-shape.js.
    const delivers = window.HCSwarmTeamShape.delivererOf(agents, edges, bp.finalOutputAgentId);
    choice.deliverer = delivers.id || "";
    if (bp.finalOutputAgentId && !delivers.kept) {
      const name = (id) => agents.find(a => a.id === id)?.name || id;
      traceAdd("Orchestrator", `${name(delivers.id)} delivers the result — ${name(bp.finalOutputAgentId)} runs before other agents, so its answer is their input`, "warn");
    }
    // Scheduling decisions live in src/js/swarm/schedule.js, where they can be
    // asked what they would do without running an agent.
    const SCHED = window.HCSwarmSchedule;
    const depMap = SCHED.dependencyMap(agents, edges);
    // Agents may share a name, and dependency results are handed over under
    // one, so each gets a label that is unique across the blueprint.
    const labels = SCHED.labelsFor(agents);
    agents.forEach(a => {
      const deps = depMap[a.id].map(id => labels[id] || id);
      traceAdd("Orchestrator", `${labels[a.id]} dependencies: ${deps.length ? deps.join(", ") : "none"}`, "wait");
    });

    const results   = {};
    const completed = new Set();
    const failed    = new Set();
    const oneAtATime = agents.every(a => window.HCModelRoutes.providerOf(a.model || document.getElementById("model")?.value || "") === "local");
    // Finishing a pass: the agents that answered keep their answers.
    for (const [id, out] of Object.entries(choice.seed || {})) {
      if (!agents.some(a => a.id === id)) continue;
      results[id] = out;
      completed.add(id);
      updateNodeStatus(id, "done");
    }
    if (choice.seed) traceAdd("Orchestrator", `Finishing the pass · ${completed.size} agent(s) keep their answers`, "boss");
    let   stepCount = 0;
    const maxSteps  = bp.maxSteps || 80;
    const strictDependencies = bp.taskCategory === "code_build" || isCodeBuildTask(task);
    const execOptions = {
      dependencyCharLimit: bp.budgetControls?.maxContextCharsPerDependency || 2000,
      contextCharLimit: bp.budgetControls?.maxContextCharsTotal || window.HCSwarmContext.DEFAULT_TOTAL,
      maxToolRounds: bp.budgetControls?.maxToolRounds || 8,
      finalOutputAgentId: choice.deliverer,
      codeBuild: strictDependencies,
      siteFiles: window.HCSwarmWebBrief.siteFilesOf(bp),
      // What this run's own request asks of the result — js/swarm/deliverables.js.
      bar: Array.isArray(bp.qualityGates) ? bp.qualityGates : [], photos: bp.photos,
      // And who writes which part of it. The team goes with it, because an
      // agent is told the others by name, not by id.
      plan: { kind: bp.deliverableKind, items: (bp.artifactContracts || []).map(a => ({ name: a.name, owner: a.ownerRole, format: a.format })) },
      agents,
    };
    // The agent that delivers the answer runs on whatever arrived — js/swarm/schedule.js.
    const sched = { keepGoing: new Set([choice.deliverer].filter(Boolean)) };

    /**
     * Mark every agent that can no longer run, and say why.
     *
     * Left unmarked they are neither done nor failed: absent from the results
     * and from the answer, with nothing saying a branch of the work was
     * dropped. Returns how many were marked.
     */
    const markStranded = (because) => {
      const stranded = SCHED.strandedAgents(agents, depMap, completed, failed, sched);
      for (const { agent: a, blockedBy } of stranded) {
        const names = blockedBy.map(id => labels[id] || id).join(", ");
        failed.add(a.id);
        results[a.id] = `Skipped: dependency failed (${names})`;
        updateNodeStatus(a.id, "error");
        traceAdd("Orchestrator", `${labels[a.id]} ${because} ${names} failed`, "err");
      }
      return stranded.length;
    };

    while (completed.size + failed.size < agents.length && stepCount++ < maxSteps) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      traceAdd("Orchestrator", `Scheduler step ${stepCount}/${maxSteps} · complete ${completed.size}/${agents.length} · failed ${failed.size}`, "boss");

      if (strictDependencies && markStranded("skipped because")) {
        updateProgress(completed.size / agents.length);
      }

      // One computer answers one local request at a time: agents started
      // together only queued behind each other until their time ran out.
      const ready = SCHED.readyAgents(agents, depMap, completed, failed, sched).slice(0, oneAtATime ? 1 : Infinity);
      const blocked = agents.filter(a =>
        !completed.has(a.id) &&
        !failed.has(a.id) &&
        !ready.includes(a)
      );
      blocked.forEach(a => {
        const { pending, broken } = SCHED.waitingOn(a, depMap, agents, completed, failed, labels);
        if (broken.length) {
          traceAdd("Orchestrator", `${labels[a.id]} cannot run: ${broken.join(", ")} failed`, "err");
        } else {
          traceAdd("Orchestrator", `${labels[a.id]} waiting on ${pending.length ? pending.join(", ") : "scheduler"}`, "wait");
        }
      });
      if (!ready.length) {
        // Nothing can run. Anything still waiting is waiting on something that
        // failed, and used to be left neither done nor failed: absent from the
        // results and from the answer, with nothing saying a branch had been
        // dropped.
        markStranded("never ran because");
        traceAdd("Orchestrator", "No runnable agents remain at this step", "warn");
        break;
      }

      traceAdd("Orchestrator", `Dispatching ${ready.length} agent(s)${ready.length > 1 ? " in parallel" : ""}: ${ready.map(a => a.name).join(", ")}`, "boss");

      const settled = await Promise.allSettled(ready.map(agent => {
        const depResults = SCHED.dependencyResults(agent, depMap, agents, results, labels);
        traceAdd("Orchestrator", `${agent.name} received ${Object.keys(depResults).length} dependency result(s)`, "wait");
        updateNodeStatus(agent.id, "running");
        const t0 = Date.now();
        traceAdd(agent.name, "Starting…", "run");

        return executeOneAgent(agent, task, depResults, signal, execOptions)
          .then(out => {
            results[agent.id] = out;
            completed.add(agent.id);
            updateNodeStatus(agent.id, "done");
            traceAdd(agent.name, `Done in ${window.HCTraceTime.since(t0)}`, "ok", out.split(/\s+/).length + " words");
            updateProgress(completed.size / agents.length);
            return { id: agent.id, out };
          })
          .catch(err => {
            if (err.name === "AbortError" || signal?.aborted) throw err;
            failed.add(agent.id);
            results[agent.id] = `Error: ${err.message}`;
            updateNodeStatus(agent.id, "error");
            traceAdd(agent.name, `Failed: ${err.message}`, "err");
            updateProgress(completed.size / agents.length);
          });
      }));

      // If abort was thrown inside allSettled, propagate
      for (const s of settled) {
        if (s.status === "rejected" && (s.reason?.name === "AbortError" || signal?.aborted)) {
          throw new DOMException("Aborted", "AbortError");
        }
      }
      traceAdd("Orchestrator", `Scheduler step ${stepCount} settled · complete ${completed.size}/${agents.length} · failed ${failed.size}`, "boss");
    }
    traceAdd("Orchestrator", `DAG execution finished · results ${Object.keys(results).length}/${agents.length}`, "boss");
    return results;
  }

  // ── Result aggregation ─────────────────────────────────────────────
  async function aggregateResults(bp, results, task, signal, delivererId = bp.finalOutputAgentId) {
    const strategy  = bp.aggregation || "synthesis";
    const topology  = bp.topology    || "pipeline";
    const agents    = bp.agents || [];
    const outputs   = agents.filter(a => results[a.id]).map(a => ({ id: a.id, name: a.name, out: results[a.id] }));
    traceAdd("Aggregator", `Collected ${outputs.length}/${agents.length} agent output(s)`, "boss");
    if (!outputs.length) {
      traceAdd("Aggregator", "No outputs available · returning empty result", "warn");
      return "(no results)";
    }

    // The deliverer was handed every piece and told that what it writes is what
    // the person receives: its answer is the result. Written again by a model,
    // the drafts came back in, at a whole answer's cost. Voting and best-of-n judge.
    const judged = strategy === "voting" || strategy === "best_of_n";
    const delivered = delivererId && !judged ? outputs.find(o => o.id === delivererId && !/^(?:Error|Skipped): /.test(String(o.out))) : null;
    if (delivered) { traceAdd("Aggregator", `Returning what ${delivered.name} delivered · aggregation ${strategy}`, "boss"); return delivered.out; }
    if (delivererId && !judged) traceAdd("Aggregator", `Final owner ${delivererId} has no answer · ${strategy === "concat" ? "preserving raw outputs" : "putting the pieces together"}`, "warn");

    // concat — preserve all agent outputs verbatim, no synthesis LLM (best for code/files)
    if (strategy === "concat") {
      traceAdd("Aggregator", "Aggregation strategy concat · preserving raw outputs", "boss");
      return outputs.map(o => `### ${o.name}\n\n${o.out}`).join("\n\n---\n\n");
    }

    const combined     = outputs.map(o => `[${o.name}]:\n${o.out}`).join("\n\n---\n\n");
    const supervisorModel = teamModel(bp);
    traceAdd("Aggregator", `Topology: ${topology} · Aggregation: ${strategy} · combining ${outputs.length} outputs…`, "boss");
    traceAdd("Aggregator", `Supervisor model ${modelTraceLabel(supervisorModel)}`, "run");

    if (strategy === "best_of_n") {
      const valid = outputs.filter(o => !o.out.startsWith("Error:"));
      traceAdd("Aggregator", `Best-of-n has ${valid.length} non-error output(s)`, "boss");
      if (!valid.length) {
        traceAdd("Aggregator", "No valid outputs · returning combined errors", "warn");
        return combined;
      }
      // Pick the longest non-error output as a quality proxy
      const best = valid.reduce((best, o) => o.out.length > best.out.length ? o : best, valid[0]);
      traceAdd("Aggregator", `Selected ${best.name} by longest-output heuristic`, "ok");
      return best.out;
    }

    if (strategy === "voting") {
      // Ask the supervisor to act as a judge and pick the best answer
      try {
        traceAdd("Aggregator", "Sending voting judge prompt", "run");
        const r = await callAgentLLM(supervisorModel, [
          { role: "system", content: "You are an impartial judge. Multiple agents answered the same task. Read all answers and output ONLY the single best and most accurate one verbatim — do not summarize or modify it." },
          { role: "user",   content: `Task: ${task}\n\nAgent answers:\n${combined}\n\nWhich answer is best? Output it verbatim.` }
        ], signal, 0.2);
        traceAdd("Aggregator", `Voting judge returned ${(r.content || "").length} chars`, "ok");
        return r.content || combined;
      } catch (e) {
        if (e.name === "AbortError") throw e;
        traceAdd("Aggregator", "Voting judge failed — returning all outputs", "err");
        return combined;
      }
    }

    if (strategy === "hierarchical") {
      // Supervisor structures and integrates outputs with explicit role assignments
      try {
        traceAdd("Aggregator", "Sending hierarchical synthesis prompt", "run");
        const r = await callAgentLLM(supervisorModel, [
          { role: "system", content: "You are a senior project manager and synthesis expert. Your team of specialist agents have completed their assigned subtasks. Integrate all their outputs into a single, well-structured, executive-level deliverable. Preserve important details, remove redundancy, and ensure the final result is actionable and complete." },
          { role: "user",   content: `Project task: ${task}\n\nTeam outputs:\n${combined}\n\nProduce the final integrated deliverable.` }
        ], signal, 0.5);
        traceAdd("Aggregator", `Hierarchical synthesis returned ${(r.content || "").length} chars`, "ok");
        return r.content || combined;
      } catch (e) {
        if (e.name === "AbortError") throw e;
        traceAdd("Aggregator", "Hierarchical synthesis failed — returning raw outputs", "err");
        return combined;
      }
    }

    // synthesis (default) — LLM merges all outputs coherently
    try {
      traceAdd("Aggregator", "Sending synthesis prompt", "run");
      const r = await callAgentLLM(supervisorModel, [
        { role: "system", content: `You are a synthesis expert. Combine the agent outputs below into one coherent, well-structured final answer. Be comprehensive. Do not repeat yourself.` },
        { role: "user",   content: `Original task: ${task}\n\nAgent outputs:\n${combined}\n\nSynthesize into a final answer.` }
      ], signal, 0.5);
      traceAdd("Aggregator", `Synthesis returned ${(r.content || "").length} chars`, "ok");
      return r.content || combined;
    } catch (e) {
      if (e.name === "AbortError") throw e;
      traceAdd("Aggregator", "Synthesis LLM failed — returning raw outputs", "err");
      return combined;
    }
  }

  /**
   * Details only the person can give, asked for before a run — the asking is
   * src/js/swarm/ask.js, what to ask js/swarm/clarify.js.
   */
  function askDeps() {
    return {
      call: (model, messages, s) => callAgentLLM(model, messages, s, 0.2),
      models: menuModels, label: modelTraceLabel, fetch: (url, init) => window.fetch(url, init),
      chosen: () => teamModel(getActive()),
      trace: (msg, kind) => traceAdd("Orchestrator", msg, kind),
    };
  }

  // The team's own model, before the chat's: a team on cloud models had its
  // questions and its summary asked of whatever local model the chat had open.
  const teamModel = (bp) => bp?.supervisorModel || (bp?.agents || []).find(a => a.model)?.model || document.getElementById("model")?.value || "llama3.2";

  function askForDetails(task, signal) {
    return window.HCSwarmAsk.askForDetails(task, signal, askDeps());
  }

  function askForDeliverables(task, signal) {
    return window.HCSwarmAsk.askForDeliverables(task, signal, askDeps());
  }

  /** What a run owes, written into the copy the run works from. */
  function applyDeliverables(bpCopy, plan) {
    bpCopy.deliverableKind = plan.kind;
    bpCopy.artifactContracts = DELIVERABLES.contractsOf(plan);
    bpCopy.qualityGates = plan.bar; bpCopy.photos = plan.photos || []; bpCopy.agents = DELIVERABLES.intoInstructions(bpCopy.agents, plan);   // each agent told this run's files, not the ones the team was saved with
    // The plan is the authority here: it was made for the task being run, and
    // whatever the team was carrying was made for an earlier one.
    bpCopy.budgetControls = DELIVERABLES.budgetsFor(plan);
    return bpCopy;
  }

  // ── Main run entry point ───────────────────────────────────────────
  // Runs the active blueprint on the task in the top bar. Given `again` —
  // { run, message, feedback, base } from the Workspace — it runs that run's
  // team another pass with the feedback, carrying on the same conversation,
  // and returns what became of it for the Workspace to say.
  /**
   * What the app itself can see about the work, said in the trace.
   *
   * Reading js/swarm/project-check.js, which needs no model and no network.
   * Worst first, a few at a time: the point is that somebody is told, not that
   * every last thing is listed.
   */
  function reportOnWork(run, blueprint, again = false) {
    const C = window.HCSwarmProjectCheck;
    if (!C || !run) return [];
    let found = [];
    try {
      found = C.inspect(window.HCSwarmRuns.currentFiles(run), {
        owed: ((blueprint && blueprint.artifactContracts) || []).map(a => a && a.name).filter(Boolean), photos: blueprint?.photos,
      });
    } catch { return []; }
    if (!found.length) {
      traceAdd("Orchestrator", again ? "Read it through again: everything that was wrong is now right" : "Read the work through: nothing points at a file that is not there, and nothing is left unfinished", "ok");
      return found;
    }
    traceAdd("Orchestrator", `Read ${again ? "it through again" : "the work through"} — ${C.summaryOf(found)}`, "warn");
    for (const line of C.linesOf(found).slice(0, 8)) traceAdd("Orchestrator", line, "warn");
    return found;
  }

  /**
   * One round putting right what the app found, when anything found will not
   * work at all. The team is finished by this point and its work is already
   * kept, so this can only add a version — never lose one.
   */
  async function repairWork(kept, blueprint, signal) {
    const found = reportOnWork(kept.run, blueprint);
    if (!kept.run || !window.HCSwarmProjectCheck.needsRepair(found)) return kept;   // what will not work, or is unfinished but fixed in the files alone
    setRunStatus("running", "Putting right what was found");
    const answer = await window.HCSwarmAsk.askForRepair(window.HCSwarmRuns.currentFiles(kept.run), found, signal, askDeps());
    if (!answer) return kept;
    const after = await window.HCSwarmRuns.finishRun(kept.run, { results: {}, finalOutput: normaliseAgentOutput(answer), named: true });
    if (!after.run) { traceAdd("Orchestrator", `Could not keep the repair: ${after.error}`, "warn"); return kept; }
    reportOnWork(after.run, blueprint, true);
    return after;
  }

  let runConnected = null;   // a run's own offer of a connected system's reading tools — js/mcp/connections.js offerForRun
  async function runSwarm(again = null) {
    const bp   = again ? blueprints.find(b => b.id === again.run.blueprintId) : getActive();
    const teamOf = (b) => [...(b?.agents || []).map(a => a.model || document.getElementById("model")?.value || ""), teamModel(b)], held = again ? window.HCMcp?.heldForModels(again.run.connectedFrom, teamOf(bp)) || [] : [];
    if (held.length) return { error: window.HCMcp.runHeldText(held) };   // a run holding records a model it would use may not see is not run
    const task = again ? again.run.task : document.getElementById("amkTaskInput")?.value?.trim();
    if (again && !bp?.agents.length) return { error: "This run's blueprint was deleted or has no agents, so its team cannot run again." };
    if (!bp)   { await amkAlert("Select or create a blueprint first."); return; }
    if (!task && !again) { await amkAlert("Enter a task in the top bar before running."); return; }
    if (!bp.agents.length) { await amkAlert("Add at least one agent to the blueprint."); return; }
    const resume = !!again?.resume;
    let work = resume ? (again.run.work || again.run.task) : again ? window.HCSwarmTalk.teamTask(again.run, again.feedback, again.base) : task;
    if (again && getActive() !== bp) _selectBp(bp.id);   // so the graph shows the team that is working

    swarmAbortCtrl = new AbortController();
    const signal   = swarmAbortCtrl.signal;
    traceRunCount++;
    traceClock.reset();   // this run's first trace line is its zero

    setRunStatus("running", "Swarm running…");
    updateTraceDot("running");
    openTraceConsole();
    traceAdd("Orchestrator", again ? `Running the team again on "${task}" with feedback` : `Starting swarm — "${task}"`, "boss");
    traceAdd("Orchestrator", `Run ${traceRunCount} · blueprint ${bp.name || "Untitled"} · aggregation ${bp.aggregation || "synthesis"}`, "boss");

    document.getElementById("amkRunBtn").style.display  = "none";
    document.getElementById("amkStopBtn").style.display = "";
    const progressBar = document.getElementById("amkProgressBar");
    if (progressBar) progressBar.style.display = "";
    updateProgress(0);

    // Details only the person can give are asked for before anything is built.
    // A pass over an earlier run already carries them in its task.
    if (!again) {
      const asked = await askForDetails(task, signal);
      if (asked === null) {
        traceAdd("Orchestrator", "Run cancelled before the team started", "wait");
        setRunStatus("idle", "Cancelled");
        updateTraceDot("idle");
        swarmAbortCtrl = null;
        document.getElementById("amkRunBtn").style.display  = "";
        document.getElementById("amkStopBtn").style.display = "none";
        if (progressBar) progressBar.style.display = "none";
        return { stopped: true };
      }
      work = asked;
    }

    // A website build runs with the website rules on a copy. Written into the
    // saved team, they took a research team's web search away for good.
    //
    // Either way the run works on a copy, because what a team owes is worked
    // out for the task being run and not for the one it was made for: a team
    // saved for one request and run on another used to carry the first
    // request's deliverables into the second.
    // What the team owes, decided by a model that has read this task. It
    // cannot stop the run: when nothing answers, js/swarm/deliverables.js
    // works the list out from the request and the run carries on with that.
    const plan = resume && again.run.plan ? again.run.plan : await askForDeliverables(work, signal);
    const codeRun = isCodeBuildTask(task);
    const runBp = applyDeliverables(
      codeRun
        ? hardenGodBlueprint({ ...structuredClone(bp), agents: structuredClone(bp.agents).map((a) => ({ ...a, systemPrompt: window.HCPromptPrivacy.splitSwarm(a.systemPrompt || "").own })) }, task, [], window.HCSwarmTeamShape.isWebBuild(task, plan))   // the rules for this task, not those the team was saved with
        : deliverablesForRun(structuredClone(bp), work),
      plan,
    );
    const added = runBp.agents.filter(a => !bp.agents.some(b => b.id === a.id)).map(a => a.name);
    if (codeRun) traceAdd("Orchestrator", `${window.HCSwarmTeamShape.isWebBuild(task, plan) ? "Website" : "Code-build"} rules applied to this run only${added.length ? ` · added ${added.join(", ")}` : ""} · the saved team is unchanged`, "wait");
    traceAdd("Orchestrator", `This run owes ${DELIVERABLES.summaryOf({ items: runBp.artifactContracts || [], pieces: [] })} · ${(runBp.artifactContracts || []).map(a => a.name).join(", ")}`, "boss");

    // Reset all node statuses
    nodeStatuses = {};
    (bp.agents || []).forEach(a => updateNodeStatus(a.id, "idle"));
    traceAdd("Orchestrator", "Node statuses reset to idle", "wait");

    // Kept as a conversation of its own (src/js/swarm/runs.js); started after
    // any hardening above, so it records the agents that ran.
    const run = again
      ? window.HCSwarmRuns.continueRun(again.run, { blueprint: runBp, message: again.message, now: Date.now(), work, plan, resume })
      : window.HCSwarmRuns.startRun({ ...runBp, finalOutputAgentId: window.HCSwarmTeamShape.delivererOf(runBp.agents, runBp.dag?.edges, runBp.finalOutputAgentId).id || runBp.finalOutputAgentId }, work, plan);
    // Finishing a pass runs only the agents that failed and those after them — js/swarm/schedule.js.
    const pass = resume ? window.HCSwarmRuns.unfinished(again.run) : null;
    const rerun = pass ? window.HCSwarmSchedule.rerunSet(runBp.agents, runBp.dag?.edges, pass.failed) : null;
    const seed = pass ? Object.fromEntries(Object.entries(pass.done).filter(([id]) => !rerun.has(id))) : null;

    try {
      runConnected = window.HCMcp ? await window.HCMcp.offerForRun(teamOf(runBp), work) : null;   // read-only, when every model the run uses may see the records
      traceAdd("Orchestrator", "Entering DAG execution", "boss");
      const choice = seed ? { seed } : {};
      const rawResults = await runDAG(runBp, work, signal, choice);
      traceAdd("Orchestrator", "DAG returned raw results · entering aggregation", "boss");
      const finalOutput = await aggregateResults(runBp, rawResults, work, signal, choice.deliverer);
      traceAdd("Orchestrator", `Aggregation returned final output · ${String(finalOutput || "").length} chars`, "ok");

      // An agent that failed is part of the result, not a detail. A run that
      // said "task done" while two of its six agents had returned an error —
      // including the two whose job was to check the work — is how a broken
      // shop was handed over as a finished one.
      const broke = runBp.agents.filter(a => /^(?:Error|Skipped): /.test(String(rawResults[a.id] ?? ""))).length;
      const ran = runBp.agents.length - broke;
      traceAdd(
        "Orchestrator",
        !ran ? `No agent could answer, so nothing was built. ${String(Object.values(rawResults).find(r => /^Error: /.test(String(r))) || "").replace(/^Error: /, "").slice(0, 300)}`
          : broke ? `Swarm finished with ${broke} of ${runBp.agents.length} agent${runBp.agents.length === 1 ? "" : "s"} unable to answer — ${ran} did the work`
          : `Swarm complete — ${runBp.agents.length} agents, task done`,
        !ran ? "err" : broke ? "warn" : "ok",
      );
      const doneLabel = !ran ? "Failed · no agent could answer" : broke ? `Done · ${ran} of ${runBp.agents.length} agents` : `Done · ${runBp.agents.length} agents`;
      updateProgress(1);

      const result = normaliseAgentOutput(finalOutput);
      bp.lastRun = Date.now();
      // An agent that kept its answer from before is not recorded twice.
      const fresh = seed ? Object.fromEntries(Object.entries(rawResults).filter(([id]) => !(id in seed))) : rawResults;
      run.connectedFrom = [...new Set([...(run.connectedFrom || []), ...(runConnected?.read() || [])])];   // kept with the run, for heldForModels
      const kept = await window.HCSwarmRuns.finishRun(run, { results: fresh, finalOutput: result, base: again?.base, named: !!again && !resume });
      // The blueprint holds only the run's id; the result is copied into it
      // (localStorage, beside the keys) only when the run could not be kept.
      if (kept.run) { bp.lastRunId = kept.run.id; delete bp.lastOutput; }
      else { delete bp.lastRunId; bp.lastOutput = `**Swarm Result — ${bp.name}**\n\n*Task: ${task}*\n\n---\n\n${result}`; }
      traceAdd("Orchestrator", kept.run ? `Kept the run · ${kept.run.turns.length} turns` : `Could not keep the run: ${kept.error}`, kept.run ? "ok" : "warn");
      // The app reads the work itself before the person does
      // (src/js/swarm/project-check.js), and asks once for anything that will
      // not work at all to be put right. Nothing here can lose what the team
      // built: the run is already kept, and a repair can only add a version.
      const done = await repairWork(kept, runBp, signal);
      if (done.run) bp.lastRunId = done.run.id;
      setRunStatus(ran ? "done" : "error", doneLabel);
      updateTraceDot(ran ? "done" : "error");
      saveBlueprints();
      if (done.run || kept.run) await window.HCSwarmRuns.saveRun({ ...(done.run || kept.run), trace: window.HCSwarmDebug.traceRows(document.getElementById("amkTraceEntries")) }).catch(() => {});   // the run keeps the trace it left, for a report on it (js/swarm/debug-report.js)
      if (!again) window.HCSwarmWorkspace.open(bp, bp.lastRunId || kept.run?.id);
      // The result stays in the Swarm tab. It used to be pushed into the
      // normal chat as well — into whichever chat happened to be open.
      return { run: done.run || kept.run, error: kept.error };
    } catch (err) {
      if (err.name !== "AbortError") {
        traceAdd("Orchestrator", `Fatal error: ${err.message}`, "err");
        setRunStatus("error", "Error");
        updateTraceDot("error");
      } else {
        traceAdd("Orchestrator", "Run stopped by user", "wait");
        setRunStatus("idle", "Stopped");
        updateTraceDot("idle");
      }
      (bp.agents || []).forEach(a => { if (nodeStatuses[a.id] === "running") updateNodeStatus(a.id, "idle"); });
      return err.name === "AbortError" ? { stopped: true } : { error: err.message };
    } finally {
      swarmAbortCtrl = null;
      runConnected = null;
      document.getElementById("amkRunBtn").style.display  = "";
      document.getElementById("amkStopBtn").style.display = "none";
      setTimeout(() => {
        if (progressBar) progressBar.style.display = "none";
        updateProgress(0);
        (bp.agents || []).forEach(a => updateNodeStatus(a.id, "idle"));
        renderDAG();
      }, 3500);
    }
  }

  let _godAbortCtrl = null;

  // ── God Agent: auto-design blueprint from description ──────────────


  function parseBlueprintJson(raw) {
    if (!raw) return null;
    try { return JSON.parse(raw.trim()); } catch {}
    const block = window.HCFences.jsonBlock(raw);
    if (block != null) try { return JSON.parse(block.trim()); } catch {}
    const s = raw.indexOf("{"), e = raw.lastIndexOf("}");
    if (s !== -1 && e !== -1) try { return JSON.parse(raw.slice(s, e + 1)); } catch {}
    return null;
  }

  function deterministicBlueprint(desc, providerModels = []) {
    const codeTask = isCodeBuildTask(desc);
    const modelAt = (idx) => providerModels[idx % Math.max(providerModels.length, 1)]?.[1] || "";
    // A short piece of writing or a question is one agent's work — js/swarm/team-shape.js.
    if (!codeTask && window.HCSwarmTaskKind.effortOf(desc) === "small") {
      const one = { name: enforceTwoWordName("Quick Answer"), ...window.HCSwarmTeamShape.oneWriter(desc, modelAt(0)) };
      attachPlanningMetadata(one, desc);
      return one;
    }
    const base = {
      name: enforceTwoWordName(codeTask ? "Code Build" : "Smart Plan"),
      description: `Auto-generated fallback blueprint for: ${String(desc || "").slice(0, 120)}`,
      topology: "hierarchical",
      aggregation: "concat",
      supervisorModel: modelAt(0),
      agents: codeTask ? [
        { id: "a1", name: "Planner / Specifier", role: "analyst", systemPrompt: "Create a compact implementation brief: what is built and its parts, the files and what each holds, the data it uses, assumptions, and acceptance criteria.", tools: [], memory: "project", timeout: 120, retries: 1, temperature: 0.4, model: modelAt(3) },
        { id: "a2", name: "Lead Developer", role: "coder", systemPrompt: "Write the complete files your part of the plan owns, each in a code fence named with its exact file name, ready to run.", tools: [], memory: "project", timeout: 180, retries: 1, temperature: 0.35, model: modelAt(1) },
        { id: "a3", name: "Integration Engineer", role: "coder", systemPrompt: "Write the remaining files and what joins the parts: what loads what, how data moves between them, and how errors are handled, complete and ready to run.", tools: [], memory: "project", timeout: 150, retries: 1, temperature: 0.25, model: modelAt(4) },
        { id: "a4", name: "Validator / Critic", role: "validator", systemPrompt: "Check the files against the plan and the request: missing files, names that do not resolve, parts not joined up, unhandled errors. Output concrete fixes or corrected full code blocks only.", tools: [], memory: "project", timeout: 150, retries: 1, temperature: 0.25, model: modelAt(2) },
        { id: "a5", name: "Final Polisher / Supervisor", role: "supervisor", systemPrompt: "Merge everything into the final complete files, each in a named code fence, every file referring to the others correctly. Remove duplicated prose, specs, reports, and incomplete snippets.", tools: [], memory: "project", timeout: 180, retries: 1, temperature: 0.3, model: modelAt(0) },
      ] : [
        { id: "a1", name: "Lead Planner", role: "analyst", systemPrompt: "Create the plan, assumptions, dependencies, risks, and acceptance criteria.", tools: ["memory"], memory: "project", timeout: 120, retries: 1, temperature: 0.45, model: modelAt(2) },
        { id: "a2", name: "Specialist Analyst", role: "analyst", systemPrompt: "Handle the main specialist workstream and produce compact findings.", tools: ["memory"], memory: "project", timeout: 120, retries: 1, temperature: 0.55, model: modelAt(1) },
        { id: "a3", name: "Validator", role: "validator", systemPrompt: "Validate the specialist output and list concrete corrections.", tools: [], memory: "project", timeout: 120, retries: 1, temperature: 0.25, model: modelAt(3) },
        { id: "a4", name: "Final Synthesizer", role: "supervisor", systemPrompt: "Produce the final user-visible answer by reconciling all outputs.", tools: [], memory: "project", timeout: 150, retries: 1, temperature: 0.3, model: modelAt(0) },
      ],
      dag: codeTask ? {
        nodes: ["a1", "a2", "a3", "a4", "a5"],
        edges: [
          { from: "a1", to: "a2", reason: "Frontend uses planner brief" },
          { from: "a1", to: "a3", reason: "Interaction engineer uses planner brief" },
          { from: "a2", to: "a4", reason: "Validator reviews frontend artifacts" },
          { from: "a3", to: "a4", reason: "Validator reviews interaction/cart logic" },
          { from: "a2", to: "a5", reason: "Final supervisor receives frontend artifacts for final assembly" },
          { from: "a3", to: "a5", reason: "Final supervisor receives interaction/cart logic for final assembly" },
          { from: "a4", to: "a5", reason: "Final supervisor incorporates validation fixes" },
        ],
      } : {
        nodes: ["a1", "a2", "a3", "a4"],
        edges: [
          { from: "a1", to: "a2", reason: "Specialist uses planning brief" },
          { from: "a2", to: "a3", reason: "Validator reviews specialist output" },
          { from: "a2", to: "a4", reason: "Final supervisor receives specialist output" },
          { from: "a3", to: "a4", reason: "Final supervisor incorporates validation" },
        ],
      },
    };
    base.finalOutputAgentId = codeTask ? "a5" : "a4";
    attachPlanningMetadata(base, desc);
    return base;
  }

  /** A model from a provider the team does not use yet, marked as used; "" when there is none. */
  function spareModel(providerModels, usedProviders) {
    const of = (v) => (v?.startsWith("cloud:") ? v.split(":")[1] : "local");
    const model = (providerModels || []).map(([, v]) => v).find(v => !usedProviders.has(of(v))) || "";
    if (model) usedProviders.add(of(model));
    return model;
  }

  function ensureFinalPolisher(parsed, providerModels, usedProviders) {
    const hasFinalOwner = parsed.agents.some(a => window.HCSwarmTeamShape.kindOf(a) === "final");
    if (hasFinalOwner) return null;
    const idx = parsed.agents.length + 1;
    const model = spareModel(providerModels, usedProviders);
    const finalPolisher = {
      id: `a${idx}`,
      name: "Final Polisher",
      role: "supervisor",
      systemPrompt: "You are the final polisher. Revise the team output into final, production-ready code only. Keep only complete files and remove duplicated reports/specs.",
      tools: [],
      memory: "project",
      timeout: 150,
      retries: 1,
      temperature: 0.3,
      model,
    };
    parsed.agents.push(finalPolisher);
    parsed.dag.nodes.push(finalPolisher.id);
    return finalPolisher;
  }

  function ensureSupervisorAgent(parsed, providerModels, usedProviders, codeTask) {
    // An agent that finishes, not one that only has the supervisor role — js/swarm/team-shape.js.
    const existing = [...parsed.agents].reverse().find(a => window.HCSwarmTeamShape.kindOf(a) === "final");
    if (existing) return existing;
    if (codeTask) return ensureFinalPolisher(parsed, providerModels, usedProviders);
    const idx = parsed.agents.length + 1;
    const model = spareModel(providerModels, usedProviders);
    const supervisor = {
      id: `a${idx}`,
      name: "Final Synthesizer",
      role: "supervisor",
      systemPrompt: "You are the lead planning agent. Integrate specialist outputs into one final answer that directly satisfies the user's request, resolves conflicts, removes duplication, and states assumptions and residual risks.",
      tools: [],
      memory: "project",
      timeout: 150,
      retries: 1,
      temperature: 0.35,
      model,
    };
    parsed.agents.push(supervisor);
    parsed.dag.nodes.push(supervisor.id);
    return supervisor;
  }

  function prioritizeGodBlueprintModels(parsed, desc, providerModels) {
    if (!isBigAssignment(desc) || !Array.isArray(providerModels) || !providerModels.length) return;
    const bestByProvider = new Map(providerModels.map(([provider, value]) => [provider, value]));
    const roleProviderPreference = {
      supervisor: ["samba", "openrouter", "gemini", "groq", "cerebras", "local"],
      coder: ["openrouter", "samba", "cerebras", "groq", "gemini", "local"],
      validator: ["openrouter", "samba", "gemini", "cerebras", "groq", "local"],
      critic: ["openrouter", "samba", "gemini", "groq", "cerebras", "local"],
      analyst: ["samba", "openrouter", "gemini", "groq", "cerebras", "local"],
      researcher: ["groq", "openrouter", "gemini", "samba", "cerebras", "local"],
      writer: ["gemini", "openrouter", "samba", "groq", "cerebras", "local"],
      custom: ["openrouter", "samba", "gemini", "groq", "cerebras", "local"],
    };
    const riskRank = (agent) => {
      const name = `${agent.name || ""} ${agent.role || ""}`.toLowerCase();
      if (/boss|supervisor|polish|synthes/.test(name)) return 100;
      if (/coder|developer|front|back|validator|critic|qa|review/.test(name)) return 90;
      if (/planner|architect|spec|analyst/.test(name)) return 80;
      if (/research/.test(name)) return 55;
      return 40;
    };
    const used = new Set();
    [...parsed.agents].sort((a, b) => riskRank(b) - riskRank(a)).forEach(agent => {
      const current = agent.model || "";
      let provider = current.startsWith("cloud:") ? current.split(":")[1] : (current ? "local" : "");
      const role = roleProviderPreference[agent.role] ? agent.role : "custom";
      const preferred = roleProviderPreference[role];
      const replacement = preferred
        .map(p => providerModels.find(([providerName]) => providerName === p && !used.has(providerName)))
        .find(Boolean) || providerModels.find(([p]) => !used.has(p));
      if (!provider || used.has(provider) || replacement) {
        if (replacement) {
          provider = replacement[0];
          agent.model = replacement[1];
        } else if (provider && bestByProvider.has(provider)) {
          agent.model = bestByProvider.get(provider);
        }
      } else if (provider && bestByProvider.has(provider)) {
        agent.model = bestByProvider.get(provider);
      }
      if (provider) used.add(provider);
    });
  }

  function normalizeGodBlueprintEnums(parsed, desc) {
    const validTopologies = new Set(["pipeline", "parallel", "hierarchical", "debate", "reflexion", "router", "mesh", "sequential"]);
    const validAggregations = new Set(["synthesis", "voting", "best_of_n", "hierarchical", "concat"]);
    if (!validTopologies.has(parsed.topology)) {
      parsed.topology = isBigAssignment(desc) ? "hierarchical" : "pipeline";
    }
    if (!validAggregations.has(parsed.aggregation)) {
      parsed.aggregation = isCodeBuildTask(desc) ? "concat" : "synthesis";
    }
  }

  /**
   * What the team owes, and the room it has to do it in.
   *
   * These used to come from a table keyed by a category, so every build was
   * given the same three files and the same bar — which is why a shop had
   * nowhere to put its catalogue and a portfolio was marked against a cart it
   * was never asked for. The architect's own answer is read first, and
   * js/swarm/deliverables.js checks it and puts back anything the request
   * plainly needs; when it answered nothing, the same file works the list out
   * from the request. Either way the result is this task's, not a category's.
   */
  function attachPlanningMetadata(parsed, desc) {
    parsed.taskCategory = parsed.taskCategory || classifyTask(desc);
    parsed.requiresBackend = typeof parsed.requiresBackend === "boolean" ? parsed.requiresBackend : taskRequiresBackend(desc);
    const plan = DELIVERABLES.merge(
      Array.isArray(parsed.artifactContracts) && parsed.artifactContracts.length
        ? { kind: parsed.deliverableKind, bar: parsed.qualityGates, items: parsed.artifactContracts.map((a) => ({ name: a.name, owner: a.ownerRole, required: a.required, format: a.format })) }
        : null,
      desc,
    );
    parsed.deliverableKind = plan.kind;
    parsed.artifactContracts = DELIVERABLES.contractsOf(plan);
    parsed.qualityGates = plan.bar;
    // The room follows the size of what is being made. A fixed six thousand
    // characters per dependency is less than one page of a shop, so the agent
    // that had to put the files together received them cut and wrote its own.
    parsed.budgetControls = { ...DELIVERABLES.budgetsFor(plan), ...(parsed.budgetControls || {}) };
  }

  /**
   * The deliverables for the task actually being run.
   *
   * A team designed for one request carries its architect's own answer, and
   * that still applies when it is run on that request. Run on a different one
   * it does not, so the answer is dropped and the deliverables are worked out
   * again from what is being asked. Always on a copy — the saved team is never
   * rewritten by a run.
   */
  function deliverablesForRun(copy, task) {
    const madeFor = String(copy.task || "").trim();
    const running = String(task || "").trim();
    if (madeFor && running && madeFor !== running) {
      delete copy.artifactContracts;
      delete copy.qualityGates;
      // And the room they were given. attachPlanningMetadata lets what a team
      // already carries win over what is worked out, so that the architect's
      // own choice is kept — but a saved team carries the merged result of an
      // earlier task, which would then win for ever.
      delete copy.budgetControls;
    }
    attachPlanningMetadata(copy, running || madeFor);
    return copy;
  }

  function ensureEdgeReasons(parsed) {
    const byId = Object.fromEntries((parsed.agents || []).map(a => [a.id, a]));
    parsed.dag.edges = (parsed.dag.edges || []).map(e => {
      if (e.reason) return e;
      const from = byId[e.from]?.name || e.from;
      const to = byId[e.to]?.name || e.to;
      return { ...e, reason: `${to} depends on ${from} output` };
    });
  }

  function missingRoleTemplates(parsed, desc, usedProviders, providerModels) {
    const text = (agent) => `${agent.name || ""} ${agent.role || ""}`.toLowerCase();
    const has = (re) => (parsed.agents || []).some(a => re.test(text(a)));
    const pickModel = () => {
      const model = (providerModels || []).map(([, v]) => v).find(v => {
        const p = v?.startsWith("cloud:") ? v.split(":")[1] : "local";
        return !usedProviders.has(p);
      }) || "";
      if (model) usedProviders.add(model.startsWith("cloud:") ? model.split(":")[1] : "local");
      return model;
    };
    const out = [];
    if (!has(/planner|spec|architect|research|analyst/)) out.push({
      name: "Planner", role: "analyst", temperature: 0.4, tools: isCodeBuildTask(desc) ? [] : ["memory"],
      systemPrompt: "Create the compact plan, assumptions, deliverables, dependencies, and acceptance criteria for the task."
    });
    if (isCodeBuildTask(desc) && !has(/front|html|css|javascript|developer|coder/)) out.push({
      name: window.HCSwarmTeamShape.isWebBuild(desc) ? "Frontend Developer" : "Developer", role: "coder", temperature: 0.35, tools: [],
      systemPrompt: "Produce the complete files the plan owes, with filename-tagged code fences."
    });
    if (!has(/critic|validator|qa|review/)) out.push({
      name: "Validator", role: "validator", temperature: 0.25, tools: [],
      systemPrompt: "Validate the artifacts against the quality gates and output concrete fixes only."
    });
    if (!has(/boss|supervisor|polish|synthes/)) out.push({
      name: isCodeBuildTask(desc) ? "Final Polisher" : "Final Synthesizer", role: "supervisor", temperature: 0.3, tools: [],
      systemPrompt: "Produce the final user-visible output after reconciling all upstream artifacts."
    });
    return out.map((tpl, idx) => ({
      id: `a${(parsed.agents || []).length + idx + 1}`,
     
      memory: "project",
      timeout: /coder|supervisor|validator/.test(tpl.role) ? 150 : 120,
      retries: 1,
      model: pickModel(),
      ...tpl,
    }));
  }

  function hardenGodBlueprint(parsed, desc, providerModels, web = window.HCSwarmTeamShape.isWebBuild(desc)) {   // web: a website's rules, or a program's (js/swarm/team-shape.js)
    if (!parsed || !Array.isArray(parsed.agents)) return parsed;
    const codeTask = isCodeBuildTask(desc);
    const bigTask = isBigAssignment(desc);
    if (!parsed.dag) parsed.dag = { nodes: parsed.agents.map(a => a.id), edges: [] };
    parsed.dag.nodes = parsed.agents.map(a => a.id);
    parsed.dag.edges = Array.isArray(parsed.dag.edges) ? parsed.dag.edges : [];
    normalizeGodBlueprintEnums(parsed, desc);
    attachPlanningMetadata(parsed, desc);
    prioritizeGodBlueprintModels(parsed, desc, providerModels);
    if (!codeTask && !bigTask) return parsed;

    const usedProviders = new Set(parsed.agents.map(a => {
      if (!a.model) return "";
      return a.model.startsWith("cloud:") ? a.model.split(":")[1] : "local";
    }).filter(Boolean));
    const finalOwner = ensureSupervisorAgent(parsed, providerModels, usedProviders, codeTask);

    parsed.topology = "hierarchical";
    parsed.aggregation = "concat";

    parsed.agents.forEach(agent => {
      const nameRole = `${agent.name} ${agent.role}`;
      const planningContract = `\n\nORCHESTRATION CONTRACT:\n- Task category: ${parsed.taskCategory}.\n- Required artifacts: ${(parsed.artifactContracts || []).map(a => a.name).join(", ")}.\n- Quality gates: ${(parsed.qualityGates || []).join("; ")}.\n- Keep dependency context under ${parsed.budgetControls?.maxContextCharsPerDependency || 4000} chars and intermediate output under ${parsed.budgetControls?.maxIntermediateWords || 900} words unless producing final code files.`;
      if (codeTask) agent.tools = [];
      else if (/boss|supervisor|critic|validator|qa|review/i.test(nameRole)) agent.tools = [];
      agent.timeout = Math.max(agent.timeout || 120, /coder|developer|front|back|boss|supervisor|critic|validator/i.test(nameRole) ? 150 : 90);
      agent.temperature = /critic|validator|boss|supervisor|coder|developer/i.test(nameRole) ? Math.min(agent.temperature ?? 0.5, 0.4) : (agent.temperature ?? 0.6);
      if (codeTask && !/STRICT CODE-BUILD CONTRACT/.test(agent.systemPrompt || "")) {
        agent.systemPrompt = `${agent.systemPrompt || `You are ${agent.name}.`}${window.HCSwarmTeamShape.codeContractFor(agent, web)}`;
      } else if (!codeTask && /boss|supervisor|polish|aggregator|synthes/i.test(nameRole) && !/LEAD SYNTHESIS CONTRACT/.test(agent.systemPrompt || "")) {
        agent.systemPrompt = `${agent.systemPrompt || `You are ${agent.name}.`}\n\nLEAD SYNTHESIS CONTRACT:\n- Produce the final answer only after reconciling specialist outputs.\n- State key assumptions, tradeoffs, risks, and acceptance criteria when useful.\n- Remove duplicated intermediate reasoning and deliver one coherent result.`;
      }
      if (!/ORCHESTRATION CONTRACT/.test(agent.systemPrompt || "")) {
        agent.systemPrompt = `${agent.systemPrompt || `You are ${agent.name}.`}${planningContract}`;
      }
    });

    // Planners, makers, checkers and one deliverer, each agent in one layer —
    // js/swarm/team-shape.js. A planner with the supervisor role used to be
    // chosen as the deliverer because it came first.
    const TEAM = window.HCSwarmTeamShape;
    const layers = TEAM.layersOf(parsed.agents);
    if (layers.deliverer) parsed.finalOutputAgentId = layers.deliverer.id;
    parsed.dag.edges = TEAM.edgesOf(layers);
    ensureEdgeReasons(parsed);
    return parsed;
  }

  async function runGodAgent() {
    const desc = document.getElementById("amkGodTextarea")?.value?.trim();
    if (!desc) return;

    const spinner    = document.getElementById("amkGodSpinner");
    const statusText = document.getElementById("amkGodStatusText");
    const genBtn     = document.getElementById("amkGodGenerateBtn");
    const cancelBtn  = document.getElementById("amkGodCancelBtn");
    if (spinner)    spinner.classList.add("visible");
    if (statusText) statusText.textContent = "Designing your swarm…";
    if (genBtn)     genBtn.disabled = true;
    if (cancelBtn)  cancelBtn.disabled = false;

    _godAbortCtrl = new AbortController();
    const signal = _godAbortCtrl.signal;

    const modelValue = document.getElementById("amkGodModelSelect")?.value
                    || document.getElementById("model")?.value || "llama3.2";

    // Build one strong representative model per provider for God Agent to assign.
    // For big assignments, choose frontier/famous/larger models instead of the first dropdown option.
    const bigTask = isBigAssignment(desc);
    const allOpts = window.HCModelRoutes.notCooling(Array.from(document.getElementById("model")?.options || []).filter(o => !o.dataset.pictures)
      .map(o => ({ value: o.value, label: o.textContent || o.label || o.value }))
      // A model a provider has said is gone is not offered to a new team, nor
      // one on the other side of the model it is designed on: a cloud team
      // given a local model loaded it on the machine mid-run, and a local
      // team keeps its task off the cloud; nor, unless every one was, one found out of quota a short while ago (js/model-routes.js).
      .filter(o => o.value && !o.disabled && !o.value.startsWith("─") && !window.HCModelRoutes.isRetired(o.value)
        && (window.HCModelRoutes.providerOf(o.value) === "local") === (window.HCModelRoutes.providerOf(modelValue) === "local")));
    const providerOptions = {};   // provider → [{ value, label }]
    allOpts.forEach(o => {
      const provider = o.value.startsWith("cloud:") ? o.value.split(":")[1] : "local";
      if (!providerOptions[provider]) providerOptions[provider] = [];
      providerOptions[provider].push(o);
    });
    const unordered = Object.entries(providerOptions)
      .map(([provider, options]) => {
        const best = window.HCSwarmModelStrength.best(options, bigTask);   // js/swarm/model-strength.js
        return [provider, best?.value || options[0]?.value || "", best?.label || options[0]?.label || ""];
      })
      .filter(([, value]) => value);
    const providerModels = window.HCModelSpeed.order(unordered, (m) => m[1], (m) => window.HCSwarmModelStrength.score(m[1], m[2], bigTask));
    const numProviders = providerModels.length;
    // Sized to the task, and to one computer when the team is local — js/swarm/task-kind.js.
    const agentBounds = recommendedAgentBounds(desc, { local: window.HCModelRoutes.providerOf(modelValue) === "local" });

    const modelListStr = providerModels.length
      ? `\nAvailable providers and their best representative model for this assignment:\n${providerModels.map(([p, v, label]) => `  Provider "${p}" → model value: "${v}" (${label})`).join("\n")}\n\nModel assignment guidance:\n- This request is ${bigTask ? "a BIG assignment: prioritize the strongest models listed above for planner, coder, validator, and final supervisor roles. They are listed with the ones that answer in time first; a model that must answer within minutes is worth more than a larger one that may not." : "a normal assignment: balance speed and quality."}\n- For large code/product builds, prefer Pro/R1/V3/Maverick/Nemotron/Hermes/Qwen3/405B/235B/120B/70B-class models over flash/lite/instant/small models.\n- groq → fast inference, good for researcher/analyst; use its largest available model for big tasks\n- gemini → long context, best when Pro is available; avoid Lite for big tasks\n- cerebras → ultra-fast; use its largest available model for coding/validation if available\n- samba → mega-scale, good for complex reasoning/supervisor/final synthesis roles\n- openrouter → diverse frontier/famous models, good for coder/critic/supervisor roles\n- local → fallback only unless it is clearly the strongest available local model\nUse different providers whenever possible. With ${numProviders} providers available, assign the strongest providers to the highest-risk roles first; provider count must not force extra agents.`
      : `\nLeave model as "" for all agents.`;

    const minAgents = agentBounds.min;

    const GOD_SYSTEM = `You are an Agent Architect AI. Design a multi-agent swarm blueprint for the user's request.

Think like a senior planning and orchestration agent before writing JSON:
- Define the concrete deliverables and the final owner who will produce the user-visible answer.
- Identify assumptions, dependencies, major risks, and acceptance criteria.
- Choose topology from real dependency structure, not habit. Parallelize independent work.
- Assign each agent a narrow responsibility, explicit output contract, and only the tools it truly needs.
- Budget context: upstream agents should pass compact artifacts, not long essays.
- Budget model strength: reserve the strongest models for planning, code generation, validation, and final synthesis.
- Include validation/revision whenever the task has meaningful quality risk.
- Avoid overstaffing. Add agents only when they reduce dependency risk or enable useful parallel work.

Return ONLY valid JSON in this exact format — no markdown, no explanation:
{
  "name": "Blueprint Name",
  "description": "One sentence description",
  "taskCategory": "code_build|research|strategy|data_analysis|creative|debugging|security|complex_planning|general",
  "requiresBackend": false,
  "topology": "CHOOSE_ONE_ALLOWED_TOPOLOGY",
  "aggregation": "CHOOSE_ONE_ALLOWED_AGGREGATION",
  "supervisorModel": "",
  "finalOutputAgentId": "aN",
  "artifactContracts": [
    {"name": "artifact.ext", "ownerRole": "coder", "required": true, "format": "complete file or compact artifact"}
  ],
  "qualityGates": ["gate the final supervisor must verify"],
  "budgetControls": {
    "maxContextCharsPerDependency": 4000,
    "maxIntermediateWords": 900,
    "finalOutputOwnerOnly": true,
    "allowToolUseByDefault": false
  },
  "agents": [
    {
      "id": "a1",
      "name": "Agent Name",
      "role": "researcher",
      "systemPrompt": "You are a...",
      "tools": ["web_search","fetch_url","wikipedia"],
      "memory": "project",
      "timeout": 120,
      "retries": 1,
      "temperature": 0.7,
      "model": ""
    }
  ],
  "dag": {
    "nodes": ["a1","a2"],
    "edges": [{"from": "a1", "to": "a2", "reason": "a2 depends on a1 output"}]
  }
}

Rules:
- Use ${agentBounds.min}-${agentBounds.max} agents. Target ${agentBounds.target}; choose fewer only when the task is simple and choose more only when responsibilities are genuinely independent.${agentBounds.effort === "small" ? `
- This is a small task: one agent who writes the answer is right, with a second only to check it. Give no agent tools unless the task needs something it cannot know.` : ""}
- Use different providers when enough providers are available; never add agents just to use more providers.
- Agents with no incoming edges run first in parallel
- Use sequential IDs: a1, a2, a3…
- Valid roles: researcher, writer, critic, coder, analyst, validator, supervisor, custom
- Replace CHOOSE_* placeholders with valid values from the allowed lists below.
- finalOutputAgentId MUST point to the agent that runs LAST and produces what the user sees (a final polisher or synthesizer), never a planner that runs first.
- artifactContracts MUST list the concrete outputs expected from the swarm.
- qualityGates MUST list objective checks the final supervisor should apply.
- budgetControls MUST prevent context bloat and unnecessary tool use.
- Every DAG edge MUST include a reason.

TOPOLOGY — choose the one that best matches the task structure:
- "pipeline"      → sequential steps where each agent builds on the previous (research → draft → edit → publish)
- "parallel"      → independent agents all work simultaneously then results are merged (multi-source research, multi-angle analysis)
- "hierarchical"  → one supervisor breaks down the task and delegates to workers, then synthesizes (project management, complex planning)
- "debate"        → agents argue opposing sides then a moderator produces a final verdict (decision making, pros/cons, risk analysis)
- "reflexion"     → an agent produces output, a critic reviews it, then the first revises — iterative improvement (writing quality, code review loops)
- "router"        → first agent classifies/routes the request, then a specialist handles it (multi-domain Q&A, triage)
- "mesh"          → every agent can talk to every other agent — fully connected (creative brainstorming, open-ended exploration)

AGGREGATION — choose how final results are combined:
- "synthesis"     → an LLM merges all outputs into one coherent answer (best for pipeline, reflexion)
- "voting"        → agents vote and majority wins (best for parallel with same question, debate)
- "best_of_n"     → pick the single best output by quality score (best for parallel creative tasks)
- "hierarchical"  → supervisor agent explicitly orchestrates and combines (best for hierarchical topology)
- "concat"        → no extra LLM aggregation; use with finalOutputAgentId when the final owner already produced the deliverable

CODE / WEBSITE TASKS — mandatory rules when the user asks for a website, app, frontend/backend, HTML/CSS/JS, "full working", or "code only":
- Use "hierarchical" topology and "concat" aggregation.
- Include a Final Polisher / Supervisor as the final downstream agent.
- Do NOT make a simple linear pipeline where frontend waits on backend or backend waits on frontend.
- Use this DAG shape: Planner/Spec first → independent builders in parallel → Validator/Critic → Final Polisher.
- Coder agents must output complete files only in fenced code blocks with filenames.
- Backend agents must output NO_BACKEND_NEEDED when a static website is enough.
- Validator agents output concrete fixes or corrected code blocks, not long reports.
- Do not give code-building agents web/fetch tools unless the request explicitly requires external research.
- Never instruct any agent to create DOCX/PDF/report documents for a code-only website task.
- Keep intermediate specs compact so the final supervisor receives files, not essays.
- For professional websites, assign explicit ownership for visual polish, responsive layout, real visible images, animation behavior, and interaction wiring.
- If the request asks for images/products/gallery, require remote HTTPS image URLs, alt text, stable image dimensions/aspect ratios, object-fit CSS, and inline SVG/data URI fallbacks for failed image loads.
- If the request asks for a cart, require add/remove/quantity/count/total/empty-state/localStorage behavior and validation that every cart button works.
- If the request asks for hearts/SVGs/animations, require actual inline SVG icons and CSS transitions/keyframes with reduced-motion support.
- Set requiresBackend true only for auth, database, checkout/payment, admin, APIs, inventory, booking, order submission/storage, or server-side persistence. A simple cart/gift picker can be static with localStorage and does not require backend by itself.

BIG NON-CODE ASSIGNMENTS — mandatory rules for complex research, strategy, planning, analysis, or business tasks:
- Use hierarchical topology: a lead planner first, a final synthesizer last as finalOutputAgentId.
- Use this DAG shape: Lead Planner → parallel specialists → Critic/Validator → Final Synthesizer.
- Give each specialist a distinct angle. Do not create generic "Agent 1" filler roles.
- The final supervisor must reconcile conflicts, state assumptions, call out risks, and produce the final answer.

For tools, pick from: memory, knowledge, web_search, fetch_url, wikipedia, pubmed, datetime, calculate, code_interpreter
Return ONLY the JSON object, nothing else
${modelListStr}`;

    try {
      // A short piece or a question is one writer's work: the team is built
      // here, with no model asked to design it. A small model asked designed
      // three agents with tools, and they fetched pages that do not exist.
      const small = agentBounds.effort === "small";
      if (small && statusText) statusText.textContent = "A short task — one writer…";
      // Whichever model can answer designs it (js/model-routes.js); with none, the team is built here.
      const godMessages = [{ role: "system", content: GOD_SYSTEM }, { role: "user", content: `Design a swarm for: ${desc}` }];
      const r = small ? { content: "" } : { content: await window.HCModelRoutes.askWithFailover({ start: modelValue, options: menuModels, signal, call: async (m, s) => (await callAgentLLM(m, godMessages, s, 0.3))?.content || "",
        onSwitch: (f, t, why) => { if (statusText) statusText.textContent = `${modelTraceLabel(f)}: ${why}. Asking ${modelTraceLabel(t)}…`; } }).then(a => a.text).catch(e => { if (e.name === "AbortError" || signal.aborted) throw e; return ""; }) };
      if (signal.aborted) return;

      const parsedRaw = parseBlueprintJson(r.content || "");
      let parsed = parsedRaw;

      if (!parsed || !Array.isArray(parsed.agents)) {
        if (statusText && !small) statusText.textContent = r.content ? "God output was invalid. Building fallback blueprint…" : "No model could design the team. Building it here…";
        parsed = deterministicBlueprint(desc, small ? [[window.HCModelRoutes.providerOf(modelValue), modelValue, modelValue]] : providerModels);
      }
      if (statusText) statusText.textContent = "Hardening blueprint…";
      parsed = hardenGodBlueprint(parsed, desc, providerModels);
      const codeTask = isCodeBuildTask(desc);

      // Ensure required fields and normalize agents
      if (!parsed.dag) parsed.dag = { nodes: parsed.agents.map(a => a.id), edges: [] };
      const fit = (v) => window.HCSwarmModelStrength.fitToOffered(v, allOpts.map(o => o.value), providerModels, modelValue);   // only models it was offered
      parsed.supervisorModel = parsed.supervisorModel ? fit(parsed.supervisorModel) : parsed.supervisorModel;
      parsed.agents = parsed.agents.map(a => ({
        ...a,
        tools: Array.isArray(a.tools) ? a.tools : (codeTask || agentBounds.effort === "small" ? [] : [...ALL_TOOL_IDS]),
        model: a.model ? fit(a.model) : "",
        memory: a.memory || "project",
        timeout: a.timeout || 120,
        retries: a.retries || 1,
        temperature: a.temperature ?? 0.7,
      }));

      // Enforce unique providers — if two agents share a provider, reassign from the unused pool
      const usedProviders = new Set();
      const unusedPool = providerModels.map(([, v]) => v); // all available models
      parsed.agents.forEach(a => {
        const provider = a.model?.startsWith("cloud:") ? a.model.split(":")[1] : (a.model ? "local" : "");
        if (!provider || usedProviders.has(provider)) {
          // Find a provider not yet used
          const replacement = unusedPool.find(v => {
            const p = v.startsWith("cloud:") ? v.split(":")[1] : "local";
            return !usedProviders.has(p);
          });
          if (replacement) {
            a.model = replacement;
            const p = replacement.startsWith("cloud:") ? replacement.split(":")[1] : "local";
            usedProviders.add(p);
          }
        } else {
          usedProviders.add(provider);
        }
      });

      // Add specific missing roles only; never create generic filler agents.
      if (parsed.agents.length < minAgents) {
        for (const agent of missingRoleTemplates(parsed, desc, usedProviders, providerModels)) {
          if (parsed.agents.length >= minAgents) break;
          parsed.agents.push(agent);
          if (!parsed.dag.nodes.includes(agent.id)) parsed.dag.nodes.push(agent.id);
        }
      }
      if (isBigAssignment(desc)) parsed = hardenGodBlueprint(parsed, desc, providerModels);
      else {
        attachPlanningMetadata(parsed, desc);
        ensureEdgeReasons(parsed);
      }
      // No more agents than the task was sized for — js/swarm/team-shape.js.
      const cut = window.HCSwarmTeamShape.trimTo(parsed.agents, agentBounds.max);
      if (cut) { parsed.agents = cut.agents; parsed.dag = { nodes: cut.agents.map(a => a.id), edges: cut.edges }; parsed.finalOutputAgentId = cut.deliverer; ensureEdgeReasons(parsed); }
      // Typed in the bar for this new team, the goal is not the blueprint that was open's task: that one gets its own back.
      if (taskBefore && desc === document.getElementById("amkTaskInput")?.value?.trim()) { const was = blueprints.find(b => b.id === taskBefore.id); if (was) was.task = taskBefore.task; taskBefore = null; }
      const bp = createBlueprint(enforceTwoWordName(parsed.name || "God Swarm"), parsed);
      bp.description = parsed.description || desc;
      bp.task = desc;
      saveBlueprints();

      closeGodModal();
      setActive(bp.id);
      renderAll();
      if (document.getElementById("amkTaskInput")) document.getElementById("amkTaskInput").value = desc;   // the task, ready to run

      if (statusText) statusText.textContent = "";
    } catch (err) {
      if (err.name === "AbortError" || signal?.aborted) {
        if (statusText) statusText.textContent = "";
      } else {
        if (statusText) statusText.textContent = "Error: " + err.message;
      }
    } finally {
      _godAbortCtrl = null;
      if (spinner)   spinner.classList.remove("visible");
      if (genBtn)    genBtn.disabled = false;
    }
  }

  // ── Inspector: read form → save to agent ──────────────────────────
  function saveAgentFromInspector() {
    const bp    = getActive();
    const agent = bp && bp.agents.find(a => a.id === selectedAgentId);
    if (!agent) return;

    const g = (id) => document.getElementById(id);
    agent.name        = g("amkFName")?.value.trim()   || agent.name;
    agent.icon        = g("amkFIcon")?.dataset.val     || agent.icon;
    agent.role        = g("amkFRole")?.value           || agent.role;
    agent.systemPrompt= g("amkFSystem")?.value.trim() ? window.HCPromptPrivacy.joinSwarm(g("amkFSystem").value.trim(), agent.systemPrompt) : agent.systemPrompt;   // the app's sections stay behind what was typed (js/prompt-privacy.js)
    agent.model       = g("amkFModel")?.value          || "";
    agent.memory      = g("amkFMemory")?.value         || "project";
    agent.temperature = parseFloat(g("amkFTemp")?.value) || 0.7;
    agent.timeout     = parseInt(g("amkFTimeout")?.value, 10) || 120;
    agent.retries     = parseInt(g("amkFRetries")?.value, 10) || 1;

    const checks = document.querySelectorAll(".amkToolCheck:checked");
    agent.tools = Array.from(checks).map(c => c.value);

    saveBlueprints();
    renderDAG();
  }

  // ── UI: Progress & Status ──────────────────────────────────────────
  function updateProgress(frac) {
    const fill = document.getElementById("amkProgressFill");
    if (fill) fill.style.width = Math.round(Math.min(1, frac) * 100) + "%";
  }

  function setRunStatus(cls, text) {
    const el = document.getElementById("amkRunStatus");
    if (!el) return;
    el.className = "amk-run-status" + (cls !== "idle" ? " " + cls : "");
    el.textContent = text;
  }

  // ── Trace console ──────────────────────────────────────────────────
  //
  // Zero is the run's first line, not the moment this module loaded. It is
  // reset where a run begins, in runSwarm.
  const traceClock = window.HCTraceTime.clock();

  const TRACE_SVGS = {
    boss: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 12.5h10"/><path d="M4 10l2.5-6 1.5 3 1.5-3L12 10"/><path d="M4 10h8"/></svg>`,
    run:  `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5 12.5 8 4 13.5Z"/></svg>`,
    ok:   `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3 8.2 3.1 3.1L13 4.5"/></svg>`,
    wait: `<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.5"/><path d="M8 4.8V8l2.1 2.1"/></svg>`,
    warn: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2 14 13H2Z"/><path d="M8 6v3"/><path d="M8 11.5h.01"/></svg>`,
    err:  `<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.5"/><path d="m5.8 5.8 4.4 4.4M10.2 5.8l-4.4 4.4"/></svg>`,
    tool: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9.5 2.5a3.3 3.3 0 0 0 4 4L7 13 3 13l.1-4Z"/></svg>`,
    file: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9 2.5H4.5A1.5 1.5 0 0 0 3 4v8a1.5 1.5 0 0 0 1.5 1.5h7A1.5 1.5 0 0 0 13 12V6.5Z"/><path d="M9 2.5v4h4"/><path d="M6 10h4"/></svg>`,
    retry:`<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 7a4 4 0 0 1 6.8-2.8L12 5.4"/><path d="M12 2.5v2.9H9.1"/><path d="M12 9a4 4 0 0 1-6.8 2.8L4 10.6"/><path d="M4 13.5v-2.9h2.9"/></svg>`,
  };

  function traceIconFor(message, statusCls) {
    if (/^Tool call:/.test(message)) return TRACE_SVGS.tool;
    if (/^File ready:/.test(message)) return TRACE_SVGS.file;
    if (/^Retrying\b|Rate limit\b/i.test(message)) return TRACE_SVGS.retry;
    return TRACE_SVGS[statusCls] || TRACE_SVGS.wait;
  }

  function traceAdd(agentName, message, statusCls, tokens) {
    const list = document.getElementById("amkTraceEntries");
    if (!list) return;
    const elapsed = traceClock.stamp();
    const el = document.createElement("div");
    el.className = "amk-trace-entry";
    const roleColor = Object.keys(ROLE_COLORS).reduce((acc, key) => {
      if (agentName.toLowerCase().includes(key)) return ROLE_COLORS[key];
      return acc;
    }, "#8899aa");
    el.innerHTML =
      `<span class="trace-time">[${elapsed}]</span>` +
      `<span class="trace-agent trace-${statusCls}" style="color:${agentName === "Orchestrator" || agentName === "Aggregator" ? "var(--amk-amber)" : roleColor}">${escHtml(agentName)}</span>` +
      `<span class="trace-icon trace-${statusCls}">${traceIconFor(message, statusCls)}</span>` +
      `<span class="trace-msg trace-${statusCls}">${escHtml(message)}</span>` +
      (tokens ? `<span class="trace-tokens">${escHtml(String(tokens))}</span>` : "");
    list.appendChild(el);
    window.HCFollow.keep(list);
    const summary = document.getElementById("amkTraceSummary");
    if (summary) summary.textContent = message.slice(0, 60);
    return el;
  }

  /** A line that keeps saying what an agent is waiting on — js/trace-live.js. */
  function traceLive(agentName, message, statusCls, options = {}) {
    if (!window.HCTraceLive) return { heard() {}, done() {} };
    return window.HCTraceLive.attach(traceAdd(agentName, message, statusCls), {
      selector: ".trace-msg", message,
      summary: () => document.getElementById("amkTraceSummary"), cap: 60,
    }, options);
  }


  function updateTraceDot(status) {
    const dot = document.getElementById("amkTraceDot");
    if (dot) dot.className = "amk-trace-dot" + (status !== "idle" ? " " + status : "");
  }

  function openTraceConsole() {
    const tc = document.getElementById("amkTraceConsole");
    if (tc) { tc.classList.remove("collapsed"); tc.classList.add("expanded"); }
  }

  function escHtml(s) {
    return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
  }

  // ── DAG rendering ──────────────────────────────────────────────────
  function updateNodeStatus(agentId, status) {
    nodeStatuses[agentId] = status;
    const g = document.querySelector(`#amkDagNodes [data-id="${agentId}"]`);
    if (!g) return;
    g.className.baseVal = `amk-node ${status}`;
    const dot = g.querySelector(".ns-dot");
    const dotColors = { idle: "rgba(255,255,255,0.2)", running: "#7c6af5", done: "#5fb88a", error: "#d98a85" };
    if (dot) dot.setAttribute("fill", dotColors[status] || dotColors.idle);
  }

  function renderDAG() {
    const bp = getActive();
    const nodesLayer = document.getElementById("amkDagNodes");
    const edgesLayer = document.getElementById("amkDagEdges");
    const emptyDag   = document.getElementById("amkEmptyDag");
    if (!nodesLayer || !edgesLayer) return;

    nodesLayer.innerHTML = "";
    edgesLayer.innerHTML = "";

    if (!bp || !bp.agents.length) {
      if (emptyDag) emptyDag.style.display = "";
      return;
    }
    if (emptyDag) emptyDag.style.display = "none";

    const agents = bp.agents;
    const edges  = bp.dag?.edges || [];
    _dagTransform(); // apply current pan/zoom to content group

    // Draw edges
    for (const e of edges) {
      const fromPos = nodePositions[e.from];
      const toPos   = nodePositions[e.to];
      if (!fromPos || !toPos) continue;

      const x1 = fromPos.x + NODE_W, y1 = fromPos.y + NODE_H / 2;
      const x2 = toPos.x,            y2 = toPos.y   + NODE_H / 2;
      const cx = (x1 + x2) / 2;

      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", `M${x1},${y1} C${cx},${y1} ${cx},${y2} ${x2},${y2}`);
      path.setAttribute("fill", "none");
      path.setAttribute("stroke", "rgba(124,106,245,0.5)");
      path.setAttribute("stroke-width", "1.8");
      path.setAttribute("marker-end", "url(#amk-arrow)");
      path.setAttribute("stroke-dasharray", nodeStatuses[e.from] === "running" ? "6,3" : "none");

      const gEdge = document.createElementNS("http://www.w3.org/2000/svg", "g");
      gEdge.className.baseVal = "amk-edge";
      gEdge.dataset.from = e.from;
      gEdge.dataset.to   = e.to;

      // Double-click to remove edge
      gEdge.addEventListener("dblclick", () => {
        const bp2 = getActive();
        if (bp2) { removeEdge(bp2, e.from, e.to); renderDAG(); }
      });

      // Click-area (invisible wider path for easier clicking)
      const hit = document.createElementNS("http://www.w3.org/2000/svg", "path");
      hit.setAttribute("d", `M${x1},${y1} C${cx},${y1} ${cx},${y2} ${x2},${y2}`);
      hit.setAttribute("fill", "none");
      hit.setAttribute("stroke", "transparent");
      hit.setAttribute("stroke-width", "12");
      hit.style.cursor = "pointer";
      hit.title = "Double-click to remove";

      gEdge.appendChild(hit);
      gEdge.appendChild(path);
      edgesLayer.appendChild(gEdge);
    }

    // Draw nodes
    for (const agent of agents) {
      const pos    = nodePositions[agent.id] || { x: 40, y: 40 };
      const status = nodeStatuses[agent.id]  || "idle";
      const color  = ROLE_COLORS[agent.role] || ROLE_COLORS.custom;
      const isSelected = agent.id === selectedAgentId;

      const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
      g.className.baseVal = `amk-node ${status}`;
      g.setAttribute("transform", `translate(${pos.x}, ${pos.y})`);
      g.dataset.id = agent.id;

      // Shadow
      const shadow = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      shadow.setAttribute("width", NODE_W); shadow.setAttribute("height", NODE_H);
      shadow.setAttribute("rx", 10); shadow.setAttribute("ry", 10);
      shadow.setAttribute("fill", "rgba(0,0,0,0.45)");
      shadow.setAttribute("transform", "translate(3,4)");
      g.appendChild(shadow);

      // Background
      const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      rect.className.baseVal = "node-rect";
      rect.setAttribute("width", NODE_W); rect.setAttribute("height", NODE_H);
      rect.setAttribute("rx", 10); rect.setAttribute("ry", 10);
      rect.setAttribute("fill", "rgba(8,6,22,0.94)");
      rect.setAttribute("stroke", isSelected ? color : "rgba(255,255,255,0.12)");
      rect.setAttribute("stroke-width", isSelected ? "2.5" : "1.2");
      g.appendChild(rect);

      // Color accent left bar
      const bar = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      bar.setAttribute("width", 3); bar.setAttribute("height", NODE_H - 20);
      bar.setAttribute("x", 0); bar.setAttribute("y", 10);
      bar.setAttribute("rx", 2); bar.setAttribute("fill", color); bar.setAttribute("opacity", "0.9");
      g.appendChild(bar);

      // Icon — SVG foreignObject for role icon
      const fo = document.createElementNS("http://www.w3.org/2000/svg", "foreignObject");
      fo.setAttribute("x", 8); fo.setAttribute("y", NODE_H / 2 - 10);
      fo.setAttribute("width", 22); fo.setAttribute("height", 20);
      fo.setAttribute("style", "pointer-events:none");
      const foDiv = document.createElement("div");
      foDiv.setAttribute("xmlns", "http://www.w3.org/1999/xhtml");
      foDiv.style.cssText = `color:${color};display:flex;align-items:center;justify-content:center;width:22px;height:20px;`;
      const roleKey = (agent.role || agent.icon || "custom");
      foDiv.innerHTML = ROLE_SVGS[roleKey] || ROLE_SVGS.custom;
      fo.appendChild(foDiv);
      g.appendChild(fo);

      // Name
      const nameT = document.createElementNS("http://www.w3.org/2000/svg", "text");
      nameT.setAttribute("x", 38); nameT.setAttribute("y", 24);
      nameT.setAttribute("font-size", "12.5"); nameT.setAttribute("font-weight", "600");
      nameT.setAttribute("fill", "#ece7dc");
      nameT.setAttribute("font-family", "-apple-system, BlinkMacSystemFont, sans-serif");
      nameT.textContent = agent.name.length > 15 ? agent.name.slice(0,13) + "…" : agent.name;
      g.appendChild(nameT);

      // Role
      const roleT = document.createElementNS("http://www.w3.org/2000/svg", "text");
      roleT.setAttribute("x", 38); roleT.setAttribute("y", 39);
      roleT.setAttribute("font-size", "9"); roleT.setAttribute("fill", color);
      roleT.setAttribute("font-family", "ui-monospace, monospace");
      roleT.setAttribute("opacity", "0.9");
      roleT.textContent = (agent.role || "custom").toUpperCase();
      g.appendChild(roleT);

      // Model label
      const rawMv = agent.model || "";
      const mvLabel = rawMv
        ? (typeof cloudModelLabel === "function" ? cloudModelLabel(rawMv) : rawMv).replace("cloud:","").split(":").pop().split("/").pop().slice(0,18)
        : "default";
      const modelT = document.createElementNS("http://www.w3.org/2000/svg", "text");
      modelT.setAttribute("x", 38); modelT.setAttribute("y", 55);
      modelT.setAttribute("font-size", "8.5"); modelT.setAttribute("fill", rawMv ? "rgba(96,165,250,0.65)" : "rgba(255,255,255,0.28)");
      modelT.setAttribute("font-family", "ui-monospace, monospace");
      modelT.textContent = mvLabel;
      g.appendChild(modelT);

      // Status dot
      const dot = document.createElementNS("http://www.w3.org/2000/svg", "circle");
      dot.className.baseVal = "ns-dot";
      dot.setAttribute("cx", NODE_W - 12); dot.setAttribute("cy", 14); dot.setAttribute("r", 4);
      const dotColors = { idle: "rgba(255,255,255,0.2)", running: "#7c6af5", done: "#5fb88a", error: "#d98a85" };
      dot.setAttribute("fill", dotColors[status] || dotColors.idle);
      g.appendChild(dot);

      // Interactions
      g.style.cursor = "pointer";
      g.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (ev.shiftKey && shiftSelectFrom && shiftSelectFrom !== agent.id) {
          const bp2 = getActive();
          if (bp2) {
            if (hasCycle(bp2.agents, [...bp2.dag.edges, { from: shiftSelectFrom, to: agent.id }])) {
              amkAlert("This connection would create a cycle — not allowed.");
            } else {
              addEdge(bp2, shiftSelectFrom, agent.id);
            }
          }
          shiftSelectFrom = null;
          renderDAG();
          return;
        }
        if (ev.shiftKey) { shiftSelectFrom = agent.id; return; }
        shiftSelectFrom = null;
        selectAgent(agent.id);
      });

      // Drag to reposition node; the page-wide move and release are listened to once, in mount (nodeDrag).
      g.addEventListener("mousedown", (ev) => {
        if (ev.button !== 0 || ev.shiftKey) return;
        ev.stopPropagation();
        nodeDrag = { id: agent.id, g, mx: ev.clientX, my: ev.clientY, ox: pos.x, oy: pos.y };
      });

      nodesLayer.appendChild(g);
    }
  }

  function _redrawEdges(bp) {
    const layer = document.getElementById("amkDagEdges");
    if (!layer) return;
    layer.innerHTML = "";
    for (const e of (bp.dag?.edges || [])) {
      const fp = nodePositions[e.from], tp = nodePositions[e.to];
      if (!fp || !tp) continue;
      const x1 = fp.x + NODE_W, y1 = fp.y + NODE_H/2;
      const x2 = tp.x,          y2 = tp.y + NODE_H/2;
      const cx = (x1+x2)/2;
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", `M${x1},${y1} C${cx},${y1} ${cx},${y2} ${x2},${y2}`);
      path.setAttribute("fill", "none"); path.setAttribute("stroke", "rgba(124,106,245,0.5)");
      path.setAttribute("stroke-width", "1.8"); path.setAttribute("marker-end", "url(#amk-arrow)");
      layer.appendChild(path);
    }
  }

  // ── Inspector panel ────────────────────────────────────────────────
  function selectAgent(agentId) {
    selectedAgentId = agentId;
    renderDAG();
    renderInspector();
  }

  const _s = (p) => `<svg viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" width="12" height="12">${p}</svg>`;
  const ALL_TOOLS = [
    { id: "memory",          label: "Memory",          icon: _s(`<ellipse cx="7" cy="5" rx="5" ry="3"/><path d="M2 5v4c0 1.7 2.2 3 5 3s5-1.3 5-3V5"/>`) },
    { id: "knowledge",       label: "Your Documents",   icon: _s(`<path d="M2 3.5A1.5 1.5 0 0 1 3.5 2H6l1 1.5h4A1.5 1.5 0 0 1 12.5 5v5.5A1.5 1.5 0 0 1 11 12H3.5A1.5 1.5 0 0 1 2 10.5Z"/><path d="M4.5 6.5h5M4.5 8.5h3"/>`) },
    { id: "web_search",      label: "Web Search",       icon: _s(`<circle cx="7" cy="7" r="5"/><path d="M7 2a8 8 0 0 1 0 10M7 2a8 8 0 0 0 0 10M2 7h10"/>`) },
    { id: "fetch_url",       label: "Fetch URL",        icon: _s(`<path d="M5.5 8.5a3.5 3.5 0 0 0 5 0l1.5-1.5a3.5 3.5 0 0 0-5-5L5.5 3.5"/><path d="M8.5 5.5a3.5 3.5 0 0 0-5 0L2 7a3.5 3.5 0 0 0 5 5l1.5-1.5"/>`) },
    { id: "wikipedia",       label: "Wikipedia",        icon: _s(`<rect x="2" y="2" width="10" height="10" rx="1"/><path d="M4 5h6M4 7h4M4 9h5"/>`) },
    { id: "pubmed",          label: "PubMed",           icon: _s(`<circle cx="5.5" cy="5.5" r="3.5"/><path d="m12 12-2.8-2.8"/><path d="M5 3.5v4M3.5 5h3"/>`) },
    { id: "datetime",        label: "Date/Time",        icon: _s(`<circle cx="7" cy="7" r="5"/><path d="M7 4v3l2 2"/>`) },
    { id: "calculate",       label: "Calculator",       icon: _s(`<rect x="2" y="2" width="10" height="10" rx="1.5"/><path d="M4 5h6M4 7h2M8 7h2M4 9h2M8 9h2"/>`) },
    { id: "code_interpreter",label: "Code Interpreter", icon: _s(`<path d="m4 5-2 2 2 2M10 5l2 2-2 2M8 3l-2 8"/>`) },
  ];

  // Every role's mark, drawn — js/swarm/role-icons.js, which the Result view
  // draws from too.
  const ROLE_SVGS = window.HCSwarmRoleIcons.ROLE_SVGS;
  const ROLE_SVG_ORDER = window.HCSwarmRoleIcons.ORDER;


  function renderInspector() {
    const wrap   = document.getElementById("agent-maker-wrap");
    const body   = document.getElementById("amkInspectorBody");
    const footer = document.getElementById("amkInspectorFooter");
    const title  = document.getElementById("amkInspectorTitle");
    if (!body) return;

    const bp    = getActive();
    const agent = bp && bp.agents.find(a => a.id === selectedAgentId);

    // Open the inspector panel only when an agent is actively selected
    wrap?.classList.toggle("has-inspector", !!agent);

    if (!agent) {
      body.innerHTML = "";
      if (footer) footer.style.display = "none";
      if (title)  title.textContent = "—";
      return;
    }

    if (title)  title.textContent = agent.name;
    if (footer) footer.style.display = "";

    const modelOptions = (() => {
      const sel = document.getElementById("model");
      if (!sel) return `<option value="">${escHtml(agent.model || "default")}</option>`;
      const defaultOpt = `<option value="" ${!agent.model ? "selected" : ""}>— Default (main model) —</option>`;
      const rest = Array.from(sel.options).map(o =>
        `<option value="${escHtml(o.value)}" ${o.value === agent.model ? "selected" : ""}>${escHtml(o.text)}</option>`
      ).join("");
      return defaultOpt + rest;
    })();

    const agentRoleIcon = agent.role || "custom";
    body.innerHTML = `
      <div class="amk-form-group">
        <label>Role Icon</label>
        <div class="amk-icon-row" id="amkIconRow" style="flex-wrap:wrap;gap:5px;">
          ${ROLE_SVG_ORDER.map(r => `<button class="amk-role-svg-btn${agentRoleIcon===r?" selected":""}" data-ic="${r}" title="${r.charAt(0).toUpperCase()+r.slice(1)}" type="button">${ROLE_SVGS[r]||ROLE_SVGS.custom}</button>`).join("")}
        </div>
        <input type="hidden" id="amkFIcon" data-val="${escHtml(agentRoleIcon)}">
      </div>
      <div class="amk-form-group">
        <label>Name</label>
        <input type="text" id="amkFName" value="${escHtml(agent.name)}" placeholder="Agent name">
      </div>
      <div class="amk-form-group">
        <label>Role</label>
        <select id="amkFRole">
          ${["researcher","writer","critic","coder","analyst","validator","supervisor","custom"].map(r =>
            `<option value="${r}" ${agent.role===r?"selected":""}>${r.charAt(0).toUpperCase()+r.slice(1)}</option>`
          ).join("")}
        </select>
      </div>
      <div class="amk-form-group">
        <label>Model</label>
        <select id="amkFModel">${modelOptions}</select>
      </div>
      <div class="amk-form-group">
        <label>System Prompt</label>
        <textarea id="amkFSystem" rows="5" placeholder="You are a…">${escHtml(window.HCPromptPrivacy.splitSwarm(agent.systemPrompt || "").own)}</textarea>
      </div>
      <div class="amk-form-group">
        <label>Memory</label>
        <select id="amkFMemory">
          ${["project","global","isolated"].map(m => `<option value="${m}" ${agent.memory===m?"selected":""}>${m.charAt(0).toUpperCase()+m.slice(1)}</option>`).join("")}
        </select>
      </div>
      <div class="amk-form-group">
        <label>Temperature <span id="amkTempVal" style="color:var(--amk-bright)">${(agent.temperature||0.7).toFixed(1)}</span></label>
        <div class="amk-slider-row">
          <input type="range" id="amkFTemp" min="0" max="1" step="0.1" value="${agent.temperature||0.7}">
        </div>
      </div>
      <div class="amk-form-group">
        <label>Timeout (seconds)</label>
        <input type="number" id="amkFTimeout" value="${agent.timeout||120}" min="10" max="600">
      </div>
      <div class="amk-form-group">
        <label>Retries</label>
        <input type="number" id="amkFRetries" value="${agent.retries??1}" min="0" max="5">
      </div>
      <div class="amk-form-group">
        <label>Tools</label>
        <div class="amk-tools-grid">
          ${ALL_TOOLS.map(t => `
            <label class="amk-tool-check">
              <input type="checkbox" class="amkToolCheck" value="${t.id}" ${(agent.tools||[]).includes(t.id)?"checked":""}>
              <span class="tool-icon">${t.icon}</span> ${t.label}
            </label>`).join("")}
        </div>
      </div>
      <div class="amk-form-group" style="padding-bottom:4px">
        <label>Connections</label>
        <div style="font-size:11px;color:var(--muted);line-height:1.6">
          <b style="color:var(--text-dim)">Receives from:</b> ${(bp.dag.edges||[]).filter(e=>e.to===agent.id).map(e=>{const a=bp.agents.find(x=>x.id===e.from);return a?escHtml(a.name):e.from;}).join(", ")||"none"}<br>
          <b style="color:var(--text-dim)">Sends to:</b> ${(bp.dag.edges||[]).filter(e=>e.from===agent.id).map(e=>{const a=bp.agents.find(x=>x.id===e.to);return a?escHtml(a.name):e.to;}).join(", ")||"none"}<br>
          <span style="color:rgba(124,106,245,0.6);font-size:10px">Shift-click two nodes to connect them · dbl-click edge to remove</span>
        </div>
      </div>`;
    // Listeners, not markup handlers, which a release never runs.
    body.querySelector("#amkIconRow")?.addEventListener("click", (e) => {
      const btn = e.target.closest(".amk-role-svg-btn");
      if (!btn) return;
      body.querySelectorAll(".amk-role-svg-btn").forEach(b => b.classList.toggle("selected", b === btn));
      document.getElementById("amkFIcon").dataset.val = btn.dataset.ic;
      document.getElementById("amkFRole").value = btn.dataset.ic;
    });
    body.querySelector("#amkFTemp")?.addEventListener("input", (e) => {
      document.getElementById("amkTempVal").textContent = parseFloat(e.target.value).toFixed(1);
    });
  }

  // ── Blueprint list ─────────────────────────────────────────────────
  function renderBlueprintList() {
    const list = document.getElementById("amkBlueprintsList");
    if (!list) return;
    let html = "";

    if (blueprints.length) {
      html += `<div class="amk-section-label">MY BLUEPRINTS</div>`;
      html += blueprints.map(bp => `
        <div class="amk-blueprint-card${bp.id===activeBlueprintId?" active":""}" data-id="${bp.id}" data-bp-id="${bp.id}">
          <div class="bp-name">${escHtml(bp.name)}</div>
          <div class="bp-meta">
            <span class="bp-topology">${escHtml(bp.topology||"custom")}</span>
            <span>${bp.agents?.length||0} agents</span>
          </div>
          ${bp.task ? `<div class="bp-task">${escHtml(bp.task.length > 55 ? bp.task.slice(0,55)+"…" : bp.task)}</div>` : ""}
          <div class="bp-actions">
            <button class="bp-action-btn" data-bp-rename="${bp.id}" title="Rename">
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" width="11" height="11"><path d="M11 2.5a1.5 1.5 0 0 1 2.12 2.12L5 13H3v-2L11 2.5z"/></svg>
            </button>
            <button class="bp-action-btn bp-delete" data-bp-delete="${bp.id}" title="Delete" aria-label="Delete"><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
          </div>
        </div>`).join("");
    }

    const chevron = tplPanelOpen
      ? `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" width="10" height="10"><path d="M4 10l4-4 4 4"/></svg>`
      : `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" width="10" height="10"><path d="M4 6l4 4 4-4"/></svg>`;
    html += `<button class="amk-tpl-toggle" data-bp-tpl-toggle="1" style="margin-top:${blueprints.length?8:0}px">
      <span>STARTER TEMPLATES</span>${chevron}
    </button>`;

    if (tplPanelOpen) {
      const TPL_ROLE_MAP = { "Research Swarm":"researcher","Dev Squad":"coder","Debate Club":"critic","Data Analyst":"analyst","Security Audit":"validator","Content Factory":"writer","Website Builder":"custom" };
      html += TEMPLATES.map((t,i) => {
        const tplRole = TPL_ROLE_MAP[t.name] || t.topology || "custom";
        const tplSvg  = ROLE_SVGS[tplRole] || ROLE_SVGS.custom;
        return `
        <button class="amk-template-chip" data-bp-tpl-index="${i}">
          <span class="tpl-icon">${tplSvg}</span>
          <span class="tpl-info">
            <span class="tpl-name">${escHtml(t.name)}</span>
            <span class="tpl-desc">${escHtml(t.description)}</span>
          </span>
        </button>`;
      }).join("");
    }

    list.innerHTML = html;
  }

  function renderAll() {
    renderBlueprintList();
    renderDAG();
    renderInspector();
    syncTopologySelect();
  }

  function syncTopologySelect() {
    const bp = getActive();
    // A blueprint saved with a value the menu does not list still shows it, not a blank menu.
    const show = (sel, value) => {
      if (!sel || !bp) return;
      if (![...sel.options].some(o => o.value === value)) sel.add(new Option(value, value));
      sel.value = value;
    };
    show(document.getElementById("amkTopologySelect"), bp?.topology || "pipeline");
    show(document.getElementById("amkAggregationSelect"), bp?.aggregation || "synthesis");
  }

  // ── God Modal ──────────────────────────────────────────────────────
  function openGodModal() {
    const m = document.getElementById("amkGodModal");
    if (m) m.classList.add("open");
    // Mirror main model dropdown into the God Agent model select.
    const src = document.getElementById("model");
    const godDst = document.getElementById("amkGodModelSelect");
    if (src && godDst) { godDst.innerHTML = src.innerHTML; godDst.querySelectorAll("option[data-pictures]").forEach(o => o.remove()); godDst.value = src.value; }
    // The task typed in the bar is the goal, not a blank box asking again, and follows the bar unless the goal was written here.
    const goal = document.getElementById("amkGodTextarea"), typed = (document.getElementById("amkTaskInput")?.value || "").trim();
    if (goal && typed && (!goal.value.trim() || goal.value === goal.dataset.fromTask)) goal.value = goal.dataset.fromTask = typed;
  }
  function closeGodModal() {
    if (_godAbortCtrl) { _godAbortCtrl.abort(); _godAbortCtrl = null; }
    const m = document.getElementById("amkGodModal");
    if (m) m.classList.remove("open");
    const spinner    = document.getElementById("amkGodSpinner");
    const statusText = document.getElementById("amkGodStatusText");
    const genBtn     = document.getElementById("amkGodGenerateBtn");
    if (spinner)    spinner.classList.remove("visible");
    if (statusText) statusText.textContent = "";
    if (genBtn)     genBtn.disabled = false;
  }


  // The site as one page, in src/js/swarm/site.js.
  function _buildPreviewHTML(files) {
    return window.HCSwarmSite.buildSite(files);
  }


function _polishToast(text, isError) {
    let t = document.getElementById("amkPolishToast");
    if (!t) {
      t = document.createElement("div");
      t.id = "amkPolishToast";
      Object.assign(t.style, {
        position:"fixed", bottom:"28px", right:"28px", zIndex:"99999",
        background:"#1e1e2e", border:"1.5px solid #7c6af5", color:"#e2e2e9",
        padding:"11px 18px", borderRadius:"10px", fontSize:"13px",
        boxShadow:"0 6px 28px rgba(0,0,0,.45)", maxWidth:"340px",
        lineHeight:"1.5", pointerEvents:"none"
      });
      document.body.appendChild(t);
    }
    t.textContent = text;
    t.style.borderColor = isError ? "#f38ba8" : "#7c6af5";
    clearTimeout(t._tmr);
    t._tmr = setTimeout(() => t.remove(), isError ? 6000 : 3000);
  }

  // Saving goes through HC.save. An <a download> is cancelled outright by
  // this webview (see platform/tauri/save.js), so every one of these said it
  // had downloaded something and had not.
  async function swarmSave(filename, content, mime) {
    try {
      const result = await window.HC.save.file(filename, content, mime ? { mime } : undefined);
      return !!result.saved;
    } catch (err) {
      _polishToast(`Could not save: ${err?.message || err}`, true);
      return false;
    }
  }



  // ── Public API (exposed on window for inline onclick) ──────────────
  function _selectBp(id) {
    setActive(id); renderAll();
    const bp = getActive();
    const taskEl = document.getElementById("amkTaskInput");
    if (taskEl) taskEl.value = bp?.task || "";
    if (window.HCSwarmWorkspace.isOpen()) window.HCSwarmWorkspace.open(bp);
  }
  async function _deleteBp(id)  { if (await amkConfirm("Delete this blueprint?")) { deleteBlueprint(id); renderAll(); } }
  function _toggleTpl() { tplPanelOpen = !tplPanelOpen; renderBlueprintList(); }

  async function _renameBp(id) {
    const bp = blueprints.find(b => b.id === id);
    if (!bp) return;
    const newName = await amkPrompt("Rename blueprint (2 words max):", bp.name);
    if (!newName) return;
    const enforced = enforceTwoWordName(newName);
    if (enforced === bp.name) return;
    bp.name = enforced;
    saveBlueprints();
    renderBlueprintList();
  }
  function _loadTemplate(i) {
    const t  = TEMPLATES[i];
    const bp = createBlueprint(t.name, t);
    setActive(bp.id);
    renderAll();
    const taskEl = document.getElementById("amkTaskInput");
    if (taskEl) taskEl.value = bp.task || "";
  }

  // ── Mount ──────────────────────────────────────────────────────────
  function mount() {
    if (mounted) { renderAll(); return; }
    mounted = true;
    loadBlueprints();
    // The team open last time, or the newest: Run said "select a blueprint" beside a list of them.
    const reopen = blueprints.find(b => b.id === readActive()) || blueprints[0]; if (reopen) setActive(reopen.id);

    // Back button
    const backBtn = document.getElementById("amkBackBtn");
    if (backBtn) backBtn.addEventListener("click", () => {
      const back = (window._H?.state?._preAgentMakerTab) || "chats";
      window._H?.setTab?.(back === "agent-maker" ? "chats" : back);
    });

    // New blueprint
    document.getElementById("amkNewBlueprintBtn")?.addEventListener("click", async () => {
      const name = await amkPrompt("Blueprint name:", "My Swarm");
      if (!name) return;
      const bp = createBlueprint(name);
      setActive(bp.id);
      renderAll();
    });

    // Add agent to canvas
    document.getElementById("amkAddAgentToCanvasBtn")?.addEventListener("click", async () => {
      let bp = getActive();
      if (!bp) {
        const name = await amkPrompt("Create a new blueprint first. Name:", "My Swarm");
        if (!name) return;
        bp = createBlueprint(name);
        setActive(bp.id);
      }
      const agent = addAgentToBlueprint(bp);
      autoLayoutBlueprint(bp);
      selectAgent(agent.id);
      renderAll();
    });

    // Auto-layout
    document.getElementById("amkAutoLayoutBtn")?.addEventListener("click", () => {
      const bp = getActive();
      if (bp) { autoLayoutBlueprint(bp); renderDAG(); }
    });

    // Zoom controls
    document.getElementById("amkZoomInBtn")?.addEventListener("click",    () => applyDagZoom(dagZoom + DAG_ZOOM_STEP));
    document.getElementById("amkZoomOutBtn")?.addEventListener("click",   () => applyDagZoom(dagZoom - DAG_ZOOM_STEP));
    document.getElementById("amkZoomResetBtn")?.addEventListener("click", () => { dagZoom = 1.0; dagPan = { x: 0, y: 0 }; _dagTransform(); });
    // A pinch or a mouse wheel zooms about the pointer, two fingers on a trackpad move the canvas (js/wheel.js).
    document.getElementById("amkDagSvg")?.addEventListener("wheel", (e) => {
      e.preventDefault();
      const did = window.HCWheel.read(e); if (!did) return;
      if (did.pan) { dagPan.x += did.pan.dx; dagPan.y += did.pan.dy; _dagTransform(); return; }
      const r = document.getElementById("amkDagSvg").getBoundingClientRect();
      applyDagZoom(dagZoom * did.zoom, { x: e.clientX - r.left, y: e.clientY - r.top });
    }, { passive: false });

    // Canvas pan (drag on background)
    const svgEl2 = document.getElementById("amkDagSvg");
    let panning = false, panStart = null;
    svgEl2?.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      const t = e.target;
      if (t.id === "amkDagSvg" || t.id === "amkDagContent" || t.id === "amkDagEdges") {
        panning = true;
        panStart = { mx: e.clientX, my: e.clientY, px: dagPan.x, py: dagPan.y };
        svgEl2.style.cursor = "grabbing";
        e.preventDefault();
      }
    });
    const endDrag = () => { nodeDrag = null; if (panning) { panning = false; panStart = null; if (svgEl2) svgEl2.style.cursor = "grab"; } };
    document.addEventListener("mousemove", (e) => {
      if ((nodeDrag || panning) && !e.buttons) return endDrag();   // released outside the window
      if (nodeDrag) {
        const nx = Math.max(0, nodeDrag.ox + (e.clientX - nodeDrag.mx) / dagZoom), ny = Math.max(0, nodeDrag.oy + (e.clientY - nodeDrag.my) / dagZoom);
        nodePositions[nodeDrag.id] = { x: nx, y: ny };
        nodeDrag.g.setAttribute("transform", `translate(${nx}, ${ny})`);
        const bp2 = getActive(); if (bp2) _redrawEdges(bp2);
        return;
      }
      if (!panning || !panStart) return;
      dagPan.x = panStart.px + (e.clientX - panStart.mx);
      dagPan.y = panStart.py + (e.clientY - panStart.my);
      _dagTransform();
    });
    document.addEventListener("mouseup", endDrag);

    // Topology/Aggregation selects
    document.getElementById("amkTopologySelect")?.addEventListener("change", (e) => {
      const bp = getActive();
      if (bp) { bp.topology = e.target.value; saveBlueprints(); }
    });
    document.getElementById("amkAggregationSelect")?.addEventListener("change", (e) => {
      const bp = getActive();
      if (bp) { bp.aggregation = e.target.value; saveBlueprints(); }
    });

    // Run swarm
    // Not `runSwarm` itself: the click would arrive as `again`.
    document.getElementById("amkRunBtn")?.addEventListener("click", () => runSwarm());

    // Stop swarm
    document.getElementById("amkStopBtn")?.addEventListener("click", () => {
      if (swarmAbortCtrl) swarmAbortCtrl.abort();
    });

    // Save agent from inspector
    document.getElementById("amkSaveAgentBtn")?.addEventListener("click", () => {
      saveAgentFromInspector();
      renderBlueprintList();
      renderInspector();
    });

    // Delete agent from inspector
    document.getElementById("amkDeleteAgentBtn")?.addEventListener("click", async () => {
      const bp    = getActive();
      const agent = bp && bp.agents.find(a => a.id === selectedAgentId);
      if (!agent) return;
      if (!await amkConfirm(`Remove "${agent.name}" from swarm?`)) return;
      removeAgentFromBlueprint(bp, agent.id);
      selectedAgentId = null;
      autoLayoutBlueprint(bp);
      renderAll();
    });

    // Close inspector on click anywhere outside an agent node or the inspector itself.
    // Keep it open for clicks on nodes (which select), the inspector panel, modals, and dialogs.
    document.addEventListener("click", (e) => {
      if (!selectedAgentId) return;
      if (!document.body.classList.contains("agent-maker-mode")) return;
      if (e.target.closest(".amk-node")) return;
      if (e.target.closest(".amk-inspector-panel")) return;
      if (e.target.closest(".amk-dialog")) return;
      if (e.target.closest(".amk-god-modal")) return;
      if (e.target.closest(".amk-chat-peek")) return;
      selectedAgentId = null;
      shiftSelectFrom = null;
      renderDAG();
      renderInspector();
    });

    // Auto-save inspector edits — no Save button needed.
    // `input` (typing) is debounced; `change` (commits) re-renders the DAG so node visuals stay in sync.
    let _inspectorSaveTimer = null;
    document.getElementById("amkInspectorBody")?.addEventListener("input", (e) => {
      if (!selectedAgentId) return;
      clearTimeout(_inspectorSaveTimer);
      _inspectorSaveTimer = setTimeout(() => {
        saveAgentFromInspector();
        if (e.target.id === "amkFName") {
          const t = document.getElementById("amkInspectorTitle");
          if (t) t.textContent = e.target.value || "—";
        }
      }, 180);
    });
    document.getElementById("amkInspectorBody")?.addEventListener("change", () => {
      if (!selectedAgentId) return;
      clearTimeout(_inspectorSaveTimer);
      saveAgentFromInspector();
      renderDAG();
      renderBlueprintList();
    });

    // Task autosave — persist typed task into active blueprint, noting the task it had when this edit began
    document.getElementById("amkTaskInput")?.addEventListener("focus", () => { const bp = getActive(); taskBefore = bp ? { id: bp.id, task: bp.task ?? "" } : null; });
    document.getElementById("amkTaskInput")?.addEventListener("input", () => {
      const bp = getActive();
      if (bp) { if (taskBefore?.id !== bp.id) taskBefore = { id: bp.id, task: bp.task ?? "" }; bp.task = document.getElementById("amkTaskInput").value; saveBlueprints(); renderBlueprintList(); }
    });

    // The Workspace: src/js/swarm/workspace.js, given what only this mode has.
    window.HCSwarmWorkspace.init({
      saveBlueprints, buildSite: _buildPreviewHTML, saveFile: swarmSave,
      openInBrowser: (html) => window.HC.swarmSite.open(html),
      // A reply to a change request is the agent's answer alone, no tools, on the model the Workspace picks.
      askAgent: async (agent, messages, signal, model) => (await callAgentLLM(model || agent.model, messages, signal, agent.temperature))?.content || "", models: menuModels, label: (v) => menuModels().find(m => m.value === v)?.label.trim() || modelTraceLabel(v),
      runTeam: (again) => runSwarm(again), teamBusy: () => !!swarmAbortCtrl, stopTeam: () => swarmAbortCtrl?.abort(),
      heldFor: (run, model) => { const h = window.HCMcp?.heldForModels(run?.connectedFrom, [model]) || []; return h.length ? window.HCMcp.runHeldText(h) : ""; },
    });
    document.getElementById("amkViewChatBtn")?.addEventListener("click", () => window.HCSwarmWorkspace.open(getActive()));

    // Trace console toggle
    document.getElementById("amkTraceToggle")?.addEventListener("click", () => {
      const tc = document.getElementById("amkTraceConsole");
      if (!tc) return;
      const exp = tc.classList.contains("expanded");
      tc.classList.toggle("collapsed", exp);
      tc.classList.toggle("expanded", !exp);
    });

    window.HCTraceCopy.wire(document.getElementById("amkTraceCopyBtn"), { host: () => document.getElementById("amkTraceEntries"), rowSelector: ".amk-trace-entry", title: "Agent Swarm trace" });
    // Trace clear. Its header opens and closes the trace, so the click stops here.
    document.getElementById("amkTraceClearBtn")?.addEventListener("click", (e) => {
      e.stopPropagation();
      const entries = document.getElementById("amkTraceEntries");
      if (entries) entries.innerHTML = "";
      const summary = document.getElementById("amkTraceSummary");
      if (summary) summary.textContent = "Cleared";
      updateTraceDot("idle");
    });

    // Export blueprint
    document.getElementById("amkExportBlueprintBtn")?.addEventListener("click", async () => {
      const bp = getActive();
      if (!bp) { await amkAlert("No active blueprint to export."); return; }
      await swarmSave((bp.name || "blueprint").replace(/\s+/g, "_") + ".json",
        JSON.stringify({ ...bp, agents: (bp.agents || []).map((a) => ({ ...a, systemPrompt: window.HCPromptPrivacy.splitSwarm(a.systemPrompt || "").own })) }, null, 2), "application/json;charset=utf-8");   // each agent's own instructions, without the app's sections
    });

    // God Agent modal
    document.getElementById("amkGodBtn")?.addEventListener("click", openGodModal);
    document.getElementById("amkGodCancelBtn")?.addEventListener("click", () => {
      if (_godAbortCtrl) { _godAbortCtrl.abort(); _godAbortCtrl = null; }
      closeGodModal();
    });
    document.getElementById("amkGodGenerateBtn")?.addEventListener("click", runGodAgent);

    // God example chips
    document.querySelectorAll(".amk-god-example").forEach(chip => {
      chip.addEventListener("click", () => {
        const ta = document.getElementById("amkGodTextarea");
        if (ta) ta.value = chip.dataset.ex || "";
      });
    });

    // Close god modal on backdrop
    document.getElementById("amkGodModal")?.addEventListener("click", (e) => {
      if (e.target.id === "amkGodModal") closeGodModal();
    });

    // Event delegation for blueprint list (defensive — works even if inline
    // onclick attributes are blocked by Tauri's strict CSP webview)
    document.getElementById("amkBlueprintsList")?.addEventListener("click", (e) => {
      const renameBtn = e.target.closest("[data-bp-rename]");
      if (renameBtn) { e.stopPropagation(); _renameBp(renameBtn.dataset.bpRename); return; }
      const deleteBtn = e.target.closest("[data-bp-delete]");
      if (deleteBtn) { e.stopPropagation(); _deleteBp(deleteBtn.dataset.bpDelete); return; }
      const tplToggle = e.target.closest("[data-bp-tpl-toggle]");
      if (tplToggle) { _toggleTpl(); return; }
      const tplChip = e.target.closest("[data-bp-tpl-index]");
      if (tplChip) { _loadTemplate(parseInt(tplChip.dataset.bpTplIndex, 10)); return; }
      const card = e.target.closest("[data-bp-id]");
      if (card) { _selectBp(card.dataset.bpId); }
    });

    renderAll();
    // Restore task input for the initially active blueprint
    const bp = getActive();
    const taskEl = document.getElementById("amkTaskInput");
    if (taskEl && bp?.task != null) taskEl.value = bp.task;
  }

  return {
    mount,
    render: renderAll,
    _selectBp, _deleteBp, _loadTemplate, _renameBp, _toggleTpl,
  };

})();

window.SwarmMaker = SwarmMaker;

(window._registeredModes = window._registeredModes || {})["agent-maker"] = {
  label:     "Swarm",
  bodyClass: "agent-maker-mode",
  appClass:  null,
  fullscreen: true,
  btnId:     "tabAgentMaker",
  mount:     () => window.SwarmMaker?.mount?.(),
  destroy:   () => {},
};
