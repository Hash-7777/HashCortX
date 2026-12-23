// ==============================================================
// Sales, purchases and stock that hold together — checks
//
// Loads the real src/js/systems/commerce.js into a Node VM and works a small
// shop through a month by hand: opening stock, a delivery at a new cost, a
// sale, a return, a void, a sale on account, a part-paid purchase, a count, a
// cost typed by hand, and a sale of more than is on the shelf. Every figure
// the engine writes is compared with the arithmetic done here. Then: settling
// twice changes nothing, tax inside and on top of prices, how a system is
// given the shop's tables, and where the mode, the form, the design edits and
// the record of changes use it.
//
// Run with: npm run check:systems-commerce
// ==============================================================
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const src = (...p) => readFileSync(join(here, '..', '..', 'src', ...p), 'utf8');
let pass = 0, fail = 0;
function ok(label, cond, detail = '') {
  if (cond) { pass++; console.log(`  ok    ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? `\n        ${String(detail).slice(0, 400)}` : ''}`); }
}

const box = { console }; box.window = box; vm.createContext(box);
vm.runInContext(src('js', 'systems', 'commerce.js'), box, { filename: 'commerce.js' });
const K = box.HCSystemsCommerce;
const plain = (v) => JSON.parse(JSON.stringify(v));
const TODAY = '2026-12-12';

function shop(rate = 0, inclusive = true) {
  const spec = { entities: {}, mockData: {}, modules: [], commerce: true };
  K.fit(spec);
  spec.store.taxRate = rate; spec.store.pricesIncludeTax = inclusive;
  return spec;
}
const by = (rows, key, value) => rows.find((r) => r[key] === value);

console.log('Giving a system the shop\'s tables:');
{
  const spec = {
    domain: 'retail',
    entities: {
      products: { id: 'products', name: 'Items', fields: [{ id: 'name', label: 'Name', type: 'text' }, { id: 'colour', label: 'Colour', type: 'text' }] },
      orders: { id: 'orders', name: 'Orders', fields: [{ id: 'total', type: 'number' }] },
      inventory: { id: 'inventory', name: 'Inventory', fields: [{ id: 'qty', type: 'number' }] },
      fin_invoices: { id: 'fin_invoices', name: 'Invoices', fields: [{ id: 'amount', type: 'number' }] },
      expenses: { id: 'expenses', name: 'Expenses', fields: [{ id: 'expense_number', label: 'Expense #', type: 'text', required: true }] },
      promotions: { id: 'promotions', name: 'Promotions', fields: [{ id: 'name', type: 'text' }] },
    },
    mockData: { products: [{ id: 'p1', name: 'Kept' }], orders: [{ id: 'o1' }], promotions: [], expenses: [{ id: 'e1', expense_number: 'EXP-1' }] },
    modules: [{ name: 'Orders', entity: 'orders', screen: 'kanban' }, { name: 'Promotions', entity: 'promotions', screen: 'cards' }, { name: 'Invoices', entity: 'fin_invoices', screen: 'list' }],
    financialModel: { basis: 'derived-from-records' },
  };
  K.fit(spec, { drop: ['fin_invoices', 'expenses'], icon: (n) => `icon-${n}` });
  ok('a shop keeps stock once it has its tables', K.on(spec) && spec.store.version === 1 && spec.store.taxRate === 0 && spec.store.pricesIncludeTax === true);
  ok('every one of its tables is there, each with its records list', K.ROLES.every((r) => spec.entities[r] && Array.isArray(spec.mockData[r])));
  ok('a table it already had keeps its name, its records and its own extra fields, after the shop\'s', spec.entities.products.name === 'Items' && spec.mockData.products[0].name === 'Kept' && spec.entities.products.fields.at(-1).id === 'colour' && spec.entities.products.fields[0].id === 'name');
  ok('tables the shop\'s replace are gone, and so are the made-up books', !spec.entities.orders && !spec.entities.inventory && !spec.entities.fin_invoices && spec.financialModel === null);
  ok('a made-up books table under a shop table\'s id is replaced whole: none of its fields or records are kept', !spec.entities.expenses.fields.some((f) => f.id === 'expense_number') && spec.mockData.expenses.length === 0);
  ok('a table of its own stays, with its records, though the shop\'s screens fill the ten there is room for', !!spec.entities.promotions && Array.isArray(spec.mockData.promotions));
  ok('the shop\'s screens, each with its mark', plain(spec.modules).map((m) => m.name).join() === 'Overview,Checkout,Sales,Products,Customers,Purchases,Suppliers,Expenses,Stock moves,Reports' && spec.modules[2].icon === 'icon-Sales' && spec.modules[1].screen === 'checkout' && spec.modules[9].screen === 'shop_report');
  ok('no more than ten screens', spec.modules.length <= 10);
  ok('a business that is not a shop is left as it was', !K.on(K.fit({ domain: 'clinic', entities: { visits: { fields: [] } }, modules: [] })));
  const twice = K.fit(plain(spec), { drop: ['fin_invoices', 'expenses'] });
  ok('fitting twice changes nothing', JSON.stringify(twice) === JSON.stringify(plain(spec)));
  const redone = plain(spec);
  redone.entities.fin_invoices = { id: 'fin_invoices', fields: [] }; redone.modules.push({ name: 'Invoices', entity: 'fin_invoices' }); redone.financialModel = { basis: 'derived-from-records' };
  K.fit(redone, { drop: ['fin_invoices'] });
  const own = plain(spec); own.mockData.expenses = [{ id: 'x1', amount: 50 }];
  K.fit(own, { drop: ['fin_invoices', 'expenses'] });
  ok('...and keeps its own Expenses, which share a name with the books\' table', own.entities.expenses.fields.some((f) => f.id === 'paid_with') && own.mockData.expenses.length === 1 && own.modules.some((m) => m.entity === 'expenses'));
  ok('a shop finished again after a design change does not get the made-up books back', !redone.entities.fin_invoices && !redone.modules.some((m) => m.entity === 'fin_invoices') && redone.financialModel === null && K.on(redone));
}

console.log('\nA month in a small shop, worked by hand:');
let spec = shop(), data, kept;
{
  // Opening: 10 shirts at 40 each, typed on the product.
  data = { products: [{ id: 'p1', name: 'Shirt', price: 100, stock: 10, cost: 40 }], customers: [{ id: 'c1', name: 'Mona' }], suppliers: [{ id: 'v1', name: 'Nile Textiles' }] };
  let r = K.settle(spec, null, data, { today: '2026-12-01' });
  kept = plain(r.data);
  const open = kept.stock_moves;
  ok('a new product\'s typed stock is its opening stock, kept as a move at its cost', open.length === 1 && open[0].reason === 'Opening' && open[0].change === 10 && open[0].unit_cost === 40 && open[0].date === '2026-12-01');
  ok('...so it reads 10 in stock at 40, worth 400', kept.products[0].stock === 10 && kept.products[0].cost === 40 && kept.products[0].stock_value === 400);

  // A delivery of 10 more at 60, part paid; a sale of 3; a return of 1; a void of 5; a sale on account of 2.
  const next = plain(kept);
  next.purchases = [{ id: 'pu1', date: '2026-12-03', supplier: 'Nile Textiles', status: 'Received', paid: 200 }];
  next.purchase_lines = [{ id: 'pl1', purchase: 'pu1', product: 'Shirt', qty: 10, unit_cost: 60 }];
  next.sales = [
    { id: 's4', date: '2026-12-08', customer: 'Mona', payment: 'On account', status: 'Completed' },
    { id: 's3', date: '2026-12-07', payment: 'Cash', status: 'Void' },
    { id: 's2', date: '2026-12-06', payment: 'Cash', status: 'Return' },
    { id: 's1', date: '2026-12-05', payment: 'Cash', status: 'Completed' },
  ];
  next.sale_lines = [
    { id: 'l1', sale: 's1', product: 'Shirt', qty: 3 },
    { id: 'l2', sale: 's2', product: 'Shirt', qty: 1 },
    { id: 'l3', sale: 's3', product: 'Shirt', qty: 5 },
    { id: 'l4', sale: 's4', product: 'shirt', qty: 2, discount: 20 },
  ];
  r = K.settle(spec, kept, next, { today: TODAY });
  const d = plain(r.data);
  const shirt = d.products[0];
  // 10 at 40 + 10 at 60 = 20 at 50; sold 3, returned 1, sold 2: 16 left at 50.
  ok('a received delivery is averaged in: 10 at 40 and 10 at 60 cost 50 each', shirt.cost === 50);
  ok('completed sales take stock out, a return puts it back, a void counts for nothing: 16 left', shirt.stock === 16, String(shirt.stock));
  ok('stock value is stock times average cost: 800', shirt.stock_value === 800);
  ok('sales and purchases get numbers in date order', by(d.sales, 'id', 's1').number === 'S-000001' && by(d.sales, 'id', 's4').number === 'S-000004' && d.purchases[0].number === 'P-000001');
  const s1 = by(d.sales, 'id', 's1');
  ok('a line with no price takes the product\'s, and its total is quantity times price', by(d.sale_lines, 'id', 'l1').price === 100 && by(d.sale_lines, 'id', 'l1').line_total === 300);
  ok('each sold line keeps the average cost when it was sold', by(d.sale_lines, 'id', 'l1').cost === 50);
  ok('a sale\'s items, subtotal and total come from its lines; paid in cash, nothing is due', s1.items === 3 && s1.subtotal === 300 && s1.total === 300 && s1.paid === 300 && s1.balance === 0 && s1.tax === 0);
  const s2 = by(d.sales, 'id', 's2');
  ok('a return is money going back: its total is negative, and so is what was paid out', s2.total === -100 && s2.paid === -100 && s2.balance === 0);
  const s4 = by(d.sales, 'id', 's4');
  ok('a line discount comes off the line: 2 at 100 less 20 is 180', by(d.sale_lines, 'id', 'l4').line_total === 180 && s4.total === 180);
  ok('a sale on account is not paid by itself: 180 is due, and the customer owes it', s4.paid === undefined && s4.balance === 180 && d.customers[0].balance === 180);
  ok('a purchase\'s total comes from its lines, and the supplier is owed what was not paid', d.purchases[0].total === 600 && d.purchases[0].balance === 400 && d.suppliers[0].balance === 400);
  ok('a void sale is still worked out, but due nothing and counts for no one', by(d.sales, 'id', 's3').balance === 0);
  ok('each product\'s moves are kept in order, with stock after each', JSON.stringify(r.moves.p1.map((m) => [m.kind, m.qty, m.after])) === JSON.stringify([['move', 10, 10], ['purchase', 10, 20], ['sale', -3, 17], ['return', 1, 18], ['sale', -2, 16]]));
  ok('nothing worth a warning', r.notes.length === 0);
  kept = d;

  const again = K.settle(spec, kept, plain(kept), { today: TODAY });
  ok('settling what is already settled changes nothing and adds no moves', JSON.stringify(again.data) === JSON.stringify(kept));

  // A count: 16 on the books, 15 on the shelf.
  const counted = plain(kept); counted.products[0].stock = 15;
  r = K.settle(spec, kept, counted, { today: TODAY });
  const cm = r.data.stock_moves[0];
  ok('typing a new stock figure is a count, kept as a move for the difference', cm.reason === 'Count' && cm.change === -1 && cm.date === TODAY && r.data.products[0].stock === 15);
  kept = plain(r.data);

  // A cost typed by hand.
  const priced = plain(kept); priced.products[0].cost = 55;
  r = K.settle(spec, kept, priced, { today: TODAY });
  ok('typing a cost is kept as a move, and is the average from then on', r.data.stock_moves[0].reason === 'Cost set' && r.data.stock_moves[0].change === 0 && r.data.products[0].cost === 55 && r.data.products[0].stock === 15);
  kept = plain(r.data);

  // A lower count and a new cost typed together: the cost is set as typed, the count taken off.
  const both = plain(kept); both.products[0].stock = 13; both.products[0].cost = 60;
  const r2 = K.settle(spec, kept, both, { today: TODAY });
  ok('a count and a cost typed together keep the cost as typed, not lost with a count going down', r2.data.products[0].cost === 60 && r2.data.products[0].stock === 13 && r2.data.stock_moves.filter((m) => m.date === TODAY).length >= 2);
  const up = plain(kept); up.products[0].stock = 20; up.products[0].cost = 60;
  ok('...nor averaged into a count going up', K.settle(spec, kept, up, { today: TODAY }).data.products[0].cost === 60);

  // Selling more than is on the shelf.
  const over = plain(kept);
  over.sales.unshift({ id: 's5', date: TODAY, payment: 'Card', status: 'Completed' });
  over.sale_lines.push({ id: 'l5', sale: 's5', product: 'Shirt', qty: 20 });
  r = K.settle(spec, kept, over, { today: TODAY });
  ok('selling more than is in stock is kept, and said once', r.data.products[0].stock === -5 && r.notes.length === 1 && /Shirt went below nothing in stock \(-5 now\)/.test(r.notes[0]));
  ok('...not again on the next save', K.settle(spec, r.data, plain(r.data), { today: TODAY }).notes.length === 0);
  const del = plain(r.data); del.sales = del.sales.filter((s) => s.id !== 's5');
  ok('deleting that sale puts the stock back', K.settle(spec, r.data, del, { today: TODAY }).data.products[0].stock === 15);
}

console.log('\nA shop from an earlier version:');
{
  const old = shop();
  delete old.entities.day_closes; delete old.mockData.day_closes; delete old.entities.expenses; delete old.mockData.expenses;
  old.entities.sales.fields = old.entities.sales.fields.filter((f) => !/^tax_(rate|included)$/.test(f.id));
  old.modules = old.modules.filter((m) => !['checkout', 'shop_report'].includes(m.screen) && m.entity !== 'expenses');
  old.modules.splice(1, 0, { name: 'Checkout', entity: 'sales', screen: 'checkout' });
  old.modules.push({ name: 'Day closes', entity: 'day_closes', screen: 'list' });   // the nine screens a shop had before Reports
  old.entities.day_closes = { id: 'day_closes', fields: [] };
  ok('it still keeps stock without the newer tables', K.on(old));
  K.fit(old, { icon: (n) => n });
  ok('finished again, it gains the newer tables and screens, each once', !!old.entities.expenses && old.modules.filter((m) => m.screen === 'checkout').length === 1 && old.modules.filter((m) => m.screen === 'shop_report').length === 1 && old.modules[1].name === 'Checkout');
  ok('...the day closes move into Reports, so their own screen goes', !old.modules.some((m) => m.entity === 'day_closes'));
  ok('...and a table it already had gains the newer fields, after its own', old.entities.sales.fields.some((f) => f.id === 'tax_rate') && old.entities.day_closes.fields.some((f) => f.id === 'paid_out'));
  ok('...never more than ten screens', old.modules.length <= 10);
}

console.log('\nThe till:');
{
  const spec2 = shop(0.14, true);
  const products = [{ id: 'p1', name: 'Shirt', price: 350 }, { id: 'p2', name: 'Belt', price: 420 }];
  const q = K.quote(spec2, products, [{ product: 'p1', qty: 2 }, { product: 'p2', qty: 1, discount: 20 }], { discount: 100 });
  ok('a sale is quoted before it is saved, by the same arithmetic: 700 + 400 - 100 = 1,000', q.sale.subtotal === 1100 && q.sale.total === 1000 && q.sale.items === 3);
  ok('...with the tax inside it at 14%', q.sale.tax === 122.81);
  ok('...and each line priced from its product', q.lines[0].price === 350 && q.lines[1].line_total === 400);
  ok('a return is quoted as money going back', K.quote(spec2, products, [{ product: 'p1', qty: 1 }], { status: 'Return' }).sale.total === -350);
  const day = K.dayClose(spec2, { sales: [
    { date: '2026-12-12', status: 'Completed', payment: 'Cash', total: 500, paid: 500, tax: 61.4 },
    { date: '2026-12-12', status: 'Completed', payment: 'Card', total: 300, paid: 300, tax: 36.84 },
    { date: '2026-12-12', status: 'Return', payment: 'Cash', total: -100, paid: -100, tax: -12.28 },
    { date: '2026-12-12', status: 'Completed', payment: 'On account', total: 200, tax: 24.56 },
    { date: '2026-12-12', status: 'Void', payment: 'Cash', total: 999, paid: 999 },
    { date: '2026-12-11', status: 'Completed', payment: 'Cash', total: 70, paid: 70 },
  ] }, '2026-12-12');
  ok('a day close counts the day\'s sales and takings, not the void and not yesterday', day.sales === 3 && day.takings === 1000 && day.voids === 1);
  ok('...the returns, and the tax', day.returns === -100 && day.tax === 110.52);
  ok('...the cash that should be in the drawer: cash taken less cash given back', day.cashExpected === 400 && day.byPayment.Card === 300 && day.byPayment['On account'] === 0);
  const paidOut = K.dayClose(spec2, { sales: [{ date: '2026-12-12', status: 'Completed', payment: 'Cash', total: 500, paid: 500 }], expenses: [
    { date: '2026-12-12', amount: 60, paid_with: 'Cash' }, { date: '2026-12-12', amount: 999, paid_with: 'Card' }, { date: '2026-12-11', amount: 40, paid_with: 'Cash' }] }, '2026-12-12');
  ok('an expense paid in cash that day came out of the drawer; one by card or on another day did not', paidOut.paidOut === 60 && paidOut.cashExpected === 440);
}

console.log('\nIds:');
{
  const ids = new Set(Array.from({ length: 500 }, () => K.newId('sales')));
  ok('every new id is different, even hundreds made in one millisecond', ids.size === 500 && [...ids].every((x) => /^sales_[a-z0-9]+$/.test(x)));
}

console.log('\nTax:');
{
  const sale = { products: [{ id: 'p', name: 'Lamp', price: 114 }], sales: [{ id: 's', status: 'Completed', payment: 'Cash' }], sale_lines: [{ id: 'l', sale: 's', product: 'Lamp', qty: 1 }] };
  const inc = K.settle(shop(0.14, true), null, sale, { today: TODAY }).data.sales[0];
  ok('inside the price: 114 includes 14 of tax at 14%', inc.total === 114 && inc.tax === 14);
  const exc = K.settle(shop(0.14, false), null, sale, { today: TODAY }).data.sales[0];
  ok('on top of the price: 114 plus 15.96 is 129.96', exc.total === 129.96 && exc.tax === 15.96);
  const typed = K.settle(shop(0.14, true), null, { sales: [{ id: 's', status: 'Completed', total: 228 }] }, { today: TODAY }).data.sales[0];
  const before = shop(0.14, true);
  const first = K.settle(before, null, sale, { today: TODAY }).data;
  before.store.taxRate = 0.05;
  const later = K.settle(before, first, plain(first), { today: TODAY }).data.sales[0];
  ok('a sale keeps the tax it was made under when the shop\'s rate changes later', later.tax_rate === 14 && later.tax_included === 'Yes' && later.tax === 14 && later.total === 114);
  const newer = K.settle(before, first, { ...plain(first), sales: plain(first).sales.concat([{ id: 's2', status: 'Completed' }]), sale_lines: plain(first).sale_lines.concat([{ id: 'l2', sale: 's2', product: 'Lamp', qty: 1 }]) }, { today: TODAY }).data.sales.find((x) => x.id === 's2');
  ok('...and a sale made after the change is made under the new rate', newer.tax_rate === 5 && newer.tax === 5.43);
  ok('a sale with no lines keeps the total typed, and the tax inside it is shown', typed.total === 228 && typed.tax === 28);
  ok('the setting in words', K.taxWords(shop(0.14, true)) === 'Tax at 14%, included in the prices.' && K.taxWords(shop()) === 'No tax is added to sales.');
}

console.log('\nTwo of one name, and a new name:');
{
  const spec = shop();
  const save = (was, now) => K.settle(spec, was, now, { today: TODAY });
  const first = save(null, { products: [{ id: 'a', name: 'T-shirt', sku: 'RED', stock: 5, cost: 3, price: 10 }, { id: 'b', name: 'T-shirt', sku: 'BLUE', stock: 7, cost: 4, price: 12 }, { id: 'c', name: 't-shirt ', stock: 2, price: 9 }] });
  const p = (r, id) => by(r.data.products, 'id', id);
  ok('each keeps its own stock and cost', p(first, 'a').stock === 5 && p(first, 'a').cost === 3 && p(first, 'b').stock === 7 && p(first, 'b').cost === 4 && p(first, 'c').stock === 2, JSON.stringify(first.data.products));
  ok('...named with its SKU, or with a number, and that is said', p(first, 'a').name === 'T-shirt' && p(first, 'b').name === 'T-shirt (BLUE)' && p(first, 'c').name === 't-shirt (2)' && first.notes.length === 2 && /already a product called T-shirt, so this one is now T-shirt \(BLUE\)/.test(first.notes[0]), first.notes.join(' | '));
  ok('settling again changes nothing and says nothing', JSON.stringify(save(first.data, first.data)) === JSON.stringify({ ...plain(first), notes: [] }));

  const sold = save(first.data, { ...plain(first.data), sales: [{ id: 's', customer: 'Sam', status: 'Completed' }], customers: [{ id: 'k', name: 'Sam' }], sale_lines: [{ id: 'l', sale: 'S-000001', product: 'T-shirt (BLUE)', qty: 1 }] });
  const change = (fn) => { const d = plain(sold.data); fn(d); return save(sold.data, d); };
  const renamed = change((d) => { by(d.products, 'id', 'b').name = 'Vest'; by(d.customers, 'id', 'k').name = 'Samira'; by(d.sales, 'id', 's').number = 'A-7'; });
  ok('a new name takes its sales, its opening stock and its customer\'s account with it', p(renamed, 'b').stock === 6 && p(renamed, 'b').cost === 4 && renamed.data.sale_lines[0].product === 'Vest' && renamed.data.sale_lines[0].sale === 'A-7' && renamed.data.sales[0].customer === 'Samira' && renamed.data.sales[0].total === 12, JSON.stringify(renamed.data.sale_lines));
  const onto = change((d) => { by(d.products, 'id', 'b').name = 'T-shirt'; });
  ok('a new name another one has does not mix the two', p(onto, 'a').stock === 5 && p(onto, 'b').stock === 6 && p(onto, 'a').name === 'T-shirt' && p(onto, 'b').name !== 'T-shirt', JSON.stringify(onto.data.products));
  const swapped = change((d) => { by(d.products, 'id', 'a').name = 'T-shirt (BLUE)'; by(d.products, 'id', 'b').name = 'T-shirt'; });
  ok('two that trade names keep their own', p(swapped, 'a').stock === 5 && p(swapped, 'b').stock === 6 && p(swapped, 'a').name === 'T-shirt (BLUE)', JSON.stringify(swapped.data.products));
  const late = change((d) => { d.products.unshift({ id: 'n', name: 'T-shirt', stock: 1 }); });
  ok('a later one never takes over what an earlier one sold', p(late, 'a').stock === 5 && p(late, 'n').stock === 1 && p(late, 'n').name === 'T-shirt (3)', JSON.stringify(late.data.products));
  ok('the form leaves a shop\'s links to it', K.follows(spec, 'products') && !K.follows(spec, 'expenses') && !K.follows({}, 'products') && /HCSystemsCommerce\?\.follows\(spec, activeEntityId\) \? 0 : REL\(\)\.renameLinks/.test(src('modes', 'systems', 'mode.js')));
}

console.log('\nWhat is worked out, and what is anyone\'s:');
{
  const w = K.workedFields(shop());
  ok('totals, balances and line figures are worked out', w.sales.includes('balance') && w.sales.includes('subtotal') && w.sale_lines.includes('line_total') && w.sale_lines.includes('cost') && w.customers.includes('balance'));
  ok('stock and cost follow from the moves, so they are never anyone\'s edit', w.products.includes('stock') && w.products.includes('cost'));
  ok('a total and what was paid stay a person\'s to type', !w.sales.includes('total') && !w.sales.includes('paid'));
  ok('a system that does not keep stock has none', JSON.stringify(K.workedFields({})) === '{}');
  const first = (t) => K.TABLES[t].fields.slice(0, 6).map((f) => f.id).join();
  ok('a list shows a table\'s first six fields, so they are the ones an owner looks for', first('products') === 'name,sku,price,stock,cost,reorder_at' && first('sales') === 'number,date,customer,total,status,balance' && first('purchases') === 'number,date,supplier,status,total,balance');
  ok('worked fields say what they are worked out from', K.TABLES.sales.fields.find((f) => f.id === 'balance').worked === 'total less paid');
}

console.log('\nWhere it is used:');
{
  const mode = src('modes', 'systems', 'mode.js'), forms = src('js', 'systems', 'forms.js'), edits = src('js', 'systems', 'edits.js'), boot = src('boot.js'), exp = src('js', 'systems', 'export-app.js');
  ok('every save works it out first, from what was kept before', /settled = shop\?\.on\(spec\) \? shop\.settle\(spec, \(\(\) => \{ try \{ return JSON\.parse\(kept \|\| "null"\); \} catch \{ return null; \} \}\)\(\), data, \{ today: todayIso\(\) \}\) : null;/.test(mode) && mode.indexOf('shop.settle(') < mode.indexOf('HCSystemsChanges?.note('));
  ok('...and says what is worth a warning', /settled\.notes\.forEach\(t => trace\(t, "warn"\)\)/.test(mode));
  ok('a shop made by an earlier version gains the newer tables and screens as it is opened', /\.map\(s => window\.HCSystemsCommerce\?\.fit\(s, \{ drop: financeIds\(\), icon: moduleIcon \}\) \|\| s\)/.test(mode));
  ok('a shop that is finished again is not given the made-up books first', /if \(!window\.HCSystemsCommerce\?\.on\(spec\)\) enrichFinancialCore\(spec, desc\);/.test(mode));
  ok('a system is given the shop\'s tables when it is built, replacing the made-up books', /HCSystemsCommerce\?\.fit\(spec, \{ drop: financeIds\(\), icon: moduleIcon \}\)/.test(mode) && mode.indexOf('HCSystemsCommerce?.fit(') < mode.indexOf('assertRenderableSpec(spec);\n    return spec;'));
  ok('the empty starter is a shop', /finalizeGeneratedSpec\(\{ \.\.\.built, commerce: true \}, A\.STARTER_NAME\)/.test(mode));
  ok('a field the app works out keeps that mark through the gate', /typeof f\?\.worked === "string" && f\.worked\.trim\(\) \? \{ worked: /.test(mode));
  ok('...and the form shows it read-only, saying what it comes from', /if \(f\.worked\) \{/.test(forms) && /readonly title="Worked out from/.test(forms));
  ok('a design change cannot change or remove the shop\'s own fields or tables', /function shopOwns\(spec, tableId, fieldId\)/.test(edits) && /op !== 'rename_field' && shopOwns\(spec, e\.id, f\.id\)/.test(edits) && /if \(shopOwns\(spec, e\.id\)\)/.test(edits));
  ok('loaded before the mode, and carried in an exported system', boot.indexOf("'/js/systems/commerce.js'") > 0 && boot.indexOf("'/js/systems/commerce.js'") < boot.indexOf("'/modes/boot.js'") && exp.indexOf("'/js/systems/commerce.js'") > 0);
  ok('it is part of npm run check', /npm run check:systems-commerce\b/.test(readFileSync(join(here, '..', '..', 'package.json'), 'utf8')));
}

console.log(`\n${pass} passed, ${fail} failed  (src/js/systems/commerce.js)`);
process.exit(fail ? 1 : 0);
