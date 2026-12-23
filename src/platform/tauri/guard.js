// ==============================================================
// platform/tauri/guard.js — Phase 3 Permission Gatekeeper
//
// Every native action (file read/write, shell exec) must pass
// through HC.guard.request() before it is executed.
//
// Session memory:
//   allow-once    → approved for this call only
//   allow-session → approved until the app closes
//   deny          → remembered for the session
//
// Usage (from hashgentic.js or any agent):
//   const ok = await HC.guard.request('write', '/home/user/project/auth.js', 'Adding JWT check');
//   if (!ok) return; // user denied
//   await HC.invoke('fs_write_file', { path, content });
// ==============================================================

(function () {
  'use strict';

  // Session permission memory: "action::target" → "allow" | "deny"
  const _session = new Map();

  // Directories the user granted for the session, per action: action → Set(dir).
  // Without this, approving a read of one file re-asked for its sibling, and an
  // agent exploring a folder produced a dialog per file until the user gave up
  // and clicked through everything — which is worse than not asking at all.
  const _sessionDirs = new Map();

  // Project root — paths inside are auto-approved for read/list/search/write/patch
  let _projectRoot = null;

  // Hard-blocked paths (mirrors the Rust denylist for early JS rejection).
  // Rust re-checks independently and is the authority; this only saves a round
  // trip and gives the user a clearer message. scripts/checks/guard.mjs fails if
  // an entry is in src-tauri/src/security/denylist.rs and not here.
  //
  // Matched without regard to case and with either slash, as Rust does: macOS
  // and Windows open the same folder for `.SSH` and `.ssh`. An entry ending in
  // `/` is a folder, and matches the folder itself as well as what is in it.
  const BLOCKED_PREFIXES = [
    '/.ssh', '/.aws', '/.gnupg', '/library/keychains', '/system', '/usr/bin', '/usr/sbin',
    '/usr/lib', '/etc', '/bin', '/sbin', '/private/etc', '/private/var',
  ];
  const BLOCKED_SUBSTRINGS = [
    '.ssh', '.aws', '.gnupg', 'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519',
    'keychains', '.netrc', '.npmrc', '.pypirc', '.docker/config.json',
    '.kube/config', '.config/gh/', '.config/gcloud',
    '.git-credentials', '.config/git/credentials', '.pgpass', '.cargo/credentials', '.azure/',
    '.config/op/', '.password-store/', '.vault-token', '.terraform.d/credentials', '.gem/credentials',
    // Browser profiles, mail and messages.
    'library/cookies/', 'library/safari/', 'library/mail/', 'library/messages/',
    'application support/google/chrome/', 'application support/bravesoftware/',
    'application support/firefox/', 'application support/microsoft edge/',
    'google/chrome/user data/', 'microsoft/edge/user data/', 'mozilla/firefox/',
    '.config/google-chrome/', '.config/chromium/', '.config/bravesoftware/',
    // What runs by itself, at every login.
    'library/launchagents/', 'library/launchdaemons/', 'library/startupitems/',
    '.config/autostart/', 'start menu/programs/startup/', '.config/fish/config.fish',
    // HashCortX's own state: the plaintext API-key bundle and the audit trail.
    'com.hashcortx.app', '.hashcortx',
  ];
  // A shell's start-up files, refused by whole name: `.profile`, not `.profiler`.
  const BLOCKED_FILE_NAMES = ['.zshrc', '.zshenv', '.zprofile', '.zlogin', '.bashrc', '.bash_profile', '.bash_login', '.profile'];

  function isPathBlocked(target) {
    const unified = String(target || '').toLowerCase().replace(/\\/g, '/');
    if (BLOCKED_PREFIXES.some(p => unified.startsWith(p))) return true;
    if (BLOCKED_SUBSTRINGS.some(s => unified.includes(s) || (s.endsWith('/') && unified.endsWith(s.slice(0, -1))))) return true;
    return unified.split('/').some(part => BLOCKED_FILE_NAMES.includes(part));
  }
  // Words that are dangerous wherever they appear, matched as whole tokens.
  const BLOCKED_WORDS = ['sudo', 'su', 'shutdown', 'reboot', 'halt', 'poweroff', 'pkill', 'launchctl'];
  // Programs dangerous only as the program being run. Matched in leading
  // position only: substring-matching these is what made the old list refuse
  // `git add file` (it contains "dd "), `npm run format` and `cat departed.md`.
  const BLOCKED_TOOLS = ['dd', 'mkfs', 'fdisk', 'parted', 'newfs', 'format', 'diskpart', 'bcdedit', 'vssadmin', 'takeown', 'cipher', 'crontab', 'at'];
  // Phrases that cannot occur innocently.
  const BLOCKED_PHRASES = [
    'diskutil erasedisk', 'chmod 777', 'chown root',
    // Pipe-to-shell: executing downloaded content directly in an interpreter.
    '| sh', '| bash', '| zsh', '| fish', '| python', '| node', '| perl', '| ruby',
    // Process substitution: bash <(curl ...) or sh <(curl ...)
    'bash <(', 'sh <(', 'zsh <(',
  ];
  // Secret locations a command must never name. Tighter than BLOCKED_SUBSTRINGS
  // on purpose — a command is mostly prose, and `grep -rn credentials src/` is
  // ordinary work. Each of these names one file, so a substring match is exact.
  const BLOCKED_CMD_PATHS = [
    'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519',
    'library/keychains', '.netrc', '.npmrc', '.pypirc', '.docker/config.json',
    '.kube/config', '.config/gh/', '.config/gcloud', 'com.hashcortx.app',
    '.git-credentials', '.pgpass', '.cargo/credentials', '.vault-token', '.password-store',
    'library/cookies', 'library/messages', 'library/launchagents', 'library/launchdaemons', '.config/autostart',
  ];
  // Directories that are a credential store in their own right. Matched as a
  // whole path token, because naming the directory takes everything in it and
  // there may be nothing after it to match on. Mirrors BLOCKED_COMMAND_DIR_MARKERS.
  const BLOCKED_CMD_DIRS = [
    '.ssh', '.aws', '.gnupg', '.hashcortx',
    '.zshrc', '.zshenv', '.zprofile', '.zlogin', '.bashrc', '.bash_profile', '.bash_login', '.profile',
  ];
  const ENDS_A_PATH_TOKEN = /[\s/\\"'`;&|(),:<>]/;

  // True when the command names a protected directory as a path, rather than
  // merely ending some longer name with those characters (`deploy.aws`).
  function namesProtectedDirectory(lower) {
    return BLOCKED_CMD_DIRS.some((marker) => {
      let from = 0;
      for (;;) {
        const start = lower.indexOf(marker, from);
        if (start === -1) return false;
        const end = start + marker.length;
        const before = start === 0 ? '' : lower[start - 1];
        const after = end >= lower.length ? '' : lower[end];
        if (!/[a-z0-9]/.test(before) && (after === '' || ENDS_A_PATH_TOKEN.test(after))) return true;
        from = end;
      }
    });
  }

  // Lowercase, give pipes and separators their own space, collapse whitespace —
  // so `rm  -rf` and `curl x|sh` normalise to the forms the lists match.
  function normalizeCommand(cmd) {
    return String(cmd || '')
      .toLowerCase()
      .replace(/[|;&]/g, ' $& ')
      .split(/\s+/)
      .filter(Boolean)
      .join(' ');
  }

  function isRmDestructive(normalized) {
    const tokens = normalized.split(' ');
    if (!tokens.includes('rm')) return false;
    let recursive = false, force = false;
    for (const t of tokens) {
      if (t === '--recursive') recursive = true;
      if (t === '--force') force = true;
      if (t.startsWith('-') && !t.startsWith('--')) {
        if (t.includes('r')) recursive = true;
        if (t.includes('f')) force = true;
      }
    }
    return recursive && force;
  }

  // The program each command segment invokes: start of line, and after | ; &.
  function leadingTools(normalized) {
    const tools = [];
    let expecting = true;
    for (const t of normalized.split(' ')) {
      if (t === '|' || t === ';' || t === '&') { expecting = true; continue; }
      if (expecting && t) { tools.push(t.split('/').pop()); expecting = false; }
    }
    return tools;
  }

  // Records in a connected system are not files: nothing about a path applies
  // to them — not the protected folders, not the project boundary, not a
  // folder granted for the session (js/mcp/connections.js).
  const isPathAction = (action) => action !== 'shell' && !String(action).startsWith('erp-');
  // A change to a connected system's records is asked about every time, and
  // neither a yes nor a no is remembered: each one names different records.
  // A file that usually holds keys (js/secret-shapes.js) is read only with a
  // yes, every time, wherever it is: reading the project is free, this is not.
  const ASKED_EVERY_TIME = new Set(['erp-change', 'read-secret', 'tv-change']);
  const BADGE = { 'erp-read': 'READ RECORDS IN', 'erp-change': 'CHANGE RECORDS IN', 'read-secret': 'READ A FILE OF KEYS', tv: 'USE THE TV', 'tv-change': 'CHANGE THE TV' };
  const READS = new Set(['read', 'list', 'search']);
  // A command is asked about whole, so one too long to read is refused before any question.
  const MOST_COMMAND = 2000;
  const tooLong = (action, target) => action === 'shell' && String(target || '').length > MOST_COMMAND;
  /**
   * Why an action is refused before any question, or '': a command too long
   * to read, or a web address too long or carrying a key in its query
   * (js/code/outward.js refuseAddress), whatever the run holds.
   */
  function whyRefused(action, target) {
    if (tooLong(action, target)) return 'The command is longer than 2,000 characters, so it was refused before any question: the person is shown a command whole. Write it shorter, or put it in a script file in the project and run that.';
    const O = window.HCCodeOutward, K = window.HCSecretShapes;
    if (action === 'fetch' && O) return O.refuseAddress(target, K ? K.looksLikeKey : undefined);
    return '';
  }
  const isSecret = (action, target) => READS.has(action) && !!window.HCSecretShapes && window.HCSecretShapes.isSecretFile(target);

  function isHardBlocked(action, target) {
    if (/^(?:erp-|tv)/.test(String(action))) return false;   // a records system or a TV, not a path
    if (action === 'shell') {
      const lower = String(target || '').toLowerCase();
      const normalized = normalizeCommand(target);
      if (isRmDestructive(normalized)) return true;
      if (BLOCKED_PHRASES.some(p => normalized.includes(p))) return true;
      if (normalized.split(' ').some(t => BLOCKED_WORDS.includes(t))) return true;
      if (leadingTools(normalized).some(p =>
        BLOCKED_TOOLS.some(b => p === b || p.startsWith(b + '.') || p.startsWith(b + '_')))) return true;
      // A command must not reach for a key store either — the Rust side refuses
      // this too, and did not before, which made the path denylist meaningless
      // for anything a shell could reach.
      if (BLOCKED_CMD_PATHS.some(m => lower.includes(m))) return true;
      return namesProtectedDirectory(lower);
    }
    return isPathBlocked(target);
  }

  // Log the decision to the Rust audit log (best-effort)
  function auditLog(scope, action, target) {
    if (HC.isTauri) {
      HC.invoke('audit_log_append', { scope, action, target }).catch(() => {});
    }
  }

  /**
   * One bar, at the bottom, wherever the request came from.
   *
   * There were two of these: a strip inside Coder and a modal everywhere else,
   * chosen by whether Coder's message list happened to be visible. Two
   * renderers for one decision meant the same question looked like two
   * different things, and normal chat — where a model can also ask to read a
   * web page — got a window over the conversation it was interrupting.
   *
   * The bar does not close itself, cannot be dismissed by clicking away, and
   * has no default: nothing here resolves without the person choosing one of
   * the three. Escape is deliberately not bound. A permission prompt that can
   * be dismissed teaches people to dismiss it, and whichever way that dismissal
   * resolves is wrong — silently allowing is unsafe, silently denying trains
   * them to expect failure.
   */
  // The bar has two jobs and one body: it asks, and it reports what an answer
  // set going. A question always wins — an unanswered request is the only thing
  // that blocks — and the working state comes back when the question is gone.
  let _asking = false;
  // Stop answers what is waiting (denyWaiting): the question open now, and
  // every one queued before it, which is then never shown.
  let _denyOpen = null;
  let _generation = 0;
  let _busy = [];

  function paintBar() {
    const bar     = document.getElementById('hc-perm-bar');
    const titleEl = document.getElementById('hc-perm-title');
    const actEl   = document.getElementById('hc-perm-action');
    const tgtEl   = document.getElementById('hc-perm-target');
    const rsnEl   = document.getElementById('hc-perm-reason');
    if (!bar) return;
    if (_asking) return;                       // showDialog owns the fields
    const job = _busy[_busy.length - 1];
    if (!job) {
      bar.classList.remove('open', 'working');
      return;
    }
    bar.classList.add('open', 'working');
    if (titleEl) titleEl.textContent = 'Running';
    if (actEl) { actEl.textContent = String(job.action || 'FETCH').toUpperCase(); actEl.className = 'hc-perm-badge ' + (job.action || 'fetch'); }
    if (tgtEl) { tgtEl.textContent = job.label; tgtEl.title = job.label; }
    if (rsnEl) rsnEl.textContent = 'You allowed this. It is running now.';
  }

  /**
   * The bar's Allow without install scripts button, made beside Allow once
   * the first time it is needed: the bar's markup stays the shell's, and this
   * one answer is the guard's own. Hidden until an npm-family install asks.
   */
  function bareButton(onceBtn) {
    let b = document.getElementById('hc-perm-noscripts');
    if (!b && document.createElement && onceBtn && onceBtn.parentNode) {
      b = document.createElement('button');
      b.id = 'hc-perm-noscripts';
      b.className = 'hc-perm-btn hc-perm-btn--session';
      b.textContent = 'Allow without install scripts';
      b.hidden = true;
      onceBtn.parentNode.insertBefore(b, onceBtn);
    }
    return b || null;
  }

  /**
   * The bar's Allow once, no network button, made beside Allow once the
   * first time it is needed, as the one above is. Where the app can fence a
   * command in, it can run with the network closed (agent_sandbox.rs), and a
   * test or a build seldom needs it: closing it means the command cannot send
   * anything anywhere, whatever it holds.
   */
  function offlineButton(onceBtn) {
    let b = document.getElementById('hc-perm-offline');
    if (!b && document.createElement && onceBtn && onceBtn.parentNode) {
      b = document.createElement('button');
      b.id = 'hc-perm-offline';
      b.className = 'hc-perm-btn hc-perm-btn--session';
      b.textContent = 'Allow once, no network';
      b.hidden = true;
      onceBtn.parentNode.insertBefore(b, onceBtn);
    }
    return b || null;
  }

  /** Programs, and git's ways of reaching another computer, that a command needs the network for. */
  const NETWORK_PROGRAMS = /^(?:curl|wget|ssh|scp|sftp|rsync|ftp|nc|ncat|telnet|ping|dig|nslookup|host|gh|docker|podman|npx|pnpx|bunx|brew|apt|apt-get|winget|choco|scoop)$/i;
  const NETWORK_GIT = /^(?:push|pull|fetch|clone|ls-remote|submodule|remote)$/;
  /** Whether a command looks as if it reaches the network (a suggestion in words, never a decision). */
  function reachesNetwork(command, args = []) {
    const name = String(command || '').split(/[\\/]/).pop().replace(/\.(?:exe|cmd|bat)$/i, '');
    if (NETWORK_PROGRAMS.test(name)) return true;
    const a = (Array.isArray(args) ? args : []).map(String);
    if (/^git$/i.test(name)) return a.some((x) => NETWORK_GIT.test(x));
    return a.some((x) => /^https?:\/\//i.test(x)) || (/^(?:npm|pnpm|yarn|bun|pip3?|uv|cargo|go|gem)$/i.test(name) && a.some((x) => /^(?:install|i|add|update|upgrade|publish|download|get|fetch)$/.test(x)));
  }
  /** Whether an agent's command runs in a system sandbox here: as the native side reports it (shell_fence). */
  const fences = () => { const p = HC.code?.platform || {}; return typeof p.fenced === 'boolean' ? p.fenced : /^mac/i.test(String(p.os || '')); };
  /** Whether the sandbox can also close a command's network: Windows' own cannot. */
  const closes = () => { const p = HC.code?.platform || {}; return typeof p.offline === 'boolean' ? p.offline : fences() && !/^windows$/i.test(String(p.os || '')); };
  /** Whether a command's question offers Allow once, no network: only for a command, only where the system can close it, never for an install or one asked about outside the sandbox. */
  const offersOffline = (action, detail) => action === 'shell' && closes() && !!detail && !detail.install && !detail.commit && !detail.remote && !detail.outside;

  /**
   * Said in a command's question where the system cannot fence the command in.
   * macOS and Windows run an agent's command inside a sandbox, and Linux in bubblewrap
   * where that is installed and works (src-tauri/src/security/agent_sandbox.rs).
   * Elsewhere the command has the account's whole reach, held back only by the
   * commands and places the app refuses by name. A person deciding on a
   * command should know which of the two they are deciding on, and on Linux
   * what would change it. On Windows the sandbox holds less than on the other
   * two (docs/SECURITY.md), so a command's question there says that as well.
   */
  const UNFENCED = 'This system cannot fence this command in. Once it runs, it can reach anything your account can, except what the app refuses by name.';
  const UNFENCED_LINUX = `${UNFENCED} To have commands fenced in here, install bubblewrap and open the app again.`;
  const FENCED_WINDOWS = 'The sandbox here keeps it away from your keys, saved data and start-up files, but it is not a wall: a program made to get out of it could.';
  const limits = () => { const os = String(HC.code?.platform?.os || '').toLowerCase(); return !os ? '' : fences() ? (os === 'windows' ? FENCED_WINDOWS : '') : os === 'linux' ? UNFENCED_LINUX : UNFENCED; };

  function showDialog(action, target, reason, { once = false, noScripts = false, offline = false, quiet = false, outside = false } = {}) {
    return new Promise((resolve) => {
      const bar     = document.getElementById('hc-perm-bar');
      const actEl   = document.getElementById('hc-perm-action');
      const tgtEl   = document.getElementById('hc-perm-target');
      const rsnEl   = document.getElementById('hc-perm-reason');
      const onceBtn = document.getElementById('hc-perm-once');
      const sessBtn = document.getElementById('hc-perm-session');
      const denyBtn = document.getElementById('hc-perm-deny');
      const bareBtn = bareButton(onceBtn);   // Allow without install scripts, for the npm family's installs
      const offBtn = offlineButton(onceBtn);   // Allow once, no network, for a command where the system can close it
      // No bar in the page is not permission. It is a refusal.
      if (!bar || !actEl || !onceBtn || !sessBtn || !denyBtn) { resolve('deny'); return; }

      // The bar may have been reporting a fetch a moment ago; it is asking now.
      // Without this the question kept the working headline and read as
      // "Running fetch …" with Allow and Deny underneath it.
      const titleEl = document.getElementById('hc-perm-title');
      if (titleEl) titleEl.textContent = 'Allow HashCortX to';
      actEl.textContent = BADGE[action] || String(action).toUpperCase();
      actEl.className   = 'hc-perm-badge ' + action;
      // Nothing about a change is kept for the session, so it is not offered,
      // and what it will send is shown whole rather than cut to one line.
      sessBtn.hidden = ASKED_EVERY_TIME.has(action) || once;
      if (bareBtn) { bareBtn.hidden = !noScripts; bareBtn.style.display = noScripts ? '' : 'none'; }
      if (offBtn) { offBtn.hidden = !offline; offBtn.style.display = offline ? '' : 'none'; }
      sessBtn.style.display = sessBtn.hidden ? 'none' : '';
      if (bar.dataset) bar.dataset.action = action;
      // Long paths lose their middle, not their end: the filename is the part
      // a person recognises.
      // Characters that draw nothing are shown as codes, so what is asked about is what will run (js/text-safety.js).
      const T = window.HCTextSafety;
      const shown = T ? T.reveal(String(target || '')) : String(target || '');
      const given = T ? T.reveal(String(reason || '')) : String(reason || '');
      const hid = shown !== String(target || '') || given !== String(reason || '');
      // Where the command cannot be fenced in, that is said on a line of its own, and the reason wraps rather than being cut off.
      const exposed = action === 'shell' && !outside && limits();   // one asked about outside the sandbox says so itself (platform/tauri/outside.js)
      const quietly = offline && quiet ? 'It looks as if it needs no network: Allow once, no network runs it with the network closed.' : '';
      const said0 = !exposed ? given : given ? `${given}\n${exposed}` : exposed;
      const said = quietly ? (said0 ? `${said0}\n${quietly}` : quietly) : said0;
      // A command, and anything asked about every time, is shown whole, in a block that wraps and scrolls: its middle can be the part that matters.
      const whole = action === 'shell' || ASKED_EVERY_TIME.has(action) || once;
      if (tgtEl.classList) tgtEl.classList.toggle('whole', whole);
      if (rsnEl.classList) rsnEl.classList.toggle('whole', once || exposed || !!quietly);   // its lines kept: the reason, then the address decoded or what the system cannot fence
      tgtEl.textContent = !whole && shown.length > 96 ? shown.slice(0, 34) + ' … ' + shown.slice(-58) : shown;
      tgtEl.title = shown;
      rsnEl.textContent = hid ? `${said}${said ? ' ' : ''}This holds hidden characters, shown as codes.` : said;
      _asking = true;
      bar.classList.remove('working');
      bar.classList.add('open');

      function cleanup(choice) {
        _asking = false;
        _denyOpen = null;
        bar.classList.remove('open');
        // A fetch already running keeps the bar; otherwise it goes.
        paintBar();
        sessBtn.hidden = false;
        sessBtn.style.display = '';
        if (bareBtn) { bareBtn.hidden = true; bareBtn.style.display = 'none'; bareBtn.removeEventListener('click', onBare); }
        if (offBtn) { offBtn.hidden = true; offBtn.style.display = 'none'; offBtn.removeEventListener('click', onOffline); }
        if (bar.dataset) delete bar.dataset.action;
        onceBtn.removeEventListener('click', onOnce);
        sessBtn.removeEventListener('click', onSession);
        denyBtn.removeEventListener('click', onDeny);
        resolve(choice);
      }
      const onOnce    = () => cleanup('allow-once');
      const onSession = () => cleanup('allow-session');
      const onDeny    = () => cleanup('deny');
      const onBare    = () => cleanup('allow-noscripts');
      const onOffline = () => cleanup('allow-offline');
      _denyOpen = () => cleanup('stopped');   // answered by Stop, not by the person
      onceBtn.addEventListener('click', onOnce);
      sessBtn.addEventListener('click', onSession);
      denyBtn.addEventListener('click', onDeny);
      if (bareBtn && noScripts) bareBtn.addEventListener('click', onBare);
      if (offBtn && offline) offBtn.addEventListener('click', onOffline);
    });
  }

  // One decision at a time.
  //
  // There is exactly one permission dialog in the DOM, and both renderers above
  // bind listeners to its buttons and read its fields. Two overlapping requests
  // would share it: the second would overwrite the first's text, and a single
  // click would resolve both — the user approving one action and unknowingly
  // approving another they never saw.
  //
  // This became reachable the moment the agent started running tools in
  // parallel. Requests that need a decision queue here and are answered in
  // turn, which is also the only honest way to ask.
  let _chain = Promise.resolve();
  function _enqueue(task) {
    const next = _chain.then(task, task);
    // The chain must never break on a rejection, or every later request hangs.
    _chain = next.then(() => {}, () => {});
    return next;
  }

  // Does the path, as written, name somewhere inside the project root?
  //
  // Separators are levelled first: a Windows path arrives with backslashes and
  // this compared only forward ones, so on Windows nothing was ever recognised
  // as being in the project and every single action raised a dialog.
  function spelledInsideProjectRoot(target) {
    if (!_projectRoot || !target) return false;
    const level = (s) => String(s).replace(/\\/g, '/').replace(/\/+$/, '');
    const root = level(_projectRoot);
    const norm = level(target);
    return norm === root || norm.startsWith(root + '/');
  }

  // Returns true if the path really leads inside the current project root.
  //
  // The spelling is only the first half of the question. A symlink inside the
  // project is written exactly like a path inside the project and may lead
  // anywhere on the disk, so the spelling alone cannot decide it. The renderer
  // cannot resolve a link, so Rust is asked.
  //
  // Anything that cannot be answered falls through to the dialog rather than
  // being allowed or refused outright: the guard's job here is to decide whether
  // the user needs to see this, and "ask" is the safe answer to a question with
  // no answer.
  async function isInProjectRoot(target) {
    if (!spelledInsideProjectRoot(target)) return false;
    if (!HC.isTauri) return true; // browser build: nothing here can resolve a link
    try {
      return (await HC.invoke('fs_path_inside_root', { root: _projectRoot, path: target })) === true;
    } catch {
      return false;
    }
  }

  // Read-only actions inside the project root need no dialog — the user chose
  // that folder, and asking per file would make the agent unusable.
  //
  // Outside it, a read is NOT free and asks. "It only reads" is a fair
  // argument about the filesystem and a bad one about an agent whose whole
  // purpose is to send what it reads to a provider: whatever it reads can
  // leave in its next request. Write, patch, delete and shell are gated the
  // same way.
  const AUTO_APPROVE_IN_ROOT = new Set(['read', 'list', 'search', 'write', 'patch']);

  // What the app may read on its own, without a person having asked: reading
  // and listing only (allowedWithoutAsking).
  const QUIET_ACTIONS = new Set(['read', 'list']);

  // How much HashGentic may do without asking (js/code/permissions.js): Plan only, Manual,
  // Accept edits (the default, what AUTO_APPROVE_IN_ROOT is) or Auto. It
  // applies while a HashGentic run is going and only then, so nothing else in
  // the app, and nothing the person does themselves, is held to it. Every
  // mode leaves what Rust refuses as it is.
  let _mode = null;
  let _run = null;
  let _model = null;   // the run's model, asked for when a question says where a file would go
  let _facts = null;   // what the run's conversation holds (js/code/outward.js facts), asked for at each request
  const factsNow = () => { try { return _facts ? _facts() : null; } catch { return null; } };
  let _checks = null;
  const _planned = new Set();   // what Plan only refused in this run, so a refusal says it was that and not the person's no
  let _asker = '';   // the sub-agent whose step this is, named in its questions (js/code/delegate.js)

  /** Where what a file holds would go: the model's company, this computer, or the model in use when no run names one. */
  function goesTo() {
    let value = '';
    try { value = _model ? String(_model() || '') : ''; } catch { value = ''; }
    const cloud = /^cloud:([^:]+):/.exec(value);
    if (cloud) {
      const p = window.HCProviders && window.HCProviders.get && window.HCProviders.get(cloud[1]);
      return `What it holds would be sent to ${(p && p.label) || cloud[1]}.`;
    }
    return value ? 'What it holds would stay on this computer: the model runs here.' : 'What it holds would be sent to the model in use.';
  }
  const _offline = new Set();   // commands let through as a check, to be run with the network closed
  const modes = () => window.HCCodePermissions;
  const modeNow = () => {
    if (_mode === null) _mode = modes() ? modes().readMode() : 'edits';
    return _run ? _mode : 'edits';
  };
  /** What a command is judged with, in Auto and in Plan only: the project, this run, and where each place it names really leads. */
  const judged = (detail) => ({ ...detail, root: _projectRoot, run: _run, inside: isInProjectRoot, blocked: (p) => isHardBlocked('read', p), os: HC.code?.platform?.os });
  const freeInProject = (action) => (modes() ? modes().freeInProject(modeNow(), action) : AUTO_APPROVE_IN_ROOT.has(action));

  // Directory of a path, for coarse session grants.
  function parentDir(target) {
    const norm = String(target || '').replace(/\/+$/, '');
    const cut = norm.lastIndexOf('/');
    return cut > 0 ? norm.slice(0, cut) : norm;
  }

  // Scheme and host, with no path, query or fragment:
  // `https://example.com/a/b?q=1` → `https://example.com`.
  function originOf(url) {
    const s = String(url || '');
    const scheme = s.indexOf('://');
    if (scheme === -1) return '';
    const hostAt = scheme + 3;
    let end = s.length;
    for (const ch of ['/', '?', '#']) {
      const at = s.indexOf(ch, hostAt);
      if (at !== -1 && at < end) end = at;
    }
    // A scheme with no host grants nothing.
    return end > hostAt ? s.slice(0, end) : '';
  }

  // How far a session grant reaches.
  //
  // A fetch target is a URL, not a path, and taking its "containing folder"
  // was wrong in a way that got worse the shorter the URL was: an address with
  // no path at all has its last `/` inside `https://`, so granting one bare
  // domain for the session cut the scope back to `https:/` — and every https
  // address on the internet then matched it, silently, for the rest of the
  // session. The one thing the fetch dialog exists to stop is an address the
  // model chose carrying out what it has just read.
  //
  // A host is also what the dialog appears to be asking about, so this is what
  // the user thinks they are granting.
  function grantScope(action, target) {
    return action === 'fetch' ? originOf(target) : parentDir(target);
  }

  function hasSessionDirGrant(action, target) {
    const dirs = _sessionDirs.get(action);
    if (!dirs) return false;
    // A granted host covers that host and nothing else. Matched whole, not by
    // prefix, so `https://example.com` cannot also cover
    // `https://example.com.elsewhere.test`.
    if (action === 'fetch') {
      const origin = originOf(target);
      return !!origin && dirs.has(origin);
    }
    const norm = String(target || '').replace(/\/+$/, '');
    for (const dir of dirs) {
      if (norm === dir || norm.startsWith(dir + '/')) return true;
    }
    return false;
  }

  function addSessionDirGrant(action, target) {
    const scope = grantScope(action, target);
    // Nothing to grant — an unparseable target stays exact, so the next one
    // asks again rather than being covered by a scope that means nothing.
    if (!scope) return;
    if (!_sessionDirs.has(action)) _sessionDirs.set(action, new Set());
    _sessionDirs.get(action).add(scope);
  }

  /**
   * Tell the app which folder is open, and what the person has approved.
   *
   * This whole file decides those two things, and it is renderer code — so the
   * same decisions are kept in Rust as well, where they are a floor rather than
   * a convention (src-tauri/src/security/root_jail.rs). Everything below is
   * that half: the file commands refuse a path this has not opened or approved,
   * so a bug HERE does not open the whole disk.
   *
   * Failures are logged and swallowed. A grant that did not reach Rust makes
   * the command refuse, which is the safe direction, and there is nothing
   * useful to say to somebody who has just clicked Allow.
   */
  function quietly(what, run) {
    if (!HC.isTauri) return Promise.resolve();
    return run().catch((e) => {
      auditLog('boundary-failed', what, String((e && e.message) || e));
    });
  }

  /**
   * Carry an approval across to Rust, which is what actually lets the command
   * through. A shell command is not a path and has no boundary to cross.
   */
  function approvedInRust(action, target) {
    if (!isPathAction(action)) return Promise.resolve();
    return quietly('grant', () => HC.invoke('fs_grant_path', { path: target }));
  }

  HC.guard = {
    /** What a command's question says where the system cannot fence it in. */
    UNFENCED, UNFENCED_LINUX, FENCED_WINDOWS,
    /** Whether a command can be run with its network closed here. */
    closesNetwork: closes,
    // Set the current project root — all paths inside are auto-approved for safe actions. Resolves to the folder opened, or undefined if it could not be.
    setProjectRoot(path) {
      _projectRoot = path || null;
      // Pre-seed session so the agent never has to wait for a dialog within the project
      if (_projectRoot) {
        auditLog('allow-project-root', 'project', _projectRoot);
        return quietly('set-root', () => HC.invoke('fs_set_root', { path: _projectRoot }));
      }
      return quietly('clear-root', () => HC.invoke('fs_clear_root', {}));
    },

    clearProjectRoot() {
      _projectRoot = null;
      return quietly('clear-root', () => HC.invoke('fs_clear_root', {}));
    },

    /** The open project's folder, or null. */
    projectRoot() {
      return _projectRoot;
    },

    /** The mode HashGentic runs in: 'plan', 'ask', 'edits' or 'auto'. */
    mode() {
      if (_mode === null) _mode = modes() ? modes().readMode() : 'edits';
      return _mode;
    },

    /** Choose the mode. All but Auto are kept; Auto is for this session only. */
    setMode(mode) {
      if (!modes() || !modes().IDS.includes(mode)) return false;
      _mode = mode;
      modes().writeMode(mode);
      auditLog('mode', 'permissions', mode);
      return true;
    },

    /** A HashGentic run begins or ends: what it has done is counted from here, and the mode applies while it lasts. */
    beginRun({ model = null, facts = null } = {}) { _run = modes() ? modes().createRun() : null; _offline.clear(); _planned.clear(); _model = typeof model === 'function' ? model : null; _facts = typeof facts === 'function' ? facts : null; },
    endRun() { _run = null; _offline.clear(); _model = null; _facts = null; },

    /** Whether a command the guard let through unasked must run with the network closed; asked once per approval. */
    takeOffline(target) { return _offline.delete(target); },

    /** What the open project names for its own checks, for Auto. */
    setChecks(checks) { _checks = checks || null; },

    /** Whether a place is one the app protects, which no answer opens: a refusal says which kind of no it was. */
    isProtected(action, target) { return isHardBlocked(action, target); },

    /** The native side refused a command for a protected place: counted toward Auto asking about everything. */
    noteBlocked() { if (_run) _run.blocked(); },

    /**
     * Answer no to every question waiting: the one open now, and those queued
     * behind it, which are never shown. Called when a run is stopped, so an
     * Allow pressed afterwards cannot start what the stopped run asked for.
     */
    denyWaiting() {
      _generation++;
      if (_denyOpen) _denyOpen();
    },

    /**
     * For reading the app does on its own, such as the Symbols list: true
     * only for a read or a listing request() would allow with no question,
     * where the path really leads inside the open project and is not
     * protected. It never shows a question or a notice; whatever would
     * need one is left out by the caller instead.
     */
    /** Whether a command is too long to be asked about, and is refused before any question. */
    tooLong,
    /** Why an action is refused before any question, or ''. */
    whyRefused: (action, target) => whyRefused(action, target) || (_planned.has(`${action}::${target}`) ? `Plan only is on: ${action === 'shell' ? 'only a command that just reads is run' : 'nothing is changed'}, and the person was not asked. They chose it: do not try another way. Put it in your plan as a step instead.` : ''),
    /** What the run's conversation holds now (js/code/outward.js facts): neither, with no run. */
    holds: () => factsNow() || { untrusted: false, private: false },
    /** Name the sub-agent whose questions these are, until the function it returns is called. */
    asking(title) {
      const was = _asker;
      _asker = String(title || '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
      return () => { _asker = was; };
    },

    async allowedWithoutAsking(action, target) {
      if (!QUIET_ACTIONS.has(action) || isHardBlocked(action, target) || isSecret(action, target) || !(await isInProjectRoot(target))) return false;
      auditLog('allow-project-root', action, target);
      return true;
    },

      // Request permission for an action. Returns true if approved.
    async request(action, target, reason = '', detail = null) {
      // Hard-blocked — reject immediately, no dialog
      if (isHardBlocked(action, target)) {
        if (_run) _run.blocked();
        auditLog('deny-hard', action, target);
        HC.guard.notify(`Blocked: ${action} on protected path`, 'danger');
        return false;
      }

      if (whyRefused(action, target)) {
        if (_run) _run.blocked();
        auditLog('deny-long', action, String(target).slice(0, 200));
        HC.guard.notify(action === 'fetch' ? 'Refused: a web address too long, or carrying a key' : 'Refused: a command longer than 2,000 characters', 'danger');
        return false;
      }

      // A question from a sub-agent's step says which one is asking.
      if (_asker) reason = `Sub-agent: ${_asker}${reason ? `. ${reason}` : ''}`;

      // A file that usually holds keys is its own question, before anything is free.
      if (isSecret(action, target)) { reason = `This file usually holds keys. ${goesTo()}${reason ? ` (${reason})` : ''}`; action = 'read-secret'; }

      // A run that has read from outside and holds private material asks every time before it sends anything out (js/code/outward.js).
      const out = window.HCCodeOutward ? window.HCCodeOutward.judge(action, target, factsNow()) : null;
      const once = !!out || !!(detail && (detail.install || detail.destroys || detail.commit || detail.remote || detail.outside));   // an install, a command Undo cannot put back, a commit, and a push or pull are asked about every time too (js/code/permissions.js, js/code/git.js)
      if (out) reason = `${out.why}${action === 'fetch' ? `\n${window.HCCodeOutward.shownAddress(target)}` : ''}${reason ? `\n(${reason})` : ''}`;

      // Plan only: a command that only reads runs; every other change or command is refused, with no question (js/code/permissions.js planDecision).
      if (_run && _mode === 'plan' && !modes().PLAN_READS.has(action)) {
        const d = action === 'shell' && !once && detail
          ? await modes().planDecision(judged(detail)) : { auto: false };
        if (!d.auto) {
          _planned.add(`${action}::${target}`);
          auditLog('deny-plan', action, target);
          return false;
        }
        if (!_run.paused()) {
          auditLog('allow-plan', action, `${target} — ${d.why}`);
          _run.ran();
          return true;
        }
      }

      // Auto-approve read/list/search/write/patch inside the open project root —
      // the user already chose this folder. "Inside" means where the path really
      // leads, not how it is spelled, so a link out of the project still asks.
      if (!once && freeInProject(action) && await isInProjectRoot(target)) {
        auditLog('allow-project-root', action, target);
        if (_run && (action === 'write' || action === 'patch')) _run.wrote(target);
        return true;
      }

      // Auto: a command that only reads, or runs the project's own checks (js/code/permissions.js).
      if (!once && action === 'shell' && _run && _mode === 'auto' && detail && modes()) {
        const closable = closes();   // where a command can be run with the network closed (agent_sandbox.rs)
        const d = await modes().autoDecision({ ...judged(detail), checks: _checks, offline: closable });
        if (d.auto) {
          auditLog('allow-auto', action, `${target} — ${d.why}`);
          _run.ran();
          if (d.tier === 'check') _offline.add(target);
          return true;
        }
        if (d.paused && !_run.toldPaused) { _run.toldPaused = true; HC.guard.notify(d.why, 'info'); }
      }

      const key = `${action}::${target}`;

      // Everything from here can need the dialog, so it runs inside the queue —
      // and re-reads the session state on entry rather than before waiting.
      //
      // That re-read matters now the agent runs tools in parallel. Three reads
      // of the same folder arrive at once; all three would check for a grant,
      // find none, and queue a dialog. The user then answers "allow for
      // session" and is asked twice more for a folder they just granted.
      // Deciding on entry means a grant made while a request waited is honoured.
      const generation = _generation;
      return _enqueue(async () => {
        // Asked for before a Stop: the run that wanted it is over.
        if (generation !== _generation) {
          auditLog('deny-stopped', action, target);
          return false;
        }
        if (ASKED_EVERY_TIME.has(action) || once) {
          const offline = offersOffline(action, detail);
          const answer = await showDialog(action, target, reason, { once, outside: !!(detail && detail.outside), noScripts: !!(detail && detail.install && detail.npm), offline, quiet: offline && !reachesNetwork(detail.command, detail.args) });
          const allowed = answer === 'allow-once' || answer === 'allow-session' || answer === 'allow-noscripts' || answer === 'allow-offline';
          auditLog(answer === 'allow-noscripts' ? 'allow-noscripts' : answer === 'allow-offline' ? 'allow-offline' : allowed ? 'allow-once' : answer === 'stopped' ? 'deny-stopped' : 'deny', action, target);
          if (allowed && isPathAction(action)) await approvedInRust(action, target);   // this one path, this once
          return answer === 'allow-noscripts' ? 'no-scripts' : answer === 'allow-offline' ? 'offline' : allowed;   // the caller leaves the install scripts out, or closes the network
        }
        if (_session.has(key)) {
          const prev = _session.get(key);
          auditLog(prev, action, target);
          // Say so again: opening another project clears what Rust was told,
          // and this session's memory would otherwise outlive that.
          if (prev === 'allow') await approvedInRust(action, target);
          return prev === 'allow';
        }
        if (isPathAction(action) && hasSessionDirGrant(action, target)) {
          auditLog('allow-session-dir', action, target);
          // The folder was approved, but this exact path may be new, and Rust
          // approves paths one at a time on purpose.
          await approvedInRust(action, target);
          return true;
        }

        const offline = offersOffline(action, detail);
        const choice = await showDialog(action, target, reason, { offline, quiet: offline && !reachesNetwork(detail.command, detail.args) });
        if (choice === 'allow-offline') {   // this once, with the network closed; never kept for the session
          auditLog('allow-offline', action, target);
          if (_run) _run.answered();
          return 'offline';
        }
        // Stopped: no, this once, and not remembered, since the person did not answer.
        if (choice === 'stopped') {
          auditLog('deny-stopped', action, target);
          return false;
        }
        auditLog(choice, action, target);
        if (_run) { _run.answered(); if (choice !== 'deny' && ['write', 'patch', 'delete'].includes(action)) _run.wrote(target); }

        if (choice === 'allow-session') {
          _session.set(key, 'allow');
          // Grant the containing folder too, so the next file in it does not
          // re-ask. A shell command has no containing folder — it stays exact.
          if (isPathAction(action)) addSessionDirGrant(action, target);
          await approvedInRust(action, target);
          return true;
        }
        if (choice === 'deny') {
          _session.set(key, 'deny');
          return false;
        }
        // allow-once — don't remember
        await approvedInRust(action, target);
        return true;
      });
    },

    /**
     * Say that something the user allowed is now happening.
     *
     * Approving a fetch releases the request, and the page is then actually
     * retrieved — which takes as long as it takes. Nothing said so, so the
     * pause after clicking Allow read as the app hanging on the click. The bar
     * stays up and says what it is doing instead.
     *
     * Returns a handle; call done() when the work finishes. Overlapping jobs
     * are counted, so two fetches do not leave the bar up after one returns.
     */
    busy(label, action = 'fetch') {
      const job = { label: String(label || ''), action };
      _busy.push(job);
      paintBar();
      let settled = false;
      return {
        done() {
          if (settled) return;
          settled = true;
          const at = _busy.indexOf(job);
          if (at !== -1) _busy.splice(at, 1);
          paintBar();
        },
      };
    },

    // Clear all session-remembered permissions (allow-session / deny).
    // Does NOT affect the project-root auto-approval — only manually granted decisions.
    clearSession() {
      let count = _session.size;
      for (const dirs of _sessionDirs.values()) count += dirs.size;
      _session.clear();
      _sessionDirs.clear();
      auditLog('session-reset', 'permissions', `${count} session permission(s) cleared`);
      HC.guard.notify(`Session permissions reset (${count} cleared)`, 'info');
    },

    // Show a small toast notification in the app chrome
    notify(message, type = 'info') {
      const banner = document.getElementById('hc-guard-banner');
      if (!banner) return;
      banner.textContent = message;
      banner.className   = `hc-guard-banner hc-guard-banner--${type} open`;
      clearTimeout(banner._t);
      banner._t = setTimeout(() => banner.classList.remove('open'), 3200);
    },
  };
})();
