// ==============================================================
// platform/index.js — Runtime environment detection
//
// Use this anywhere you need to branch between Tauri (desktop)
// and a plain browser (dev/test). Never import Tauri APIs directly
// in core/ code — always go through platform/*.
// ==============================================================

window.HC = window.HC || {};

HC.isTauri = !!(window.__TAURI__ || window.__TAURI_INTERNALS__);
HC.isWeb   = !HC.isTauri;

HC.invoke  = HC.isTauri
  ? (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args)
  : () => Promise.reject(new Error("Tauri not available in browser mode"));

// Token-usage log — record one measured record per model response to
// ~/.hashcortx/usage.jsonl so HashMeterAi can report HashCortx usage
// accurately. Best-effort and metadata-only (never message content); a
// logging failure must never disturb a chat.
HC.usageLog = {
  append: (record) =>
    HC.isTauri
      ? HC.invoke("usage_log_append", { record }).catch(() => {})
      : Promise.resolve(),
};

// Saved 3D projects — the models a person has made, kept in a file at
// ~/.hashcortx/forge/projects.json rather than in the renderer's localStorage,
// which has a quota a plan can exhaust and is cleared with website data.
//
// The bridge lives here, and not in the mode, for the reason every mode's
// native access lives here: a mode is driven by a language model's output, and
// the rule is that it reaches the machine only through a named door somebody
// wrote on purpose. This door takes no path and no options — one string in,
// one string out, a fixed destination chosen in Rust — so there is nothing in
// it to aim somewhere else.
//
// Unlike the two bridges below it, a failure here is NOT swallowed. A save
// that quietly fails is the defect this replaced: the app said the project was
// kept and it was not.
HC.forgeProjects = {
  read: () => (HC.isTauri ? HC.invoke("forge_projects_read") : Promise.resolve("")),
  write: (content) =>
    HC.isTauri
      ? HC.invoke("forge_projects_write", { content })
      : Promise.reject(new Error("Saving to a file needs the desktop app")),
};

// A site the Agent Swarm built, opened in the system's browser. The desktop
// app writes it to one fixed file and opens that (src-tauri/src/commands/
// swarm_site.rs); the caller names no path. In a plain browser it opens in a
// new tab instead.
HC.swarmSite = {
  open: (html) => {
    if (HC.isTauri) return HC.invoke("swarm_site_open", { html });
    const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    window.open(url, "_blank", "noopener");
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return Promise.resolve();
  },
};

// The ERP's daily backup files (src-tauri/src/commands/erp_backup.rs): a
// system id, a day and the backup's text go in; the folder is a fixed one
// chosen in Rust, and the id and the day are checked there to be only that,
// so nothing here can aim the write. Only in the desktop app — in a browser
// there is no such folder and this is null.
HC.erpBackups = HC.isTauri
  ? {
      write: (system, day, content) => HC.invoke("erp_backup_write", { system, day, content }),
      reveal: () => HC.invoke("erp_backups_reveal"),
    }
  : null;

// A receipt from the ERP's till (src/js/systems/receipt.js), printed. The
// desktop app writes it to one fixed file and opens it in the system browser,
// whose print dialog knows the printers (src-tauri/src/commands/receipt.rs);
// the caller names no path. In a browser it is printed from a hidden frame.
HC.receipts = {
  print: (html) => {
    if (HC.isTauri) return HC.invoke("receipt_open", { html });
    const frame = document.createElement("iframe");
    frame.setAttribute("aria-hidden", "true");
    frame.style.cssText = "position:fixed;width:0;height:0;border:0;right:0;bottom:0";
    frame.srcdoc = String(html).replace(/<script[\s\S]*?<\/script>/gi, "");
    frame.onload = () => { try { frame.contentWindow.print(); } finally { setTimeout(() => frame.remove(), 60_000); } };
    document.body.appendChild(frame);
    return Promise.resolve();
  },
};

// Links open in the system browser. The window shows the app and nothing
// else — src-tauri/src/security/navigation.rs refuses any navigation away from
// it — and a link that asked for a new window used to do nothing at all.
//
// Only a person's click opens one, only web and mail addresses, and nothing
// on the app's own origin; a click some other handler already dealt with is
// left to it.
HC.externalLink = (href, base) => {
  let url;
  try { url = new URL(String(href || ""), base); } catch { return null; }
  if (!/^(https?|mailto):$/.test(url.protocol)) return null;
  if ((url.protocol === "http:" || url.protocol === "https:") && url.origin === new URL(base).origin) return null;
  return url.href;
};
// A page address opened in the system browser for something that is not a
// link, such as a numbered source in a chat reply (js/chat/view.js): the same
// check as a link's, and in a plain browser a new tab.
HC.openExternal = (href) => {
  const url = HC.externalLink(href, location.href);
  if (!url) return false;
  if (HC.isTauri) HC.invoke("plugin:opener|open_url", { url }).catch(() => {});
  else window.open(url, "_blank", "noopener");
  return true;
};
if (HC.isTauri) {
  // A click, or the middle button, which in a browser opens a link in a new
  // tab and in the window did nothing.
  const openLink = (e) => {
    if (e.defaultPrevented || !e.isTrusted) return;
    const a = e.target && e.target.closest ? e.target.closest("a[href]") : null;
    const url = a && HC.externalLink(a.getAttribute("href"), location.href);
    if (!url) return;
    e.preventDefault();
    HC.invoke("plugin:opener|open_url", { url }).catch(() => {});
  };
  document.addEventListener("click", (e) => { if (e.button === 0) openLink(e); });
  document.addEventListener("auxclick", (e) => { if (e.button === 1) openLink(e); });
}

// HashNotch ping — light up the notch "HashCortX finished" when a run
// completes, through the local feed HashNotch reads.
// Best-effort and metadata-only — the title and nothing else,
// never message content. No-op in the browser or if HashNotch isn't there.
HC.notch = {
  finished: () => {
    if (!HC.isTauri) return Promise.resolve();
    // A notice, not a countdown: this has already happened, so the notch shows
    // it briefly and drops it rather than ticking a timer down beside the word
    // "finished". endsAt rides along only so the entry expires from the shared
    // file on its own.
    const seconds = 3;
    const record = {
      id: "hashcortx",
      icon: "checkmark.circle.fill",
      title: "HashCortX finished",
      dismissAfter: seconds,
      endsAt: new Date(Date.now() + seconds * 1000)
        .toISOString()
        .replace(/\.\d+Z$/, "Z"),
    };
    // No subtitle. The notice used to carry the model that answered, which is
    // read at a glance and after the work is already over: nothing to act on,
    // and it crowds out the one word being looked for. It is also a detail
    // about the user's work leaving this app for a file any process can read,
    // for no benefit. The title is the whole message.
    return HC.invoke("notch_activity_post", { record }).catch(() => {});
  },
};
