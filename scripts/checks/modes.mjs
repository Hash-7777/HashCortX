// ==============================================================
// Mode contract — checks
//
// A mode is a folder. src/modes/<id>/ holds its behaviour in mode.js, its look
// in mode.css and its markup in panel.html; the manifest names it once, and
// the loader turns that name into the tags and the markup index.html used to
// carry by hand.
//
// It was not always. Adding a mode meant four edits to index.html — a <link>,
// a <script>, a tab button, and a couple of hundred lines of markup — plus an
// entry in two check files. Six places, none of which knew about the others,
// and a mode missing one of them registered perfectly and then did nothing
// when clicked. The failure is always silent, because every piece is optional
// as far as the browser is concerned.
//
// So the contract is stated here:
//
//   1. The folders and the manifest agree, in both directions.
//   2. A mode registers itself under the same id as its folder.
//   3. Every registration is complete.
//   4. Every mode can be opened, every tab opens something, and each mode
//      carries its own tab button.
//   5. Every skin class a mode claims is one a stylesheet acts on.
//   6. Every panel has a host element to be inserted into.
//   7. RATCHET — how many SHARED files still name each mode. This is the
//      number that says whether adding a mode is a one-folder job. It may
//      fall and never rise.
//
// Run with: npm run check:modes
// ==============================================================
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { modes as manifestModes, stylesheets, panelMarkup } from './lib/page-assets.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = join(here, '..', '..', 'src');
const read = (f) => readFileSync(join(srcDir, f), 'utf8');
const html = read('index.html');

let pass = 0, fail = 0;
function check(label, condition, detail = '') {
  if (condition) { pass++; console.log(`  ok    ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`); }
}

const MODES = manifestModes(srcDir);
const MANIFEST = MODES.map((m) => m.id);

// ── 1. The folders and the manifest agree ────────────────────────────────
//
// Both directions, because each failure is different and each is silent. A
// folder missing from the manifest is a mode that never loads. A manifest
// entry with no folder is two 404s at boot and a tab that does nothing.
console.log('\nThe manifest and the folders agree:');
{
  const folders = readdirSync(join(srcDir, 'modes'), { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();

  check('the manifest lists modes', MANIFEST.length > 0, 'MANIFEST is empty or unreadable');
  check('every folder is in the manifest',
    folders.every((f) => MANIFEST.includes(f)),
    folders.filter((f) => !MANIFEST.includes(f)).join(', ') + ' — will never load');
  check('every manifest entry has a folder',
    MANIFEST.every((id) => folders.includes(id)),
    MANIFEST.filter((id) => !folders.includes(id)).join(', '));

  for (const id of MANIFEST) {
    for (const file of ['mode.js', 'mode.css', 'panel.html']) {
      check(`${id}/${file}`, existsSync(join(srcDir, 'modes', id, file)));
    }
  }
}

// ── 1b. Every panel has somewhere to go ──────────────────────────────────
//
// The panels were not all in one place: Finance and Sandbox were inside #app,
// four were inside #mainApp, and Coder was a direct child of <body>. Those are
// different stacking and layout contexts. A host that no longer exists means
// insertAdjacentHTML throws, the mode is skipped, and its tab does nothing.
console.log('\nEvery panel has a host element to go into:');
for (const { id, host } of MODES) {
  if (host === 'body') { check(`${id} → body`, true); continue; }
  check(`${id} → ${host}`, html.includes(`id="${host.slice(1)}"`),
    'no such element in index.html — the panel would never be inserted');
}

// A mode on the page itself is layered above #mainApp, and #mainApp, being
// fixed, layers everything inside it as one. A confirm, alert or prompt kept
// in there opens beneath such a mode, and the action waiting on it never
// finishes. So the shared dialogs sit on the page too, above every mode.
console.log('\nThe shared dialogs open above every mode:');
{
  const boot = read('boot.js');
  const overlaysHost = (/\{\s*file:\s*'\/core\/overlays\/panel\.html',\s*host:\s*'([^']+)'/.exec(boot) || [])[1];
  const onPage = MODES.filter((m) => m.host === 'body');
  check('the dialogs go on the page when any mode does', !onPage.length || overlaysHost === 'body',
    `the dialogs go into ${overlaysHost}, beneath ${onPage.map((m) => m.id).join(', ')}`);
  const zOf = (file, selector) => {
    const css = read(file);
    const at = css.indexOf(`${selector} {`);
    const block = at < 0 ? '' : css.slice(at, css.indexOf('}', at));
    return Number((/z-index:\s*(\d+)/.exec(block) || [])[1]);
  };
  const settingsHost = (/\{\s*file:\s*'\/core\/settings\/panel\.html',\s*host:\s*'([^']+)'/.exec(boot) || [])[1];
  check('Settings opens above every mode, HashGentic included', !onPage.length || settingsHost === 'body',
    `Settings go into ${settingsHost}, beneath ${onPage.map((m) => m.id).join(', ')}, which open them`);
  const dialog = zOf('css/modals.css', '.terminal-alert-overlay');
  for (const { id } of onPage) {
    const wrap = zOf(`modes/${id}/mode.css`, `#${id === 'code' ? 'coder' : id}-mode-wrap`);
    check(`and above ${id}`, dialog > 0 && wrap > 0 && dialog > wrap, `dialog ${dialog}, ${id} ${wrap}`);
  }
}

// A mode is mounted again every time it is opened. Wiring its buttons again
// each time gives every button a second handler, and a button that toggles
// something then toggles it twice and seems to do nothing.
console.log('\nA mode opened again is not wired again:');
{
  const code = read('modes/code/mode.js');
  const mount = code.slice(code.indexOf('    function mount() {'), code.indexOf('    function remount() {'));
  check('HashGentic wires its panel once, however often it is opened',
    /if \(setUp\) \{[^}]*return; \}\s*setUp = true;\s*wireDom\(\);/.test(mount) && (mount.match(/wireDom\(\)/g) || []).length === 1);
}

// The chat once took on a look of its own in coding mode. HashGentic covers the
// chat and hides it, so a rule for the chat in that mode is one nobody sees.
console.log('\nThe chat is out of sight while HashGentic is open:');
{
  const code = read('modes/code/mode.js');
  check('HashGentic hides the chat and gives it no class of its own',
    /bodyClass:\s*"coder-mode",\s*appClass:\s*null/.test(code) && /body\.coder-mode #app \{ display: none; \}/.test(read('modes/code/mode.css')));
  check('opening a mode takes the last one\'s classes off the chat first', /destroyRegisteredModes\(tab\);\s*clearModeClasses\(\);/.test(read('js/app.js')));
  const styled = stylesheets(srcDir).filter((f) => /\.app\.code-mode\b/.test(read(f)));
  check('so no stylesheet styles the chat in coding mode', !styled.length, styled.join(', '));
}

// ── 2 & 3. Registration: present, complete, and under the right id ───────
//
// The id a mode registers itself under is what setTab() looks up. If it drifts
// from the folder name, the files load and the tab still does nothing — the
// exact failure this whole layout exists to make impossible.
const REQUIRED_KEYS = ['label', 'bodyClass', 'appClass', 'fullscreen', 'btnId', 'mount', 'destroy'];
const registrations = new Map();

console.log('\nEvery mode registers itself, completely, under its own id:');
for (const id of MANIFEST) {
  const src = read(`modes/${id}/mode.js`);
  const m = src.match(
    new RegExp(`_registeredModes[^\\n]*\\)\\[["']${id}["']\\]\\s*=\\s*\\{([\\s\\S]*?)\\n\\s*\\};`)
  );
  if (!m) {
    check(`${id} registers under "${id}"`, false,
      'no registration with this id — the folder name and the registered id must match');
    continue;
  }
  check(`${id} registers under "${id}"`, true);

  const body = m[1];
  const keys = [...body.matchAll(/^\s*([a-zA-Z]+)\s*:/gm)].map((k) => k[1]);
  const value = (key) => (body.match(new RegExp(`\\b${key}\\s*:\\s*([^,\\n]+)`)) || [])[1]
    ?.trim().replace(/^["']|["'],?$/g, '');
  registrations.set(id, { btnId: value('btnId'), bodyClass: value('bodyClass'), appClass: value('appClass') });

  const missing = REQUIRED_KEYS.filter((k) => !keys.includes(k));
  check(`${id} declares ${REQUIRED_KEYS.length} keys`, missing.length === 0, `missing ${missing.join(', ')}`);
}

// A mode that fails to open is not a failed request, and a person without 3D
// graphics is told so in words rather than by the renderer's own error.
console.log('\nA mode that cannot open says so plainly:');
{
  const app = read('js/app.js');
  check('the error box takes a heading, "Request failed" unless told otherwise', /function showError\(err, title = "Request failed"\)/.test(app) && /<b>\$\{escapeHtml\(title\)\}<\/b>/.test(app));
  check('a mode that cannot open is headed so, and missing 3D graphics is said in words', /failed to open: \$\{\/webgl\/i\.test\([^)]*\)\) \? "it needs 3D graphics/.test(app) && /, "Could not open"\);/.test(app));
  check('the heading stands above the message, and the close mark is drawn and centred in its box', /\.error-banner b \{[^}]*grid-column: 1/.test(read('css/modes.css')) && /\.error-banner \.error-close \{[^}]*place-items: center/.test(read('css/modes.css')) && /class="error-close"[^>]*>\$\{REMOVE_SVG\}<\/button>/.test(read('js/app.js')) && !/error-close[^`]*&times;/.test(read('js/app.js')));
}

// ── 4. Reachable, in both directions ─────────────────────────────────────
console.log('\nEvery mode can be opened, and every tab opens something:');
{
  // The shell holds one tab button — Chats. Every other one lives in its own
  // mode's panel.html, inside a <template data-mode-tab>, and is lifted into
  // the strip at boot.
  const allMarkup = html + '\n' + panelMarkup(srcDir);
  const buttons = new Map(
    [...allMarkup.matchAll(/<button[^>]*\bdata-tab="([^"]+)"[^>]*\bid="([^"]+)"/g)].map((m) => [m[1], m[2]])
  );
  const CHAT_TABS = new Set(['chats']);

  for (const [id, reg] of registrations) {
    check(`${id} has a tab button`, buttons.has(id), 'no [data-tab] button in its panel.html');
    const own = read(`modes/${id}/panel.html`);
    check(`${id} owns its tab button`,
      /<template[^>]*data-mode-tab/.test(own) && own.includes(`data-tab="${id}"`),
      'the button that opens this mode is not in its own panel.html');
    if (buttons.has(id)) {
      check(`${id} btnId matches its button`, reg.btnId === buttons.get(id),
        `registration says "${reg.btnId}", markup says "${buttons.get(id)}"`);
    }
  }
  for (const [tab, btnId] of buttons) {
    check(`tab "${tab}" (${btnId}) leads somewhere`,
      registrations.has(tab) || CHAT_TABS.has(tab),
      'no registered mode and not a chat tab');
  }
}

// ── 5. Skin classes are real ─────────────────────────────────────────────
//
// setTab() adds bodyClass and appClass and trusts CSS somewhere to act on
// them. When nothing does, the mode's JS runs perfectly and the mode looks
// wrong — the hardest version of this to find, because the behaviour is fine.
console.log('\nEvery skin class a mode claims exists in a stylesheet:');
{
  const allCss = stylesheets(srcDir).map(read).join('\n');
  for (const [id, reg] of registrations) {
    for (const key of ['bodyClass', 'appClass']) {
      const cls = reg[key];
      if (!cls || cls === 'null') continue;
      check(`${id} ${key} .${cls}`, allCss.includes(`.${cls}`), 'no stylesheet mentions it');
    }
  }
}

// ── 6. THE RATCHET — how far a mode leaks into shared files ──────────────
//
// The real cost of a mode is not its own size. It is how many files that
// belong to nobody have to know its name.
//
// The stylesheets, the scripts and the markup have all left index.html. What
// still names a mode is the manifest (which is the point), its tab button in
// index.html, the mode-switching special cases in app.js, its accent block in
// vars.css — and, for Coder and Forge, the extra cases the shared stylesheets
// carry because both grew out of the chat view.
//
// The goal for every mode is 1: named once, in the manifest.
const SHARED_FILES = [
  'index.html', 'main.js', 'js/app.js', 'modes/manifest.js',
  'css/vars.css', 'css/base.css', 'css/main.css', 'css/modes.css',
  'css/tabs.css', 'css/sidebar.css', 'css/composer.css', 'css/modals.css',
  'styles.css',
];

//
// One caveat, stated rather than hidden: this counts the mode's id as a word,
// so "code" and "sandbox" also match ordinary English in UI copy — "Code
// interpreter (Python sandbox)" is a sentence, not a coupling. Their numbers
// are therefore higher than their real coupling. The metric is still worth
// having, because it moves in the right direction for the right reasons and it
// cannot be made to go up by accident.
const LEAK_BUDGET = {
  'code': 9,
  'forge': 6,
  'finance': 3,
  'agent-maker': 3,
  'sandbox': 2,
  'systems': 2,
};

console.log('\nShared files naming a mode go down, never up:');
{
  check('every mode has a recorded budget',
    MANIFEST.every((id) => id in LEAK_BUDGET),
    MANIFEST.filter((id) => !(id in LEAK_BUDGET)).join(', '));
  check('every recorded budget is for a mode that exists',
    Object.keys(LEAK_BUDGET).every((id) => MANIFEST.includes(id)),
    Object.keys(LEAK_BUDGET).filter((id) => !MANIFEST.includes(id)).join(', '));

  for (const id of MANIFEST) {
    if (!(id in LEAK_BUDGET)) continue;
    const word = new RegExp(`\\b${id.replace(/-/g, '\\-')}\\b`);
    const hits = SHARED_FILES.filter((f) => existsSync(join(srcDir, f)) && word.test(read(f)));
    const n = hits.length;
    if (n > LEAK_BUDGET[id]) {
      check(`${id}`, false, `named in ${n} shared files, budget ${LEAK_BUDGET[id]} — ${hits.join(', ')}`);
    } else if (n < LEAK_BUDGET[id]) {
      check(`${id}`, false, `named in ${n} shared files, budget ${LEAK_BUDGET[id]} — good, now lower the budget to ${n}`);
    } else {
      check(`${id} (${n} shared files)`, true);
    }
  }
}

{
  // The first screen claims nothing it did not check: the lines say each part
  // loaded, which is all that is true when main.js runs.
  const main = read('main.js');
  const sandbox = read('modes/sandbox/mode.js');
  check('a Sandbox agent nobody picked a model for runs on the boss\'s model, and follows the boss when it changes', /const workerModel = \(agent\.chosen && agent\.modelValue\) \|\| currentModel;/.test(sandbox) && /getElementById\("sbxModelSelect"\)\?\.addEventListener\("change", sbxFollowBoss\)/.test(sandbox) && /sbxActiveAgents\.forEach\(\(a\) => \{ if \(!a\.chosen\) a\.modelValue = boss; \}\)/.test(sandbox));
  check('... and one picked by hand keeps its model', /sbxActiveAgents\[i\]\.modelValue = sel\.value; sbxActiveAgents\[i\]\.chosen = true;/.test(sandbox));
  const coder = read('modes/code/mode.js');
  check('HashGentic lists its file panel and its symbols without ever asking', /const entries = await HC\.code\.listQuietly\(dir\);/.test(coder) && /for \(const f of \(await HC\.code\.listQuietly\(root\)\) \|\| \[\]\)/.test(coder) && !/HC\.code\.listDir\(/.test(coder));
  check('... and a last project whose folder cannot be opened again is closed at launch, not listed', /Promise\.resolve\(HC\?\.guard\?\.setProjectRoot\?\.\(state\.projectRoot\)\)\.then\(\(set\) => \(set \|\| !HC\?\.isTauri \? renderExplorerTree\(state\.projectRoot\) : projectGone\(state\.projectRoot\)\)\)/.test(coder) && /function projectGone\(root\) \{ clearFilesPanel\(\);/.test(coder));
  {
    const fresh = coder.slice(coder.indexOf('function clearChat()'), coder.indexOf('function exportChat()'));
    check('New chat saves the empty conversation with the project still in it, so the next launch opens the project', /saveCoderState\(\);/.test(fresh) && !/localStorage\.removeItem\(STATE_KEY\)/.test(coder) && /projectRoot: sharedState\.projectRoot,/.test(coder));
    const picker = coder.slice(coder.indexOf('function populateModelPicker()'), coder.indexOf('function autoResize('));
    check('HashGentic\'s model menu copies the main menu\'s own rows, so a model in a group is listed once', /\[\.\.\.src\.children\]\.forEach\(node => \{/.test(picker) && !/querySelectorAll\('optgroup, option'\)/.test(picker));
    check('... keeps the model picked there across a restart, while the menu offers it', /const wanted = coderModel \|\| cdrPrefs\(\)\.model \|\| null; coderModel = wanted && \[\.\.\.dest\.options\]\.some\(\(o\) => o\.value === wanted\) \? wanted : null;/.test(picker) && /coderModel = modelPicker\.value \|\| null; cdrSavePrefs\(\{ model: coderModel \|\| '' \}\);/.test(coder));
  }
  check('the start screen says each part loaded, not that it is ready', /'model routing · loaded'/.test(main) && /'interface core · loaded'/.test(main) && /'agents · loaded'/.test(main) && !/routing · ready|core · ready|runtime ready/.test(main));
}

console.log('\nHashGentic says what happened, in full:');
{
  const coder = read('modes/code/mode.js');
  check('closing a project says the project was closed, and a vanished one at launch is not reported as closed by the person', /setStatus\('Project closed', 'ok'\);/.test(coder) && /Open a project to start\.<\/div>`; setStatus\('Ready', ''\); \}/.test(coder) && !/Files cleared/.test(coder));
  check('a session title cut to three words says it was cut, and keeps the whole request for its tooltip and the search', /words\.length > 3 \? `\$\{words\.slice\(0, 3\)\.join\(' '\)\}…`/.test(coder) && /full: String\(userMsgs\[0\]\.content/.test(coder) && /class="cdr-session-title" title="\$\{esc\(s\.full \|\| s\.title\)\}"/.test(coder) && /\$\{s\.full \|\| ''\}`\.toLowerCase\(\)\.includes\(q\)/.test(coder));
  const lm = read('core/settings/local-model.js');
  check('the local model steps say what to do when Ollama is installed but not running', /On this PC: if Ollama is installed, open it from the Start menu/.test(lm) && /On this Mac: if Ollama is installed, open it/.test(lm));
}

console.log('\nWords that fit any computer, not only a Mac:');
{
  const settings = read('core/settings/panel.html');
  const app = read('js/app.js');
  check('the connection settings and the local preset say this computer, not this Mac', !/Your Mac|My Mac/.test(settings) && /This computer \(127\.0\.0\.1\)/.test(settings) && /label: "Local \(this computer\)"/.test(app) && !/this Mac\)/.test(app));
  const windowsHelp = settings.match(/<details class="set-more" id="cdrWindowsSpeed">[\s\S]*?<\/details>/)?.[0] || '';
  check('HashGentic\'s settings say how to make builds and tests faster on Windows, as the person\'s own choice the app never makes for them',
    /<summary>On Windows: faster installs, builds and tests<\/summary>/.test(windowsHelp)
    && /virus scanner/.test(windowsHelp) && /developer drive/.test(windowsHelp) && /Excluding the project folder from the scanner/.test(windowsHelp)
    && /your choice to make, in Windows' own settings/.test(windowsHelp) && /HashCortX never changes it for you/.test(windowsHelp)
    && !/Defender|Microsoft/.test(windowsHelp), windowsHelp.slice(0, 120));
  const forgeHelp = read('modes/forge/panel.html').match(/<div class="frg-help">[^\n]*/)?.[0] || '';
  check('Forge\'s help names Ctrl off a Mac', /<b data-key="Ctrl\+Z">&#8984;Z<\/b> undo/.test(forgeHelp) && /<b data-key="Ctrl\+Y">/.test(forgeHelp)
    && /document\.querySelectorAll\("\.frg-help \[data-key\]"\)\.forEach\(\(b\) => \{ b\.textContent = b\.dataset\.key; \}\)/.test(read('modes/forge/mode.js')));
}

console.log('\nThe coding agent\'s name, HashGentic (HashCoder up to 4.5):');
{
  // What is saved under the earlier name is found by that name, so these stay as they are.
  const KEPT = ['hashcoder_prefs_v1', 'hashcoder_lessons_v1', 'again|hashgentic|hashcoder|everyone'];
  const root = join(here, '..', '..');
  const left = ['src', 'extension', join('src-tauri', 'src')].flatMap((d) => readdirSync(join(root, d), { recursive: true })
    .filter((f) => /\.(?:js|mjs|css|html|json|rs)$/.test(f) && !/(?:^|[\\/])(?:vendor|wheels)[\\/]/.test(f))
    .filter((f) => /hashcoder|Hash<b>Coder/i.test(KEPT.reduce((t, k) => t.split(k).join(''), readFileSync(join(root, d, f), 'utf8')))).map((f) => join(d, f)));
  check('nothing the app ships still says the earlier one', left.length === 0, left.slice(0, 5).join(', '));
  check('settings, lessons, chats and the permission choice are still looked for where they were saved',
    /CDR_PREFS_KEY = 'hashcoder_prefs_v1'/.test(read('modes/code/mode.js')) && /PREFS_KEY = 'hashcoder_prefs_v1'/.test(read('js/code/skills.js')) && /KEY = 'hashcoder_lessons_v1'/.test(read('js/code/lessons.js'))
    && /DB_NAME = 'hashcortx_coder'/.test(read('js/code/store.js')) && /'hc-coder-sessions'/.test(read('js/code/store.js')) && /KEY = 'hc_coder_permission_mode'/.test(read('js/code/permissions.js')));
}

console.log(`\n${pass} passed, ${fail} failed  (mode contract)`);
process.exit(fail ? 1 : 0);
