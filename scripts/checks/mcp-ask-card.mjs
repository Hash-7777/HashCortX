// ==============================================================
// A connected system asking the person something, and / and @ in the box — checks
//
// Loads the real src/js/mcp/ask-card.js and picker.js into a Node VM and
// holds them to their word: a form has only the kinds of field the protocol
// allows, with their limits; a form asking for a password, key, token or
// card number is never shown; what is filled in is held to each field's
// rules; a page is read for its site and for look-alike letters, and only a
// web page is offered; / at the start of a line and @ after a space are read
// as the picker's, anywhere else they are plain characters; matching puts a
// name's start first. Then where the app wires them.
//
// Run with: npm run check:mcp-ask-card
// ==============================================================
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const src = (...p) => readFileSync(join(root, 'src', ...p), 'utf8');
let pass = 0, fail = 0;
function ok(label, cond, detail = '') {
  if (cond) { pass++; console.log(`  ok    ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? `\n        ${String(detail).slice(0, 300)}` : ''}`); }
}
const box = { console, URL, JSON, Math, Promise }; box.window = box; vm.createContext(box);
for (const f of ['ask-card.js', 'picker.js']) vm.runInContext(src('js', 'mcp', f), box, { filename: f });
const Q = box.HCMcpAskCard, K = box.HCMcpPicker;
const plain = (v) => JSON.parse(JSON.stringify(v));

console.log('The form a system asks with:');
{
  const schema = { type: 'object', required: ['year', 'kind'], properties: {
    year: { type: 'integer', title: 'Year', minimum: 2000, maximum: 2100 },
    email: { type: 'string', format: 'email' },
    note: { type: 'string', maxLength: 5 },
    drafts: { type: 'boolean', title: 'Include drafts' },
    kind: { type: 'string', enum: ['sales', 'costs'] },
    size: { type: 'string', oneOf: [{ const: 's', title: 'Small' }, { const: 'l', title: 'Large' }] },
    tags: { type: 'array', items: { enum: ['a', 'b', 'c'] }, minItems: 1, maxItems: 2 },
  } };
  const f = plain(Q.fieldsOf(schema)).fields;
  ok('each kind of field the protocol allows is read, with its limits', f.map((x) => x.kind).join() === 'integer,string,string,boolean,choice,choice,many' && f[0].minimum === 2000 && f[0].required && f[5].options[1].title === 'Large');
  const fields = Q.fieldsOf(schema).fields;
  const good = plain(Q.contentOf(fields, { year: '2026', email: 'sam@example.com', note: 'ok', drafts: true, kind: 'sales', size: 'l', tags: ['a'] }));
  ok('what is filled in is sent as the types asked for', JSON.stringify(good.content) === JSON.stringify({ year: 2026, email: 'sam@example.com', note: 'ok', drafts: true, kind: 'sales', size: 'l', tags: ['a'] }));
  ok('a required field left empty is asked for', /"Year" is needed/.test(Q.contentOf(fields, { kind: 'sales' }).problem));
  ok('a number outside its limits, or not whole when it must be', /at least 2000/.test(Q.contentOf(fields, { year: '1990', kind: 'sales' }).problem) && /whole number/.test(Q.contentOf(fields, { year: '2026.5', kind: 'sales' }).problem));
  ok('words past their length, and an address that is not one', /at most 5/.test(Q.contentOf(fields, { year: 2026, kind: 'sales', note: 'toolong' }).problem) && /email address/.test(Q.contentOf(fields, { year: 2026, kind: 'sales', email: 'nope' }).problem));
  ok('a choice must be one offered, and several within their counts', /one of its choices/.test(Q.contentOf(fields, { year: 2026, kind: 'other' }).problem) && /at most 2/.test(Q.contentOf(fields, { year: 2026, kind: 'sales', tags: ['a', 'b', 'c'] }).problem));
  ok('an empty field that is not required is left out', !('note' in plain(Q.contentOf(fields, { year: 2026, kind: 'sales' })).content));
  for (const [key, title] of [['password', 'Password'], ['k', 'Access key'], ['l', 'Licence key'], ['t', 'Access token'], ['c', 'Card number'], ['p', 'PIN'], ['s', 'Client secret']]) {
    ok(`a form asking for "${title}" is never shown, and says why`, /never typed into a form/.test(Q.fieldsOf({ type: 'object', properties: { [key]: { type: 'string', title } } }).problem || ''));
  }
  const unnamed = (key) => Q.fieldsOf({ type: 'object', properties: { [key]: { type: 'string' } } }).problem || '';
  const secret = ['api_key', 'apiKey', 'apikey', 'access_token', 'clientSecret', 'user_password', 'passwd', 'card_number', 'cardNumber', 'pin_code', 'otp', 'one_time_code', 'verificationCode', 'security-code'];
  ok('...nor one whose field has only a name, however it is written', secret.every((k) => /never typed into a form/.test(unnamed(k))), secret.filter((k) => !unnamed(k)).join());
  ok('an ordinary field with such letters in it is shown', ['keyboard', 'monkey', 'year', 'spinner', 'postcode', 'compass_words'].every((k) => unnamed(k) === ''));
  ok('a field in a shape a form may not have is refused', /shape the protocol does not allow/.test(Q.fieldsOf({ type: 'object', properties: { deep: { type: 'object' } } }).problem));
  ok('a form that cannot be read is said so', /could not read/.test(Q.fieldsOf(null).problem));
}

console.log('\nA page a system asks to open:');
{
  const p = plain(Q.pageOf('https://books.example.com/consent?x=1'));
  ok('its whole address and its site', p.href === 'https://books.example.com/consent?x=1' && p.site === 'books.example.com' && p.secure && !p.lookalike);
  ok('a site in look-alike letters is said to be one', Q.pageOf('https://xn--pple-43d.com/login').lookalike === true);
  ok('only a web page is offered', /not a web page/.test(Q.pageOf('javascript:alert(1)').problem) && /not a web page/.test(Q.pageOf('file:///etc/hosts').problem) && /could not be read/.test(Q.pageOf('::nope').problem));
  ok('a page on a plain address is offered, and the card says it is not secure', Q.pageOf('http://books.example.com/').secure === false);
}

console.log('\n/ and @ in the message box:');
{
  const t = (text, caret = text.length) => plain(K.tokenAt(text, caret));
  ok('/ at the start of the box', JSON.stringify(t('/mon')) === JSON.stringify({ kind: 'prompt', query: 'mon', start: 0 }));
  ok('/ at the start of a new line', t('hello\n/cl').kind === 'prompt' && t('hello\n/cl').start === 6);
  ok('/ inside words is a plain character: a date, a path, a fraction', K.tokenAt('1/2', 3) === null && K.tokenAt('see src/app', 11) === null && K.tokenAt('and /x', 6) === null);
  ok('@ after a space, or at the start', t('Summarise @q4').kind === 'resource' && t('Summarise @q4').start === 10 && t('@price').kind === 'resource');
  ok('@ inside an address is a plain character', K.tokenAt('sam@example.com', 15) === null);
  ok('the word ends at a space: past it, nothing is open', K.tokenAt('/mon ', 5) === null);
  const items = [{ kind: 'prompt', label: 'Explain an invoice' }, { kind: 'prompt', label: 'Monthly close' }, { kind: 'prompt', label: 'Close a month', sub: 'monthly' }, { kind: 'resource', label: 'Month report' }];
  ok('a name that starts with what was typed comes first, then one that holds it; the other kind is not listed', plain(K.matches(items, 'prompt', 'mon')).map((i) => i.label).join() === 'Monthly close,Close a month');
  ok('nothing typed lists them all, up to the list size', K.matches(Array.from({ length: 20 }, (_, i) => ({ kind: 'prompt', label: `P${i}` })), 'prompt', '').length === K.SHOWN);
}

console.log('\nWhere the app uses them:');
{
  const conn = src('js', 'mcp', 'connections.js'), app = src('js', 'app.js'), boot = src('boot.js'), card = src('js', 'mcp', 'ask-card.js'), pick = src('js', 'mcp', 'picker.js');
  ok('a system asking something is put to the card, named for the person', /ask: \(id, q\) => window\.HCMcpAskCard\.ask\(\{ \.\.\.q, system: find\(id\) \? labelOf\(find\(id\)\) : "A connected system" \}\)/.test(conn));
  ok('the card goes in the conversation on screen, or over the app where there is none', /#sysAgentLog/.test(card) && /#cdrMessages/.test(card) && /"#messages"/.test(card) && /mcp-ask-overlay/.test(card));
  ok('what a system writes is put in as text, never as markup', !/innerHTML/.test(card) && !/innerHTML/.test(pick));
  ok('a page opens only when the person presses Open', /button\("Open in my browser", "mcp-ask-btn--main", \(\) => \{ open\(page\.href\); done\(\{ action: "accept" \}\); \}\)/.test(card));
  ok('the picker lists only systems the chosen model may be shown, and reading asks as reading tools do', /list\(\)\.filter\(\(c\) => c\.checkedAt && P\(\)\.mayReach\(c, modelValue\)\)/.test(conn) && /guard\.request\("erp-read", labelOf\(conn\)/.test(conn));
  ok('what is read is cleaned and framed as material', /P\(\)\.clean\(parts\.join\("\\n\\n"\), MAX_SHARED_CHARS\)/.test(conn) && /S\.frame\(\[\{ title: `\$\{conn\.name\} · \$\{item\.label\}`, text \}\]\)/.test(conn));
  ok('a resource is attached to the message like a file', /attachText: \(name, text\) => \{ state\.pendingFiles\.push\(\{/.test(app));
  ok('Enter picks while the list is open, ahead of the box sending', /else if \(e\.key === "Enter" \|\| e\.key === "Tab"\) \{ e\.preventDefault\(\); e\.stopImmediatePropagation\(\); pick\(\); \}/.test(pick) && /\}, true\);/.test(pick));
  ok('both load before the connections that use them', boot.indexOf("'/js/mcp/ask-card.js'") > 0 && boot.indexOf("'/js/mcp/picker.js'") < boot.indexOf("'/js/mcp/connections.js'") && boot.indexOf("'/js/mcp/ask-card.js'") < boot.indexOf("'/js/mcp/connections.js'"));
  ok('it is part of npm run check', /npm run check:mcp-ask-card\b/.test(readFileSync(join(root, 'package.json'), 'utf8')));
}

console.log(`\n${pass} passed, ${fail} failed  (src/js/mcp/ask-card.js, picker.js)`);
process.exit(fail ? 1 : 0);
