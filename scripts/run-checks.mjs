// ==============================================================
// Run every check, several at a time, and print them in order
//
//     npm run check                  # what this file does
//     npm run check -- --jobs 1      # one at a time, through this runner
//     npm run check:one-by-one       # the plain list, one at a time, as npm runs it
//     node scripts/run-checks.mjs --list check:windows    # another list, the same way
//
// THE LIST. It is the `check:one-by-one` script in package.json, a chain of
// `npm run check:<name>` steps. A check added there is part of `npm run check`
// from that moment, in CI too, and nothing here has to be told about it. The
// list is read, not copied: this file names no check. --list names another
// script of the same shape, which is how CI runs `check:windows` on Windows.
//
// WHY SEVERAL AT A TIME. Each check is its own Node process that reads the
// source and exits. Run one after another through npm, most of the wall time
// was spent starting npm and waiting in line, not checking. The checks read
// files and write none, open no port and need nothing another check made, so
// they can run side by side. That is a property this runner relies on: a new
// check that writes a fixed file must give it a name of its own.
//
// WHAT STAYS THE SAME. Each check's output is printed whole, under its name,
// in list order, never interleaved with another's. A check passes or fails by
// its own exit code, exactly as with `&&`. Any failure makes this exit 1.
//
// WHAT IS DIFFERENT. A failure does not stop the others: every check runs, and
// every one that failed is named again at the end, so one run shows them all.
// The last line adds up the "N passed, M failed" line each check prints, and
// says how many checks print no such line, rather than counting those as zero.
//
// Jobs: --jobs N, or the HC_CHECK_JOBS variable; otherwise the machine's
// parallelism, at most 8.
// ==============================================================

import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import os from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts || {};
function option(flag) {
  const i = process.argv.indexOf(flag);
  if (i === -1) return undefined;
  const value = process.argv[i + 1];
  if (value === undefined || value.startsWith('--')) stop(`${flag} needs a value.`);
  return value;
}
const LIST = option('--list') ?? 'check:one-by-one';

function stop(message) {
  console.error(`\nnpm run check could not start: ${message}`);
  process.exit(1);
}

// ── The list ───────────────────────────────────────────────────
const chain = scripts[LIST];
if (typeof chain !== 'string') stop(`package.json has no "${LIST}" script.`);
const names = chain.split('&&').map((step) => step.trim());
for (const step of names) {
  if (!/^npm run [\w:.-]+$/.test(step)) stop(`"${step}" in "${LIST}" is not an npm run step.`);
}
const steps = names.map((step) => step.slice('npm run '.length));
const seen = new Set();
for (const name of steps) {
  if (seen.has(name)) stop(`"${name}" is listed twice in "${LIST}".`);
  seen.add(name);
  if (typeof scripts[name] !== 'string') stop(`"${name}" is listed in "${LIST}" but package.json has no such script.`);
}

// ── How many at once ───────────────────────────────────────────
function jobsWanted() {
  const given = option('--jobs') ?? process.env.HC_CHECK_JOBS;
  if (given !== undefined) {
    const n = Number(given);
    if (!Number.isInteger(n) || n < 1) stop(`jobs must be a whole number of 1 or more, not "${given}".`);
    return n;
  }
  // availableParallelism is Node 18.14 and later; the README asks for 18.
  const cores = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
  return Math.max(1, Math.min(8, cores || 1));
}
const jobs = jobsWanted();

// ── Running one check ──────────────────────────────────────────
// A plain `node <file>` is started with this same Node, which is what npm would
// find first anyway. Anything else is handed to the system shell as written,
// the way npm runs a script.
const children = new Set();

function run(name) {
  const command = scripts[name];
  const plain = command.match(/^node ([\w./-]+\.m?js)$/);
  return new Promise((resolve) => {
    const child = plain
      ? spawn(process.execPath, [plain[1]], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] })
      : spawn(command, { cwd: root, shell: true, stdio: ['ignore', 'pipe', 'pipe'] });
    children.add(child);
    const out = [];
    child.stdout.on('data', (b) => out.push(b));
    child.stderr.on('data', (b) => out.push(b));
    child.on('error', (err) => out.push(Buffer.from(`\n${err.message}\n`)));
    child.on('close', (code, signal) => {
      children.delete(child);
      resolve({ name, command, ok: code === 0, code, signal, text: Buffer.concat(out).toString('utf8') });
    });
  });
}

function stopChildren() {
  for (const child of children) child.kill();
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => {
    stopChildren();
    process.exit(130);
  });
}
process.on('exit', stopChildren);

// ── Printing in list order ─────────────────────────────────────
const results = new Array(steps.length);
let printed = 0;

function printReady() {
  while (printed < steps.length && results[printed]) {
    const r = results[printed];
    let block = `\n> ${r.name}\n> ${r.command}\n\n${r.text}`;
    if (!block.endsWith('\n')) block += '\n';
    if (!r.ok) block += `\n${r.name} failed (${r.signal ? `stopped by ${r.signal}` : `exit code ${r.code}`})\n`;
    process.stdout.write(block);
    printed += 1;
  }
}

const started = Date.now();
let next = 0;
async function worker() {
  while (next < steps.length) {
    const i = next++;
    results[i] = await run(steps[i]);
    printReady();
  }
}
await Promise.all(Array.from({ length: Math.min(jobs, steps.length) }, worker));
printReady();

// ── The last lines ─────────────────────────────────────────────
let passed = 0;
let failedChecks = 0;
let uncounted = 0;
for (const r of results) {
  const counts = [...r.text.matchAll(/(\d[\d,]*) passed, (\d[\d,]*) failed/g)].pop();
  if (!counts) { uncounted += 1; continue; }
  passed += Number(counts[1].replace(/,/g, ''));
  failedChecks += Number(counts[2].replace(/,/g, ''));
}
const failed = results.filter((r) => !r.ok);
const seconds = ((Date.now() - started) / 1000).toFixed(1);
const n = (x) => x.toLocaleString('en-US');

console.log('\n' + '-'.repeat(60));
if (failed.length) {
  console.log(`${failed.length} of ${steps.length} checks failed:`);
  for (const r of failed) console.log(`  ${r.name}`);
}
console.log(`${steps.length} checks run, ${jobs} at a time, in ${seconds} s.`);
console.log(`Their own counts: ${n(passed)} passed, ${n(failedChecks)} failed` +
  (uncounted ? ` (${uncounted} ${uncounted === 1 ? 'check prints' : 'checks print'} no such count).` : '.'));
// Not process.exit: on a pipe, that can cut off output still being written.
process.exitCode = failed.length ? 1 : 0;
