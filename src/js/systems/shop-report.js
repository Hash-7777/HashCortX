// ==============================================================
// What a shop made, what it owes and what to reorder
//
// The question a shop owner asks at the end of the day, the week and the
// month is not "how many rows are in Sales". It is: what did I sell, what did
// it cost me, what went out in rent and salaries, and what is left — and
// what is about to run out. The generated books could not answer that: they
// billed totals, knew no costs and no expenses, and were marked estimates.
//
// Everything here is worked out from the shop's own records for a period —
// today, the last seven days, this month, last month, this year:
//
//   · net sales: completed sales, less returns, less the tax in them, which
//     belongs to the tax office, not the shop;
//   · the cost of what was sold: each sold line's quantity at the average
//     cost it was sold at (js/systems/commerce.js), returns taken back off;
//   · gross profit and its margin; expenses by kind; net profit;
//   · best sellers by quantity, and what they sold for;
//   · products at or below their reorder level, with what sold of each in
//     the last thirty days;
//   · what customers owe, what suppliers are owed, stock at cost, the tax
//     collected; takings by day (by month over a year); recent day closes.
//
// Where a figure cannot be complete it says so rather than guessing: a sold
// line with no cost makes the profit look higher than it is, and a sale with
// no lines has no known cost, and both are named.
//
// The shop's tax rate is set here, and only changes sales made after it:
// each sale keeps the rate it was made under.
//
// Published as window.HCSystemsShopReport. Checked by
// scripts/checks/systems-shop-report.mjs.
// ==============================================================

(function () {
  'use strict';

  const PERIODS = [['today', 'Today'], ['week', 'Last 7 days'], ['month', 'This month'], ['last_month', 'Last month'], ['year', 'This year']];

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
  const round = (v) => Math.round((Number(v) + Number.EPSILON) * 100) / 100;
  const norm = (v) => String(v == null ? '' : v).trim().toLowerCase();
  const K = () => window.HCSystemsCommerce;

  const pad = (n) => String(n).padStart(2, '0');
  const dayOf = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  const parse = (iso) => { const [y, m, d] = String(iso).split('-').map(Number); return new Date(Date.UTC(y, (m || 1) - 1, d || 1)); };
  const addDays = (iso, n) => { const d = parse(iso); d.setUTCDate(d.getUTCDate() + n); return dayOf(d); };

  /** A period's first and last day, from today. */
  function periodOf(kind, today) {
    const [y, m] = String(today).split('-').map(Number);
    const label = (PERIODS.find(([k]) => k === kind) || PERIODS[2])[1];
    if (kind === 'today') return { kind, from: today, to: today, label };
    if (kind === 'week') return { kind, from: addDays(today, -6), to: today, label };
    if (kind === 'last_month') {
      const first = dayOf(new Date(Date.UTC(y, m - 2, 1)));
      return { kind, from: first, to: dayOf(new Date(Date.UTC(y, m - 1, 0))), label };
    }
    if (kind === 'year') return { kind, from: `${y}-01-01`, to: today, label };
    return { kind: 'month', from: `${y}-${pad(m)}-01`, to: today, label: 'This month' };
  }

  /** Every figure for a period. Pure. */
  function figures(spec, data, period, today) {
    const d = data || {};
    const inside = (iso) => { const x = String(iso || '').slice(0, 10); return x >= period.from && x <= period.to; };
    const byKey = (rows, key) => { const m = new Map(); for (const r of rows || []) { if (!r) continue; if (r.id != null) m.set(`#${r.id}`, r); if (r[key] != null && !m.has(norm(r[key]))) m.set(norm(r[key]), r); } return (v) => m.get(`#${v}`) || m.get(norm(v)) || null; };
    const sale = byKey(d.sales, 'number');
    const out = { period, sales: 0, returns: 0, gross: 0, returned: 0, tax: 0, netSales: 0, cogs: 0, grossProfit: 0, margin: null,
      expenses: 0, byKind: [], netProfit: 0, best: [], reorder: [], customersOwe: 0, suppliersOwed: 0, stockValue: 0, byDay: [], closes: [], notes: [] };

    const counted = new Set();
    for (const s of d.sales || []) {
      if (!inside(s.date) || s.status === 'Void') continue;
      counted.add(s);
      const total = num(s.total) || 0;
      if (s.status === 'Return') { out.returns++; out.returned = round(out.returned + total); } else { out.sales++; out.gross = round(out.gross + total); }
      out.tax = round(out.tax + (num(s.tax) || 0));
    }
    out.netSales = round(out.gross + out.returned - out.tax);

    const best = new Map();
    let missingCost = 0;
    const withLines = new Set();
    for (const l of d.sale_lines || []) {
      const s = sale(l.sale);
      if (!s || !counted.has(s)) continue;
      withLines.add(s);
      const q = num(l.qty) || 0, sign = s.status === 'Return' ? -1 : 1;
      if (!q) continue;
      if (num(l.cost) == null) missingCost++;
      else out.cogs = round(out.cogs + sign * q * num(l.cost));
      const key = norm(l.product);
      const b = best.get(key) || { product: String(l.product || ''), qty: 0, soldFor: 0 };
      b.qty += sign * q; b.soldFor = round(b.soldFor + sign * (num(l.line_total) || 0));
      best.set(key, b);
    }
    out.grossProfit = round(out.netSales - out.cogs);
    out.margin = out.netSales ? Math.round((out.grossProfit / out.netSales) * 1000) / 10 : null;
    out.best = [...best.values()].filter((b) => b.qty > 0).sort((a, b) => b.qty - a.qty || b.soldFor - a.soldFor).slice(0, 8);

    const kinds = new Map();
    for (const x of d.expenses || []) {
      if (!inside(x.date)) continue;
      const a = num(x.amount) || 0;
      out.expenses = round(out.expenses + a);
      const k = x.category || 'Other';
      kinds.set(k, round((kinds.get(k) || 0) + a));
    }
    out.byKind = [...kinds.entries()].map(([kind, amount]) => ({ kind, amount })).sort((a, b) => b.amount - a.amount);
    out.netProfit = round(out.grossProfit - out.expenses);

    // What sold of each product in the thirty days to today, for the reorder list.
    const from30 = addDays(today, -29);
    const sold30 = new Map();
    for (const l of d.sale_lines || []) {
      const s = sale(l.sale);
      const day = s && String(s.date || '').slice(0, 10);
      if (!s || s.status === 'Void' || !(day >= from30 && day <= today)) continue;
      const key = norm(l.product);
      sold30.set(key, (sold30.get(key) || 0) + (s.status === 'Return' ? -1 : 1) * (num(l.qty) || 0));
    }
    out.reorder = (d.products || [])
      .filter((p) => p && p.status !== 'Discontinued' && num(p.reorder_at) != null && (num(p.stock) || 0) <= num(p.reorder_at))
      .map((p) => ({ product: p.name, stock: num(p.stock) || 0, reorderAt: num(p.reorder_at), sold30: Math.max(0, sold30.get(norm(p.name)) || 0) }))
      .sort((a, b) => (a.stock - a.reorderAt) - (b.stock - b.reorderAt) || b.sold30 - a.sold30);

    for (const c of d.customers || []) out.customersOwe = round(out.customersOwe + Math.max(0, num(c.balance) || 0));
    for (const s of d.suppliers || []) out.suppliersOwed = round(out.suppliersOwed + Math.max(0, num(s.balance) || 0));
    for (const p of d.products || []) out.stockValue = round(out.stockValue + Math.max(0, num(p.stock_value) || 0));

    // Takings by day, or by month over a long period.
    const days = Math.round((parse(period.to) - parse(period.from)) / 86400000) + 1;
    const monthly = days > 62;
    const buckets = new Map();
    if (monthly) { for (let x = period.from; x <= period.to; x = addDays(`${x.slice(0, 7)}-01`, 32).slice(0, 7) + '-01') buckets.set(x.slice(0, 7), 0); }
    else { for (let x = period.from; x <= period.to; x = addDays(x, 1)) buckets.set(x, 0); }
    for (const s of counted) {
      const key = monthly ? String(s.date).slice(0, 7) : String(s.date).slice(0, 10);
      if (buckets.has(key)) buckets.set(key, round(buckets.get(key) + (num(s.total) || 0)));
    }
    out.byDay = [...buckets.entries()].map(([when, takings]) => ({ when, takings }));
    out.monthly = monthly;

    out.closes = (d.day_closes || []).slice().sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 5);

    const noLines = [...counted].filter((s) => !withLines.has(s)).length;
    if (missingCost) out.notes.push(`${missingCost} sold line${missingCost === 1 ? ' has' : 's have'} no cost, so the profit shown is higher than it really is. Give those products a cost.`);
    if (noLines) out.notes.push(`${noLines} sale${noLines === 1 ? ' has' : 's have'} no lines, so what ${noLines === 1 ? 'it' : 'they'} cost is not known and is not taken off the profit.`);
    return out;
  }

  const states = new Map();
  const stateOf = (id) => { if (!states.has(id)) states.set(id, { period: 'month', taxOpen: false, note: '' }); return states.get(id); };

  function tile(label, value, sub) {
    return `<div class="sys-rp-tile"><div class="sys-rp-muted">${esc(label)}</div><div class="sys-rp-big">${esc(value)}</div><div class="sys-rp-muted">${esc(sub)}</div></div>`;
  }

  function barsHtml(f, money) {
    const max = Math.max(0, ...f.byDay.map((b) => b.takings));
    if (!max) return '<div class="sys-rp-muted">No takings in this period yet.</div>';
    const top = f.byDay.reduce((a, b) => (b.takings > a.takings ? b : a));
    const bars = f.byDay.map((b) => {
      const h = b.takings > 0 ? Math.max(2, Math.round((b.takings / max) * 100)) : 0;
      return `<div class="sys-rp-bar" title="${esc(b.when)}: ${esc(money(b.takings))}"><span style="height:${h}%"></span></div>`;
    }).join('');
    return `<div class="sys-rp-bars" role="img" aria-label="Takings by ${f.monthly ? 'month' : 'day'}; the highest was ${esc(money(top.takings))} on ${esc(top.when)}">${bars}</div>
      <div class="sys-rp-axis"><span>${esc(f.byDay[0].when)}</span><span>Highest ${esc(money(top.takings))}, ${esc(top.when)}</span><span>${esc(f.byDay[f.byDay.length - 1].when)}</span></div>`;
  }

  /** The whole screen. ctx: money(value), today(). */
  function html(spec, data, ctx) {
    if (!K() || !K().on(spec)) return '<div class="sys-co-empty">Reports are for a shop that keeps stock.</div>';
    const state = stateOf(spec.id);
    const today = ctx.today();
    const f = figures(spec, data, periodOf(state.period, today), today);
    const money = ctx.money;
    const rate = Math.round((Number(spec.store.taxRate) || 0) * 10000) / 100;
    const taxLabel = rate ? `Tax: ${rate}%, ${spec.store.pricesIncludeTax !== false ? 'in prices' : 'on top'}` : 'Tax: none';
    const periods = PERIODS.map(([k, label]) => `<button type="button" class="sys-co-tab${state.period === k ? ' on' : ''}" data-rp-period="${k}" aria-pressed="${state.period === k}">${esc(label)}</button>`).join('');
    const taxForm = state.taxOpen ? `<div class="sys-rp-card sys-rp-tax">
        <label class="sys-co-field"><span>Tax rate (%)</span><input class="sys-co-input" type="number" step="any" min="0" max="100" data-rp-rate value="${esc(rate)}"></label>
        <label class="sys-co-check"><input type="checkbox" data-rp-included${spec.store.pricesIncludeTax !== false ? ' checked' : ''}> Prices already include the tax</label>
        <button type="button" class="sys-action-btn primary" data-rp-tax-save>Save</button>
        <div class="sys-rp-muted">Applies to sales made from now on. A sale already made keeps the tax it was made under.</div>
      </div>` : '';
    const kinds = f.byKind.slice(0, 3).map((k) => k.kind).join(', ');
    const list = (rows, head, empty) => (rows.length ? `<table class="sys-co-table"><thead><tr>${head}</tr></thead><tbody>${rows.join('')}</tbody></table>` : `<div class="sys-co-empty">${esc(empty)}</div>`);
    const best = list(f.best.map((b) => `<tr><td>${esc(b.product)}</td><td class="sys-co-r">${esc(b.qty)}</td><td class="sys-co-r">${esc(money(b.soldFor))}</td></tr>`),
      '<th>Product</th><th class="sys-co-r">Sold</th><th class="sys-co-r">Sold for</th>', 'Nothing sold in this period yet.');
    const reorder = list(f.reorder.map((r) => `<tr><td>${esc(r.product)}</td><td class="sys-co-r sys-rp-low">${esc(r.stock)}</td><td class="sys-co-r">${esc(r.reorderAt)}</td><td class="sys-co-r">${esc(r.sold30)}</td></tr>`),
      '<th>Product</th><th class="sys-co-r">In stock</th><th class="sys-co-r">Reorder at</th><th class="sys-co-r">Sold, 30 days</th>', 'Nothing is at or below its reorder level. Give products a "Reorder at" figure to be told here.');
    const closes = f.closes.length ? `<div class="sys-rp-card"><div class="sys-rp-title">Recent day closes</div>${list(f.closes.map((c) => `<tr><td>${esc(c.date)}</td><td class="sys-co-r">${esc(c.sales)}</td><td class="sys-co-r">${esc(money(c.takings))}</td><td class="sys-co-r">${esc(money(c.cash_expected))}</td><td class="sys-co-r">${c.cash_counted === '' ? '—' : esc(money(c.cash_counted))}</td><td class="sys-co-r">${c.difference === '' ? '—' : esc(money(c.difference))}</td></tr>`),
      '<th>Day</th><th class="sys-co-r">Sales</th><th class="sys-co-r">Takings</th><th class="sys-co-r">Cash expected</th><th class="sys-co-r">Counted</th><th class="sys-co-r">Over or short</th>', '')}</div>` : '';
    return `<div class="sys-rp" data-rp-root="${esc(spec.id)}">
      <div class="sys-co-head sys-rp-head">${periods}<span class="sys-rp-range">${esc(f.period.from === f.period.to ? f.period.from : `${f.period.from} to ${f.period.to}`)}</span><button type="button" class="sys-co-tab" data-rp-tax-toggle aria-expanded="${state.taxOpen}">${esc(taxLabel)}</button></div>
      ${taxForm}
      ${state.note ? `<div class="sys-co-note" role="status">${esc(state.note)}</div>` : ''}
      ${f.notes.map((n) => `<div class="sys-co-note sys-co-note--warn" role="status">${esc(n)}</div>`).join('')}
      <div class="sys-rp-tiles">
        ${tile('Net sales, tax out', money(f.netSales), `${f.sales} sale${f.sales === 1 ? '' : 's'} · ${f.returns} return${f.returns === 1 ? '' : 's'}`)}
        ${tile('Gross profit', money(f.grossProfit), f.margin == null ? 'No sales yet' : `${f.margin}% margin`)}
        ${tile('Expenses', money(f.expenses), kinds || 'None recorded')}
        ${tile('Net profit', money(f.netProfit), 'after expenses')}
      </div>
      <div class="sys-rp-grid">
        <div class="sys-rp-card"><div class="sys-rp-title">Best sellers</div>${best}</div>
        <div class="sys-rp-card"><div class="sys-rp-title">To reorder</div>${reorder}</div>
        <div class="sys-rp-card sys-rp-pad"><div class="sys-rp-title">Money and stock now</div>
          <div class="sys-co-row"><span>Customers owe you</span><span>${esc(money(f.customersOwe))}</span></div>
          <div class="sys-co-row"><span>You owe suppliers</span><span>${esc(money(f.suppliersOwed))}</span></div>
          <div class="sys-co-row"><span>Stock value at cost</span><span>${esc(money(f.stockValue))}</span></div>
          <div class="sys-co-row"><span>Tax collected, ${esc(f.period.label.toLowerCase())}</span><span>${esc(money(f.tax))}</span></div>
          <div class="sys-co-row"><span>Cost of what was sold</span><span>${esc(money(f.cogs))}</span></div></div>
        <div class="sys-rp-card sys-rp-pad"><div class="sys-rp-title">Takings by ${f.monthly ? 'month' : 'day'}</div>${barsHtml(f, money)}</div>
      </div>
      ${closes}
    </div>`;
  }

  /** Make the screen work inside `host`. ctx: spec(), redraw(), saveSpec(spec). */
  function wire(host, ctx) {
    if (!host || host.dataset.rpWired) return;
    host.dataset.rpWired = '1';
    host.addEventListener('click', (e) => {
      const root = host.querySelector('[data-rp-root]');
      const spec = root && ctx.spec();
      if (!spec || String(spec.id) !== root.dataset.rpRoot) return;
      const t = e.target.closest ? e.target.closest('[data-rp-period],[data-rp-tax-toggle],[data-rp-tax-save]') : null;
      if (!t) return;
      const state = stateOf(spec.id);
      if (t.dataset.rpPeriod) { state.period = t.dataset.rpPeriod; state.note = ''; ctx.redraw(); return; }
      if (t.dataset.rpTaxToggle !== undefined) { state.taxOpen = !state.taxOpen; state.note = ''; ctx.redraw(); return; }
      const rate = num(root.querySelector('[data-rp-rate]') && root.querySelector('[data-rp-rate]').value);
      if (rate == null || rate < 0 || rate > 100) { state.note = 'A tax rate is a number from 0 to 100.'; ctx.redraw(); return; }
      spec.store.taxRate = round(rate) / 100;
      spec.store.pricesIncludeTax = !!(root.querySelector('[data-rp-included]') || {}).checked;
      state.taxOpen = false;
      state.note = `Saved. ${K().taxWords(spec)} Sales already made keep their own.`;
      ctx.saveSpec(spec);
    });
  }

  window.HCSystemsShopReport = { PERIODS, periodOf, figures, html, wire };
})();
