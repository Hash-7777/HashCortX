// ==============================================================
// Sales, purchases and stock that hold together
//
// A shop's system kept an order as one row with a total and an item count,
// and a product's stock as a number someone typed. Selling something did not
// take it out of stock, a return did not put it back, a delivery from a
// supplier did not add to it, and nothing knew what anything had cost. The
// figures on screen were whatever was last typed.
//
// A system that keeps stock now has tables the app understands: products,
// customers, suppliers, sales and their lines, purchases and their lines, and
// stock moves. Every time records are saved, `settle` works the rest out from
// what happened, in date order, so it can never drift:
//
//   · a sale's lines give its items, subtotal, tax and total, and what is
//     still due; a completed sale takes its lines out of stock, a Return puts
//     them back, a Void counts for nothing;
//   · a received purchase adds its lines to stock at their cost, and moves the
//     product's average cost; an order still on its way adds nothing;
//   · a stock move is a count, a loss, a breakage, an opening figure;
//   · each product's stock, average cost and stock value follow from all of
//     that, and each sale line keeps the cost of what it sold, so profit can
//     be worked out from it;
//   · what each customer owes and each supplier is owed follow from what was
//     billed and what was paid.
//
// Typing a new stock figure on a product is a count: it is kept as a stock
// move for the difference, so the history still adds up to what is on the
// shelf. Typing a cost is kept the same way. A sale or purchase with no lines
// keeps the total typed on it.
//
// A line names its product, a sale its customer, by name or number. So no two
// records of one table share one: a second T-shirt is named with its SKU, or
// with a number. And a record that is renamed keeps what was recorded of it.
//
// Average cost (a moving weighted average) is the costing a small shop can
// check by hand: each delivery is averaged in with what was on the shelf.
//
// Pure: a spec and records in, records out. No DOM, no storage, no clock —
// today is passed in. Published as window.HCSystemsCommerce. Checked by
// scripts/checks/systems-commerce.mjs.
// ==============================================================

(function () {
  'use strict';

  const VERSION = 1;

  const sel = (id, label, options, more = {}) => ({ id, label, type: 'select', options, ...more });
  const num = (id, label, more = {}) => ({ id, label, type: 'number', ...more });
  const txt = (id, label, more = {}) => ({ id, label, type: 'text', ...more });
  const link = (id, label, entity, more = {}) => ({ id, label, type: 'link', entity, ...more });
  const date = (id, label) => ({ id, label, type: 'date' });

  /** What a sale can be. A return puts its lines back; a void counts for nothing. */
  const SALE_STATUS = ['Completed', 'Return', 'Void'];
  const PURCHASE_STATUS = ['Ordered', 'Received', 'Cancelled'];
  const PAYMENT = ['Cash', 'Card', 'Transfer', 'On account'];
  const MOVE_REASON = ['Opening', 'Count', 'Damaged', 'Lost', 'Returned to supplier', 'Cost set', 'Other'];
  const EXPENSE_KIND = ['Rent', 'Salaries', 'Utilities', 'Transport', 'Marketing', 'Supplies', 'Fees', 'Repairs', 'Other'];
  const PAID_WITH = ['Cash', 'Card', 'Transfer'];

  /** The tables a shop's system keeps, by role. Each role's id is the table's id. */
  const TABLES = {
    // A list shows a table's first six fields, so each table's are in the order an owner looks for them.
    products: { name: 'Products', fields: [
      txt('name', 'Product', { required: true }), txt('sku', 'SKU'), num('price', 'Price'), num('stock', 'In stock'),
      num('cost', 'Cost (average)'), num('reorder_at', 'Reorder at'), num('stock_value', 'Stock value', { worked: 'stock times average cost' }),
      txt('barcode', 'Barcode'), txt('category', 'Category'), sel('status', 'Status', ['Active', 'Discontinued']),
    ] },
    customers: { name: 'Customers', fields: [
      txt('name', 'Name', { required: true }), txt('phone', 'Phone'), txt('email', 'Email'),
      num('balance', 'Owes', { worked: 'sales on account, less what was paid' }),
    ] },
    suppliers: { name: 'Suppliers', fields: [
      txt('name', 'Name', { required: true }), txt('phone', 'Phone'), txt('email', 'Email'),
      num('balance', 'We owe', { worked: 'received purchases, less what was paid' }),
    ] },
    sales: { name: 'Sales', fields: [
      txt('number', 'Sale'), date('date', 'Date'), link('customer', 'Customer', 'customers'), num('total', 'Total'),
      sel('status', 'Status', SALE_STATUS), num('balance', 'Due', { worked: 'total less paid' }), sel('payment', 'Payment', PAYMENT),
      num('items', 'Items', { worked: 'the quantities on its lines' }), num('subtotal', 'Subtotal', { worked: 'its lines' }),
      num('discount', 'Discount'), num('tax', 'Tax', { worked: 'the tax rate' }), num('paid', 'Paid'), txt('note', 'Note'),
      num('tax_rate', 'Tax rate (%)', { worked: 'the shop\'s rate when it was sold' }), sel('tax_included', 'Tax in the prices', ['Yes', 'No'], { worked: 'the shop\'s setting when it was sold' }),
    ] },
    sale_lines: { name: 'Sale lines', fields: [
      link('sale', 'Sale', 'sales', { required: true }), link('product', 'Product', 'products', { required: true }),
      num('qty', 'Quantity'), num('price', 'Price'), num('discount', 'Discount'),
      num('line_total', 'Line total', { worked: 'quantity times price, less discount' }), num('cost', 'Cost', { worked: 'the average cost when sold' }),
    ] },
    purchases: { name: 'Purchases', fields: [
      txt('number', 'Purchase'), date('date', 'Date'), link('supplier', 'Supplier', 'suppliers'), sel('status', 'Status', PURCHASE_STATUS),
      num('total', 'Total'), num('balance', 'Due', { worked: 'total less paid' }), num('paid', 'Paid'), txt('note', 'Note'),
    ] },
    purchase_lines: { name: 'Purchase lines', fields: [
      link('purchase', 'Purchase', 'purchases', { required: true }), link('product', 'Product', 'products', { required: true }),
      num('qty', 'Quantity'), num('unit_cost', 'Unit cost'), num('line_total', 'Line total', { worked: 'quantity times unit cost' }),
    ] },
    stock_moves: { name: 'Stock moves', fields: [
      date('date', 'Date'), link('product', 'Product', 'products', { required: true }), num('change', 'Change'),
      sel('reason', 'Reason', MOVE_REASON), num('unit_cost', 'Unit cost'), txt('note', 'Note'),
    ] },
    day_closes: { name: 'Day closes', fields: [
      date('date', 'Day'), num('sales', 'Sales'), num('takings', 'Takings'), num('returns', 'Returns'), num('tax', 'Tax'),
      num('paid_out', 'Paid out'), num('cash_expected', 'Cash expected'), num('cash_counted', 'Cash counted'), num('difference', 'Over or short'), txt('note', 'Note'),
    ] },
    expenses: { name: 'Expenses', fields: [
      date('date', 'Date'), sel('category', 'Kind', EXPENSE_KIND), num('amount', 'Amount'), sel('paid_with', 'Paid with', PAID_WITH),
      link('supplier', 'Paid to', 'suppliers'), txt('note', 'Note'),
    ] },
  };

  /** The screens a shop's system opens with, in order. Lines are reached from their sale or purchase. */
  const MODULES = [
    { name: 'Overview', entity: 'sales', screen: 'dashboard' },
    { name: 'Checkout', entity: 'sales', screen: 'checkout' },
    { name: 'Sales', entity: 'sales', screen: 'list' },
    { name: 'Products', entity: 'products', screen: 'list' },
    { name: 'Customers', entity: 'customers', screen: 'split' },
    { name: 'Purchases', entity: 'purchases', screen: 'list' },
    { name: 'Suppliers', entity: 'suppliers', screen: 'split' },
    { name: 'Expenses', entity: 'expenses', screen: 'list' },
    { name: 'Stock moves', entity: 'stock_moves', screen: 'list' },
    { name: 'Reports', entity: 'sales', screen: 'shop_report' },
  ];

  /** A record id no other save can give, even two in one millisecond. */
  let made = 0;
  const newId = (table) => `${table}_${Date.now().toString(36)}${(++made).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

  const ROLES = Object.keys(TABLES);
  /** The tables stock is worked out from: a system with all of these keeps stock. */
  const CORE = ['products', 'customers', 'suppliers', 'sales', 'sale_lines', 'purchases', 'purchase_lines', 'stock_moves'];
  const round = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  const n = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
  const has = (v) => n(v) != null;
  const norm = (v) => String(v == null ? '' : v).trim().toLowerCase();
  const copy = (v) => JSON.parse(JSON.stringify(v));

  /** Whether a system keeps stock. */
  function on(spec) {
    return !!(spec && spec.store && spec.store.version && spec.entities && CORE.every((r) => spec.entities[r]));
  }

  /** Whether a description is a business that sells goods from stock. */
  function suits(spec) {
    return !!spec && (spec.commerce === true || /^(retail|wholesale)$/.test(String(spec.domain || '')));
  }

  /** Tables a shop's own ones replace: an order list, an inventory list, a stock list. */
  const REPLACED = /^(orders?|sales_orders?|inventory|inventories|stock|stock_items|vendors)$/;

  /**
   * Give a system the shop's tables. A table the system already has under a
   * role's id keeps its own extra fields after the shop's, and its records.
   * Tables the shop's replace are removed, and so are the made-up books
   * (`drop`, their ids): a shop's books come from its sales and purchases.
   * Screens: the shop's, then any of the system's own that still fit, up to
   * ten. `icon(name)` gives a screen its mark. Returns the spec, changed in place.
   */
  function fit(spec, { force = false, drop = [], icon = () => undefined } = {}) {
    if (!spec || !spec.entities) return spec;
    if (on(spec)) {
      // Already a shop, being finished again after a design change: the made-up books stay out,
      // and a table or screen a later version of the shop has is added.
      for (const id of drop) { if (ROLES.includes(id)) continue; delete spec.entities[id]; if (spec.mockData) delete spec.mockData[id]; }   // a shop's own Expenses share a name with the books'
      for (const role of ROLES) {
        const e = spec.entities[role];
        if (e) { for (const f of TABLES[role].fields) if (!(e.fields || []).some((x) => x && x.id === f.id)) (e.fields = e.fields || []).push(copy(f)); continue; }
        spec.entities[role] = { id: role, name: TABLES[role].name, fields: copy(TABLES[role].fields) };
        if (spec.mockData) spec.mockData[role] = [];
      }
      // The day closes are shown in Reports now, which needs the room.
      spec.modules = (spec.modules || []).filter((m) => m && spec.entities[m.entity] && m.entity !== 'day_closes');
      for (const [i, m] of MODULES.entries()) {
        if (spec.modules.length >= 10 || spec.modules.some((x) => x.screen === m.screen && x.entity === m.entity)) continue;
        spec.modules.splice(Math.min(i, spec.modules.length), 0, { id: `shop_${i + 1}`, name: m.name, entity: m.entity, screen: m.screen, icon: icon(m.name), color: null, kpis: null });
      }
      spec.financialModel = null;
      return spec;
    }
    if (!(force || suits(spec))) return spec;
    for (const id of Object.keys(spec.entities)) {
      if (!ROLES.includes(id) && (REPLACED.test(id) || drop.includes(id))) {
        delete spec.entities[id];
        if (spec.mockData) delete spec.mockData[id];
      }
    }
    spec.financialModel = null;
    for (const role of ROLES) {
      const shape = TABLES[role];
      // A table of the made-up books under the same id (their Expenses) is replaced whole, never merged.
      const was = drop.includes(role) ? null : spec.entities[role];
      if (drop.includes(role) && spec.mockData) spec.mockData[role] = [];
      const own = copy(shape.fields);
      const extra = was && Array.isArray(was.fields) ? was.fields.filter((f) => f && !own.some((o) => o.id === f.id)) : [];
      spec.entities[role] = { id: role, name: (was && was.name) || shape.name, fields: own.concat(extra) };
      if (spec.mockData && !Array.isArray(spec.mockData[role])) spec.mockData[role] = [];
    }
    const mine = MODULES.map((m, i) => ({ id: `shop_${i + 1}`, name: m.name, entity: m.entity, screen: m.screen, icon: icon(m.name), color: null, kpis: null }));
    const kept = (spec.modules || []).filter((m) => m && !ROLES.includes(m.entity) && spec.entities[m.entity]);
    spec.modules = mine.concat(kept).slice(0, 10).map((m) => ({ ...m }));
    spec.store = { version: VERSION, taxRate: 0, pricesIncludeTax: true, ...(spec.store || {}) };
    delete spec.commerce;
    if (spec.mockData) spec.mockData.sales = spec.mockData.sales || [];
    return spec;
  }

  /** The fields that are worked out, by table — never anyone's edit. Stock and cost follow from the moves. */
  function workedFields(spec) {
    const out = {};
    if (!on(spec)) return out;
    for (const role of ROLES) out[role] = TABLES[role].fields.filter((f) => f.worked).map((f) => f.id);
    out.products = out.products.concat(['stock', 'cost']);
    return out;
  }

  /** The record a link's value names: by its id, or by its name (or number) without regard to case. */
  function finder(rows, key) {
    const byId = new Map(), byName = new Map();
    for (const r of rows || []) {
      if (!r) continue;
      if (r.id != null) byId.set(String(r.id), r);
      const name = norm(r[key]);
      if (name && !byName.has(name)) byName.set(name, r);
    }
    return (v) => (v == null || v === '' ? null : byId.get(String(v)) || byName.get(norm(v)) || null);
  }

  /** What the lines and sales that point at a table's records name them by, and the word for one. */
  const NAMED_BY = { products: ['name', 'product'], customers: ['name', 'customer'], suppliers: ['name', 'supplier'], sales: ['number', 'sale'], purchases: ['number', 'purchase'] };

  /** Whether `settle` keeps the links to a table's records through a rename. */
  const follows = (spec, table) => on(spec) && Object.keys(NAMED_BY).includes(table);

  /**
   * Give each record a name of its own, and keep what was recorded pointing at
   * the record it meant. One that already had a name keeps it. What `was` kept
   * unchanged follows its record to a new name; what is new means what is
   * called that now. Changes `data`; says in `notes` what was named anew.
   */
  function tellApart(spec, was, data, notes) {
    for (const [role, [key, word]] of Object.entries(NAMED_BY)) {
      const kept = (Array.isArray(was[role]) ? was[role] : []).filter(Boolean);
      const old = new Map(kept.map((r) => [String(r.id), norm(r[key])]));
      const same = (r) => old.get(String(r.id)) === norm(r[key]);
      const taken = new Set();
      for (const r of data[role].filter(same).concat(data[role].filter((x) => !same(x)))) {
        const name = String(r[key] == null ? '' : r[key]).trim();
        if (!name) continue;
        const sku = role === 'products' ? String(r.sku == null ? '' : r.sku).trim() : '';
        let own = taken.has(norm(name)) && sku ? `${name} (${sku})` : name;
        for (let i = 2; taken.has(norm(own)); i++) own = `${name} (${i})`;
        taken.add(norm(own));
        if (own === name) continue;
        r[key] = own;
        notes.push(`There is already a ${word} called ${name}, so this one is now ${own}.`);
      }
      if (!data[role].some((r) => old.get(String(r.id)) && !same(r))) continue;
      const meant = finder(kept, key), now = new Map(data[role].map((r) => [String(r.id), r]));
      for (const [table, entity] of Object.entries(spec.entities)) {
        const links = (entity.fields || []).filter((f) => f.type === 'link' && f.entity === role);
        if (!links.length || !Array.isArray(was[table]) || !Array.isArray(data[table])) continue;
        const before = new Map(was[table].filter(Boolean).map((r) => [String(r.id), r]));
        for (const r of data[table]) for (const f of links) {
          const value = norm(r[f.id]), prev = before.get(String(r.id));
          if (!value || !prev || norm(prev[f.id]) !== value) continue;
          const one = meant(value);
          const it = one && norm(one[key]) === value ? now.get(String(one.id)) : null;
          if (it && norm(it[key]) && norm(it[key]) !== value) r[f.id] = it[key];
        }
      }
    }
  }

  /** The next free number for a table: S-000001, P-000001. */
  function nextNumber(rows, prefix) {
    let max = 0;
    for (const r of rows || []) {
      const m = String((r && r.number) || '').match(new RegExp(`^${prefix}-(\\d+)$`));
      if (m) max = Math.max(max, Number(m[1]));
    }
    return () => `${prefix}-${String(++max).padStart(6, '0')}`;
  }

  /**
   * Work out everything that follows from what was recorded. `before` is the
   * records as last kept (null for a new system), `after` the records being
   * saved. Returns { data, notes, moves }: the records with every worked value
   * filled in, sentences worth saying (a product sold below nothing), and each
   * product's moves in order, for its stock card.
   */
  function settle(spec, before, after, { today = '' } = {}) {
    const data = copy(after || {});
    if (!on(spec)) return { data, notes: [], moves: {} };
    for (const role of ROLES) if (!Array.isArray(data[role])) data[role] = [];
    const shopRate = Math.max(0, Number(spec.store.taxRate) || 0);
    const shopInclusive = spec.store.pricesIncludeTax !== false;
    const notes = [];
    const was = before && typeof before === 'object' ? before : {};

    // A sale, purchase or stock move with no date happened today.
    for (const role of ['sales', 'purchases', 'stock_moves', 'expenses']) for (const r of data[role]) if (!String(r.date || '').trim() && today) r.date = today;

    // Numbers for sales and purchases that have none, oldest first, so they read in order.
    for (const [role, prefix] of [['sales', 'S'], ['purchases', 'P']]) {
      const next = nextNumber(data[role], prefix);
      for (const r of data[role].slice().reverse()) if (!String(r.number || '').trim()) r.number = next();
    }

    tellApart(spec, was, data, notes);

    const product = finder(data.products, 'name');
    const sale = finder(data.sales, 'number');
    const purchase = finder(data.purchases, 'number');

    // A product typed with a new stock figure or cost: kept as a move for the difference.
    const counted = countsFrom(spec, was, data, product, today);
    if (counted.length) data.stock_moves = counted.concat(data.stock_moves);

    // Lines: their price from the product when none is given, and their totals.
    for (const line of data.sale_lines) {
      const p = product(line.product);
      if (!has(line.price) && p && has(p.price)) line.price = n(p.price);
      line.line_total = round((n(line.qty) || 0) * (n(line.price) || 0) - (n(line.discount) || 0));
    }
    for (const line of data.purchase_lines) line.line_total = round((n(line.qty) || 0) * (n(line.unit_cost) || 0));

    // Every movement of stock, in date order; ties keep the order they were made (records are kept newest first).
    const events = [];
    const order = (rows) => new Map(rows.map((r, i) => [r, rows.length - i]));
    const saleOrder = order(data.sales), purchaseOrder = order(data.purchases), moveOrder = order(data.stock_moves);
    for (const line of data.sale_lines) {
      const s = sale(line.sale), p = product(line.product);
      if (!s || !p || s.status === 'Void') continue;
      const q = n(line.qty) || 0;
      if (!q) continue;
      events.push({ date: s.date || '', at: saleOrder.get(s) || 0, p, qty: s.status === 'Return' ? q : -q, line, kind: s.status === 'Return' ? 'return' : 'sale', ref: s.number });
    }
    for (const line of data.purchase_lines) {
      const pu = purchase(line.purchase), p = product(line.product);
      if (!pu || !p || pu.status !== 'Received') continue;
      const q = n(line.qty) || 0;
      if (!q) continue;
      events.push({ date: pu.date || '', at: purchaseOrder.get(pu) || 0, p, qty: q, cost: n(line.unit_cost), kind: 'purchase', ref: pu.number });
    }
    for (const m of data.stock_moves) {
      const p = product(m.product);
      if (!p) continue;
      events.push({ date: m.date || '', at: moveOrder.get(m) || 0, p, qty: n(m.change) || 0, cost: n(m.unit_cost), kind: 'move', ref: m.reason || 'Move' });
    }
    const rank = { move: 0, purchase: 1, return: 2, sale: 3 };
    events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : rank[a.kind] - rank[b.kind] || a.at - b.at));

    // Replay: stock on hand and a moving average cost per product.
    const state = new Map(data.products.map((p) => [p, { qty: 0, cost: null, moves: [] }]));
    const below = new Set();
    for (const e of events) {
      const s = state.get(e.p);
      if (!s) continue;
      if (e.qty > 0 && e.cost != null) {
        s.cost = s.qty > 0 && s.cost != null ? (s.qty * s.cost + e.qty * e.cost) / (s.qty + e.qty) : e.cost;
      } else if (e.qty === 0 && e.cost != null) {
        s.cost = e.cost;   // a cost set by hand
      }
      if (e.kind === 'sale' || e.kind === 'return') e.line.cost = s.cost == null ? '' : round(s.cost);
      s.qty += e.qty;
      if (s.qty < 0) below.add(e.p);
      s.moves.push({ date: e.date, kind: e.kind, ref: e.ref, qty: e.qty, after: s.qty });
    }
    const moves = {};
    for (const p of data.products) {
      const s = state.get(p);
      p.stock = s.qty;
      if (s.cost != null) p.cost = round(s.cost);
      p.stock_value = round(s.qty * (n(p.cost) || 0));
      moves[p.id] = s.moves;
    }
    const wasStock = new Map(((was && was.products) || []).filter((p) => p && p.id != null).map((p) => [String(p.id), n(p.stock)]));
    for (const p of below) if (p.stock < 0 && !((wasStock.get(String(p.id)) ?? 0) < 0)) notes.push(`${p.name || 'A product'} went below nothing in stock (${p.stock} now): sold before it was received or counted.`);

    // Sales: what their lines come to, the tax in it, and what is still due.
    const linesOf = (rows, key, finderFn) => {
      const map = new Map();
      for (const line of rows) { const h = finderFn(line[key]); if (h) { if (!map.has(h)) map.set(h, []); map.get(h).push(line); } }
      return map;
    };
    const saleLines = linesOf(data.sale_lines, 'sale', sale);
    for (const s of data.sales) {
      const lines = saleLines.get(s) || [];
      const sign = s.status === 'Return' ? -1 : 1;
      // A sale keeps the tax it was made under: changing the shop's rate later changes later sales only.
      if (!has(s.tax_rate)) { s.tax_rate = round(shopRate * 100); s.tax_included = shopInclusive ? 'Yes' : 'No'; }
      const rate = Math.max(0, n(s.tax_rate) || 0) / 100, inclusive = s.tax_included !== 'No';
      if (lines.length) {
        s.items = lines.reduce((t, l) => t + (n(l.qty) || 0), 0);
        s.subtotal = round(lines.reduce((t, l) => t + (n(l.line_total) || 0), 0));
        const net = round(s.subtotal - (n(s.discount) || 0));
        s.tax = round(rate ? (inclusive ? net * rate / (1 + rate) : net * rate) : 0);
        s.total = round(sign * (inclusive ? net : net + s.tax));
        s.tax = round(sign * s.tax);
      } else {
        // No lines: the total typed is what was charged, tax included.
        const t = n(s.total);
        s.tax = t == null ? '' : round(t * rate / (1 + rate));
      }
      if (!has(s.paid) && has(s.total) && s.payment !== 'On account') s.paid = n(s.total);
      s.balance = s.status === 'Void' || !has(s.total) ? 0 : round(n(s.total) - (n(s.paid) || 0));
    }

    // Purchases: what their lines come to, and what is still owed.
    const purchaseLines = linesOf(data.purchase_lines, 'purchase', purchase);
    for (const pu of data.purchases) {
      const lines = purchaseLines.get(pu) || [];
      if (lines.length) pu.total = round(lines.reduce((t, l) => t + (n(l.line_total) || 0), 0));
      pu.balance = pu.status === 'Received' && has(pu.total) ? round(n(pu.total) - (n(pu.paid) || 0)) : 0;
    }

    // What each customer owes and each supplier is owed.
    const customer = finder(data.customers, 'name'), supplier = finder(data.suppliers, 'name');
    for (const c of data.customers) c.balance = 0;
    for (const s of data.suppliers) s.balance = 0;
    for (const s of data.sales) { const c = customer(s.customer); if (c && s.status !== 'Void') c.balance = round(c.balance + (n(s.balance) || 0)); }
    for (const pu of data.purchases) { const s = supplier(pu.supplier); if (s) s.balance = round(s.balance + (n(pu.balance) || 0)); }

    return { data, notes, moves };
  }

  /**
   * Stock figures and costs typed on a product since the last save, as moves
   * for the difference. A new product's figure is its opening stock.
   */
  function countsFrom(spec, was, data, product, today) {
    const out = [];
    const old = new Map(((was && was.products) || []).filter((p) => p && p.id != null).map((p) => [String(p.id), p]));
    for (const p of data.products) {
      const prev = old.get(String(p.id));
      const stock = n(p.stock), cost = n(p.cost);
      const id = () => newId('stock_moves');
      if (!prev) {
        if (stock) out.push({ id: id(), date: today, product: p.name || p.id, change: stock, reason: 'Opening', unit_cost: cost == null ? '' : cost, note: '' });
        else if (cost != null) out.push({ id: id(), date: today, product: p.name || p.id, change: 0, reason: 'Cost set', unit_cost: cost, note: '' });
        continue;
      }
      const prevStock = n(prev.stock) || 0, prevCost = n(prev.cost);
      // A cost typed is set as typed — never averaged into a count, or lost with one going down.
      // Moves are kept newest first, and on one day a cost set comes before the count beside it.
      if (stock != null && stock !== prevStock) {
        out.push({ id: id(), date: today, product: p.name || p.id, change: round(stock - prevStock), reason: 'Count', unit_cost: '', note: 'Stock figure typed on the product' });
      }
      if (cost != null && cost !== prevCost) {
        out.push({ id: id(), date: today, product: p.name || p.id, change: 0, reason: 'Cost set', unit_cost: cost, note: 'Cost typed on the product' });
      }
    }
    return out;
  }

  /**
   * One day at the till: how many sales, what they took, what went back, the
   * tax in it, and the cash that should be in the drawer — cash sales, less
   * cash refunds, less expenses paid in cash. Amounts are what was paid at
   * the time.
   */
  function dayClose(spec, data, day) {
    const out = { day, sales: 0, takings: 0, returns: 0, voids: 0, tax: 0, byPayment: {}, paidOut: 0, cashExpected: 0 };
    if (!on(spec)) return out;
    for (const s of (data && data.sales) || []) {
      if (String(s.date || '').slice(0, 10) !== day) continue;
      if (s.status === 'Void') { out.voids++; continue; }
      const total = n(s.total) || 0, paid = has(s.paid) ? n(s.paid) : 0, way = PAYMENT.includes(s.payment) ? s.payment : 'Cash';
      if (s.status === 'Return') out.returns = round(out.returns + total); else { out.sales++; out.takings = round(out.takings + total); }
      out.tax = round(out.tax + (n(s.tax) || 0));
      out.byPayment[way] = round((out.byPayment[way] || 0) + paid);
      if (way === 'Cash') out.cashExpected = round(out.cashExpected + paid);
    }
    // Expenses paid in cash that day came out of the drawer.
    for (const x of (data && data.expenses) || []) {
      if (String(x.date || '').slice(0, 10) !== day || (x.paid_with || 'Cash') !== 'Cash') continue;
      out.paidOut = round(out.paidOut + (n(x.amount) || 0));
    }
    out.cashExpected = round(out.cashExpected - out.paidOut);
    return out;
  }

  /**
   * What a sale would come to before it is saved: its lines priced, discounted
   * and taxed by the same arithmetic as a saved one. `cart` is
   * [{ product, qty, price, discount }] naming products by id; `sale` carries
   * its discount and status.
   */
  function quote(spec, products, cart, sale = {}) {
    const picked = (products || []).filter((p) => (cart || []).some((c) => String(c.product) === String(p.id)));
    const data = {
      products: copy(picked),
      sales: [{ id: 'quote', number: 'quote', status: sale.status || 'Completed', discount: sale.discount === '' ? '' : n(sale.discount), payment: sale.payment || 'Cash' }],
      sale_lines: (cart || []).map((c, i) => ({ id: `q${i}`, sale: 'quote', product: String(c.product), qty: n(c.qty) || 0, price: has(c.price) ? n(c.price) : '', discount: n(c.discount) || '' })),
    };
    const r = settle(spec, { products: copy(picked) }, data, {});
    return { sale: r.data.sales[0], lines: r.data.sale_lines };
  }

  /** The tax settings in words, for a person to read. */
  function taxWords(spec) {
    if (!on(spec)) return '';
    const r = Number(spec.store.taxRate) || 0;
    if (!r) return 'No tax is added to sales.';
    return `Tax at ${round(r * 100)}%, ${spec.store.pricesIncludeTax !== false ? 'included in the prices' : 'added on top of the prices'}.`;
  }

  window.HCSystemsCommerce = { newId, VERSION, TABLES, MODULES, ROLES, CORE, dayClose, quote, SALE_STATUS, PURCHASE_STATUS, PAYMENT, MOVE_REASON, on, follows, suits, fit, workedFields, settle, nextNumber, taxWords };
})();
