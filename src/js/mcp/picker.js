// ============================================================
// mcp/picker.js — a connected system's requests and resources, from the box
//
// A connected system can offer ready-made requests ("monthly close checklist")
// and things to read ("Q4 sales summary"). In the message box, / at the start
// lists the ready-made requests and @ lists the things to read, from every
// connected system the chosen model may be shown; typing narrows the list,
// the arrow keys move in it, Enter or Tab picks, Escape closes it.
//
//   · A ready-made request is fetched filled with what it needs — asked for
//     in the list itself — and put in the box as text, to read and change
//     before it is sent. Nothing is sent by picking it.
//   · A thing to read is read and attached to the message, like a file.
//
// Nothing is listed, and / and @ are plain characters, when no connected
// system offers anything. The lists are fetched when first wanted and kept
// for a minute. What a system writes is shown as text, never as markup.
//
// The systems and their rules are js/mcp/connections.js (HCMcp.shared,
// promptText, resourceText). Published as window.HCMcpPicker. Checked by
// scripts/checks/mcp-picker.mjs.
// ============================================================

(function () {
  "use strict";

  const SHOWN = 8;

  /** The / or @ the caret is in, and what follows it; null when there is none. */
  function tokenAt(text, caret) {
    const before = String(text || "").slice(0, caret);
    const slash = before.match(/(?:^|\n)\/([^\s/@]{0,60})$/);
    if (slash) return { kind: "prompt", query: slash[1], start: caret - slash[1].length - 1 };
    const at = before.match(/(?:^|\s)@([^\s/@]{0,60})$/);
    if (at) return { kind: "resource", query: at[1], start: caret - at[1].length - 1 };
    return null;
  }

  /** The items of a kind that match what was typed: start of the name first, then anywhere. */
  function matches(items, kind, query) {
    const q = String(query || "").toLowerCase();
    const mine = (items || []).filter((i) => i.kind === kind);
    if (!q) return mine.slice(0, SHOWN);
    const name = (i) => String(i.label || "").toLowerCase();
    const starts = mine.filter((i) => name(i).startsWith(q));
    const has = mine.filter((i) => !starts.includes(i) && (name(i).includes(q) || String(i.sub || "").toLowerCase().includes(q)));
    return starts.concat(has).slice(0, SHOWN);
  }

  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  /**
   * Make a message box offer a system's requests and resources. `source`:
   * { model(), items(model) → Promise<item[]>, promptText(item, args) →
   * Promise<text>, attach(item) → Promise<note> }. An item is { kind, label,
   * sub, system, args?: [{ name, description, required }] }.
   */
  function attach(box, source) {
    if (!box || box.dataset.mcpPicker) return null;
    box.dataset.mcpPicker = "1";
    let items = null, loadedAt = 0, loading = null;
    let menu = null, shown = [], at = 0, token = null, busy = false;

    const load = () => {
      if (items && Date.now() - loadedAt < 60000) return Promise.resolve(items);
      if (!loading) loading = Promise.resolve(source.items(source.model())).then((got) => { items = Array.isArray(got) ? got : []; loadedAt = Date.now(); loading = null; return items; }, () => { loading = null; items = []; return items; });
      return loading;
    };
    const close = () => { if (menu) menu.remove(); menu = null; shown = []; token = null; box.removeAttribute("aria-activedescendant"); };
    const place = () => {
      const r = box.getBoundingClientRect();
      menu.style.left = `${Math.round(r.left)}px`;
      menu.style.bottom = `${Math.round(window.innerHeight - r.top + 8)}px`;
      menu.style.width = `${Math.round(Math.min(620, r.width))}px`;
    };
    const draw = () => {
      if (!menu) { menu = el("div", "mcp-pick"); menu.setAttribute("role", "listbox"); menu.id = `mcp-pick-${Math.random().toString(36).slice(2, 8)}`; document.body.append(menu); }
      menu.textContent = "";
      menu.append(el("div", "mcp-pick-head", token.kind === "prompt" ? "Ready-made requests · from connected systems" : "To read · from connected systems"));
      if (!shown.length) menu.append(el("div", "mcp-pick-empty", `Nothing ${token.kind === "prompt" ? "offered" : "shared"} matches "${token.query}".`));
      shown.forEach((item, i) => {
        const row = el("div", `mcp-pick-row${i === at ? " on" : ""}`);
        row.id = `${menu.id}-${i}`;
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", String(i === at));
        row.append(el("span", "mcp-pick-name", `${token.kind === "prompt" ? "/" : "@"}${item.label}`), el("span", "mcp-pick-sub", [item.sub, item.system].filter(Boolean).join(" · ")));
        if (item.args && item.args.length) row.append(el("span", "mcp-pick-needs", `needs: ${item.args.map((a) => a.name).join(", ")}`));
        row.addEventListener("mousedown", (e) => { e.preventDefault(); at = i; pick(); });
        menu.append(row);
      });
      box.setAttribute("aria-activedescendant", shown.length ? `${menu.id}-${at}` : "");
      place();
    };
    const say = (text) => { if (!menu) return; menu.textContent = ""; menu.append(el("div", "mcp-pick-empty", text)); place(); };

    function replaceToken(text) {
      const v = box.value, end = box.selectionStart;
      box.value = v.slice(0, token.start) + text + v.slice(end);
      const caret = token.start + text.length;
      box.setSelectionRange(caret, caret);
      box.dispatchEvent(new Event("input", { bubbles: true }));
    }

    /** A request that needs something first asks for it in the list itself. */
    function askArgs(item) {
      return new Promise((resolve) => {
        menu.textContent = "";
        menu.append(el("div", "mcp-pick-head", `${item.label} · ${item.system} needs:`));
        const inputs = item.args.map((a) => { const l = el("label", "mcp-pick-arg"); l.append(el("span", "", `${a.name}${a.required ? " *" : ""}`)); const i = el("input", "mcp-ask-input"); i.placeholder = String(a.description || "").slice(0, 80); l.append(i); menu.append(l); return { a, i }; });
        const go = el("button", "mcp-ask-btn mcp-ask-btn--main", "Use");
        go.type = "button";
        const note = el("div", "mcp-pick-empty");
        const submit = () => {
          const missing = inputs.find(({ a, i }) => a.required && !i.value.trim());
          if (missing) { note.textContent = `"${missing.a.name}" is needed.`; return; }
          resolve(Object.fromEntries(inputs.filter(({ i }) => i.value.trim()).map(({ a, i }) => [a.name, i.value.trim()])));
        };
        go.addEventListener("click", submit);
        inputs.forEach(({ i }) => i.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); submit(); } if (e.key === "Escape") { resolve(null); } }));
        menu.append(note, go);
        place();
        inputs[0] && inputs[0].i.focus();
      });
    }

    async function pick() {
      const item = shown[at];
      if (!item || busy) return;
      busy = true;
      const mine = token;
      try {
        if (item.kind === "prompt") {
          const args = item.args && item.args.length ? await askArgs(item) : {};
          if (args === null) { box.focus(); close(); return; }
          say(`Fetching ${item.label}…`);
          const text = await source.promptText(item, args);
          token = mine; replaceToken(text); close(); box.focus();
        } else {
          say(`Reading ${item.label}…`);
          const note = await source.attach(item);
          token = mine; replaceToken(""); close(); box.focus();
          if (note && source.notify) source.notify(note);
        }
      } catch (e) {
        say(String((e && e.message) || e).slice(0, 300));
        setTimeout(close, 4000);
      } finally { busy = false; }
    }

    box.addEventListener("input", async () => {
      if (busy) return;
      const t = tokenAt(box.value, box.selectionStart);
      if (!t) { close(); return; }
      const got = await load();
      if (!got.length) { close(); return; }   // nothing offered: / and @ are just characters
      const now = tokenAt(box.value, box.selectionStart);
      if (!now) { close(); return; }
      token = now;
      shown = matches(got, token.kind, token.query);
      if (!shown.length && !got.some((i) => i.kind === token.kind)) { close(); return; }
      at = Math.min(at, Math.max(0, shown.length - 1));
      draw();
    });
    // Ahead of the box's own keys, so Enter picks rather than sends while the list is open.
    box.addEventListener("keydown", (e) => {
      if (!menu || !token || !shown.length || e.isComposing) { if (menu && e.key === "Escape") { e.preventDefault(); close(); } return; }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); at = (at + (e.key === "ArrowDown" ? 1 : shown.length - 1)) % shown.length; draw(); }
      else if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); e.stopImmediatePropagation(); pick(); }
      else if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); close(); }
    }, true);
    box.addEventListener("blur", () => setTimeout(() => { if (!busy && menu && !menu.contains(document.activeElement)) close(); }, 150));
    return { close, refresh: () => { items = null; } };
  }

  window.HCMcpPicker = { SHOWN, tokenAt, matches, attach };
})();
