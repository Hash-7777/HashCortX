// ==============================================================
// What the films made here looked like — checks
//
// Loads the real src/js/code/film-memory.js and holds: when two traits are
// the same and when a film repeats an earlier one, as js/code/film-memory.js
// says it; that only a few films are kept, and one being planned never pushes
// a finished one out; and that the words of a private project's film are not
// passed on while it is still held against.
//
// Run with: npm run check:film-memory
// ==============================================================
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let pass = 0, fail = 0;
function ok(label, cond, detail = '') {
  if (cond === true) { pass++; console.log(`  ok    ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`); }
}
const sandbox = { window: {}, JSON, Object, Array, String, Number, Math, Error, Map, Set, RegExp };
vm.createContext(sandbox);
vm.runInContext(readFileSync(process.argv[2] || join(root, 'src', 'js', 'code', 'film-memory.js'), 'utf8'), sandbox, { filename: 'film-memory.js' });
const M = sandbox.window.HCFilmMemory;
const store = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) }; };
// Ten traits that share no word with another film's: `n` makes them its own.
const film = (n, more = {}) => ({ ...Object.fromEntries(M.TRAITS.map((t) => [t, `${t}${n} thing${n}${t}`])), ...more });
const made = (s, n, more = {}) => M.keep(`/f${n}`, { traits: film(n), done: true, ...more }, s);

console.log('\nWhen two traits are the same:');
ok('half of the shorter one\'s words, whatever their endings', M.same('a dark room with drifting dust', 'the drifted dust of a cellar') && M.same('strings', 'plucked string, slow') && !M.same('a harbour crane at noon', 'a kitchen at noon in rain, one lamp'));
ok('...in any alphabet, and nothing is the same as nothing', M.same('ورشة نحاس', 'ورشة خشب') && !M.same('', '') && !M.same('the of', 'the of'));

console.log('\nWhen a film repeats one:');
let s = store(); made(s, 1); made(s, 2);
ok('its own is no repeat', M.repeats(film(3), '/new', s).length === 0);
ok('the last one\'s place, opening, music or ending alone is', M.NEVER_TWICE.every((t) => M.repeats(film(3, { [t]: film(2)[t] }), '/new', s).join() === `Too close to the last film: the same ${t}.`));
const three = Object.fromEntries(['light', 'camera', 'story'].map((t) => [t, film(2)[t]]));
ok('three other traits may come back, a fourth may not', M.repeats(film(3, three), '/new', s).length === 0 && /last film: the same light, camera, story, lettering|last film: the same light, camera, lettering, story/.test(M.repeats(film(3, { ...three, lettering: film(2).lettering }), '/new', s).join()));
ok('an earlier one\'s opening may, but not four of its traits', M.repeats(film(3, { opening: film(1).opening }), '/new', s).length === 0 && /^Too close to the film 2 before this one: the same/.test(M.repeats(film(3, Object.fromEntries(['light', 'camera', 'story', 'place'].map((t) => [t, film(1)[t]]))), '/new', s)[0]));
for (let n = 3; n <= 7; n++) made(s, n);
ok('only the last five are held against', M.repeats(film(1), '/new', s).length === 0 && M.recent('/new', s).map((f) => f.dir).join() === '/f7,/f6,/f5,/f4,/f3');

console.log('\nColours:');
s = store(); made(s, 1, { palette: [0.7, 0.3, 0] }); made(s, 2, { palette: [0, 0, 1] });
ok('an earlier film\'s may be nearer than the last one\'s', M.coloursLike([0.72, 0, 0.28], '/new', s) === '' && /^Its colours lie 80% on an earlier/.test(M.coloursLike([0.5, 0.3, 0.2], '/new', s)) && /^Its colours lie 65% on the last/.test(M.coloursLike([0.35, 0, 0.65], '/new', s)));
ok('...and with none measured nothing is said', M.coloursLike(null, '/new', s) === '' && M.coloursLike([1], '/new', s) === '');

console.log('\nWhat is kept:');
s = store(); for (let n = 1; n <= 12; n++) made(s, n);
for (let n = 20; n < 30; n++) M.keep(`/plan${n}`, { traits: film(n) }, s);
const kept = JSON.parse(s.getItem(M.KEY));
ok('eight at most, and films only planned never push out the ones made', kept.length <= 8 && kept.filter((f) => f.done).length >= 5 && M.recent('/new', s)[0].dir === '/f12', String(kept.length));
ok('the same folder is the same film', (made(s, 12, { palette: [1] }), JSON.parse(s.getItem(M.KEY)).filter((f) => f.dir === '/f12').length === 1) && M.recent('/f12', s).every((f) => f.dir !== '/f12'));
ok('one with no traits is not kept, and a broken store stops nothing', M.keep('/x', { done: true }, s) === false && M.spent('/x', { getItem: () => '{oops', setItem() {} }) === '' && M.keep('/x', { traits: film(1) }, { getItem: () => null, setItem() { throw new Error('full'); } }) === true);
const long = M.traitsOf(film(1, { place: `  a   ${'long '.repeat(80)}` }));
ok('a trait is a few words on one line', long.place.length <= 140 && !/\s{2}|\n/.test(long.place));

console.log('\nA private project\'s film:');
s = store(); made(s, 1, { priv: true });
ok('its words are not passed on', M.spent('/new', s) === '' && !JSON.stringify(M.repeats(film(1), '/new', s)).includes('place1'));
ok('...and it is still held against', /Too close to the last film/.test(M.repeats(film(1), '/new', s).join()));
made(s, 2);
ok('another film\'s are', M.spent('/new', s).includes('place: place2 thing2place') && !M.spent('/new', s).includes('place1'));

console.log(`\n${pass} passed, ${fail} failed  (src/js/code/film-memory.js)`);
process.exit(fail ? 1 : 0);
