// ==============================================================
// Dead controls — checks
//
// scripts/checks/dom-ids.mjs catches the code half of this: a lookup for an
// element that is not there. This is the other half, and nothing was watching
// it — an element that IS there and that no code ever touches.
//
// That is a button which renders, has a title, highlights on hover, and does
// nothing at all when pressed. It is the most convincing kind of broken,
// because everything about it looks like a working feature.
//
// It was not hypothetical. When this was first run it found four, among them:
//
//   • the composer's context-injection toggle, which had no handler in any
//     build — the only other way to switch the feature on was a slash command
//     that called a function nobody had written, so it threw;
//   • "View Audit Log" in the About dialog, offering to show a security record
//     and doing nothing.
//
// A search box is held to more: the app reading what is typed in it is not
// enough, since a box that is only read when something else redraws its list
// looks like one that finds nothing. It has to listen to the typing.
//
// Run with: npm run check:controls
// ==============================================================
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { panelMarkup } from './lib/page-assets.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const srcDir = join(root, 'src');

/**
 * Controls that no JS names, with the reason that is correct.
 *
 * Checked both ways: an entry that stops being unreferenced fails too, so this
 * list cannot quietly rot into a place where dead controls hide.
 */
const ALLOWED_UNREFERENCED = new Map([
  ['tabChats', 'the workspace tabs are handled together by one delegated listener on .tabs, matched by data-tab rather than by id'],
]);

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    if (entry === 'vendor') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (entry.endsWith('.js')) out.push(full);
  }
  return out;
}

let pass = 0, fail = 0;
function check(label, condition, detail = '') {
  if (condition) { pass++; console.log(`  ok    ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`); }
}

// The shell AND every mode panel. A button in a mode's panel.html is still a
// button the app ships; reading index.html alone would call all of them gone.
const html = readFileSync(join(srcDir, 'index.html'), 'utf8') + '\n' + panelMarkup(srcDir);
const js = walk(srcDir).map((f) => readFileSync(f, 'utf8')).join('\n');

const buttonIds = [...html.matchAll(/<button[^>]*\bid="([^"]+)"/g)].map((m) => m[1]);
const unreferenced = buttonIds.filter((id) => !js.includes(id));

console.log('\nEvery button does something when pressed:');
check(`${buttonIds.length} buttons carry an id`, buttonIds.length > 0);

for (const id of unreferenced) {
  check(`#${id}`, ALLOWED_UNREFERENCED.has(id),
    'no JavaScript names this id — wire it, or record why it is inert');
}
if (!unreferenced.length) check('none are unreferenced', true);

console.log('\nEvery search box listens to what is typed:');
const boxes = [...html.matchAll(/<input\b[^>]*>/g)].map((m) => m[0]).filter((t) => /placeholder="(?:Search|Filter|Find)\b/i.test(t)).map((t) => (t.match(/\bid="([^"]+)"/) || [])[1] || t);
check(`${boxes.length} search boxes`, boxes.length > 0);
for (const id of boxes) {
  const got = `(?:\\$|getElementById|querySelector)\\(\\s*["'\`]#?${id}["'\`]\\s*\\)`, hears = `\\s*\\??\\.(?:addEventListener\\(\\s*["']input["']|oninput\\s*=)`;
  const names = [...js.matchAll(new RegExp(`(\\w+)\\s*=\\s*${got}`, 'g'))].map((m) => m[1]);
  check(`#${id}`, new RegExp(got + hears).test(js) || names.some((n) => new RegExp(`\\b${n}${hears}`).test(js)), 'nothing listens to it: typing in it does nothing until its list is drawn for another reason');
}

// The list must not outlive the problem it describes.
// A button wired to its work and switched off in its own markup is as dead as
// one with no handler: an agent could be added to a team and never removed.
console.log('\nNo button is switched off for good:');
{
  const lines = js.split('\n'), turns = /\.hidden\s*=|style\.display|classList|removeAttribute|toggleAttribute|\.attach\(/;
  for (const [tag, id] of [...html.matchAll(/<button\b[^>]*\bid="([\w-]+)"[^>]*>/g)].filter((m) => /display:\s*none|\shidden(?=[\s>=])/.test(m[0]))) {
    const kept = [...js.matchAll(new RegExp(`(\\w+)\\s*=\\s*[^=;,\\n]*["'\`#]${id}["'\`]`, 'g'))].map((m) => m[1]);
    const on = lines.some((l) => l.includes(id) && turns.test(l)) || kept.some((n) => new RegExp(`\\b${n}\\??\\.(?:hidden\\s*=|style\\.display|classList|removeAttribute|toggleAttribute)`).test(js));
    check(`#${id} is shown by something`, on, `${tag.slice(0, 90)} and no code ever shows it`);
  }
}

console.log('\nThe exceptions are still exceptions:');
for (const [id, reason] of ALLOWED_UNREFERENCED) {
  if (!buttonIds.includes(id)) {
    check(`#${id} still exists`, false, `listed as inert but no longer in the markup — remove the entry (${reason})`);
  } else if (js.includes(id)) {
    check(`#${id} is still unreferenced`, false, 'it is wired now — remove it from the allow list');
  } else {
    check(`#${id} (${reason.slice(0, 52)}…)`, true);
  }
}

console.log(`\n${pass} passed, ${fail} failed  (dead controls)`);
process.exit(fail ? 1 : 0);
