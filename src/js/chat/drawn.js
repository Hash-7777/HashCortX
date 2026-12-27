// ==============================================================
// A conversation drawn again, only where it changed
//
// The chat is drawn again at every step: a message sent, a reply finished,
// one pinned, another version shown. Emptying the list and building it anew
// each time had the browser lay out, style and animate every message in the
// conversation, and a long one held the window while it did. Here each
// message drawn is remembered with what it was drawn from, and only those
// that differ are drawn again; the rest keep the element they have, with
// whatever the reader opened in it.
//
// What it was drawn from is all of the message's data, at any depth, and what
// is around it (its place, whether it is pinned), which the chat says. So a
// new part of a message needs nothing here to be seen: any change draws it.
// A message is changed in place as it is written, so its data is copied to be
// compared; words and pictures are not copied, only pointed to.
//
// A long conversation opens at its end, so its last messages are drawn at
// once and the earlier ones are put in above them, a few at a time, with the
// window free to answer between. The reader's place is kept as they come.
//
// `take` and `same` are pure; `sync` changes the list it is given. Published
// as window.HCDrawn. Checked by scripts/checks/drawn.mjs.
// ==============================================================
(function () {
  'use strict';

  /** Data nested deeper than this, or holding itself, is not read: it always counts as changed. */
  const DEEPEST = 24;
  const PAST = {};
  /** How many messages a long conversation opens with: more than a window shows. */
  const LAST = 20;
  /** How long one step may go on drawing earlier ones, in milliseconds. */
  const STEP_MS = 6;

  const isData = (v) => { if (Array.isArray(v)) return true; const p = Object.getPrototypeOf(v); return p === null || Object.getPrototypeOf(p) === null; };

  /** The data as it is now, held apart from later changes to it. What is not plain data (an element, say) is held as itself. */
  function take(v, depth = 0) {
    if (!v || typeof v !== 'object' || !isData(v)) return v;
    if (depth > DEEPEST) return PAST;
    if (Array.isArray(v)) return v.map((x) => take(x, depth + 1));
    const out = {};
    for (const k of Object.keys(v)) if (v[k] !== undefined) out[k] = take(v[k], depth + 1);
    return out;
  }

  /** Whether `now` is what `was` was taken from, unchanged. */
  function same(was, now) {
    if (was === PAST) return false;
    if (was === now) return true;
    if (!was || !now || typeof was !== 'object' || typeof now !== 'object' || !isData(was) || !isData(now)) return Number.isNaN(was) && Number.isNaN(now);
    if (Array.isArray(was) !== Array.isArray(now)) return false;
    if (Array.isArray(was)) return was.length === now.length && was.every((x, i) => same(x, now[i]));
    const keys = Object.keys(now).filter((k) => now[k] !== undefined);
    return keys.length === Object.keys(was).length && keys.every((k) => k in was && same(was[k], now[k]));
  }

  const drawnFrom = new WeakMap();   // element → { data, around }
  const filling = new WeakMap();     // list → { from, messages, use }: the messages before `from` are still to come

  /**
   * Make `list` show `messages`. `draw(message, index)` makes one's element;
   * `about(message, index)` gives what else it depends on, or null for one to
   * be drawn every time. `fresh` draws them all: another conversation.
   * Anything in the list that is not one of its messages is taken out.
   *
   * With `endFirst`, a long one drawn fresh gets its last messages now and the
   * rest in steps, each run by `later`. `follow` keeps a reader who is at the
   * end there and says whether they are; `whole` is told when all are in.
   *
   * A message that cannot be drawn as it was saved is drawn as its words
   * alone: one of those hid every message after it.
   */
  function sync(list, messages, use) {
    const { draw, fresh = false, endFirst = false } = use, about = (m, index) => (m ? use.about(m, index) : []);
    const drawn = (m, index) => { try { return draw(m, index); } catch (err) { console.warn('[chat] a message could not be drawn as it was saved:', err); return draw({ role: m && m.role === 'user' ? 'user' : 'assistant', content: String((m && m.content) || '') }, index); } };
    const make = (m, index, around) => { const el = drawn(m, index); drawnFrom.set(el, { data: around && take(m), around: around && take(around) }); return el; };
    const past = (el) => { const next = el.nextSibling; el.remove(); return next; };
    let at = list.firstChild, from = 0;
    if (fresh) { while (at) at = past(at); if (endFirst && messages.length > LAST * 1.5) from = messages.length - LAST; }
    else { const f = filling.get(list); if (f && at) { if (f.from < messages.length) from = f.from; else while (at) at = past(at); } }
    for (let index = from; index < messages.length; index++) {
      const m = messages[index], around = about(m, index);
      while (at && !drawnFrom.has(at)) at = past(at);
      const was = at && drawnFrom.get(at);
      if (was && around && was.around && same(was.around, around) && same(was.data, m)) { at = at.nextSibling; continue; }
      const el = make(m, index, around);
      if (at) { const next = at.nextSibling; list.replaceChild(el, at); at = next; } else list.insertBefore(el, null);
    }
    while (at) at = past(at);
    const under = filling.get(list);
    if (!from) { filling.delete(list); return; }
    if (under && !fresh) { under.messages = messages; return; }   // its steps go on, with the messages as they are now
    const fill = { from, messages };
    filling.set(list, fill);
    const { later, follow, whole } = use, now = use.now || (() => performance.now());
    if (list.style) list.style.overflowAnchor = 'none';   // the place is kept here, not by the browser as well
    const done = () => { if (list.style && !filling.has(list)) list.style.overflowAnchor = ''; };
    later(function step() {
      if (filling.get(list) !== fill || !drawnFrom.has(list.firstChild)) { if (filling.get(list) === fill) filling.delete(list); done(); return; }
      const top = list.scrollTop, tall = list.scrollHeight, began = now();
      do {
        const index = --fill.from, m = fill.messages[index], el = make(m, index, about(m, index));
        el.classList.add('earlier');
        list.insertBefore(el, list.firstChild);
      } while (fill.from > 0 && now() - began < STEP_MS);
      if (!follow || !follow()) list.scrollTop = top + (list.scrollHeight - tall);
      if (fill.from > 0) { later(step); return; }
      filling.delete(list); done();
      if (whole) whole();
    });
  }

  window.HCDrawn = { LAST, take, same, sync };
})();
