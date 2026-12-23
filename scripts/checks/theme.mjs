// ==============================================================
// One identity — checks
//
// HashCortx is one app with several modes, and it had stopped looking like
// one. Each mode carried its own copy of the same decisions: five near-blacks
// for the background, four borders, four reds all meaning "danger", four
// greens all meaning "success", radii of 6, 7, 8, 10 and 14 pixels. None of it
// was a design choice. It is what happens when a mode is built beside the
// others rather than on top of them, and nothing notices, because a stray hex
// is never wrong enough to fail.
//
// So this fails instead. Three rules:
//
//   1. The shared tokens exist and mean one thing.
//   2. A mode declares its accent and nothing else — it may not redefine what
//      a surface, a line, or the colour of "danger" is.
//   3. The count of hardcoded colours per stylesheet may go down but never up.
//      A ratchet rather than a ban, because the ERP preview and the terminal
//      palettes genuinely need their own colours, and pretending otherwise
//      would mean either a false rule or a dishonest exception list.
//
// Run with: npm run check:theme
// ==============================================================
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { stylesheets, panelMarkup } from './lib/page-assets.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = join(here, '..', '..', 'src');
const cssDir = join(srcDir, 'css');

const SHEETS = stylesheets(srcDir);
const read = (f) => readFileSync(join(srcDir, f), 'utf8');

let pass = 0, fail = 0;
function check(label, condition, detail = '') {
  if (condition) { pass++; console.log(`  ok    ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`); }
}

const vars = read('css/vars.css');

// ── 1. The shared vocabulary ─────────────────────────────────────────────
console.log('\nThe shared tokens exist:');
for (const token of [
  '--surface-0', '--surface-1', '--surface-2', '--surface-raised', '--surface-sunken',
  '--space-1', '--space-4', '--space-6',
  '--control-h', '--control-h-sm', '--control-h-lg',
  '--radius-xs', '--radius-sm', '--radius', '--radius-lg',
  '--ok', '--warn', '--danger', '--info',
  '--accent', '--accent-2', '--accent-soft', '--accent-line', '--accent-ink',
]) {
  check(token, new RegExp(`^\\s*${token}\\s*:`, 'm').test(vars));
}

// ── 2. A mode may change its accent, and only its accent ─────────────────
//
// This is the rule that keeps the app one app. Without it a mode can quietly
// re-declare what a border or a background is and drift away again, which is
// exactly how it drifted the first time.
const ACCENT_ONLY = new Set(['--accent', '--accent-2', '--accent-soft', '--accent-line', '--accent-ink']);

console.log('\nEach mode declares an accent, and nothing else:');
{
  const modeBlocks = [...vars.matchAll(/(body\.[a-z-]+|\.sbx-mode)\s*\{([^}]*)\}/g)];
  const modeCount = (read('modes/manifest.js').match(/\{ id: '/g) || []).length;
  check('every mode has a block', modeCount > 0 && modeBlocks.length >= modeCount, `found ${modeBlocks.length} for ${modeCount} modes`);
  for (const [, selector, body] of modeBlocks) {
    const declared = [...body.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]);
    const strays = declared.filter((d) => !ACCENT_ONLY.has(d));
    check(`${selector} sets only accent tokens`, strays.length === 0, strays.join(', '));
    check(`${selector} sets an accent at all`, declared.includes('--accent'));
  }
}

// ── 3. Nothing else redefines the shared meaning ─────────────────────────
//
// "Danger" must be one red across the whole app. A user should never have to
// learn that a warning is one colour here and another two tabs over.
const SHARED = [
  '--ok', '--warn', '--danger', '--info',
  '--surface-0', '--surface-1', '--surface-2',
  '--text', '--text-dim', '--muted', '--line', '--line-strong',
  '--radius', '--radius-lg', '--radius-sm', '--radius-xs',
];
console.log('\nNo stylesheet redefines what the shared tokens mean:');
for (const file of SHEETS.filter((f) => !f.endsWith('css/vars.css'))) {
  const src = read(file);
  const redefined = SHARED.filter((t) => new RegExp(`^\\s*${t}\\s*:`, 'm').test(src));
  check(`${file}`, redefined.length === 0, `redefines ${redefined.join(', ')}`);
}

// ── 4. Corners come from the scale ───────────────────────────────────────
//
// The app had thirteen radii: 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 13, 14, 20, 22.
// One mode's corners were sharp, another's were round, everything else sat
// between — which is most of why two modes at the same colour still read as
// two products.
//
// Allowed without a token: 1px and 2px, which are hairlines, bars and
// scrollbar thumbs where a 6px corner would look like a mistake; 999px and 50%
// for pills and circles; and var(--sys-radius…), which the generated ERP
// prototype sets per spec from its own theme.
console.log('\nEvery corner comes from the scale:');
for (const file of SHEETS.filter((f) => !f.endsWith('css/vars.css'))) {
  const src = read(file);
  const strays = [];
  for (const [, value] of src.matchAll(/border-radius:\s*([^;}]+)/g)) {
    for (const [, px] of value.matchAll(/(?<![-\w(])(\d+)px/g)) {
      const n = Number(px);
      if (n >= 3 && n !== 999 && !value.includes('--sys-radius')) strays.push(`${n}px`);
    }
  }
  check(`${file}`, strays.length === 0, `off-scale: ${[...new Set(strays)].join(', ')}`);
}

// ── 5. Every id selector points at something ─────────────────────────────
//
// A CSS rule whose selector matches nothing does not fail. It sits in the
// file looking like styling, and the thing it was meant to style keeps the
// styling it had. A whole redesign of Coder was written against `#coder`,
// which does not exist — the root is `#coder-mode-wrap` — and every rule in
// it was dead. Nothing said so; the mode simply looked identical.
//
// This list held leftovers from a system-stats bar that was removed — a ping
// button, CPU temperature, fan, RAM and power readouts. Their styling is gone
// now, so it is empty, and any id selector without an element fails.
const DEAD_ID_SELECTORS = new Set([]);

console.log('\nEvery id a stylesheet targets exists:');
{
  // The shell AND the mode panels. Each mode's markup lives in
  // src/modes/<id>/panel.html now, so reading index.html alone would report
  // every id a mode's own stylesheet targets as an id that does not exist.
  const html = readFileSync(join(srcDir, 'index.html'), 'utf8') + '\n' + panelMarkup(srcDir);
  const known = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  // Ids the JS builds at runtime count as real.
  const jsFiles = [];
  const collect = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'vendor') continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) collect(full);
      else if (entry.name.endsWith('.js')) jsFiles.push(full);
    }
  };
  collect(srcDir);
  for (const f of jsFiles) {
    const js = readFileSync(f, 'utf8');
    for (const m of js.matchAll(/id=["']([a-zA-Z][\w-]*)["']/g)) known.add(m[1]);
  }

  for (const file of SHEETS) {
    const css = read(file).replace(/\/\*[\s\S]*?\*\//g, '');
    const dead = new Set();
    for (const [, selBlock] of css.matchAll(/([^{}]+)\{/g)) {
      for (const [, id] of selBlock.matchAll(/#([a-zA-Z][\w-]*)/g)) {
        if (!known.has(id) && !DEAD_ID_SELECTORS.has(id)) dead.add(id);
      }
    }
    check(`${file}`, dead.size === 0, `targets ids that do not exist: ${[...dead].join(', ')}`);
  }
}

// ── 6. The ratchet ───────────────────────────────────────────────────────
//
// Counts of hardcoded colours, measured. Lower these when a file is converted;
// the check fails if one rises, and also if one falls without being recorded,
// so paying the debt down is deliberate rather than accidental.
//
// system-maker is high on purpose: most of what remains there is the generated
// ERP prototype in the preview, which is meant to look like real business
// software rather than like HashCortx. Its builder chrome is on the tokens.
const BUDGET = {
  // Not in css/. A second design system in its own --hc-* namespace, linked
  // last so it has the final say; recorded here so it can shrink but not grow.
  'styles.css': 23,
  // 28, down from 31: the Virtual OS accent block went with the workspace.
  'css/vars.css': 28,
  // 125, down six. The state colours and the per-module colours are worked
  // out against what they are drawn on (js/systems/contrast.js) rather than
  // written here, so the fixed ones they replaced are gone.
  'modes/systems/mode.css': 122,
  // 50, down from 58: the memory map was rebuilt on the shared tokens. What
  // went was its own palette — a near-black canvas of its own, a gradient
  // centre node in Coder's neon green, and the two light-theme parchment
  // shades. None of it was a decision about this map; it predates the app
  // having tokens at all.
  // 44, down from 50. The permission modal's own palette went with it when the
  // prompt became a bar built from the shared tokens.
  // 38, and the rest below down with it: styling nothing in the app used —
  // the old system-stats bar, a startup meter, a project row — was removed.
  // 37: the permission bar's buttons, badge and mark are drawn from the theme
  // tokens, so its own tints of one fixed blue are gone.
  'css/modals.css': 37,
  // 0: the skills cards and editor are drawn on the shared tokens only.
  'css/skills.css': 0,
  // 30, down from 46: the terminal look the chat took on in coding mode went.
  // HashGentic hides the chat whenever it is open, so none of it could be seen.
  'css/modes.css': 29,
  'css/main.css': 17,
  // 0: a chat agent's thinking view is drawn on the shared tokens only.
  'css/chat-view.css': 0,
  // 0, down from 26: the HashGentic panel was redrawn on the shared tokens,
  // so it follows the theme rather than carrying a palette of its own.
  'modes/code/mode.css': 0,
  'modes/agent-maker/mode.css': 9,
  'modes/finance/mode.css': 27,
  'css/tabs.css': 15,
  'css/sidebar.css': 4,
  'css/composer.css': 2,
  'css/base.css': 3,
  'modes/sandbox/mode.css': 2,
  'modes/forge/mode.css': 2,
};

console.log('\nHardcoded colour counts go down, never up:');
{
  // Both directions: a linked sheet with no budget, and a budget for a sheet
  // the page no longer loads. The second is how a stale entry hides a file
  // that has quietly stopped mattering.
  const files = SHEETS;
  check('every linked stylesheet has a recorded budget',
    files.every((f) => f in BUDGET),
    files.filter((f) => !(f in BUDGET)).join(', '));
  check('every recorded budget is for a stylesheet still loaded',
    Object.keys(BUDGET).every((f) => files.includes(f)),
    Object.keys(BUDGET).filter((f) => !files.includes(f)).join(', '));

  for (const file of files.filter((f) => f in BUDGET)) {
    const count = (read(file).match(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b/g) || []).length;
    if (count > BUDGET[file]) {
      check(`${file}`, false, `${count} colours, budget ${BUDGET[file]} — use a token, or raise this deliberately`);
    } else if (count < BUDGET[file]) {
      check(`${file}`, false, `${count} colours, budget ${BUDGET[file]} — good, now lower the budget to ${count}`);
    } else {
      check(`${file} (${count})`, true);
    }
  }
}

// ── 4. A class must be able to hide an element ───────────────────────────────
//
// `button:not(.template-item):not(.chat-item) { display: inline-flex }` scored
// 0,2,1 — higher than any single-class rule in this app. So every
// `.some-button { display: none }` written anywhere silently lost to it and the
// button stayed on screen. Coder's side rail is what surfaced it: a 14px bar
// meant to appear only when the file panel is collapsed sat over the panel
// permanently, clipping the first character off every line in that column.
//
// The pattern to refuse is narrow and exact: a `display` declaration whose
// subject is a bare element type inflated with `:not()`. Written without the
// `:not()`s it scores 0,0,1 and a class rule wins, which is what anyone writing
// one expects.
console.log('\nA class can still hide an element:');
{
  let offenders = 0;
  for (const file of SHEETS) {
    // Comments go first. A brace inside prose is not a rule, and this check
    // was defeated by its own explanation in main.css, which quotes
    // `{ display: none }` while describing the trap.
    const css = read(file).replace(/\/\*[\s\S]*?\*\//g, '');
    // Selector immediately followed by a block containing `display`.
    for (const m of css.matchAll(/(^|[}\n])\s*([^{}@\n][^{}]*?)\{([^{}]*)\}/g)) {
      const [, , selector, body] = m;
      if (!/(^|;|\s)display\s*:/.test(body)) continue;
      for (const part of selector.split(',')) {
        const s = part.trim();
        if (!s || s.startsWith('/*')) continue;
        // What matters is the SUBJECT — the last compound — not the start of
        // the selector. `body.x #app > *:not(#y)` is an intentional
        // hide-everything-else rule whose subject is `*`; `button:not(.a)` is
        // the trap. Parenthesised groups are stripped first so a combinator
        // inside :not() cannot split the selector in the wrong place.
        // Only a SINGLE compound is the trap: a bare element inflated by
        // :not(), with no ancestor to scope it, so it applies to every such
        // element in the app. `.panel .row span { display: … }` is also a bare
        // element subject, but it is scoped to a component and nobody expects a
        // loose class to beat it.
        const parts = s.replace(/\([^()]*\)/g, '').split(/[\s>+~]+/).filter(Boolean);
        if (parts.length === 1 && /^[a-z][a-z0-9-]*/i.test(parts[0]) && /:not\(/.test(s)) {
          offenders++;
          check(`${file}: ${s.slice(0, 70)}`, false,
            'sets display on a bare element but scores above a class — write it without :not() and give the exceptions their own rule');
        }
      }
    }
  }
  if (offenders === 0) check('no display rule out-specifies a plain class', true);
}

// ── 7. A token used out of the scope that defines it ─────────────────────
//
// --set-1 … --set-pad are declared on `#settingsOverlay`, not on :root. Inside
// any other overlay they do not exist, so `padding: var(--set-3) var(--set-4)`
// is invalid at computed-value time and the padding computes to zero. Nothing
// warns: the rule is well-formed, the sheet parses, and the panel simply has no
// spacing. The memory map was rebuilt on them and opened with its bar, its
// legend and its detail strip all flush against the edge.
//
// So a rule may only reach for a --set-* token if it is a Settings rule. Which
// ones those are is decided by the Settings markup rather than by a list kept
// here: the selector has to name a class or id that is actually in
// core/settings/panel.html. A rule for something outside it has to use the
// :root tokens in css/vars.css — --space-* is the same four steps.
console.log('\nSpacing tokens are only used where they exist:');
{
  const settingsMarkup = readFileSync(join(srcDir, 'core', 'settings', 'panel.html'), 'utf8');
  const inSettings = new Set([
    ...[...settingsMarkup.matchAll(/class="([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/)),
    ...[...settingsMarkup.matchAll(/id="([^"]+)"/g)].map((m) => m[1]),
    'settingsOverlay',
  ].filter(Boolean));

  let offenders = 0;
  for (const file of SHEETS) {
    const css = read(file).replace(/\/\*[\s\S]*?\*\//g, '');
    for (const [, selBlock, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!/var\(\s*--set-/.test(body)) continue;
      const named = [...selBlock.matchAll(/[.#]([a-zA-Z][\w-]*)/g)].map((m) => m[1]);
      // The declaring rule itself, and anything Settings owns, are fine.
      if (named.some((n) => inSettings.has(n))) continue;
      offenders++;
      check(`${file}: ${selBlock.trim().slice(0, 60)}`, false,
        'uses a --set-* token outside #settingsOverlay, where it is not defined — the declaration computes to zero. Use --space-* from vars.css');
    }
  }
  if (offenders === 0) check('no rule reaches for a --set-* token outside Settings', true);
  // Both directions: if these ever move to :root the rule above is pointless,
  // and somebody should delete it rather than leave a check that proves nothing.
  check('--set-* is still scoped to #settingsOverlay',
    /#settingsOverlay\s*\{[^{}]*--set-1:/.test(read('styles.css').replace(/\/\*[\s\S]*?\*\//g, '')),
    'if it is on :root now, this section can go');
}

// ── 8. A dropdown's list stays opaque ────────────────────────────────────
//
// A select drawn with a translucent background is right: it sits on a dark
// panel and picks it up. The list it opens is a different surface, and on
// Windows the browser draws that popup itself and composites the author's
// background over WHITE. Near-white text over a 24%-black fill lands near
// 1.4:1 and the list reads as blank until a row is hovered.
//
// macOS hands the popup to the native menu path and ignores these colours, so
// none of it is visible on the machine this app is developed on. Thirteen
// selects across seven modes had the defect and four had been fixed one at a
// time, each by whoever happened to hit it.
//
// styles.css now carries one `select option` rule for the whole app. This
// pins it in both directions: the rule has to still be there, and nothing may
// give an option a see-through background and put the defect back. A mode
// that wants its own list colour still wins on specificity — that is allowed,
// and four modes do it — it just has to be opaque.
console.log('\nA dropdown list is opaque:');
{
  const stripped = (f) => read(f).replace(/\/\*[\s\S]*?\*\//g, '');

  check('styles.css declares one `select option` background for the app',
    /(^|[},])\s*select\s+option\s*\{[^{}]*background\s*:/m.test(stripped('styles.css')),
    'without it every translucent select is unreadable on Windows');

  // A colour is see-through if it is an rgba/hsla with alpha under 1, or the
  // keyword `transparent`. Anything else — a hex, a named colour, a var() —
  // is taken as opaque, because a token that resolves to a translucent value
  // would be a bug in vars.css and section 2 is what covers that.
  const seeThrough = (value) =>
    /\btransparent\b/.test(value) ||
    /\b(?:rgba|hsla)\([^)]*,\s*(?:0?\.\d+|0)\s*\)/.test(value);

  let offenders = 0;
  for (const file of SHEETS) {
    for (const [, selBlock, body] of stripped(file).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      // Only the rules whose SUBJECT is the option — `.x option { … }`, not
      // `.x option + .y` and not a rule that merely mentions one.
      const subjects = selBlock.split(',')
        .map((part) => part.trim().replace(/\([^()]*\)/g, '').split(/[\s>+~]+/).filter(Boolean).pop() || '');
      if (!subjects.some((sub) => /^option\b/.test(sub.replace(/:[\w-]+/g, '')))) continue;
      for (const [, value] of body.matchAll(/background(?:-color)?\s*:\s*([^;]+)/g)) {
        if (!seeThrough(value)) continue;
        offenders++;
        check(`${file}: ${selBlock.trim().slice(0, 60)}`, false,
          'gives a dropdown list a see-through background — on Windows that composites over white and the list becomes unreadable');
      }
    }
  }
  if (offenders === 0) check('no rule makes a dropdown list see-through again', true);
}

console.log(`\n${pass} passed, ${fail} failed  (one identity)`);
process.exit(fail ? 1 : 0);
