// ==============================================================
// The ERP agent at work in a shop
//
// "Sold two shirts and a scarf to Mona, card." "Received 40 mugs from Nile at
// 18 each." "Paid 500 rent in cash." "We only have 7 lamps." "How was this
// week?" "What should I reorder?" That is how a shop owner talks, and each is
// a sale, a delivery, an expense, a count or a question about the figures.
//
// The model's part is only to say which of those it is and to name what it
// heard — products, quantities, a customer, a supplier, an amount — as a
// small JSON object. Everything after that is the app's:
//
//   · each name is matched to a real product, customer or supplier; a
//     product it cannot find, or one it could mean two of, is asked about
//     rather than guessed; a customer or supplier it does not know is offered
//     as a new one, and said so;
//   · prices, costs, totals, tax and stock are worked out by the same
//     arithmetic as the till (js/systems/commerce.js), never taken from the
//     model;
//   · the person sees exactly what will be saved — every line, the total,
//     the stock after — and nothing is saved until they agree;
//   · it is saved through the ERP's one save path as the agent's change, so
//     it is in Changes, can be put back, and is in the day's backup;
//   · a question is answered from the shop's own figures
//     (js/systems/shop-report.js), in the app's words, with the app's
//     numbers. The model's own sentence is not used for a figure.
//
// Published as window.HCSystemsShopAgent. Checked by
// scripts/checks/systems-shop-agent.mjs.
// ==============================================================

(function () {
  'use strict';

  const KINDS = ['sale', 'return', 'purchase', 'expense', 'count', 'facts'];
  const TOPICS = ['summary', 'profit', 'reorder', 'owed', 'stock'];
  const MAX_ITEMS = 30;

  const K = () => window.HCSystemsCommerce;
  const RP = () => window.HCSystemsShopReport;
  const clean = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
  const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
  const norm = (v) => clean(v, 200).toLowerCase();
  const round = (v) => Math.round((Number(v) + Number.EPSILON) * 100) / 100;

  /** What the agent is told it can do in a shop, and the shape to say it in. */
  const PROMPT = `

THIS SYSTEM IS A SHOP. For anything that happened in the shop, or a question about its figures, use "do":"shop" and fill "shop" — the app matches the names, works out every price, total, tax and stock figure, and shows the person before saving:
- a sale: {"kind":"sale","items":[{"product":"name or code","qty":2}],"customer":"name or empty","payment":"Cash|Card|Transfer|On account"}
- a return from a customer: {"kind":"return","items":[...],"customer":"","payment":"Cash"}
- stock received from a supplier: {"kind":"purchase","items":[{"product":"","qty":40,"price":18}],"supplier":"name","paid":0}  (price is the cost of one)
- money paid out: {"kind":"expense","category":"Rent|Salaries|Utilities|Transport|Marketing|Supplies|Fees|Repairs|Other","amount":500,"payment":"Cash|Card|Transfer","note":""}
- a stock count: {"kind":"count","items":[{"product":"","qty":7}]}  (qty is how many are on the shelf now)
- a question about sales, profit, expenses, stock, reorders or who owes what: {"kind":"facts","topic":"summary|profit|reorder|owed|stock","period":"today|week|month|last_month|year"}
Copy product, customer and supplier names as the person said them; never make up a price, a total or a figure. Use "records" only for other changes to records.`;

  /** The shop part of the reply schema, for a model that can be held to one. */
  const SCHEMA = {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: KINDS },
      items: { type: 'array', items: { type: 'object', properties: { product: { type: 'string' }, qty: { type: 'number' }, price: { type: 'number' } } } },
      customer: { type: 'string' }, supplier: { type: 'string' }, payment: { type: 'string' },
      category: { type: 'string' }, amount: { type: 'number' }, paid: { type: 'number' }, note: { type: 'string' },
      topic: { type: 'string', enum: TOPICS }, period: { type: 'string' },
    },
    required: ['kind'],
  };

  /** The model's shop object, checked and cut to size; null when it is not one. */
  function read(raw) {
    if (!raw || typeof raw !== 'object' || !KINDS.includes(raw.kind)) return null;
    const items = (Array.isArray(raw.items) ? raw.items : []).slice(0, MAX_ITEMS).map((i) => ({
      product: clean(i && i.product, 120), qty: num(i && i.qty), price: num(i && i.price),
    })).filter((i) => i.product);
    const payment = K().PAYMENT.find((p) => norm(p) === norm(raw.payment)) || '';
    const periods = (RP() ? RP().PERIODS : []).map(([k]) => k);
    return {
      kind: raw.kind, items,
      customer: clean(raw.customer, 80), supplier: clean(raw.supplier, 80), payment,
      category: clean(raw.category, 40), amount: num(raw.amount), paid: num(raw.paid), note: clean(raw.note, 200),
      topic: TOPICS.includes(raw.topic) ? raw.topic : 'summary',
      period: periods.includes(raw.period) ? raw.period : (raw.kind === 'facts' ? 'month' : ''),
    };
  }

  /** The one product a name means, or why it cannot be said. */
  function productFor(products, name) {
    const live = (products || []).filter((p) => p && p.status !== 'Discontinued');
    const q = norm(name);
    const exact = live.filter((p) => norm(p.name) === q || (p.sku && norm(p.sku) === q) || (p.barcode && norm(p.barcode) === q));
    if (exact.length === 1) return { product: exact[0] };
    // "shirts" for "Shirt": a plural said aloud.
    const single = q.replace(/(?:es|s)$/, '');
    const near = exact.length ? exact : live.filter((p) => { const n = norm(p.name); return n === single || n.replace(/(?:es|s)$/, '') === single || n.includes(q) || (single.length >= 3 && n.includes(single)); });
    if (near.length === 1) return { product: near[0] };
    if (!near.length) return { problem: `There is no product called "${clean(name, 60)}". Add it in Products first, or say its name as it is written there.` };
    return { problem: `"${clean(name, 60)}" could be ${near.slice(0, 4).map((p) => p.name).join(' or ')}. Say which one.` };
  }

  /** The record of a name among people, or null. */
  const personFor = (rows, name) => (rows || []).find((r) => r && norm(r.name) === norm(name)) || null;

  /**
   * What would be saved, in words, and how to save it — or why it cannot be.
   * Returns { ok, reason, preview, apply(data) → data, title }. `money`
   * formats an amount; nothing here saves anything.
   */
  function plan(spec, data, shop, { money = (v) => String(v), today = '' } = {}) {
    const d = data || {};
    const fail = (reason) => ({ ok: false, reason });
    if (!K() || !K().on(spec)) return fail('This system does not keep stock, so it has no sales or deliveries to record.');
    if (!shop) return fail('I could not tell what happened. Say it again, for example "sold 2 shirts to Mona, cash".');

    if (shop.kind === 'sale' || shop.kind === 'return' || shop.kind === 'purchase' || shop.kind === 'count') {
      if (!shop.items.length) return fail(`Say which products${shop.kind === 'count' ? ' were counted and how many are there' : ' and how many'}.`);
      const lines = [];
      for (const i of shop.items) {
        const found = productFor(d.products, i.product);
        if (found.problem) return fail(found.problem);
        if (shop.kind === 'count' ? !(i.qty >= 0) : !(i.qty > 0)) return fail(`Say how many ${found.product.name}${shop.kind === 'count' ? ' are on the shelf' : ''}.`);
        lines.push({ p: found.product, qty: i.qty, price: i.price });
      }

      if (shop.kind === 'count') {
        const said = lines.map((l) => `${l.p.name}: ${num(l.p.stock) || 0} on the books, ${l.qty} counted${l.qty === (num(l.p.stock) || 0) ? ' (no change)' : ` (${l.qty > (num(l.p.stock) || 0) ? '+' : ''}${round(l.qty - (num(l.p.stock) || 0))})`}`);
        if (lines.every((l) => l.qty === (num(l.p.stock) || 0))) return fail(`The counts match the books already: ${said.join('; ')}.`);
        return { ok: true, title: 'Record this count?', preview: `Stock count:\n${said.join('\n')}\n\nEach difference is kept as a stock move.`,
          apply: (x) => { const out = JSON.parse(JSON.stringify(x)); for (const l of lines) { const p = out.products.find((y) => y.id === l.p.id); if (p) p.stock = l.qty; } return out; } };
      }

      if (shop.kind === 'purchase') {
        const supplierName = shop.supplier;
        const known = supplierName ? personFor(d.suppliers, supplierName) : null;
        const priced = lines.map((l) => ({ ...l, cost: l.price != null ? l.price : num(l.p.cost) }));
        const missing = priced.filter((l) => l.cost == null);
        if (missing.length) return fail(`Say what one ${missing[0].p.name} cost from the supplier.`);
        const total = round(priced.reduce((t, l) => t + l.qty * l.cost, 0));
        const paid = shop.paid != null ? Math.max(0, shop.paid) : 0;
        const rows = priced.map((l) => `${l.qty} x ${l.p.name} at ${money(l.cost)} = ${money(l.qty * l.cost)}; stock ${num(l.p.stock) || 0} → ${(num(l.p.stock) || 0) + l.qty}`);
        const who = supplierName ? `${known ? known.name : `${supplierName} (a new supplier)`}` : 'no supplier named';
        return { ok: true, title: 'Record this delivery?',
          preview: `Delivery received from ${who}:\n${rows.join('\n')}\nTotal ${money(total)}, paid ${money(paid)}, still owed ${money(total - paid)}.`,
          apply: (x) => {
            const out = JSON.parse(JSON.stringify(x));
            out.suppliers = out.suppliers || []; out.purchases = out.purchases || []; out.purchase_lines = out.purchase_lines || [];
            if (supplierName && !known) out.suppliers.unshift({ id: K().newId('suppliers'), name: supplierName });
            const id = K().newId('purchases'), number = K().nextNumber(out.purchases, 'P')();
            out.purchases.unshift({ id, number, date: today, supplier: known ? known.name : supplierName, status: 'Received', paid, note: shop.note || '' });
            for (const l of priced) out.purchase_lines.unshift({ id: K().newId('purchase_lines'), purchase: number, product: l.p.name, qty: l.qty, unit_cost: l.cost });
            return out;
          } };
      }

      // A sale or a return.
      const isReturn = shop.kind === 'return';
      const payment = shop.payment || (shop.customer && !isReturn ? 'Cash' : 'Cash');
      const known = shop.customer ? personFor(d.customers, shop.customer) : null;
      if (payment === 'On account' && !shop.customer) return fail('A sale on account needs a customer. Say who it is for.');
      const cart = lines.map((l) => ({ product: String(l.p.id), qty: l.qty, price: l.price != null ? l.price : (num(l.p.price) == null ? '' : num(l.p.price)), discount: '' }));
      const missing = cart.find((c) => c.price === '');
      if (missing) return fail(`${lines[cart.indexOf(missing)].p.name} has no price. Say what it sold for, or give it a price in Products.`);
      const q = K().quote(spec, d.products, cart, { status: isReturn ? 'Return' : 'Completed', payment });
      const rows = lines.map((l, i) => `${l.qty} x ${l.p.name} at ${money(q.lines[i].price)} = ${money(q.lines[i].line_total)}; stock ${num(l.p.stock) || 0} → ${(num(l.p.stock) || 0) + (isReturn ? l.qty : -l.qty)}`);
      const who = shop.customer ? (known ? known.name : `${shop.customer} (a new customer)`) : 'a walk-in customer';
      const tax = num(q.sale.tax) ? `, ${money(Math.abs(q.sale.tax))} of it tax` : '';
      const preview = `${isReturn ? 'Return from' : 'Sale to'} ${who}, ${payment.toLowerCase()}:\n${rows.join('\n')}\n${isReturn ? 'Refund' : 'Total'} ${money(Math.abs(q.sale.total))}${tax}.${payment === 'On account' ? ` ${who} will owe it.` : ''}`;
      return { ok: true, title: isReturn ? 'Record this return?' : 'Record this sale?', preview,
        apply: (x) => {
          const out = JSON.parse(JSON.stringify(x));
          out.customers = out.customers || []; out.sales = out.sales || []; out.sale_lines = out.sale_lines || [];
          if (shop.customer && !known) out.customers.unshift({ id: K().newId('customers'), name: shop.customer });
          const id = K().newId('sales'), number = K().nextNumber(out.sales, 'S')();
          out.sales.unshift({ id, number, date: today, customer: known ? known.name : shop.customer, payment, status: isReturn ? 'Return' : 'Completed', discount: '', paid: payment === 'On account' ? 0 : '', note: shop.note || '' });
          cart.forEach((c, i) => out.sale_lines.unshift({ id: K().newId('sale_lines'), sale: number, product: lines[i].p.name, qty: c.qty, price: c.price, discount: '' }));
          return out;
        } };
    }

    if (shop.kind === 'expense') {
      if (!(shop.amount > 0)) return fail('Say how much was paid.');
      const category = K().TABLES.expenses.fields.find((f) => f.id === 'category').options.find((o) => norm(o) === norm(shop.category)) || 'Other';
      const paidWith = ['Cash', 'Card', 'Transfer'].includes(shop.payment) ? shop.payment : 'Cash';
      return { ok: true, title: 'Record this expense?',
        preview: `Expense: ${category}, ${money(shop.amount)}, paid by ${paidWith.toLowerCase()}${shop.note ? ` (${shop.note})` : ''}.${paidWith === 'Cash' ? ' It comes out of today\'s cash drawer.' : ''}`,
        apply: (x) => { const out = JSON.parse(JSON.stringify(x)); out.expenses = out.expenses || []; out.expenses.unshift({ id: K().newId('expenses'), date: today, category, amount: shop.amount, paid_with: paidWith, supplier: '', note: shop.note || '' }); return out; } };
    }

    return { ok: true, facts: true, answer: facts(spec, d, shop, { money, today }) };
  }

  /** A question about the shop, answered from its figures in the app's own words. */
  function facts(spec, data, shop, { money, today }) {
    const period = RP().periodOf(shop.period || 'month', today);
    const f = RP().figures(spec, data, period, today);
    const when = period.label.toLowerCase();
    const parts = [];
    const profit = `${period.label}: net sales ${money(f.netSales)} from ${f.sales} sale${f.sales === 1 ? '' : 's'}${f.returns ? ` and ${f.returns} return${f.returns === 1 ? '' : 's'}` : ''}, gross profit ${money(f.grossProfit)}${f.margin == null ? '' : ` (${f.margin}%)`}, expenses ${money(f.expenses)}, net profit ${money(f.netProfit)}.`;
    const best = f.best.length ? `Best seller ${when}: ${f.best[0].product}, ${f.best[0].qty} sold.` : `Nothing sold ${when}.`;
    const reorder = f.reorder.length ? `To reorder: ${f.reorder.slice(0, 6).map((r) => `${r.product} (${r.stock} left, reorder at ${r.reorderAt}, ${r.sold30} sold in 30 days)`).join('; ')}.` : 'Nothing is at or below its reorder level.';
    const owing = (data.customers || []).filter((c) => (num(c.balance) || 0) > 0).sort((a, b) => b.balance - a.balance);
    const owed = owing.length ? `Customers owe ${money(f.customersOwe)}: ${owing.slice(0, 5).map((c) => `${c.name} ${money(c.balance)}`).join(', ')}.` : 'No customer owes anything.';
    const suppliers = f.suppliersOwed ? `You owe suppliers ${money(f.suppliersOwed)}.` : 'You owe no supplier anything.';
    const stock = `Stock at cost is worth ${money(f.stockValue)}.`;
    if (shop.topic === 'profit') parts.push(profit, best);
    else if (shop.topic === 'reorder') parts.push(reorder);
    else if (shop.topic === 'owed') parts.push(owed, suppliers);
    else if (shop.topic === 'stock') parts.push(stock, reorder);
    else parts.push(profit, best, reorder, owed);
    parts.push(...f.notes);
    return parts.join('\n');
  }

  /** What the agent says as it starts, before the person sees the preview. */
  function leadIn(shop) {
    if (!shop) return '';
    return { sale: 'Working out the sale.', return: 'Working out the return.', purchase: 'Working out the delivery.', expense: 'Working out the expense.', count: 'Comparing the count with the books.', facts: '' }[shop.kind] || '';
  }

  /**
   * Carry it out: plan it, show it, and save it only when agreed. ctx:
   * spec, data, money, today, confirm(text, title) → bool, save(data),
   * reply(text), redraw().
   */
  async function run(shop, ctx) {
    const p = plan(ctx.spec, ctx.data, shop, { money: ctx.money, today: ctx.today });
    if (!p.ok) { ctx.reply(p.reason); return { done: false }; }
    if (p.facts) { ctx.reply(p.answer); return { done: false, answered: true }; }
    if (!(await ctx.confirm(p.preview, p.title))) { ctx.reply('Nothing was saved.'); return { done: false }; }
    ctx.save(p.apply(ctx.data));
    ctx.redraw();
    ctx.reply('Saved. It is in Changes, where it can be put back.');
    return { done: true };
  }

  window.HCSystemsShopAgent = { KINDS, TOPICS, PROMPT, SCHEMA, read, productFor, plan, facts, leadIn, run };
})();
