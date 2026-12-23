// ==============================================================
// Films HashGentic makes — checks
//
// Loads the real src/platform/tauri/hashgentic.js and src/js/code/film.js and
// holds: that the film tools are offered only to a conversation in which a
// film was asked for, and only to a model at full size; that a call is read
// into exactly what the native side takes, and a wrong one is refused saying
// how to write it; that the permission guard is asked before anything is read
// or made; that drawn frames reach the model as pictures; that the chapters
// and formats named here are the ones the app has; and that a film's page is
// never judged as a page of a site.
//
// Run with: npm run check:code-film
// ==============================================================
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const read = (...p) => readFileSync(join(root, ...p), 'utf8');
const src = (...p) => read('src', ...p);

let pass = 0, fail = 0;
function ok(label, cond, detail = '') {
  if (cond === true) { pass++; console.log(`  ok    ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`); }
}
const json = (x) => JSON.stringify(x);
const whyNot = async (fn) => { try { await fn(); return ''; } catch (e) { return String(e.message || e); } };

const kept = new Map(), localStorage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)) };
const sandbox = { localStorage, window: {}, console, JSON, Object, Array, String, Number, Math, Promise, Error, Map, Set, URL };
sandbox.HC = sandbox.window.HC = {};
vm.createContext(sandbox);
for (const file of [['js', 'model-profile.js'], ['js', 'code', 'paths.js'], ['js', 'code', 'steps.js'], ['js', 'code', 'live.js'], ['js', 'code', 'git.js'], ['platform', 'tauri', 'hashgentic.js'], ['js', 'code', 'site.js'], ['js', 'code', 'film-memory.js']]) {
  vm.runInContext(src(...file), sandbox, { filename: file.at(-1) });
}
vm.runInContext(process.argv[2] ? readFileSync(process.argv[2], 'utf8') : src('js', 'code', 'film.js'), sandbox, { filename: 'film.js' });
const W = sandbox.window, HC = W.HC, F = W.HCCodeFilm;

console.log('\nWhether a film was asked for:');
const yes = ['Make a 20 second launch film for my app', 'make me a short video about our bakery', 'I want an explainer video of how the engine works', 'Create a motion graphics intro', 'turn this logo into an animated GIF',
  'Render a 9:16 reel with the three prices', 'I need a teaser trailer for the game', 'Can you produce a 10-second animation of the chart rising?', 'make a video for my website', 'Build me an mp4 of the logo turning'];
const no = ['Build a website with a video background', 'Add a video player to the page', 'Fix the video upload in the app', 'Make a page that lists films', 'Write a script that converts videos to mp4', 'Add hover animations to the cards',
  'Create a movie ratings app', 'make a video gallery', 'The product video section is too tall', 'Embed the product video on the home page', 'Build a video editor', 'Make the hero animation slower', 'fix the login bug', 'Create a video streaming service', ''];
ok('a request to make one', yes.every((t) => F.wanted(t)), yes.filter((t) => !F.wanted(t)).join(' | '));
ok('not a page, a player or a program that only holds one', no.every((t) => !F.wanted(t)), no.filter((t) => F.wanted(t)).join(' | '));
const said = (t, more = {}) => [{ role: 'user', content: t, ...more }];
ok('read from what the person sent, in either form a message takes', F.asked(said(yes[0])) && F.asked([{ role: 'user', content: [{ type: 'text', text: yes[1] }] }]));
ok('...not from the app\'s own notes, a picture an agent opened, or a tool\'s answer', !F.asked(said(yes[0], { note: true })) && !F.asked(said(yes[0], { opened: true })) && !F.asked([{ role: 'tool', content: yes[0] }]));
ok('a conversation already making one stays about it', F.asked([...said('make the title larger'), { role: 'assistant', content: '', tool_calls: [{ function: { name: 'film_render' } }] }]));

console.log('\nThe tools as a model is offered them:');
const list = HC.code.toolList();
const offered = (size, text) => list.filter(F.only(size, said(text)));
const named = (l) => l.map((t) => t.function.name).filter((n) => /^film_/.test(n)).join();
ok('three, added once', F.NAMES.every((n) => HC.code.TOOL_DEFINITIONS.filter((t) => t.name === n).length === 1) && named(list) === 'film_guide,film_render,film_score');
ok('offered when a film was asked for, to a model at full size', named(offered('full', yes[0])) === 'film_guide,film_render,film_score');
ok('...not to a smaller one, and not to any other conversation', named(offered('mid', yes[0])) === '' && named(offered('small', yes[0])) === '' && named(offered('full', no[0])) === '');
ok('...and every other tool is left as it was', offered('full', no[0]).length === list.length - 3);
const tool = (n) => list.find((t) => t.function.name === n).function;
ok('only what each needs is required', json(tool('film_guide').parameters.required) === '["chapter"]' && json(tool('film_render').parameters.required) === '["dir","mode"]' && json(tool('film_score').parameters.required) === '["dir","score"]');
{
  // One provider refuses a tool whose object has no named properties, or whose list does not say of what.
  const bad = [];
  const walk = (s, at) => {
    if (s.type === 'object' && !Object.keys(s.properties || {}).length) bad.push(at);
    if (s.type === 'array' && !s.items) bad.push(at);
    for (const [k, v] of Object.entries(s.properties || {})) walk(v, `${at}.${k}`);
    if (s.items) walk(s.items, `${at}[]`);
  };
  F.NAMES.forEach((n) => walk(tool(n).parameters, n));
  ok('every object names its fields and every list says of what', bad.length === 0, bad.join());
}
ok('the rules a film needs are in its description', /this is how a film is looked at/.test(tool('film_render').description) && /only when the person wants it/.test(tool('film_render').description) && /Nothing from the web/.test(tool('film_render').description));

console.log('\nThe same names on both sides:');
const guide = read('src-tauri', 'src', 'film', 'guide.rs'), presets = read('src-tauri', 'src', 'film', 'presets.rs');
const quoted = (text) => [...text.matchAll(/"([\w-]+)"/g)].map((m) => m[1]);
ok('the chapters', json([...quoted(/chapters!\(([\s\S]*?)\);/.exec(guide)[1])].sort()) === json([...F.CHAPTERS].sort()));
ok('the formats, the preview\'s own apart', json(quoted(/NAMES: &\[&str\] = &\[([\s\S]*?)\];/.exec(presets)[1]).filter((n) => n !== 'phone-preview').sort()) === json([...F.FORMATS].sort()));
{
  const texts = F.CHAPTERS.map((c) => [c, read('src-tauri', 'src', 'film', 'kit', 'guide', `${c}.md`)]);
  const known = new Set([...HC.code.TOOL_DEFINITIONS.map((t) => t.name), ...Object.keys(tool('film_render').parameters.properties), ...Object.keys(tool('film_score').parameters.properties.score.properties)]);
  const strange = texts.flatMap(([c, t]) => [...t.matchAll(/\b(?:film|motion|read|write|install|shell)_[a-z_]+\b/g)].map((m) => m[0]).filter((n) => !known.has(n)).map((n) => `${c}: ${n}`));
  ok('no chapter names a tool there is not', strange.length === 0, strange.join());
  const example = JSON.parse(/\n(\{"dir".*\})\n/.exec(texts.find(([c]) => c === 'music')[1])[1]);
  ok('the example score in the guide is one the tool takes', json(F.scoreOf(example.score).marks) === '{"reveal":2}' && Object.keys(example.score).every((k) => k in tool('film_score').parameters.properties.score.properties));
}

console.log('\nA call read into what the native side takes:');
HC.guard = { projectRoot: () => '/work/shop' };
const plan = (a) => F.plan({ dir: 'film', mode: 'stills', ...a });
ok('a folder of the project, written out in full', plan({}).args.folder === '/work/shop/film' && plan({ dir: '/work/shop/film' }).args.folder === '/work/shop/film');
ok('looking with no times asks for the frames around the cuts', json(plan({}).args) === json({ folder: '/work/shop/film', format: 'landscape-1080', fps: 30, times: [], cutPage: 1, expected: null }));
ok('times, and what the film should hold at each, also written as JSON', json(plan({ times: '[0, 1.5]', expected: '[{"n":0},{"n":1}]' }).args.expected) === '[{"n":0},{"n":1}]' && json(plan({ times: [0, 1.5] }).args.times) === '[0,1.5]' && plan({ times: [0] }).args.cutPage === null);
ok('a preview is the small quick format whatever was asked, and named so', plan({ mode: 'preview', format: 'landscape-4k' }).args.format === 'phone-preview' && plan({ mode: 'preview' }).args.name === 'preview');
ok('a final film takes its format, rate, name, sound and span', json(plan({ mode: 'final', format: 'reel', fps: 60, name: 'Launch', audio: 'film/score-1/mix.wav', frames: [0, 60] }).args)
  === json({ folder: '/work/shop/film', name: 'Launch', format: 'reel', fps: 60, audio: '/work/shop/film/score-1/mix.wav', frames: [0, 60], motionBlur: false }));
const wrong = [[{ mode: 'setup' }, /mode is one of/], [{ dir: '' }, /needs dir/], [{ dir: '.' }, /whole project/], [{ dir: '/work/shop/' }, /whole project/], [{ fps: 25 }, /24, 30 or 60/], [{ format: 'wide' }, /format is one of/],
  [{ times: [0], cut_page: 1 }, /not both/], [{ expected: [{ a: 1 }] }, /give times too/], [{ times: ['a'] }, /list of numbers/], [{ mode: 'final', frames: [5, 5] }, /first, end/], [{ mode: 'final', format: 'gif', audio: 'a.wav' }, /carries no sound/]];
for (const [a, re] of wrong) { const m = await whyNot(() => plan(a)); ok(`refused, saying why: ${json(a)}`, re.test(m), m); }
HC.guard.projectRoot = () => '';
ok('with no project open, nothing is made', /none is open/.test(await whyNot(() => plan({}))));
ok('a score\'s marks, as a list or as names', json(F.scoreOf({ seconds: 2, marks: [{ name: 'a', at: 1 }] }).marks) === '{"a":1}' && json(F.scoreOf('{"seconds":2,"marks":{"a":1}}').marks) === '{"a":1}');
ok('...and one that is not a score is refused', /needs score/.test(await whyNot(() => F.scoreOf([]))) && /name and at/.test(await whyNot(() => F.scoreOf({ marks: [{ name: 'a' }] }))));

console.log('\nWhat happens when one runs:');
const log = [];
let answer = true;
HC.guard = { projectRoot: () => '/work/shop', request: async (action, target) => { log.push(`${action} ${target}`); return answer; } };
HC.code.refused = async (action) => new Error(`Permission denied: ${action}`);
HC.code.leaveAlone = () => {};
HC.code.shellCancelKey = 'run-1';
const printed = [];
HC.code.onShellChunk = (c) => printed.push(c.data);
HC.invoke = async (name, args) => {
  log.push(name);
  HC.last = args;
  if (name === 'film_stills') return { pictures: [{ time: 0, base64: 'AAAA' }, { time: 1.5, base64: 'BBBB' }], review: 'Nothing found.', palette: HC.palette, seconds: 30, frame_ms: 200 };
  if (name === 'film_score') return { path: '/work/shop/film/score-1/mix.wav', loudness: -14.02, peak: -1.4 };
  if (name === 'film_export') { for (let i = 0; i <= 60; i++) args.onProgress.onmessage({ done: i, total: 60 }); return { path: '/work/shop/film/film-V1.mp4', frames: 60, width: 1920, height: 1080, fps: 30, seconds: 2, watched: HC.watched || [] }; }
  return 'chapter';
};
W.__TAURI__ = { core: { Channel: class {} } };
const run = (n, a) => HC.code.TOOL_DEFINITIONS.find((t) => t.name === n).fn(a);
const looked = JSON.parse(await run('film_render', { dir: 'film', mode: 'stills', times: [0, 1.5] }));
ok('stills: the guard is asked, then the frames wait for the model\'s next turn, named by their time', json(log.splice(0)) === json(['read /work/shop/film', 'film_stills']) && HC.code.takePendingVision().map((p) => `${p.name} ${p.base64}`).join() === 'the film at 0.00 s AAAA,the film at 1.50 s BBBB');
ok('...with the review, and that pictures not seen are not to be described', looked.review === 'Nothing found.' && json(looked.times) === '[0,1.5]' && /cannot see pictures/.test(looked.note));
ok('...and Stop reaches it', HC.last.cancelKey === 'run-1');
const made = JSON.parse(await run('film_render', { dir: 'film', mode: 'final', audio: 'film/score-1/mix.wav' }));
ok('a film: asked as a write, its sound as a read, then made', json(log.splice(0)) === json(['write /work/shop/film/film', 'read /work/shop/film/score-1/mix.wav', 'film_export']) && HC.last.cancelKey === 'run-1');
ok('...its place from the project, and that nobody has watched it', made.path === 'film/film-V1.mp4' && made.sound === true && /has not been watched/.test(made.note));
ok('...with its progress in the terminal, a line each tenth', printed.length === 12 && printed[0].startsWith('0%') && printed.at(-1) === 'Made film/film-V1.mp4', String(printed.length));
await run('film_score', { dir: 'film/score-1', score: { seconds: 2, notes: [{}] } });
ok('music: asked as a write', json(log.splice(0)) === json(['write /work/shop/film/score-1', 'film_score']));
{
  // A second film in another folder, held against the first.
  const M = W.HCFilmMemory, first = { place: 'a workshop bench at dawn', light: 'one low window', material: 'brass and oiled wood', camera: 'slow slide past the bench', lettering: 'stamped into brass', transitions: 'a hand sweeps the bench', story: 'loose parts find their order', opening: 'a gear already turning alone', music: 'plucked strings, slow', ending: 'the bench cleared, one lamp' };
  const other = { place: 'a harbour crane at noon', light: 'hard sun', material: 'painted steel', camera: 'locked off, wide', lettering: 'on shipping crates', transitions: 'a load swings through', story: 'one box is chosen of a thousand', opening: 'a crate hangs still in wind', music: 'low horns', ending: 'doors shut' };
  HC.palette = [1, 0]; const guided = (a) => run('film_guide', { chapter: 'ideas', ...a });
  ok('a plan is asked for whole, by its missing traits', /Missing: light, material/.test(await whyNot(() => guided({ dir: 'one', traits: { place: 'x' } }))) && /needs dir/.test(await whyNot(() => guided({ traits: first }))));
  ok('the first film repeats nothing, and one not made yet is held against no other', /repeats none/.test(await guided({ dir: 'one', traits: json(first) })) && /repeats none/.test(await guided({ dir: 'two', traits: first })) && await run('film_guide', {}) === 'chapter');
  await run('film_render', { dir: 'one', mode: 'stills', times: [0] });
  const done = JSON.parse(await run('film_render', { dir: 'one', mode: 'final' }));
  ok('once made it is remembered, with the colours last seen of it', M.planned('/work/shop/one').done === true && json(M.planned('/work/shop/one').palette) === '[1,0]' && !/not remembered/.test(done.note));
  ok('...part of one is not', (await run('film_render', { dir: 'two', mode: 'final', frames: [0, 60] }), M.planned('/work/shop/two').done === false));
  ok('the next is told what is spent, and the same plan is sent back', /^chapter\n\nThe last films made here used these[\s\S]*place: a workshop bench at dawn/.test(await run('film_guide', {})) && /Too close to the last film: the same place, light/.test(await guided({ dir: 'two', traits: first })) && /repeats none/.test(await guided({ dir: 'two', traits: other })));
  ok('...but a later version of the same film is not held against itself', /repeats none/.test(await guided({ dir: 'one', traits: first })) && M.planned('/work/shop/one').done === true);
  const near = JSON.parse(await run('film_render', { dir: 'two', mode: 'stills', times: [0] })), own = JSON.parse(await run('film_render', { dir: 'one', mode: 'stills', times: [0] }));
  ok('colours that lie on the last film\'s are said while looking', /100% on the last film/.test(near.colours) && own.colours === undefined);
  ok('...and about how long the whole film takes', /at this size and 30 frames a second takes about 2 minutes to draw/.test(near.time), near.time);
  HC.watched = ['Black from 1.0 to 1.5 s.'];
  const seen = JSON.parse(await run('film_render', { dir: 'never-planned', mode: 'final' }));
  ok('what the finished frames show is to be told, and a film with no traits is said not to be remembered', json(seen.frames_show) === json(HC.watched) && /frames_show says/.test(seen.note) && seen.watched === undefined && /not remembered/.test(seen.note));
  ok('time left is said once it is known, and not for a quick one', F.leftOf(10, 100, 20000) === ' · about 3 minutes left' && F.leftOf(10, 100, 500) === '' && F.leftOf(100, 100, 20000) === '');
  delete HC.watched; delete HC.palette; log.length = 0;
}
answer = false;
const refusals = [await whyNot(() => run('film_render', { dir: 'film', mode: 'stills' })), await whyNot(() => run('film_render', { dir: 'film', mode: 'preview' })), await whyNot(() => run('film_score', { dir: 'film/s', score: { seconds: 2 } }))];
ok('a no is a no: nothing is drawn, made or written', refusals.every((r) => /Permission denied/.test(r)) && !log.some((l) => /^film_/.test(l)), refusals.join(' | '));
answer = true;
delete W.__TAURI__;
ok('outside the desktop app it says so', /desktop app/.test(await whyNot(() => run('film_render', { dir: 'film', mode: 'final' }))));
ok('a chapter there is not is refused with the ones there are', /They are: start/.test(await whyNot(() => run('film_guide', { chapter: 'voice' }))) && /^chapter/.test(await run('film_guide', {})) && HC.last.chapter === 'start');

console.log('\nThe kit moves things as weight does:');
{
  const box = { window: {}, Math: Object.fromEntries(Object.getOwnPropertyNames(Math).map((k) => [k, Math[k]])), Date: { now: Date.now }, performance: { now: () => 0 }, Object, Number, Error, Array, OffscreenCanvas: class {} };
  vm.createContext(box); vm.runInContext(read('src-tauri', 'src', 'film', 'kit', 'film.js'), box, { filename: 'kit/film.js' });
  const M = box.window.Motion, f = M.fall(500, { at: 1, gravity: 2500, bounce: 0.5 });
  ok('a thing dropped lands when it should, and lower each time', Math.abs(f.hits[0].t - (1 + Math.sqrt(0.4))) < 1e-9 && f.hits.every((h, i) => !i || (h.t > f.hits[i - 1].t && h.force < f.hits[i - 1].force)) && f.rest === f.hits.at(-1).t);
  ok('...is on the ground at every landing, never under it, and still after', f.hits.every((h) => f.at(h.t) < 1e-6) && Array.from({ length: 400 }, (_, i) => f.at(i / 100)).every((y) => y >= 0 && y <= 500) && f.at(0) === 500 && f.at(f.rest + 1) === 0);
  const s = (o) => Array.from({ length: 300 }, (_, i) => M.spring(i / 60, o));
  ok('a spring starts and ends where it should, over it only when little holds it', [{}, { damping: 60 }, { stiffness: 100, damping: 20 }].every((o) => s(o)[0] === 0 && Math.abs(s(o).at(-1) - 1) < 1e-3) && Math.max(...s({ damping: 6 })) > 1.2 && Math.max(...s({ damping: 60 })) <= 1);
  ok('...and is the same whichever way it is asked', M.spring(0.4) === M.spring(0.4) && M.spring(-1, { from: 3 }) === 3);
}

console.log('\nWhere it is shown and judged:');
ok('each step has a word and says what it is about', W.HCCodeSteps.verbOf('film_render') === 'FILM' && W.HCCodeSteps.objectOf('film_render', { mode: 'stills', dir: '/work/shop/film' }) === 'stills · film' && W.HCCodeSteps.objectOf('film_guide', { chapter: 'kit' }) === 'kit');
const starter = read('src-tauri', 'src', 'film', 'kit', 'starter.html');
ok('the page a film begins from is known as one, a site\'s page is not', F.isFilm(starter) && !F.isFilm('<!doctype html><script>window.film = {}</script>'));
{
  const files = { '/p/film/index.html': starter, '/p/site/index.html': '<!doctype html><title>Shop</title>' };
  const io = { list: async (d) => Object.keys(files).filter((f) => f.startsWith(`${d}/`)).map((f) => ({ name: f.slice(d.length + 1), is_dir: false })), read: async (f) => { if (!(f in files)) throw new Error('none'); return files[f]; } };
  ok('a film alone is not read as a site, and a site beside it still is', (await W.HCCodeSite.gather(['/p/film/index.html'], '/p', io)).size === 0 && (await W.HCCodeSite.gather(['/p/site/index.html'], '/p', io)).size === 1);
}
const boot = src('boot.js'), mode = src('modes', 'code', 'mode.js');
ok('loaded after the Coder\'s tools and before the modes', boot.indexOf("'/js/code/film.js'") > boot.indexOf("'/platform/tauri/hashgentic.js'") && boot.indexOf("'/js/code/film.js'") < boot.indexOf("'/mode"));
ok('every run\'s tools go through it', /\.filter\(window\.HCCodeFilm\?\.only\(sharedState\.size, conversationMsgs\) \|\| \(\(\) => true\)\)\.filter\(/.test(mode));

console.log(`\n${pass} passed, ${fail} failed  (src/js/code/film.js)`);
process.exit(fail ? 1 : 0);
