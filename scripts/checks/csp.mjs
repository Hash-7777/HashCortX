// ==============================================================
// Content Security Policy checks
//
// The CSP in src-tauri/tauri.conf.json is the last thing standing between a
// compromised prompt and the network. It is also a single long string in a
// config file, which is the easiest place in this repo for a rule to be
// widened by accident and for nobody to notice — nothing fails, a request
// simply becomes possible.
//
// Two properties are pinned here:
//
//   • No image may be loaded from the network. Every picture this app shows is
//     a bundled asset, a data: URL or a blob:, so img-src names nothing
//     remote. A model's reply can name any address, and nothing it writes is
//     fetched as the reply is drawn.
//
//   • A wildcard host must have a caller. A wildcard in connect-src grants
//     plaintext access to every host on its port, so one is listed only for
//     a feature that connects to it.
//
// It also checks the config's own comment against the config's own value, so
// the warning above the policy cannot disagree with the policy below it.
//
// Run with: npm run check:csp
// ==============================================================
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, sep } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
/** A file's place in the repository, written with forward slashes on every system. */
const rel = (file) => file.slice(root.length + 1).split(sep).join('/');
const confText = readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8');

let pass = 0, fail = 0;
function ok(label, condition, detail = '') {
  if (condition) { pass++; console.log(`  ok    ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`); }
}

const cspMatch = /"csp"\s*:\s*"([^"]+)"/.exec(confText);
const csp = cspMatch ? cspMatch[1] : '';

/** The sources listed for one directive, e.g. directive('img-src'). */
function directive(name) {
  const found = new RegExp(`(?:^|;)\\s*${name} ([^;"]+)`).exec(csp);
  return found ? found[1].trim().split(/\s+/) : [];
}

console.log('\nThe policy is there to read:');
ok('tauri.conf.json defines a csp', !!csp);

// ── Images ───────────────────────────────────────────────────────────────────
//
// This is the check that matters most, because the channel it closes needs no
// click and leaves no trace in the UI.

console.log('\nNo picture is fetched from the network:');
const imgSrc = directive('img-src');
ok('img-src is declared', imgSrc.length > 0, 'without it, default-src applies and the rule is invisible');
for (const forbidden of ['https:', 'http:', '*', 'https://*']) {
  ok(`img-src does not allow ${forbidden}`, !imgSrc.includes(forbidden),
    'a markdown image in a model reply would fetch that host the moment the reply is drawn');
}
ok("img-src still allows the app's own pictures",
  ["'self'", 'data:', 'blob:'].every((s) => imgSrc.includes(s)),
  'generated images, pasted images and bundled assets all need these');

// The renderer half of the same rule. The CSP is what enforces it; this is
// what stops the user seeing a broken-image icon and not knowing why.
const appJs = readFileSync(join(root, 'src', 'js', 'app.js'), 'utf8');
ok('chat renders a remote markdown image as a link rather than an <img>',
  /renderer\.image\s*=/.test(appJs),
  "marked's default image renderer emits <img src> pointing anywhere the model likes");

// ── Wildcard hosts ───────────────────────────────────────────────────────────

console.log('\nEvery wildcard host has something that calls it:');
const connectSrc = directive('connect-src');
const wildcards = connectSrc.filter((s) => s.includes('*'));

/**
 * The one wildcard with a caller, and the reason it stays.
 *
 * Ollama is the only local server this app talks to, and it may run on another
 * machine on the user's network, so its port cannot be pinned to loopback.
 * Anything else added here needs a line of code that connects to it.
 */
const ALLOWED_WILDCARDS = new Map([
  ['http://*:11434', "Ollama's port — the app connects to a host the user configures, which may be another machine on their network"],
]);

for (const w of wildcards) {
  ok(`${w} is an approved wildcard`, ALLOWED_WILDCARDS.has(w),
    'add the caller first, then list it here with the reason — a wildcard host grants every host on that port');
}

// Both ways: an entry that stops being used should not sit here forever.
function sourceFiles(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    if (entry === 'vendor' || entry === 'node_modules') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (entry.endsWith('.js') || entry.endsWith('.html')) out.push(full);
  }
  return out;
}
const allSource = sourceFiles(join(root, 'src')).map((f) => readFileSync(f, 'utf8')).join('\n');
for (const [w, why] of ALLOWED_WILDCARDS) {
  const port = w.split(':').pop();
  ok(`${w} is still reached by the source (${why.split('—')[0].trim()})`,
    allSource.includes(`:${port}`),
    'nothing connects to this port any more — remove it from connect-src and from this list');
}

// ── Every host the app contacts, against the policy that lets it ─────────────
//
// docs/SECURITY.md already records what this costs when it drifts: the
// embedding model used to fetch its weights from a host connect-src did not
// permit, so every attempt failed, was swallowed, and semantic search never
// ran in any shipped build while the documentation described it as working.
//
// The policy is maintained by hand in a config file and the fetch is written
// months later in another file, so the two drift silently and only a release
// finds out. Both directions are pinned here: an address the source builds
// must be allowed, and an address that is allowed must have something that
// builds it.
//
// Note for anyone testing this by hand: `tauri dev` serves the frontend from
// 127.0.0.1 and applies NO policy at all. Every one of these rules is
// invisible until `tauri build`, which is why drift survives so long.

/**
 * URL literals that are not requests this app makes. Each carries its reason,
 * because the default answer to "why is this host not in connect-src" is that
 * it should be.
 */
const NOT_A_REQUEST = new Map([
  ['www.w3.org', 'the SVG namespace handed to createElementNS, not an address'],
  // A 3MF names its schemas by URL and nothing ever fetches them: they are
  // written into the file as text, and a reader recognises the string. Adding
  // them to connect-src would widen where a compromised prompt can send data
  // in exchange for nothing at all.
  ['schemas.microsoft.com', 'the 3MF namespace written into an exported file, not an address'],
  ['schemas.openxmlformats.org', 'the package namespaces written into an exported file, not an address'],
  ['doi.org', 'a link shown beside a search result for the user to open'],
  ['github.com', 'the Star link in the toolbar (main.js), opened in the person\'s own browser, never fetched'],
  ['europepmc.org', 'a link shown beside a search result'],
  ['pubmed.ncbi.nlm.nih.gov', 'a link shown beside a search result'],
  ['cdn.tailwindcss.com', 'written into the site the agent generates, not fetched by this app'],
  ['images.unsplash.com', 'an address handed to the model for a generated site'],
  ['loremflickr.com', 'an address handed to the model for a generated site'],
  ['picsum.photos', 'an address handed to the model for a generated site'],
  // Examples shown in an empty address field in Settings → Connections.
  ['your-company.odoo.com', 'an example in an empty address field, not an address'],
  ['erp.example.com', 'an example in an empty address field, not an address'],
  ['duckduckgo.com', 'the base a search results page\'s own links are read against (js/page-facts.js), not fetched'],
]);

/**
 * Addresses read through the app's page reader in Rust (net_fetch_text), the
 * way every page the agent opens is read: resolved once, checked, and pinned
 * (src-tauri/src/commands/net.rs). The page never fetches them itself, so its
 * policy must not be widened for them.
 */
const READ_BY_THE_PAGE_READER = new Map([
  ['html.duckduckgo.com', 'a web search without a key reads the results page through the page reader (js/chat/web-search.js, platform/tauri/hashgentic.js)'],
]);

/**
 * Addresses the page names but never fetches: a connected system's address is
 * handed to the app's native side, which makes every request to it
 * (src-tauri/src/commands/mcp.rs), so the page's policy does not reach them and
 * must not be widened for them — the page itself has no business calling them.
 */
const REACHED_NATIVELY = new Map([
  ['api.githubcopilot.com', 'a ready-made connection (js/mcp/presets.js), requested by the native side only'],
  ['mcp.stripe.com', 'a ready-made connection (js/mcp/presets.js), requested by the native side only'],
  ['mcp.supabase.com', 'a ready-made connection (js/mcp/presets.js), requested by the native side only'],
]);

/** Every literal address the frontend builds, and where it was found. */
function hostsInSource() {
  const found = new Map();
  for (const file of sourceFiles(join(root, 'src'))) {
    if (!file.endsWith('.js')) continue;
    // Blank the block comments without losing the line count, so a failure
    // can name the line it came from.
    const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ''));
    text.split('\n').forEach((line, i) => {
      // A line comment starts at // — but not the // in https://.
      const code = line.replace(/(^|[^:"'`])\/\/.*$/, '$1');
      for (const m of code.matchAll(/["'`](https?:\/\/[^"'`\s)]+)/g)) {
        let host;
        try { host = new URL(m[1]).host; } catch { continue; }
        // Built from a variable at runtime — nothing to pin.
        if (host.includes('$') || host.includes('{')) continue;
        if (!found.has(host)) found.set(host, `${rel(file)}:${i + 1}`);
      }
    });
  }
  return found;
}

/** The host part of a connect-src entry, e.g. https://api.groq.com → api.groq.com */
function hostOf(entry) {
  try { return new URL(entry).host; } catch { return entry; }
}

const sourceHosts = hostsInSource();
const connectHosts = new Set(connectSrc.filter((s) => s.startsWith('http')).map(hostOf));

console.log('\nEvery address the app builds is one connect-src allows:');
for (const [host, where] of sourceHosts) {
  if (NOT_A_REQUEST.has(host) || REACHED_NATIVELY.has(host) || READ_BY_THE_PAGE_READER.has(host)) continue;
  ok(`${host} is allowed`, connectHosts.has(host),
    `${where} builds this address and the policy does not allow it — the request fails as a plain network error, which the app reports as the service being unreachable`);
}

console.log('\nA page the page reader reads is not one the page may fetch:');
for (const host of READ_BY_THE_PAGE_READER.keys()) {
  ok(`${host} is not in connect-src`, !connectHosts.has(host), 'it is read through net_fetch_text, which checks where it goes; the page has no reason to call it directly');
  const naming = sourceFiles(join(root, 'src')).filter((f) => f.endsWith('.js') && readFileSync(f, 'utf8').includes(host)).map(rel);
  const text = (...f) => readFileSync(join(root, 'src', ...f), 'utf8'), search = text('js', 'chat', 'web-search.js');
  ok(`${host} is named only by the two searches that read it`, naming.join() === 'src/js/chat/web-search.js,src/platform/tauri/hashgentic.js', `named in ${naming.join(', ')}`);
  ok('... HashGentic through the page reader', /window\._H\.fetchPage\(`https:\/\/html\.duckduckgo\.com\/html\/\?q=/.test(text('platform', 'tauri', 'hashgentic.js')));
  ok('... and a chat agent through the one the chat hands in, which is the same', /read\(`\$\{HOSTS\.duckduckgo\}\?q=/.test(search) && (search.match(/HOSTS\.duckduckgo/g) || []).length === 1 && /const searchWith = [^\n]*read: \(url\) => fetchUrl\(url, \{ raw: true \}\)/.test(text('js', 'app.js')));
}

console.log('\nA connected system is reached by the native side, never by the page:');
for (const host of REACHED_NATIVELY.keys()) {
  ok(`${host} is not one the page may fetch`, !connectHosts.has(host), 'the page has no reason to call a connected system itself — take it out of connect-src');
  const naming = sourceFiles(join(root, 'src')).filter((f) => f.endsWith('.js') && readFileSync(f, 'utf8').includes(host)).map(rel);
  ok(`${host} is named only among the ready-made connections`, naming.join() === 'src/js/mcp/presets.js', `named in ${naming.join(', ') || 'no file'}`);
}

// The app's own channel to its native side: the runtime makes these requests,
// no file of ours builds the address. Connections are governed by connect-src
// alone (it replaces default-src), so without them every call is refused by the
// policy and falls back to the slower postMessage path.
const RUNTIME_OWN = ['ipc:', 'http://ipc.localhost'];
console.log("\nThe runtime's own channel is allowed to connect:");
for (const entry of RUNTIME_OWN) ok(`connect-src allows ${entry}`, connectSrc.includes(entry), 'the native bridge is refused by the policy and falls back to a slower path on every launch');

console.log('\nEvery address connect-src allows is one something builds:');
for (const entry of connectSrc) {
  if (!entry.startsWith('http') || entry.includes('*') || RUNTIME_OWN.includes(entry)) continue;
  ok(`${entry} has a caller`, sourceHosts.has(hostOf(entry)),
    'nothing in the app builds this address — remove it rather than grant reach no feature needs');
}

// ── The config's comment against the config's value ──────────────────────────

console.log('\nThe warning above the policy matches the policy:');
const claimsNoWildcard = /Never use a wildcard \(\*\) here — that would allow any domain/.test(confText);
ok('the comment does not claim a rule the policy breaks',
  !(claimsNoWildcard && wildcards.length > 0),
  `the comment says no wildcard is used and ${wildcards.length} are listed`);

// ── Script sources ───────────────────────────────────────────────────────────
//
// docs/SECURITY.md names these one by one, so the doc goes stale silently when
// the list changes. Pinning the count is what makes that a failure.

console.log('\nOnly the CDN path Pyodide needs is allowed to serve script:');
const scriptSrc = directive('script-src');
const remoteScript = scriptSrc.filter((s) => s.startsWith('http'));
// The runtime's address, read from the file that loads it, so the two cannot
// drift: a version bumped there and not here is a sandbox that cannot start.
const pyodideJs = readFileSync(join(root, 'src', 'core', 'sandbox', 'pyodide.js'), 'utf8');
const runtimeUrl = (/const RUNTIME_URL = '([^']+)'/.exec(pyodideJs) || [])[1] || '';
ok('exactly one remote script source', remoteScript.length === 1,
  `found ${remoteScript.length}: ${remoteScript.join(', ')} — vendor the library instead, and update docs/SECURITY.md`);
ok('and it is the Pyodide runtime path, exactly', !!runtimeUrl && remoteScript[0] === runtimeUrl,
  `script-src has ${remoteScript[0]}, pyodide.js loads ${runtimeUrl}`);
// Only Pyodide's own path is the app's on that host, so only that path is allowed.
for (const [name, list] of [['script-src', scriptSrc], ['connect-src', connectSrc]]) {
  ok(`${name} names jsDelivr only by the Pyodide path, never as a whole host`,
    list.filter((e) => /cdn\.jsdelivr\.net/.test(e)).every((e) => e === runtimeUrl),
    list.filter((e) => /cdn\.jsdelivr\.net/.test(e)).join(', '));
}
ok('connect-src lets the runtime fetch its own packages', connectSrc.includes(runtimeUrl));

console.log('\nWhat the app never uses is refused outright:');
for (const [name, want] of [['object-src', "'none'"], ['base-uri', "'none'"], ['form-action', "'none'"], ['frame-src', "'none'"]]) {
  ok(`${name} is ${want}`, directive(name).join(' ') === want,
    `${name} is "${directive(name).join(' ')}" — nothing in the app needs it, and each is a way for injected markup to act`);
}
ok("worker-src allows the app's own workers and the Python sandbox's blob, nothing else",
  directive('worker-src').slice().sort().join(' ') === "'self' blob:", directive('worker-src').join(' '));
for (const name of ['style-src', 'font-src']) {
  ok(`${name} names no other host`, !directive(name).some((e) => /^https?:/.test(e)),
    `${directive(name).join(' ')} — nothing in the app loads a stylesheet or font from the network`);
}

const securityDoc = readFileSync(join(root, 'docs', 'SECURITY.md'), 'utf8');
// ── What may be turned from a string into running script ─────────────────────
//
// The Python sandbox is WebAssembly, and compiling a WebAssembly module counts
// as evaluating script, so the policy has to permit it or the sandbox cannot
// run at all — it was refused outright in every shipped build.
//
// 'wasm-unsafe-eval' permits exactly that and nothing else. 'unsafe-eval'
// would additionally permit eval() and new Function(), which is what turns a
// string an agent was handed into code. The sandbox does not need it, so the
// narrow keyword is pinned here and the broad one is refused.

console.log('\nOnly WebAssembly may be compiled, not arbitrary strings:');
ok("script-src permits 'wasm-unsafe-eval'", scriptSrc.includes("'wasm-unsafe-eval'"),
  'without it WebAssembly.instantiate is refused and the Python sandbox cannot start');
ok("script-src does NOT permit 'unsafe-eval'", !scriptSrc.includes("'unsafe-eval'"),
  'that would allow eval() and new Function() as well — the sandbox does not need them');

// A release hashes index.html's own inline scripts into script-src, and a hash
// makes the browser ignore 'unsafe-inline' — so it was listed and did nothing.
// Left there, it would start to apply the moment those inline scripts left the
// page, and a handler written into markup would run in a release for the
// first time. The page's two inline scripts are allowed by their hashes.
ok("script-src does NOT permit 'unsafe-inline'", !scriptSrc.includes("'unsafe-inline'"),
  "inline script must never run in the app — index.html's own inline scripts are allowed by the hashes a release adds");

ok('docs/SECURITY.md does not name a CDN the policy dropped',
  !/cdnjs\.cloudflare\.com|cdn\.sheetjs\.com/.test(securityDoc),
  'both are vendored now; the document still lists them as permitted');

console.log(`\n${pass} passed, ${fail} failed  (content security policy)`);
process.exit(fail ? 1 : 0);
