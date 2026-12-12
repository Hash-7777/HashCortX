// ==============================================================
// What a shop made, what it owes and what to reorder — checks
//
// Loads the real src/js/systems/commerce.js and shop-report.js into a Node
// VM, settles a small month of a shop through the engine, and compares every
// figure the report gives with the arithmetic done here by hand: net sales
// with returns and tax out, the cost of what was sold, gross and net profit,
// expenses by kind, best sellers, the reorder list, money and stock now,
// takings by day, and the notes for figures that cannot be complete. Then
// the periods, the tax rate setting, escaping, and where the mode uses it.
//
// Run with: npm run check:systems-shop-report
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

const box = { console, Date, Math, JSON }; box.window = box; vm.createContext(box);
for (const f of ['commerce.js', 'shop-report.js']) vm.runInContext(src('js', 'systems', f), box, { filename: f });
const K = box.HCSystemsCommerce, RP = box.HCSystemsShopReport;
const plain = (v) => JSON.parse(JSON.stringify(v));
const TODAY = '2026-12-12';

console.log('Periods:');
{
  const p = (k, t = TODAY) => { const x = RP.periodOf(k, t); return `${x.from}..${x.to}`; };
  ok('today', p('today') === '2026-12-12..2026-12-12');
  ok('the last seven days, today included', p('week') === '2026-12-06..2026-12-12');
  ok('this month, from the first to today', p('month') === '2026-12-01..2026-12-12');
  ok('last month, whole', p('last_month') === '2026-11-01..2026-11-30');
  ok('last month across a new year', p('last_month', '2027-01-05') === '2026-12-01..2026-12-31');
  ok('last month in a leap February', p('last_month', '2028-03-10') === '2028-02-01..2028-02-29');
  ok('this year', p('year') === '2026-01-01..2026-12-12');
}

const spec = { id: 'sys_r', name: 'Shop', entities: {}, mockData: {}, modules: [], commerce: true };
K.fit(spec);
let data = { products: [{ id: 'p1', name: 'Shirt', price: 100, cost: 50, stock: 10, reorder_at: 5 }, { id: 'p2', name: 'Mug', price: 20, cost: 8, stock: 12, reorder_at: 10 }],
  customers: [{ id: 'c1', name: 'Mona' }], suppliers: [{ id: 'v1', name: 'Nile' }] };
data = K.settle(spec, null, data, { today: '2026-11-01' }).data;
const next = plain(data);
next.sales = [
  { id: 's5', date: '2026-12-11', status: 'Completed', payment: 'Cash', total: 80 },
  { id: 's4', date: '2026-11-28', status: 'Completed', payment: 'Cash' },
  { id: 's3', date: '2026-12-10', status: 'Void', payment: 'Cash' },
  { id: 's2', date: '2026-12-05', status: 'Return', payment: 'Cash' },
  { id: 's1', date: '2026-12-02', status: 'Completed', payment: 'On account', customer: 'Mona' },
];
next.sale_lines = [
  { id: 'a', sale: 's1', product: 'Shirt', qty: 3 }, { id: 'b', sale: 's1', product: 'Mug', qty: 2 },
  { id: 'c', sale: 's2', product: 'Shirt', qty: 1 }, { id: 'd', sale: 's3', product: 'Mug', qty: 5 }, { id: 'e', sale: 's4', product: 'Shirt', qty: 1 },
];
next.purchases = [{ id: 'pu', date: '2026-12-03', supplier: 'Nile', status: 'Received', paid: 0 }];
next.purchase_lines = [];
next.expenses = [
  { id: 'x1', date: '2026-12-01', category: 'Rent', amount: 120, paid_with: 'Cash' },
  { id: 'x2', date: '2026-12-11', category: 'Utilities', amount: 30, paid_with: 'Card' },
  { id: 'x3', date: '2026-11-15', category: 'Rent', amount: 120, paid_with: 'Cash' },
];
next.day_closes = [{ id: 'dc1', date: '2026-12-10', sales: 1, takings: 340, cash_expected: 220, cash_counted: 220, difference: 0 }, { id: 'dc0', date: '2026-12-02', sales: 1 }];
data = K.settle(spec, data, next, { today: TODAY }).data;

console.log('\nA month, worked by hand:');
const f = plain(RP.figures(spec, data, RP.periodOf('month', TODAY), TODAY));
{
  ok('sales in the month: two completed, one return; the void and last month\'s left out', f.sales === 2 && f.returns === 1);
  ok('net sales: 340 + 80 taken, 100 given back, no tax = 320', f.gross === 420 && f.returned === -100 && f.netSales === 320, JSON.stringify([f.gross, f.returned, f.netSales]));
  ok('cost of what was sold: 3 shirts at 50 and 2 mugs at 8, less the returned shirt = 116', f.cogs === 116, String(f.cogs));
  ok('gross profit 204, a 63.8% margin', f.grossProfit === 204 && f.margin === 63.8);
  ok('expenses in the month only, by kind, largest first', f.expenses === 150 && JSON.stringify(f.byKind) === JSON.stringify([{ kind: 'Rent', amount: 120 }, { kind: 'Utilities', amount: 30 }]));
  ok('net profit 54', f.netProfit === 54);
  ok('best sellers by quantity, net of returns, with what they sold for', JSON.stringify(f.best) === JSON.stringify([{ product: 'Shirt', qty: 2, soldFor: 200 }, { product: 'Mug', qty: 2, soldFor: 40 }]));
  ok('to reorder: mugs at their level, with what sold in thirty days; shirts above theirs are not listed', f.reorder.length === 1 && f.reorder[0].product === 'Mug' && f.reorder[0].stock === 10 && f.reorder[0].sold30 === 2);
  ok('money and stock now: the customer owes 340, stock at cost is 7 shirts and 10 mugs = 430', f.customersOwe === 340 && f.stockValue === 430 && f.suppliersOwed === 0);
  ok('takings by day, every day of the month so far', f.byDay.length === 12 && f.byDay[1].takings === 340 && f.byDay[4].takings === -100 && f.byDay[10].takings === 80 && !f.monthly);
  ok('recent day closes, newest first', f.closes[0].date === '2026-12-10');
  ok('a sale with no lines is named: its cost is not known', f.notes.length === 1 && /1 sale has no lines/.test(f.notes[0]));
  const y = plain(RP.figures(spec, data, RP.periodOf('year', TODAY), TODAY));
  ok('over a year, takings are by month', y.monthly && y.byDay.length === 12 && y.byDay[10].when === '2026-11' && y.byDay[10].takings === 100);
  ok('...and November\'s shirt and rent count in it', y.sales === 3 && y.expenses === 270 && y.cogs === 166);
}

console.log('\nTax and missing costs:');
{
  const s2 = { id: 'sys_t', entities: {}, mockData: {}, modules: [], commerce: true };
  K.fit(s2); s2.store.taxRate = 0.14;
  let d2 = K.settle(s2, null, { products: [{ id: 'p', name: 'Lamp', price: 114 }], sales: [{ id: 's', date: TODAY, status: 'Completed', payment: 'Cash' }], sale_lines: [{ id: 'l', sale: 's', product: 'Lamp', qty: 1 }] }, { today: TODAY }).data;
  const t = plain(RP.figures(s2, d2, RP.periodOf('today', TODAY), TODAY));
  ok('the tax inside a sale is taken out of net sales: 114 sold is 100 the shop\'s', t.netSales === 100 && t.tax === 14);
  ok('a sold line with no cost is named, because the profit shown is too high', t.notes.some((n) => /1 sold line has no cost/.test(n)) && t.cogs === 0);
}

console.log('\nThe screen:');
{
  const money = (v) => `$${Number(v || 0).toFixed(2)}`;
  const html = RP.html(spec, data, { money, today: () => TODAY });
  ok('four figures on top', (html.match(/class="sys-rp-tile"/g) || []).length === 4 && /Net sales, tax out/.test(html) && /\$320\.00/.test(html) && /\$54\.00/.test(html));
  ok('best sellers, the reorder list, money and stock, takings, day closes', /Best sellers/.test(html) && /To reorder/.test(html) && /Money and stock now/.test(html) && /Takings by day/.test(html) && /Recent day closes/.test(html));
  ok('the takings drawing says its highest day in words', /role="img" aria-label="Takings by day; the highest was \$340\.00 on 2026-12-02"/.test(html));
  const evil = plain(data); evil.sale_lines[0].product = '<b>x</b>';
  ok('every value escaped', !/<b>x<\/b>/.test(RP.html(spec, evil, { money, today: () => TODAY })));
  ok('a system that does not keep stock gets no reports', /for a shop that keeps stock/.test(RP.html({ id: 'n', entities: {} }, {}, { money, today: () => TODAY })));
}

console.log('\nWhere it is used:');
{
  const mode = src('modes', 'systems', 'mode.js'), boot = src('boot.js'), exp = src('js', 'systems', 'export-app.js'), spec2 = src('js', 'systems', 'spec.js'), edits = src('js', 'systems', 'edits.js');
  ok('Reports is a screen the ERP draws', /case "shop_report": return window\.HCSystemsShopReport\?\.html\(spec, data, /.test(mode) && /"shop_report"\]/.test(spec2));
  ok('a design change never offers it', /s !== 'shop_report'/.test(edits) && /screen === 'shop_report'/.test(edits));
  ok('the tax rate is saved with the system', /HCSystemsShopReport\?\.wire\(\$\("sysAppHost"\), \{ spec: getActive, redraw: renderPreview, saveSpec: \(\) => \{ saveSystems\(\); renderPreview\(\); \} \}\)/.test(mode) && /spec\.store\.taxRate = round\(rate\) \/ 100/.test(src('js', 'systems', 'shop-report.js')));
  ok('loaded before the mode, and carried in an exported system', boot.indexOf("'/js/systems/shop-report.js'") > 0 && boot.indexOf("'/js/systems/shop-report.js'") < boot.indexOf("'/modes/boot.js'") && exp.includes("'/js/systems/shop-report.js'"));
  ok('it is part of npm run check', /npm run check:systems-shop-report\b/.test(readFileSync(join(root, 'package.json'), 'utf8')));
}

console.log(`\n${pass} passed, ${fail} failed  (src/js/systems/shop-report.js)`);
process.exit(fail ? 1 : 0);
