// ==============================================================
// The Swarm Workspace — a kept run, drawn
//
// Opens over the Agent Swarm tab with a run's conversation on one side — the
// task, each agent's work under its own name, the team's result — and its
// files on the other, with a picker for past runs and for each version of
// the files. It replaces the output drawer, and keeps what that did: copy
// and export the result, and download the site as one page.
//
// Under the conversation is a message box. A message goes to the run's lead
// agent, or to whoever it names with @; the answer joins the conversation, and
// any files it changes become a new version made from the version on screen.
// Sent to the whole team, it runs the team another pass with the message as
// feedback: the Workspace steps aside so the graph can show them working, and
// comes back with their work added to the same conversation.
// Who a message is for and what the agent is sent are decided in
// src/js/swarm/talk.js.
//
// Everything an agent wrote is rendered through HCMarkdown.renderUntrusted;
// file contents are only ever set as text. What each part shows is decided in
// src/js/swarm/workspace-view.js; the run itself comes from
// src/js/swarm/runs.js.
//
// The Agent Swarm hands this the few things only it has — the active
// blueprint, a way to save blueprints, the site builder, the save dialog, a
// way to ask one of its agents and a way to run its team again — through
// init(), so the mode keeps only its wiring.
//
// Loaded before the Agent Swarm and published as window.HCSwarmWorkspace.
// ==============================================================

(function () {
  'use strict';

  /** Every role's mark, drawn — js/swarm/role-icons.js. */
  const ICONS = () => window.HCSwarmRoleIcons;

  const $ = (id) => document.getElementById(id);
  const RUNS = () => window.HCSwarmRuns;
  const VIEW = () => window.HCSwarmWorkspaceView;
  const TALK = () => window.HCSwarmTalk;
  const TEAM = '*team';
  const OPEN_GRACE_MS = 600;

  let deps = null;
  let wired = false;
  let queue = null, asked = {};   // what is sent while an agent answers, and how the last ask ended (js/queue.js)
  const state = { blueprint: null, runs: [], run: null, rev: 0, file: '', compare: 0, returnFocus: null, asking: null };

  function init(d) {
    deps = d;
    if (wired) return;
    wired = true;
    $('amkWsClose')?.addEventListener('click', close);
    $('amkWsRuns')?.addEventListener('change', (e) => selectRun(e.target.value));
    $('amkWsVersions')?.addEventListener('change', (e) => { state.rev = Number(e.target.value); state.file = ''; drawFiles(); drawComposer(); });
    $('amkWsCopy')?.addEventListener('click', copyResult);
    $('amkWsExport')?.addEventListener('click', exportResult);
    $('amkWsDownload')?.addEventListener('click', downloadSite);
    $('amkWsDelete')?.addEventListener('click', deleteRun);
    $('amkWsFinish')?.addEventListener('click', finishPass);
    $('amkWsOpen')?.addEventListener('click', openInBrowser);
    $('amkWsDebug')?.addEventListener('click', exportDebug);
    $('amkWsTabs')?.addEventListener('keydown', onTabKey);
    $('amkWsSend')?.addEventListener('click', send);
    $('amkWsTo')?.addEventListener('change', drawComposer);
    $('amkWsStop')?.addEventListener('click', () => state.asking?.controller.abort());
    $('amkWsMessage')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
    });
    queue = window.HCQueue && $('amkWsMessage') ? window.HCQueue.forComposer({ input: $('amkWsMessage'), before: $('amkWsMessage'), when: 'Sends when the agent answers', send: () => send(), outcome: () => asked, interrupt: () => { if (state.asking && !state.asking.team) state.asking.controller.abort(); } }) : null;
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && isOpen()) { e.stopPropagation(); close(); } });
  }

  function isOpen() { return !!$('amkWorkspace') && !$('amkWorkspace').hidden; }

  function status(text, kind = '') {
    const el = $('amkWsStatus');
    if (!el) return;
    el.textContent = text;
    el.title = text;
    el.className = 'amk-ws-status' + (kind ? ' ' + kind : '');
  }

  /** What happened to the last message, told beside the message box. */
  const HINT = 'Enter to send, Shift+Enter for a new line';
  function note(text, kind = '') {
    const el = $('amkWsNote');
    if (!el) return;
    el.textContent = text || HINT;
    el.className = 'amk-ws-hint' + (kind ? ' ' + kind : '');
  }

  /**
   * Open the Workspace on a blueprint's run — the one named, or its latest.
   *
   * A blueprint whose result was saved before runs were kept has that result
   * turned into a run the first time it is opened, so nothing already made is
   * lost to the change.
   */
  async function open(blueprint, runId) {
    const root = $('amkWorkspace');
    if (!root || !deps) return;
    state.blueprint = blueprint || null;
    state.returnFocus = document.activeElement;
    state.openedAt = Date.now();
    root.hidden = false;
    status('');
    note('');
    try {
      await ensureKept(blueprint);
      state.runs = blueprint ? await RUNS().runsFor(blueprint.id) : [];
    } catch (err) {
      state.runs = [];
      status(`Could not read past runs: ${err?.message || err}`, 'err');
    }
    const wanted = runId || blueprint?.lastRunId || state.runs[0]?.id;
    state.run = state.runs.find((r) => r.id === wanted) || state.runs[0] || null;
    state.rev = state.run?.versions.length ? state.run.versions[state.run.versions.length - 1].rev : 0;
    state.file = '';
    state.compare = 0;
    draw();
    $('amkWsClose')?.focus();
  }

  async function ensureKept(bp) {
    if (!bp || bp.lastRunId || !bp.lastOutput) return;
    const R = RUNS();
    const run = R.fromLegacyOutput({ id: R.makeRunId(bp.lastRun || Date.now(), 'legacy'), blueprint: bp, output: bp.lastOutput, now: bp.lastRun || Date.now() });
    await R.saveRun(run);
    bp.lastRunId = run.id;
    // Now safely kept, it no longer needs the space beside the API keys.
    delete bp.lastOutput;
    deps.saveBlueprints();
  }

  function close() {
    const root = $('amkWorkspace');
    if (!root || root.hidden) return;
    root.hidden = true;
    const back = state.returnFocus;
    state.returnFocus = null;
    if (back && typeof back.focus === 'function' && document.contains(back)) back.focus();
  }

  function selectRun(id) {
    note('');
    state.run = state.runs.find((r) => r.id === id) || null;
    state.rev = state.run?.versions.length ? state.run.versions[state.run.versions.length - 1].rev : 0;
    state.file = '';
    state.compare = 0;
    draw();
  }

  /** Delete the run on screen, once the person says so, and show the newest left. */
  async function deleteRun() {
    const run = state.run;
    if (!run || state.asking) return;
    // A click this soon after the panel opened is the second half of the
    // click that opened it, not a decision to delete.
    if (Date.now() - (state.openedAt || 0) < OPEN_GRACE_MS) return;
    const sure = await window._H.themedConfirm('Delete this run? Its conversation and every version of its files go with it.', 'Delete run');
    if (!sure) return;
    try {
      await RUNS().deleteRun(run.id);
    } catch (err) {
      status(`Could not delete the run: ${err?.message || err}`, 'err');
      return;
    }
    const next = VIEW().afterDelete(state.runs, run.id, state.blueprint?.lastRunId);
    state.runs = next.runs;
    if (state.blueprint && state.blueprint.lastRunId !== next.lastRunId) {
      if (next.lastRunId) state.blueprint.lastRunId = next.lastRunId;
      else delete state.blueprint.lastRunId;
      deps.saveBlueprints();
    }
    selectRun(next.show);
    status('Run deleted');
  }

  // ── Drawing ─────────────────────────────────────────────────────────────

  function draw() {
    drawHeader();
    drawTurns();
    drawFiles();
    drawComposer();
  }

  function drawHeader() {
    const run = state.run;
    const V = VIEW();
    const now = Date.now();
    $('amkWsTitle').textContent = state.blueprint?.name || run?.blueprintName || 'Result';
    $('amkWsSub').textContent = run
      ? `${run.agents.length} agent${run.agents.length === 1 ? '' : 's'} · ${V.timeAgo(run.startedAt, now)}`
      : 'No runs yet';

    const runs = $('amkWsRuns');
    runs.replaceChildren(...state.runs.map((r) => new Option(V.runLabel(r, now), r.id, false, r === run)));
    runs.disabled = state.runs.length < 2 || !!state.asking;

    const versions = $('amkWsVersions');
    const list = run?.versions || [];
    versions.replaceChildren(...list.slice().reverse().map((v) => new Option(V.versionLabel(run, v), String(v.rev), false, v.rev === state.rev)));
    versions.disabled = list.length < 2 || !!state.asking;

    const files = currentFiles();
    $('amkWsCopy').disabled = !resultText();
    $('amkWsExport').disabled = !resultText();
    $('amkWsDownload').disabled = !V.hasPage(files);
    $('amkWsOpen').disabled = !V.hasPage(files);
    $('amkWsDelete').disabled = !run || !!state.asking;
    // The agents of the latest pass that could not answer can be run again on
    // their own; the rest keep their answers.
    const left = run && state.blueprint ? RUNS().unfinished(run).failed.length : 0;
    const finish = $('amkWsFinish');
    if (finish) {
      finish.hidden = !left;
      finish.disabled = !!state.asking;
      finish.textContent = left === 1 ? 'Run the agent that did not finish' : `Run the ${left} agents that did not finish`;
    }
  }

  let shownRunId;   // the run the conversation last showed
  function drawTurns() {
    const box = $('amkWsTurns');
    const run = state.run;
    if (!run) {
      box.replaceChildren(empty('Run the swarm to see its work here — each agent\'s part, and the files they made.'));
      return;
    }
    const V = VIEW();
    const readingAt = box.scrollTop;   // where the reader is, kept when the same run is drawn again
    box.replaceChildren(...V.turnsView(run).map((t) => {
      const el = document.createElement('article');
      el.className = `amk-ws-turn ${t.kind}${t.status !== 'ok' ? ' ' + t.status : ''}`;
      if (t.role) el.dataset.role = String(t.role).toLowerCase();   // its colour (mode.css --tone)
      const head = document.createElement('div');
      head.className = 'amk-ws-turn-head';
      const avatar = document.createElement('span');
      avatar.className = 'amk-ws-avatar';
      // The mark is drawn from the role — js/swarm/role-icons.js. An agent's
      // saved icon was typed, and starter teams saved emoji.
      avatar.replaceChildren(ICONS().nodeFor(t.kind === 'you' ? 'you' : t.role));
      avatar.setAttribute('aria-hidden', 'true');
      const name = document.createElement('span');
      name.className = 'amk-ws-name';
      name.textContent = t.name;
      head.append(avatar, name);
      if (t.role) {
        const role = document.createElement('span');
        role.className = 'amk-ws-role';
        role.textContent = t.role;
        head.append(role);
      }
      if (t.statusLabel) {
        const badge = document.createElement('span');
        badge.className = 'amk-ws-badge';
        badge.append(mark(FAILED_SVG), t.statusLabel);
        head.append(badge);
      }
      const when = V.clock(t.at);
      if (when) {
        const time = document.createElement('span');
        time.className = 'amk-ws-time';
        time.textContent = when;
        head.append(time);
      }
      const body = document.createElement('div');
      body.className = 'amk-ws-turn-body';
      // The team's result that is the site itself is said in words, with a way to each file; the answer itself is a click away.
      const made = t.kind === 'you' || t.status !== 'ok' ? null : V.madeInstead(t.text, currentFiles(), { own: t.kind === 'agent' });
      if (made) {
        body.append(madeSummary(made, t.kind === 'agent'));
        const full = document.createElement('div');
        full.className = 'amk-ws-turn-body';
        full.hidden = true;
        renderInto(full, t.text);
        const more = foldButton('Show the full answer', 'Hide the full answer', () => { full.hidden = !full.hidden; return !full.hidden; });
        el.append(head, body, more, full);
        return el;
      }
      renderInto(body, t.text);
      el.append(head, body);
      if (V.startsFolded(t.text)) {
        body.classList.add('folded');
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'amk-ws-fold';
        more.textContent = 'Show all';
        more.setAttribute('aria-expanded', 'false');
        more.addEventListener('click', () => {
          const folded = body.classList.toggle('folded');
          more.textContent = folded ? 'Show all' : 'Show less';
          more.setAttribute('aria-expanded', String(!folded));
        });
        el.append(more);
      }
      return el;
    }));
    if (state.asking && state.asking.runId === run.id) box.append(pendingTurn(state.asking));
    // Another run opens at its end; the same run drawn again follows only while the reader is at its end (js/follow.js), and otherwise stays where they are.
    if (shownRunId !== run.id) { shownRunId = run.id; window.HCFollow.toEnd(box); }
    else { window.HCFollow.keep(box); if (!window.HCFollow.following(box)) box.scrollTop = readingAt; }
  }

  // Marks drawn from these fixed strings only; nothing an agent wrote reaches them.
  const FAILED_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M8 5v3.5M8 11h.01"/></svg>';
  const FILE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 2.5H4.5A1.5 1.5 0 0 0 3 4v8a1.5 1.5 0 0 0 1.5 1.5h7A1.5 1.5 0 0 0 13 12V6.5Z"/><path d="M9 2.5v4h4"/></svg>';
  const mark = (svg) => document.importNode(new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement, true);

  /** Agent text, rendered through the shared sanitiser: the one place this file writes markup. */
  function renderInto(el, text) {
    el.innerHTML = window.HCMarkdown.renderUntrusted(text, { marked: window.marked, purify: window.DOMPurify });
  }

  /** What the team made, named, each file a button that opens it. */
  function madeSummary(names, own = false) {
    const box = document.createElement('div');
    box.className = 'amk-ws-made';
    const say = document.createElement('p');
    const n = `${names.length} file${names.length === 1 ? '' : 's'}`;
    say.textContent = own ? `Wrote ${n}. Open one to read it as it is now.` : `The team's answer is the work itself: ${n}. Open one to read it, or the site in the browser.`;
    const chips = document.createElement('div');
    chips.className = 'amk-ws-chips';
    for (const n of names) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'amk-ws-chip';
      b.append(mark(FILE_SVG), n);
      b.addEventListener('click', () => { state.file = n; drawFiles(); $('amkWsTabs')?.querySelector(`[data-file="${CSS.escape(n)}"]`)?.focus(); });
      chips.append(b);
    }
    box.append(say, chips);
    return box;
  }

  /** A button that shows and hides more, saying which it will do. `flip()` returns whether it is now shown. */
  function foldButton(show, hide, flip) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'amk-ws-fold';
    b.textContent = show;
    b.setAttribute('aria-expanded', 'false');
    b.addEventListener('click', () => { const open = flip(); b.textContent = open ? hide : show; b.setAttribute('aria-expanded', String(open)); });
    return b;
  }

  /** The line that stands for an answer on its way. */
  function pendingTurn(asking) {
    const out = document.createDocumentFragment();
    if (asking.message) {   // the message being asked, which left the box when it was sent
      const you = document.createElement('article');
      you.className = 'amk-ws-turn you pending';
      const head = document.createElement('div');
      head.className = 'amk-ws-turn-head';
      const mark = document.createElement('span');
      mark.className = 'amk-ws-avatar';
      mark.replaceChildren(ICONS().nodeFor('you'));
      mark.setAttribute('aria-hidden', 'true');
      const who = document.createElement('span');
      who.className = 'amk-ws-name';
      who.textContent = 'You';
      head.append(mark, who);
      const body = document.createElement('div');
      body.className = 'amk-ws-turn-body';
      body.textContent = asking.message;
      you.append(head, body);
      out.append(you);
    }
    out.append(answerPending(asking));
    return out;
  }

  /** The agent's turn while its answer is on its way. */
  function answerPending(asking) {
    const agent = asking.team
      ? { name: 'The team', icon: '' }
      : state.run.agents.find((a) => a.id === asking.agentId) || { name: asking.agentId };
    const el = document.createElement('article');
    el.className = 'amk-ws-turn agent pending';
    el.setAttribute('aria-busy', 'true');
    const head = document.createElement('div');
    head.className = 'amk-ws-turn-head';
    const avatar = document.createElement('span');
    avatar.className = 'amk-ws-avatar';
    avatar.replaceChildren(ICONS().nodeFor(agent.role));
    avatar.setAttribute('aria-hidden', 'true');
    const name = document.createElement('span');
    name.className = 'amk-ws-name';
    name.textContent = agent.name;
    const note = document.createElement('span');
    note.className = 'amk-ws-working';
    note.textContent = asking.team ? 'Working on it. Follow them on the graph.' : 'Working on it…';
    head.append(avatar, name, note);
    el.append(head);
    return el;
  }

  function currentFiles() {
    const v = (state.run?.versions || []).find((x) => x.rev === state.rev);
    return v ? v.files : {};
  }

  function drawFiles() {
    const tabs = $('amkWsTabs');
    const pane = $('amkWsPane');
    const bar = $('amkWsFilebar');
    const files = currentFiles();
    const names = VIEW().fileOrder(Object.keys(files));
    if (!names.length) {
      tabs.hidden = true;
      tabs.replaceChildren();
      bar.hidden = true;
      bar.replaceChildren();
      pane.replaceChildren(empty(state.run ? 'This run made no files. Its result is in the conversation.' : ''));
      drawHeader();
      return;
    }
    if (!names.includes(state.file)) state.file = names[0];
    tabs.hidden = false;
    tabs.replaceChildren(...names.map((n) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'amk-ws-tab';
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(n === state.file));
      b.tabIndex = n === state.file ? 0 : -1;
      b.dataset.file = n;
      b.textContent = n;
      b.addEventListener('click', () => { state.file = n; drawFiles(); });
      return b;
    }));
    const file = files[state.file];
    const lines = String(file.content).split('\n').length;
    const about = document.createElement('span');
    about.textContent = `${state.file} · ${file.lang || 'text'} · ${lines} line${lines === 1 ? '' : 's'}`;
    bar.replaceChildren(about, comparePicker());
    bar.hidden = false;
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'amk-ws-btn';
    copy.textContent = 'Copy file';
    copy.addEventListener('click', () => copyText(file.content, `Copied ${state.file}`));
    bar.append(copy);
    if (state.compare) {
      pane.replaceChildren(...changesView(file));
    } else {
      const pre = document.createElement('pre');
      pre.className = 'amk-ws-code';
      pre.textContent = file.content;
      pane.replaceChildren(pre);
    }
    drawHeader();
  }

  /** The picker that turns the file view into what changed since another version. */
  function comparePicker() {
    const V = VIEW();
    const choices = V.compareChoices(state.run, state.rev);
    if (!choices.some((c) => c.rev === state.compare)) state.compare = 0;
    const pick = document.createElement('select');
    pick.className = 'amk-ws-compare';
    pick.setAttribute('aria-label', 'Compare this file with another version');
    pick.append(new Option('The file as it is', '0', false, !state.compare),
      ...choices.map((c) => new Option(c.label, String(c.rev), false, c.rev === state.compare)));
    pick.disabled = !choices.length;
    pick.addEventListener('change', () => { state.compare = Number(pick.value); drawFiles(); });
    return pick;
  }

  /** What changed in the open file between the compared version and the one on screen. */
  function changesView(file) {
    const other = state.run.versions.find((v) => v.rev === state.compare);
    const c = VIEW().fileChanges(other.files[state.file], file);
    const summary = document.createElement('div');
    summary.className = 'amk-ws-diff-summary';
    summary.textContent = c.missingBefore
      ? `Not in v${state.compare}: all ${c.added} line${c.added === 1 ? '' : 's'} are new in v${state.rev}`
      : c.added || c.removed
        ? `From v${state.compare} to v${state.rev}: ${c.added} line${c.added === 1 ? '' : 's'} added, ${c.removed} removed`
        : `No change between v${state.compare} and v${state.rev}`;
    const list = document.createElement('div');
    list.className = 'amk-ws-diff';
    list.setAttribute('role', 'list');
    for (const row of c.rows) {
      const line = document.createElement('div');
      line.setAttribute('role', 'listitem');
      if (row.type === 'gap') {
        line.className = 'amk-ws-diff-row gap';
        line.textContent = `… ${row.hidden} unchanged line${row.hidden === 1 ? '' : 's'}`;
      } else {
        line.className = `amk-ws-diff-row ${row.type}`;
        const sign = document.createElement('span');
        sign.className = 'amk-ws-diff-sign';
        sign.textContent = row.type === 'add' ? '+' : row.type === 'del' ? '−' : ' ';
        sign.setAttribute('aria-label', row.type === 'add' ? 'added' : row.type === 'del' ? 'removed' : 'unchanged');
        const text = document.createElement('span');
        text.textContent = row.text;
        line.append(sign, text);
      }
      list.append(line);
    }
    return [summary, list];
  }

  function onTabKey(e) {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    const tabs = [...$('amkWsTabs').querySelectorAll('.amk-ws-tab')];
    const i = tabs.findIndex((t) => t.dataset.file === state.file);
    const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
    if (!next) return;
    e.preventDefault();
    state.file = next.dataset.file;
    drawFiles();
    $('amkWsTabs').querySelector(`[data-file="${CSS.escape(state.file)}"]`)?.focus();
  }

  function empty(text) {
    const d = document.createElement('div');
    d.className = 'amk-ws-empty';
    d.textContent = text;
    return d;
  }

  // ── Talking to the agents ───────────────────────────────────────────────

  function latestRev(run) {
    return run?.versions.length ? run.versions[run.versions.length - 1].rev : 0;
  }

  function drawComposer() {
    const run = state.run;
    const to = $('amkWsTo');
    const lead = run ? TALK().leadAgentId(run) : '';
    const leadName = run?.agents.find((a) => a.id === lead)?.name || '';
    const chosen = to.value;
    to.replaceChildren(
      new Option(leadName ? `${leadName} (lead)` : 'The lead agent', ''),
      ...(run?.agents || []).filter((a) => a.id !== lead).map((a) => new Option(a.name, a.id)),
      ...(run?.agents.length ? [new Option('The whole team (another pass)', TEAM)] : []),
    );
    to.value = [...to.options].some((o) => o.value === chosen) ? chosen : '';
    // Which model answers: the agent's own unless another is chosen. If it
    // cannot answer, the next one that can is asked (js/model-routes.js).
    const pick = $('amkWsModel');
    const picked = pick.value;
    const own = run?.agents.find((a) => a.id === (to.value || lead))?.model || '';
    // Only models on the agent's side, this computer or the cloud: a cloud team is not offered a slow local model, nor a local one a cloud model.
    const local = (v) => window.HCModelRoutes.providerOf(v) === 'local';
    pick.replaceChildren(
      new Option(own ? `Its own: ${deps.label(own)}` : 'Its own model', ''),
      ...deps.models().filter((m) => m.value !== own && (!own || local(m.value) === local(own))).map((m) => new Option(m.label, m.value)),
    );
    pick.value = [...pick.options].some((o) => o.value === picked) ? picked : '';
    const busy = !!state.asking;
    to.disabled = !run || busy;
    pick.disabled = !run || busy || to.value === TEAM;
    $('amkWsMessage').disabled = !run || !!state.asking?.team;   // free to type while an agent answers: what is sent then waits for it (js/queue.js)
    $('amkWsSend').hidden = busy;
    $('amkWsSend').disabled = !run;
    $('amkWsStop').hidden = !busy;
    const base = $('amkWsBase');
    base.textContent = run && state.rev && state.rev !== latestRev(run)
      ? `Changes will be made to v${state.rev}, the version on screen`
      : '';
  }

  /**
   * Send the message to the agent it is for, and keep what comes back.
   *
   * The message leaves the box for the conversation while it is asked, so the
   * box is free for the next one, which waits for this answer (js/queue.js).
   * A failure or a Stop puts it back in the box, before anything typed since,
   * so nothing is lost and nothing needs retyping. The answer is kept against
   * the run it was asked of, even if the Workspace was closed while it was
   * coming.
   */
  async function send() {
    const run = state.run;
    const box = $('amkWsMessage');
    const raw = box.value.trim();
    if (raw && state.asking && !state.asking.team) { queue?.hold(); return; }
    if (!run || !raw || state.asking) return;
    const T = TALK();
    const who = T.addressee(run, raw);
    const picked = $('amkWsTo').value;
    if (who.named ? who.team : picked === TEAM) { await sendToTeam(run, raw, who.text); return; }
    const agentId = who.named ? who.agentId : (picked || who.agentId);
    const agent = run.agents.find((a) => a.id === agentId);
    if (!agent) { note('This run has no agents to ask.', 'err'); return; }
    if (!who.text) { note(`Say what you would like ${agent.name} to do.`, 'err'); return; }
    const base = currentFiles();
    const rev = state.rev;
    state.asking = { runId: run.id, agentId, message: raw, controller: new AbortController() };
    asked = {};
    box.value = '';
    note(`Asking ${agent.name}…`);
    draw();
    try {
      // A run holding records a model may not see is not sent to it — js/mcp/connections.js.
      const held = deps.heldFor ? deps.heldFor(run, $('amkWsModel').value || agent.model) : '';
      if (held) throw Object.assign(new Error(held), { held: true });
      const messages = T.messagesFor(run, agentId, who.text, base);
      const answer = await window.HCModelRoutes.askWithFailover({
        start: $('amkWsModel').value || agent.model, options: deps.models, signal: state.asking.controller.signal,
        timeoutMs: window.HCSwarmTeamShape.settingsOf(agent).timeout * 1000, call: (model, signal) => deps.askAgent(agent, messages, signal, model),
        onSwitch: (from, to, why) => note(`${deps.label(from)}: ${why}. Asking ${deps.label(to)}…`),
      });
      const reply = answer.text.trim();
      const by = answer.switched.length ? ` (answered by ${deps.label(answer.model)})` : '';
      const { run: next, changed, unnamedCode } = T.withReply(run, { agentId, message: raw, reply, at: Date.now(), base });
      await RUNS().saveRun(next);
      state.runs = state.runs.map((r) => (r.id === next.id ? next : r));
      if (state.run?.id === next.id) {
        state.run = next;
        if (changed.length) { state.rev = latestRev(next); state.file = changed[0]; }
      }
      note(changed.length
        ? `${agent.name} changed ${changed.join(', ')}: now v${latestRev(next)}${by}`
        : unnamedCode
          ? `${agent.name}'s answer has code that names no file, so no file was changed. Ask for the whole file, labelled with its name.`
          : `${agent.name} answered; no files changed${rev ? ` (still v${rev})` : ''}${by}`,
      changed.length ? 'ok' : unnamedCode ? 'err' : '');
    } catch (err) {
      const stopped = err?.name === 'AbortError' || state.asking?.controller.signal.aborted;
      asked = { stopped, failed: !stopped };
      box.value = box.value.trim() ? `${raw}\n\n${box.value.trim()}` : raw;   // back in the box, before anything typed since
      note(stopped ? 'Stopped. Your message is back in the box.' : err?.held ? err.message : `${agent.name} could not answer: ${err?.message || err}`, stopped ? '' : 'err');
    } finally {
      state.asking = null;
      draw();
      if (isOpen()) box.focus();
      queue?.settle();
    }
  }

  /**
   * Run the whole team another pass with the message as feedback.
   *
   * The Workspace closes so the graph and the trace can show the team at
   * work, and opens again on the same run when they finish, stop or fail —
   * with the message still in the box unless their work was kept.
   */
  async function sendToTeam(run, message, feedback) {
    if (!feedback) { note('Say what you would like the team to change.', 'err'); return; }
    if (deps.teamBusy()) { note('The swarm is already running. Try again when it finishes.', 'err'); return; }
    const blueprint = state.blueprint;
    const before = latestRev(run);
    state.asking = { runId: run.id, team: true, controller: { abort: () => deps.stopTeam() } };
    close();
    let result;
    try {
      result = await deps.runTeam({ run, message, feedback, base: currentFiles() });
    } catch (err) {
      result = { error: String(err?.message || err) };
    }
    state.asking = null;
    await open(blueprint, run.id);
    const kept = result?.run;
    if (kept) {
      $('amkWsMessage').value = '';
      const rev = latestRev(kept);
      const changed = rev > before ? kept.versions[kept.versions.length - 1].changed : [];
      if (changed.length) { state.file = changed[0]; drawFiles(); }
      note(changed.length ? `The team changed ${changed.join(', ')}: now v${rev}` : 'The team finished; no files changed', changed.length ? 'ok' : '');
    } else if (result?.stopped) {
      note('Stopped. Your message is still in the box.');
    } else {
      note(`The team could not finish: ${result?.error || 'the run did not start'}`, 'err');
    }
  }

  /**
   * Run again only the agents of the latest pass that failed, and those after
   * them; everything that answered stays. The Workspace closes while the team
   * works, as it does for another pass, and opens again on the same run.
   */
  async function finishPass() {
    const run = state.run;
    if (!run || !RUNS().unfinished(run).failed.length) return;
    if (deps.teamBusy()) { note('The swarm is already running. Try again when it finishes.', 'err'); return; }
    const blueprint = state.blueprint;
    state.asking = { runId: run.id, team: true, controller: { abort: () => deps.stopTeam() } };
    close();
    let result;
    try {
      result = await deps.runTeam({ run, resume: true, message: 'Run the agents that did not finish', base: currentFiles() });
    } catch (err) {
      result = { error: String(err?.message || err) };
    }
    state.asking = null;
    await open(blueprint, run.id);
    const left = result?.run ? RUNS().unfinished(result.run).failed.length : 0;
    if (result?.run) note(left ? `Finished what it could; ${left} still did not finish` : 'Finished: every agent answered', left ? 'err' : 'ok');
    else if (result?.stopped) note('Stopped. What had answered is kept.');
    else note(`Could not finish: ${result?.error || 'the run did not start'}`, 'err');
  }

  // ── Actions ─────────────────────────────────────────────────────────────

  function resultText() {
    const turns = state.run?.turns || [];
    for (let i = turns.length - 1; i >= 0; i--) if (turns[i].who === 'team') return turns[i].text;
    return '';
  }

  function copyText(text, done) {
    try { navigator.clipboard.writeText(text).then(() => status(done, 'ok'), () => status('Could not copy', 'err')); }
    catch { status('Could not copy: the clipboard is not available here', 'err'); }   // no clipboard at all must still say so
  }

  function copyResult() { const t = resultText(); if (t) copyText(t, 'Copied the result'); }

  async function exportResult() {
    const text = resultText();
    if (!text) return;
    const stem = (state.blueprint?.name || 'swarm-output').replace(/\s+/g, '-').toLowerCase();
    if (await deps.saveFile(`${stem}-${Date.now()}.md`, text, 'text/markdown;charset=utf-8')) status('Saved the result', 'ok');
  }

  /** The version on screen, as one page with its styles and scripts inside. */
  async function downloadSite() {
    const html = deps.buildSite(new Map(Object.entries(currentFiles())));
    if (!html) { status('These files have no page to save.', 'err'); return; }
    status('Saving…');
    if (await deps.saveFile('site.html', html, 'text/html;charset=utf-8')) status(`Saved site.html (v${state.rev})`, 'ok');
    else status('');
  }

  /**
   * The version on screen, opened where it can run as written. A preview
   * inside the app would inherit the app's security policy, which in a
   * release lets none of a page's inline styles or scripts run.
   */
  async function openInBrowser() {
    const html = deps.buildSite(new Map(Object.entries(currentFiles())));
    if (!html) { status('These files have no page to open.', 'err'); return; }
    status('Opening…');
    try {
      await deps.openInBrowser(html);
      status(`Opened v${state.rev} in the browser`, 'ok');
    } catch (err) {
      status(`Could not open it: ${err?.message || err}`, 'err');
    }
  }

  /** The run on screen, written out for finding what went wrong (js/swarm/debug-report.js). */
  async function exportDebug() {
    status('Writing the report…');
    try {
      const done = await window.HCSwarmDebug.exportReport({ blueprint: state.blueprint, run: state.run, host: $('amkTraceEntries'), save: deps.saveFile, label: deps.label, settings: { 'Local only': $('privacyLocal')?.checked ? 'on' : 'off', 'Find real photos': $('swarmPhotos')?.checked ? 'on' : 'off' } });
      status(done ? 'Saved the report' : 'Nothing to report yet: run the swarm first.', done ? 'ok' : 'err');
    } catch (err) {
      status(`Could not write the report: ${err?.message || err}`, 'err');
    }
  }

  window.HCSwarmWorkspace = { init, open, close, isOpen };
})();
