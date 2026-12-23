// ==============================================================
// Asking each provider what models it has
//
// Every provider answers the same question differently. Most speak the
// OpenAI shape, `{ data: [{ id }] }`; Google returns `{ models: [...] }` a page
// at a time and names each model "models/…"; Anthropic pages too, and needs
// a header before a web page may ask it anything; OpenRouter lists hundreds
// of models, of which a key without credit can use only the free ones.
//
// What the lists say beyond a name is the point of reading them. Most say
// how much each model can read and how long an answer it can write, and some
// say whether it can call tools. Those limits were thrown away here, so
// every request went out without knowing them and answers were cut off at
// whatever a provider defaulted to. They are kept now, on each model:
//
//   ctx    how many tokens it reads — the question and the answer together
//   out    the longest answer it can write
//   tools  whether it can call tools, when the list says
//   sees   whether it reads pictures, when the list says (js/providers.js
//          readsImages falls back to the model's name where none does)
//   free   whether it costs nothing, when the list says
//
// A list is also cut down to what can hold a conversation — no speech,
// embedding, image-only or safety-classifier models — and to what answers the
// chat interface this app uses, rather than to a hand-picked few.
//
// A fetcher that cannot get a list throws, with the provider's own reason;
// js/cloud-catalogue.js decides what the menu shows instead and records why.
//
// SambaNova, NVIDIA and a Kimi Code key refuse every request made from a web
// page, so their lists are asked for through the app (deps.bridge, which is
// platform/tauri/provider-bridge.js) and read here like any other.
//
// What the fetchers need from the app is passed in, so
// scripts/checks/cloud-model-fetch.mjs runs every one of them against a
// recorded answer. Published as window.HCCloudModelFetch.
// ==============================================================

(function () {
  'use strict';

  const NAMES = {
    groq: 'Groq', gemini: 'Google', openrouter: 'OpenRouter', cerebras: 'Cerebras', openai: 'OpenAI',
    anthropic: 'Anthropic', moonshot: 'Kimi', deepseek: 'DeepSeek', mistral: 'Mistral',
    samba: 'SambaNova', nvidia: 'NVIDIA', cloudflare: 'Cloudflare',
    xai: 'Grok', together: 'Together', fireworks: 'Fireworks', zai: 'Z.ai', qwen: 'Qwen',
    huggingface: 'Hugging Face', deepinfra: 'DeepInfra', novita: 'Novita', venice: 'Venice',
    aimlapi: 'AI/ML API',
  };

  /** Models that do not hold a conversation, by the words their names use. */
  const NOT_CHAT = /embed|whisper|\btts\b|-tts|transcri|speech|orpheus|playai|guard|safety|moderation|rerank|\bclip\b|dall-e|imagen|\bveo\b|native-audio|realtime/i;

  /**
   * What NVIDIA also lists that holds no conversation: scoring, detection,
   * document-reading, translation and search models sit beside the chat ones,
   * all in the same shape.
   */
  const NVIDIA_NOT_CHAT = /reward|detector|parse|deplot|kosmos|clip|\bvila\b|neva|fuyu|calibration|translate|retriever|diffusion|topic-control/i;

  const count = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : undefined);
  const yesNo = (v) => (typeof v === 'boolean' ? v : undefined);

  /** A menu entry for a model, with whatever limits its list gave. */
  function entry(provider, id, name, extra = {}) {
    const m = { value: `cloud:${provider}:${id}`, label: `${name} · ${NAMES[provider]}`, shortLabel: name };
    const ctx = count(extra.ctx);
    const out = count(extra.out);
    if (ctx) m.ctx = ctx;
    if (out) m.out = out;
    if (typeof extra.tools === 'boolean') m.tools = extra.tools;
    if (typeof extra.sees === 'boolean') m.sees = extra.sees;
    if (extra.free) m.free = true;
    if (extra.imageGen) m.imageGen = true;
    return m;
  }

  /** The reason a provider gave for refusing, in a few words. */
  async function refusal(label, res) {
    let reason = '';
    try {
      const text = await res.text();
      try {
        const j = JSON.parse(text);
        reason = (j.error && (j.error.message || j.error)) || j.message || j.detail || '';
      } catch { reason = text; }
    } catch { /* no body */ }
    reason = String(typeof reason === 'string' ? reason : JSON.stringify(reason)).replace(/\s+/g, ' ').trim().slice(0, 160);
    return new Error(`${label} would not list its models (HTTP ${res.status})${reason ? `: ${reason}` : ''}`);
  }

  function create(deps) {
    const prettify = deps.prettify;
    const isExcluded = deps.isExcluded;
    const moonshotApi = deps.moonshotApi;
    const sortMoonshotIds = deps.sortMoonshotIds;

    async function getJson(label, url, headers = {}) {
      const res = await fetch(url, { headers, referrerPolicy: 'no-referrer' });
      if (!res.ok) throw await refusal(label, res);
      return res.json();
    }

    const byName = (a, b) => a.value.localeCompare(b.value);

    async function fetchGroqModels(apiKey) {
      const j = await getJson('Groq', 'https://api.groq.com/openai/v1/models', { Authorization: `Bearer ${apiKey}` });
      return (j.data || [])
        .filter((m) => m && typeof m.id === 'string' && m.active !== false && !NOT_CHAT.test(m.id))
        .map((m) => entry('groq', m.id, prettify(m.id), { ctx: m.context_window, out: m.max_completion_tokens }))
        .sort(byName);
    }

    // Google returns fifty models to a page unless asked for more, and every
    // page after the first used to be ignored.
    async function fetchGeminiModels(apiKey) {
      const models = [];
      let token = '';
      for (let page = 0; page < 20; page++) {
        const url = `https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`;
        const j = await getJson('Google', url, { 'x-goog-api-key': apiKey });
        models.push(...(j.models || []));
        token = j.nextPageToken || '';
        if (!token) break;
      }
      const list = models
        .filter((m) => m && Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
        .map((m) => ({ m, id: String(m.name || '').replace(/^models\//, '') }))
        // The 1.x generation is retired; naming what is gone rather than what
        // is current means a new generation is never filtered out.
        .filter(({ id }) => /^(gemini|gemma)-/i.test(id) && !/^gemini-1\./i.test(id) && !NOT_CHAT.test(id) && !/aqa|live|omni|computer-use|robotics|learnlm|deep-research/i.test(id))
        .map(({ m, id }) => entry('gemini', id, m.displayName || prettify(id), {
          ctx: m.inputTokenLimit,
          out: m.outputTokenLimit,
          // Gemma on this API takes no tools and no system instruction.
          tools: !/^gemma-/i.test(id),
          // Every Gemini model reads pictures; Gemma's are told by name.
          sees: /^gemini-/i.test(id) ? true : undefined,
          imageGen: /image|nano-banana/i.test(id),
        }))
        .sort(byName);
      // Text models first, image models last.
      return [...list.filter((m) => !m.imageGen), ...list.filter((m) => m.imageGen)];
    }

    // Every model OpenRouter lists, not only the free ones — when this key has
    // credit to pay for them. A key without credit gets the free models only,
    // since every paid one would be refused.
    async function fetchOpenRouterModels(apiKey) {
      const headers = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
      const [j, key] = await Promise.all([
        getJson('OpenRouter', 'https://openrouter.ai/api/v1/models', headers),
        apiKey ? getJson('OpenRouter', 'https://openrouter.ai/api/v1/key', headers).catch(() => null) : null,
      ]);
      const account = key && key.data;
      const canPay = !!account && account.is_free_tier === false && (account.limit_remaining == null || account.limit_remaining > 0);
      const now = Date.now();
      const list = (j.data || [])
        .filter((m) => m && typeof m.id === 'string' && m.id.includes('/') && !m.id.startsWith('~'))
        // A chat model answers in text and nothing else: one that also
        // returns audio is a generator that captions its work, and a music
        // model listed as text-and-audio at no cost is not a chat model. One
        // that answers with pictures is offered as a picture model, made
        // through OpenRouter's own address for them (js/picture-make.js).
        .map((m) => { const outs = (m.architecture && m.architecture.output_modalities) || ['text']; return { m, outs, pictures: outs.includes('image') && outs.every((o) => o === 'image' || o === 'text') }; })
        .filter(({ outs, pictures }) => pictures || (outs.length > 0 && outs.every((o) => o === 'text')))
        .map(({ m, pictures }) => (pictures ? { ...m, pictures } : m))
        .filter((m) => !m.expiration_date || !(Date.parse(m.expiration_date) <= now))
        .filter((m) => (m.pictures || !NOT_CHAT.test(m.id)) && !/venice|thudm\/glm|glm-z/i.test(m.id) && !isExcluded(m))
        .map((m) => {
          const p = m.pricing || {};
          const free = /:free$/i.test(m.id) || (String(p.prompt) === '0' && String(p.completion) === '0');
          const name = String(m.name || m.id).replace(/\s*\(free\)\s*$/i, '');
          const top = m.top_provider || {};
          const ins = m.architecture && m.architecture.input_modalities;
          return entry('openrouter', m.id, free ? `${name} (free)` : name, {
            ctx: top.context_length || m.context_length,
            out: top.max_completion_tokens,
            tools: Array.isArray(m.supported_parameters) ? m.supported_parameters.includes('tools') : undefined,
            sees: Array.isArray(ins) ? ins.includes('image') : undefined,
            imageGen: !!m.pictures,
            free,
          });
        })
        .filter((m) => m.free || canPay)
        .sort((a, b) => (a.imageGen ? 1 : 0) - (b.imageGen ? 1 : 0) || (b.free ? 1 : 0) - (a.free ? 1 : 0) || byName(a, b));
      list.note = canPay ? 'paid models included — this key has credit'
        : apiKey ? 'free models only — this key has no credit for paid ones'
          : 'free models only — add a key to see paid ones';
      return list;
    }

    async function fetchCerebrasModels(apiKey) {
      const j = await getJson('Cerebras', 'https://api.cerebras.ai/v1/models', { Authorization: `Bearer ${apiKey}` });
      return (j.data || [])
        .filter((m) => m && typeof m.id === 'string' && !NOT_CHAT.test(m.id))
        .map((m) => entry('cerebras', m.id, prettify(m.id), { ctx: m.context_length || m.context_window, out: m.max_completion_tokens }))
        .sort(byName);
    }

    // Everything that answers the Chat Completions interface. The models that
    // only answer OpenAI's Responses interface — the "pro", codex, deep-research
    // and computer-use models — and the audio, image, search and embedding
    // models are left out, since this app could not use them.
    async function fetchOpenAIModels(apiKey) {
      const j = await getJson('OpenAI', 'https://api.openai.com/v1/models', { Authorization: `Bearer ${apiKey}` });
      const newest = (a, b) => (b.created || 0) - (a.created || 0) || String(a.id).localeCompare(String(b.id));
      const chat = (j.data || [])
        .filter((m) => m && typeof m.id === 'string' && /^(gpt-|o\d|chatgpt-)/i.test(m.id))
        .filter((m) => !NOT_CHAT.test(m.id) && !/instruct|audio|transcribe|translate|live|search|image|codex|computer-use|deep-research|(^|-)pro(-|$)/i.test(m.id))
        .sort(newest)
        .map((m) => entry('openai', m.id, prettify(m.id), { tools: true }));
      // The picture models, last: the GPT ones also change a picture they are given (js/picture-make.js).
      const pictures = (j.data || [])
        .filter((m) => m && typeof m.id === 'string' && /^(?:gpt-image-[\w.-]+|dall-e-3)$/i.test(m.id))
        .sort(newest)
        .map((m) => entry('openai', m.id, prettify(m.id), { imageGen: true, sees: /^gpt-image/i.test(m.id) }));
      return [...chat, ...pictures];
    }

    // Newest first, as Anthropic lists them. Each model says how much it reads
    // and the longest answer it can write.
    async function fetchAnthropicModels(apiKey) {
      const headers = { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' };
      const models = [];
      let after = '';
      for (let page = 0; page < 20; page++) {
        const j = await getJson('Anthropic', `https://api.anthropic.com/v1/models?limit=1000${after ? `&after_id=${encodeURIComponent(after)}` : ''}`, headers);
        models.push(...(j.data || []));
        if (!j.has_more || !j.last_id) break;
        after = j.last_id;
      }
      return models
        .filter((m) => m && typeof m.id === 'string')
        .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
        .map((m) => entry('anthropic', m.id, m.display_name || prettify(m.id), { ctx: m.max_input_tokens, out: m.max_tokens, tools: true, sees: true }));
    }

    /** A list from a provider that refuses a web page, asked for by the app. */
    async function bridgedJson(label, provider, apiKey) {
      const res = await deps.bridge(provider, 'models', apiKey);
      if (!res.ok) throw await refusal(label, res);
      return res.json();
    }

    async function fetchSambaModels(apiKey) {
      const j = await bridgedJson('SambaNova', 'samba', apiKey);
      return (j.data || [])
        .filter((m) => m && typeof m.id === 'string' && !NOT_CHAT.test(m.id))
        .map((m) => entry('samba', m.id, prettify(m.id), { ctx: m.context_length, out: m.max_completion_tokens }))
        .sort(byName);
    }

    // Cloudflare does not answer the OpenAI model list at all — that address
    // refuses a GET — so its own list is read instead, already narrowed to the
    // models that hold a conversation by the address the app builds. Its ids
    // are paths beginning "@cf/", which is what its chat endpoint expects.
    async function fetchCloudflareModels(apiKey) {
      const j = await bridgedJson('Cloudflare', 'cloudflare', apiKey);
      return (j.result || [])
        .filter((m) => m && typeof m.name === 'string' && !NOT_CHAT.test(m.name))
        .map((m) => entry('cloudflare', m.name, prettify(m.name.replace(/^@cf\//, ''))))
        .sort(byName);
    }

    async function fetchNvidiaModels(apiKey) {
      const j = await bridgedJson('NVIDIA', 'nvidia', apiKey);
      return (j.data || [])
        .filter((m) => m && typeof m.id === 'string' && !NOT_CHAT.test(m.id) && !NVIDIA_NOT_CHAT.test(m.id))
        .map((m) => entry('nvidia', m.id, prettify(m.id)))
        .sort(byName);
    }

    async function fetchMoonshotModels(apiKey) {
      // A Kimi Code key works only at api.kimi.com/coding, which refuses a
      // web page; the app asks there instead.
      if (deps.kimiCodeKey && deps.kimiCodeKey(apiKey)) {
        const j = await bridgedJson('Kimi Code', 'kimi-code', apiKey);
        return (j.data || [])
          .filter((m) => m && typeof m.id === 'string' && !NOT_CHAT.test(m.id))
          .map((m) => entry('moonshot', m.id, m.display_name || prettify(m.id), { ctx: m.context_length, sees: yesNo(m.supports_image_in) }));
      }
      const { res } = await moonshotApi('/models', apiKey, () => ({
        method: 'GET',
        headers: { Authorization: `Bearer ${apiKey}` },
      }));
      if (!res.ok) throw await refusal('Kimi', res);
      const j = await res.json();
      const byId = new Map((j.data || []).filter((m) => m && typeof m.id === 'string').map((m) => [m.id, m]));
      return sortMoonshotIds([...byId.keys()].filter((id) => !NOT_CHAT.test(id) && !/image/i.test(id)))
        .map((id) => entry('moonshot', id, prettify(id), { ctx: byId.get(id).context_length, sees: yesNo(byId.get(id).supports_image_in) }));
    }

    async function fetchDeepSeekModels(apiKey) {
      const j = await getJson('DeepSeek', 'https://api.deepseek.com/v1/models', { Authorization: `Bearer ${apiKey}` });
      return (j.data || [])
        .filter((m) => m && typeof m.id === 'string' && !NOT_CHAT.test(m.id) && !/image/i.test(m.id))
        .map((m) => entry('deepseek', m.id, prettify(m.id)))
        .sort(byName);
    }

    // Mistral says of each model whether it chats, whether it calls tools,
    // how much it reads, and when it is being retired.
    async function fetchMistralModels(apiKey) {
      const j = await getJson('Mistral', 'https://api.mistral.ai/v1/models', { Authorization: `Bearer ${apiKey}` });
      const now = Date.now();
      const seen = new Set();
      return (j.data || [])
        .filter((m) => m && typeof m.id === 'string' && !NOT_CHAT.test(m.id) && !/ocr/i.test(m.id))
        .filter((m) => !m.archived && !(m.capabilities && m.capabilities.completion_chat === false))
        .filter((m) => !m.deprecation || !(Date.parse(m.deprecation) <= now))
        .filter((m) => (seen.has(m.id) ? false : seen.add(m.id)))
        .map((m) => entry('mistral', m.id, prettify(m.id), {
          ctx: m.max_context_length,
          tools: m.capabilities ? m.capabilities.function_calling === true : undefined,
          sees: m.capabilities ? yesNo(m.capabilities.vision) : undefined,
        }))
        .sort(byName);
    }

    // ── The nine that speak plain OpenAI ──────────────────────────────
    //
    // Each answers `{ data: [{ id }] }` and needs no reader of its own, so
    // they share one. Writing nine near-identical functions is how a filter
    // gets fixed in eight places and missed in the ninth.
    //
    // `keep` is what that provider's list says about a model beyond its name:
    // several of them serve pictures, video, speech and embeddings from the
    // same address as their chat models, and their own list is the only place
    // that says which is which. Where there is nothing to read, the name is
    // all there is, and NOT_CHAT reads that.
    function openAiShaped(provider, url, { keep, limits, same } = {}) {
      return async function fetchModels(apiKey) {
        const headers = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
        const j = await getJson(NAMES[provider], url, headers);
        const seen = new Set();   // `same` says which names are one model listed twice
        return (j.data || [])
          .filter((m) => m && typeof m.id === 'string' && !NOT_CHAT.test(m.id))
          .filter((m) => (keep ? keep(m) : true))
          .filter((m) => { const one = same ? same(m.id) : m.id; return !seen.has(one) && !!seen.add(one); })
          .map((m) => entry(provider, m.id, prettify(m.id), limits ? limits(m) : {}))
          .sort(byName);
      };
    }

    return {
      groq: fetchGroqModels,
      gemini: fetchGeminiModels,
      openrouter: fetchOpenRouterModels,
      cerebras: fetchCerebrasModels,
      openai: fetchOpenAIModels,
      anthropic: fetchAnthropicModels,
      moonshot: fetchMoonshotModels,
      deepseek: fetchDeepSeekModels,
      mistral: fetchMistralModels,
      samba: fetchSambaModels,
      nvidia: fetchNvidiaModels,
      cloudflare: fetchCloudflareModels,

      xai: openAiShaped('xai', 'https://api.x.ai/v1/models'),
      together: openAiShaped('together', 'https://api.together.xyz/v1/models', {
        // Together serves pictures, speech and embeddings beside its chat
        // models and says which is which.
        keep: (m) => !m.type || m.type === 'chat' || m.type === 'language',
        limits: (m) => ({ ctx: m.context_length, out: m.max_output_length }),
      }),
      fireworks: openAiShaped('fireworks', 'https://api.fireworks.ai/inference/v1/models', {
        limits: (m) => ({ ctx: m.context_length, tools: m.supports_tools, sees: yesNo(m.supports_image_input) }),
      }),
      zai: openAiShaped('zai', 'https://api.z.ai/api/paas/v4/models'),
      qwen: openAiShaped('qwen', 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models'),
      huggingface: openAiShaped('huggingface', 'https://router.huggingface.co/v1/models'),
      deepinfra: openAiShaped('deepinfra', 'https://api.deepinfra.com/v1/openai/models', {
        // Of 192 addresses here, 107 hold a conversation. The rest make
        // pictures, video, speech or embeddings, and only the tags say so.
        keep: (m) => ((m.metadata && m.metadata.tags) || []).includes('chat'),
        limits: (m) => ({ ctx: m.metadata && m.metadata.context_length, out: m.metadata && m.metadata.max_tokens, sees: ((m.metadata && m.metadata.tags) || []).includes('vision') || undefined }),
      }),
      novita: openAiShaped('novita', 'https://api.novita.ai/v3/openai/models', {
        keep: (m) => !m.model_type || m.model_type === 'chat',
        limits: (m) => ({ ctx: m.context_size, out: m.max_output_tokens }),
      }),
      venice: openAiShaped('venice', 'https://api.venice.ai/api/v1/models', {
        keep: (m) => !m.type || m.type === 'text',
        limits: (m) => ({ ctx: m.context_length, sees: yesNo(m.model_spec && m.model_spec.capabilities && m.model_spec.capabilities.supportsVision) }),
      }),
      aimlapi: openAiShaped('aimlapi', 'https://api.aimlapi.com/v1/models?include=capabilities&type=openai%2Fchat-completions', {
        // Each model is listed once for every way of calling it: pictures,
        // video and speech, and the Anthropic and Responses shapes of the
        // chat models. Only the chat-completions row is the one this app
        // speaks, so only those are asked for: the whole list is megabytes.
        // include=capabilities adds what each model can do, so tools and
        // pictures are read from the list rather than guessed from names.
        // Some are listed under two spellings, 4-5 and 4.5: the first is kept.
        keep: (m) => m.type === 'openai/chat-completions',
        same: (id) => id.replace(/(\d)\.(?=\d)/g, '$1-'),
        limits: (m) => {
          const can = Array.isArray(m.capabilities) ? m.capabilities : null;
          return { ctx: m.info && m.info.contextLength, tools: can ? can.includes('tools') : undefined, sees: can ? can.includes('vision') : undefined };
        },
      }),
    };
  }

  /**
   * Which of a provider's listed ids hold a conversation, those among `known`
   * (menu values the app already offers) first.
   */
  function chatIds(provider, ids, known = []) {
    const chat = (ids || []).filter((id) => !NOT_CHAT.test(id) && !(provider === 'nvidia' && NVIDIA_NOT_CHAT.test(id)));
    const ours = (id) => (known.includes(`cloud:${provider}:${id}`) ? 0 : 1);
    return chat.sort((a, b) => ours(a) - ours(b));
  }

  window.HCCloudModelFetch = { create, chatIds, NOT_CHAT };
})();
