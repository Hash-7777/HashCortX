// ============================================================
// What an edit took away that the request did not ask about —
// src/js/code/keep.js, and where HashGentic says it.
// Run with: npm run check:code-keep
// ============================================================
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import { finishOrder } from './lib/finish-order.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const src = (...p) => readFileSync(join(here, '..', '..', 'src', ...p), 'utf8');
const box = { window: {} };
vm.createContext(box);
vm.runInContext(src('js', 'code', 'codemap.js'), box, { filename: 'codemap.js' });
vm.runInContext(process.argv[2] ? readFileSync(process.argv[2], 'utf8') : src('js', 'code', 'keep.js'), box, { filename: 'keep.js' });
const K = box.window.HCCodeKeep;

let pass = 0, fail = 0;
const ok = (label, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ok    ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`); }
};

console.log('Code:');
{
  const before = 'export function renderHeader() {}\nexport function renderFooter() {}\nfunction total(a, b) {}\nclass Cart {}\n';
  const after = 'export function renderHeader() {}\nfunction total(a, b) {}\n';
  const said = K.note('app.js', before, after, 'make the header bigger');
  ok('a function and a class gone, and not named in the request, are said, with a request to put them back',
    said === 'This change removed renderFooter, class Cart from app.js, which the request does not name. If that was not asked for, put it back now.', said);
  ok('one the request names, even by a word of its name, is not', K.note('app.js', before, after, 'remove the footer and the cart') === '');
  ok('a rename the request asks for is not', K.note('user.js', 'function getUsr(id) {}\n', 'function getUser(id) {}\n', 'rename getUsr to getUser') === '');
  ok('nothing taken away, nothing said', K.note('app.js', before, `${before}function more() {}\n`, 'add more') === '');
  ok('a new file takes nothing away', K.note('app.js', null, after, 'x') === '' && K.removed('app.js', null, after).length === 0);
  ok('a Python function', /removed parse\b/.test(K.note('p.py', 'def parse(text):\n    pass\ndef main():\n    pass\n', 'def main():\n    pass\n', 'tidy main')));
}

console.log('\nA page:');
{
  const before = '<main><section id="hero">A</section><section id="products"><table><tr><td>1</td></tr></table></section><form id="contact"></form><footer id="site-footer"></footer></main>';
  const after = '<main><section id="hero">B</section></main>';
  const said = K.note('index.html', before, after, 'make the hero text bigger');
  ok('ids and the sections, tables and forms gone are said, the rest counted', /#products/.test(said) && /#contact/.test(said) && /#site-footer/.test(said) && /<section>/.test(said) && /<table>/.test(said) && /<form>/.test(said) && /and 1 more from index\.html/.test(said), said);
  ok('one of two sections gone is said once, and the section kept is not', (said.match(/<section>/g) || []).length === 1 && !/#hero/.test(said));
  ok('a footer the request asks to remove is not said', !/footer/.test(K.note('index.html', before, after, 'remove the footer, the contact form and the products table')));
}

console.log('\nA README:');
{
  const said = K.note('README.md', '# App\n## Install\n![Screenshot](docs/shot.png)\n<img src="docs/logo.svg">\n## Usage\n', '# App\n## Usage\n', 'fix the usage section');
  ok('a heading and a picture gone are said, by its address and its words', /the "Install" heading/.test(said) && /the picture docs\/shot\.png \("Screenshot"\)/.test(said) && /the picture docs\/logo\.svg/.test(said), said);
  ok('a picture the request asks to replace is not', !/shot/.test(K.note('README.md', '![Screenshot](docs/shot.png)\n', '![Screenshot](docs/new.png)\n', 'replace the screenshot')));
}

console.log('\nLimits:');
{
  const many = Array.from({ length: 12 }, (_, i) => `function part${i}Thing() {}`).join('\n');
  const said = K.note('a.js', many, '', 'x');
  ok(`no more than ${K.MOST_NAMED} named, the rest counted`, /and 6 more from a\.js/.test(said) && (said.match(/part\d+Thing/g) || []).length === K.MOST_NAMED, said);
  ok('a file of no kind it reads takes nothing away', K.note('notes.txt', 'a\nb\n', '', 'x') === '');
}

console.log('\nWhat the request says to leave as it is:');
{
  const r = 'python3 -m unittest fails in this project. Fix stats.py so the tests pass. Do not change the tests.';
  ok('a file of tests, when the request says not to change the tests: refused, with what to change instead',
    K.leftAlone(r, '/p/tests/test_stats.py') === 'The request says not to change the tests, so test_stats.py was not changed. Change the code the tests check instead, so that they pass as they are.');
  ok('... by the names and folders test runners look for, on either system', ['/p/test/range.test.js', '/p/src/clamp.test.js', '/p/src/a.spec.ts', '/p/__tests__/a.js', '/p/pkg/a_test.go', '/p/test.js', 'C:\\p\\tests\\x.py'].every((p) => K.leftAlone(r, p) !== ''));
  ok('... and nothing else, however its name reads', ['/p/stats.py', '/p/src/latest.js', '/p/src/contest.js', '/p/src/attest.py', '/p/testing-guide.md'].every((p) => K.leftAlone(r, p) === ''));
  ok('in the ways a person says it', ['Leave the tests alone and fix it.', 'Keep the existing tests unchanged.', 'The tests must not be changed.', "Don't touch the test files."].every((t) => K.leftAlone(t, '/p/test/a.test.js') !== ''));
  ok('a request that asks for the tests to change, or says nothing of them, leaves them open', K.leftAlone('Rename it everywhere, including where it is tested.', '/p/test/a.test.js') === ''
    && K.leftAlone('Add tests for clamp in test/clamp.test.js.', '/p/test/clamp.test.js') === '' && K.leftAlone('Fix the bug and update the tests.', '/p/test/a.test.js') === '');
  ok('a file the request names to leave as it is', K.leftAlone('Fix the login, and do not touch config/app.json.', '/p/config/app.json') === 'The request says to leave config/app.json as it is, so it was not changed.'
    && K.leftAlone('Fix it, but do not edit `README.md`', '/p/README.md') !== '' && K.leftAlone('Fix the login, and do not touch config/app.json.', '/p/config/other.json') === '');
  ok('no request, or no path, nothing', K.leftAlone('', '/p/test/a.js') === '' && K.leftAlone(r, '') === '');
  const tools = src('platform', 'tauri', 'hashgentic.js');
  ok('every write, edit, deletion and move of HashGentic\'s is refused for it, before anything is asked or done',
    /HC\.code\.leaveAlone\(path\);   \/\/ what the request says to leave as it is \(js\/code\/keep\.js\)\n\s*const ok = await HC\.guard\.request\('write', path, reason\);/.test(tools)
    && /async deleteFile\(path, reason = ''\) \{\n\s*HC\.code\.leaveAlone\(path\);/.test(tools) && /HC\.code\.leaveAlone\(from\); HC\.code\.leaveAlone\(to\);/.test(tools)
    && /const why = window\.HCCodeKeep\?\.leftAlone\(HC\.code\.request, path\);\n\s*if \(why\) throw new Error\(why\);/.test(tools));
}

console.log('\nHashGentic:');
{
  const tools = src('platform', 'tauri', 'hashgentic.js');
  ok('every write says what it took away, beside the bracket check, with the request\'s words',
    /const removed = window\.HCCodeKeep\?\.note\(path\.split\(\/\[\\\\\/\]\/\)\.pop\(\) \|\| path, before, ends\.text, HC\.code\.request\) \|\| '';/.test(tools) && /\.\.\.\(removed \? \{ removed \} : \{\}\)/.test(tools));
  const mode = (src('modes', 'code', 'mode.js') + '\n' + src('js', 'agent-loop.js'))   /* HashGentic: the mode and its loop */;
  ok('the request\'s words are kept for that request', /HC\.code\.asks = asks; HC\.code\.request = task; HC\.code\.patchRow = null; \}/.test(mode));
  ok('the second look looks for what was removed without being asked', /above all anything removed or rewritten that it did not ask to change/.test(src('js', 'code', 'review.js')));
  const verify = src('js', 'code', 'verify.js');
  ok('and so do the checks against the request, whole or ask by ask', /Put back anything you removed that it did not ask to remove\./.test(verify) && /put back anything you removed that no ask asked to remove\./.test(verify));
  const boot = src('boot.js');
  ok('it is loaded after the definitions it reads and before the modes', boot.indexOf("'/js/code/codemap.js'") < boot.indexOf("'/js/code/keep.js'") && boot.indexOf("'/js/code/keep.js'") < boot.indexOf("'/modes/boot.js'"));
}

console.log('\nWhat a run took out unasked, still gone when it would finish:');
{
  const before = '<main>\n<section id="hero"><h1>Orchard Crumb</h1></section>\n<section id="booking"><form id="bookForm"></form></section>\n<dialog id="bookingModal"></dialog>\n</main>\n';
  const after = '<main>\n<section id="hero"><h1>Orchard Crumb Bakery</h1></section>\n</main>\n';
  const changes = new Map([
    ['/p/index.html', { before, after, unreadable: false }],
    ['/p/new.html', { before: null, after: '<p>new</p>', unreadable: false }],
    ['/p/old.html', { before: '<section id="x"></section>', after: '', unreadable: false }],
    ['/p/logo.png', { before: 'x', after: 'y', unreadable: true }],
  ]);
  const gone = K.stillGone(changes, 'change the bakery name and its contact details');
  ok('what was in a changed file when the request began and is gone now is found, by file', gone.length === 1 && gone[0].name === 'index.html' && gone[0].things.includes('#bookingModal') && gone[0].things.includes('#bookForm') && gone[0].things.includes('#booking'), JSON.stringify(gone));
  ok('a new file, a deleted one and one the app keeps no copy of are left out', !gone.some((g) => /new|old|logo/.test(g.name)));
  ok('what the request names is not counted', K.stillGone(changes, 'remove the booking form and its modal').every((g) => !g.things.some((t) => /booking|bookForm/i.test(t))));
  ok('a run that put it back has nothing gone', K.stillGone(new Map([['/p/index.html', { before, after: before.replace('Orchard Crumb', 'Orchard Crumb Bakery') }]]), 'rename it').length === 0);
  const note = K.goneNote(gone);
  ok('a note of its own kind, the app speaking, naming each thing and its file', note && note.kind === 'gone' && note.step === K.GONE_STEP && /^Note from HashCortX, not from the person:/.test(note.message) && /#bookingModal[^\n]*\(in index\.html\)/.test(note.message) && note.message.includes(K.GONE_SAYS));
  ok('it says to put each back as it was, with what uses it, or say why it had to go', /Put back each one the request did not ask you to remove, as it was, with what uses it/.test(note.message) && /say why in your answer/.test(note.message));
  ok('nothing gone, no note and no line', K.goneNote([]) === null && K.goneNote(null) === null && K.goneLine([]) === '' && K.goneLine(null) === '');
  ok('what is still gone is said under the answer, with how to get it back', /^Taken out without the request naming it: [^.]*#bookingModal[^.]* from index\.html\. Undo the change to put it back\.$/.test(K.goneLine(gone)), K.goneLine(gone));
  const mode = (src('modes', 'code', 'mode.js') + '\n' + src('js', 'agent-loop.js'))   /* HashGentic: the mode and its loop */;
  ok('HashGentic looks after the details check and before a second look, sends the run back once, with Prove changes on', finishOrder(mode).walked && finishOrder(mode).inOrder('facts', 'kept', 'second') && /\{ id: 'kept', words: true, run: keptLook \}/.test(finishOrder(mode).entry('kept')) && /const keptLook = \(\) => \{ const K = window\.HCCodeKeep; if \(!K \|\| cdrPrefs\(\)\.prove === false\) return null; gone = K\.stillGone\(changes, HC\.code\.request\); return sent\.gone \? null : K\.goneNote\(gone\); \};/.test(mode) && /const sentBack = sharedState\.sentBack = window\.HCCodeDebug\.sentBack\(sharedState\), sent = sentBack\.sent;/.test(mode) && ['stall', 'gone', 'claim', 'said', 'passed', 'cut', 'ahead'].every((k) => new RegExp(`const SENT_KINDS = \\[[^\\]]*'${k}'`).test(src('js', 'code', 'debug-export.js'))));
  ok('...and says what is still gone under the answer', /window\.HCCodeKeep\?\.goneLine\(gone\)/.test(mode));
  const verify = src('js', 'code', 'verify.js');
  ok('a saved conversation shows the note as its step', /t\.includes\(window\.HCCodeKeep\.GONE_SAYS\) \? window\.HCCodeKeep\.GONE_STEP/.test(verify));
}

console.log(`\n${pass} passed, ${fail} failed  (src/js/code/keep.js)`);
process.exit(fail ? 1 : 0);
