// ==============================================================
// A command the sandbox could not carry out, on Windows — checks
//
// Loads the real src/platform/tauri/outside.js and the real shell tool of
// src/platform/tauri/hashgentic.js. Holds which failures count, in the words
// real tools gave inside the sandbox on Windows Server 2022 and 2025; that
// the person is asked before a command runs outside it, once for each time;
// that a no runs nothing; and that no other system is ever asked.
//
// Run with: npm run check:outside
// ==============================================================
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const root = (...p) => readFileSync(join(here, '..', '..', ...p), 'utf8');
let pass = 0, fail = 0;
function ok(label, cond, detail = '') {
  if (cond === true) { pass++; console.log(`  ok    ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? ` — ${String(detail).slice(0, 300)}` : ''}`); }
}

const box = { console, URL, setTimeout, clearTimeout, crypto: globalThis.crypto, TextEncoder };
box.window = box; box.globalThis = box;
vm.createContext(box);
vm.runInContext(root('src', 'platform', 'tauri', 'outside.js'), box, { filename: 'outside.js' });
const O = box.HCOutside;
const WINDOWS = { os: 'windows', fenced: true, offline: false };
const failed = (stderr, more = {}) => ({ stdout: '', stderr, code: 1, timedOut: false, ...more });

console.log('\nWhich failures it is:');
const SAID = [
  ['curl', 'curl: (35) schannel: AcquireCredentialsHandle failed: SEC_E_NO_CREDENTIALS (0x8009030e) - No credentials are available in the security package'],
  ['Windows PowerShell', 'Invoke-WebRequest : The underlying connection was closed: An unexpected error occurred on a receive.'],
  ['PowerShell 7', 'Invoke-WebRequest: Authentication failed, see inner exception.'],
  ['.NET', 'error:   The SSL connection could not be established, see inner exception.\nerror:   Authentication failed, see inner exception.\nerror:   No credentials are available in the security package'],
  ['a git with only Windows\' connections', "fatal: Unsupported SSL backend 'openssl'. Supported SSL backends: schannel"],
];
for (const [who, text] of SAID) ok(`${who} says so in words that are known`, O.stopped(failed(text), WINDOWS) === O.CONNECTION);
ok('words on the ordinary output count too', O.stopped({ stdout: SAID[0][1], stderr: '', code: 35 }, WINDOWS) === O.CONNECTION);
const AWAY = 'The sandbox could not be made, so the command was not run. This folder is on a network drive or on a drive letter given to a folder, which the sandbox cannot reach.';
ok('a folder on a network drive is the other reason, only when the sandbox itself did not run it', O.stopped(failed(AWAY, { code: 125 }), WINDOWS) === O.FOLDER && !O.stopped(failed(AWAY), WINDOWS) && root('src-tauri', 'src', 'security', 'windows_fence.rs').includes(AWAY.split('not run. ')[1]) && /pub const NOT_RUN: i32 = 125;/.test(root('src-tauri', 'src', 'security', 'windows_fence.rs')));
ok('a command that did not fail is left alone, whatever it printed', !O.stopped(failed(SAID[0][1], { code: 0 }), WINDOWS));
ok('...as is one that was stopped or ran out of time', !O.stopped(failed(SAID[0][1], { code: -1 }), WINDOWS) && !O.stopped(failed(SAID[0][1], { timedOut: true }), WINDOWS));
ok('any other failure is its own', !O.stopped(failed('error: test failed, to rerun pass --lib'), WINDOWS) && !O.stopped(failed('Could not resolve host: example.com'), WINDOWS));
ok('only Windows, and only where the sandbox is what stopped it', !O.stopped(failed(SAID[0][1]), { os: 'macos', fenced: true }) && !O.stopped(failed(SAID[0][1]), { os: 'linux', fenced: true }) && !O.stopped(failed(SAID[0][1]), { os: 'windows', fenced: false }) && !O.stopped(failed(SAID[0][1]), { os: 'windows' }) && !O.stopped(null, WINDOWS));
ok('each question says why, and what running outside means', /only outside it/.test(O.CONNECTION.ask) && /network drive/.test(O.FOLDER.ask) && [O.CONNECTION, O.FOLDER].every((w) => /anything your account can/.test(w.ask) && /Do not try it again/.test(w.told)));

console.log('\nWhat the shell tool does about it:');
{
  const text = root('src', 'platform', 'tauri', 'hashgentic.js');
  const at = text.indexOf('      const result = await runAllowed('), end = text.indexOf('\n    },\n', at);
  const helper = text.slice(text.indexOf('  async function runAllowed('), text.indexOf('\n  }\n', text.indexOf('  async function runAllowed(')) + 4);
  ok('only the shell tool runs a command that was allowed, after it asked', (text.match(/runAllowed\(/g) || []).length === 3 && text.indexOf("HC.guard.request('shell', shown, reason") < at && !/HC\.code\.runAllowed/.test(text));
  const ran = [], asked = [];
  const make = (platform, agree, results) => {
    ran.length = 0; asked.length = 0;
    box.HC = {
      invoke: async (cmd, line) => { ran.push({ cmd, ...line }); return results.shift(); },
      guard: { request: async (action, target, reason, detail) => { asked.push({ action, target, reason, detail }); return agree; } },
      code: { platform, shellCancelKey: 'k' },
    };
    vm.runInContext(`${helper}\nHC.code.run = async (command, args, cwd, offline) => { const display = [command, ...args].join(' '), shown = display + ' (in ' + cwd + ')';\n${text.slice(at, end)}\n};`, box, { filename: 'shell-tool.js' });
    return box.HC.code.run;
  };
  const no = failed(SAID[0][1], { code: 101 }), yes = { stdout: 'built', stderr: '', code: 0 };
  let r = await make(WINDOWS, true, [no, yes])('cargo', ['build'], 'C:/p', false);
  ok('it runs in the sandbox first, then is asked about, then runs outside', r.stdout === 'built' && ran.length === 2 && ran[0].outside === false && ran[1].outside === true && ran[1].offline === false && asked.length === 1, JSON.stringify({ ran, asked }));
  ok('the question is for that command, with the reason, marked as outside', asked[0]?.target === 'cargo build (in C:/p)' && asked[0]?.reason === O.CONNECTION.ask && asked[0]?.detail?.outside === true && asked[0]?.detail?.command === 'cargo');
  r = await make(WINDOWS, false, [no, yes])('cargo', ['build'], 'C:/p', false);
  ok('a no runs nothing more, and the model is told why it failed', ran.length === 1 && r.code === 101 && r.note === O.CONNECTION.told && r.stderr === no.stderr);
  r = await make(WINDOWS, true, [yes])('npm', ['test'], 'C:/p', false);
  ok('a command that works is never asked about again', ran.length === 1 && asked.length === 0 && r.stdout === 'built');
  r = await make({ os: 'macos', fenced: true }, true, [no])('cargo', ['build'], '/p', false);
  ok('nor is any command on another system', ran.length === 1 && asked.length === 0);
}

console.log('\nWhere it is wired:');
const shell = root('src-tauri', 'src', 'commands', 'shell.rs');
ok('the native side runs outside only on Windows, and never when the network was to be closed', /\(Some\(true\), _\) => Caller::AgentOffline,\n\s+\(_, Some\(true\)\) if cfg!\(windows\) => Caller::AgentOutside,/.test(shell));
ok('...with the agent\'s other limits: its folder, and no settings named like a secret', /self != Caller::Person/.test(shell) && /if caller\.is_agent\(\) \{\n\s+without_secrets/.test(shell));
const boot = root('src', 'boot.js');
ok('it is loaded before the tool that uses it', boot.indexOf("'/platform/tauri/outside.js'") > 0 && boot.indexOf("'/platform/tauri/outside.js'") < boot.indexOf("'/platform/tauri/hashgentic.js'"));
ok('it is part of npm run check', /npm run check:outside\b/.test(root('package.json')));

console.log(`\n${pass} passed, ${fail} failed  (src/platform/tauri/outside.js)`);
process.exit(fail ? 1 : 0);
