// ==============================================================
// Plan only — checks
//
// Loads the real tools (src/platform/tauri/hashgentic.js with the film, TV and
// Chrome tools) and the real src/js/code/plan-only.js, and holds: that every
// tool HashGentic has is either left out, refused, or known to only read, so a
// tool added later cannot be missed; that a tool which both reads and acts may
// only read; that nothing is different when another choice is in force; and
// that what the model and the person are told fits a run that changes nothing.
// The guard's side is in guard-modes.mjs and the loop's in agent-loop.mjs.
//
// Run with: npm run check:plan-only
// ==============================================================
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const src = (...p) => readFileSync(join(here, '..', '..', 'src', ...p), 'utf8');

let pass = 0, fail = 0;
function ok(label, cond, detail = '') {
  if (cond === true) { pass++; console.log(`  ok    ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`); }
}

const sandbox = { window: {}, console, JSON, Object, Array, String, Number, Math, Promise, Error, Map, Set, URL, setTimeout, clearTimeout };
const HC = sandbox.HC = sandbox.window.HC = { isTauri: true, invoke: async () => null };
vm.createContext(sandbox);
for (const file of [['js', 'text-safety.js'], ['js', 'model-profile.js'], ['js', 'agent-policy.js'], ['js', 'code', 'context.js'], ['js', 'code', 'delegate.js'], ['js', 'code', 'git.js'], ['platform', 'tauri', 'hashgentic.js'], ['js', 'code', 'browser.js'], ['js', 'code', 'film.js'], ['js', 'code', 'tv.js'], ['js', 'code', 'skills.js']]) {
  vm.runInContext(src(...file), sandbox, { filename: file.at(-1) });
}
let mode = 'plan';
HC.guard = { mode: () => mode };
vm.runInContext(process.argv[2] ? readFileSync(process.argv[2], 'utf8') : src('js', 'code', 'plan-only.js'), sandbox, { filename: 'plan-only.js' });
const W = sandbox.window, P = W.HCCodePlanOnly, tools = HC.code.TOOL_DEFINITIONS;

console.log('\nWhat it leaves out and refuses:');
/** Tools that only read, or go through the guard for anything else they do. One added to HashGentic is judged here before it passes. */
const READING = new Set(['read_file', 'list_dir', 'view_image', 'search_knowledge', 'fetch_url', 'current_datetime', 'calculate', 'fuzzy_find', 'grep_code', 'uses_of', 'shell_run', 'git_status', 'git_diff', 'git_log',
  'env_names', 'find_photos', 'placeholder_images', 'web_search', 'recall_facts', 'film_guide', 'use_skill']);
const unknown = tools.map((t) => t.name).filter((n) => !P.CHANGES.has(n) && !P.READS[n] && !READING.has(n) && n !== 'update_plan');
ok('every tool HashGentic has is known to read, to change, or to do both', tools.length > 30 && unknown.length === 0, unknown.join());
ok('...and none is both', [...READING].every((n) => !P.CHANGES.has(n) && !P.READS[n]));
const list = HC.code.toolList(), offered = list.filter(P.only(true)).map((t) => t.function.name);
ok('none that changes something is offered, nor the checklist of work', ['write_file', 'patch_file', 'delete_file', 'move_file', 'git_commit', 'git_branch', 'git_push', 'git_pull', 'execute_python', 'film_render', 'film_score', 'save_lesson', 'remember_fact', 'update_plan'].every((n) => !offered.includes(n)));
ok('...and reading, searching, looking up and commands still are', ['read_file', 'grep_code', 'uses_of', 'fetch_url', 'web_search', 'shell_run', 'git_diff'].every((n) => offered.includes(n)));
const said = (name, args = {}) => { const r = P.refuse({ name, arguments: args }); return r ? JSON.parse(r.result).error : ''; };
ok('one called all the same is refused, saying why and what to do instead', [...P.CHANGES, 'update_plan'].every((n) => new RegExp(`^${n} was not run\\. Plan only is on.*step`).test(said(n))));
ok('...as an answer that failed', P.refuse({ name: 'write_file' }).ok === false);
ok('Chrome may be read, never typed into or pressed', ['type', 'press', 'TYPE', '', undefined].every((a) => said('browser', { action: a })) && ['read', 'scroll', 'open', 'go', 'tabs', 'close', ' Read '].every((a) => !said('browser', { action: a })));
ok('a TV may be found and read, never used', W.HCCodeTv.ACTIONS.every((a) => !!said('tv', { action: a }) === !['find', 'info', 'apps', 'playing'].includes(a)));
ok('a sub-agent may look, never change', !!said('delegate', { kind: 'do' }) && !!said('delegate') && !said('delegate', { kind: 'explore' }));
ok('reading is refused nowhere', [...READING].every((n) => !said(n)));

console.log('\nOnly when it is the choice:');
for (const m of ['ask', 'edits', 'auto']) { mode = m; ok(`${m}: nothing is refused here and every tool is offered`, !P.chosen() && [...P.CHANGES].every((n) => P.refuse({ name: n }) === null) && list.filter(P.only(P.chosen())).length === list.length); }
mode = 'plan';
ok('and read again at each call, so choosing it stops a run already working', P.chosen() === true && !!said('write_file'));

console.log('\nWhat is said:');
const context = W.HCCodeContext.forRequest({ site: 'BUILDING THIS SITE.', activeFile: 'a.js', plan: P.LINE });
ok('the model is told last, after what else goes with the request, that it comes before the rest', context.endsWith(P.LINE) && /comes before every instruction above/.test(P.LINE) && W.HCCodeContext.forRequest({ activeFile: 'a.js' }).endsWith('a.js'));
const go = (progress, more = {}) => W.HCAgentPolicy.shouldContinue({ iteration: 5, stalledIterations: 2, ...progress }, more).nudge;
ok('going round in circles, it is asked for the plan and not for the change', go({ planning: true }) === P.NUDGE && !/patch_file|make the/i.test(P.NUDGE) && /patch_file/.test(go({})));
const N = W.HCAgentPolicy.wrapUpNote;
if (N) ok('at the step limit, the same', ['hard-limit', 'soft-limit', 'stalled'].every((r) => N(r, 0, true) === P.WRAP) && N('stalled', 0) === '' && /what you changed/.test(N('hard-limit', 0)));
else {
  const messages = [{ role: 'user', content: 'x' }]; let sent = null;
  await W.HCAgentPolicy.wrapUp({ reason: 'stalled', planning: true, messages, ask: async (m) => { sent = m.at(-1).content; return { content: 'The plan.' }; } });
  ok('at the step limit, the same', sent === P.WRAP && messages.at(-1).content === 'The plan.');
}
ok('the person is told how to carry it out, and never that nothing changed when something did', /choose another mode/.test(P.after(0)) && P.after(2) === '');
ok('of the finishing checks only the one on a search it never made is kept', P.finishing([{ id: 'sendBack' }, { id: 'claim' }, { id: 'project' }, { id: 'second' }], true).map((c) => c.id).join() === 'claim' && P.finishing([{ id: 'sendBack' }, { id: 'claim' }], false).length === 2);

console.log('\nWhere it is wired:');
const code = src('modes', 'code', 'mode.js'), boot = src('boot.js');
ok('read as a run begins, for the request, the tools and the finishing checks', /sharedState\.planning = !!window\.HCCodePlanOnly\?\.chosen\(\);/.test(code) && /plan: sharedState\.planning \? window\.HCCodePlanOnly\.LINE : ''/.test(code) && /\.filter\(window\.HCCodePlanOnly\?\.only\(sharedState\.planning\) \|\| \(\(\) => true\)\);/.test(code) && /finishing\(finish, sharedState\.planning\)/.test(code));
ok('loaded with the choices, before the mode', boot.indexOf("'/js/code/plan-only.js'") > boot.indexOf("'/js/code/permissions.js'") && boot.indexOf("'/js/code/plan-only.js'") > 0);

console.log(`\n${pass} passed, ${fail} failed  (src/js/code/plan-only.js)`);
process.exit(fail ? 1 : 0);
