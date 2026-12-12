// ==============================================================
// A sale's receipt, and the day's close, on an 80 mm roll
//
// What a customer is handed: the shop's name, the sale's number and time,
// each line with its quantity and price, any discount, the total, the tax
// inside it, how it was paid and the change given. The day close is the same
// width: the day's sales, takings, returns, tax, what each way of paying
// brought in, and the cash counted against the cash expected.
//
// A whole HTML page, sized for an 80 mm receipt printer and readable on an
// A4 one. It asks to be printed as it opens, which is how the desktop app
// prints it: the page is opened in the system's browser, whose print dialog
// knows the printers (src-tauri/src/commands/receipt.rs). In a browser it is
// printed from a frame instead.
//
// Every value is written escaped; nothing here runs anything but the print.
// Published as window.HCSystemsReceipt. Checked by
// scripts/checks/systems-checkout.mjs.
// ==============================================================

(function () {
  'use strict';

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));

  function moneyIn(currency) {
    return (v) => {
      const n = num(v);
      if (n == null) return '';
      try { return new Intl.NumberFormat('en-US', { style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n); }
      catch { return `${currency} ${n.toFixed(2)}`; }
    };
  }

  const STYLE = `
    @page { size: 80mm auto; margin: 0; }
    * { box-sizing: border-box; }
    body { width: 72mm; margin: 4mm auto; font: 12px/1.35 ui-monospace, "SF Mono", Menlo, Consolas, monospace; color: #000; background: #fff; }
    h1 { font-size: 15px; text-align: center; margin: 0 0 2px; }
    .c { text-align: center; } .m { color: #333; }
    hr { border: 0; border-top: 1px dashed #000; margin: 6px 0; }
    .row { display: flex; justify-content: space-between; gap: 8px; }
    .row span:last-child { text-align: right; white-space: nowrap; }
    .item { margin: 3px 0; } .big { font-size: 15px; font-weight: 700; }
    @media screen { body { box-shadow: 0 0 0 1px #ddd; padding: 3mm; } }`;

  function page(title, body) {
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>${STYLE}</style></head>`
      + `<body>${body}<script>window.addEventListener('load', function () { setTimeout(function () { window.print(); }, 150); });</script></body></html>`;
  }

  const row = (a, b, cls = '') => `<div class="row ${cls}"><span>${esc(a)}</span><span>${esc(b)}</span></div>`;

  /**
   * A sale's receipt. `lines` are its sale lines; `opts` carries the shop's
   * name, the currency, the tax words, and what was given in cash.
   */
  function sale(spec, s, lines, opts = {}) {
    const money = moneyIn(opts.currency || 'USD');
    const shopName = (spec && spec.name) || 'Receipt';
    const when = [s.date, opts.time].filter(Boolean).join(' ');
    const ret = s.status === 'Return';
    let body = `<h1>${esc(shopName)}</h1>`;
    if (opts.place) body += `<div class="c m">${esc(opts.place)}</div>`;
    body += `<hr>${row(ret ? 'Return' : 'Sale', s.number || '')}${row('Date', when)}`;
    if (s.customer) body += row('Customer', s.customer);
    body += '<hr>';
    for (const l of lines || []) {
      body += `<div class="item"><div>${esc(l.product)}</div>${row(`  ${num(l.qty) || 0} x ${money(l.price)}`, money(l.line_total))}</div>`;
      if (num(l.discount)) body += row('  Discount', `-${money(l.discount)}`, 'm');
    }
    body += '<hr>';
    if (num(s.subtotal) != null) body += row('Subtotal', money(s.subtotal));
    if (num(s.discount)) body += row('Discount', `-${money(s.discount)}`);
    body += row(ret ? 'Refund' : 'Total', money(s.total), 'big');
    if (num(s.tax)) body += row(opts.taxWords || 'Tax', money(s.tax), 'm');
    body += row('Paid by', s.payment || '');
    if (s.payment === 'Cash' && num(opts.given) != null && !ret) {
      body += row('Given', money(opts.given)) + row('Change', money(Math.max(0, num(opts.given) - (num(s.total) || 0))));
    }
    if (num(s.balance)) body += row('Still due', money(s.balance), 'big');
    body += `<hr><div class="c">${esc(opts.footer || 'Thank you')}</div>`;
    return page(`${shopName} ${s.number || ''}`, body);
  }

  /** The day's close: `day` as js/systems/commerce.js dayClose gives it, and the cash counted. */
  function dayClose(spec, day, opts = {}) {
    const money = moneyIn(opts.currency || 'USD');
    let body = `<h1>${esc((spec && spec.name) || 'Day close')}</h1><div class="c">Day close · ${esc(day.day)}</div><hr>`;
    body += row('Sales', String(day.sales)) + row('Takings', money(day.takings)) + row('Returns', money(day.returns)) + row('Tax in it', money(day.tax));
    if (day.voids) body += row('Voided sales', String(day.voids));
    body += '<hr>';
    for (const [way, amount] of Object.entries(day.byPayment || {})) body += row(way, money(amount));
    if (num(day.paidOut)) body += row('Paid out in cash', `-${money(day.paidOut)}`);
    body += `<hr>${row('Cash expected', money(day.cashExpected), 'big')}`;
    if (num(opts.counted) != null) {
      const diff = Math.round((num(opts.counted) - day.cashExpected) * 100) / 100;
      body += row('Cash counted', money(opts.counted)) + row(diff === 0 ? 'Exact' : diff > 0 ? 'Over' : 'Short', money(Math.abs(diff)), 'big');
    }
    if (opts.note) body += `<hr><div>${esc(opts.note)}</div>`;
    return page(`Day close ${day.day}`, body);
  }

  window.HCSystemsReceipt = { sale, dayClose };
})();
