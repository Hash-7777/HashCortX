// ==============================================================
// What was saved, read back
//
// The app keeps lists in the browser's storage and reads them as it starts or
// as a mode opens. One that is not the list it should be must cost that list
// and nothing more: a damaged list of hosts stopped the whole app from
// starting, and a damaged chat with the ERP's agent kept a shop from its
// records. And an id or a status read back is drawn as text, like a name.
//
// Runs the real functions out of the real files, with each kind of damage.
//
// Run with: npm run check:saved-values
// ==============================================================
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const read = (...p) => readFileSync(join(root, 'src', ...p), 'utf8');
let pass = 0, fail = 0;
function ok(label, cond, detail = '') {
  if (cond === true) { pass++; console.log(`  ok    ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`); }
}

const DAMAGE = { nothing: null, 'an object': '{"a":1}', 'a list of nothing': '[null,5,"x",{}]', 'the word null': 'null', 'a number': '7', 'cut short': '[{"id":"a","na' };
/** A function as it is written in its file, from its first line to the brace that closes it. */
const taken = (text, name) => { const at = text.search(new RegExp(`^ *function ${name}\\(`, 'm')); const pad = text.slice(at).match(/^ */)[0]; return text.slice(at, text.indexOf(`\n${pad}}\n`, at) + pad.length + 2); };
const run = (code, saved, names = {}) => { const box = { ...names, localStorage: { getItem: () => saved, setItem() {} } }; vm.createContext(box); return vm.runInContext(code, box); };

console.log('\nA damaged list costs that list and nothing more:');
{
  const app = read('js', 'app.js'), swarm = read('modes', 'agent-maker', 'mode.js'), chat = read('js', 'systems', 'agent-chat.js');
  const finance = read('modes', 'finance', 'mode.js'), erp = read('modes', 'systems', 'mode.js'), shapes = `var window = {};\n${read('js', 'swarm', 'team-shape.js')}`;
  const teamsOf = (saved) => run(`${shapes}\nconst STORE_KEY = 't'; let blueprints = []; function saveBlueprints() {}\n${taken(swarm, 'enforceTwoWordName')}\n${taken(swarm, 'loadBlueprints')}\nloadBlueprints(); JSON.stringify(blueprints)`, saved);
  for (const [how, saved] of Object.entries(DAMAGE)) {
    let hosts, teams, reports, shops, why = '';
    try { hosts = run(`const HOST_PRESETS_KEY = 'h', BUILTIN_PRESETS = [{ url: 'here' }];\n${taken(app, 'loadHostPresets')}\n${taken(app, 'allHostPresets')}\nallHostPresets()`, saved); } catch (e) { why = e.message; }
    ok(`hosts saved as ${how}: the app's own are still there`, !!hosts && hosts[0].url === 'here' && hosts.every((h) => h && typeof h === 'object' && typeof h.url === 'string'), why);
    why = '';
    try { teams = JSON.parse(teamsOf(saved)); } catch (e) { why = e.message; }
    ok(`teams saved as ${how}: the Swarm still opens`, !!teams && teams.every((t) => t && Array.isArray(t.agents) && Array.isArray(t.dag.nodes) && Array.isArray(t.dag.edges)), why);
    why = '';
    try { reports = run(`const STORAGE_KEY = 'f'; let sessions = [];\n${taken(finance, 'loadSessions')}\nloadSessions(); sessions`, saved); } catch (e) { why = e.message; }
    ok(`reports saved as ${how}: Finance still opens`, !!reports && reports.every((s) => s && typeof s === 'object'), why);
    why = '';
    try { shops = run(`const STORE_KEY = 's', STANDALONE = null, KEEP = localStorage, window = {}; let systems = [], activeId = null; const financeIds = () => [], moduleIcon = '', normalizeSpec = (s, d) => ({ id: s.id || 'made', d });\n${taken(erp, 'loadSystems')}\nloadSystems(); systems`, saved); } catch (e) { why = e.message; }
    ok(`shops saved as ${how}: the ERP still opens`, !!shops && shops.every((s) => s && s.id), why);
  }
  const kept = teamsOf('[{"id":"b","name":"Garden Team","agents":[{"id":"a"}],"dag":{"nodes":["a"],"edges":[]},"task":"x"}]');
  ok('a team saved whole is read as it was', kept === '[{"id":"b","name":"Garden Team","agents":[{"id":"a"}],"dag":{"nodes":["a"],"edges":[]},"task":"x"}]', kept);
  ok('the ERP agent\'s chat is read as a list or not at all', /const saved = read\(STORE_KEY, \[\]\);\s*turns = \(Array\.isArray\(saved\) \? saved : \[\]\)\.filter\(/.test(chat));
}

console.log('\nAn id or a status is drawn as text, wherever it came from:');
{
  const files = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? (f === 'vendor' ? [] : files(p)) : f.endsWith('.js') ? [p] : []; });
  const bare = [], looked = [];
  for (const f of files(join(root, 'src'))) readFileSync(f, 'utf8').split('\n').forEach((l, i) => {
    if (/="[^"]*\$\{[\w.$]+\.(?:id|sid|status)\}/.test(l)) bare.push(`${relative(root, f)}:${i + 1}`);
    if (/\[data-[\w-]+="\$\{\w*(?:Id|sid|id)\}/.test(l)) looked.push(`${relative(root, f)}:${i + 1}`);
  });
  ok('none is written into the page bare', !bare.length, bare.join(', '));
  ok('and none is looked up bare, which throws on a quote', !looked.length, looked.join(', '));
}

console.log('\nWhere it is wired:');
ok('it is part of npm run check', /npm run check:saved-values\b/.test(readFileSync(join(root, 'package.json'), 'utf8')));

console.log(`\n${pass} passed, ${fail} failed  (saved values)`);
process.exit(fail ? 1 : 0);
