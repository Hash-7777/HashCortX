// ============================================================
// A site HashGentic changed, read the way a browser would —
// src/js/code/site.js, and where the Coder uses it.
// Run with: npm run check:code-site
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
for (const [file, name] of [[['js', 'code', 'balance.js'], 'balance.js'], [['js', 'swarm', 'project-check.js'], 'project-check.js'], [['js', 'code', 'verify.js'], 'verify.js']]) {
  vm.runInContext(src(...file), box, { filename: name });
}
vm.runInContext(process.argv[2] ? readFileSync(process.argv[2], 'utf8') : src('js', 'code', 'site.js'), box, { filename: 'site.js' });
const S = box.window.HCCodeSite;
const V = box.window.HCCodeVerify;
const C = box.window.HCSwarmProjectCheck;

let pass = 0, fail = 0;
const ok = (label, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ok    ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`); }
};

console.log('Which runs are checked:');
ok('one that changed a page, a stylesheet or a script', S.worthChecking(['/p/README.md', '/p/index.html']) && S.worthChecking(['/p/app.mjs']) && S.worthChecking(['/p/site.css']));
ok('not one that changed none', !S.worthChecking(['/p/main.py', '/p/README.md']) && !S.worthChecking([]) && !S.worthChecking(null));

console.log('\nWhat a page loads:');
{
  const refs = S.loads('<link href="css/site.css"><script src="./js/app.js"></script><script src="https://cdn.example.org/x.js"></script><link href="/root.css"><a href="page.html"><script src="//cdn.x/y.js"></script><link href="print.css?v=2">');
  ok('its own stylesheets and scripts, as it writes them', refs.join() === 'css/site.css,./js/app.js,print.css', refs.join());
  ok('a path from a folder, followed', S.resolve('/p/pages', '../css/site.css') === '/p/css/site.css' && S.resolve('/p', './js/app.js') === '/p/js/app.js');
  ok('in a Windows folder too', S.resolve('C:\\p\\pages', '../css/a.css') === 'C:\\p\\css\\a.css');
}

// A made-up project, read through the two functions gather is given.
const FILES = {
  '/p/index.html': '<!doctype html><html><head><link rel="stylesheet" href="style.css"><link rel="stylesheet" href="css/extra.css"><link rel="stylesheet" href="../outside.css"></head><body><nav class="main-nav">Menu</nav><section class="card">A real section of the page</section><script src="script.js"></script></body></html>',
  '/p/style.css': '.card { padding: 1rem; }\n.main-nav { display: none; }\n.revealed { opacity: 1; transform: none; }\n',
  '/p/script.js': "document.querySelectorAll('.card').forEach((el) => {\n  el.style.opacity = '0';\n  el.style.transform = 'translateY(20px)';\n});\nfunction shown(e) { e.target.classList.add('revealed'); }\nmenu.addEventListener('click', () => nav.classList.toggle('open'));\n// we'll style the menu later\n",
  '/p/css/extra.css': '.card h2 { margin: 0; }\n',
  '/p/notes.md': '# not part of the site\n',
  '/outside.css': 'body { color: red; }\n',
};
function fake(files = FILES) {
  const read = [];
  const io = {
    list: async (dir) => [...new Set(Object.keys(files).filter((f) => f.startsWith(dir + '/')).map((f) => f.slice(dir.length + 1).split('/')[0]))]
      .map((name) => ({ name, is_dir: !Object.prototype.hasOwnProperty.call(files, `${dir}/${name}`) })),
    read: async (path) => { read.push(path); if (!Object.prototype.hasOwnProperty.call(files, path)) throw new Error('Not read without asking'); return files[path]; },
  };
  return { io, read };
}

console.log('\nWhat is gathered:');
{
  const f = fake();
  const got = await S.gather(['/p/index.html', '/p/notes.md'], '/p', f.io);
  ok('the pages, stylesheets and scripts in the folder changed', ['index.html', 'style.css', 'script.js'].every((n) => got.has(n)));
  ok('and what a page loads from another folder of the project', got.has('extra.css') && got.get('extra.css').path === '/p/css/extra.css');
  ok('never a file outside the project, even one a page loads', !f.read.includes('/outside.css') && !got.has('outside.css'));
  ok('nor a file that is not part of a site', !got.has('notes.md'));
  const rel = await S.gather(['index.html'], '/p', fake().io);
  ok('a change named from the project\'s folder is found there', rel.has('script.js'));
  const broken = { ...FILES }; delete broken['/p/script.js'];
  const some = await S.gather(['/p/index.html'], '/p', fake(broken).io);
  ok('a file it cannot read is left out, and the rest still read', !some.has('script.js') && some.has('style.css'));
  const server = await S.gather(['/srv/app.js'], '/srv', fake({ '/srv/app.js': "fetch('https://example.com/a.png');\n", '/srv/db.js': 'x' }).io);
  ok('scripts with no page among them are not a site, and give nothing', server.size === 0);
  const failing = await S.gather(['/p/index.html'], '/p', { list: async () => { throw new Error('no'); }, read: async () => '' });
  ok('a folder it cannot list gives nothing, and no error', failing.size === 0);
  const many = Object.fromEntries([['/p/a.html', '<p>page</p>'], ...Array.from({ length: 50 }, (_, i) => [`/p/m${String(i).padStart(2, '0')}.js`, 'x'])]);
  ok(`no more than ${S.MOST_FILES} files`, (await S.gather(['/p/m00.js'], '/p', fake(many).io)).size === S.MOST_FILES);
}

console.log('\nWhat the agent is sent back with:');
{
  const files = await S.gather(['/p/script.js'], '/p', fake().io);
  const broken = C.inspect(files).filter((x) => x.level === 'broken').map((x) => x.what);
  ok('sections a script hides for good, named as never appearing', broken.some((w) => /switches on \.revealed/.test(w) && /invisible/.test(w)), broken.join(' | '));
  ok('a menu the script opens that nothing styles', broken.some((w) => /\.open, which nothing styles/.test(w)));
  ok('and nothing it would be wrong to report', !broken.some((w) => /stops in the middle|does not parse/.test(w)));
  const note = V.siteNote(broken);
  ok('a note from the app, not from the person, with each finding and what to do', note.kind === 'site' && note.message.startsWith(V.APP_NOTE) && /read the way a browser reads it/.test(note.message) && /\n- script\.js sets opacity/.test(note.message) && /Fix each one now with the smallest change that meets it/.test(note.message) && /Then finish/.test(note.message));
  ok('...keeping the design the request asked for, not taking out a section, a feature or a look', /keeping the design the request asked for: do not take out a section, a feature or a look to make a line go away/.test(note.message));
  ok('a saved conversation shows it as the step it was', V.noteStep(note.message) === note.step && note.step === 'Sent back with what the site check found');
}

console.log('\nOnly what the run brought in:');
{
  const files = await S.gather(['/p/script.js'], '/p', fake().io);
  const was = S.asBefore(files, new Map([['/p/script.js', { before: 'console.log(1);\n', after: files.get('script.js').content }], ['/p/elsewhere/other.css', { before: 'a{}', after: 'b{}' }]]));
  ok('a file the run changed is read as it was before the run', was.get('script.js').content === 'console.log(1);\n' && was.get('script.js').path === '/p/script.js');
  ok('the files it did not change stay as they are, and a change elsewhere adds nothing', was.get('style.css').content === files.get('style.css').content && was.size === files.size);
  ok('a file the run made is left out', !S.asBefore(files, new Map([['/p/script.js', { before: null, after: 'x' }]])).has('script.js'));
  ok('a file whose earlier text was not kept is read as it is now', S.asBefore(files, new Map([['/p/script.js', { before: null, after: null, unreadable: true }]])).get('script.js').content === files.get('script.js').content);
  const now = [{ what: 'one the site had' }, { what: 'one the run made' }];
  ok('findings the site already had are left out, the run\'s own kept', S.newSince(now, [{ what: 'one the site had' }]).map((f) => f.what).join() === 'one the run made');
  ok('with nothing before, all of them are the run\'s', S.newSince(now, []).length === 2 && S.newSince(now, null).length === 2 && S.newSince(null, []).length === 0);
  const broken = (m) => C.inspect(m).filter((x) => x.level === 'broken');
  const run = S.newSince(broken(files), broken(was)).map((x) => x.what);
  ok('a script the run broke the page with is still sent back, and a page problem it did not make is not', run.some((w) => /switches on \.revealed/.test(w)) && !run.some((w) => /outside\.css/.test(w)), run.join(' | '));
  const same = S.newSince(broken(files), broken(S.asBefore(files, new Map([['/p/index.html', { before: files.get('index.html').content, after: files.get('index.html').content }]]))));
  ok('a page the run touched that had those problems already sends nothing back', same.length === 0, same.join(' | '));
}

console.log('\nHashGentic:');
{
  const mode = (src('modes', 'code', 'mode.js') + '\n' + src('js', 'agent-loop.js'))   /* HashGentic: the mode and its loop */;
  ok('reads a site each time the run would finish, while proving is switched on, only when the run changed one',
    /if \(!S \|\| !C \|\| !proof \|\| cdrPrefs\(\)\.prove === false \|\| !root \|\| !S\.worthChecking\(proof\.changed\)\) return null;/.test(mode));
  ok('keeps what each reading found, for the line under the answer, and sends the agent back once only',
    /proof\.siteRead\(broken\.length\);/.test(mode) && /return broken\.length && !sent\.site \? window\.HCCodeVerify\.siteNote\(broken\) : null;/.test(mode));
  ok('reading the files without asking', /S\.gather\(proof\.changed, root, \{ list: \(d\) => HC\.code\.listQuietly\(d\), read: \(f\) => HC\.code\.readQuietly\(f\) \}\)\.catch\(\(\) => null\)/.test(mode));
  ok('and sends back what will not work and what falls short of the standard, never what is only unfinished', /const counts = \(list\) => list\.filter\(\(f\) => f\.level === 'broken' \|\| f\.level === 'standard'\)/.test(mode) && /window\.HCCodeVerify\.siteNote\(broken\)/.test(mode));
  ok('...and only what this run brought in, compared with the files as they stood before it', /broken = S\.newSince\(counts\(C\.inspect\(files\)\), counts\(C\.inspect\(S\.asBefore\(files, changes\)\)\)\)\.map\(\(f\) => f\.what\);/.test(mode));
  ok('before a second look, when nothing else sent it back, the files its answer names included', finishOrder(mode).walked && finishOrder(mode).inOrder('sendBack', 'named', 'claim', 'said', 'passed', 'project', 'unseen', 'example', 'site', 'facts', 'kept', 'second') && finishOrder(mode).ids.length === 12 && finishOrder(mode).ids.slice(1).every((id) => /words: true/.test(finishOrder(mode).entry(id))) && !/words/.test(finishOrder(mode).entry('sendBack')) && /\{ id: 'site', words: true, run: siteLook \}/.test(finishOrder(mode).entry('site')) && /const sentBack = sharedState\.sentBack = window\.HCCodeDebug\.sentBack\(sharedState\), sent = sentBack\.sent;/.test(mode) && ['site', 'named', 'undone', 'facts', 'light', 'rename', 'wiring', 'example', 'stall', 'gone', 'claim', 'said', 'passed', 'cut', 'ahead'].every((k) => new RegExp(`const SENT_KINDS = \\[[^\\]]*'${k}'`).test(src('js', 'code', 'debug-export.js'))));
  const boot = src('boot.js');
  ok('it is loaded before the modes', boot.indexOf("'/js/code/site.js'") > 0 && boot.indexOf("'/js/code/site.js'") < boot.indexOf("'/modes/boot.js'") && boot.indexOf("'/js/swarm/project-check.js'") < boot.indexOf("'/modes/boot.js'"));
  ok('Settings says so under proving changes', /A site it changed is read the way a browser would, and what the change made that will not work, or lets the page down, is sent back to be fixed\. Problems the site already had are left alone\./.test(src('core', 'settings', 'panel.html')));
}

console.log('\nScripts from other sites the run added:');
{
  const page = (body) => `<!doctype html><html><head><title>Shop</title></head><body>${body}</body></html>`;
  ok('a page\'s scripts from another site are found, by full or scheme-less address, not its own', JSON.stringify(S.outsideScripts(page('<script src="https://cdn.example.net/lib.js"></script><script src="//assets.example.org/x.js" defer></script><script src="js/app.js"></script><script src="/js/own.js"></script>'), true)) === JSON.stringify(['https://cdn.example.net/lib.js', '//assets.example.org/x.js']));
  ok('...and a module a page or a script imports from one', JSON.stringify(S.outsideScripts("import { a } from 'https://esm.example.net/a.js';\nimport './local.js';\nconst b = await import(\"https://esm.example.net/b.js\");", false)) === JSON.stringify(['https://esm.example.net/a.js', 'https://esm.example.net/b.js']));
  ok('a stylesheet or a link to another site is not a script', JSON.stringify(S.outsideScripts(page('<link rel="stylesheet" href="https://fonts.example.net/a.css"><a href="https://example.org/">Visit</a>'), true)) === '[]');
  const before = new Map([['index.html', { path: '/p/site/index.html', content: page('<script src="https://cdn.example.net/lib.js"></script>') }]]);
  const now = new Map([
    ['index.html', { path: '/p/site/index.html', content: page('<script src="https://cdn.example.net/lib.js"></script><script src="https://track.example.org/t.js"></script>') }],
    ['about.html', { path: '/p/site/about.html', content: page('<script src="https://widgets.example.com/w.js"></script>') }],
    ['app.js', { path: '/p/site/app.js', content: "import x from 'https://esm.example.net/x.js';" }],
  ]);
  const added = S.brought(now, before, ['/p/site/index.html', '/p/site/app.js']);
  ok('only what the run brought in, in the pages and scripts it changed', JSON.stringify(added) === JSON.stringify([{ url: 'https://track.example.org/t.js', file: 'index.html' }, { url: 'https://esm.example.net/x.js', file: 'app.js' }]), JSON.stringify(added));
  ok('...nothing when it brought none in', JSON.stringify(S.brought(before, before, ['/p/site/index.html'])) === '[]' && JSON.stringify(S.brought(now, before, [])) === '[]');
  const line = S.outsideLine(added);
  ok('said under the answer in plain words, each address as code, never a link', line === 'Scripts from other sites this run added: `https://track.example.org/t.js` in index.html; `https://esm.example.net/x.js` in app.js. Each one runs with full access to its page.', line);
  ok('...an address that would close its code span, or holds hidden characters, shown so it cannot', !S.outsideLine([{ url: 'https://a.example.net/`x`.js', file: 'i.html' }]).includes('`x`') && S.outsideLine([]) === '' && S.outsideLine(null) === '');
  const long = S.outsideLine(Array.from({ length: S.MOST_LISTED + 3 }, (_, i) => ({ url: `https://c${i}.example.net/s.js`, file: 'index.html' })));
  ok('...held to a few, with how many more', (long.match(/example\.net/g) || []).length === S.MOST_LISTED && /and 3 more/.test(long), long);
  const mode = src('modes', 'code', 'mode.js'), loop = src('js', 'agent-loop.js');
  ok('the site check keeps what the run added, from the files it gathered and as they stood before', /outside = S\.brought\(files, S\.asBefore\(files, changes\), proof\.changed\);/.test(mode) && /left: \(\) => \(\{ unconfirmed, gone, outside \}\)/.test(mode));
  ok('...and the line goes under the answer, and under the account when a run stops early', /const \{ unconfirmed, gone, outside \} = looks\.left\(\);/.test(loop) && /window\.HCCodeKeep\?\.goneLine\(gone\), window\.HCCodeSite\?\.outsideLine\(outside\),/.test(loop) && /const \{ unconfirmed, outside \} = looks\.left\(\);/.test(loop) && /window\.HCCodeFacts\?\.leftLine\(unconfirmed\), window\.HCCodeSite\?\.outsideLine\(outside\),/.test(loop));
}

console.log(`\n${pass} passed, ${fail} failed  (src/js/code/site.js)`);
process.exit(fail ? 1 : 0);
