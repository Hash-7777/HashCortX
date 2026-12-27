// ==============================================================
// Shell loader
//
// index.html used to carry two lists by hand: the overlay markup — settings,
// the agent editor, the memory map, templates, preview, the alert dialog —
// and thirty script tags in a precise order. 516 lines of markup for panels
// that are hidden until you open them, parsed on every launch.
//
// The markup now lives beside the code that owns it, and this file puts both
// back in the right order.
//
// WHY THE SCRIPT TAGS HAD TO MOVE TOO. An overlay is not a mode. A mode
// registers itself and is looked up when its tab is clicked, so its panel can
// arrive whenever. The overlays are read at load: app.js resolves 49 ids from
// inside them at module scope, before anyone has clicked anything. Making
// those 49 lookups lazy would be a far larger change to app.js than this. So
// the panels go in first, and the scripts follow — which they cannot do while
// they are static tags in the document.
//
// WHY THAT IS SAFE HERE.
//
//   · #mainApp carries visibility:hidden until main.js reveals it, so nothing
//     can flash while this runs. The app is invisible until the last script
//     in the list has executed.
//   · script.async = false makes dynamically added scripts run in the order
//     they were added, exactly as document order did.
//   · The mode files have already loaded this way since they moved into
//     src/modes/, including the three that check document.readyState — all of
//     them handle having missed DOMContentLoaded, because they already do.
//   · Vendor libraries stay as ordinary tags in <head>. They do not touch the
//     overlays, and keeping them static means the parser can still fetch them
//     while this runs.
//
// If a panel fails to arrive, the scripts are NOT loaded. A half-built shell
// is worse than an obvious failure: app.js would resolve those 49 lookups to
// null, raise nothing, and the app would open with most of it quietly inert.
// ==============================================================
(function () {
  'use strict';

  /**
   * Hidden panels, and the element each is inserted into.
   *
   * The shared dialogs (confirm, alert, prompt, preview) go on the page itself,
   * not inside #mainApp: #mainApp is fixed, so everything in it is layered as
   * one, beneath the Coder panel, which sits on the page above it. Any mode
   * must be able to ask a question on top of itself.
   */
  const PANELS = [
    { file: '/core/settings/panel.html',   host: '#mainApp' },
    { file: '/core/memory/map-panel.html', host: '#mainApp' },
    { file: '/core/agents/panel.html',     host: '#mainApp' },
    { file: '/core/overlays/panel.html',   host: 'body' },
  ];

  /**
   * Every script, in the order it must run. This is the same order index.html
   * listed, and the order is the contract: the platform layer defines
   * HC.invoke, the libraries publish their window.HC* objects, the split-out
   * core modules publish theirs, app.js reads all of them, the mode loader
   * needs app.js's registry, and main.js reveals the window at the end.
   */
  const SCRIPTS = [
    // Every save of conversations and keys goes through it, so it comes first.
    '/js/save-watch.js',
    // Conversations, kept in IndexedDB; waited for before the app runs (below).
    '/js/chat/store.js',
    '/platform/index.js',
    '/platform/tauri/keychain.js',
    '/platform/tauri/guard.js',
    '/platform/tauri/undo.js',
    '/platform/tauri/save.js',
    '/platform/tauri/outside.js',
    '/platform/tauri/hashgentic.js',
    '/platform/tauri/provider-bridge.js',
    '/platform/tauri/browser.js',

    '/js/power.js',
    '/js/retired-storage.js',
    '/js/diff.js',
    '/js/fences.js',
    '/js/follow.js',
    '/js/queue.js',
    '/js/drop.js',
    '/js/wheel.js',
    '/js/text-safety.js',
    '/js/secret-shapes.js',
    '/js/prompt-privacy.js',
    '/js/code/ansi.js',
    '/js/code/paths.js',
    '/js/code/patch.js',
    '/js/code/line-endings.js',
    '/js/code/verify.js',
    '/js/code/repo.js',
    '/js/code/git.js',
    '/js/code/context.js',
    '/js/code/notes-seen.js',
    '/js/code/digest.js',
    '/js/code/pipe.js',
    '/js/code/by-code.js',
    '/js/code/browser.js',
    '/js/code/film-memory.js',
    '/js/code/film.js',
    '/js/code/tv.js',
    '/data/skills.js',
    '/js/skill-files.js',
    '/js/code/skills.js',
    '/js/code/office.js',
    '/js/code/search.js',
    '/js/code/find.js',
    '/js/code/seen.js',
    '/js/code/plan.js',
    '/js/code/balance.js',
    '/js/code/review.js',
    '/js/code/lessons.js',
    '/js/code/codemap.js',
    '/js/code/uses.js',
    '/js/code/site.js',
    '/js/code/facts.js',
    '/js/code/asks.js',
    '/js/code/added.js',
    '/js/code/keep.js',
    '/js/run-view.js',
    '/js/run-signal.js',
    '/js/code/steps.js',
    '/js/code/store.js',
    '/js/code/private-places.js',
    '/js/code/preview.js',
    '/js/code/rewind.js',
    '/js/code/host-tools.js',
    '/js/code/translate.js',
    '/js/code/talk.js',
    '/js/code/permissions.js',
    '/js/code/plan-only.js',
    '/js/code/command-changes.js',
    '/js/code/worked.js',
    '/js/code/delegate.js',
    '/js/code/retry.js',
    '/js/code/outward.js',
    '/js/code/permission-bar.js',
    '/js/code/attach.js',
    '/js/code/live.js',
    '/js/code/merge.js',
    '/js/code/wiring.js',
    '/js/code/light.js',
    '/js/code/lookup.js',
    '/js/code/calls.js',
    '/js/code/diffs.js',
    '/js/code/router.js',
    '/js/code/export.js',
    '/js/code/debug-export.js',
    '/js/export-format.js',
    '/js/rag-search.js',
    '/js/rag-store.js',
    '/js/url-safety.js',
    '/js/page-text.js',
    '/js/page-facts.js',
    '/js/pdf-text.js',
    '/js/providers.js',
    '/js/picture-make.js',
    '/js/request-cap.js',
    '/js/stream/sse.js',
    '/js/stream/first-sign.js',
    '/js/chat/context.js',
    '/js/chat/title.js',
    '/js/chat/papers.js',
    '/js/chat/notice.js',
    '/js/chat/versions.js',
    '/js/chat/failover.js',
    '/js/chat/web-search.js',
    '/js/chat/drawn.js',
    '/js/chat/ran-code.js',
    '/js/chat/thought.js',
    '/js/chat/live-text.js',
    '/js/chat/exact.js',
    '/js/chat/clock.js',
    '/js/chat/sources.js',
    '/js/chat/intent.js',
    '/js/chat/decide.js',
    '/js/chat/diagrams.js',
    '/js/chat/finish.js',
    '/js/chat/agent-run.js',
    '/js/chat/view-model.js',
    '/js/chat/view.js',
    '/js/model-speed.js',
    '/js/model-routes.js',
    '/js/markdown-safe.js',
    '/js/trace-copy.js',
    '/js/trace-live.js',
    '/js/trace-time.js',
    '/js/local-context.js',
    '/js/local-keep.js',
    '/js/local-place.js',
    '/js/local-speed.js',
    '/js/local-fit.js',
    '/js/model-now.js',
    '/js/local-client.js',
    '/js/local-apps.js',
    '/js/tool-text.js',
    '/js/model-profile.js',
    '/js/agent-shape.js',
    '/js/model-names.js',
    '/js/cloud-model-memory.js',
    '/js/model-limits.js',
    '/js/chat/trim.js',
    '/js/cloud-catalogue.js',
    '/js/key-test.js',
    '/js/model-refresh.js',
    '/js/cloud-model-fetch.js',
    '/js/memory.js',
    '/js/vector-map.js',
    '/js/forge/expr.js',
    '/js/finance/amounts.js',
    '/js/finance/charts.js',
    '/js/finance/figures.js',
    '/js/finance/prompt.js',
    '/js/finance/connected.js',
    '/js/sandbox/patterns.js',
    '/js/sandbox/evidence.js',
    '/js/swarm/task-kind.js',
    '/js/swarm/model-strength.js',
    '/js/swarm/deliverables.js',
    '/js/swarm/graph.js',
    '/js/swarm/role-icons.js',
    '/js/swarm/team-shape.js',
    '/js/swarm/clarify.js',
    '/js/swarm/ask.js',
    '/js/swarm/schedule.js',
    '/js/swarm/output.js',
    '/js/swarm/project-files.js',
    '/js/swarm/bundle.js',
    '/js/swarm/photos.js',
    '/js/swarm/project-check.js',
    '/js/swarm/context.js',
    '/js/swarm/site.js',
    '/js/swarm/web-brief.js',
    '/js/swarm/runs.js',
    '/js/swarm/debug-report.js',
    '/js/swarm/workspace-view.js',
    '/js/swarm/talk.js',
    '/js/swarm/workspace.js',
    '/js/systems/store.js',
    '/js/systems/save-alert.js',
    '/js/systems/changes.js',
    '/js/systems/changes-view.js',
    '/js/systems/auto-backup.js',
    '/js/systems/commerce.js',
    '/js/systems/receipt.js',
    '/js/systems/checkout.js',
    '/js/systems/shop-report.js',
    '/js/systems/shop-agent.js',
    '/js/systems/spec.js',
    '/js/systems/backup.js',
    '/js/systems/view.js',
    '/js/systems/icons.js',
    '/js/systems/shells.js',
    '/js/systems/stages.js',
    '/js/systems/relations.js',
    '/js/systems/forms.js',
    '/js/systems/edits.js',
    '/js/systems/work.js',
    '/js/systems/figures.js',
    '/js/systems/money.js',
    '/js/systems/samples.js',
    '/js/systems/domain.js',
    '/js/systems/scaffold.js',
    '/js/systems/setup.js',
    '/js/systems/prompts.js',
    '/js/systems/agent.js',
    '/js/mcp/records.js',
    '/js/systems/connected.js',
    '/js/systems/agent-chat.js',
    '/js/systems/contrast.js',
    '/js/systems/theme.js',
    '/js/systems/books.js',
    '/js/systems/ledger.js',
    '/js/systems/export-app.js',
    '/js/model-plan.js',
    '/js/forge/units.js',
    '/js/forge/subdivide.js',
    '/js/forge/params.js',
    '/js/forge/plan-normalize.js',
    '/js/forge/prepare.js',
    '/js/forge/subject.js',
    '/js/forge/ask-subject.js',
    '/js/forge/improve.js',
    '/js/forge/capability.js',
    '/js/forge/runtime.js',
    '/js/forge/flat.js',
    '/js/forge/panel-html.js',
    '/js/forge/press.js',
    '/js/forge/io/mesh.js',
    '/js/forge/io/scene.js',
    '/js/forge/io/stl.js',
    '/js/forge/io/obj.js',
    '/js/io/zip.js',
    '/js/forge/io/threemf.js',
    '/js/forge/io/step.js',
    '/js/forge/io/import.js',
    '/js/forge/meshfield.js',
    '/js/forge/field.js',
    '/js/forge/surface.js',
    '/js/forge/printable.js',
    '/js/edit-history.js',
    '/js/run-ledger.js',
    '/js/agent-context.js',
    '/js/agent-policy.js',
    '/js/agent-loop.js',

    // After the skills part of HashGentic, whose switch it follows.
    '/js/skill-library.js',
    '/data/prompts.js',
    '/data/cloud-models.js',
    '/data/swarm-templates.js',
    '/data/forge-sample.js',
    '/core/memory/store.js',
    '/core/memory/map.js',
    '/core/settings/local-model.js',
    '/core/settings/memory-pane.js',
    '/core/settings/model-lists.js',
    '/core/settings/search-pane.js',
    '/core/settings/cloud-keys.js',
    '/core/settings/private-project.js',
    '/js/skill-pane.js',
    '/core/settings/browser-pane.js',
    '/core/settings/model-temperature.js',
    '/core/settings/sub-agents.js',
    // Connected systems over MCP: the rules, the protocol, the connections.
    '/js/mcp/policy.js',
    '/js/mcp/client.js',
    '/js/mcp/presets.js',
    '/js/mcp/ask-card.js',
    '/js/mcp/picker.js',
    '/js/mcp/connections.js',
    // Faint text in the message boxes: the next message, and the rest of a phrase.
    '/js/typing/predict.js',
    '/core/rag/knowledge-base.js',
    '/core/sandbox/pyodide.js',

    '/js/app.js',
    '/modes/manifest.js',
    '/modes/boot.js',

    '/main.js',
  ];

  async function addPanel({ file, host }) {
    const target = host === 'body' ? document.body : document.querySelector(host);
    if (!target) throw new Error(`host ${host} not found`);
    const res = await fetch(file, { cache: 'no-store' });
    if (!res.ok) throw new Error(`${file} returned ${res.status}`);
    target.insertAdjacentHTML('beforeend', await res.text());
  }

  function addScript(src) {
    return new Promise((resolve, reject) => {
      const el = document.createElement('script');
      el.src = src;
      el.async = false;
      el.onload = resolve;
      el.onerror = () => reject(new Error(`${src} failed to load`));
      document.body.appendChild(el);
    });
  }

  function fail(message, err) {
    console.error(`[HashCortx] ${message}`, err || '');
    // The window starts hidden and main.js, which would show it, is not going to run.
    try { window.__TAURI_INTERNALS__?.invoke('plugin:window|show'); } catch (_) { /* the page still shows the message */ }
    const app = document.getElementById('mainApp');
    if (app) { app.style.visibility = 'visible'; app.style.pointerEvents = 'auto'; }
    const intro = document.getElementById('intro-screen');
    if (intro) intro.remove();
    const note = document.createElement('div');
    note.setAttribute('role', 'alert');
    note.style.cssText = 'position:fixed;inset:0;display:grid;place-items:center;padding:32px;text-align:center;font:14px/1.6 system-ui,sans-serif;color:#e6edf3;background:#0b0e13;z-index:2147483647';
    note.textContent = `HashCortX could not finish starting: ${message}. Reload to try again.`;
    document.body.appendChild(note);
  }

  (async function boot() {
    try {
      for (const panel of PANELS) await addPanel(panel);
    } catch (err) {
      fail('a part of the window did not load', err);
      return;
    }
    try {
      for (const src of SCRIPTS) {
        await addScript(src);
        // What is kept is taken in before any code can read or write a conversation.
        if (src === '/js/chat/store.js' && window.HCChatStore) await window.HCChatStore.ready();
      }
    } catch (err) {
      fail(err.message, err);
      return;
    }
    document.dispatchEvent(new CustomEvent('hashcortx:shell-ready'));
  })();
})();
