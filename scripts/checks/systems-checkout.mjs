// ==============================================================
// The till and its receipts — checks
//
// Loads the real src/js/systems/commerce.js, checkout.js and receipt.js into
// a Node VM and holds the till to its word: a scan finds the exact barcode
// or SKU before any name; typing finds names; a second scan of one product
// is one line of two; completing saves a sale and its lines through the
// save it is given and reads back the numbered, totalled sale; a sale on
// account needs a customer; a return goes back; the day close is saved as a
// record; the screen and the receipt write every value escaped; the receipt
// is sized for an 80 mm roll and says what a customer needs. Then where the
// mode, the platform and the native side use it.
//
// Run with: npm run check:systems-checkout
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
  else { fail++; console.log(`  FAIL  ${label}${detail ? `\n        ${String(detail).slice(0, 400)}` : ''}`); }
}

const box = { console, Intl, Date, Math, JSON }; box.window = box; vm.createContext(box);
for (const f of ['commerce.js', 'receipt.js', 'checkout.js']) vm.runInContext(src('js', 'systems', f), box, { filename: f });
const K = box.HCSystemsCommerce, CO = box.HCSystemsCheckout, R = box.HCSystemsReceipt;
const plain = (v) => JSON.parse(JSON.stringify(v));

const spec = { id: 'sys_t', name: 'Corner Shop', entities: {}, mockData: {}, modules: [], commerce: true };
K.fit(spec);
const products = [
  { id: 'p1', name: 'Cotton shirt', sku: '1042', barcode: '6221000010421', price: 350, stock: 14 },
  { id: 'p2', name: 'Wool scarf', sku: '3105', price: 280, stock: 9 },
  { id: 'p3', name: 'Scarf clip', sku: '6221000010421', price: 30, stock: 4 },
  { id: 'p4', name: 'Old hat', price: 50, stock: 1, status: 'Discontinued' },
];

console.log('Finding a product:');
{
  ok('a scanned code finds the product carrying it exactly, in list order, before any name that contains it', CO.pick(products, '6221000010421').id === 'p1' && plain(CO.matches(products, '6221000010421')).map((p) => p.id).join() === 'p1,p3');
  ok('an exact SKU comes first', CO.matches(products, '3105')[0].id === 'p2');
  ok('a name\'s start comes before a name that only contains it', plain(CO.matches(products, 'sc')).map((p) => p.id).join() === 'p3,p2');
  ok('a product no longer sold is not offered', !CO.matches(products, 'hat').length);
  ok('nothing typed, nothing shown; nothing found, nothing picked', CO.matches(products, '  ').length === 0 && CO.pick(products, 'zzz') === null);
  ok('no more than the screen has room for', CO.matches(Array.from({ length: 30 }, (_, i) => ({ id: `x${i}`, name: `Item ${i}` })), 'item').length === CO.MATCHES);
  const state = { cart: [] };
  CO.add(state, products[0]); CO.add(state, products[0]); CO.add(state, products[1]);
  ok('a second scan of one product is one line of two, at its price', state.cart.length === 2 && state.cart[0].qty === 2 && state.cart[0].price === 350);
}

console.log('\nSelling:');
let saved = { products: plain(products), customers: [{ id: 'c1', name: 'Mona' }] };
saved = K.settle(spec, null, saved, { today: '2026-12-12' }).data;
const ctx = {
  today: () => '2026-12-12',
  data: () => plain(saved),
  save: (s, d) => { saved = K.settle(s, saved, d, { today: '2026-12-12' }).data; },
};
{
  const state = CO.stateOf('sys_t');
  CO.add(state, saved.products[0]); CO.add(state, saved.products[0]); CO.add(state, saved.products[1]);
  const r = CO.complete(spec, state, ctx);
  ok('completing saves the sale and reads it back numbered and totalled', r.ok && r.sale.number === 'S-000001' && r.sale.total === 980 && r.sale.paid === 980 && r.lines.length === 2);
  ok('...dated today, paid in cash, with each line naming its product and its sale by number', r.sale.date === '2026-12-12' && r.sale.payment === 'Cash' && r.lines.every((l) => ['Cotton shirt', 'Wool scarf'].includes(l.product) && l.sale === 'S-000001'));
  ok('...and the stock goes down through the same save', saved.products.find((p) => p.id === 'p1').stock === 12 && saved.products.find((p) => p.id === 'p2').stock === 8);
  ok('an empty sale is refused', !CO.complete(spec, { cart: [] }, ctx).ok);
  const owed = { cart: [{ product: 'p2', qty: 1, price: 280 }], payment: 'On account', customer: '', discount: '' };
  ok('a sale on account needs a customer', /needs a customer/.test(CO.complete(spec, owed, ctx).reason));
  owed.customer = 'Mona';
  const r2 = CO.complete(spec, owed, ctx);
  ok('with one, it is saved unpaid and the customer owes it', r2.ok && r2.sale.balance === 280 && saved.customers[0].balance === 280);
  const back = CO.complete(spec, { cart: [{ product: 'p1', qty: 1, price: 350 }], payment: 'Cash', isReturn: true, discount: '' }, ctx);
  ok('a return goes back on the shelf, and the money back to the customer', back.ok && back.sale.status === 'Return' && back.sale.total === -350 && saved.products.find((p) => p.id === 'p1').stock === 13);
  ok('a line with no quantity is refused', !CO.complete(spec, { cart: [{ product: 'p1', qty: 0 }], payment: 'Cash' }, ctx).ok);
  const freebie = CO.complete(spec, { cart: [{ product: 'p1', qty: 1, price: '' }], payment: 'Cash', discount: '' }, ctx);
  ok('a line with no price is refused, naming the product, never sold for nothing', !freebie.ok && /Cotton shirt has no price/.test(freebie.reason));
  const { record } = CO.saveClose(spec, { counted: '600', closeNote: 'Float of 100 kept' }, ctx);
  ok('the day close is saved as a record: what was expected, counted, and the difference', record.cash_expected === 630 && record.cash_counted === 600 && record.difference === -30 && record.sales === 2 && saved.day_closes[0].note === 'Float of 100 kept', JSON.stringify(record));
}

console.log('\nThe screen:');
{
  const money = (v) => `$${Number(v || 0).toFixed(2)}`;
  const evil = plain(saved); evil.products[0].name = '<img src=x onerror=alert(1)>';
  const st = CO.stateOf('sys_t'); st.query = 'img'; st.cart = [{ product: evil.products[0].id, qty: 1, price: 1 }];
  const html = CO.html(spec, evil, { money, today: () => '2026-12-12' });
  ok('every value is escaped', !/<img/.test(html) && /&lt;img/.test(html));
  ok('the search box says what it is for and is ready for a scanner', /data-co-search/.test(html) && /aria-label="Scan a barcode or type a product's name"/.test(html));
  ok('a button that does something unseen says what, to a screen reader', /aria-label="Take .* off the sale"/.test(html) && /aria-label="One more /.test(html));
  ok('a system that does not keep stock gets no till', /for a shop that keeps stock/.test(CO.html({ id: 'x', entities: {} }, {}, { money, today: () => '' })));
  st.cart = []; st.query = '';
}

console.log('\nThe receipt:');
{
  const sale = { number: 'S-000007', date: '2026-12-12', status: 'Completed', payment: 'Cash', subtotal: 1000, discount: 100, total: 900, tax: 110.53, customer: 'Mona <b>' };
  const lines = [{ product: 'Cotton shirt', qty: 2, price: 350, line_total: 700 }, { product: 'Belt & buckle', qty: 1, price: 320, discount: 20, line_total: 300 }];
  const html = R.sale({ name: 'Corner <Shop>' }, sale, lines, { currency: 'EGP', given: 1000, time: '14:05', taxWords: 'Tax at 14%, included in the prices' });
  ok('sized for an 80 mm roll, and printed as it opens', /size: 80mm auto/.test(html) && /window\.print\(\)/.test(html));
  ok('the shop, the number, the time, each line with quantity and price', /Corner &lt;Shop&gt;/.test(html) && /S-000007/.test(html) && /2026-12-12 14:05/.test(html) && /2 x EGP\s?350\.00/.test(html) && /Belt &amp; buckle/.test(html));
  ok('the discount, the total, the tax inside it', /-EGP\s?100\.00/.test(html) && /EGP\s?900\.00/.test(html) && /Tax at 14%, included in the prices/.test(html) && /EGP\s?110\.53/.test(html));
  ok('cash given and the change', /Given/.test(html) && /EGP\s?1,000\.00/.test(html) && /Change<\/span><span>EGP\s?100\.00/.test(html));
  ok('every value escaped', /Mona &lt;b&gt;/.test(html) && !/Mona <b>/.test(html));
  const refund = R.sale({ name: 'S' }, { ...sale, status: 'Return', total: -350 }, [], { currency: 'USD', given: 500 });
  ok('a return says Refund, and no change is worked out from cash given', /Refund/.test(refund) && !/Change/.test(refund));
  const due = R.sale({ name: 'S' }, { ...sale, payment: 'On account', balance: 900 }, [], { currency: 'USD' });
  ok('a sale on account says what is still due', /Still due/.test(due));
  const close = R.dayClose({ name: 'S' }, { day: '2026-12-12', sales: 2, takings: 1260, returns: -350, voids: 0, tax: 0, byPayment: { Cash: 630 }, cashExpected: 630 }, { currency: 'USD', counted: 600, note: 'n' });
  ok('the day close prints what was expected, counted, and short by how much', /Day close · 2026-12-12/.test(close) && /Cash expected/.test(close) && /Short<\/span><span>\$30\.00/.test(close));
}

console.log('\nWhere it is used:');
{
  const mode = src('modes', 'systems', 'mode.js'), platform = src('platform', 'index.js'), boot = src('boot.js'), exp = src('js', 'systems', 'export-app.js'), spec = src('js', 'systems', 'spec.js'), edits = src('js', 'systems', 'edits.js');
  const rust = readFileSync(join(root, 'src-tauri', 'src', 'commands', 'receipt.rs'), 'utf8'), lib = readFileSync(join(root, 'src-tauri', 'src', 'lib.rs'), 'utf8');
  ok('the till is a screen the ERP draws', /case "checkout": return window\.HCSystemsCheckout\?\.html\(spec, data, /.test(mode) && /"feed", "checkout"/.test(spec));
  ok('a design change never offers it, and refuses it for any other table', /VALID_SCREENS\.filter\(\(s\) => s !== 'checkout' && /.test(edits) && /if \(screen === 'checkout' \|\| /.test(edits));
  ok('it saves through the ERP\'s one save path and prints through the platform', /window\.HCSystemsCheckout\?\.wire\(\$\("sysAppHost"\), \{ spec: getActive, data: getRuntimeData, save: \(s, d\) => saveRuntimeData\(s, d\)/.test(mode) && /print: \(h\) => window\.HC\?\.receipts\?\.print\(h\)/.test(mode));
  ok('the desktop prints by opening one fixed file in the browser; the caller names no path', /HC\.invoke\("receipt_open", \{ html \}\)/.test(platform) && /join\("receipts"\)/.test(rust) && /join\("receipt\.html"\)/.test(rust) && /receipt_open,/.test(lib));
  ok('in a browser it prints from a hidden frame, without the page\'s own script', /frame\.srcdoc = String\(html\)\.replace\(\/<script/.test(platform) && /contentWindow\.print\(\)/.test(platform));
  ok('loaded before the mode, and carried in an exported system', ['receipt.js', 'checkout.js'].every((f) => boot.indexOf(`'/js/systems/${f}'`) > 0 && boot.indexOf(`'/js/systems/${f}'`) < boot.indexOf("'/modes/boot.js'") && exp.includes(`'/js/systems/${f}'`)));
  ok('a redraw gives the search box the keyboard only when nothing else has it', /const free = \(\) => \{ const a = document\.activeElement; return !a \|\| a === document\.body \|\| host\.contains\(a\); \};/.test(src('js', 'systems', 'checkout.js')) && /if \(free\(\)\) i\.focus\(\)/.test(src('js', 'systems', 'checkout.js')));
  ok('it is part of npm run check', /npm run check:systems-checkout\b/.test(readFileSync(join(root, 'package.json'), 'utf8')));
}

console.log(`\n${pass} passed, ${fail} failed  (src/js/systems/checkout.js)`);
process.exit(fail ? 1 : 0);
