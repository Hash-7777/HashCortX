// ============================================================
// The Coder's tools as a model is offered them, and where its commands run —
// src/platform/tauri/hashgentic.js toolList. Run with: npm run check:code-tools
// ============================================================
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const src = (...p) => readFileSync(join(here, '..', '..', 'src', ...p), 'utf8');

let pass = 0, fail = 0;
const ok = (label, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ok    ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`); }
};

const sandbox = { window: {}, console, JSON, Object, Array, String, Number, Math, Promise, Error, Map, Set, URL };
sandbox.HC = sandbox.window.HC = {};
vm.createContext(sandbox);
vm.runInContext(src('js', 'model-profile.js'), sandbox, { filename: 'model-profile.js' });
vm.runInContext(src('platform', 'tauri', 'hashgentic.js'), sandbox, { filename: 'hashgentic.js' });
const HC = sandbox.window.HC;
const byNameOf = (tools, n) => tools.find((t) => t.function.name === n);

console.log('The tool list:');
{
  const list = HC.code.toolList();
  ok('one entry for each tool the Coder has, in order', list.length === HC.code.TOOL_DEFINITIONS.length && list.every((t, i) => t.type === 'function' && t.function.name === HC.code.TOOL_DEFINITIONS[i].name));
  const read = list.find((t) => t.function.name === 'read_file');
  ok('a tool keeps its own description', read.function.description === HC.code.TOOL_DEFINITIONS.find((t) => t.name === 'read_file').description);
  const withText = HC.code.TOOL_DEFINITIONS.find((t) => Object.values(t.parameters).some((v) => typeof v === 'string'));
  const [key, said] = Object.entries(withText.parameters).find(([, v]) => typeof v === 'string');
  ok('an argument given as a sentence is a string argument with that description', JSON.stringify(list.find((t) => t.function.name === withText.name).function.parameters.properties[key]) === JSON.stringify({ type: 'string', description: said }));
  const withSchema = HC.code.TOOL_DEFINITIONS.find((t) => Object.values(t.parameters).some((v) => v && typeof v === 'object' && v.type));
  if (withSchema) {
    const [k, v] = Object.entries(withSchema.parameters).find(([, x]) => x && typeof x === 'object' && x.type);
    ok('an argument given as a schema is kept as it is', JSON.stringify(list.find((t) => t.function.name === withSchema.name).function.parameters.properties[k]) === JSON.stringify(v));
  }
  const optional = ['reason', 'cwd', 'file_ext', 'start_line', 'end_line', 'edits', 'replace_whole', 'count', 'all', 'replaces', 'append', 'offset', 'then_run', 'result'];
  ok('only the git tools, env_names and delegate have arguments optional for them alone', JSON.stringify(Object.keys(HC.code.OPTIONAL_FOR).sort()) === '["delegate","env_names","git_commit","git_diff","git_log","git_pull","git_push"]');
  ok('delegate may leave out only the files a change may touch', JSON.stringify(HC.code.OPTIONAL_FOR.delegate) === '["files"]');
  ok('delegate is never on the small or mid-sized lists', !HC.code.SMALL_MODEL_TOOLS.includes('delegate') && !HC.code.MID_MODEL_TOOLS.includes('delegate'));
  ok('delegate answers in words when no run offers it, and starts nothing', /not offered in this run/.test(HC.code.TOOL_DEFINITIONS.find((t) => t.name === 'delegate')?.fn({ kind: 'explore' }) || ''));
  ok('every argument is required but the ones optional by name, or for that tool', list.every((t) => {
    const def = HC.code.TOOL_DEFINITIONS.find((d) => d.name === t.function.name);
    return t.function.parameters.required.join() === Object.keys(def.parameters).filter((k) => !optional.includes(k) && !(HC.code.OPTIONAL_FOR[t.function.name] || []).includes(k)).join();
  }));
}

console.log('\nThe Coder uses it, in one place:');
{
  const mode = src('modes', 'code', 'mode.js');
  ok('both of its loops take the list from here', /const buildLegacyTools = \(\) => HC\?\.code\?\.toolList\?\.\(\) \|\| \[\];/.test(mode) && /const buildTools = buildLegacyTools;/.test(mode));
  ok('no copy of it is left in the Coder', !/Object\.entries\(t\.parameters\)/.test(mode));
}

console.log('\nA small local model:');
{
  const names = HC.code.TOOL_DEFINITIONS.map((t) => t.name);
  ok('every tool it is offered exists', HC.code.SMALL_MODEL_TOOLS.every((n) => names.includes(n)));
  ok('it can read, find, edit, create and run', ['read_file', 'grep_code', 'patch_file', 'write_file', 'shell_run'].every((n) => HC.code.SMALL_MODEL_TOOLS.includes(n)));
  const named = [...HC.code.SMALL_MODEL_PROMPT.matchAll(/\b([a-z]+_[a-z_]+)\b/g)].map((m) => m[1]).filter((n) => names.includes(n));
  ok('its instructions name no tool it is not given', named.length > 0 && named.every((n) => HC.code.SMALL_MODEL_TOOLS.includes(n)), named.join());
  ok('its instructions carry the rule about text from tools', HC.code.SMALL_MODEL_PROMPT.includes(HC.code.TOOL_TEXT_RULE));
  const mode = src('modes', 'code', 'mode.js');
  const list = HC.code.toolList();
  ok('the Coder gives it only those tools and those instructions',
    HC.code.toolsFor('small', list, 'a site').map((t) => t.function.name).sort().join() === [...HC.code.SMALL_MODEL_TOOLS].sort().join() && HC.code.promptFor('small') === HC.code.SMALL_MODEL_PROMPT
    && /const own = HC\.code\.toolsFor\(sharedState\.size, buildTools\(\), conversationMsgs\.some\(\(m\) => m\.site\), conversationMsgs\)/.test(mode) && /HC\?\.code\?\.promptFor\?\.\(sharedState\.size, cdrPrefs\(\)\.memory === true\)/.test(mode));
  ok('a cloud model is never treated as small', /\/\^cloud:\/\.test\(model\) \? null/.test(mode) && /const size = HC\?\.code\?\.sizeOf\?\.\(info\?\.billions \?\? window\.HCCodeLight\?\.billionsInName\(model\)\) \|\| 'full', light = /.test(mode));
}

console.log('\nThe size of a model decides how HashGentic is set up for it:');
{
  const sizes = [[null, 'full'], [undefined, 'full'], [0, 'full'], [1.5, 'small'], [3.1, 'small'], [4.9, 'small'], [5, 'mid'], [7.6, 'mid'], [14.8, 'mid'], [15, 'full'], [32, 'full']];
  ok('under 5 billion small, under 15 mid-sized, larger or unknown given everything', sizes.every(([b, want]) => HC.code.sizeOf(b) === want),
    sizes.filter(([b, want]) => HC.code.sizeOf(b) !== want).map(([b]) => b).join());
  const list = HC.code.toolList();
  ok('a larger model is offered every tool and the full instructions', HC.code.toolsFor('full', list, '') === list && HC.code.promptFor('full', true) === HC.code.SYSTEM_PROMPT);
  ok('...which mention long-term memory only while HashGentic may use it', !/remember_fact/.test(HC.code.promptFor('full')) && /remember_fact \/ recall_facts/.test(HC.code.promptFor('full', true)) && /REASONING:/.test(HC.code.promptFor('full')));
}

console.log('\nA change and its check in one call:');
{
  const list = HC.code.toolList();
  const has = (tools) => tools.filter((t) => 'then_run' in ((t.function.parameters || {}).properties || {})).map((t) => t.function.name).sort().join();
  ok('a larger model is offered then_run on patch_file and write_file, and on no other tool', has(HC.code.toolsFor('full', list, '')) === 'patch_file,write_file', has(HC.code.toolsFor('full', list, '')));
  ok('...optional, written as shell_run takes a command', !byNameOf(list, 'patch_file').function.parameters.required.includes('then_run') && JSON.stringify(HC.code.THEN_RUN.required) === '["command"]' && HC.code.THEN_RUN.properties.args.type === 'array' && /as shell_run takes it/.test(HC.code.THEN_RUN.description));
  ok('a mid-sized or small model is not offered it', has(HC.code.toolsFor('mid', list, 'a site')) === '' && has(HC.code.toolsFor('small', list, 'a site')) === '');
  ok('the full instructions say when to use it', /A change, then its test +→ patch_file or write_file with then_run/.test(HC.code.SYSTEM_PROMPT) && !/then_run/.test(HC.code.MID_MODEL_PROMPT + HC.code.SMALL_MODEL_PROMPT));
}

console.log('\nSeveral files read in one call:');
{
  const list = HC.code.toolList();
  const read = (size) => byNameOf(HC.code.toolsFor(size, list, ''), 'read_file').function.parameters;
  ok('a small or mid-sized model is offered paths on read_file, with path no longer required', ['small', 'mid'].every((s) => read(s).properties.paths?.type === 'array' && read(s).properties.paths.items?.type === 'string' && !read(s).required.includes('path')));
  ok('...described in its few words, at most six', ['small', 'mid'].every((s) => /six/.test(read(s).properties.paths?.description || '')) && /paths/.test(HC.code.SHORT_TOOL_WORDS.read_file));
  ok('a larger model is not: it reads several files with several calls in one turn', !('paths' in read('full').properties) && read('full').required.includes('path'));
  ok('the small instructions say so', /read_file with paths/.test(HC.code.SMALL_MODEL_PROMPT));
}

console.log('\nA cut result read back by its id:');
{
  const list = HC.code.toolList();
  const read = (size) => byNameOf(HC.code.toolsFor(size, list, ''), 'read_file').function.parameters;
  ok('every model is offered result on read_file, with start_line and end_line', ['small', 'mid', 'full'].every((s) => read(s).properties.result?.type === 'string' && 'start_line' in read(s).properties && !read(s).required.includes('result')), JSON.stringify(read('full').required));
  ok('...and a larger model still gives path, which is then not read', read('full').required.includes('path') && /path is not read/.test(read('full').properties.result.description));
  ok('...described as the id a cut result names', ['small', 'mid', 'full'].every((s) => /id a cut result names/.test(read(s).properties.result?.description || '')));
}

console.log('\nA mid-sized local model:');
{
  const names = HC.code.TOOL_DEFINITIONS.map((t) => t.name);
  const list = HC.code.toolList();
  const offered = (site) => HC.code.toolsFor('mid', list, site).map((t) => t.function.name);
  ok('every tool it is offered exists', HC.code.MID_MODEL_TOOLS.every((n) => names.includes(n)));
  ok('it has a small model\'s tools, and pictures', HC.code.SMALL_MODEL_TOOLS.every((n) => offered('').includes(n)) && offered('').includes('view_image'));
  ok('photographs only when it builds a site', !offered('').includes('find_photos') && offered('BUILDING THIS SITE').includes('find_photos'));
  const prompt = HC.code.promptFor('mid');
  const named = [...prompt.matchAll(/\b([a-z]+_[a-z_]+)\b/g)].map((m) => m[1]).filter((n) => names.includes(n));
  ok('its instructions name no tool it is not given', named.length > 0 && named.every((n) => offered('').includes(n)), named.join());
  ok('its instructions carry the rule about text from tools', prompt.includes(HC.code.TOOL_TEXT_RULE));
  ok('its steps end by checking the request before finishing', /Before you finish, read the request again and make sure every thing it asks for is done/.test(prompt));
  // What it is sent before the request fits the smallest window a local model
  // is given (js/local-context.js) with room to work, as the full set did not.
  const est = (size) => Math.ceil((HC.code.promptFor(size).length + JSON.stringify(HC.code.toolsFor(size, list, '')).length) / 3.2);
  ok('its instructions and tools take under half the smallest window, and under half what a larger model is sent', est('mid') < 4096 && est('mid') < est('full') * 0.5, `${est('mid')} of ${est('full')}`);
}

console.log('\nSmall and mid-sized models write paths from the project folder:');
{
  // A model under about fifteen billion parameters copies a long path from the
  // top of the disk wrongly; "src/app.js" it gets right, and js/code/paths.js
  // writes it out in full before any tool runs.
  const list = HC.code.toolList();
  const places = (tools) => tools.flatMap((t) => Object.entries(t.function.parameters.properties).filter(([k]) => ['path', 'dir', 'from', 'to', 'cwd'].includes(k)).map(([k, v]) => [`${t.function.name}.${k}`, v.description || '']));
  for (const size of ['small', 'mid']) {
    const prompt = HC.code.promptFor(size);
    ok(`the ${size} instructions say to write paths from the project folder`, /Write paths from the project folder: src\/app\.js/.test(prompt) && !/full paths/i.test(prompt));
    const given = HC.code.toolsFor(size, list, 'a site');
    const shown = places(given);
    ok(`no tool offered to a ${size} model describes a place as absolute`, shown.length > 0 && shown.every(([, d]) => !/absolute/i.test(d)), shown.filter(([, d]) => /absolute/i.test(d)).map(([n]) => n).join());
    ok(`and each says where a path starts`, shown.filter(([n]) => !/^(grep_code|fuzzy_find)\./.test(n)).every(([, d]) => /^Project (path|folder)/.test(d)), shown.filter(([, d]) => !/^Project (path|folder)/.test(d)).map(([n]) => n).join());
  }
  const full = HC.code.toolsFor('full', list, '');
  ok('a larger model is left to describe places as they were', full === list && places(full).some(([, d]) => /^Absolute/.test(d)));
  const small = HC.code.toolsFor('small', list, '');
  const byName = new Map(list.map((t) => [t.function.name, t]));
  // A larger model's then_run is not offered to a smaller one (js/agent-loop.js runs it only where it was offered).
  const larger = (keys) => keys.filter((k) => !HC.code.LARGER_ONLY.includes(k));
  ok('only the wording changes: every tool keeps its name, arguments, types and which are required, but the arguments only a larger model is offered',
    JSON.stringify(HC.code.LARGER_ONLY) === '["then_run"]' && small.every((t) => !('then_run' in t.function.parameters.properties)) && small.every((t) => { const o = byName.get(t.function.name); const a = t.function.parameters, b = o.function.parameters;
      // ...and read_file's paths, a smaller model's own, with path then not required.
      const reads = t.function.name === 'read_file';
      return JSON.stringify(Object.keys(a.properties).filter((k) => !(reads && k === 'paths'))) === JSON.stringify(larger(Object.keys(b.properties))) && JSON.stringify(a.required) === JSON.stringify(larger(b.required).filter((k) => !(reads && k === 'path')))
        && Object.keys(a.properties).filter((k) => !(reads && k === 'paths')).every((k) => a.properties[k].type === b.properties[k].type && JSON.stringify(a.properties[k].items) === JSON.stringify(b.properties[k].items)); }));
  const mid = HC.code.toolsFor('mid', list, 'a site');
  // A mid-sized model's patch_file, shell_run and grep_code also end with an example call (scripts/checks/code-tool-examples.mjs).
  const lineOf = (t) => t.function.description.replace(`\n${HC.code.exampleLine(t.function.name)}`, '');
  ok('every tool a smaller model is offered is described in one line of its own', [...small, ...mid].every((t) => lineOf(t) === HC.code.SHORT_TOOL_WORDS[t.function.name] && !/\n/.test(lineOf(t))) && small.every((t) => !/\n/.test(t.function.description)), [...small, ...mid].filter((t) => lineOf(t) !== HC.code.SHORT_TOOL_WORDS[t.function.name]).map((t) => t.function.name).join());
  const longWords = HC.code.shortPlaces(list.filter((t) => HC.code.MID_MODEL_TOOLS.includes(t.function.name)));
  ok('which brings the tools a mid-sized model reads to under two thirds of their full length', JSON.stringify(mid).length * 3 < JSON.stringify(longWords).length * 2, `${JSON.stringify(mid).length} against ${JSON.stringify(longWords).length}`);
  ok('the rules a smaller model needs stay in its lines: exact search text, whole files only when meant, a command and its arguments apart',
    /copied exactly/.test(HC.code.SHORT_TOOL_WORDS.patch_file) && /replace_whole: true/.test(HC.code.SHORT_TOOL_WORDS.write_file) && /the program in command, the rest in args/.test(HC.code.SHORT_TOOL_WORDS.shell_run) && /only the addresses it returns/.test(HC.code.SHORT_TOOL_WORDS.find_photos));
  ok('the tools the app holds are not changed in place', places(list).some(([, d]) => /^Absolute/.test(d)));
  const fetchTool = list.find((t) => t.function.name === 'fetch_url');
  ok('an address is not a path: it is described as it was', !fetchTool || HC.code.shortPlaces([fetchTool])[0].function.parameters.properties.url.description === fetchTool.function.parameters.properties.url.description);
}

console.log('\nThe temperature the agent loop asks for:');
{
  const T = HC.code.temperatureFor;
  ok('a small model is held lowest, a larger one highest', T('small', 1) === 0.1 && T('mid', 1) === 0.2 && T('full', 1) === 0.35);
  ok('the slider is a ceiling and not a wish for more: a lower setting is obeyed', T('small', 0.05) === 0.05 && T('mid', 0.15) === 0.15 && T('full', 0) === 0);
  ok('it is never below nothing', T('small', -3) === 0);
  ok('without a figure the loop asks for 0.15, or the ceiling when that is lower', T('full', undefined) === 0.15 && T('mid', NaN) === 0.15 && T('small', null) === 0.1);
  ok('a size it does not know is held like a larger model', T('huge', 2) === 0.35 && T(undefined, 2) === 0.35);
  const P = sandbox.window.HCModelProfile;
  ok('a model that refuses sampling settings is sent none, whatever the slider says', T('full', 0.3, P.of('cloud:openai:gpt-5')) === null && T('full', undefined, 'cloud:openai:o3-mini') === null);
  ok('otherwise the slider wins over a family\'s value, inside the ceiling', T('full', 0.3, P.of('cloud:gemini:gemini-3-pro-preview')) === 0.3 && T('small', 0.5, 'qwen3:8b') === 0.1);
  ok('with no slider value, a family\'s own value', T('full', undefined, 'cloud:gemini:gemini-3-pro-preview') === 1);
  ok('a model on this computer keeps today\'s value until its own settings are switched on', HC.code.OWN_SETTINGS === false && T('full', undefined, P.of('qwen3:8b', { caps: ['thinking'] })) === 0.15);
  HC.code.OWN_SETTINGS = true;
  ok('...and then is sent none, so its packaged settings apply', T('full', undefined, P.of('qwen3:8b', { caps: ['thinking'] })) === null && T('full', 0.2, 'qwen3:8b') === 0.2);
  HC.code.OWN_SETTINGS = false;
  const store = new Map();
  sandbox.window.localStorage = { getItem: (x) => (store.has(x) ? store.get(x) : null), setItem: (x, v) => store.set(x, String(v)), removeItem: (x) => store.delete(x) };
  sandbox.localStorage = sandbox.window.localStorage;   // the page's global and window are one object in the app
  P.setFamilyTemperature(true, sandbox.window.localStorage);
  ok('with each model\'s recommended temperature switched on, a family that has one is sent it in place of the slider\'s', T('full', 0.3, 'cloud:gemini:gemini-3-pro-preview') === 1 && T('mid', 0.2, P.of('qwen3:8b', { caps: ['thinking'] })) === 0.15);
  ok('...a model with none still follows the slider, and one that refuses it is still sent none', T('full', 0.3, 'cloud:groq:some-new-model') === 0.3 && T('full', 0.3, 'cloud:openai:gpt-5') === null);
  P.setFamilyTemperature(false, sandbox.window.localStorage);
  ok('switched off, the slider wins again', T('full', 0.3, 'cloud:gemini:gemini-3-pro-preview') === 0.3);
  ok('an unknown model, or none named, is held as today', T('full', 0.3, 'cloud:groq:some-new-model') === 0.3 && T('full', 0.3) === 0.3 && T('full', undefined, null) === 0.15);
  const mode = src('modes', 'code', 'mode.js');
  ok('the agent loop asks it, with the size the run was set up for and the model in use', /const temperature = window\.HC\.code\.temperatureFor\(sharedState\.size, H\?\.selectedTemperature\?\.\(\), routing\?\.router\?\.model \|\| coderModel \|\| H\?\.selectedModel\?\.\(\)\);/.test(mode) && !/Math\.min\(H\.selectedTemperature\(\), 0\.35\)/.test(mode));
  const app = src('js', 'app.js');
  ok('a turn told to send none sends no temperature', /\.\.\.\(temperature === null \? \{\} : \{ temperature: typeof temperature === "number" \? temperature : 0\.7 \}\),/.test(app) && /generationConfig: \{ \.\.\.\(temperature === null \? \{\} : \{ temperature: typeof temperature === "number" \? temperature : 0\.7 \}\) \},/.test(app));
}

console.log('\nWhat a search by file name tells the model:');
{
  const found = HC.code.namesFound([{ path: '/p/stats.py', name: 'stats.py', score: 0 }, { path: '/p/tests/test_stats.py', name: 'test_stats.py', score: 2 }, { path: '/p/stat.py', name: 'stat.py', score: 10 }], 'stats.py');
  ok('each file with how its name matches, in words, closest first', found.files.map((f) => f.match).join() === 'the exact name,contains it,a close spelling' && found.files[0].path === '/p/stats.py' && /Closest first/.test(found.note));
  ok('no number a model could read as no match', !JSON.stringify(found).includes('score'));
  const none = HC.code.namesFound([], 'getUsr');
  ok('nothing found: it says the search is by name, and which tool looks inside files', none.files.length === 0 && /No file is named like "getUsr"/.test(none.note) && /grep_code/.test(none.note));
  ok('the tool uses it, and says so in its description', /HC\.code\.namesFound\(await HC\.invoke\('fs_fuzzy_find'/.test(src('platform', 'tauri', 'hashgentic.js'))
    && /names only: to find text inside files, use grep_code/.test(HC.code.TOOL_DEFINITIONS.find((t) => t.name === 'fuzzy_find').description));
}

console.log('\nWhat a search inside the files tells the model:');
{
  const lines = [{ path: '/p/src/billing/tax.js', line_no: 3, line: 'const RATE = 0.14;' }];
  ok('the lines it found, as they came', HC.code.linesFound(lines, 'RATE') === lines);
  const none = HC.code.linesFound([], 'calculateTax');
  ok('nothing found: nothing is known yet, and a shorter word from it to try', none.matches.length === 0
    && /No line in these files contains "calculateTax", so nothing is known about it yet\. Search a shorter word from it, such as "tax" or "calculate", or list_dir the project, before you answer or change anything\./.test(none.note), none.note);
  ok('... or a different word, for a word with no parts', /Search a different word, or list_dir/.test(HC.code.linesFound([], 'tax').note));
  ok('an answer that is not a list is passed on as it is', HC.code.linesFound('error', 'x') === 'error');
  ok('the tool uses it', /const raw = await HC\.invoke\('fs_grep', \{ dir, pattern, fileExt, skip \}\);/.test(src('platform', 'tauri', 'hashgentic.js')) && /return HC\.code\.linesFound\(raw, pattern\);/.test(src('platform', 'tauri', 'hashgentic.js')) && /return HC\.code\.linesFound\(all, pattern, true\);/.test(src('platform', 'tauri', 'hashgentic.js')));
}

console.log('\nWhich files named in an answer are not there:');
{
  const folders = { '/p/src': [{ name: 'Tax.js' }, { name: 'billing' }], '/p/src/billing': [{ name: 'order.js' }] };
  HC.guard = { allowedWithoutAsking: async (action, target) => target !== '/p/private' };
  HC.invoke = async (cmd, { path }) => { if (!(path in folders)) throw new Error(`No such file or directory: ${path}`); return folders[path]; };
  const missing = await HC.code.notThereOf(['/p/src/tax.js', '/p/src/billing/order.js', '/p/src/calculateTax.js', '/p/lib/x.js', '/p/private/a.js']);
  ok('a file whose folder does not have it, or whose folder is not there', JSON.stringify(missing) === '["/p/src/calculateTax.js","/p/lib/x.js"]', JSON.stringify(missing));
  ok('... names compared without case, as the disk does, and one that cannot be listed without asking left out', !missing.includes('/p/src/tax.js') && !missing.includes('/p/private/a.js'));
}

console.log('\nA path just outside the project:');
{
  const top = { '/work/runs/r3/project': [{ name: 'src', is_dir: true }, { name: 'package.json' }] };
  HC.guard = { projectRoot: () => '/work/runs/r3/project', allowedWithoutAsking: async () => true };
  HC.invoke = async (cmd, { path }) => { if (!(path in top)) throw new Error('No such folder'); return top[path]; };
  ok('the place inside the project it most likely meant, from the first part naming something at the top',
    await HC.code.meant('/work/runs-x/r3/project/src/text.js') === '/work/runs/r3/project/src/text.js' && await HC.code.meant('/tmp/elsewhere/package.json') === '/work/runs/r3/project/package.json');
  ok('none for a path already inside, or one naming nothing the project has', await HC.code.meant('/work/runs/r3/project/src/a.js') === '' && await HC.code.meant('/etc/hosts') === '' && await HC.code.meant('') === '');
  const refusal = await HC.code.refused('write', '/work/runs-x/r3/project/src/text.js');
  ok('a refusal says so, and which path to use', refusal.message === 'Permission denied: write /work/runs-x/r3/project/src/text.js. That is outside the open project. The same place inside it is /work/runs/r3/project/src/text.js: use that path.', refusal.message);
  const said = (await HC.code.refused('read', '/etc/hosts')).message;
  ok('with no place to suggest, it says the no was the person\'s, not the file system\'s', said.startsWith('Permission denied: read /etc/hosts. The person was asked and said no.') && /not a file-system permission/.test(said) && /do not try another way/.test(said), said);
  HC.guard.isProtected = (action, target) => target === '/etc/hosts';
  ok('... and a place the app protects is named as that', (await HC.code.refused('read', '/etc/hosts')).message === 'Permission denied: read /etc/hosts. The app protects this place, and no permission opens it.');
  delete HC.guard.isProtected;
  ok('a delete, a move, a command and a page refused say whose no it was too', (src('platform', 'tauri', 'hashgentic.js').match(/throw new Error\(`Permission denied: (?:delete|shell|move|move to|fetch) \$\{\w+\}\. \$\{HC\.code\.whyNo\('(?:delete|shell|write|fetch)', \w+\)\}`\)/g) || []).length === 5);
  const tools = src('platform', 'tauri', 'hashgentic.js');
  ok('every read, write, listing and search refused says it', (tools.match(/if \(!ok\) throw await HC\.code\.refused\('(?:read|write|list|search)', (?:path|dir)\);/g) || []).length === 8 && !/throw new Error\(`Permission denied: (?:read|write|list|search) /.test(tools));
}

console.log('\nA read of a path with no file:');
{
  const missing = HC.code.notThere(new Error("ENOENT: no such file or directory, stat '/p/range.js'"));
  ok('says how to find the file meant', /no such file[\s\S]*find it by name with fuzzy_find, or list_dir the folder/.test(missing.message));
  ok('... in the words the native side uses too', /fuzzy_find/.test(HC.code.notThere(new Error('No such file or directory (os error 2)')).message));
  const other = new Error('Permission denied: read /p/a.js');
  ok('any other error is passed on as it is', HC.code.notThere(other) === other);
  ok('read_file uses it', /HC\.code\.readFile\(p\.path, p\.start_line \?\? null, p\.end_line \?\? null\)\.then\(\(t\) => HC\.code\.withCodes\(t\), \(e\) => \{ throw HC\.code\.notThere\(e\); \}\)/.test(src('platform', 'tauri', 'hashgentic.js')));
}

console.log('\nA packed file is not written as text:');
{
  const write = HC.code.TOOL_DEFINITIONS.find((t) => t.name === 'write_file');
  const wrote = [];
  const keep = HC.code.writeFile;
  HC.code.writeFile = async (path) => { wrote.push(path); return { ok: true }; };
  const refusal = async (path) => { try { await write.fn({ path, content: '<w:document>...</w:document>' }); return ''; } catch (e) { return String(e.message); } };
  const said = await refusal('/work/Proposal.docx');
  ok('a Word file written as text is refused, saying how to make one, and nothing reaches the disk', /A \.docx file is packed, not text/.test(said) && /execute_python \(python-docx for \.docx/.test(said) && /\/output\/<name>/.test(said) && wrote.length === 0, said);
  ok('...and so is a spreadsheet, a PDF, an archive or a picture, whatever the case of its name', (await Promise.all(['/w/a.XLSX', '/w/b.pdf', '/w/c.zip', '/w/d.png', '/w/e.jpeg'].map(refusal))).every((m) => /is packed, not text/.test(m)) && wrote.length === 0);
  await write.fn({ path: '/work/README.md', content: '# Title' });
  await write.fn({ path: '/work/logo.svg', content: '<svg/>' });
  ok('...while text files, a drawing written as text among them, are written as before', wrote.join() === '/work/README.md,/work/logo.svg');
  HC.code.writeFile = keep;
}

console.log('\nWhere a command runs:');
{
  const asked = [];
  const sent = [];
  HC.guard = { request: async (action, target) => { asked.push(target); return true; }, projectRoot: () => '/work/app' };
  HC.invoke = async (cmd, args) => { sent.push(args); return { stdout: '', stderr: '', code: 0 }; };
  await HC.code.shellRun('npm', ['test']);
  ok('a command given no folder runs in the open project', sent[0].cwd === '/work/app', JSON.stringify(sent[0]));
  ok('and the question names that folder', asked[0] === 'npm test (in /work/app)', asked[0]);
  await HC.code.shellRun('npm', ['test'], '/work/app/pkg');
  ok('a folder the agent names is kept', sent[1].cwd === '/work/app/pkg');
  HC.guard.projectRoot = () => null;
  await HC.code.shellRun('ls', []);
  ok('with no project open, none is made up', sent[2].cwd === null && asked[2] === 'ls');
  await HC.code.shellRun('npm test', []);
  ok('a whole line written as the command is split into program and arguments', sent[3].command === 'npm' && JSON.stringify(sent[3].args) === '["test"]');
  await HC.code.shellRun('git commit -m "two words"');
  ok('quotes keep a spaced argument whole', JSON.stringify(sent[4].args) === '["commit","-m","two words"]');
  let refused = '';
  try { await HC.code.shellRun('cat a.txt > b.txt', []); } catch (e) { refused = String(e.message); }
  ok('a line that needs a shell is refused, saying what to do', /not a shell line/.test(refused) && /narrowed with \| grep, head, tail, wc, sort or uniq/.test(refused) && sent.length === 5);
  await HC.code.shellRun('mkdir -p', ['/work/factory eyes']);
  ok('a program written with a flag, its other arguments given apart, is split and the flag goes first', sent[5].command === 'mkdir' && JSON.stringify(sent[5].args) === '["-p","/work/factory eyes"]', JSON.stringify(sent[5]));
  await HC.code.shellRun('/Applications/My Tool/bin/tool', ['--version']);
  ok('...while a program named by a path that holds a space is left whole', sent[6].command === '/Applications/My Tool/bin/tool' && JSON.stringify(sent[6].args) === '["--version"]', JSON.stringify(sent[6]));
  await HC.code.shellRun('python3', ['python3', '-c', 'print(1)']);
  ok('a program written again as the first of its arguments runs once, not on a file of its own name', sent[7].command === 'python3' && JSON.stringify(sent[7].args) === '["-c","print(1)"]', JSON.stringify(sent[7]));
  await HC.code.shellRun('echo', ['echo']);
  ok('...while a lone argument that happens to be its name is kept', JSON.stringify(sent[8].args) === '["echo"]', JSON.stringify(sent[8]));
  sent.splice(5);
  // With js/code/pipe.js loaded, as in the app: a line whose pipes only narrow the output runs its first program.
  vm.runInContext(src('js', 'code', 'pipe.js'), sandbox, { filename: 'pipe.js' });
  HC.invoke = async (cmd, args) => { sent.push(args); return { stdout: 'GPU one\ncpu two\ngpu three\n', stderr: 'warning\n', code: 0, timedOut: false, truncated: false }; };
  const piped = await HC.code.shellRun('ioreg -l 2>/dev/null | grep -i gpu | head -1', []);
  ok('a line piped into filters runs only its first program, asked about as that program', sent[5].command === 'ioreg' && JSON.stringify(sent[5].args) === '["-l"]' && asked.at(-1) === 'ioreg -l', JSON.stringify(sent[5]));
  ok('...and the app narrows what it printed, and says so', piped.stdout === 'GPU one\n' && piped.stderr === '' && /applied \| grep -i gpu \| head -1 2>\/dev\/null to its output itself/.test(piped.note), JSON.stringify(piped));
  sent.splice(5);
  ok('a wildcard or a variable needs a shell too', HC.code.splitCommandLine('ls *.js') === null && HC.code.splitCommandLine('echo $HOME') === null);
  ok('on Windows a backslash separates folders', JSON.stringify(HC.code.splitCommandLine('python C:\\proj\\test.py', { windows: true })) === '["python","C:\\\\proj\\\\test.py"]');
  ok('elsewhere a backslash is an escape, which needs a shell', HC.code.splitCommandLine('python C:\\proj\\test.py') === null);
  ok('on Windows %NAME% is a variable, which needs a shell', HC.code.splitCommandLine('echo %PATH%', { windows: true }) === null);
  HC.code.platform = { os: 'windows' };
  HC.guard.projectRoot = () => 'C:\\work\\app';
  await HC.code.shellRun('node test\\run.js');
  ok('the app reads a Windows line as Windows does', sent[5].command === 'node' && JSON.stringify(sent[5].args) === '["test\\\\run.js"]', JSON.stringify(sent[5]));
  await HC.code.shellRun('mkdir -p data/raw/2026');
  ok('on Windows mkdir, part of cmd, is run through cmd, -p dropped and its slashes turned', sent[6].command === 'cmd' && JSON.stringify(sent[6].args) === '["/d","/c","mkdir","data\\\\raw\\\\2026"]', JSON.stringify(sent[6]));
  ok('... and the question shows what really runs', asked[asked.length - 1].startsWith('cmd /d /c mkdir data\\raw\\2026'));
  await HC.code.shellRun('dir', ['src']);
  ok('so is dir, with its argument as given', sent[7].command === 'cmd' && JSON.stringify(sent[7].args) === '["/d","/c","dir","src"]');
  let cmdRefused = '';
  try { await HC.code.shellRun('del', ['a.txt&calc']); } catch (e) { cmdRefused = String(e.message); }
  ok('an argument cmd would read as part of a command is refused, and nothing runs', /part of cmd on Windows/.test(cmdRefused) && sent.length === 8);
  await HC.code.shellRun('node', ['-v']);
  ok('a real program is started as it is', sent[8].command === 'node');
  delete HC.code.platform;
  await HC.code.shellRun('mkdir', ['-p', 'a/b']);
  ok('elsewhere mkdir is the program it is', sent[9].command === 'mkdir' && JSON.stringify(sent[9].args) === '["-p","a/b"]');
}

console.log('\nReal photographs of a site\'s subject:');
{
  const box = { window: {}, console, JSON, Object, Array, String, Number, Math, Promise, Error, Map, Set, setTimeout, clearTimeout, AbortController, encodeURIComponent };
  box.HC = box.window.HC = {};
  let asked = [];
  let answer = [];
  const questions = [];
  let allow = true;
  let working = 0;
  box.HC.guard = { request: async (action, target, reason) => { questions.push({ action, target, reason }); return allow; }, busy: () => { working++; return { done: () => { working--; } }; } };
  box.fetch = async (url) => { asked.push(String(url)); return { ok: true, json: async () => ({ results: answer }) }; };
  vm.createContext(box);
  vm.runInContext(src('js', 'swarm', 'photos.js'), box, { filename: 'photos.js' });
  vm.runInContext(src('platform', 'tauri', 'hashgentic.js'), box, { filename: 'hashgentic.js' });
  const tool = box.window.HC.code.TOOL_DEFINITIONS.find((t) => t.name === 'find_photos');
  ok('HashGentic has a tool for them', !!tool && /Openverse/.test(tool.description) && /credit/.test(tool.description));
  ok('...that asks for the thing itself, never pictures taken with it', /naming the thing itself the page shows or sells: for a shop that sells drones, "quadcopter drone", not pictures taken with one/.test(tool.description));
  const photo = (n) => ({ url: `https://live.example.org/p${n}.jpg`, title: `Diamond ring ${n}`, creator: 'A. Maker', license: 'by', license_version: '2.0', width: 1600, height: 1000, foreign_landing_url: `https://example.org/photo/${n}` });
  answer = [photo(1), photo(2), photo(3)];
  box.window.HCSwarmPhotos.allowed = () => true;
  const found = JSON.parse(await tool.fn({ subject: 'diamond ring', count: 2 }));
  ok('it searches for the subject alone, and returns the photos asked for with their credit and page',
    asked.length === 1 && /q=diamond%20ring/.test(asked[0]) && found.photos.length === 2
    && found.photos[0].url === 'https://live.example.org/p1.jpg' && /by A\. Maker \(CC BY 2\.0\)/.test(found.photos[0].credit) && found.photos[0].page === 'https://example.org/photo/1');
  ok('and says they are to be used exactly and credited', /exactly/.test(found.note) && /Credit each one/.test(found.note));
  ok('the person is asked first, as for a web page, with the words and the host, and the wait shows while it runs',
    questions.length === 1 && questions[0].action === 'fetch' && /^https:\/\/api\.openverse\.org\/v1\/images\/\?q=diamond%20ring/.test(questions[0].target) && /diamond ring/.test(questions[0].reason) && working === 0);
  allow = false; asked = [];
  let refused = '';
  try { await tool.fn({ subject: 'diamond ring' }); } catch (e) { refused = String(e.message); }
  ok('when the person says no, nothing is searched and the model is told so', asked.length === 0 && /^Permission denied: photo search/.test(refused) && working === 0);
  allow = true;
  answer = [];
  const none = JSON.parse(await tool.fn({ subject: 'xyzzy plugh' }));
  ok('with none found, it says to draw the imagery and write no address', none.photos.length === 0 && /write no image address/.test(none.note));
  box.window.HCSwarmPhotos.allowed = () => false;
  asked = [];
  const off = JSON.parse(await tool.fn({ subject: 'diamond ring' }));
  const askedBefore = questions.length;
  ok('with the setting off or Local only on, nothing is searched, and nobody is asked', asked.length === 0 && questions.length === askedBefore && off.photos.length === 0 && /off in Settings/.test(off.note));
  box.window.HCSwarmPhotos.allowed = () => true;
  ok('words that cannot be a search are not asked about or sent', (await tool.fn({ subject: '!!' }), questions.length === askedBefore && asked.length === 0));
  box.window.HCSwarmPhotos.allowed = () => false;
  const prompt = box.window.HC.code.SYSTEM_PROMPT;
  ok('the instructions send a site that shows its subject to it, and name the image hosts that are gone', /find_photos\(subject\)/.test(prompt) && /via\.placeholder\.com and source\.unsplash\.com no longer serve images/.test(prompt));
  ok('a small model is not offered it', !box.window.HC.code.SMALL_MODEL_TOOLS.includes('find_photos'));
}

console.log('\nA web search asks first, for each service it would reach:');
{
  const box = { window: {}, console, JSON, Object, Array, String, Number, Math, Promise, Error, Map, Set, setTimeout, clearTimeout, AbortController, encodeURIComponent };
  box.HC = box.window.HC = {};
  const questions = [];
  let allow = true;
  let working = 0;
  box.HC.guard = { request: async (action, target, reason) => { questions.push({ action, target, reason }); return allow; }, busy: () => { working++; return { done: () => { working--; } }; } };
  const sent = [];
  box.fetch = async (url) => { sent.push(String(url)); return { ok: true, json: async () => ({ AbstractText: 'A capybara is a rodent.', Heading: 'Capybara', AbstractURL: 'https://example.org/capybara', RelatedTopics: [] }) }; };
  let keyed = false;
  let tavilyAnswer = [{ title: 'Doc', snippet: 'text', url: 'https://example.org/d' }];
  box.window._H = { tavilyReady: () => keyed, tavilySearch: async () => { sent.push('tavily'); return tavilyAnswer; } };
  vm.createContext(box);
  vm.runInContext(src('platform', 'tauri', 'hashgentic.js'), box, { filename: 'hashgentic.js' });
  const tool = box.window.HC.code.TOOL_DEFINITIONS.find((t) => t.name === 'web_search');
  const reset = () => { questions.length = 0; sent.length = 0; allow = true; };

  reset();
  const free = JSON.parse(await tool.fn({ query: 'capybara facts' }));
  ok('with no search key, the person is asked about DuckDuckGo, with the words, before anything is sent',
    questions.length === 1 && questions[0].action === 'fetch' && /^https:\/\/api\.duckduckgo\.com\/\?q=capybara%20facts/.test(questions[0].target) && /capybara facts/.test(questions[0].reason) && sent.length === 1 && free.source === 'duckduckgo-instant-answer' && working === 0);

  reset(); keyed = true;
  const viaKey = JSON.parse(await tool.fn({ query: 'rust lifetimes' }));
  ok('with a key set, the question is about Tavily, and the free service is not reached when Tavily answers',
    questions.length === 1 && questions[0].target === 'https://api.tavily.com/search' && /rust lifetimes/.test(questions[0].reason) && viaKey.source === 'tavily' && !sent.some((u) => /duckduckgo/.test(u)) && working === 0);

  reset(); tavilyAnswer = null;
  await tool.fn({ query: 'rust lifetimes' });
  ok('if Tavily gives nothing, DuckDuckGo is a second service and is asked about separately',
    questions.length === 2 && questions[1].target.startsWith('https://api.duckduckgo.com/') && sent.some((u) => /duckduckgo/.test(u)) && working === 0);
  tavilyAnswer = [{ title: 'Doc', snippet: 'text', url: 'https://example.org/d' }];

  reset(); allow = false;
  let refused = '';
  try { await tool.fn({ query: 'rust lifetimes' }); } catch (e) { refused = String(e.message); }
  ok('when the person says no to Tavily, nothing is sent anywhere and the model is told so, not that search is unavailable',
    /^Permission denied: web search/.test(refused) && sent.length === 0 && questions.length === 1 && working === 0);

  reset(); keyed = false; allow = false;
  refused = '';
  try { await tool.fn({ query: 'capybara facts' }); } catch (e) { refused = String(e.message); }
  ok('...and the same for DuckDuckGo', /^Permission denied: web search/.test(refused) && sent.length === 0 && working === 0);

  reset();
  const none = JSON.parse(await tool.fn({ query: '   ' }));
  ok('an empty query asks nothing and sends nothing', !!none.error && questions.length === 0 && sent.length === 0);

  reset();
  const long = 'x'.repeat(300);
  await tool.fn({ query: long });
  ok('a long query is shown cut short in the question but sent whole', questions[0].reason.length < 120 && sent[0].includes('x'.repeat(300)));
  ok('the page says whether a search key is set, so the question names the right service', /tavilyReady: \(\) => !!\(tavilyKeyEl\.value/.test(src('js', 'app.js')));

  // Keenable: after Tavily, before DuckDuckGo, and asked about the same way.
  let keenableKeyed = false;
  let keenableAnswer = [{ title: 'Doc', snippet: 'text', url: 'https://example.org/k' }];
  box.window._H.keenableReady = () => keenableKeyed;
  box.window._H.keenableSearch = async () => { sent.push('keenable'); return keenableAnswer; };

  reset(); keyed = false; keenableKeyed = true;
  const viaKeenable = JSON.parse(await tool.fn({ query: 'rust lifetimes' }));
  ok('with only a Keenable key, the question names Keenable, with the words, and DuckDuckGo is not reached when Keenable answers',
    questions.length === 1 && questions[0].target === 'https://api.keenable.ai/v1/search' && /rust lifetimes/.test(questions[0].reason) && viaKeenable.source === 'keenable' && sent.join() === 'keenable' && working === 0);

  reset(); keyed = true;
  const tavilyFirst = JSON.parse(await tool.fn({ query: 'rust lifetimes' }));
  ok('with both keys, Tavily is asked first and Keenable is not reached when Tavily answers',
    tavilyFirst.source === 'tavily' && questions.length === 1 && questions[0].target === 'https://api.tavily.com/search' && !sent.includes('keenable'));

  reset(); tavilyAnswer = null;
  const afterTavily = JSON.parse(await tool.fn({ query: 'rust lifetimes' }));
  ok('if Tavily gives nothing, Keenable is asked about separately and answers',
    afterTavily.source === 'keenable' && questions.length === 2 && questions[1].target === 'https://api.keenable.ai/v1/search' && sent.includes('keenable') && !sent.some((u) => /duckduckgo/.test(u)));

  reset(); keenableAnswer = [];
  await tool.fn({ query: 'rust lifetimes' });
  ok('if Keenable finds nothing too, DuckDuckGo is next and is asked about separately',
    questions.length === 3 && questions[2].target.startsWith('https://api.duckduckgo.com/') && sent.some((u) => /duckduckgo/.test(u)) && working === 0);
  keenableAnswer = [{ title: 'Doc', snippet: 'text', url: 'https://example.org/k' }];
  tavilyAnswer = [{ title: 'Doc', snippet: 'text', url: 'https://example.org/d' }];

  reset(); keyed = false; allow = false;
  refused = '';
  try { await tool.fn({ query: 'rust lifetimes' }); } catch (e) { refused = String(e.message); }
  ok('when the person says no to Keenable, nothing is sent anywhere and the model is told so',
    /^Permission denied: web search/.test(refused) && sent.length === 0 && questions.length === 1 && working === 0);
  // The real Keenable function, with a stand-in fetch, for addresses.
  reset(); keenableKeyed = true; keyed = false;
  const addressFetch = [];
  const searchBox = { window: {}, encodeURIComponent, decodeURIComponent, URL, JSON, Set, AbortSignal };
  vm.createContext(searchBox);
  vm.runInContext(src('js', 'chat', 'web-search.js'), searchBox, { filename: 'web-search.js' });
  const realSearch = searchBox.window.HCWebSearch;
  const stubSearch = box.window._H.keenableSearch;
  box.window.HCWebSearch = realSearch;
  box.window._H.keenableSearch = (query, limit) => realSearch.keenable(query, limit, {
    key: 'keen_test',
    fetch: async (url) => { addressFetch.push(String(url)); return { ok: true, json: async () => ({ results: keenableAnswer }) }; },
  });
  for (const query of ['https://example.com/docs', 'site:example.com/docs']) {
    reset();
    const skipped = JSON.parse(await tool.fn({ query }));
    ok(query + ': HashGentic does not ask about Keenable or send to it, and asks DuckDuckGo instead',
      questions.length === 1 && questions[0].target.startsWith('https://api.duckduckgo.com/') &&
      addressFetch.length === 0 && !sent.some((u) => u.includes('keenable')) && skipped.source === 'duckduckgo-instant-answer' && working === 0);
  }
  reset();
  await tool.fn({ query: 'rust lifetimes' });
  ok('HashGentic still searches with Keenable for words', addressFetch.length === 1 && addressFetch[0] === 'https://api.keenable.ai/v1/search');
  box.window._H.keenableSearch = stubSearch;
  delete box.window.HCWebSearch;

  keenableKeyed = false; allow = true;
  ok('the page says whether a Keenable key is set, so the question names the right service', /keenableReady: \(\) => !!\(keenableKeyEl\.value/.test(src('js', 'app.js')));
}

console.log('\nA site HashGentic builds is held to the bar the Swarm\'s are:');
{
  const box = { window: {}, console, JSON, Object, Array, String, Number, Math, Promise, Error, Map, Set };
  box.HC = box.window.HC = {};
  vm.createContext(box);
  vm.runInContext(src('js', 'swarm', 'web-brief.js'), box, { filename: 'web-brief.js' });
  vm.runInContext(src('platform', 'tauri', 'hashgentic.js'), box, { filename: 'hashgentic.js' });
  const W = box.window.HCSwarmWebBrief;
  const site = box.window.HC.code.siteBrief('make a website in this folder for a diamond store called luis diamond');
  ok('a request to build a site gets the bar', /^BUILDING THIS SITE/.test(site)
    && ['content', 'identity', 'logo', 'firstScreen', 'works', 'motion', 'scriptClasses'].every((k) => site.includes(W.BAR[k])));
  ok('with photographs from find_photos, credited, and files written with the file tools', /find_photos/.test(site) && /credit each one/.test(site) && /write_file/.test(site) && /patch_file/.test(site));
  ok('and nothing of the Swarm\'s own: no fenced files, no other agents', !/fenced block/.test(site) && !/agent/i.test(site));
  ok('a request that is not for the web gets nothing', box.window.HC.code.siteBrief('rename the helper in utils.py') === '');
  const H = box.window.HC.code;
  ok('a change to a site the project already has gets nothing', ['make the navbar css sticky', 'fix the html form so it submits', 'change the website\'s button colour to green', 'add a contact section to the landing page'].every((t) => H.siteBrief(t, { hasPage: true }) === ''));
  ok('...unless it asks for a new or rebuilt site', /^BUILDING THIS SITE/.test(H.siteBrief('redesign the website for the bakery', { hasPage: true })) && /^BUILDING THIS SITE/.test(H.siteBrief('build a new landing page for the app', { hasPage: true })) && /^BUILDING THIS SITE/.test(H.siteBrief('start over and make the portfolio from scratch', { hasPage: true })));
  ok('with no page yet, a request to make one gets the bar, a question about one does not', /^BUILDING THIS SITE/.test(H.siteBrief('create a portfolio website for a photographer', { hasPage: false })) && H.siteBrief('why does my css grid overflow?', { hasPage: false }) === '');
  ok('whether a project has a page is read from its top folder, src and public, quietly', /for \(const dir of \[base, `\$\{base\}\$\{sep\}src`, `\$\{base\}\$\{sep\}public`\]\)/.test(src('platform', 'tauri', 'hashgentic.js')) && /HC\.code\.listQuietly\(dir\)/.test(src('platform', 'tauri', 'hashgentic.js')));
  ok('the Swarm\'s brief is built from the same lines', ['content', 'identity', 'logo', 'firstScreen', 'works', 'motion', 'scriptClasses'].every((k) => W.brief({ task: 'a landing page', siteFiles: [] }).includes(W.BAR[k])));
  const mode = src('modes', 'code', 'mode.js');
  ok('HashGentic gives it with such a request, never to a small model',
    /const site = size === 'small' \? '' : \(HC\?\.code\?\.siteBrief\?\.\(task, \{ hasPage: await HC\.code\.hasPage\?\.\(root\) \}\) \|\| ''\);/.test(mode) && /if \(site\) lines\.push\(String\(site\)\);/.test(src('js', 'code', 'context.js'))
    && /const context = window\.HCCodeTalk\?\.isSmallTalk\(task\) \? null : window\.HCCodeContext\?\.forRequest\(\{ site, activeFile: root && sharedState\.activeFile, facts:/.test(mode) && /\.\.\.\(context \? \{ context \} : \{\}\), \.\.\.\(site \? \{ site: true \} : \{\}\)/.test(mode));
}

console.log('\nThe instructions stay the same from one request to the next:');
{
  const mode = src('modes', 'code', 'mode.js');
  const at = mode.indexOf('    function sysPrompt(extra) {');
  const sys = mode.slice(at, mode.indexOf('\n    }\n', at));
  ok('nothing that belongs to one request is in them', sys.length > 500 && !/memRecall|activeFile|siteBrief|Date\.now|new Date/.test(sys));
  ok('the file open goes with the request, and remembered facts only while HashGentic may use memory', /activeFile: root && sharedState\.activeFile, facts: cdrPrefs\(\)\.memory !== true \? \[\] : \(\(\) => \{ try \{ return window\._H\?\.memRecall\?\.\(task, 4\)/.test(mode));
  ok('a site\'s tools, once offered in a conversation, stay offered', /conversationMsgs\.some\(\(m\) => m\.site\)/.test(mode));
  ok('every model call says the conversation will be sent again', /router\.turn\(\{[^}]*cache: true[^}]*\}\)/.test(mode) && (mode.match(/cache: true/g) || []).length === 1);
}

console.log('\nThe project is known from the start of a conversation:');
{
  const mode = src('modes', 'code', 'mode.js');
  ok('its top folder and its notes are read once a project, with its checks', /sharedState\.projectChecks = \{ root, checks, \.\.\.\(await window\.HCCodeContext\?\.readProject\(root, io\)\) \}/.test(mode));
  ok('the top folder is named in the instructions, sized to the model', /window\.HCCodeContext\?\.projectPicture\(known\.entries, sharedState\.size\)/.test(mode));
  ok('the notes go with the instructions for the first request to carry, marked as any material is', /window\.HCCodeContext\.systemTurn\(sysPrompt\(\), sharedState\.projectChecks\?\.root === sharedState\.projectRoot \? sharedState\.projectChecks : null, sharedState\.size, window\.HCSources\?\.mark,/.test(mode));
  ok('every place the instructions are set sets both', !/conversationMsgs\[0\]\.content = sysPrompt\(\)/.test(mode) && (mode.match(/conversationMsgs\[0\] = systemTurn\(\)/g) || []).length === 4 && /conversationMsgs = \[systemTurn\(\)\]/.test(mode));
}

console.log('\nAn edit that leaves the file as it was is not a change:');
{
  const box = { window: {}, console, TextEncoder, TextDecoder, atob, btoa };
  box.HC = box.window.HC = {};
  vm.createContext(box);
  vm.runInContext(src('js', 'code', 'patch.js'), box, { filename: 'patch.js' });
  vm.runInContext(src('platform', 'tauri', 'hashgentic.js'), box, { filename: 'hashgentic.js' });
  const T = box.window.HC;
  let file = '<main>\n  <h1>Orchard Crumb</h1>\n</main>\n';
  let writes = 0, dropped = 0;
  T.guard = { request: async () => true };
  T.undo = { capture: async () => ({ existed: true, content: file }), drop: async () => { dropped++; }, seal: async () => {} };
  T.invoke = async (cmd, a) => {
    if (cmd === 'fs_write_file') { writes++; file = a.content; return null; }
    if (cmd === 'fs_read_base64') return { base64: Buffer.from(file).toString('base64') };
    return null;
  };
  const tool = (name) => T.code.TOOL_DEFINITIONS.find((t) => t.name === name).fn;
  const why = async (fn) => { try { await fn(); return ''; } catch (e) { return String(e.message); } };
  const same = await why(() => tool('patch_file')({ path: '/p/index.html', search: '<h1>Orchard Crumb</h1>', replace: '<h1>Orchard Crumb</h1>' }));
  ok('a patch whose replace puts back what is there is not written, and fails saying nothing changed', writes === 0 && dropped === 1 && /^Nothing was changed: index\.html already holds exactly this text, since what replace puts in is what is there now\..*never say it was changed\.$/.test(same), same);
  const whole = await why(() => tool('write_file')({ path: '/p/index.html', content: file }));
  ok('so is a file written whole with what it holds', writes === 0 && /^Nothing was changed: index\.html already holds exactly this text\. /.test(whole), whole);
  const real = await why(() => tool('patch_file')({ path: '/p/index.html', search: '<h1>Orchard Crumb</h1>', replace: '<h1>Orchard Crumb Bakery</h1>' }));
  ok('a real change is written as before', real === '' && writes === 1 && file.includes('Orchard Crumb Bakery'), real);
  T.undo.capture = async () => ({ existed: false, content: null });
  const fresh = await why(() => tool('write_file')({ path: '/p/new.css', content: '' }));
  ok('a new file is written, even an empty one', fresh === '' && writes === 2, fresh);
}

console.log('\ngrep_code reads a pattern written as a regular expression:');
{
  const box = { window: {}, console, TextEncoder };
  box.HC = box.window.HC = {};
  vm.createContext(box);
  vm.runInContext(src('platform', 'tauri', 'hashgentic.js'), box, { filename: 'hashgentic.js' });
  const T = box.window.HC;
  const looks = T.code.looksLikePattern;
  ok('plain text stays plain text', !looks('useState') && !looks('foo.bar') && !looks('price ($)') && !looks('.modal-overlay {'));
  ok('alternatives, wildcards, classes and escapes are patterns, one letter or one picture an alternative too',
    looks('founded|established') && looks('over.*decade') && looks('function\\s+render') && looks('a|b') && looks('[\u{1F495}\u{1F3B2}]') && looks('\\p{Emoji}'));
  const lines = { '/p/index.html': ['<p class="badge">Over 20 Years of Trusted Care</p>', '<h1>Orchard Crumb</h1>', '<p>Founded in the village</p>', '<footer>Made with \u{1F495}</footer>'], '/p/style.css': ['.modal-overlay {', '  inset: 0;'] };
  T.guard = { request: async () => true };
  const asked = [];
  // The search as src-tauri/src/commands/fs.rs makes it: plain text, or with regex a pattern, refused by name when it cannot be read.
  T.invoke = async (cmd, a) => {
    if (cmd !== 'fs_grep') return null;
    asked.push(`${a.regex ? 'pattern' : 'text'}:${a.pattern}`);
    let re = null;
    if (a.regex) { try { re = new RegExp(a.pattern, 'iu'); } catch { throw new Error('Not a pattern this search reads'); } }
    const out = [];
    for (const [path, list] of Object.entries(lines)) list.forEach((line, n) => { if (re ? re.test(line) : line.toLowerCase().includes(String(a.pattern).toLowerCase())) out.push({ path, line_no: n + 1, line, context: line }); });
    return out;
  };
  const tool = T.code.TOOL_DEFINITIONS.find((t) => t.name === 'grep_code').fn;
  const found = await tool({ dir: '/p', pattern: '20|twenty|decade|years' });
  ok('a pattern of alternatives finds the lines that hold any of them', Array.isArray(found) && found.length === 1 && found[0].line.includes('Over 20 Years'), JSON.stringify(found));
  const across = await tool({ dir: '/p', pattern: 'over.*years|founded' });
  ok('...each once, in the order of the files', Array.isArray(across) && across.map((m) => m.line_no).join() === '1,3', JSON.stringify(across));
  const picture = await tool({ dir: '/p', pattern: '\u2728|\u{1F495}' });
  ok('an alternative of one character, a picture here, is searched as a pattern, not as text', Array.isArray(picture) && picture.length === 1 && picture[0].line_no === 4, JSON.stringify(picture));
  const none = await tool({ dir: '/p', pattern: 'established|since' });
  ok('nothing found says it was read as a regular expression', none && none.matches && none.matches.length === 0 && /matches "established\|since", read as a regular expression, case-insensitive/.test(none.note), JSON.stringify(none));
  asked.length = 0;
  const plainOne = await tool({ dir: '/p', pattern: 'Orchard' });
  ok('plain text is one search, as before', Array.isArray(plainOne) && plainOne.length === 1 && asked.join() === 'text:Orchard');
  asked.length = 0;
  await tool({ dir: '/p', pattern: 'a|b' });
  ok('a pattern is one search as text and one as a pattern, made by the search itself', asked.join() === 'text:a|b,pattern:a|b');
  const literal = await tool({ dir: '/p', pattern: '.modal-overlay {' });
  ok('a line holding the pattern as plain text is found', Array.isArray(literal) && literal.length === 1);
  const unread = await tool({ dir: '/p', pattern: '(unclosed|x' });
  ok('a pattern the search cannot read is searched as plain text, and an empty answer says so', unread && unread.matches && unread.matches.length === 0 && /contains "\(unclosed\|x", searched as plain text, since it is not a regular expression this search reads/.test(unread.note), JSON.stringify(unread));
  const rust = src('..', 'src-tauri', 'src', 'commands', 'fs.rs');
  ok('...the words it is refused with are the ones the search uses', /pub const NOT_A_PATTERN: &str = "Not a pattern this search reads";/.test(rust) && src('platform', 'tauri', 'hashgentic.js').includes("includes('Not a pattern this search reads')"));
  ok('the search reads the pattern with the regex crate, ignoring case and within a size limit', /regex::RegexBuilder::new\(pattern\)\s*\.case_insensitive\(true\)\s*\.size_limit\(/.test(rust) && /regex: Option<bool>/.test(rust));
  ok('its description says a regular expression works', /regular expression/.test(T.code.TOOL_DEFINITIONS.find((t) => t.name === 'grep_code').parameters.pattern.description));
}

console.log('\nToday\'s date, and using tools well:');
{
  ok('today\'s date is a line of its own, in English words', HC.code.dateLine(new Date(2026, 9, 15)) === '\nToday is Thursday, 15 October 2026.');
  ok('a date that is not one adds nothing', HC.code.dateLine(new Date('not a date')) === '' && HC.code.dateLine(null) === '');
  const full = HC.code.SYSTEM_PROMPT;
  ok('the full instructions no longer send a model to current_datetime before every date', !/current_datetime first/.test(full) && /line that starts "Today is"\. current_datetime only for the time of day/.test(full));
  ok('they ask for a tool only when its answer changes what comes next, reads together, and a failed call changed', /USING TOOLS WELL:/.test(full) && /only when its answer changes what you do next/.test(full) && /Reads that do not depend on each other go in one turn/.test(full) && /fails the same way if it is made the same way/.test(full));
  ok('they keep web searches to what the request needs and cannot be known', /Search the web only for what this request needs and you cannot know/.test(full));
  ok('they say a change, a pass or a search found is only what a tool result shows', /Never say any of these happened unless a tool result above shows it\./.test(full));
  for (const [size, prompt] of [['small', HC.code.SMALL_MODEL_PROMPT], ['mid', HC.code.MID_MODEL_PROMPT]]) {
    ok(`a ${size} model is told how to make a folder, that a failed call must change, and never to say it changed what it did not`, /Make a folder with shell_run: command "mkdir", args \["-p", the folder\]/.test(prompt) && /same call fails again|fails again if made the same way/.test(prompt) && /Never say (?:you changed a file|a file was changed)/.test(prompt));
  }
  ok('they keep a model to what was asked: no unasked features, files or fixes, the smaller reading when unclear', /SCOPE — DO WHAT WAS ASKED, NOTHING MORE:/.test(full) && /No extra features, sections, pages, settings, refactors, renames or comments it did not ask for/.test(full) && /Never make a file the request does not need: no README, notes, docs, tests, examples or config unless asked\./.test(full) && /do not fix it unasked/.test(full) && /do the smaller reading, or ask one question/.test(full));
  ok('and to a short answer: what changed, where, what ran, with no lists of suggestions or next steps', /ANSWER:/.test(full) && /what you changed, in which files, and what you ran with its result/.test(full) && /No headings, no lists of what you built, no "next steps", "suggestions", "possible improvements" or offers to do more\./.test(full));
  ok('the checks a UI is held to cover what is built or changed, not the rest of the page', /In what you build or change: descriptive alt text/.test(full) && /Do not go back over parts of a page the request is not about to add them\./.test(full) && !/• Always: descriptive alt text/.test(full));
  ok('a small and a mid-sized model are told the same in fewer words', /Do only what the task asks: no extra files, features or changes it did not ask for\./.test(HC.code.SMALL_MODEL_PROMPT) && /Make no file it does not need, such as a README or notes, and add no feature it did not ask for\./.test(HC.code.MID_MODEL_PROMPT) && /no list of suggestions, next steps or offers to do more/.test(HC.code.MID_MODEL_PROMPT));
  const mode = src('modes', 'code', 'mode.js');
  ok('the date goes at the end of the instructions, after all that stays the same through the day', /return out \+ \(extra \? '\\n' \+ extra : ''\) \+ \(HC\?\.code\?\.dateLine\?\.\(\) \|\| ''\);/.test(mode));
  ok('...and in light mode too', /extra, HC\?\.code\?\.dateLine\?\.\(\)\.trim\(\)\]\.filter\(Boolean\)/.test(mode));
}

console.log('\nWhat a deletion tells the model:');
{
  HC.guard = { request: async () => true, projectRoot: () => '/work/app' };
  HC.code.leaveAlone = () => {};
  const keepUndo = HC.undo;
  HC.undo = { capture: async () => ({ path: '/work/app/old.py' }), drop: async () => {}, seal: async () => {} };
  HC.invoke = async () => null;
  const del = await HC.code.TOOL_DEFINITIONS.find((t) => t.name === 'delete_file').fn({ path: '/work/app/old.py' });
  ok('a deletion that worked says so, and whether Undo can bring the file back, rather than nothing', del && del.ok === true && del.deleted === true && del.path === '/work/app/old.py' && /Undo can bring it back/.test(del.undo), JSON.stringify(del));
  HC.undo = { capture: async () => ({ path: '/work/app/big.bin', unrestorable: 'too large' }), drop: async () => {}, seal: async () => {} };
  ok('...and says when it cannot', /Undo cannot bring it back/.test((await HC.code.deleteFile('/work/app/big.bin')).undo));
  HC.undo = keepUndo;
}

console.log('\nWhat a Python run tells the model:');
{
  const failed = JSON.stringify({ stdout: '', stderr: "FileNotFoundError: [Errno 44] No such file or directory: 'logo.jpg'", error: 'PythonError', files: [] });
  const told = JSON.parse(HC.code.pythonHint(failed));
  ok('a Python run that could not find a file is told the sandbox holds no project files, and what to do', /holds none of the project's files/.test(told.hint) && /read_file/.test(told.hint) && /shell_run/.test(told.hint) && told.stderr.includes('FileNotFoundError'));
  ok('...in words after a result that is not JSON', /holds none of the project's files/.test(HC.code.pythonHint('No such file or directory: x')));
  ok('...and a run that worked is passed on as it came', HC.code.pythonHint('{"stdout":"2\\n"}') === '{"stdout":"2\\n"}');
  ok('the Python tool hands its result through it', /fn: async \(p\) => HC\.code\.pythonHint\(await viaChatTool\('execute_python'/.test(src('platform', 'tauri', 'hashgentic.js')));
}

console.log('\nA photo address a file uses that the photo search never returned is named:');
{
  HC.code.photosGiven.clear();
  ok('before any search, nothing is checked', HC.code.photoNote('<img src="https://live.example-photos.test/1/123_ab_b.jpg">') === '');
  HC.code.photosGiven.add('https://live.example-photos.test/2457/3860586024_3d3b1942c5_b.jpg');
  HC.code.photosGiven.add('https://live.example-photos.test/3715/12546447343_d94e941193_b.jpg');
  const page = "img: 'https://live.example-photos.test/2457/3860586024_3d3b1942c5_b.jpg', img: 'https://live.example-photos.test/71401718@N00/12546447343_d94e941193_b.jpg', logo: 'https://other.example.test/logo.png'";
  const note = HC.code.photoNote(page);
  ok('an address on the photos\' site that was not returned is named, with the one it most likely meant', /^This image address is not one find_photos returned/.test(note) && note.includes('71401718@N00/12546447343_d94e941193_b.jpg (find_photos returned https://live.example-photos.test/3715/12546447343_d94e941193_b.jpg)'));
  ok('...while one it returned, and an address on another site, are not', !note.includes('2457/3860586024') && !note.includes('other.example.test'));
  ok('an address copied exactly says nothing', HC.code.photoNote("src='https://live.example-photos.test/2457/3860586024_3d3b1942c5_b.jpg'") === '');
  const back = JSON.parse(HC.code.withPhotoNote(JSON.stringify({ ok: true, path: '/w/script.js', bytes: 10 }), page));
  ok('the note goes in the write\'s own result, which is kept whole', back.ok === true && back.path === '/w/script.js' && /not one find_photos returned/.test(back.photos));
  ok('...beside an object result as well, and a clean write is passed on as it came', /find_photos/.test(HC.code.withPhotoNote({ ok: true }, page).photos) && HC.code.withPhotoNote('{"ok":true}', 'no addresses') === '{"ok":true}');
  const tools = src('platform', 'tauri', 'hashgentic.js');
  ok('find_photos remembers what it returned, and write_file and patch_file check what they write', /list\.forEach\(\(x\) => HC\.code\.photosGiven\.add\(x\.url\)\);/.test(tools)
    && (tools.match(/return HC\.code\.withPhotoNote\(await HC\.code\.writeFile\(/g) || []).length === 2
    && /fn: async \(p\) => HC\.code\.withPhotoNote\(await HC\.code\.patchFile\(p\.path, p\.search, p\.replace, p\.reason, p\.edits, p\.all === true\), \[p\.replace, \.\.\.\(Array\.isArray\(p\.edits\)/.test(tools));
  HC.code.photosGiven.clear();
}

console.log(`\n${pass} passed, ${fail} failed  (src/platform/tauri/hashgentic.js toolList)`);
process.exit(fail ? 1 : 0);
