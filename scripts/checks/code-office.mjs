// ==============================================================
// Word and Excel files in HashGentic — checks
//
// Loads the real tools, patching, undo and src/js/code/office.js with a native
// side that keeps a file as its lines, and holds: that such a file is read and
// changed by its lines, never written as text; that a change asks, saves and
// says what every other change does; that Undo and Redo go by the file itself;
// and where it all is wired. How the lines are made and put back into the file
// is held in Rust, with its own tests (src-tauri/src/office).
//
// Run with: npm run check:code-office
// ==============================================================
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const read = (...p) => readFileSync(join(here, '..', '..', ...p), 'utf8');
const src = (...p) => read('src', ...p);

let pass = 0, fail = 0;
function ok(label, cond, detail = '') {
  if (cond === true) { pass++; console.log(`  ok    ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`); }
}
const whyNot = async (fn) => { try { await fn(); return ''; } catch (e) { return String(e.message || e); } };

const sandbox = { window: {}, console, JSON, Object, Array, String, Number, Math, Promise, Error, Map, Set, URL, RegExp, TextDecoder, TextEncoder, Uint8Array, atob, btoa, setTimeout, clearTimeout };
const HC = sandbox.HC = sandbox.window.HC = { isTauri: true };
vm.createContext(sandbox);
for (const file of [['js', 'text-safety.js'], ['js', 'secret-shapes.js'], ['js', 'diff.js'], ['js', 'code', 'paths.js'], ['js', 'code', 'calls.js'], ['js', 'code', 'patch.js'], ['js', 'code', 'seen.js'], ['platform', 'tauri', 'hashgentic.js'], ['platform', 'tauri', 'undo.js'], ['js', 'code', 'office.js']]) {
  vm.runInContext(src(...file), sandbox, { filename: file.at(-1) });
}
const O = sandbox.window.HCCodeOffice;

// The native side: each file as its lines. A sum is worked out again, as the real one does.
const DOC = '/p/deal.docx', BOOK = '/p/prices.xlsx';
const files = {}, saved = new Map(), calls = [], asked = [], left = [];
let refuse = null, n = 0, notes = [];
const worked = (t) => t.replace(/^(B3: =B1\+B2).*$/m, (_, f) => `${f} (= ${Number(/^B1: (\d+)/m.exec(t)?.[1]) + Number(/^B2: (\d+)/m.exec(t)?.[1])})`);
HC.invoke = async (name, a) => {
  calls.push({ name, a });
  if (refuse?.[name]) throw refuse[name];
  if (name === 'office_text') { if (!(a.path in files)) throw 'Cannot access it'; return files[a.path]; }
  if (name === 'office_change') {
    if (!(a.path in files)) throw 'Cannot access it';
    if (files[a.path] !== a.was) throw 'The file has changed since it was read.';
    files[a.path] = worked(a.now);
    return { text: files[a.path], count: 1, what: /\.xlsx$/.test(a.path) ? 'cell' : 'paragraph', notes, bytes: 9000 };
  }
  if (name === 'checkpoint_save') { const r = { id: `c${++n}`, path: a.path, existed: a.path in files, content: files[a.path] ?? null, office: a.path in files }; saved.set(r.id, [a.path, files[a.path]]); return { ...r }; }
  if (name === 'checkpoint_put_back') { const [path, was] = saved.get(a.id); files[path] = was; return null; }
  if (name === 'checkpoint_changed') return false;
  return null;
};
let answer = () => true;
HC.guard = { request: async (kind, target, reason) => { asked.push({ kind, target, reason }); return answer(kind); }, allowedWithoutAsking: async () => true, projectRoot: () => '/p' };
HC.code.leaveAlone = (p) => { left.push(p); };
const names = () => calls.map((c) => c.name);
const fresh = () => { files[DOC] = '# Terms\nPaid in May.\n[picture]\n'; files[BOOK] = '=== Prices ===\nB1: 10\nB2: 5\nB3: =B1+B2 (= 15)\n'; calls.length = 0; asked.length = 0; left.length = 0; notes = []; refuse = null; answer = () => true; };

console.log('\nWhich files are read this way:');
ok('Word and Excel files, however the ending is written', ['a.docx', 'A.DOCX', 'b.docm', '/x y/c.xlsx', 'd.XLSM'].every(O.is));
ok('...and no others', ['a.doc', 'a.xls', 'a.docx.txt', 'docx', 'a.pptx', 'a.csv', '', null].every((p) => !O.is(p)));

console.log('\nReading one:');
fresh();
let out = await HC.code.readFile(DOC);
ok('its lines, whole when they are few', out.endsWith('\n\n# Terms\nPaid in May.\n[picture]\n'), out);
ok('...after a word on what the lines are and how to change them', /^\[Word document: deal\.docx\./.test(out) && /patch_file/.test(out) && /\[picture\] stays in its line/.test(out));
ok('...with the reading asked about, and nothing read as raw bytes', asked[0]?.kind === 'read' && !names().includes('fs_read_base64') && !names().includes('fs_read_file'));
out = await HC.code.readFile(BOOK);
ok('a workbook is told as one: a result is not part of its formula', /^\[Excel workbook: prices\.xlsx\./.test(out) && /write the formula alone/.test(out) && out.includes('B3: =B1+B2 (= 15)'));
files[BOOK] = '=== Prices ===\n' + Array.from({ length: 900 }, (_, i) => `A${i + 1}: ${i}`).join('\n') + '\n';
out = await HC.code.readFile(BOOK);
ok('a long one a window at a time, numbered, and says how to go on', /lines 1-200 of 901/.test(out) && /start_line 201/.test(out) && !/A300:/.test(out));
out = await HC.code.readFile(BOOK, 300, 310);
ok('...or the lines asked for', /lines 300-310 of 901/.test(out) && /300\| A299: 298/.test(out));
fresh();
files[DOC] = '';
ok('one with nothing in it says so', /nothing is written in it/.test(await HC.code.readFile(DOC)));
refuse = { office_text: 'The file is locked with a password.' };
ok('one that cannot be read gives the reason', /could not be read|could not read/.test(await whyNot(() => HC.code.readFile(DOC))) && /locked with a password/.test(await whyNot(() => HC.code.readFile(DOC))));
fresh();
answer = () => false;
ok('a no to the question reads nothing', (await whyNot(() => HC.code.readFile(DOC))) !== '' && !names().includes('office_text'));

console.log('\nChanging one:');
fresh();
out = JSON.parse(await HC.code.patchFile(DOC, 'Paid in May.', 'Paid in June.'));
const sent = calls.find((c) => c.name === 'office_change')?.a;
ok('patch_file changes its lines', out.ok === true && files[DOC] === '# Terms\nPaid in June.\n[picture]\n' && out.changed === '1 paragraph', JSON.stringify(out));
ok('...sending the lines as they were with the ones asked for', sent?.was === '# Terms\nPaid in May.\n[picture]\n' && sent?.now === '# Terms\nPaid in June.\n[picture]\n');
ok('...never written as text', !names().some((x) => x === 'fs_write_file' || x === 'fs_read_base64'));
ok('...asked about as a write, after what the request says to leave alone', asked.some((a) => a.kind === 'write' && a.target === DOC) && left[0] === DOC);
ok('...with the file saved before it and marked after it', names().indexOf('checkpoint_save') > -1 && names().indexOf('checkpoint_save') < names().indexOf('office_change') && names().indexOf('checkpoint_seal') > names().indexOf('office_change'));
ok('the answer shows the lines as they are now', /2\| Paid in June\./.test(out.now || ''), out.now);
fresh();
notes = ['2 results are left for Excel to work out'];
out = JSON.parse(await HC.code.patchFile(BOOK, 'B1: 10', 'B1: 40'));
ok('a result the change reached is shown too', /B3: =B1\+B2 \(= 45\)/.test(out.now || ''), out.now);
ok('...the change row has it, and what was asked is kept for Redo', HC.undo.lastFor(BOOK)?.after.includes('(= 45)') && HC.undo.lastFor(BOOK)?.asked.includes('(= 15)'));
ok('...and what is worth saying is passed on', out.notes === '2 results are left for Excel to work out');
out = JSON.parse(await HC.code.patchFile(BOOK, 'B1: 40', 'B1: 41', '', [{ search: 'B2: 5', replace: 'B2: 6' }]));
ok('several edits go in one change', out.ok === true && out.edits === 2 && calls.filter((c) => c.name === 'office_change').length === 2 && files[BOOK].includes('(= 47)'));

console.log('\nWhat is not changed:');
fresh();
ok('lines that are not there', /patch_file failed/.test(await whyNot(() => HC.code.patchFile(DOC, 'Paid in July.', 'x'))) && !names().includes('office_change'));
const same = await whyNot(() => HC.code.patchFile(DOC, 'Paid in May.', 'Paid in May.'));
ok('a file that already says it, which is told', /already|Nothing was changed/i.test(same) && !names().includes('office_change'), same);
answer = (kind) => kind !== 'write';
ok('a no to the question changes and saves nothing', (await whyNot(() => HC.code.patchFile(DOC, 'May', 'June'))) !== '' && !names().includes('checkpoint_save') && files[DOC].includes('May'));
fresh();
refuse = { office_change: 'The document is protected.' };
ok('a refusal from the native side is told, and its saved copy let go', /protected/.test(await whyNot(() => HC.code.patchFile(DOC, 'May', 'June'))) && names().includes('checkpoint_drop') && HC.undo.lastFor(DOC) === null);
fresh();
HC.code.leaveAlone = () => { throw new Error('The request says to leave deal.docx as it is.'); };
ok('one the request says to leave alone is left', /leave deal\.docx/.test(await whyNot(() => HC.code.patchFile(DOC, 'May', 'June'))) && !names().includes('office_change') && !asked.some((a) => a.kind === 'write'));
HC.code.leaveAlone = () => {};

console.log('\nUndo and Redo:');
fresh();
await HC.code.patchFile(BOOK, 'B1: 10', 'B1: 40');
let record = HC.undo.lastFor(BOOK);
calls.length = 0;
await HC.undo.restore(record);
ok('Undo puts the file itself back, by the id of its record alone', JSON.stringify(calls.find((c) => c.name === 'checkpoint_put_back')?.a) === JSON.stringify({ id: record.id }) && !names().includes('fs_write_file') && files[BOOK].includes('(= 15)'));
calls.length = 0;
const again = await HC.undo.redo(record);
ok('Redo makes the same change again, and never writes text over the file', files[BOOK].includes('B1: 40') && files[BOOK].includes('(= 45)') && !names().includes('fs_write_file'));
ok('...and can be undone again', again.after.includes('(= 45)') && typeof again.asked === 'string' && names().includes('checkpoint_seal'));
await HC.undo.restore(again);
calls.length = 0;
refuse = { office_change: 'no' };
ok('a Redo that fails keeps no copy', (await whyNot(() => HC.undo.redo(again))) === 'no' && names().includes('checkpoint_drop'));

console.log('\nRead before it is changed:');
fresh();
const seen = sandbox.window.HCCodeSeen;
const deps = { root: '/p', whole: '', current: HC.code.readWholeQuietly };
const call = { name: 'patch_file', arguments: { path: DOC, search: 'May', replace: 'June' } };
ok('what the rule compares with is the lines', (await HC.code.readWholeQuietly(DOC)) === files[DOC]);
const had = (text) => [{ role: 'user', content: 'x' }, { role: 'assistant', content: '', tool_calls: [{ id: '1', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: DOC }) } }] }, { role: 'tool', tool_call_id: '1', name: 'read_file', content: text }];
ok('one not read yet is to be read first', (await seen.before(call, [{ role: 'user', content: 'x' }], deps))?.ok === false);
const shown = await HC.code.readFile(DOC);
ok('one that was read may be changed', (await seen.before(call, had(shown), deps)) === null);
files[DOC] = files[DOC].replace('Terms', 'Rules');
ok('one that has changed since is to be read again', (await seen.before(call, had(shown), deps))?.ok === false);

console.log('\nWhere it is wired:');
const boot = src('boot.js'), hg = src('platform', 'tauri', 'hashgentic.js');
ok('loaded after the tools it answers for', boot.indexOf("'/js/code/office.js'") > boot.indexOf("'/platform/tauri/hashgentic.js'") && boot.indexOf("'/platform/tauri/hashgentic.js'") > 0);
const tool = (name) => HC.code.TOOL_DEFINITIONS.find((t) => (t.function || t).name === name).description;
ok('the tools say so, at length and in one line', /\.docx/.test(tool('read_file')) && /\.xlsx/.test(tool('patch_file')) && /Word document/.test(HC.code.SHORT_TOOL_WORDS.read_file) && /\.docx or \.xlsx/.test(HC.code.SHORT_TOOL_WORDS.patch_file));
ok('...and that one already there is not to be made anew', /A \.docx or \.xlsx already in the project → read_file, then patch_file/.test(hg));
const main = read('src-tauri', 'src', 'commands', 'office.rs');
ok('the native side opens nothing before the project\'s own rules allow it', main.indexOf('files::guard_agent_path(path)?') > 0 && main.indexOf('files::guard_agent_path(path)?') < main.indexOf('fs::read(p)') && !/fs::write\(/.test(main.split('#[cfg(test)]')[0]));

console.log(`\n${pass} passed, ${fail} failed  (src/js/code/office.js)`);
process.exit(fail ? 1 : 0);
