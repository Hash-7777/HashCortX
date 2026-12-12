// ==============================================================
// The till: selling from a shop's ERP, and closing the day
//
// A sale used to be typed into a form, one field at a time, with no lines and
// no stock taken out. A shop needs a till: find the product — by typing its
// name, or with a barcode scanner, which types the code and presses Enter —
// see the cart and what it comes to, take the money, give the change, print
// the receipt, and at the end of the day count the drawer against what the
// sales say should be in it.
//
// The screen is the search box with the matches under it, the cart in the
// middle, and the total and payment on the right. What a cart comes to is
// worked out by js/systems/commerce.js, the same arithmetic a saved sale
// goes through, so the till and the books can never disagree. Completing a
// sale saves it and its lines through the ERP's one save path, which takes
// the stock out, numbers it, records it in Changes and in the day's backup;
// then the receipt is printed (js/systems/receipt.js).
//
// A sale on account needs a customer, so the debt has someone to belong to.
// A return is the same screen with its lines going back on the shelf and the
// money going back to the customer.
//
// The cart is kept in memory for each system while the app is open, so
// looking at another screen in the middle of a sale does not lose it.
//
// Published as window.HCSystemsCheckout. Checked by
// scripts/checks/systems-checkout.mjs.
// ==============================================================

(function () {
  'use strict';

  /** The most matches shown under the search box. */
  const MATCHES = 8;

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
  const norm = (v) => String(v == null ? '' : v).trim().toLowerCase();
  const K = () => window.HCSystemsCommerce;

  const states = new Map();
  function stateOf(id) {
    if (!states.has(id)) states.set(id, { cart: [], query: '', customer: '', payment: 'Cash', given: '', discount: '', isReturn: false, print: true, view: 'sell', counted: '', closeNote: '', note: '', noteKind: '' });
    return states.get(id);
  }

  /** Products that match what was typed or scanned: an exact barcode or SKU first, then names. */
  function matches(products, query) {
    const q = norm(query);
    if (!q) return [];
    const live = (products || []).filter((p) => p && p.status !== 'Discontinued');
    const exact = live.filter((p) => norm(p.barcode) === q || norm(p.sku) === q);
    const starts = live.filter((p) => !exact.includes(p) && norm(p.name).startsWith(q));
    const has = live.filter((p) => !exact.includes(p) && !starts.includes(p) && (norm(p.name).includes(q) || norm(p.sku).includes(q) || norm(p.barcode).includes(q) || norm(p.category).includes(q)));
    return exact.concat(starts, has).slice(0, MATCHES);
  }

  /** The product a scan or an Enter adds: one with that exact code, or the first match. */
  function pick(products, query) {
    const found = matches(products, query);
    return found[0] || null;
  }

  function add(state, product) {
    if (!product) return;
    const line = state.cart.find((l) => String(l.product) === String(product.id));
    if (line) line.qty += 1; else state.cart.push({ product: String(product.id), qty: 1, price: num(product.price) == null ? '' : num(product.price), discount: '' });
  }

  function quoteOf(spec, products, state) {
    return K().quote(spec, products, state.cart, { discount: state.discount, status: state.isReturn ? 'Return' : 'Completed', payment: state.payment });
  }

  // ── Drawing ────────────────────────────────────────────────────

  function resultsHtml(products, state, money) {
    const found = matches(products, state.query);
    if (!state.query.trim()) return '';
    if (!found.length) return `<div class="sys-co-empty">Nothing matches "${esc(state.query)}".</div>`;
    return `<div class="sys-co-results" role="listbox" aria-label="Matching products">${found.map((p) => {
      const inCart = state.cart.filter((l) => String(l.product) === String(p.id)).reduce((t, l) => t + l.qty, 0);
      const left = (num(p.stock) || 0) - (state.isReturn ? -inCart : inCart);
      const stock = left <= 0 ? `<span class="sys-co-out">${left < 0 ? `${left} in stock` : 'Out of stock'}</span>` : `<span class="sys-co-muted">${left} in stock</span>`;
      return `<button type="button" class="sys-co-match" role="option" data-co-add="${esc(p.id)}"><span class="sys-co-name">${esc(p.name)}</span>${p.sku ? `<span class="sys-co-muted">SKU ${esc(p.sku)}</span>` : ''}${stock}<span class="sys-co-price">${esc(money(p.price))}</span></button>`;
    }).join('')}</div>`;
  }

  function cartHtml(spec, products, state, money) {
    if (!state.cart.length) return `<div class="sys-co-empty sys-co-cart-empty">Scan a barcode or type a product's name, then press Enter.</div>`;
    const q = quoteOf(spec, products, state);
    const byId = new Map((products || []).map((p) => [String(p.id), p]));
    const rows = state.cart.map((l, i) => {
      const p = byId.get(String(l.product)) || {};
      const line = q.lines[i] || {};
      return `<tr>
        <td><div class="sys-co-name">${esc(p.name || 'Product')}</div>${p.sku ? `<div class="sys-co-muted">SKU ${esc(p.sku)}</div>` : ''}</td>
        <td><span class="sys-co-qty"><button type="button" data-co-dec="${i}" aria-label="One fewer ${esc(p.name)}">−</button><b>${esc(l.qty)}</b><button type="button" data-co-inc="${i}" aria-label="One more ${esc(p.name)}">+</button></span></td>
        <td class="sys-co-r"><input class="sys-co-input sys-co-price-input" type="number" step="any" min="0" value="${esc(l.price)}" data-co-price="${i}" aria-label="Price of ${esc(p.name)}"></td>
        <td class="sys-co-r" data-co-line="${i}">${esc(money(line.line_total))}</td>
        <td class="sys-co-r"><button type="button" class="sys-co-x" data-co-del="${i}" aria-label="Take ${esc(p.name)} off the sale">×</button></td>
      </tr>`;
    }).join('');
    return `<table class="sys-co-table"><thead><tr><th>Item</th><th>Qty</th><th class="sys-co-r">Price</th><th class="sys-co-r">Line</th><th></th></tr></thead><tbody>${rows}</tbody></table>`;
  }

  function sideHtml(spec, data, state, money) {
    const q = state.cart.length ? quoteOf(spec, data.products, state) : null;
    const s = q ? q.sale : {};
    const customers = (data.customers || []).map((c) => c.name).filter(Boolean);
    const given = num(state.given), total = num(s.total) || 0;
    const change = state.payment === 'Cash' && given != null && !state.isReturn ? Math.max(0, given - total) : null;
    const ways = K().PAYMENT.map((w) => `<button type="button" class="sys-co-pay${state.payment === w ? ' on' : ''}" data-co-pay="${esc(w)}" aria-pressed="${state.payment === w}">${esc(w)}</button>`).join('');
    const taxRow = num(s.tax) ? `<div class="sys-co-row"><span>${esc(K().taxWords(spec).replace(/\.$/, ''))}</span><span>${esc(money(s.tax))}</span></div>` : '';
    return `
      <div class="sys-co-row"><span>Subtotal${s.items ? ` · ${esc(s.items)} item${s.items === 1 ? '' : 's'}` : ''}</span><span>${esc(money(s.subtotal || 0))}</span></div>
      ${num(state.discount) ? `<div class="sys-co-row"><span>Discount</span><span>-${esc(money(state.discount))}</span></div>` : ''}
      ${taxRow}
      <div class="sys-co-row sys-co-total"><span>${state.isReturn ? 'Refund' : 'Total'}</span><span>${esc(money(total))}</span></div>
      <label class="sys-co-field"><span>Customer</span><select class="sys-co-input" data-co-customer><option value="">Walk-in</option>${customers.map((c) => `<option${c === state.customer ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
      <div class="sys-co-label">Payment</div><div class="sys-co-pays">${ways}</div>
      <div class="sys-co-pair">
        ${state.payment === 'Cash' && !state.isReturn ? `<label class="sys-co-field"><span>Given</span><input class="sys-co-input" type="number" step="any" min="0" data-co-given value="${esc(state.given)}"></label>` : ''}
        <label class="sys-co-field"><span>Discount on the sale</span><input class="sys-co-input" type="number" step="any" min="0" data-co-discount value="${esc(state.discount)}"></label>
      </div>
      ${state.payment === 'Cash' && !state.isReturn ? `<div class="sys-co-row"><span>Change</span><span class="sys-co-change">${change == null ? '—' : esc(money(change))}</span></div>` : ''}
      <div class="sys-co-checks"><label class="sys-co-check"><input type="checkbox" data-co-return${state.isReturn ? ' checked' : ''}> This is a return</label>
      <label class="sys-co-check"><input type="checkbox" data-co-print${state.print ? ' checked' : ''}> Print the receipt</label></div>
      ${state.note ? `<div class="sys-co-note sys-co-note--${esc(state.noteKind || 'ok')}" role="status">${esc(state.note)}</div>` : ''}
      <button type="button" class="sys-action-btn primary sys-co-complete" data-co-complete${state.cart.length ? '' : ' disabled'}>${state.isReturn ? 'Complete the return' : 'Complete sale'}${state.print ? ' · print' : ''}</button>`;
  }

  function closeHtml(spec, data, state, money, today) {
    const day = K().dayClose(spec, data, today);
    const done = (data.day_closes || []).filter((c) => String(c.date || '').slice(0, 10) === today);
    const counted = num(state.counted);
    const diff = counted == null ? null : Math.round((counted - day.cashExpected) * 100) / 100;
    const ways = Object.entries(day.byPayment).map(([w, a]) => `<div class="sys-co-row"><span>${esc(w)}</span><span>${esc(money(a))}</span></div>`).join('') || '<div class="sys-co-muted">Nothing paid today yet.</div>';
    return `<div class="sys-co-close">
      <h3>Day close · ${esc(today)}</h3>
      ${done.length ? `<div class="sys-co-note sys-co-note--warn" role="status">This day was already closed ${done.length === 1 ? 'once' : `${done.length} times`}. Closing again adds another record.</div>` : ''}
      <div class="sys-co-row"><span>Sales</span><span>${esc(day.sales)}</span></div>
      <div class="sys-co-row"><span>Takings</span><span>${esc(money(day.takings))}</span></div>
      <div class="sys-co-row"><span>Returns</span><span>${esc(money(day.returns))}</span></div>
      <div class="sys-co-row"><span>Tax in it</span><span>${esc(money(day.tax))}</span></div>
      ${day.voids ? `<div class="sys-co-row"><span>Voided sales</span><span>${esc(day.voids)}</span></div>` : ''}
      <div class="sys-co-label">Paid by</div>${ways}
      ${day.paidOut ? `<div class="sys-co-row"><span>Expenses paid in cash</span><span>-${esc(money(day.paidOut))}</span></div>` : ''}
      <div class="sys-co-row sys-co-total"><span>Cash expected in the drawer</span><span>${esc(money(day.cashExpected))}</span></div>
      <label class="sys-co-field"><span>Cash counted</span><input class="sys-co-input" type="number" step="any" min="0" data-co-counted value="${esc(state.counted)}"></label>
      <div class="sys-co-row"><span>${diff == null ? 'Over or short' : diff === 0 ? 'Exact' : diff > 0 ? 'Over' : 'Short'}</span><span>${diff == null ? '—' : esc(money(Math.abs(diff)))}</span></div>
      <label class="sys-co-field"><span>Note</span><input class="sys-co-input" type="text" data-co-close-note value="${esc(state.closeNote)}"></label>
      ${state.note ? `<div class="sys-co-note sys-co-note--${esc(state.noteKind || 'ok')}" role="status">${esc(state.note)}</div>` : ''}
      <button type="button" class="sys-action-btn primary sys-co-complete" data-co-saveclose>Save the day close · print</button>
    </div>`;
  }

  /** The whole screen. `ctx` gives the money formatter and today. */
  function html(spec, data, ctx) {
    if (!K() || !K().on(spec)) return '<div class="sys-co-empty">A checkout is for a shop that keeps stock.</div>';
    const state = stateOf(spec.id);
    const money = ctx.money;
    const head = `<div class="sys-co-head">
        <div class="sys-co-search"><svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/></svg>
          <input type="search" class="sys-co-search-input" data-co-search value="${esc(state.query)}" placeholder="Scan a barcode or type a name" aria-label="Scan a barcode or type a product's name" autocomplete="off"></div>
        <button type="button" class="sys-co-tab${state.view === 'close' ? ' on' : ''}" data-co-view="${state.view === 'close' ? 'sell' : 'close'}">${state.view === 'close' ? 'Back to the till' : 'Day close'}</button>
      </div>`;
    if (state.view === 'close') return `<div class="sys-co" data-co-root="${esc(spec.id)}">${head}<div class="sys-co-body">${closeHtml(spec, data, state, money, ctx.today())}</div></div>`;
    return `<div class="sys-co" data-co-root="${esc(spec.id)}">${head}
      <div class="sys-co-body">
        <div class="sys-co-left"><div data-co-results>${resultsHtml(data.products, state, money)}</div><div class="sys-co-cart" data-co-cart>${cartHtml(spec, data.products, state, money)}</div></div>
        <div class="sys-co-side" data-co-side>${sideHtml(spec, data, state, money)}</div>
      </div></div>`;
  }

  // ── Doing ──────────────────────────────────────────────────────

  /**
   * Save the cart as a sale and its lines. Returns { ok, reason, sale, lines }
   * with the sale as saved — numbered, totalled — read back after the save.
   */
  function complete(spec, state, ctx) {
    if (!state.cart.length) return { ok: false, reason: 'There is nothing on the sale yet.' };
    if (state.payment === 'On account' && !state.customer) return { ok: false, reason: 'A sale on account needs a customer, so the amount has someone to be owed by.' };
    if (state.cart.some((l) => !(num(l.qty) > 0))) return { ok: false, reason: 'Every line needs a quantity above nothing.' };
    const data = ctx.data(spec);
    const products = new Map((data.products || []).map((p) => [String(p.id), p]));
    const unpriced = state.cart.find((l) => num(l.price) == null);
    if (unpriced) return { ok: false, reason: `${(products.get(String(unpriced.product)) || {}).name || 'A product'} has no price. Type what it sells for on its line.` };
    const id = K().newId('sales');
    // Numbered now, so its lines name it by the number a person reads, in Changes as on the receipt.
    const number = K().nextNumber(data.sales || [], 'S')();
    const sale = { id, number, date: ctx.today(), customer: state.customer, payment: state.payment, status: state.isReturn ? 'Return' : 'Completed', discount: num(state.discount) == null ? '' : num(state.discount), paid: state.payment === 'On account' ? 0 : '', note: '' };
    const lines = state.cart.map((l) => ({ id: K().newId('sale_lines'), sale: number, product: (products.get(String(l.product)) || {}).name || l.product, qty: num(l.qty), price: num(l.price) == null ? '' : num(l.price), discount: num(l.discount) == null ? '' : num(l.discount) }));
    data.sales = [sale].concat(data.sales || []);
    data.sale_lines = lines.concat(data.sale_lines || []);
    ctx.save(spec, data);
    const kept = ctx.data(spec);
    const saved = (kept.sales || []).find((s) => s.id === id);
    if (!saved) return { ok: false, reason: 'The sale could not be saved.' };
    return { ok: true, sale: saved, lines: (kept.sale_lines || []).filter((l) => l.sale === number) };
  }

  /** Save the day close as a record. Returns the record. */
  function saveClose(spec, state, ctx) {
    const today = ctx.today();
    const data = ctx.data(spec);
    const day = K().dayClose(spec, data, today);
    const counted = num(state.counted);
    const record = { id: K().newId('day_closes'), date: today, sales: day.sales, takings: day.takings, returns: day.returns, tax: day.tax,
      paid_out: day.paidOut, cash_expected: day.cashExpected, cash_counted: counted == null ? '' : counted, difference: counted == null ? '' : Math.round((counted - day.cashExpected) * 100) / 100, note: state.closeNote };
    data.day_closes = [record].concat(data.day_closes || []);
    ctx.save(spec, data);
    return { record, day };
  }

  /**
   * Make the screen work inside `host`. ctx: spec(), data(spec),
   * save(spec, data), redraw(), today(), time(), money (for the active
   * system), currency(spec), print(html).
   */
  function wire(host, ctx) {
    if (!host || host.dataset.coWired) return;
    host.dataset.coWired = '1';
    const current = () => {
      const root = host.querySelector('[data-co-root]');
      const spec = root && ctx.spec();
      return spec && String(spec.id) === root.dataset.coRoot ? { root, spec, state: stateOf(spec.id) } : null;
    };
    const money = () => ctx.money();
    const refresh = (c, { results = true, cart = true, side = true } = {}) => {
      const data = ctx.data(c.spec);
      const part = (sel, make) => { const el = c.root.querySelector(sel); if (el) el.innerHTML = make(); };
      if (results) part('[data-co-results]', () => resultsHtml(data.products, c.state, money()));
      if (cart) part('[data-co-cart]', () => cartHtml(c.spec, data.products, c.state, money()));
      if (side) part('[data-co-side]', () => sideHtml(c.spec, data, c.state, money()));
      if (c.state.view === 'close') part('.sys-co-body', () => closeHtml(c.spec, data, c.state, money(), ctx.today()));
    };
    const say = (c, note, kind = 'ok') => { c.state.note = note; c.state.noteKind = kind; };
    const focusSearch = () => { const i = host.querySelector('[data-co-search]'); if (i && document.activeElement !== i) i.focus(); };

    host.addEventListener('input', (e) => {
      const c = current(); if (!c) return;
      const t = e.target;
      if (t.matches('[data-co-search]')) { c.state.query = t.value; refresh(c, { cart: false, side: false }); return; }
      if (t.matches('[data-co-price]')) {
        const line = c.state.cart[Number(t.dataset.coPrice)]; if (!line) return;
        line.price = t.value === '' ? '' : Number(t.value);
        const q = quoteOf(c.spec, ctx.data(c.spec).products, c.state);
        const cell = c.root.querySelector(`[data-co-line="${t.dataset.coPrice}"]`); if (cell) cell.textContent = money()(q.lines[Number(t.dataset.coPrice)].line_total);
        refresh(c, { results: false, cart: false }); return;
      }
      if (t.matches('[data-co-given]')) { c.state.given = t.value; const el = c.root.querySelector('.sys-co-change'); const total = num(quoteOf(c.spec, ctx.data(c.spec).products, c.state).sale.total) || 0; if (el) el.textContent = num(t.value) == null ? '—' : money()(Math.max(0, Number(t.value) - total)); return; }
      if (t.matches('[data-co-discount]')) { c.state.discount = t.value; return; }
      if (t.matches('[data-co-counted]')) { c.state.counted = t.value; return; }
      if (t.matches('[data-co-close-note]')) { c.state.closeNote = t.value; }
    });
    host.addEventListener('change', (e) => {
      const c = current(); if (!c) return;
      const t = e.target;
      if (t.matches('[data-co-discount]')) refresh(c, { results: false, cart: false });
      else if (t.matches('[data-co-customer]')) c.state.customer = t.value;
      else if (t.matches('[data-co-return]')) { c.state.isReturn = t.checked; refresh(c); }
      else if (t.matches('[data-co-print]')) { c.state.print = t.checked; refresh(c, { results: false, cart: false }); }
      else if (t.matches('[data-co-counted]')) refresh(c, { results: false, cart: false, side: false });
    });
    host.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || !e.target.matches || !e.target.matches('[data-co-search]')) return;
      const c = current(); if (!c) return;
      e.preventDefault();
      const product = pick(ctx.data(c.spec).products, e.target.value);
      if (!product) { say(c, `Nothing matches "${e.target.value}".`, 'warn'); refresh(c, { cart: false }); return; }
      add(c.state, product);
      c.state.query = ''; e.target.value = ''; c.state.note = '';
      refresh(c);
    });
    host.addEventListener('click', (e) => {
      const c = current(); if (!c) return;
      const t = e.target.closest ? e.target.closest('[data-co-add],[data-co-inc],[data-co-dec],[data-co-del],[data-co-pay],[data-co-complete],[data-co-view],[data-co-saveclose]') : null;
      if (!t) return;
      const s = c.state;
      if (t.dataset.coAdd !== undefined) {
        add(s, (ctx.data(c.spec).products || []).find((p) => String(p.id) === t.dataset.coAdd));
        s.query = ''; const i = c.root.querySelector('[data-co-search]'); if (i) i.value = ''; s.note = '';
        refresh(c); focusSearch(); return;
      }
      if (t.dataset.coInc !== undefined) { const l = s.cart[Number(t.dataset.coInc)]; if (l) l.qty += 1; refresh(c); return; }
      if (t.dataset.coDec !== undefined) { const i = Number(t.dataset.coDec); const l = s.cart[i]; if (l) { l.qty -= 1; if (l.qty <= 0) s.cart.splice(i, 1); } refresh(c); return; }
      if (t.dataset.coDel !== undefined) { s.cart.splice(Number(t.dataset.coDel), 1); refresh(c); return; }
      if (t.dataset.coPay !== undefined) { s.payment = t.dataset.coPay; refresh(c, { results: false, cart: false }); return; }
      if (t.dataset.coView !== undefined) { s.view = t.dataset.coView; s.note = ''; ctx.redraw(); return; }
      if (t.dataset.coComplete !== undefined) {
        const given = s.given;
        const r = complete(c.spec, s, ctx);
        if (!r.ok) { say(c, r.reason, 'warn'); refresh(c, { results: false, cart: false }); return; }
        const receipt = window.HCSystemsReceipt && window.HCSystemsReceipt.sale(c.spec, r.sale, r.lines, { currency: ctx.currency(c.spec), given, time: ctx.time(), place: c.spec.place || '', taxWords: K().taxWords(c.spec).replace(/\.$/, '') });
        Object.assign(s, { cart: [], query: '', customer: '', payment: 'Cash', given: '', discount: '', isReturn: false });
        say(c, `${r.sale.status === 'Return' ? 'Return' : 'Sale'} ${r.sale.number} saved: ${money()(r.sale.total)}${num(r.sale.balance) ? `, ${money()(r.sale.balance)} still due` : ''}.`);
        ctx.redraw();
        if (s.print && receipt) ctx.print(receipt);
        focusSearch();
        return;
      }
      if (t.dataset.coSaveclose !== undefined) {
        const { record, day } = saveClose(c.spec, s, ctx);
        const receipt = window.HCSystemsReceipt && window.HCSystemsReceipt.dayClose(c.spec, day, { currency: ctx.currency(c.spec), counted: record.cash_counted, note: record.note });
        Object.assign(s, { counted: '', closeNote: '' });
        say(c, `Day close for ${record.date} saved.`);
        ctx.redraw();
        if (receipt) ctx.print(receipt);
      }
    });
    // A search box that has just been drawn is ready for the scanner.
    // Only when nothing else has the keyboard: a redraw must not take it from the agent's chat box.
    const free = () => { const a = document.activeElement; return !a || a === document.body || host.contains(a); };
    if (typeof MutationObserver !== 'undefined') new MutationObserver(() => { const i = host.querySelector('[data-co-search]'); if (i && !i.dataset.coSeen) { i.dataset.coSeen = '1'; if (free()) i.focus(); } }).observe(host, { childList: true, subtree: true });
  }

  window.HCSystemsCheckout = { MATCHES, matches, pick, add, html, wire, complete, saveClose, stateOf };
})();
