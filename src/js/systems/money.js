// ============================================================
// systems/money.js — the arithmetic under a generated business system
//
// Every invoice total, every due date and every sample figure in the ERP mode
// comes out of a handful of small functions that lived in a four-thousand-line
// file with nothing able to check them. Small is not the same as obviously
// right, and one of them was not right at all: see the note on `addDays`.
//
// Pure: numbers and strings in, numbers and strings out. The clock is passed
// in rather than read, so "the last twelve months" can be asked about a month
// that is not this one.
//
// Run the checks with: npm run check:systems-money
// ============================================================
(function () {
  "use strict";

  /**
   * A number between 0 and 1 that is the same every time for the same seed.
   *
   * Sample data has to look varied and be identical on every reload — a table
   * whose figures change each time the page opens looks like the app losing
   * the data rather than like a demonstration.
   */
  function seededRand(seed, idx) {
    let h = 0;
    const text = String(seed ?? "");
    for (let i = 0; i < text.length; i++) h = (Math.imul(31, h) + text.charCodeAt(i)) | 0;
    h = (h + Math.trunc(Number(idx) || 0) * 2654435761) | 0;
    // Clamped below one so a caller multiplying by a list length can never
    // index past its end.
    return Math.min(0.999999, Math.abs(h) / 2147483647);
  }

  /** Money, to the penny. */
  function roundMoney(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
  }

  /**
   * A date, some days later. Done entirely in UTC, and that is the fix.
   *
   * This used to read `new Date(iso + "T00:00:00")`, which is parsed as LOCAL
   * midnight, and then hand the result to `toISOString`, which converts to
   * UTC. For anyone east of Greenwich local midnight is the previous day in
   * UTC, so the date came back a day early — `addDays("2026-01-10", 0)`
   * returned the ninth in Cairo and in Tokyo, and the tenth in London.
   *
   * Every due date, invoice date and delivery date in every generated system
   * was a day out for most of the world, and consistently enough that it
   * looked deliberate. Reading a date, moving it and writing it back must
   * happen in one clock, and UTC is the only one that does not move.
   */
  function addDays(iso, days) {
    const d = new Date(`${iso}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return String(iso || "");
    d.setUTCDate(d.getUTCDate() + (Math.trunc(Number(days)) || 0));
    return d.toISOString().slice(0, 10);
  }

  /**
   * An identifier no other module in the system is already using.
   *
   * Takes the identifiers rather than the whole system, so what it needs is
   * what it is given.
   */
  function uniqueModuleId(taken, raw, slug) {
    const used = new Set(Array.isArray(taken) ? taken : []);
    const toId = typeof slug === "function" ? slug : (s) => String(s || "module");
    const base = toId(raw, "module");
    let id = base;
    let i = 2;
    while (used.has(id)) id = `${base}_${i++}`;
    return id;
  }

  /**
   * The currency a system counts in.
   *
   * It was decided in three places, each by the same guess over the request —
   * Egypt or Cairo meant pounds, a mention of the euro meant euros, anything
   * else dollars — so a shop in Dubai counted in dollars and there was no way
   * to say otherwise. What the owner chose in the setup now comes first: on
   * the system, or in the setup's own line in the request, which reaches the
   * places that have only the request to go on. The old guess is what is left.
   */
  function currencyFor(spec, text) {
    const own = String((spec && spec.currency) || '').trim().toUpperCase();
    if (/^[A-Z]{3}$/.test(own)) return own;
    const said = `${text || ''} ${(spec && spec.description) || ''}`;
    const stated = said.match(/Money is counted in:\s*([A-Za-z]{3})\b/);
    if (stated) return stated[1].toUpperCase();
    return /egp|egypt|cairo/i.test(said) ? 'EGP' : /eur|euro/i.test(said) ? 'EUR' : 'USD';
  }

  window.HCSystemsMoney = { seededRand, roundMoney, addDays, uniqueModuleId, currencyFor };
})();
