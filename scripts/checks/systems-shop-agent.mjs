// ==============================================================
// The ERP agent at work in a shop — checks
//
// Loads the real commerce, shop-report, shop-agent and agent modules into a
// Node VM and holds the shop's agent to its word: what a model says is read
// and checked; a product is matched by name, code or a spoken plural, and
// one it cannot find or could mean two of is asked about; every price, total
// and stock figure in a preview is the app's; a new customer or supplier is
// said to be new; nothing is saved until the person agrees, and then it goes
// through the save it is given; a question is answered with the shop's own
// figures in the app's words. Then where the agent and the mode use it.
//
// Run with: npm run check:systems-shop-agent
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
for (const f of ['commerce.js', 'shop-report.js', 'shop-agent.js', 'agent.js']) vm.runInContext(src('js', 'systems', f), box, { filename: f });
const K = box.HCSystemsCommerce, SA = box.HCSystemsShopAgent, A = box.HCSystemsAgent;
const plain = (v) => JSON.parse(JSON.stringify(v));
const TODAY = '2026-12-12';
const money = (v) => `$${Number(v).toFixed(2)}`;

const spec = { id: 'sys_a', name: 'Shop', entities: {}, mockData: {}, modules: [], commerce: true };
K.fit(spec);
let data = K.settle(spec, null, {
  products: [
    { id: 'p1', name: 'Cotton shirt', sku: '1042', price: 350, cost: 150, stock: 14, reorder_at: 5 },
    { id: 'p2', name: 'Silk shirt', sku: '1043', price: 600, cost: 300, stock: 3, reorder_at: 4 },
    { id: 'p3', name: 'Mug', price: 20, cost: 8, stock: 40 },
    { id: 'p4', name: 'Gift card' },
  ],
  customers: [{ id: 'c1', name: 'Mona' }], suppliers: [{ id: 'v1', name: 'Nile Textiles' }],
}, { today: TODAY }).data;
const save = (d) => { data = K.settle(spec, data, d, { today: TODAY }).data; };

console.log('Reading what the model said:');
{
  const r = plain(SA.read({ kind: 'sale', items: [{ product: ' Mug ', qty: '2' }, { product: '', qty: 1 }], payment: 'card', customer: 'Mona' }));
  ok('a sale is read: names trimmed, quantities as numbers, empty lines dropped, the payment matched', r.kind === 'sale' && r.items.length === 1 && r.items[0].product === 'Mug' && r.items[0].qty === 2 && r.payment === 'Card');
  ok('something that is not one of the kinds is nothing', SA.read({ kind: 'delete_everything' }) === null && SA.read(null) === null);
  ok('a question defaults to this month, and to a summary', plain(SA.read({ kind: 'facts' })).period === 'month' && plain(SA.read({ kind: 'facts', topic: 'nonsense' })).topic === 'summary');
  ok('no more lines than a sale could have', SA.read({ kind: 'sale', items: Array.from({ length: 99 }, () => ({ product: 'Mug', qty: 1 })) }).items.length === 30);
}

console.log('\nFinding the product meant:');
{
  ok('by its name, without regard to case', SA.productFor(data.products, 'mug').product.id === 'p3');
  ok('by its SKU', SA.productFor(data.products, '1043').product.id === 'p2');
  ok('by a plural said aloud', SA.productFor(data.products, 'mugs').product.id === 'p3');
  ok('one that could be two is asked about, naming both', /could be Cotton shirt or Silk shirt/.test(SA.productFor(data.products, 'shirts').problem));
  ok('one that is not there is said so, not guessed', /no product called "Lamp"/.test(SA.productFor(data.products, 'Lamp').problem));
}

console.log('\nA sale, said in words:');
{
  const p = SA.plan(spec, data, SA.read({ kind: 'sale', items: [{ product: 'cotton shirt', qty: 2 }, { product: 'mugs', qty: 3 }], customer: 'Mona', payment: 'Card' }), { money, today: TODAY });
  ok('the preview is the app\'s arithmetic: 2 x 350 and 3 x 20, 760 in all', p.ok && /2 x Cotton shirt at \$350\.00 = \$700\.00/.test(p.preview) && /3 x Mug at \$20\.00 = \$60\.00/.test(p.preview) && /Total \$760\.00/.test(p.preview), p.preview);
  ok('...with the stock each will have after it', /stock 14 → 12/.test(p.preview) && /stock 40 → 37/.test(p.preview));
  ok('...to a customer it knows, paid by card', /Sale to Mona, card/.test(p.preview));
  ok('nothing is saved by planning', data.sales.length === 0);
  save(p.apply(data));
  ok('saved, it is a numbered sale with its lines, and the stock follows', data.sales[0].number === 'S-000001' && data.sales[0].total === 760 && data.products.find((x) => x.id === 'p1').stock === 12 && data.sale_lines.length === 2);
  ok('...its lines name the sale by its number', data.sale_lines.every((l) => l.sale === 'S-000001'));
  const n = SA.plan(spec, data, SA.read({ kind: 'sale', items: [{ product: 'Mug', qty: 1 }], customer: 'Karim', payment: 'On account' }), { money, today: TODAY });
  ok('a customer it does not know is said to be new, and on account they will owe it', /Karim \(a new customer\)/.test(n.preview) && /will owe it/.test(n.preview));
  save(n.apply(data));
  ok('...and is added, owing it', data.customers.some((c) => c.name === 'Karim' && c.balance === 20));
  ok('on account with no customer is refused', /needs a customer/.test(SA.plan(spec, data, SA.read({ kind: 'sale', items: [{ product: 'Mug', qty: 1 }], payment: 'On account' }), { money }).reason));
  ok('a quantity of nothing is asked about', /how many Mug/.test(SA.plan(spec, data, SA.read({ kind: 'sale', items: [{ product: 'Mug', qty: 0 }] }), { money }).reason));
  ok('a product with no price is asked about, not sold for nothing', /Gift card has no price/.test(SA.plan(spec, data, SA.read({ kind: 'sale', items: [{ product: 'gift card', qty: 1 }] }), { money }).reason));
  ok('...unless the price is said', SA.plan(spec, data, SA.read({ kind: 'sale', items: [{ product: 'gift card', qty: 1, price: 100 }] }), { money }).ok);
  const r = SA.plan(spec, data, SA.read({ kind: 'return', items: [{ product: 'Mug', qty: 1 }] }), { money, today: TODAY });
  ok('a return refunds and puts the stock back', /Return from a walk-in customer/.test(r.preview) && /Refund \$20\.00/.test(r.preview) && /stock 36 → 37/.test(r.preview), r.preview);
}

console.log('\nA delivery, an expense and a count:');
{
  const p = SA.plan(spec, data, SA.read({ kind: 'purchase', items: [{ product: 'Silk shirt', qty: 10, price: 330 }], supplier: 'Nile Textiles', paid: 1000 }), { money, today: TODAY });
  ok('a delivery shows each line at its cost, the total, what was paid and what is owed', p.ok && /10 x Silk shirt at \$330\.00 = \$3300\.00; stock 3 → 13/.test(p.preview) && /Total \$3300\.00, paid \$1000\.00, still owed \$2300\.00/.test(p.preview), p.preview);
  save(p.apply(data));
  ok('saved as received, it adds stock, moves the average cost and the supplier is owed', data.products.find((x) => x.id === 'p2').stock === 13 && data.products.find((x) => x.id === 'p2').cost === 323.08 && data.suppliers[0].balance === 2300);
  ok('a delivery of a product with no cost and none said is asked about', /what one Gift card cost/.test(SA.plan(spec, data, SA.read({ kind: 'purchase', items: [{ product: 'Gift card', qty: 5 }] }), { money }).reason));
  const x = SA.plan(spec, data, SA.read({ kind: 'expense', category: 'rent', amount: 500, payment: 'Cash' }), { money, today: TODAY });
  ok('an expense is matched to its kind and says it comes out of the drawer', /Expense: Rent, \$500\.00, paid by cash/.test(x.preview) && /cash drawer/.test(x.preview));
  save(x.apply(data));
  ok('...and is saved', data.expenses[0].amount === 500 && data.expenses[0].category === 'Rent');
  ok('an expense of nothing is asked about', /how much/.test(SA.plan(spec, data, SA.read({ kind: 'expense', amount: 0 }), { money }).reason));
  const c = SA.plan(spec, data, SA.read({ kind: 'count', items: [{ product: 'Mug', qty: 30 }] }), { money, today: TODAY });
  ok('a count compares the shelf with the books', /Mug: 36 on the books, 30 counted \(-6\)/.test(c.preview), c.preview);
  save(c.apply(data));
  ok('...and the difference is kept as a stock move', data.products.find((y) => y.id === 'p3').stock === 30 && data.stock_moves[0].reason === 'Count' && data.stock_moves[0].change === -6);
  ok('a count that matches the books changes nothing, and says so', /match the books already/.test(SA.plan(spec, data, SA.read({ kind: 'count', items: [{ product: 'Mug', qty: 30 }] }), { money }).reason));
}

console.log('\nA question, answered with the shop\'s own figures:');
{
  const p = SA.plan(spec, data, SA.read({ kind: 'facts', topic: 'summary', period: 'today' }), { money, today: TODAY });
  ok('the answer is the app\'s, not the model\'s', p.ok && p.facts && /^Today: net sales \$780\.00 from 2 sales, gross profit \$448\.00 \(57\.4%\), expenses \$500\.00/.test(p.answer), p.answer);
  ok('...with the best seller, the reorder list and who owes what', /Best seller today: Mug/.test(p.answer) && /To reorder: Silk shirt/.test(p.answer) === false && /Customers owe \$20\.00: Karim \$20\.00/.test(p.answer), p.answer);
  const owed = SA.plan(spec, data, SA.read({ kind: 'facts', topic: 'owed' }), { money, today: TODAY }).answer;
  ok('who owes what, and what the shop owes', /Karim \$20\.00/.test(owed) && /You owe suppliers \$2300\.00/.test(owed));
}

console.log('\nCarrying it out:');
{
  const replies = []; let saved = 0;
  const ctx = (yes) => ({ spec, data, money, today: TODAY, confirm: async () => yes, save: () => { saved++; }, reply: (t) => replies.push(t), redraw: () => {} });
  await SA.run(SA.read({ kind: 'sale', items: [{ product: 'Mug', qty: 1 }] }), ctx(false));
  ok('nothing is saved when the person says no, and that is said', saved === 0 && replies.at(-1) === 'Nothing was saved.');
  await SA.run(SA.read({ kind: 'sale', items: [{ product: 'Mug', qty: 1 }] }), ctx(true));
  ok('saved when they agree, through the save it is given, and it says where to undo it', saved === 1 && /Changes/.test(replies.at(-1)));
  await SA.run(SA.read({ kind: 'sale', items: [{ product: 'Lamp', qty: 1 }] }), ctx(true));
  ok('a product it cannot find is asked about, and nothing is saved', saved === 1 && /no product called "Lamp"/.test(replies.at(-1)));
}

console.log('\nThe agent:');
{
  const shopSys = A.messages({ spec, data, history: [], text: 'hi', today: TODAY, shop: true })[0].content;
  const plainSys = A.messages({ spec, data, history: [], text: 'hi', today: TODAY })[0].content;
  ok('in a shop the agent is told how to say what happened; elsewhere it is not', /THIS SYSTEM IS A SHOP/.test(shopSys) && !/THIS SYSTEM IS A SHOP/.test(plainSys));
  const r = A.readReply('{"say":"Selling 2 mugs for $999","do":"shop","shop":{"kind":"sale","items":[{"product":"Mug","qty":2}]}}', { shop: true });
  ok('a shop answer is read into the shop action', r.do === 'shop' && r.shop.kind === 'sale' && r.shop.items[0].qty === 2);
  ok('...and what is said first is the app\'s words, never the model\'s figure', A.leadIn(r, 'sold 2 mugs') === 'Working out the sale.');
  ok('a shop action outside a shop is nothing', A.readReply('{"say":"x","do":"shop","shop":{"kind":"sale"}}', {}).do === 'none');
  ok('a shop action that cannot be read is nothing', A.readReply('{"say":"x","do":"shop","shop":{"kind":"explode"}}', { shop: true }).do === 'none');
  const schema = A.schemaFor([], true);
  ok('a model held to a schema is offered the shop action and its shape', schema.properties.do.enum.includes('shop') && !!schema.properties.shop && !A.schemaFor([], false).properties.do.enum.includes('shop'));
}

console.log('\nWhere it is used:');
{
  const mode = src('modes', 'systems', 'mode.js'), boot = src('boot.js'), exp = src('js', 'systems', 'export-app.js');
  ok('the mode tells the agent when the open system is a shop', /shop = !!window\.HCSystemsCommerce\?\.on\(spec\)/.test(mode) && /A\.messages\(\{ spec, [^\n]*connected, shop, skill: [^\n]*\}\)/.test(mode));
  ok('a shop action is carried out with the person\'s agreement, saved as the agent\'s change', /said\.do === "shop"\) await window\.HCSystemsShopAgent\.run\(said\.shop, \{ spec, data: getRuntimeData\(spec\), [^]*confirm: window\._H\.themedConfirm, save: \(d\) => saveRuntimeData\(spec, d, "agent"\)/.test(mode));
  ok('loaded before the mode, and carried in an exported system', boot.indexOf("'/js/systems/shop-agent.js'") > 0 && boot.indexOf("'/js/systems/shop-agent.js'") < boot.indexOf("'/modes/boot.js'") && exp.includes("'/js/systems/shop-agent.js'"));
  ok('it is part of npm run check', /npm run check:systems-shop-agent\b/.test(readFileSync(join(root, 'package.json'), 'utf8')));
}

console.log(`\n${pass} passed, ${fail} failed  (src/js/systems/shop-agent.js)`);
process.exit(fail ? 1 : 0);
