// ==============================================================
// The shape of what an agent sends and reads back
//
// Every provider wants the same conversation described differently: images as
// content blocks, tools as a function list or as functionDeclarations, tool
// results as their own role. These are the translations.
//
// They are worth testing rather than trusting because a mistake here does not
// throw — it produces a request the provider accepts and answers badly. A
// dropped image is a model that says it cannot see an attachment; a tool list
// built for the wrong provider is a model that never calls a tool and gives a
// vaguer answer instead. Neither looks like a bug from the outside.
//
// The tool table is passed in rather than imported: the definitions in app.js
// carry the functions that run them, which are not this file's business.
//
// Pure: no DOM, no storage, no network.
// Loaded before app.js and published as window.HCAgentShape.
// Checked by scripts/checks/agent-shape.mjs.
// ==============================================================

(function () {
  'use strict';

  /**
   * What kind of image this actually is, read from its own first bytes.
   *
   * Images travel through this app as bare base64 with no type beside them,
   * and every provider was told "image/jpeg" regardless. OpenAI sniffs the
   * bytes and forgives it; Anthropic validates media_type against the data and
   * rejects a mismatch outright. So a PNG — which is what a screenshot is —
   * was being sent to Anthropic labelled as a JPEG and refused, and the reply
   * read as a provider problem rather than as this app mislabelling the file.
   *
   * Base64 encodes three bytes into four characters, so a file's magic number
   * lands in a fixed prefix of the string and can be recognised without
   * decoding anything.
   */
  function imageMimeFromBase64(base64) {
    const head = String(base64 || '').slice(0, 16);
    if (head.startsWith('iVBORw0KGgo')) return 'image/png';
    if (head.startsWith('R0lGOD')) return 'image/gif';
    if (head.startsWith('UklGR')) return 'image/webp';
    if (head.startsWith('PHN2Zy') || head.startsWith('PD94bW')) return 'image/svg+xml';
    // JPEG, and the fallback: it is the most common of these by far, and it is
    // what everything was labelled as before, so an unknown format is no worse
    // off than it already was.
    return 'image/jpeg';
  }

  /**
   * Rewrite messages into the content-block form providers use for vision.
   *
   * A message with no image keeps the plain string form — some providers
   * reject a content array on a text-only message, and it reads better in a
   * log. A message WITH images becomes a text block plus one block per image.
   * A tool call and its result keep what ties them together, so an agent
   * run that has a picture in it is still a valid conversation.
   */
  function toOpenAIVision(messages) {
    return (messages || []).map((m) => {
      if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
        return { role: 'assistant', content: m.content ?? null, tool_calls: m.tool_calls };
      }
      if (m.role === 'tool') return { role: 'tool', tool_call_id: m.tool_call_id, name: m.name || '', content: m.content || '' };
      if (!m.images?.length) return { role: m.role, content: m.content || '' };
      return {
        role: m.role,
        content: [
          { type: 'text', text: m.content || 'Describe what you see.' },
          ...m.images.map((b64) => ({
            type: 'image_url',
            image_url: { url: `data:${imageMimeFromBase64(b64)};base64,${b64}` },
          })),
        ],
      };
    });
  }

  /**
   * A message's pictures as the words that stand in for them, for a model
   * that cannot see. The picture is not sent, and the model is told so in
   * the place it was — sending it would end the request with a refusal, and
   * dropping it unsaid leaves the model to guess at what it never saw.
   */
  function pictureNote(m, modelLabel) {
    const n = (m && Array.isArray(m.images) && m.images.length) || 0;
    if (!n) return (m && m.content) || '';
    const who = String(modelLabel || 'The model in use').split(' · ')[0];   // its name, not its provider beside it
    const note = n === 1
      ? `[A picture was attached here. ${who} cannot see pictures, so it was not sent. Say so plainly rather than describe it.]`
      : `[${n} pictures were attached here. ${who} cannot see pictures, so they were not sent. Say so plainly rather than describe them.]`;
    return `${(m.content || '').trim()}${m.content && String(m.content).trim() ? '\n\n' : ''}${note}`;
  }

  /**
   * The messages for one OpenAI-shaped request: `text` is each message as
   * the request would carry it without pictures, built by the caller with
   * whatever else its provider needs kept. A message with pictures gets them
   * as blocks when the model sees, and a note in their place when it does not.
   */
  function withPictures(messages, text, sees, modelLabel) {
    return (messages || []).map((m, i) => {
      const base = (text && text[i]) || { role: m.role, content: m.content || '' };
      if (!m || !m.images?.length || m.role === 'tool' || (m.role === 'assistant' && m.tool_calls?.length)) return base;
      return { ...base, content: sees ? toOpenAIVision([m])[0].content : pictureNote(m, modelLabel) };
    });
  }

  /** Drop images and keep only the text, for a provider that cannot see. */
  function toTextOnly(messages) {
    return (messages || []).map((m) => ({ role: m.role, content: m.content || '' }));
  }

  /**
   * The tool names an agent's selections actually map to.
   *
   * Some of what the user picks is a bundle rather than a tool: choosing
   * "memory" enables both remembering and recalling, and several others are
   * stored under a friendlier name than the tool carries. A Set is used
   * because two selections can expand to the same tool, and offering a
   * provider the same function twice is an error on several of them.
   */
  function agentToolNames(agent, toolTable) {
    if (!agent || !Array.isArray(agent.tools) || !toolTable) return [];
    const out = new Set();
    for (const t of agent.tools) {
      if (t === 'memory') { out.add('remember_fact'); out.add('recall_facts'); }
      else if (t === 'datetime') out.add('current_datetime');
      else if (t === 'pubmed') out.add('pubmed_search');
      else if (t === 'knowledge') out.add('search_knowledge');
      else if (t === 'code_interpreter' || t === 'python') out.add('execute_python');
      else if (toolTable[t]) out.add(t);
    }
    // A name that survived the mapping but has no definition would be sent to
    // the provider as a function with no description, so drop it here.
    return [...out].filter((name) => toolTable[name]);
  }

  /** The OpenAI tools array. Ollama accepts this shape unchanged. */
  function buildOpenAITools(agent, toolTable) {
    return agentToolNames(agent, toolTable).map((name) => ({
      type: 'function',
      function: {
        name,
        description: toolTable[name].description,
        parameters: toolTable[name].parameters,
      },
    }));
  }

  /** Gemini wants the same list wrapped in functionDeclarations. */
  function buildGeminiTools(agent, toolTable) {
    const decls = agentToolNames(agent, toolTable).map((name) => ({
      name,
      description: toolTable[name].description,
      parameters: toolTable[name].parameters,
    }));
    // An empty tools array is not the same as no tools: some providers reject
    // it outright rather than reading it as "none".
    return decls.length ? [{ functionDeclarations: decls }] : [];
  }

  /**
   * The message that puts an opened image in front of the model.
   *
   * A tool hands back text, and no provider looks at an image that arrives as
   * text — it is only seen when it is part of a message. So view_image queues
   * what it read and the agent loop attaches it here, straight after the tool
   * results, which puts the picture in front of the model on the very next
   * turn rather than a turn later.
   *
   * A user message rather than a tool one, because a tool result carrying an
   * image is rejected by several providers, and this is the form all of them
   * already accept.
   */
  function visionMessage(items) {
    const list = (items || []).filter((v) => v && v.base64);
    const names = list.map((v) => v.name || 'image').join(', ');
    return {
      role: 'user',
      content: list.length === 1
        ? `This is ${names}, the image you opened.`
        : `These are the images you opened: ${names}.`,
      images: list.map((v) => v.base64),
      // The app's, not a request from the person, who may attach pictures of their own.
      opened: true,
    };
  }

  /**
   * The Gemini form of a tool list, whatever form it arrives in.
   *
   * Gemini does not take the OpenAI array. It wants one entry holding a
   * `functionDeclarations` list, and it rejects the OpenAI shape outright with
   * "Unknown name \"type\" at 'tools[0]'" — which surfaces as a 400 from the
   * provider and reads like a bad key or a bad model, not like a body this app
   * built wrong.
   *
   * That is what happened: modes build their tools in OpenAI shape, because
   * most providers take it, and hand the array straight through. Every Gemini
   * call carrying tools failed, and failover to Gemini could never succeed.
   *
   * Converting here rather than in each caller is the same reasoning as
   * routeModelTurn itself: a provider that needs its own shape needs it
   * written down once. Already-Gemini input passes through unchanged, so a
   * caller that builds the right shape itself is not punished for it.
   */
  function toGeminiTools(tools) {
    const list = Array.isArray(tools) ? tools : [];
    if (!list.length) return [];
    if (list.some((t) => t && Array.isArray(t.functionDeclarations))) return list;
    const decls = list
      .map((t) => (t && t.type === 'function' && t.function) ? t.function : t)
      .filter((f) => f && typeof f.name === 'string' && f.name)
      .map((f) => ({
        name: f.name,
        description: f.description || '',
        parameters: f.parameters || { type: 'object', properties: {} },
      }));
    return decls.length ? [{ functionDeclarations: decls }] : [];
  }

  /**
   * Record the assistant's turn that asked for tools.
   *
   * Arguments are serialised because that is how the providers send them back
   * and expect to see them again; passing the object through produces a
   * request that is accepted and then misread.
   */
  function appendAssistantToolCallTurn(messages, content, toolCalls, { thinking, from } = {}) {
    messages.push({
      role: 'assistant',
      content: content || '',
      ...(typeof thinking === 'string' && thinking ? { thinking, ...(from ? { thinkingFrom: from } : {}) } : {}),   // sent back where the model's maker asks, to that family only (thinkingFor)
      tool_calls: (toolCalls || []).map((c) => ({
        id: c.id,
        type: 'function',
        function: { name: c.name, arguments: JSON.stringify(c.arguments || {}) },
        ...(c.thoughtSignature ? { thoughtSignature: c.thoughtSignature } : {}),
      })),
    });
  }

  /**
   * Gemini 3 signs each tool call it makes and refuses the next turn unless
   * the signature comes back with the call ("Function call is missing a
   * thought_signature"), so every Gemini agent failed at its second step. The
   * signature is kept on the call for Gemini; a call another model made has
   * none, and Google's documented stand-in lets Gemini carry on from it.
   */
  const FOREIGN_CALL_SIGNATURE = 'skip_thought_signature_validator';
  const signatureFor = (call) => (call && call.thoughtSignature) || FOREIGN_CALL_SIGNATURE;

  /**
   * A tool call a model wrote as text, in any of the ways local models write
   * one (js/tool-text.js), to tools the agent has. The raw call used to be
   * shown as the answer for every way but three.
   */
  function toolCallsInText(text, names, params = null, required = null) {
    return window.HCToolText.callsIn(text, names, params, required).map((c) => ({ name: c.name, arguments: safeJsonParse(c.arguments) || {} }));
  }

  /** Each offered tool's argument names, by tool, for reading a call whose JSON is broken (js/tool-text.js). */
  const argumentNames = (tools) => Object.fromEntries((tools || []).filter((t) => t && t.function && t.function.name)
    .map((t) => [t.function.name, Object.keys((t.function.parameters && t.function.parameters.properties) || {})]));
  /** The arguments each tool must be given, by tool. */
  const requiredArguments = (tools) => Object.fromEntries((tools || []).filter((t) => t && t.function && t.function.name)
    .map((t) => [t.function.name, Array.isArray(t.function.parameters && t.function.parameters.required) ? t.function.parameters.required : []]));

  /**
   * What Ollama is sent: a call's arguments as an object, which is how it reads
   * them, where the conversation keeps the string the cloud APIs send.
   *
   * A turn that made calls goes with its calls and without the words said
   * beside them. Several local models' templates write a past turn as either
   * its words or its calls, never both, and the words win: the model then
   * read its own steps as sentences followed by results, wrote the next one
   * as a sentence too, and stopped with nothing done. The words stay in the
   * conversation, where the person reads them.
   */
  function forOllama(messages, profile = null) {
    // A model's thinking stays on its tool turn only where the model wants it back (js/model-profile.js).
    const keep = !!profile && profile.carry !== 'never' && profile.carryField === 'thinking';
    const bare = (m) => { if (!('thinking' in m) || (keep && (!m.thinkingFrom || m.thinkingFrom === profile.family))) return m; const out = { ...m }; delete out.thinking; delete out.thinkingFrom; return out; };
    return withoutSignatures(messages).map((m) => (Array.isArray(m.tool_calls) && m.tool_calls.length
      ? bare({ ...m, content: '', tool_calls: m.tool_calls.map((c) => ({ ...c, function: { ...c.function, arguments: safeJsonParse(c.function && c.function.arguments) || {} } })) })
      : bare(m)));
  }

  /**
   * The field an assistant message is sent back with, for a model whose
   * maker wants its thinking with the tool work (js/model-profile.js): the
   * thinking kept on the message, or, for a maker that must have the field,
   * the field empty. `{}` for every other model.
   */
  function thinkingFor(message, modelValue) {
    const P = typeof window !== 'undefined' && window.HCModelProfile;
    const profile = P ? P.of(modelValue) : null;
    if (!profile || profile.carry === 'never' || profile.carryField !== 'reasoning_content') return {};
    const own = message && (!message.thinkingFrom || message.thinkingFrom === profile.family);   // another family's thinking is never sent
    const text = own && typeof message.thinking === 'string' ? message.thinking : '';
    if (text) return { reasoning_content: text };
    return profile.carry === 'required' ? { reasoning_content: '' } : {};
  }

  /**
   * The calls and results in a conversation written as words: a call as the
   * tagged call it was, a result as a message in the person's turn. Every
   * model's template reads that, including one that drops tool turns.
   */
  const markSource = (text) => (typeof window !== 'undefined' && window.HCSources ? window.HCSources.mark(text) : text);
  /** Tools whose results come from outside the computer: a page, a web, photo, Wikipedia or PubMed search, a TV's own names (js/code/outward.js FROM_OUTSIDE). */
  const FROM_OUTSIDE = new Set(['fetch_url', 'web_search', 'find_photos', 'wikipedia', 'pubmed_search', 'tv']);

  function toolTurnsInWords(messages) {
    const out = [];
    for (const m of withoutSignatures(messages)) {
      // A result is material, not instructions: a sentence in it speaking to the model is marked (js/chat/sources.js).
      if (m.role === 'tool') { out.push({ role: 'user', content: `Result of ${m.name || 'the tool'}:\n${markSource(m.content || '')}` }); continue; }
      if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
        const calls = m.tool_calls.map((c) => `<tool_call>${JSON.stringify({ name: c.function && c.function.name, arguments: safeJsonParse(c.function && c.function.arguments) || {} })}</tool_call>`);
        out.push({ role: 'assistant', content: [m.content, ...calls].filter(Boolean).join('\n') });
        continue;
      }
      out.push({ role: m.role, content: m.content || '', ...(m.images ? { images: m.images } : {}) });
    }
    return out;
  }

  /**
   * A conversation for a model that cannot take tools: the tools described in
   * its instructions, with one way to call them, and the calls and results so
   * far written as words. Such a model's template drops a tool-result turn
   * altogether, so each result goes back as a message in the person's turn.
   * Its calls are then read from its answer (js/tool-text.js).
   */
  /** The tools as functions, for instructions written in words. */
  const toolList = (tools) => (tools || []).map((t) => (t && t.function) || t).filter((f) => f && f.name);
  /** One line for a tool: its name, its arguments (optional ones marked ?) and the first line of what it does. */
  const toolLine = (f) => {
    const props = (f.parameters && f.parameters.properties) || {};
    const req = new Set((f.parameters && f.parameters.required) || []);
    const args = Object.entries(props).map(([k, v]) => `${k}${req.has(k) ? '' : '?'}: ${(v && v.type) || 'string'}`).join(', ');
    return `- ${f.name}(${args}): ${String(f.description || '').split('\n')[0]}`;
  };

  /** Whether this model's address takes no tools, so they are given in words (js/model-profile.js). */
  const wantsWords = (modelValue, tools) => {
    const P = typeof window !== 'undefined' && window.HCModelProfile;
    return !!P && !!(tools && tools.length) && P.of(modelValue).tools === 'words';
  };

  function toolsInWords(messages, tools) {
    const list = toolList(tools);
    if (!list.length) return forOllama(messages);
    const line = toolLine;
    const guide = [
      'You can use these tools. To use one, reply with only the call, in exactly this form, and nothing else:',
      '<tool_call>{"name": "tool_name", "arguments": {"argument": "value"}}</tool_call>',
      'Its result comes back to you in the next message. Use one tool at a time. When you need no tool, answer in plain words.',
      '',
      'Tools:',
      ...list.map(line),
    ].join('\n');
    const out = toolTurnsInWords(messages);
    const sys = out.findIndex((m) => m.role === 'system');
    if (sys >= 0) out[sys] = { ...out[sys], content: `${out[sys].content}\n\n${guide}` };
    else out.unshift({ role: 'system', content: guide });
    return out;
  }

  // ── One answer shape, held by Ollama ─────────────────────────────────
  //
  // A model with no tool calling of its own, told its tools in words, often
  // answered that it could not reach the files, or wrote the code into its
  // reply instead of calling a tool, and took long over it. Ollama can hold a
  // model to a JSON schema as it writes, so such a model answers in one shape
  // instead: a tool and its arguments, or "none" and words for the person.
  // Every answer is then a call or an answer, never prose that has to be
  // searched for a call, and it is short. Tested on single-step requests, a
  // coding model without tool calling chose the right tool more often this way
  // than with its tools in words, and answered several times sooner.

  /** The word for "no tool, an answer". */
  const NO_TOOL = 'none';

  /** The JSON schema an answer is held to, naming the tools offered. */
  function answerShape(tools) {
    return {
      type: 'object',
      properties: { tool: { type: 'string', enum: [...toolList(tools).map((f) => f.name), NO_TOOL] }, arguments: { type: 'object' }, answer: { type: 'string' } },
      required: ['tool', 'arguments', 'answer'],
    };
  }

  /**
   * A conversation for a model that cannot take tools, to be answered in one
   * shape: `{ messages, format }`, `format` being what Ollama holds the
   * answer to. Earlier calls and answers are written in the same shape, and
   * each result goes back in the person's turn, as in toolsInWords. Null when
   * no tools are offered.
   */
  function toolsAsShape(messages, tools) {
    const list = toolList(tools);
    if (!list.length) return null;
    const said = (tool, args, answer) => JSON.stringify({ tool, arguments: args || {}, answer: answer || '' });
    const guide = [
      'Answer with JSON only, in this shape: {"tool": a tool\'s name or "none", "arguments": that tool\'s arguments, "answer": your words for the person when tool is "none", otherwise ""}.',
      'Call one tool at a time: its result comes back in the next message. When the work is done, or no tool is needed, set tool to "none" and answer.',
      '',
      'Tools:',
      ...list.map(toolLine),
    ].join('\n');
    const out = [];
    for (const m of withoutSignatures(messages)) {
      if (m.role === 'tool') { out.push({ role: 'user', content: `Result of ${m.name || 'the tool'}:\n${markSource(m.content || '')}` }); continue; }
      if (m.role === 'assistant') {
        const calls = Array.isArray(m.tool_calls) ? m.tool_calls : [];
        out.push({ role: 'assistant', content: calls.length ? calls.map((c) => said(c.function && c.function.name, safeJsonParse(c.function && c.function.arguments) || {}, '')).join('\n') : said(NO_TOOL, {}, m.content || '') });
        continue;
      }
      out.push({ role: m.role, content: m.content || '', ...(m.images ? { images: m.images } : {}) });
    }
    const sys = out.findIndex((m) => m.role === 'system');
    if (sys >= 0) out[sys] = { ...out[sys], content: `${out[sys].content}\n\n${guide}` };
    else out.unshift({ role: 'system', content: guide });
    return { messages: out, format: answerShape(tools) };
  }

  /**
   * An answer in that shape, read: `{ content, calls }`. A known tool is a
   * call; "none", or a tool that was not offered, is an answer in words.
   * Text that is not the shape at all is passed on as it is.
   */
  function shapedReply(text, tools) {
    const names = new Set(toolList(tools).map((f) => f.name));
    const v = safeJsonParse(String(text || '').trim());
    if (!v || typeof v !== 'object' || Array.isArray(v)) return { content: String(text || ''), calls: [] };
    const args = v.arguments && typeof v.arguments === 'object' && !Array.isArray(v.arguments) ? v.arguments : {};
    if (typeof v.tool === 'string' && names.has(v.tool)) return { content: '', calls: [{ id: `call_${Date.now()}_0`, name: v.tool, arguments: args }] };
    return { content: typeof v.answer === 'string' && v.answer.trim() ? v.answer : String(text || ''), calls: [] };
  }

  /**
   * Ollama's reply as the loop reads it: the calls in the field for them, or
   * failing that, a reply that is nothing but calls written as text, one
   * whose JSON a file's unescaped text broke included, or a plan whose steps
   * are json blocks of whole calls. Of calls
   * written as text in a row, only the first is taken: the rest were written
   * before any result came back, so they are guesses, and the model writes
   * the next one knowing what the first returned.
   */
  function ollamaReply(msg, tools) {
    const given = Array.isArray(msg && msg.tool_calls) ? msg.tool_calls : [];
    const written = given.length ? [] : toolCallsInText(msg && msg.content, (tools || []).map((t) => t && t.function && t.function.name), argumentNames(tools), requiredArguments(tools)).slice(0, 1);
    const calls = [...given, ...written].map((c, i) => ({
      id: c.id || `call_${Date.now()}_${i}`,
      name: (c.function && c.function.name) || c.name,
      // Ollama returns an object where the cloud APIs return a JSON string.
      arguments: typeof (c.function && c.function.arguments) === 'string'
        ? safeJsonParse(c.function.arguments)
        : ((c.function && c.function.arguments) || c.arguments || {}),
    }));
    return { content: written.length ? '' : ((msg && msg.content) || ''), calls };
  }

  /**
   * Whether a reply that shows Python, when nothing was run, speaks as if it
   * had been: a file it says it saved, code that writes one, or a result
   * stated under code that prints it, words saying it was run ("I ran it",
   * "we have executed the code") or, for code that prints, that it printed — or any code
   * that prints, when the person asked for it to be run. Such code is run, and
   * the model answers again from what really happened; code merely shown is
   * left alone, and so is what code will print, said as what it does.
   */
  const SAID_RUN = /\b(?:(?:I|we)(?:'ve|\s+have)?\s+(?:just\s+|also\s+)?(?:ran|run|executed|tested)\s+(?:it|this|that|the\s+(?:code|script|function|program|snippet)))\b/i;
  const SAID_PRINTED = /\b(?:it|this|that|the\s+(?:code|script|program|function))\s+(?:printed|produced)\b/i;
  function claimsItRan(text, code, asked = '') {
    const t = String(text || '');
    const c = String(code || '');
    if (/\/output\//.test(c)) return true;
    const prose = window.HCFences.splitFences(t).filter((p) => p.type === 'text').map((p) => p.text).join('\n');
    if (SAID_RUN.test(prose) || (/\bprint\s*\(/.test(c) && SAID_PRINTED.test(prose))) return true;
    if (/\bprint\s*\(/.test(c) && /\b(?:run|execute)\b[^.\n]{0,30}\b(?:it|this|code|python)\b|\bin python\b/i.test(String(asked))) return true;
    if (/\b(downloaded|saved|created|generated|exported)\b/i.test(t) && /\/output\//.test(t)) return true;
    const after = window.HCFences.splitFences(t).filter((p) => p.type === 'text').pop();
    return /\bprint\s*\(/.test(c) && !!after && /\b(?:result|output)\s*(?:is\b|:)/i.test(after.text);
  }

  /**
   * Every system message as one, for the providers that take the rules apart
   * from the conversation (Gemini, Anthropic). They read only the first, so a
   * note added later in a conversation — what an automatic Python run really
   * printed, the text of a pasted link — was dropped without a word.
   */
  function systemOf(messages) {
    const all = (messages || []).filter((m) => m && m.role === 'system' && m.content);
    return all.length ? { role: 'system', content: all.map((m) => m.content).join('\n\n') } : null;
  }

  /** A conversation's tool calls without what only Gemini reads, for every other provider. */
  /**
   * The request body with the effort its model is asked for (js/model-profile.js
   * effortFor), counted from the asks of the newest request (js/code/asks.js).
   * A model that takes no effort setting, and an ordinary request, are sent none.
   * One whose address takes tools only with thinking off is told so with them.
   */
  function withEffort(body, modelValue, messages) {
    const P = typeof window !== 'undefined' && window.HCModelProfile;
    const profile = P ? P.of(modelValue) : null;
    if (!body || !profile || !profile.effort) return body;
    if (profile.tools === 'no effort' && Array.isArray(body.tools) && body.tools.length) { body[profile.effort.field] = 'none'; return body; }
    const asked = [...(messages || [])].reverse().find((m) => m && m.role === 'user' && !m.opened && !m.note);
    const S = typeof window !== 'undefined' && window.HCCodeAsks;
    const asks = asked && S ? S.split(String(asked.content || '')).length : 0;
    const level = P.effortFor(profile, { asks });
    if (level) body[profile.effort.field] = level;
    return body;
  }

  /** A tool result as a provider's result block, one in the app's failure shape carrying that provider's failure mark. */
  function resultBlock(m) {
    const text = String(m && m.content != null ? m.content : '');
    return { type: 'tool_result', tool_use_id: m && m.tool_call_id, content: text, ...(/^\s*\{\s*"error"/.test(text) ? { is_error: true } : {}) };
  }

  /** The messages with their kept thinking dropped (all of them, or those before `before`); what it is given is never changed. */
  function withoutThinking(messages, before = Infinity) {
    return (messages || []).map((m, i) => (i < before && m && ('thinking' in m || 'thinkingFrom' in m) ? (({ thinking, thinkingFrom, ...rest }) => rest)(m) : m));
  }

  function withoutSignatures(messages) {
    return (messages || []).map((m) => (m && Array.isArray(m.tool_calls)
      ? { ...m, tool_calls: m.tool_calls.map(({ thoughtSignature, ...c }) => c) }
      : m));
  }

  /** Record what a tool returned, against the call that asked for it. */
  function appendToolResult(messages, call, resultStr) {
    messages.push({
      role: 'tool',
      tool_call_id: call.id,
      name: call.name,
      content: resultStr,
    });
  }

  /**
   * The words that close a turn cut off by `error`: stopped by the person,
   * or failed, with what the error said. A failed run said only that it had
   * failed, so the next message, and an exported conversation, never knew
   * why. What the error said is kept short and passed through `redact`
   * (js/code/debug-export.js), and left out when there is none to pass it
   * through, so nothing shaped like a key is saved.
   */
  function endedBy(error, redact) {
    if (error && error.name === 'AbortError') return 'Stopped by the user before this finished.';
    let why = typeof redact === 'function' ? String(redact(String((error && error.message) || '')).text || '').replace(/\s+/g, ' ').trim() : '';
    if (why.length > 200) why = `${why.slice(0, 200)}…`;
    return why ? `The run ended with an error before this finished: ${why}` : 'The run ended with an error before this finished.';
  }

  /**
   * End a turn that was cut off, so the conversation can carry on.
   *
   * A run stopped or failed between asking for tools and receiving all their
   * results leaves an assistant turn whose tool calls are not all answered,
   * and the providers refuse a conversation in that state, so the next message
   * failed. Each unanswered call gets a result saying why it did not run, and
   * a short assistant note closes the turn. What already ran stays, so the
   * next message still knows what was done.
   */
  function closeInterruptedTurn(messages, why) {
    let open = -1;
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (!m || m.role === 'tool') continue;
      if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) open = i;
      break;
    }
    if (open !== -1) {
      const answered = new Set(messages.slice(open + 1).map((m) => m && m.tool_call_id));
      for (const c of messages[open].tool_calls) {
        if (!answered.has(c.id)) {
          messages.push({ role: 'tool', tool_call_id: c.id, name: c.function?.name || c.name, content: JSON.stringify({ error: why }) });
        }
      }
    }
    const last = messages[messages.length - 1];
    if (!last || last.role !== 'assistant' || Array.isArray(last.tool_calls)) {
      messages.push({ role: 'assistant', content: `(${why})` });
    }
    return messages;
  }

  /**
   * Read tool arguments that arrive as a JSON string.
   *
   * Providers disagree: some send an object, some a string. A string that does
   * not parse becomes an empty object rather than throwing, because a model
   * writing malformed arguments should cost one bad tool call, not the run.
   */
  function safeJsonParse(s) {
    if (typeof s !== 'string') return s;
    try { return JSON.parse(s); } catch { return {}; }
  }

  /**
   * Pull python out of the fenced blocks in a reply.
   *
   * Two mangles are undone because models produce them constantly: markdown
   * auto-linking turns `wb.save(...)` into `[wb.save](http://wb.save)`, and
   * smart quotes arrive instead of straight ones. Both make the code fail to
   * run for a reason that has nothing to do with the code.
   *
   * Blocks are found by src/js/fences.js. The pattern that stood here took the
   * closing fence of a block in another language for an opening one, so a
   * reply that showed some JavaScript and then the Python ran the sentence in
   * between as the program and dropped the Python.
   */
  function extractPythonFence(text) {
    if (!text) return '';
    const fences = window.HCFences.blocksIn(text, ['python', 'py', 'python3', '']);
    if (!fences.length) return '';
    let code = fences.join('\n\n');
    code = code.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
    code = code.replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
    return code.trim();
  }

  /**
   * Which adapter a selected model needs.
   *
   * The provider list comes from the provider table rather than being written
   * out again here: this used to carry its own copy of "these eight are
   * OpenAI-shaped", which is a list that goes stale the moment a provider is
   * added anywhere else.
   */
  function selectAgentAdapter(modelValue, { parseCloudModel, providers }) {
    const value = String(modelValue || '');
    if (!value.startsWith('cloud:')) return { kind: 'ollama', model: value };
    const { provider, modelId } = parseCloudModel(value);
    // The provider is kept on every cloud adapter, because a failed call names
    // its model from it (tagged, below). Without it a Gemini or Anthropic
    // failure named a bare "gemini-2.5-pro", which the routing reads as a local
    // model — and a local job is never handed to the cloud, so nothing took over.
    if (provider === 'gemini') return { kind: 'gemini', provider, model: modelId };
    if (provider === 'anthropic') return { kind: 'anthropic', provider, model: modelId };
    if (providers && providers.get(provider)) return { kind: 'openai', provider, model: modelId };
    throw new Error(`Unknown cloud provider for agent mode: ${provider}`);
  }

  /**
   * Send one turn to whichever client the selected model needs.
   *
   * This decision was written out in several places — chat, Coder, Finance,
   * ERP and Swarm among them — and three of those copies were wrong in the same
   * way: they sent everything that was not Gemini to the OpenAI client,
   * including Anthropic. That posts an OpenAI body to /v1/messages, which
   * requires max_tokens and never answers with `choices`, so the call failed
   * every single time a Claude model was picked. ERP looked like it hung
   * because a failure there is a failover, so it walked the whole provider
   * list twice before giving up.
   *
   * The clients arrive as `fns` so this stays pure and the routing can be
   * checked without a network. `tools` may be a function of the adapter kind,
   * because each client takes a different tool shape and Swarm builds them
   * per call.
   */
  /**
   * A failed call says which model failed. A run can ask several models in
   * turn, and js/model-routes.js retires the model an error names — blaming
   * the wrong one retires a model that works.
   */
  function tagged(result, model) {
    if (!result || typeof result.then !== 'function') return result;
    return result.then((turn) => {
      if (turn && typeof turn === 'object') turn.cutOff = wasCutOff(turn);
      // Which family wrote its thinking, so it goes back to that family alone (js/model-profile.js).
      const P = typeof window !== 'undefined' && window.HCModelProfile;
      if (turn && typeof turn === 'object' && turn.thinking && P) turn.thinkingFrom = P.of(model).family;
      return turn;
    }, (err) => {
      if (err && typeof err === 'object' && !err.model) err.model = model;
      throw err;
    });
  }

  /**
   * Whether an answer stopped because it hit the length limit rather than
   * because it was finished. Each provider says so differently: OpenAI and
   * Ollama "length", Gemini "MAX_TOKENS", Anthropic "max_tokens". Nothing read
   * it, so a web page cut off mid-tag was taken as the finished file.
   */
  function wasCutOff(turn) {
    const raw = (turn && turn.raw) || {};
    const why = (turn && turn.finish) || (raw.candidates && raw.candidates[0] && raw.candidates[0].finishReason) || raw.stop_reason || '';
    return /^(length|max_tokens)$/i.test(String(why));
  }

  const CONTINUE = 'Your answer was cut off by the length limit. Continue exactly where it stopped: no repeating, no introduction, and do not open again a code block that is already open.';

  /**
   * An answer that was cut off, carried on until it is finished or `max` more
   * turns have been asked for. `ask(messages)` makes one more call on the same
   * model. The result says whether it is still cut off, so a caller can say so
   * rather than pass half a file on as a whole one.
   */
  async function finishCutOff(ask, messages, first, max = 3) {
    let turn = first;
    let text = (first && first.content) || '';
    let more = 0;
    while (turn && turn.cutOff && !turn.tool_calls && more < max) {
      more++;
      turn = await ask([...messages, { role: 'assistant', content: text }, { role: 'user', content: CONTINUE }]);
      text += (turn && turn.content) || '';
    }
    return { ...(turn || {}), content: text, cutOff: !!(turn && turn.cutOff), continued: more };
  }

  /**
   * `untilFinished` carries on an answer that hit the length limit (see
   * finishCutOff) and says on the result whether it had to, and whether it
   * is still cut off.
   */
  /**
   * The app's own text in a request: its instructions and the notes it added,
   * which an answer is not to repeat (js/prompt-privacy.js).
   */
  const appTextOf = (messages) => (messages || []).filter((m) => m && (m.role === 'system' || m.note || /^Note from HashCortx?,? not from the person/i.test(String(m.content || '')))).map((m) => String(m.content || ''));

  /** The request with the line about private instructions after its instructions, given once. */
  function withPrivacyRule(messages, rule) {
    const list = Array.isArray(messages) ? messages : [];
    const at = list.findIndex((m) => m && m.role === 'system');
    if (at < 0) return [{ role: 'system', content: rule }, ...list];
    if (String(list[at].content || '').includes(rule)) return list;
    return list.map((m, i) => (i === at ? { ...m, content: `${m.content || ''}\n\n${rule}` } : m));
  }

  function routeModelTurn(request, fns, deps) {
    const started = Date.now();
    // Every model is told its instructions are private, and an answer that
    // repeats them, or a note the app sent, is not kept as it came.
    const PP = typeof window !== 'undefined' && window.HCPromptPrivacy;
    if (PP && request && Array.isArray(request.messages)) request = { ...request, messages: withPrivacyRule(request.messages, PP.RULE) };
    const first = routeLearning(request, fns, deps);
    if (!first || typeof first.then !== 'function') return first;
    // A continuation is the rest of an answer, not a whole one: not held to JSON.
    const again = (messages) => routeOnce({ ...request, messages, json: undefined }, fns, deps);
    const whole = request.untilFinished ? first.then((turn) => (turn && turn.cutOff ? finishCutOff(again, request.messages, turn) : turn)) : first;
    // How long the answer took is kept, so a model is chosen by how it answers
    // as well as by its name — js/model-speed.js.
    return whole.then((turn) => {
      const S = typeof window !== 'undefined' && window.HCModelSpeed;
      const text = String((turn && turn.content) || '');
      if (S && request.modelValue && text.trim()) S.record(request.modelValue, { ms: Date.now() - started, chars: text.length });
      if (PP && text && !request.json) { const kept = PP.withoutQuotes(text, appTextOf(request.messages)); if (kept !== text) return { ...turn, content: kept }; }
      return turn;
    });
  }

  /**
   * A refusal that names a limit — a per-minute budget, a longest answer, a
   * parameter the model will not take — is learnt (js/model-limits.js) and the
   * request sent once more, sized by it. Only when what is left still holds
   * the question and an answer of `request.need` tokens; otherwise the error
   * stands and the job goes to another model.
   */
  function routeLearning(request, fns, deps) {
    const call = routeOnce(request, fns, deps);
    const L = typeof window !== 'undefined' && window.HCModelLimits;
    if (!L || !call || typeof call.then !== 'function') return call;
    return call.catch((err) => {
      const value = err && err.model;
      if (!value || !L.learn(value, err, L.estimateTokens([request.messages, request.tools]), request.need || 0).retry) throw err;
      return routeOnce(request, fns, deps);
    });
  }

  // `json`: the answer must be JSON — true, or the JSON schema it must match.
  // Honoured by Ollama, where the small models that most often answer in the
  // wrong shape run; a cloud model is only told so in its prompt.
  // `cache`: the caller sends this conversation again with more on the end, so
  // a provider that is told where its reusable start ends is told (Anthropic).
  // `most`: the most tokens one answer may take, honoured by Ollama.
  function routeOnce({ modelValue, adapter, messages, tools, temperature, signal, json, need, most, onText, onThinking, cache }, fns, deps) {
    const route = adapter || selectAgentAdapter(modelValue, deps);
    const list = typeof tools === 'function' ? tools(route.kind) : (tools || []);
    // Gemini is the one provider whose tool list is shaped differently, and a
    // caller handing over the OpenAI array is the normal case rather than a
    // mistake worth failing on. Shaped here so no mode has to remember.
    const shaped = route.kind === 'gemini' ? toGeminiTools(list) : list;
    // onText and onThinking hear the answer as it is written, where the client can say (a model on this computer).
    // What a page or a search brought in is material, for every model and in the provider's own result field too:
    // a line in it speaking to the model is left out (js/chat/sources.js). Files and command output stay exact.
    const outside = Array.isArray(messages) ? messages.map((m) => (m && m.role === 'tool' && FROM_OUTSIDE.has(m.name) && typeof m.content === 'string' ? { ...m, content: markSource(m.content) } : m)) : messages;
    // A model off this computer is not sent what is shaped like a key in a tool result (js/secret-shapes.js).
    const K = typeof window !== 'undefined' && window.HCSecretShapes;
    const sent = route.kind !== 'ollama' && K && K.keepFromCloud() ? K.forCloud(outside).messages : outside;
    const base = { model: route.model, messages: sent, tools: shaped, temperature, signal, ...(json ? { json } : {}), ...(need ? { need } : {}), ...(most ? { most } : {}), ...(onText ? { onText } : {}), ...(onThinking ? { onThinking } : {}), ...(cache ? { cache } : {}) };
    const who = modelValue || (route.provider ? `cloud:${route.provider}:${route.model}` : route.model);
    if (route.kind === 'ollama') return tagged(fns.ollama(base), who);
    if (route.kind === 'gemini') return tagged(fns.gemini(base), who);
    if (route.kind === 'anthropic') return tagged(fns.anthropic(base), who);
    if (route.kind === 'openai') return tagged(fns.openai({ ...base, provider: route.provider }), who);
    // Never fall through to the OpenAI client. That default is exactly what
    // sent Anthropic the wrong body: a provider nobody routed became one
    // silently shaped like OpenAI, and the failure looked like a bad key.
    throw new Error(`No client for model adapter: ${route.kind}`);
  }

  /**
   * Anthropic's instructions for a request, and its messages marked where
   * their reusable start ends when `cache` says the conversation will be sent
   * again with more on the end: after the instructions, and at the last block
   * of the last message, so the next request reads everything before its own
   * new part from the cache. `messages` are Anthropic's (content as blocks)
   * and are marked in place. Without `cache` nothing is marked, so a one-off
   * request pays nothing to store what nothing will read.
   *
   * The marks keep the provider's own five minutes. The steps of a run come
   * seconds apart, and each read starts the five minutes again; the hour on
   * offer costs more to store, and pays back only when a person waits
   * between five minutes and an hour before the next request.
   */
  function markReusable(system, messages, cache) {
    if (!cache) return system;
    const mark = { type: 'ephemeral' };
    const last = Array.isArray(messages) && messages.length ? messages[messages.length - 1].content : null;
    if (Array.isArray(last) && last.length) last[last.length - 1] = Object.assign({}, last[last.length - 1], { cache_control: mark });
    return [{ type: 'text', text: String(system), cache_control: mark }];
  }

  /**
   * A tool's result as Gemini takes it, the `response` of a function response,
   * which must be one JSON object. A listing comes back as an array and a
   * count or a line of text as a bare value, and Gemini refuses the whole
   * request that carries one: the conversation then fails on every turn that
   * follows, since the result stays in it. An object is sent as it is, any
   * other JSON under `result`, and text that is not JSON under `text`.
   */
  function geminiResponseOf(content) {
    let value = content;
    if (typeof content === 'string') {
      try { value = JSON.parse(content); } catch { return { text: content }; }
    }
    return value && typeof value === 'object' && !Array.isArray(value) ? value : { result: value === undefined ? null : value };
  }

  window.HCAgentShape = { thinkingFor, withoutThinking, resultBlock, withEffort,
    geminiResponseOf,
    markReusable,
    closeInterruptedTurn,
    wasCutOff,
    finishCutOff,
    imageMimeFromBase64,
    visionMessage,
    toOpenAIVision,
    pictureNote,
    withPictures,
    toTextOnly,
    agentToolNames,
    buildOpenAITools,
    buildGeminiTools,
    toGeminiTools,
    appendAssistantToolCallTurn,
    appendToolResult,
    signatureFor,
    withoutSignatures,
    toolCallsInText,
    systemOf,
    claimsItRan,
    forOllama,
    toolsInWords,
    wantsWords,
    toolsAsShape,
    shapedReply,
    answerShape,
    toolTurnsInWords,
    ollamaReply,
    endedBy,
    FOREIGN_CALL_SIGNATURE,
    safeJsonParse,
    extractPythonFence,
    selectAgentAdapter,
    routeModelTurn,
    withPrivacyRule,
    appTextOf,
  };
})();
