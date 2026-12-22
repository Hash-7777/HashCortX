// ==============================================================
// What the app tells its models — checks
//
// Reads every file that holds instructions for a model and holds what went
// wrong in them before: a look that every page a model made then shared; a
// version or a model's name that had gone out of date while still being given
// as current; one instruction against another; tools given to an agent with no
// use for them; and the shared rules missing from an agent that uses tools.
//
// It reads the words. Whether a model does better with them can only be seen
// with a model.
//
// Run with: npm run check:prompt-rules
// ==============================================================
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const src = (...p) => readFileSync(join(root, 'src', ...p), 'utf8');
let pass = 0, fail = 0;
function ok(label, cond, detail = '') {
  if (cond === true) { pass++; console.log(`  ok    ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`); }
}
const sandbox = { window: {}, Object, Array, String, RegExp };
vm.createContext(sandbox);
for (const f of [['data', 'prompts.js'], ['data', 'swarm-templates.js'], ['js', 'finance', 'prompt.js'], ['data', 'skills.js']]) vm.runInContext(src(...f), sandbox, { filename: f.at(-1) });
const W = sandbox.window, app = src('js', 'app.js');
const agentsText = app.slice(app.indexOf('const AGENT_CORE = `'), app.indexOf('function allAgents('));
const agents = Object.fromEntries(agentsText.split(/\n    \{\n      id: "/).slice(1).map((t) => [t.slice(0, t.indexOf('"')), t]));
const designer = src('modes', 'agent-maker', 'mode.js');
const told = { 'prompts.js': json(W.HCPrompts.PRESET_PROMPTS), 'the chat\'s agents': agentsText, 'the teams': json(W.HCSwarmTemplates.TEMPLATES), 'the team designer': designer.slice(designer.indexOf('const modelListStr'), designer.indexOf('const small = agentBounds')), 'the skills': json(W.HCBuiltInSkills), Finance: W.HCFinancePrompt.SYSTEM };
function json(x) { return JSON.stringify(x); }
const none = (label, re) => { const bad = Object.entries(told).flatMap(([k, t]) => { const m = re.exec(t); return m ? [`${k}: ${m[0]}`] : []; }); ok(label, bad.length === 0, bad.join(' | ')); };

console.log('\nNo look every page would share:');
none('none asks for the usual one', /backdrop-(?:filter|blur)|aurora|mesh gradient|bento|noise overlay|soft glow|scale 1\.0\d|rounded-[23]xl|Fraunces|Instrument Serif/i);
ok('where a screen is made, the usual one is named to be left out, and a look is chosen from the product', [W.HCPrompts.PRESET_PROMPTS.fullstack, W.HCPrompts.PRESET_PROMPTS.mobile, agents.builtin_coder].every((t) => /Leave out what every generated page has/.test(t) && /Choose a look from this product/.test(t)));

console.log('\nNothing that goes out of date:');
none('no version is given as the current one', /\b(?:Next\.js|Expo SDK|SDK|Tailwind|NativeWind|Reanimated|tRPC|React|Node)\s*v?\d+\b/i);
ok('...a model is told to look them up, or to say which to check', ['fullstack', 'mobile', 'restApi'].every((k) => /check them before writing the package file/.test(W.HCPrompts.PRESET_PROMPTS[k])));
none('no other product is held up as the model to copy', /\b(?:Linear|Vercel|Raycast|Arc Browser|Stripe|Notion)\b(?! \w+ client)/);
ok('the team designer goes by the list it is given, not by names of models', /Go by this list and not by what you remember/.test(told['the team designer']) && !/Maverick|Nemotron|Hermes|\b(?:70|120|235|405)B\b|groq →|gemini →/.test(told['the team designer']));

console.log('\nNo instruction against another:');
const site = W.HCSwarmTemplates.TEMPLATES.find((t) => t.name === 'Website Builder');
ok('the website team writes plain CSS, as every site here is held to', !/tailwind/i.test(json(site)) && /no CSS framework/.test(json(site)));
ok('Finance is never told to keep an answer short and list every figure', !/under \d+ tokens/.test(told.Finance) && /never in the figures/.test(told.Finance));
ok('the coder keeps the person\'s own style before any of its own', /Follow the person's own code first/.test(agents.builtin_coder));

console.log('\nTools and shared rules:');
const team = W.HCSwarmTemplates.TEMPLATES.flatMap((t) => t.agents.map((a) => ({ team: t.name, ...a })));
ok('no agent of a ready-made team is given every tool', team.every((a) => a.tools.length < W.HCSwarmTemplates.ALL_TOOL_IDS.length && a.tools.every((t) => W.HCSwarmTemplates.ALL_TOOL_IDS.includes(t))), team.filter((a) => a.tools.length >= 9).map((a) => a.name).join());
ok('...one who finds things out can search, one who counts can run Python, one who only writes the files has none', team.filter((a) => a.role === 'researcher').every((a) => a.tools.includes('web_search')) && team.find((a) => a.name === 'Statistician').tools.includes('code_interpreter') && site.agents.slice(1).every((a) => a.tools.length === 0));
const core = ['builtin_hash_ai', 'builtin_researcher', 'builtin_deep_research', 'builtin_coder', 'builtin_url_reader', 'builtin_papers'];
ok('every general agent has the shared rules, once', core.every((id) => (agents[id].match(/\+ AGENT_CORE/g) || []).length === 1 && !/Source honesty|Tool-use judgment/.test(agents[id])), core.filter((id) => !/\+ AGENT_CORE/.test(agents[id])).join());
ok('they ask for what can be asked together at once, and for a look back before answering', /ask for them all in one step/.test(agentsText) && /Each part of it is done, or you say which part is not/.test(agentsText));

console.log(`\n${pass} passed, ${fail} failed  (what the app tells its models)`);
process.exit(fail ? 1 : 0);
