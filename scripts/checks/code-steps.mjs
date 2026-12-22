// ============================================================
// The steps of a HashGentic run, as the reply shows them —
// src/js/code/steps.js, the live line (src/js/code/live.js), and where
// the Coder uses them. Run with: npm run check:code-steps
// ============================================================
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const src = (...p) => readFileSync(join(here, '..', '..', 'src', ...p), 'utf8');
const box = { window: {} };
vm.createContext(box);
vm.runInContext(process.argv[2] ? readFileSync(process.argv[2], 'utf8') : src('js', 'code', 'steps.js'), box, { filename: 'steps.js' });
const S = box.window.HCCodeSteps;

let pass = 0, fail = 0;
const ok = (label, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ok    ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`); }
};

console.log('The line a run folds to:');
ok('how many steps, one or many', S.stepsLine(1) === '1 step' && S.stepsLine(12) === '12 steps' && S.stepsLine(0) === '0 steps');
ok('and how many failed, only when some did', S.stepsLine(3, 1) === '3 steps · 1 failed' && S.stepsLine(3, 0) === '3 steps');
ok('nonsense counts read as none', S.stepsLine('x', -2) === '0 steps');
ok('a list counts the changes gathered out of it, as the run\'s own count does: 15 left and 11 gathered is 26 steps', S.stepsHeld(15, 11) === 26 && S.stepsLine(S.stepsHeld(15, 11), 2) === '26 steps · 2 failed' && S.stepsHeld(3) === 3 && S.stepsHeld('x', -1) === 0);
ok('the changes are headed with what is asked of the person', S.changesTitle(1) === '1 change — keep or undo' && S.changesTitle(3) === '3 changes — keep or undo');

const steps = src('js', 'code', 'steps.js');
console.log('\nRows of their own:');
ok('a check-in from the app is drawn as itself: its mark in place of a word, its words plainly, no dot on the rail', /if \(verb === 'CHECK'\) el\.classList\.add\('cdr-step--check'\);/.test(steps) && /verb === 'CHECK' \? CHECK_MARK : esc\(verb\)/.test(steps) && /\.cdr-steps-list > \.cdr-step--check::before \{ display: none; \}/.test(src('modes', 'code', 'mode.css')));
ok('what you sent while it worked is drawn as yours: your words in your own bubble, said to be sent while it worked, and how it was taken', /You · while it worked/.test(steps) && /class="cdr-added-bubble"/.test(steps) && /const how = takenAs\(kinds\);/.test(steps));
ok('...in plain words for each way it can be taken', S.takenAs(['correct']) === 'taken as a correction: the step it was about is done again' && S.takenAs(['add']) === 'read at its next step, as more for this work' && S.takenAs(['after']) === 'sent now' && S.takenAs(['add', 'correct']) === 'taken as a correction: the step it was about is done again' && S.takenAs(undefined) === '');
console.log('\nWhat a step is:');
ok('a step shows the hidden characters in what it names, and in what the person added, as codes (js/text-safety.js)', /const coded = \(t\) => \(window\.HCTextSafety \? window\.HCTextSafety\.reveal\(String\(t \?\? ''\)\) : String\(t \?\? ''\)\);/.test(steps) && /title="\$\{esc\(coded\(object\)\)\}">\$\{esc\(coded\(object\)\)\}</.test(steps) && /\.cdr-added-text'\)\.textContent = coded\(text\);/.test(steps));
ok('a lesson kept shows a Forget control on its step, which forgets it without opening the step', /if \(ok && el\.dataset && el\.dataset\.lesson\) forgetControl\(el\);/.test(steps) && /window\.HCCodeLessons\.forget\(localStorage, at\.root, el\.dataset\.lesson\)/.test(steps) && /e\.preventDefault\(\); e\.stopPropagation\(\);/.test(steps));
ok('...the run marking the step with the lesson it saved', /if \(el\) \{ el\.dataset\.id = String\(id\); if \(name === 'save_lesson' && args\?\.text\) el\.dataset\.lesson = String\(args\.text\); \}/.test((src('modes', 'code', 'mode.js') + '\n' + src('js', 'agent-loop.js'))   /* HashGentic: the mode and its loop */));
ok('a <details>, so it opens from the keyboard, with its verb, object and result', /document\.createElement\('details'\)/.test(steps) && /cdr-step-verb[\s\S]*cdr-step-object[\s\S]*cdr-step-result/.test(steps));
ok('its verb and object are written as text, never as markup', /\$\{verb === 'CHECK' \? CHECK_MARK : esc\(verb\)\}/.test(steps) && /const CHECK_MARK = '<svg class=\"cdr-check-mark\"[^'<]*>(?:<path d=\"[^\"]*\"\/>)+<\/svg>';/.test(steps) && /\$\{esc\(coded\(object\)\)\}/.test(steps) && /title="\$\{esc\(coded\(object\)\)\}"/.test(steps));
ok('it joins the list the reply ends with, or starts one', /last\.classList\.contains\('cdr-steps'\) && !last\.classList\.contains\('done'\)/.test(steps));
ok('a finished run folds each list to its line, and the heading opens it again', /group\.classList\.add\('done'\)/.test(steps) && /head\.textContent = stepsLine\(/.test(steps) && /group\.classList\.toggle\('open'\)/.test(steps) && /setAttribute\('aria-expanded'/.test(steps));
ok('the line is the steps left and the changes gathered out of the list', /changed\.forEach\(\(c\) => gatheredFrom\.set\(c\.parentElement/.test(steps) && /stepsLine\(stepsHeld\(steps\.length, gatheredFrom\.get\(group\.querySelector\('\.cdr-steps-list'\)\)\)/.test(steps));
ok('its changes are gathered under the answer, so folding never hides Keep and Undo', /querySelectorAll\('\.cdr-steps-list > \.cdr-step--change'\)/.test(steps) && /box\.className = 'cdr-changes'/.test(steps));

const live = src('js', 'code', 'live.js');
console.log('\nThe one sign of work:');
ok('the live line is a small turning cube and its label, read out as a status', /class="cdr-live-status" role="status">\$\{CUBE\}/.test(live) && /const CUBE = `<span class="cdr-cube" aria-hidden="true">/.test(live));
const css = src('modes', 'code', 'mode.css');
ok('the cube turns, at a pace for each thing the model can be doing', /\.cdr-cube-space \{[^}]*animation: cdr-tumble/.test(css) && /\.cdr-live\[data-phase="writing"\] \.cdr-cube-space/.test(css));
ok('...and stands still for someone who asked for less motion', /prefers-reduced-motion: reduce\) \{[^}]*\.cdr-cube-space \{ animation: none; \}/.test(css));
ok('the dot beside the status in the bar stays still', /\.cdr-status-dot\.thinking, \.cdr-status-dot\.run, \.cdr-status-dot\.running \{ background: var\(--accent-2\); \}/.test(css) && !/cdr-pulse/.test(css) && !/cdr-live-dot/.test(live + css));   // the bar's dot never pulses
ok('a folded list is hidden, and a step in a list is a short line', /\.cdr-steps\.done:not\(\.open\) \.cdr-steps-list \{ display: none; \}/.test(css) && /\.cdr-steps-list \.cdr-step-head \{[^}]*min-height: 28px/.test(css));
ok('copy, reply and regen wait for the answer', /\.cdr-msg\.running \.cdr-msg-actions \{ display: none; \}/.test(css));

const mode = (src('modes', 'code', 'mode.js') + '\n' + src('js', 'agent-loop.js'))   /* HashGentic: the mode and its loop */;
console.log('\nHashGentic:');
ok('draws every step through it, and settles a reply when its run ends, however it ends',
  /const el = window\.HCCodeSteps\.add\(contentEl, step\);/.test(mode) && /bubble\?\.classList\.add\('running'\);/.test(mode) && /\} finally \{\n\s+HC\.guard\?\.endRun\?\.\(\);\n\s+settleSteps\(contentEl\);\n\s+bubble\?\.classList\.remove\('running'\);/.test(mode));
ok('a saved conversation is drawn as a finished run reads', /msgs\.querySelectorAll\('\.cdr-msg\.assistant \.cdr-msg-content'\)\.forEach\(settleSteps\);/.test(mode));
ok('changes left from a last session keep their own list', /appendStep\(group, \{\n\s+flat: true,/.test(mode));
ok('a change row takes the place of the step that made it', /if \(ok && \['write_file', 'patch_file', 'delete_file', 'move_file'\]\.includes\(call\.name\)\) toolEl\?\.remove\(\);/.test(mode));
ok('the bar says Running, not a second Thinking', !/setStatus\([^)]*Thinking/.test(mode.replace(/async function legacyRun[\s\S]*?\n  \}\n/, '')) && /setStatus\('Running', 'thinking'\);/.test(mode));
{
  const St = S;
  const shown = (p) => String(p).replace('/work/app/', '');
  ok('files are named from the project\'s folder, the folder itself by its name', St.objectOf('read_file', { path: '/work/app/src/a.js' }, shown) === 'src/a.js' && St.objectOf('move_file', { from: '/work/app/a.js', to: '/work/app/b.js' }, shown) === 'a.js → b.js'
    && /const toolObject = \(name, args\) => window\.HCCodeSteps\.objectOf\(name, args, shownPath\);/.test(mode) && /return `\$\{root\.split\(\/\[\\\\\/\]\/\)\.pop\(\)\}\/`;/.test(mode));
  ok('each tool is a word, and a new one its own name', St.verbOf('read_file') === 'READ' && St.verbOf('patch_file') === 'EDIT' && St.verbOf('brand_new') === 'BRAND_NEW');
  ok('a command is shown as it would be typed', St.objectOf('shell_run', { command: 'npm', args: ['test'] }) === 'npm test');
}
const boot = src('boot.js');
ok('it is loaded before the modes', boot.indexOf("'/js/code/steps.js'") > 0 && boot.indexOf("'/js/code/steps.js'") < boot.indexOf("'/modes/boot.js'"));

console.log('\nWhat a step took:');
ok('a time reads as a person says it, never in thousands of milliseconds', S.duration(340) === '340 ms' && S.duration(4200) === '4.2 s' && S.duration(50094) === '50.1 s' && S.duration(72000) === '1 m 12 s' && S.duration(3840000) === '1 h 04 m', [340, 4200, 50094, 72000, 3840000].map(S.duration).join(' | '));
ok('...under a millisecond, and at the edges where it rounds up', S.duration(0.4) === '<1 ms' && S.duration(999.6) === '1.0 s' && S.duration(59960) === '1 m 00 s');
ok('...and nothing for a step with no time, as a saved one has', S.duration(null) === '' && S.duration(undefined) === '' && S.duration(-5) === '' && S.duration('x') === '');
ok('a step running counts its time from when it began', /class="cdr-step-time cdr-step-live" data-since="\d+">0 ms</.test(S.running()));
{
  const steps = src('js', 'code', 'steps.js');
  ok('one timer counts every running step, and stops when none is left', /if \(!live\.length\) \{ clearInterval\(ticker\); ticker = 0; return; \}/.test(steps) && /if \(!ticker && el\.querySelector\(`\.\$\{LIVE\}`\)\) ticker = setInterval\(tick, 100\);/.test(steps));
  ok('a step still counting when its run ends says it was stopped', /contentEl\.querySelectorAll\(`\.\$\{LIVE\}`\)\.forEach\(\(t\) => \{ t\.classList\.remove\(LIVE\); t\.textContent = 'stopped'; \}\);/.test(steps));
  ok('each bar is measured against the slowest step of its list, moved, not resized', /bar\.style\.transform = `scaleX\(\$\{Math\.max\(0\.04, \(Number\(s\.dataset\.ms\) \|\| 0\) \/ most\)\.toFixed\(3\)\}\)`/.test(steps));
  const mode = (src('modes', 'code', 'mode.js') + '\n' + src('js', 'agent-loop.js'))   /* HashGentic: the mode and its loop */;
  ok('HashGentic starts a step counting and ends it through them, and writes times so in its trace too', /status: window\.HCCodeSteps\.running\(\),/.test(mode) && /window\.HCCodeSteps\.finish\(el, ok, ms\);/.test(mode) && /ui\.trace\('Tool', call\.name \+ ' · ' \+ window\.HCCodeSteps\.duration\(ms\)/.test(mode) && /const ui = \{ trace: cdrTraceAdd,/.test(mode) && !/\$\{ms\}ms|\+ 'ms'/.test(mode));
  const css = src('modes', 'code', 'mode.css');
  ok('the running dot pulses by size alone, and stops for a person who asks for less motion', /@keyframes cdr-node \{ 50% \{ transform: scale\(\.7\); opacity: \.55; \} \}/.test(css) && /prefers-reduced-motion: reduce\) \{ \.cdr-steps-list > \.cdr-step--running::before \{ animation: none; \} \}/.test(css));
}

console.log('\nSources a step can open:');
{
  const search = JSON.stringify({ query: 'q', source: 'tavily', results: { answer: 'a', results: [{ title: 'First page', url: 'https://one.example/a' }, { title: 'Second', url: 'https://two.example/' }, { title: 'Again', url: 'https://one.example/a' }, { title: 'Bad', url: 'javascript:void(0)' }] } });
  ok('a search\'s results, in either shape, each once, web addresses only', JSON.stringify(S.sourcesOf('web_search', search)) === JSON.stringify([{ url: 'https://one.example/a', title: 'First page' }, { url: 'https://two.example/', title: 'Second' }]) && S.sourcesOf('web_search', JSON.stringify({ results: [{ title: 'D', url: 'https://d.example/' }] })).length === 1);
  ok('a page read gives its own address', S.sourcesOf('fetch_url', JSON.stringify({ url: 'https://page.example/x', title: 'Page', text: 'words' }))[0].url === 'https://page.example/x');
  ok('an error, words that are not that shape, or another tool give none', S.sourcesOf('fetch_url', JSON.stringify({ error: 'could not be read' })).length === 0 && S.sourcesOf('web_search', 'not json').length === 0 && S.sourcesOf('read_file', search).length === 0);
  const steps = src('js', 'code', 'steps.js'), mode = src('modes', 'code', 'mode.js'), css = src('modes', 'code', 'mode.css');
  ok('they are links under the step\'s result, which the app opens in the browser', /<a class="cdr-source" href="\$\{esc\(r\.url\)\}" target="_blank" rel="noopener noreferrer"/.test(steps) && /body\.prepend\(box\)/.test(steps));
  ok('a page read is a link in its step\'s own line too', /<a class="cdr-step-object cdr-step-link" href="\$\{esc\(webAddress\(href\)\)\}"/.test(steps) && /tool: name, href: name === 'fetch_url' \? args\?\.url : '',/.test(mode));
  ok('HashGentic adds them when a step ends well', /if \(ok\) window\.HCCodeSteps\.sources\?\.\(el, el\.dataset\.tool, text\);/.test(mode));
  ok('and they look like links', /\.cdr-step-link \{ text-decoration: underline;/.test(css) && /\.cdr-source:hover, \.cdr-source:focus-visible/.test(css));
}

console.log(`\n${pass} passed, ${fail} failed  (src/js/code/steps.js)`);
process.exit(fail ? 1 : 0);
