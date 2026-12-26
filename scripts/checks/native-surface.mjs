// ==============================================================
// Native surface checks
//
// ARCHITECTURE.md rule 1 says `src/platform/` is the only place allowed to
// touch `window.__TAURI__`. That was prose. This makes it a property.
//
// Every way the renderer can reach the machine goes through a Tauri command.
// This scans the source and asserts exactly which files may make one, so that
// adding an ungated native call to a mode file fails CI rather than shipping.
//
// It also pins the fact that 3D Forge and the other sandboxed modes reach the
// machine not at all — which the docs got wrong for a long time in the
// alarming direction, describing an unguarded native surface they do not have.
//
// Run with: npm run check:native
// ==============================================================
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const srcDir = join(root, 'src');

/** Files permitted to invoke a Tauri command, and why. */
const ALLOWED = new Map([
  ['platform/index.js', 'defines HC.invoke itself, opens a web link a person clicked in the system browser, plus the usage log, notch, saved-projects, ERP daily-backup and receipt bridges. Each takes a value and nothing else — no path, no options — and writes to a destination chosen in Rust, so a mode can use one without being able to aim it'],
  ['platform/tauri/guard.js', 'the Permission Guard; writes the audit log'],
  ['platform/tauri/undo.js', 'saves and restores what a file held before a change — no model can call it, every path starts with the user clicking Undo, and a restore still goes through fs_write_file and the denylist'],
  ['platform/tauri/save.js', 'writes an export to the disk — no model can call it, every path starts with the user clicking Export and naming a file in the native dialog, and the write still passes the denylist in export_write_file'],
  ['platform/tauri/hashgentic.js', 'the agent tools — every one gated by HC.guard.request first'],
  ['platform/tauri/keychain.js', 'one-time migration out of the old Keychain'],
  ['platform/tauri/provider-bridge.js', 'sends a chat or model-list request for the three providers whose servers refuse a web page. It names a provider and a route; the address is a fixed row in src-tauri/src/commands/provider.rs, so no caller can aim it at a host, path or header of its own'],
  ['platform/tauri/browser.js', 'HashGentic\'s link to the person\'s own Chrome, by command name: Settings connects Chrome and keeps the site list, and HashGentic\'s browser tool sends its steps. Every step is checked against the person\'s list in Rust (src-tauri/src/commands/browser) before it reaches Chrome'],
  ['js/code/film.js', 'HashGentic\'s film tools: looking at a film is asked of the Permission Guard as a read, and making one or its music as a write, before anything native is called; a chapter of the guide is text kept in the app and touches no file. Every folder and sound is checked again in Rust against the open project (src-tauri/src/film/mod.rs)'],
  ['js/code/tv.js', 'HashGentic\'s TV tool. What it may ask of a TV is a fixed list in src-tauri/src/tv, at an address of the home network only. The native side says which of it the person is asked about and does nothing until it is called again as approved, which this does only after the Permission Guard said yes'],
  ['js/code/skills.js', 'the names and guides of the skills in the open project and in the person\'s own folder. src-tauri/src/commands/skills.rs reads those folders and nothing else, only text, and never writes'],
  ['js/skill-files.js', 'the person\'s own skills, written, added and taken away from Settings, each by a click. No tool of any agent calls it, held by scripts/checks/skill-library.mjs. src-tauri/src/commands/skill_store.rs takes a name that cannot be a path, opens the folder picker itself, and writes in the one folder those skills are kept in; one taken away is moved, never erased'],
  ['js/code/office.js', 'Word and Excel files as lines. Reading one is asked for by the tool that calls it, as any read is, and a change is asked of the Permission Guard as a write before anything native is called. src-tauri/src/commands/office.rs opens only a file of those kinds that the open project\'s rules allow'],
  ['main.js', 'window geometry and lifecycle at boot'],
  ['js/app.js', 'checking whether a host resolves off-device before a request is allowed to leave, and opening a hardcoded ecosystem link in the browser'],
  ['core/rag/knowledge-base.js', 'embeds text with the model bundled in the binary. The command takes text and a kind and returns numbers — it reads no file, runs no process, and reaches no network; the CDN import it replaced is why semantic search never ran in any shipped build'],
  ['core/memory/map.js', 'asks whether the bundled embedding model loaded, and turns the facts already on this machine into vectors so they can be placed by meaning. Both commands take text or nothing and return numbers or a boolean — no file, no process, no network — and the text is the memory the user is looking at, which never leaves the app'],
  ['modes/code/mode.js', 'the Coder terminal and file pickers'],
  ['js/code/host-tools.js', 'asks once a session which programs of a fixed list of names are installed. The native side looks for files on the search path and returns names only, never a path; it runs nothing, reads no file, and ignores any name not on its own list'],
  ['core/settings/local-model.js', 'reads which operating system this is, so step one shows the right install instructions instead of handing a Windows user a curl command; and opens the one download page in the real browser. The command takes no argument, and the URL is a fixed string in index.html that no code writes — no model reaches either'],
]);

/**
 * Files that must reach the machine NOT AT ALL.
 *
 * None of these can touch a real file on its own, which is why none needs the
 * guard — and why an HC.invoke appearing in one is a change worth stopping to
 * look at.
 *
 * These modes do save exports to the disk, through HC.save. That is deliberate
 * and it is not a hole in this rule: the write lives in platform/tauri/save.js
 * behind a native dialog the user answers, so the destination is theirs rather
 * than the mode's, and the bytes still pass the denylist in Rust.
 */
const MUST_BE_SANDBOXED = [
  'modes/forge/mode.js',
  'modes/finance/mode.js',
  'modes/agent-maker/mode.js',
  'modes/systems/mode.js',
  'modes/sandbox/mode.js',
  'js/rag-search.js',
  'js/agent-context.js',
  'js/agent-policy.js',
  'js/export-format.js',
  'js/power.js',
];

// `typeof window.__TAURI__ !== "undefined"` asks whether the app is running in
// Tauri. It reads nothing and calls nothing, so it is not a native call.
const FEATURE_DETECT = /typeof\s+window\.__TAURI(?:_INTERNALS)?__\s*(?:!==|===)/g;
const NATIVE_CALL = /(?:HC|window\.HC)\??\.\s*invoke\s*\(|__TAURI__\s*\.\s*\w|__TAURI_INTERNALS__\s*\.\s*invoke/g;

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    if (entry === 'vendor') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (entry.endsWith('.js')) out.push(full);
  }
  return out;
}

function nativeCallCount(source) {
  const withoutDetects = source.replace(FEATURE_DETECT, '');
  return (withoutDetects.match(NATIVE_CALL) || []).length;
}

let pass = 0, fail = 0;
function check(label, condition, detail = '') {
  if (condition) { pass++; console.log(`  ok    ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`); }
}

const files = walk(srcDir).sort();
const callers = new Map();
for (const file of files) {
  const rel = relative(srcDir, file).split('\\').join('/');
  const n = nativeCallCount(readFileSync(file, 'utf8'));
  if (n > 0) callers.set(rel, n);
}

console.log('\nOnly known files may reach the machine:');
for (const [rel, n] of callers) {
  check(`${rel} (${n}) is an approved caller`, ALLOWED.has(rel),
    'if this is deliberate, add it to ALLOWED with the reason it is safe');
}

console.log('\nThese modes reach the machine not at all:');
for (const rel of MUST_BE_SANDBOXED) {
  const n = callers.get(rel) || 0;
  check(`${rel}`, n === 0, `${n} native call(s) — it must go through the Permission Guard`);
}

console.log('\nThe agent tools are gated:');
{
  // Every HC.code.* tool must ask the guard before invoking anything. This is
  // the single most important line in the app: it is what stands between a
  // language model and the disk.
  // Per method, not per file. Counting the whole file compares two totals,
  // which passes a file holding five guarded calls and five unguarded ones —
  // and fails a method that legitimately reaches Rust twice behind one
  // question, which is what reading a PDF does: ask once, then either read the
  // bytes or read the text. What matters is that no method touches Rust
  // without having asked, and that is what this reads.
  const hashgentic = readFileSync(join(srcDir, 'platform', 'tauri', 'hashgentic.js'), 'utf8');
  const methods = [...hashgentic.matchAll(
    /\n    (?:async )?([A-Za-z]\w*)\((?:[^)]*)\)\s*\{([\s\S]*?)\n    \},/g,
  )];
  check(`the tool methods are readable (${methods.length} found)`, methods.length > 5);
  let unguarded = 0;
  for (const [, name, body] of methods) {
    if (!/HC\.invoke\(/.test(body)) continue;
    // allowedWithoutAsking is the guard's own answer too, for what the app
    // reads on its own: it allows no more than request() allows unasked.
    const asks = /HC\.guard\.(?:request|allowedWithoutAsking)\(/.test(body);
    if (!asks) {
      unguarded++;
      check(`${name}() reaches Rust without asking first`, false,
        'every tool must call HC.guard.request (or allowedWithoutAsking) before HC.invoke');
    }
  }
  // The film tools live in a file of their own and are held to the same; only
  // the guide, which reads nothing but text kept in the app, asks nothing.
  const film = readFileSync(join(srcDir, 'js', 'code', 'film.js'), 'utf8');
  const makers = [...film.matchAll(/\n  async function (\w+)\([^)]*\) \{([\s\S]*?)\n  \}/g)].filter(([, name, body]) => name !== 'guide' && /HC\.invoke\(/.test(body));
  check(`every film tool that reaches Rust asks the guard first (${makers.length} found)`,
    makers.length === 3 && makers.every(([, , body]) => { const asks = body.indexOf('HC.guard.request('); return asks > 0 && asks < body.indexOf('HC.invoke('); }));
  if (unguarded === 0) {
    check('every tool method asks the guard before it reaches Rust', true);
  }
}

console.log('\nEvery command the renderer calls is registered, and every registered command is called:');
{
  // Two failures this catches, both of which look like working code.
  //
  // A name the renderer invokes that Rust never registered fails at runtime
  // inside a catch, so the feature behind it simply stops happening — this
  // repo's oldest defect, in its native form.
  //
  // A command registered with nothing calling it is the reverse: an entry
  // point into the machine that exists for no reason. Each one is reachable
  // from the renderer, so a dead one is attack surface with no feature paying
  // for it.
  const lib = readFileSync(join(root, 'src-tauri', 'src', 'lib.rs'), 'utf8');
  const handler = /generate_handler!\s*\[([\s\S]*?)\]/.exec(lib)?.[1] || '';
  const registered = new Set(
    handler.split('\n')
      .map((line) => line.replace(/\/\/.*$/, '').trim().replace(/,$/, ''))
      .filter((name) => /^[a-z_][a-z0-9_]*$/.test(name)),
  );
  check('lib.rs registers a command list', registered.size > 0);

  const invoked = new Map(); // name → the file that calls it
  for (const file of files) {
    const rel = relative(srcDir, file).split('\\').join('/');
    for (const m of readFileSync(file, 'utf8').matchAll(/invoke\(\s*['"]([^'"]+)['"]/g)) {
      // `plugin:` names belong to a Tauri plugin and are granted in
      // src-tauri/capabilities/default.json, not in generate_handler!.
      if (!m[1].startsWith('plugin:')) invoked.set(m[1], rel);
    }
  }

  for (const [name, where] of invoked) {
    check(`${name} is registered (called from ${where})`, registered.has(name),
      'the invoke would reject at runtime and the feature behind it would stop happening');
  }

  /**
   * Registered commands with no caller in the renderer, and why each one stays.
   *
   * Anything not listed here and not called is a live entry point into the
   * machine that nothing uses. Delete it rather than adding it below.
   */
  const REGISTERED_WITHOUT_A_CALLER = new Map([
    // Empty, and worth keeping that way. embed_available sat here for a while:
    // the command existed so the UI could say whether the bundled model had
    // loaded, and no UI ever asked — so semantic search degraded to keyword
    // search with nothing on screen admitting it. The memory map asks now, and
    // says which layout it is actually drawing.
  ]);
  for (const name of registered) {
    if (invoked.has(name)) continue;
    check(`${name} is registered without a caller for a stated reason`,
      REGISTERED_WITHOUT_A_CALLER.has(name),
      'nothing calls it — remove it from generate_handler! rather than leaving the renderer an entry point nobody uses');
  }
  // And the list must not outlive its entries.
  for (const name of REGISTERED_WITHOUT_A_CALLER.keys()) {
    check(`${name} is still uncalled, as recorded`, registered.has(name) && !invoked.has(name),
      'it is called now, or gone — remove the entry');
  }
}

console.log('\nThe guard is shown the whole action, not half of it:');
{
  // A shell command's working directory is chosen by the model and decides
  // what every relative path in that command means. The dialog used to show
  // only the command, so approving `rm output.o` said nothing about which
  // folder was about to lose a file. Loading the REAL hashgentic.js and
  // recording what the guard is handed is the only way to check that.
  const asked = [];
  const sandbox = {
    console,
    HC: {
      isTauri: true,
      guard: { request: (action, target, reason) => { asked.push({ action, target, reason }); return Promise.resolve(true); } },
      invoke: () => Promise.resolve({ stdout: '', stderr: '', code: 0 }),
      undo: { capture: () => Promise.resolve(null), seal: async () => {} },
    },
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(readFileSync(join(srcDir, 'platform', 'tauri', 'hashgentic.js'), 'utf8'),
    sandbox, { filename: 'hashgentic.js' });

  await sandbox.HC.code.shellRun('rm', ['output.o'], '/Users/x/other-project', 'cleaning up');
  const withCwd = asked.at(-1);
  check('a shell request names the folder the command will run in',
    withCwd?.target.includes('/Users/x/other-project'),
    `the user was asked to approve "${withCwd?.target}" with no mention of where`);
  check('and still names the command itself',
    withCwd?.target.startsWith('rm output.o'), withCwd?.target);

  await sandbox.HC.code.shellRun('npm', ['test'], null, '');
  check('a command with no folder of its own is unchanged',
    asked.at(-1)?.target === 'npm test', asked.at(-1)?.target);

  // Reading a web page is a network call whose address the model chose, made
  // by the mode that can read every file in the project. Chat does it without
  // asking; here that would be a way for anything just read to leave inside a
  // query string.
  sandbox.window._H = { runOneTool: () => Promise.resolve('{}') };
  const before = asked.length;
  await sandbox.HC.code.TOOL_DEFINITIONS
    .find((t) => t.name === 'fetch_url')
    .fn({ url: 'https://example.com/page' });
  const fetchAsk = asked.slice(before).find((a) => a.action === 'fetch');
  check('reading a web page asks first', !!fetchAsk,
    'a URL the model chose can carry what it just read off the machine');
  check('and the dialog names the address',
    fetchAsk?.target === 'https://example.com/page', fetchAsk?.target);
}

console.log('\nEvery tool Coder hands to chat is a tool chat has:');
{
  // `runOneTool` answers an unknown name with {"error": "Unknown tool: x"},
  // which the model reads as a failure and works around. So a delegated tool
  // whose name drifts does not break loudly — the feature just stops being
  // available, which is this repo's oldest defect wearing a new hat.
  const hashgentic = readFileSync(join(srcDir, 'platform', 'tauri', 'hashgentic.js'), 'utf8');
  const app = readFileSync(join(srcDir, 'js', 'app.js'), 'utf8');

  const delegated = [...hashgentic.matchAll(/viaChatTool\(\s*'([a-z_]+)'/g)].map((m) => m[1]);
  check('Coder delegates at least one tool to chat', delegated.length > 0);

  const table = /const AGENT_TOOLS = \{([\s\S]*?)\n  \};/.exec(app)?.[1] || '';
  const chatTools = new Set(
    [...table.matchAll(/^ {4}([a-z_]+): \{/gm)].map((m) => m[1]),
  );
  check('chat exposes a tool table to compare against', chatTools.size > 0);

  for (const name of delegated) {
    check(`${name} exists in chat's AGENT_TOOLS`, chatTools.has(name),
      'runOneTool would answer "Unknown tool" and the model would route around it');
  }
}

console.log('\nThe guard itself is reachable:');
{
  const guard = readFileSync(join(srcDir, 'platform', 'tauri', 'guard.js'), 'utf8');
  check('the guard denies by default when its dialog is missing',
    /resolve\('deny'\)/.test(guard),
    'a missing dialog element must refuse, never silently allow');
}

// ── Every argument name a call passes is one the command takes ───────────
//
// Tauri renames a command's arguments across the bridge: a Rust parameter
// written `on_chunk` is `onChunk` in JavaScript. Passing the Rust spelling
// does not fail loudly, and what happens next depends only on whether the
// parameter is optional:
//
//   required → the call is rejected outright. Coder's shell streamed through
//              `shell_run_stream` with `on_chunk`, so every command the agent
//              ran came back "missing required key onChunk" — the terminal
//              worked and the agent's shell did not.
//   optional → Tauri sees nothing, uses None, and the call SUCCEEDS with the
//              argument dropped. `fs_grep` took `file_ext` that way, so the
//              extension filter was silently ignored and grep searched
//              everything, for as long as it has existed.
//
// The second is the one worth a check: it produces no error anywhere, and the
// feature simply is not applied.
console.log('\nEvery argument a call passes is one the command takes:');
{
  const cmdDir = join(root, 'src-tauri', 'src', 'commands');
  const rustSrc = readdirSync(cmdDir)
    .filter((f) => f.endsWith('.rs'))
    .map((f) => readFileSync(join(cmdDir, f), 'utf8'))
    .join('\n');
  // Rust: `pub fn name(a: T, b_c: U, …)` up to the closing paren — and
  // `pub async fn`, which is how every command that can take a while is
  // written, so that it does not hold the window while it runs.
  const params = new Map();
  for (const m of rustSrc.matchAll(/pub (?:async )?fn ([a-z0-9_]+)\s*\(([^)]*)\)/g)) {
    // A leading underscore marks an unused parameter; Tauri's name for it
    // drops the underscore, so this does too.
    params.set(m[1], new Set(
      [...m[2].matchAll(/(?:^|,)\s*([a-z0-9_]+)\s*:/g)].map((p) => p[1].replace(/^_+/, '')),
    ));
  }
  check(`the Rust commands declare their parameters (${params.size} functions)`, params.size > 0);

  const camel = (s) => s.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
  let checked = 0, bad = 0;
  for (const file of files) {
    const src = readFileSync(file, 'utf8');
    for (const call of src.matchAll(/invoke\(\s*['"]([a-z0-9_]+)['"]\s*,\s*\{([^}]*)\}/g)) {
      const [, name, argBlock] = call;
      const takes = params.get(name);
      if (!takes) continue;                       // plugin call, or not ours
      const passed = [...argBlock.matchAll(/(?:^|,)\s*([A-Za-z0-9_]+)\s*(?::|,|$)/g)]
        .map((a) => a[1]);
      for (const arg of passed) {
        checked++;
        // Accept the JavaScript spelling. The Rust spelling is the bug.
        if (takes.has(arg) && camel(arg) !== arg) {
          bad++;
          check(`${name}({ ${arg} }) uses the Rust spelling`, false,
            `Tauri exposes this parameter as "${camel(arg)}" — passing "${arg}" means it never arrives`);
        } else if (!takes.has(arg) && !takes.has(arg.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase()))) {
          bad++;
          check(`${name}({ ${arg} }) is not a parameter of ${name}`, false,
            `${name} takes: ${[...takes].map(camel).join(', ') || '(nothing)'}`);
        }
      }
    }
  }
  if (bad === 0) check(`every argument name reaches its command (${checked} checked)`, true);
}

// A page dialog cannot ask the desktop app's user anything. The dialog
// plugin replaces confirm() with an async function, and a promise is truthy,
// so `if (confirm(...))` goes ahead before an answer exists, and the
// capability set does not grant the plugin's confirm, so no question is even
// shown. prompt() is not replaced, and on macOS the web view answers it with
// null. Every question goes through the app's own dialog (_H.themedConfirm,
// themedPrompt, themedAlert). The one exception is app.js's own fallback for
// when that dialog's markup is missing, which never happens in the app.
console.log('\nEvery question is asked in the app\'s own dialog:');
{
  const DIALOG = /(?<![\w$.])(?:window\.)?(alert|confirm|prompt)\s*\(/;
  const FALLBACK = /if \(!terminalAlertOverlay\)|^\s*window\.alert\(message\);$|^\s*if \(confirm\) return Promise\.resolve\(window\.confirm\(message\)\);$/;
  const found = [];
  for (const file of files) {
    const rel = relative(srcDir, file).split('\\').join('/');
    readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      if (/^\s*(\/\/|\*)/.test(line)) return;
      const m = DIALOG.exec(line);
      if (!m) return;
      const before = line.slice(0, m.index);
      if ((before.match(/["'`]/g) || []).length % 2) return;            // inside text
      if (rel === 'js/app.js' && FALLBACK.test(line)) return;
      found.push(`${rel}:${i + 1} ${m[1]}()`);
    });
  }
  check('no code asks with alert(), confirm() or prompt()', found.length === 0, found.join(', '));
  const app = readFileSync(join(srcDir, 'js/app.js'), 'utf8');
  const bridge = app.slice(app.indexOf('window._H = {'));
  check('the app publishes its own dialogs to the modes',
    ['themedAlert', 'themedConfirm', 'themedPrompt'].every((n) => new RegExp(`\\n\\s+${n},`).test(bridge)));
}

console.log('\nThe window does not wait for a file:');
{
  // A command written without `async` runs on the window's own thread. These
  // are the ones that may: each is over in an instant however slow the disk or
  // large the file, or has to be there. Any other has to hand its work over
  // (off_main, reading and changing in src-tauri/src/commands/mod.rs).
  const QUICK = {
    'audit.rs': 'audit_log_append audit_log_read', 'usage_log.rs': 'usage_log_append', 'notch.rs': 'notch_activity_post',   // a line added, in the order they come, and a capped read
    'browser/mod.rs': 'browser_connect browser_disconnect browser_end browser_extension_show browser_site_check browser_sites_save browser_status browser_stop',
    'embed.rs': 'embed_available', 'env_names.rs': 'env_names', 'provider.rs': 'provider_request_cancel', 'shell.rs': 'shell_cancel shell_platform',
    'fs.rs': 'fs_clear_root fs_grant_path fs_path_inside_root fs_set_root',   // which folder is open, settled before the next command is judged
    'forge_projects.rs': 'forge_projects_read forge_projects_write', 'erp_backup.rs': 'erp_backup_write erp_backups_reveal', 'receipt.rs': 'receipt_open', 'swarm_site.rs': 'swarm_site_open',   // one small file of the app's own
    'keychain.rs': 'keychain_delete keychain_retrieve_bundle',   // the system may ask the person first
  };
  const dir = join(root, 'src-tauri', 'src', 'commands'), found = {};
  const files = (d, under = '') => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? files(join(d, f), `${under}${f}/`) : f.endsWith('.rs') ? [`${under}${f}`] : []));
  for (const f of files(dir)) { const names = [...readFileSync(join(dir, f), 'utf8').matchAll(/#\[tauri::command\]\s*(?:#\[[^\]]*\]\s*|\/\/[^\n]*\n\s*)*pub fn (\w+)/g)].map((m) => m[1]).sort(); if (names.length) found[f] = names.join(' '); }
  for (const f of new Set([...Object.keys(QUICK), ...Object.keys(found)])) check(`${f}: only its quick commands run on the window's thread`, found[f] === QUICK[f], `there: ${found[f] || 'none'}; allowed: ${QUICK[f] || 'none'}`);
}

console.log(`\n${pass} passed, ${fail} failed  (native surface)`);
process.exit(fail ? 1 : 0);
