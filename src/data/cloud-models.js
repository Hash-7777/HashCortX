// ==============================================================
// Cloud model catalogue — the fallback lists
//
// What the model picker offers before any provider has been asked.
//
// The app fetches each provider's real catalogue from its /models endpoint as
// soon as a key is present, replaces these, and asks again every few hours
// (js/cloud-catalogue.js). They are what the menu holds for the moment before
// that first answer, when the network is down, or when a provider answers with
// something unusable.
//
// It is a table, and it changes on someone else's schedule: providers add and
// retire models constantly, and every one of those edits used to mean opening
// the largest file in the app and scrolling to line 3,860.
//
// Each entry is:
//   value       "cloud:<provider>:<modelId>" — the id the send path parses
//   label       full name with provider suffix, for compare and workbench
//   shortLabel  compact name, for the dropdown
//
// Loaded before app.js in index.html.
// ==============================================================
(function () {
  'use strict';

  const CLOUD_FALLBACK = {
    // Checked against each provider's own list or model page in December 2026.
    // `npm run models` does it again, and needs no key for any of them.
    //
    // Groq — free, fast. The two Llama models that were here are for its
    // enterprise accounts only now.
    groq: [
      { value: "cloud:groq:openai/gpt-oss-120b", label: "GPT OSS 120B · Groq", shortLabel: "GPT OSS 120B" },
      { value: "cloud:groq:openai/gpt-oss-20b",  label: "GPT OSS 20B · Groq",  shortLabel: "GPT OSS 20B (fast)" },
      { value: "cloud:groq:qwen/qwen3.8-27b",    label: "Qwen3.8 27B · Groq",  shortLabel: "Qwen3.8 27B" },
    ],
    // Gemini — a free tier. Google sends requests for some older names on to these.
    gemini: [
      { value: "cloud:gemini:gemini-4-carbon",       label: "Gemini Carbon · Google",         shortLabel: "Gemini Carbon" },
      { value: "cloud:gemini:gemini-4-neon",         label: "Gemini Neon · Google",           shortLabel: "Gemini Neon" },
      { value: "cloud:gemini:gemini-helium",         label: "Gemini Helium · Google",         shortLabel: "Gemini Helium" },
      { value: "cloud:gemini:gemini-3.8-flash",      label: "Gemini 3.8 Flash · Google",      shortLabel: "Gemini 3.8 Flash" },
      { value: "cloud:gemini:gemini-3.5-flash-lite", label: "Gemini 3.5 Flash Lite · Google", shortLabel: "Gemini 3.5 Flash Lite (fast)" },
      { value: "cloud:gemini:gemini-nano-banana-3",  label: "Nano Banana 3 · Google",         shortLabel: "Nano Banana 3 ✦", imageGen: true },
    ],
    // OpenRouter — free models, checked against the live list.
    //
    // This list rots faster than anything else in the app: free models are
    // retired constantly, and several were gone each time it was checked. Left
    // out on purpose are its "latest" names, which move from model to model,
    // and any it already lists with an end date.
    openrouter: [
      { value: "cloud:openrouter:nvidia/nemotron-3-ultra-550b-a55b:free", label: "Nemotron 3 Ultra (free) · OpenRouter",       shortLabel: "Nemotron 3 Ultra (free)" },
      { value: "cloud:openrouter:nvidia/nemotron-3.5-super-vl:free",      label: "Nemotron 3.5 Super VL (free) · OpenRouter",  shortLabel: "Nemotron 3.5 Super VL (free)" },
      { value: "cloud:openrouter:nvidia/nemotron-3.5-lightning:free",     label: "Nemotron 3.5 Lightning (free) · OpenRouter", shortLabel: "Nemotron 3.5 Lightning (free)" },
      { value: "cloud:openrouter:google/gemma-4-31b-it:free",             label: "Gemma 4 31B (free) · OpenRouter",            shortLabel: "Gemma 4 31B (free)" },
      { value: "cloud:openrouter:google/gemma-4-26b-a4b-it:free",         label: "Gemma 4 26B (free) · OpenRouter",            shortLabel: "Gemma 4 26B (free)" },
      { value: "cloud:openrouter:prime-intellect/intellect-4:free",       label: "INTELLECT-4 (free) · OpenRouter",            shortLabel: "INTELLECT-4 (free)" },
    ],
    // Cerebras — what its shared service runs.
    cerebras: [
      { value: "cloud:cerebras:gpt-oss-120b", label: "GPT OSS 120B · Cerebras", shortLabel: "GPT OSS 120B" },
      { value: "cloud:cerebras:qwen-3.8-27b", label: "Qwen 3.8 27B · Cerebras", shortLabel: "Qwen 3.8 27B" },
    ],
    // SambaNova. Its servers refuse a web page, so the app asks for it; the
    // live list (public, with each model's limits) replaces these at once.
    samba: [
      { value: "cloud:samba:gpt-oss-120b",       label: "GPT-OSS 120B · SambaNova",       shortLabel: "GPT-OSS 120B" },
      { value: "cloud:samba:GLM-5.3",            label: "GLM 5.3 · SambaNova",            shortLabel: "GLM 5.3" },
      { value: "cloud:samba:MiniMax-M3.1-Flash", label: "MiniMax M3.1 Flash · SambaNova", shortLabel: "MiniMax M3.1 Flash" },
      { value: "cloud:samba:gemma-4-31B-it",     label: "Gemma 4 31B · SambaNova",        shortLabel: "Gemma 4 31B" },
    ],
    // NVIDIA. Reached through the app for the same reason; its live list
    // replaces these.
    nvidia: [
      { value: "cloud:nvidia:nvidia/nemotron-3-ultra-550b-a55b",     label: "Nemotron 3 Ultra · NVIDIA",       shortLabel: "Nemotron 3 Ultra" },
      { value: "cloud:nvidia:moonshotai/kimi-k3.1-pro",              label: "Kimi K3.1 Pro · NVIDIA",          shortLabel: "Kimi K3.1 Pro" },
      { value: "cloud:nvidia:z-ai/glm-5.3-flash",                    label: "GLM 5.3 Flash · NVIDIA",          shortLabel: "GLM 5.3 Flash" },
      { value: "cloud:nvidia:nvidia/nemotron-3.5-lightning-30b-a3b", label: "Nemotron 3.5 Lightning · NVIDIA", shortLabel: "Nemotron 3.5 Lightning (fast)" },
    ],
    // OpenAI — paid. All four answer the chat address this app uses.
    openai: [
      { value: "cloud:openai:gpt-6.3-astra", label: "GPT-6.3 Astra · OpenAI", shortLabel: "GPT-6.3 Astra" },
      { value: "cloud:openai:gpt-6.2-sol",   label: "GPT-6.2 Sol · OpenAI",   shortLabel: "GPT-6.2 Sol" },
      { value: "cloud:openai:gpt-6.1-terra", label: "GPT-6.1 Terra · OpenAI", shortLabel: "GPT-6.1 Terra" },
      { value: "cloud:openai:gpt-6-luna",    label: "GPT-6 Luna · OpenAI",    shortLabel: "GPT-6 Luna (fast)" },
    ],
    // Anthropic Claude — paid, strong reasoning. Current ids carry no date.
    anthropic: [
      { value: "cloud:anthropic:claude-opus-5-6",   label: "Claude Opus 5.6 · Anthropic",   shortLabel: "Claude Opus 5.6" },
      { value: "cloud:anthropic:claude-sonnet-5-6", label: "Claude Sonnet 5.6 · Anthropic", shortLabel: "Claude Sonnet 5.6" },
      { value: "cloud:anthropic:claude-fable-5-2",  label: "Claude Fable 5.2 · Anthropic",  shortLabel: "Claude Fable 5.2" },
      { value: "cloud:anthropic:claude-haiku-5-5",  label: "Claude Haiku 5.5 · Anthropic",  shortLabel: "Claude Haiku 5.5 (fast)" },
    ],
    // Moonshot AI (Kimi). The K2 models are closed to new accounts.
    moonshot: [
      { value: "cloud:moonshot:kimi-k3.1-pro",           label: "Kimi K3.1 Pro · Moonshot",           shortLabel: "Kimi K3.1 Pro" },
      { value: "cloud:moonshot:kimi-k3.1-pro-highspeed", label: "Kimi K3.1 Pro Highspeed · Moonshot", shortLabel: "Kimi K3.1 Pro (fast)" },
      { value: "cloud:moonshot:kimi-k3",                 label: "Kimi K3 · Moonshot",                 shortLabel: "Kimi K3" },
      { value: "cloud:moonshot:kimi-k3.2-flash",         label: "Kimi K3.2 Flash · Moonshot",         shortLabel: "Kimi K3.2 Flash" },
    ],
    // DeepSeek — strong reasoning, cheap. "deepseek-flash" is always its newest Flash.
    deepseek: [
      { value: "cloud:deepseek:deepseek-flash",  label: "DeepSeek Flash · DeepSeek",  shortLabel: "DeepSeek Flash" },
      { value: "cloud:deepseek:deepseek-v4-pro", label: "DeepSeek V4 Pro · DeepSeek", shortLabel: "DeepSeek V4 Pro" },
    ],
    // Mistral AI — European provider. Codestral and Medium are being retired.
    mistral: [
      { value: "cloud:mistral:mistral-large-latest", label: "Mistral Large · Mistral",   shortLabel: "Mistral Large" },
      { value: "cloud:mistral:mistral-5-flash",      label: "Mistral 5 Flash · Mistral", shortLabel: "Mistral 5 Flash" },
    ],

    // ── Nine providers with no list written here, on purpose ──────────────
    //
    // Every one of them answers with its own catalogue the moment there is a
    // key to ask with, and the app asks on its own from then on — at launch,
    // on a timer, and whenever the window comes back to the front
    // (js/model-refresh.js). A list typed in here would only be a guess at
    // what they offered on the day it was typed, and this file exists as a
    // record of how quickly such a guess goes wrong: most of the OpenRouter
    // models above were already dead each time they were checked.
    //
    // So these carry nothing. A provider appears in the menu when its own
    // list arrives, a second or so after a key is saved, and what it shows is
    // what that provider actually serves that day. Nobody has to maintain it,
    // and nobody is ever offered a model that stopped existing in July.
    xai: [],
    together: [],
    fireworks: [],
    zai: [],
    qwen: [],
    huggingface: [],
    deepinfra: [],
    novita: [],
    venice: [],
    aimlapi: [],
    cloudflare: [],
  };

  window.HCCloudModels = { CLOUD_FALLBACK };
})();
