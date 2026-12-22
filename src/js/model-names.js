// ==============================================================
// Reading a model's identifier: its name, its size, its class
//
// A model arrives as a string like `cloud:openrouter:meta-llama/llama-3.3-70b-instruct:free`
// and the app has to get several things out of it — which provider, which
// model, what to call it on screen, and roughly how capable it is so failover
// can pick something comparable rather than something worse.
//
// All of it is string handling, and all of it fails quietly. A tier read too
// low sends a hard question to a small model; a label parsed wrong shows the
// user a name they do not recognise; a provider split at the wrong colon sends
// the request nowhere. Nothing throws.
//
// Tables that live in app.js — the catalogue of cloud models, the list of what
// is currently usable — are passed in rather than reached for, so this file
// stays pure and checkable.
//
// Loaded before app.js and published as window.HCModelNames.
// Checked by scripts/checks/model-names.mjs.
// ==============================================================

(function () {
  'use strict';

  /**
   * Roughly how capable a model is, for choosing a replacement when one fails.
   *
   * The numbers are spaced so "one tier down" is a comparison rather than a
   * table lookup — see the failover rule below, which accepts anything within
   * 50 of the current tier.
   */
  const MODEL_TIER = {
    frontier: 300, // GPT-4o, Claude 4, Gemini 2.5 Pro, Kimi K1.5, DeepSeek-V3, Llama-4-Maverick, 405B+
    strong:   200, // GPT-4, Claude 3.5, Gemini Pro, 120B–235B, Qwen3-235B
    capable:  100, // 70B class: Llama-3.3, Qwen3-72B, Nemotron-70B
    moderate:  50, // 32B–40B: DeepSeek-R1-Distill, Qwen2.5-32B
    small:      0, // < 32B: flash, lite, mini, 8B, 3B
  };

  /**
   * Names that mark a model as the small member of its family.
   *
   * Each is matched as a whole token — preceded by the start of the name or a
   * separator, and followed by a separator or the end. A substring test cannot
   * be used here: "gemini" contains "mini", "flash" appears inside no larger
   * name but "lite" does, and one careless match reclassifies a whole
   * provider's line-up.
   */
  const SMALL_VARIANT =
    /(^|[-_ ./:])(mini|flash|lite|instant|small|tiny|haiku|nano|micro|luna)([-_ ./:]|$)/;

  /** Split `cloud:provider:model-id` — the model id may contain colons. */
  function parseCloudModel(val) {
    if (!val || !val.startsWith('cloud:')) return { provider: '', modelId: '' };
    const parts = val.split(':');
    return { provider: parts[1] || '', modelId: parts.slice(2).join(':') };
  }

  /**
   * Turn a model id into something readable.
   *
   * Version numbers are the trap: separators become spaces, but `3.1` and
   * `2.5` must survive, so the dot between two digits is shielded before the
   * rest are replaced and restored afterwards. Without that, "llama-3.1-8b"
   * reads as "Llama 3 1 8B".
   */
  function prettifyModelId(id) {
    if (!id) return '';
    let core = id.split('/').pop().replace(/:free$/i, '');

    core = core
      .replace(/[-_]/g, ' ')
      .replace(/(\d)\.(\d)/g, '$1\x00$2')   // shield "3.1", "2.5" etc.
      .replace(/\./g, ' ')
      .replace(/\x00/g, '.')                 // restore shielded dots
      .replace(/\s+/g, ' ').trim();

    const ALWAYS_UPPER = new Set(['gpt', 'oss', 'llm', 'api', 'rag', 'sql']);
    const CUSTOM_CASE = { deepseek: 'DeepSeek', qwq: 'QwQ', llava: 'LLaVA', nvidia: 'NVIDIA' };

    core = core.split(' ').filter(Boolean).map((tok) => {
      const lo = tok.toLowerCase();
      if (CUSTOM_CASE[lo]) return CUSTOM_CASE[lo];
      if (ALWAYS_UPPER.has(lo)) return tok.toUpperCase();
      // Parameter count: "8b" → "8B", "405b" → "405B"
      if (/^\d+(\.\d+)?[bkmtBKMT]$/i.test(tok)) return tok.slice(0, -1) + tok.slice(-1).toUpperCase();
      // Mixture-of-experts spec: "a22b" → "A22B"
      if (/^[a-zA-Z]\d+[bkmtBKMT]$/i.test(tok)) {
        return tok.charAt(0).toUpperCase() + tok.slice(1, -1) + tok.slice(-1).toUpperCase();
      }
      if (/^[\d.]+$/.test(tok)) return tok;
      return tok.charAt(0).toUpperCase() + tok.slice(1).toLowerCase();
    }).join(' ');

    return /:free$/i.test(id.split('/').pop()) ? `${core} (free)` : core;
  }

  /** Models the app does not offer, whatever a provider lists. */
  function isExcludedCloudModel(model) {
    const haystack = [model?.value, model?.id, model?.name, model?.label, model?.shortLabel]
      .filter(Boolean).join(' ').toLowerCase();
    return /baidu|qianfan|cobuddy/.test(haystack);
  }

  function visibleCloudModels(models) {
    return (models || []).filter((m) => !isExcludedCloudModel(m));
  }

  /** An Ollama listing entry names its model in one of several fields. */
  function ollamaModelName(entry) {
    if (typeof entry === 'string') return entry;
    if (!entry || typeof entry !== 'object') return '';
    return entry.name || entry.model || entry.id || '';
  }

  /**
   * Roughly how capable a model is, read from its name.
   *
   * Family patterns are tried before the parameter count, because a name is
   * more reliable than a number in it: "gpt-4o-mini" contains no size at all,
   * and a size found in an unrelated part of the string would be read as one.
   * The count is the fallback for models nobody has listed.
   */
  function getModelTier(value, label) {
    const s = `${value || ''} ${label || ''}`.toLowerCase();
    const sizeMatch = s.match(/(\d+)(?:\.\d+)?\s*([bkmt])/i);
    const sizeUnit = sizeMatch?.[2]?.toLowerCase();
    const sizeNum = sizeMatch ? (sizeUnit === 't' ? parseFloat(sizeMatch[1]) * 1000 : parseFloat(sizeMatch[1])) : 0;
    // A variant name beats the family it belongs to, so this is asked first.
    //
    // It used to be asked last, after the family patterns, which meant
    // `gpt-4o-mini` matched `gpt-4o` and came back frontier — and failover
    // then treated it as an equal replacement for the full model, quietly
    // answering with something far weaker. The same held for every small
    // member of a large family.
    //
    // The reason it sat last is real and is why this cannot be a plain
    // substring test: **"gemini" contains "mini"**, so `/mini/` would class
    // every Gemini model as small. Each marker is therefore matched as a whole
    // token, bounded by a separator or the end of the name — `gpt-4o-mini`
    // matches, `gemini-2.5-pro` does not.
    if (SMALL_VARIANT.test(s)) return MODEL_TIER.small;
    if (/gpt-(?:4o|[5-9])|claude-(?:4|opus|fable|mythos)|gemini-[\d.]+-(?:pro|carbon|neon)|kimi-k(?:1\.5|2(?:\.|-)|3)|deepseek-v[34]|glm-5|llama-4-maverick|405b|253b|235b|120b/i.test(s)) return MODEL_TIER.frontier;
    if (/gpt-4|claude-3\.5|sonnet|gemini-(?:pro|helium|4-hydrogen)|mistral-large|qwen3-235|120b|70b|maverick|nemotron-ultra/i.test(s)) return MODEL_TIER.strong;
    if (/70b|llama-3\.3|qwen3-72|nemotron-70/i.test(s)) return MODEL_TIER.capable;
    if (/32b|40b|deepseek-r1-distill|qwen2\.5-32/i.test(s)) return MODEL_TIER.moderate;
    if (/8b|7b|3b/i.test(s)) return MODEL_TIER.small;
    return sizeNum >= 120 ? MODEL_TIER.frontier
      : sizeNum >= 70 ? MODEL_TIER.capable
      : sizeNum >= 32 ? MODEL_TIER.moderate
      : MODEL_TIER.small;
  }

  /** The display name for a selected model, from the catalogue if it is there. */
  function cloudModelLabel(val, catalogue) {
    if (!val) return '';
    if (isExcludedCloudModel({ value: val, label: val, shortLabel: val })) return '';
    if (!val.startsWith('cloud:')) return val;
    for (const grp of catalogue || []) {
      const m = (grp.models || []).find((x) => x.value === val);
      if (m) return m.label;
    }
    // Not in the catalogue — a model discovered from a provider's own list.
    const { provider, modelId } = parseCloudModel(val);
    return `${modelId} · ${provider}`;
  }

  /** Whether a catalogued model draws pictures rather than writing text. */
  function isImageGenModel(val, catalogue) {
    if (!val) return false;
    for (const grp of catalogue || []) {
      const m = (grp.models || []).find((x) => x.value === val);
      if (m) return !!m.imageGen;
    }
    return false;
  }

  /**
   * The line that tells a model which model it is. Without it a model
   * asked "which model are you?" answers from what it was trained on, and
   * several name a different model, or a different company, than the one
   * the person chose. `label` is the name the app shows, "Name · Provider".
   */
  function identityRule(val, label) {
    const v = String(val || '');
    if (!v) return '';
    const [name, by] = String(label || '').split(' · ');
    const said = v.startsWith('cloud:')
      ? `You are running on the model ${name || parseCloudModel(v).modelId}, served by ${by || parseCloudModel(v).provider}.`
      : `You are running on the model ${name || v}, on this computer.`;
    return `${said} Asked which model you are or who made you, say that. Never say you are a different model, or made by a different company.`;
  }

  /** The messages with that line added to the instructions, once, at their end. */
  function withIdentity(messages, val, label) {
    const rule = identityRule(val, label);
    const list = Array.isArray(messages) ? messages : [];
    if (!rule) return list;
    const at = list.findIndex((m) => m && m.role === 'system');
    if (at < 0) return [{ role: 'system', content: rule }, ...list];
    // A run that moved to another model replaces the line rather than adding a second.
    const own = String(list[at].content || "").replace(/\n\nYou are running on the model [^\n]*/g, "");
    return list.map((m, i) => (i === at ? { ...m, content: `${own}\n\n${rule}` } : m));
  }

  window.HCModelNames = {
    identityRule,
    withIdentity,
    MODEL_TIER,
    parseCloudModel,
    prettifyModelId,
    isExcludedCloudModel,
    visibleCloudModels,
    ollamaModelName,
    getModelTier,
    cloudModelLabel,
    isImageGenModel,
  };
})();
