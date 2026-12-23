// ============================================================
// mcp/ask-card.js — a connected system asking the person something
//
// A connected system can stop part-way through a request and ask: a short
// form to fill ("which year?"), or a page of its own to open (to sign in, or
// to agree to something). The app shows it as a card in the conversation
// where the work is going on — Chats, the ERP's agent, HashGentic — or, where
// there is no conversation on screen, over the app.
//
// What the card holds to:
//   · it says which system asks, and only that system's words fill it, as
//     text, never as markup;
//   · a form has only the kinds of field the protocol allows — words,
//     numbers, yes or no, a choice from a list, several choices — each with
//     the limits the system set, and what is required is required;
//   · a form that asks for a password, a key, a token or a card number is
//     never shown: the protocol forbids it, and the person is told why;
//   · a page is shown by its whole address and its site, a site written in
//     look-alike letters is said to be one, and it opens only when the person
//     presses Open, in their own browser;
//   · the person can send, decline, or cancel the whole task, and nothing is
//     sent until they press one.
//
// ask(question) resolves to the protocol's answer: { action: "accept",
// content } for a form, { action: "accept" } for a page opened, or
// { action: "decline" } / { action: "cancel" }.
//
// Published as window.HCMcpAskCard. Checked by scripts/checks/mcp-ask-card.mjs.
// ============================================================

(function () {
  "use strict";

  /** Words a field is named with when it asks for something that must never go in a form. */
  const SECRET = /\b(?:pass ?words?|passwd|pwd|passcodes?|passphrases?|pins?|keys?|secrets?|tokens?|credentials?|card ?numbers?|cvv|cvc|(?:security|verification|one ?time|2fa|mfa) ?(?:pass)?(?:codes?|words?)|otp|iban|routing)\b|password|accesstoken|apikey/i;
  /** A field's name as words: "api_key" and "apiKey" are both "api key". */
  const wordsOf = (name) => String(name).replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_\-.:/]+/g, " ");
  const MAX_FIELDS = 20;

  /** Where the conversation is, for the mode on screen; null when there is none. */
  function hostOf(doc = document) {
    const body = doc.body;
    const visible = (el) => !!(el && el.offsetParent !== null);
    const pick = body.classList.contains("system-maker-mode") ? "#sysAgentLog"
      : body.classList.contains("coder-mode") ? "#cdrMessages"
      : "#messages";
    const el = doc.querySelector(pick);
    return visible(el) ? el : null;
  }

  /** The fields a requested form has, each checked; or why the form is not shown. */
  function fieldsOf(schema) {
    const props = schema && schema.type === "object" && schema.properties && typeof schema.properties === "object" ? schema.properties : null;
    if (!props) return { problem: "The system asked with a form the app could not read." };
    const required = new Set(Array.isArray(schema.required) ? schema.required.map(String) : []);
    const fields = [];
    for (const [key, p] of Object.entries(props).slice(0, MAX_FIELDS)) {
      if (!p || typeof p !== "object") continue;
      const label = String(p.title || key).slice(0, 120);
      if (SECRET.test(wordsOf(`${key} ${label} ${p.description || ""}`))) return { problem: `The system asked for "${label}" in a form. A password, key, token or card number is never typed into a form; it is asked for on the system's own page.` };
      const options = Array.isArray(p.enum) ? p.enum.map((v) => ({ value: v, title: String(v) }))
        : Array.isArray(p.oneOf) ? p.oneOf.filter((o) => o && "const" in o).map((o) => ({ value: o.const, title: String(o.title || o.const) }))
        : null;
      const many = p.type === "array" && p.items && (Array.isArray(p.items.enum) || Array.isArray(p.items.anyOf));
      const manyOptions = many ? (Array.isArray(p.items.enum) ? p.items.enum.map((v) => ({ value: v, title: String(v) })) : p.items.anyOf.filter((o) => o && "const" in o).map((o) => ({ value: o.const, title: String(o.title || o.const) }))) : null;
      const kind = manyOptions ? "many" : options ? "choice" : p.type === "boolean" ? "boolean" : (p.type === "number" || p.type === "integer") ? p.type : p.type === "string" ? "string" : null;
      if (!kind) return { problem: `The system asked for "${label}" in a shape the protocol does not allow in a form.` };
      fields.push({ key, label, description: String(p.description || "").slice(0, 300), kind, required: required.has(key), options: manyOptions || options, format: p.format, minLength: p.minLength, maxLength: p.maxLength, minimum: p.minimum, maximum: p.maximum, minItems: p.minItems, maxItems: p.maxItems, default: p.default });
    }
    return { fields };
  }

  /** What was filled in, held to each field's rules: { content } or { problem }. */
  function contentOf(fields, raw) {
    const content = {};
    for (const f of fields) {
      const v = raw[f.key];
      const empty = v === undefined || v === "" || (Array.isArray(v) && !v.length);
      if (empty) { if (f.required) return { problem: `"${f.label}" is needed.` }; continue; }
      if (f.kind === "string") {
        const s = String(v);
        if (f.minLength != null && s.length < f.minLength) return { problem: `"${f.label}" needs at least ${f.minLength} characters.` };
        if (f.maxLength != null && s.length > f.maxLength) return { problem: `"${f.label}" takes at most ${f.maxLength} characters.` };
        if (f.format === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) return { problem: `"${f.label}" needs an email address.` };
        content[f.key] = s;
      } else if (f.kind === "number" || f.kind === "integer") {
        const n = Number(v);
        if (!Number.isFinite(n) || (f.kind === "integer" && !Number.isInteger(n))) return { problem: `"${f.label}" needs ${f.kind === "integer" ? "a whole number" : "a number"}.` };
        if (f.minimum != null && n < f.minimum) return { problem: `"${f.label}" is at least ${f.minimum}.` };
        if (f.maximum != null && n > f.maximum) return { problem: `"${f.label}" is at most ${f.maximum}.` };
        content[f.key] = n;
      } else if (f.kind === "boolean") {
        content[f.key] = !!v;
      } else if (f.kind === "choice") {
        const hit = f.options.find((o) => String(o.value) === String(v));
        if (!hit) return { problem: `"${f.label}" needs one of its choices.` };
        content[f.key] = hit.value;
      } else if (f.kind === "many") {
        const hits = f.options.filter((o) => (v || []).map(String).includes(String(o.value))).map((o) => o.value);
        if (f.minItems != null && hits.length < f.minItems) return { problem: `"${f.label}" needs at least ${f.minItems}.` };
        if (f.maxItems != null && hits.length > f.maxItems) return { problem: `"${f.label}" takes at most ${f.maxItems}.` };
        content[f.key] = hits;
      }
    }
    return { content };
  }

  /** A page's address, read: its site, whether it is https, and whether its site is written in look-alike letters. */
  function pageOf(url) {
    try {
      const u = new URL(String(url));
      if (!/^https?:$/.test(u.protocol)) return { problem: "The system asked to open an address that is not a web page." };
      return { href: u.href, site: u.hostname, secure: u.protocol === "https:", lookalike: u.hostname.split(".").some((p) => p.startsWith("xn--")) };
    } catch { return { problem: "The system asked to open an address that could not be read." }; }
  }

  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  function controlOf(f) {
    const id = `mcpq-${Math.random().toString(36).slice(2, 9)}`;
    const wrap = el("label", "mcp-ask-field");
    wrap.htmlFor = id;
    wrap.append(el("span", "mcp-ask-label", `${f.label}${f.required ? " *" : ""}`));
    let input;
    if (f.kind === "choice") {
      input = el("select", "mcp-ask-input");
      if (!f.required) input.append(new Option("—", ""));
      for (const o of f.options) input.append(new Option(o.title, String(o.value), false, String(o.value) === String(f.default)));
    } else if (f.kind === "boolean") {
      input = el("input", "mcp-ask-check"); input.type = "checkbox"; input.checked = f.default === true;
      wrap.classList.add("mcp-ask-field--check");
    } else if (f.kind === "many") {
      input = el("div", "mcp-ask-many");
      for (const o of f.options) { const l = el("label", "mcp-ask-option"); const c = el("input"); c.type = "checkbox"; c.value = String(o.value); c.checked = Array.isArray(f.default) && f.default.map(String).includes(String(o.value)); l.append(c, document.createTextNode(` ${o.title}`)); input.append(l); }
    } else {
      input = el("input", "mcp-ask-input");
      input.type = f.kind === "string" ? ({ email: "email", uri: "url", date: "date", "date-time": "datetime-local" }[f.format] || "text") : "number";
      if (f.kind === "integer") input.step = "1";
      if (f.default != null) input.value = String(f.default);
      if (f.maxLength) input.maxLength = f.maxLength;
    }
    input.id = id;
    wrap.append(input);
    if (f.description) wrap.append(el("span", "mcp-ask-hint", f.description));
    const read = () => (f.kind === "boolean" ? input.checked : f.kind === "many" ? [...input.querySelectorAll("input:checked")].map((c) => c.value) : input.value);
    return { node: wrap, read, focus: () => (input.focus ? input.focus() : null) };
  }

  /**
   * Show a system's question and resolve to the protocol's answer. q:
   * { system, mode: "form" | "url", message, schema, url }. `deps` lets a
   * check give it a document and an opener.
   */
  function ask(q, deps = {}) {
    const doc = deps.document || document;
    const open = deps.open || ((href) => (window.HC && window.HC.openExternal ? window.HC.openExternal(href) : window.open(href, "_blank", "noopener")));
    return new Promise((resolve) => {
      const host = deps.host !== undefined ? deps.host : hostOf(doc);
      const card = el("section", "mcp-ask");
      card.setAttribute("role", "group");
      card.setAttribute("aria-label", `${q.system || "A connected system"} asks`);
      const head = el("div", "mcp-ask-head");
      head.append(el("span", "mcp-ask-who", `${q.system || "A connected system"} · connected system`), el("span", "mcp-ask-when", "asks part-way through its task"));
      card.append(head, el("div", "mcp-ask-message", String(q.message || "").slice(0, 600) || "The system asks:"));
      const note = el("div", "mcp-ask-note");
      note.setAttribute("role", "status");
      const buttons = el("div", "mcp-ask-buttons");
      const button = (text, cls, fn) => { const b = el("button", `mcp-ask-btn ${cls || ""}`, text); b.type = "button"; b.addEventListener("click", fn); buttons.append(b); return b; };
      let overlay = null;
      const done = (answer) => { card.classList.add("mcp-ask--done"); card.querySelectorAll("button, input, select").forEach((x) => { x.disabled = true; }); note.textContent = answer.action === "accept" ? "Sent." : answer.action === "decline" ? "Declined." : "The task was cancelled."; if (overlay) overlay.remove(); resolve(answer); };

      let fields = [];
      let first = null;
      if (q.mode === "url") {
        const page = pageOf(q.url);
        if (page.problem) { card.append(el("div", "mcp-ask-problem", page.problem)); button("Close", "", () => done({ action: "decline" })); }
        else {
          const where = el("div", "mcp-ask-page");
          where.append(el("span", "mcp-ask-label", "It asks you to open this page:"), el("code", "mcp-ask-url", page.href), el("span", "mcp-ask-site", `Site: ${page.site}${page.secure ? "" : " · not a secure address"}`));
          if (page.lookalike) where.append(el("span", "mcp-ask-problem", "This site's name is written in letters that can look like other letters. Check it is the site you expect."));
          card.append(where);
          first = button("Open in my browser", "mcp-ask-btn--main", () => { open(page.href); done({ action: "accept" }); });
          button("Decline", "", () => done({ action: "decline" }));
          button("Cancel the task", "", () => done({ action: "cancel" }));
        }
      } else {
        const read = fieldsOf(q.schema);
        if (read.problem) { card.append(el("div", "mcp-ask-problem", read.problem)); button("Close", "", () => done({ action: "decline" })); }
        else {
          const form = el("div", "mcp-ask-form");
          const controls = read.fields.map((f) => ({ f, c: controlOf(f) }));
          for (const { c } of controls) form.append(c.node);
          fields = controls;
          card.append(form, el("div", "mcp-ask-hint", `Only what you fill in here is sent to ${q.system || "the system"}.`));
          first = button("Send answer", "mcp-ask-btn--main", () => {
            const raw = Object.fromEntries(fields.map(({ f, c }) => [f.key, c.read()]));
            const got = contentOf(fields.map(({ f }) => f), raw);
            if (got.problem) { note.textContent = got.problem; return; }
            done({ action: "accept", content: got.content });
          });
          button("Decline", "", () => done({ action: "decline" }));
          button("Cancel the task", "", () => done({ action: "cancel" }));
        }
      }
      card.append(note, buttons);
      if (host) { host.append(card); card.scrollIntoView && card.scrollIntoView({ block: "nearest" }); }
      else { overlay = el("div", "mcp-ask-overlay"); overlay.append(card); doc.body.append(overlay); }
      (fields[0] ? fields[0].c : first)?.focus?.();
    });
  }

  window.HCMcpAskCard = { SECRET, hostOf, fieldsOf, contentOf, pageOf, ask };
})();
