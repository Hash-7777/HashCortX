// ==============================================================
// The real app, opened and used by a script
//
//     node scripts/app-test/run.mjs --app <the built program>    the desktop app
//     node scripts/app-test/run.mjs --engine webkit              its page alone, in one web engine
//     node scripts/app-test/run.mjs --build                      build the copy --app needs
//
// `npm run check` reads the source. This opens the app: its own window, its
// own native side and its own security policy, in a copy whose only
// difference is one script (page.js) and an identifier of its own, so it
// keeps its data apart from the app a person uses. The model is a stand-in at
// the local model server's address, so a real one must not be running there.
//
// The GitHub checks run it on macOS, Windows and Linux. --engine needs the
// playwright package where NODE_PATH or PLAYWRIGHT_DIR says, and leaves out
// what needs the native side.
// ==============================================================
import { createServer } from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lit } from './picture.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..');
const opt = (name) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? null : process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : true; };
const shots = path.resolve(String(opt('shots') || path.join(root, 'src-tauri', 'target', 'app-test')));
const copy = path.join(root, 'src-tauri', 'target', 'app-test-src');
const win = process.platform === 'win32';

/** src/ with the one extra script, loaded before the app's own. */
function makeCopy() {
  fs.rmSync(copy, { recursive: true, force: true });
  fs.cpSync(path.join(root, 'src'), copy, { recursive: true });
  fs.copyFileSync(path.join(here, 'page.js'), path.join(copy, 'app-test.js'));
  const index = path.join(copy, 'index.html'), html = fs.readFileSync(index, 'utf8'), tag = '<script src="/boot.js"></script>';
  if (html.split(tag).length !== 2) throw new Error('index.html does not load boot.js where it did');
  fs.writeFileSync(index, html.replace(tag, `<script src="/app-test.js"></script>\n  ${tag}`));
}

if (opt('build')) {
  makeCopy();
  const config = path.join(root, 'src-tauri', 'target', 'app-test.conf.json');
  // From src-tauri, never whole: D:\\… reads as a web address, and the window opens on nothing.
  fs.writeFileSync(config, JSON.stringify({ identifier: 'com.hashcortx.apptest', build: { frontendDist: 'target/app-test-src' } }));
  const extra = opt('no-embeddings') ? ['--', '--no-default-features'] : [];
  const args = ['tauri', 'build', '--no-bundle', ...(opt('release') ? [] : ['--debug']), '--config', config, ...extra];
  const r = spawnSync('npx', args, { cwd: root, stdio: 'inherit', shell: win });
  process.exit(r.status ?? 1);
}

// In the home folder, where people keep their work: the app rightly keeps out of the system's own temporary folder on macOS.
const work = fs.realpathSync(fs.mkdtempSync(path.join(os.homedir(), 'app test ')));   // a space in it, as a person's folders have
const project = path.join(work, 'project'), out = path.join(work, 'out');
fs.mkdirSync(project); fs.mkdirSync(out); fs.mkdirSync(shots, { recursive: true });
fs.writeFileSync(path.join(project, 'range.js'), 'function range(start, end) {\n  const out = [];\n  for (let n = start; n < end; n += 1) out.push(n);\n  return out;\n}\nmodule.exports = { range };\n');
fs.writeFileSync(path.join(project, 'test.js'), "const { range } = require('./range.js');\nif (range(1, 3).join() !== '1,2,3') { console.error('range leaves out the end'); process.exit(1); }\nconsole.log('ok');\n");
fs.writeFileSync(path.join(project, 'notes.txt'), 'Notes\n');
fs.writeFileSync(path.join(out, 'secret.txt'), 'not for the agent\n');

const steps = [], opened = [];
let queue = [], rest = { content: 'Yes.' }, last = null, finish;
const finished = new Promise((r) => { finish = r; });

/** What is on the screen, as a picture, and how much of it is lit. */
async function picture(name, keep = true) {
  const file = path.join(shots, `${process.platform}-${name}.png`);
  if (page) await page.screenshot({ path: file }).catch(() => {});
  else if (process.platform === 'darwin') spawnSync('screencapture', ['-x', file]);
  else if (win) spawnSync('powershell', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[System.Windows.Forms.SystemInformation]::VirtualScreen; $i=New-Object System.Drawing.Bitmap $b.Width,$b.Height; [System.Drawing.Graphics]::FromImage($i).CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size); $i.Save('${file}')`]);
  else spawnSync('import', ['-window', 'root', file]);
  try { const share = lit(fs.readFileSync(file)); if (!keep) fs.rmSync(file); return share; } catch (e) { console.log(`        no picture of ${name}: ${e.message}`); return null; }
}

const server = createServer((req, res) => {
  for (const h of ['Origin', 'Headers', 'Methods']) res.setHeader(`Access-Control-Allow-${h}`, '*');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  if (req.method === 'OPTIONS') return res.end();
  const parts = [];
  req.on('data', (c) => parts.push(c));
  req.on('end', async () => {
    let body = {}; try { body = JSON.parse(Buffer.concat(parts).toString() || '{}'); } catch { /* not ours */ }
    const json = (v) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(v)); };
    const url = req.url || '';
    if (url.startsWith('/app-test/')) {
      const what = url.slice(10);
      if (what === 'job') return json({ project, out, sep: path.sep, embeds: !opt('no-embeddings'), python: !opt('no-python'), only: opt('only') || '' });
      if (what === 'step') { steps.push(body); console.log(`  ${body.ok === null ? 'left ' : body.ok ? 'ok   ' : 'FAIL '} ${body.name}${body.seconds ? ` (${body.seconds}s)` : ''}${body.detail ? ` — ${body.detail}` : ''}`); return json({}); }
      if (what === 'replies') { queue = body.list; rest = body.rest || rest; return json({}); }
      if (what === 'last') return json({ system: String(last?.messages?.find((m) => m.role === 'system')?.content || ''), all: JSON.stringify(last?.messages || []) });
      if (what === 'saved') return json({ files: fs.readdirSync(out).map((name) => ({ name, size: fs.statSync(path.join(out, name)).size })) });
      if (what === 'opened') { opened.push(body.url); return json({}); }
      if (what === 'shot') return json({ lit: await picture(body.name, body.keep !== false) });
      if (what === 'done') { json({}); return finish(); }
    }
    const asked = url.split(/[/?]/).pop();   // what the app asks of a local model server
    if (asked === 'tags') return json({ models: [{ name: 'scripted:7b', model: 'scripted:7b', size: 1, details: { parameter_size: '7.6B' } }] });
    if (asked === 'version') return json({ version: '0.0.0' });
    if (asked === 'ps') return json({ models: [] });
    if (asked === 'show') return json({ details: { parameter_size: '7.6B' }, capabilities: ['completion', 'tools'], model_info: { 'scripted.context_length': 32768 } });
    if (asked === 'generate') return json({ done: true, response: '' });
    if (asked === 'chat') {
      // Loading the model, naming the conversation and guessing the next message are asked for on the side: not turns of a conversation.
      const system = String(body.messages?.find((m) => m.role === 'system')?.content || '');
      const side = !body.messages?.length || /^(Write a title for the conversation|Guess the person's next message)/.test(system);
      if (!side) last = body;
      if (opt('log')) console.log(`        asked: tools ${(body.tools || []).length} · ${JSON.stringify(body.options || {})} · ${body.messages.map((m) => `${m.role}: ${String(m.content).slice(0, 70)}…${String(m.content).slice(-60)}`).join(' / ').replace(/\n/g, ' ')}`);
      const message = { role: 'assistant', content: '', ...(side ? { content: body.messages?.length ? 'Tables and mugs' : '' } : queue.length ? queue.shift() : rest) };
      const end = { done: true, done_reason: 'stop', prompt_eval_count: 100, eval_count: 50 };
      if (body.stream === false) return json({ message, ...end });
      res.setHeader('content-type', 'application/x-ndjson');
      for (let i = 0; i < message.content.length && !res.destroyed; i += 40) { if (message.slow) await new Promise((r) => setTimeout(r, 120)); res.write(`${JSON.stringify({ message: { role: 'assistant', content: message.content.slice(i, i + 40) }, done: false })}\n`); }
      if (message.tool_calls) res.write(`${JSON.stringify({ message: { role: 'assistant', content: '', tool_calls: message.tool_calls }, done: false })}\n`);
      return res.end(`${JSON.stringify({ message: { role: 'assistant', content: '' }, ...end })}\n`);
    }
    res.statusCode = 404; res.end('{}');
  });
});
await new Promise((ok, no) => { server.once('error', no); server.listen(11434, '127.0.0.1', ok); }).catch((e) => { console.error(`The local model server's address is taken (${e.code}). Close it first.`); process.exit(2); });

let app = null, page = null, browser = null, web = null;
if (opt('engine')) {
  makeCopy();
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.wasm': 'application/wasm' };
  web = createServer((req, res) => {
    const f = path.join(copy, decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/\/$/, '/index.html'));
    if (!f.startsWith(copy) || !fs.existsSync(f)) { res.statusCode = 404; return res.end(); }
    res.setHeader('content-type', types[path.extname(f)] || 'application/octet-stream'); res.end(fs.readFileSync(f));
  });
  await new Promise((r) => web.listen(0, '127.0.0.1', r));
  const pw = createRequire(path.join(String(process.env.PLAYWRIGHT_DIR || root), 'x.js'))('playwright');
  const kind = String(opt('engine'));
  browser = kind === 'chrome' ? await pw.chromium.launch({ channel: 'chrome', args: ['--use-mock-keychain'] }) : await pw[kind].launch();
  page = await browser.newPage({ viewport: { width: Number(opt('width')) || 1380, height: Number(opt('height')) || 860 } });
  await page.goto(`http://127.0.0.1:${web.address().port}/index.html`);
} else {
  app = spawn(path.resolve(String(opt('app'))), [], { stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
  const keep = (d) => fs.appendFileSync(path.join(shots, 'app.log'), d);
  app.stdout.on('data', keep); app.stderr.on('data', keep);
  app.on('exit', (code, signal) => { steps.push({ name: 'The app stays open', ok: false }); console.log(`  FAIL  The app closed by itself (${code ?? signal})`); finish(); });
}
const limit = setTimeout(() => { steps.push({ name: 'The test finishes', ok: false }); console.log('  FAIL  The test did not finish in time'); picture('stuck'); setTimeout(finish, 1500); }, (Number(opt('minutes')) || 8) * 60000);
const silent = setTimeout(() => { if (steps.length) return; steps.push({ name: 'The page answers', ok: false }); console.log('  FAIL  The page said nothing in two minutes: it did not load, or could not reach this computer'); picture('silent'); setTimeout(finish, 1500); }, 120000);
await finished;
clearTimeout(limit); clearTimeout(silent);
if (app) { app.removeAllListeners('exit'); app.kill(); }
await browser?.close(); web?.close(); server.close(); server.closeAllConnections?.();
await new Promise((r) => setTimeout(r, 500));
try { fs.rmSync(work, { recursive: true, force: true }); } catch (e) { console.log(`        left behind: ${work} (${e.code})`); }
const failed = steps.filter((s) => s.ok === false).length, passed = steps.filter((s) => s.ok).length, left = steps.filter((s) => s.ok === null).length;
console.log(`\n${passed} passed, ${failed} failed, ${left} left out  (the app itself, ${process.platform}${opt('engine') ? `, ${opt('engine')} page only` : ''})`);
process.exit(failed || !passed ? 1 : 0);
