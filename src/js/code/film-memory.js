// ==============================================================
// What the films made here looked and sounded like
//
// A model asked for a film twice makes the same film twice: the same dark
// room, the same drifting camera, the same words sliding in. Told not to, it
// moves to its next habit. So the last films are remembered by ten plain
// traits, and a new one is held against them before anything is built:
//
//   · at least seven of the ten differ from each of the last five films;
//   · place, opening, music and ending each differ from the last one;
//   · its colours lie under 0.60 on the last film's, and under 0.75 on any
//     other's, as measured from the frames that were drawn.
//
// Two traits are the same when they share half of the shorter one's words, so
// a new name on an old idea is still seen. It advises and refuses nothing: a
// person may want a series that looks alike. A film is held apart from its own
// earlier versions, which are the same folder.
//
// Kept on this computer. The traits of the last films go to the model when a
// new one is begun, but for a film of a project the person marked as private:
// that one is compared here, and its words are not passed on.
//
// Pure but for the store it is handed. Loaded before js/code/film.js.
// Published as window.HCFilmMemory. Checked by scripts/checks/film-memory.mjs.
// ==============================================================
(function () {
  'use strict';

  const KEY = 'hashcortx_films_v1';
  const TRAITS = ['place', 'light', 'material', 'camera', 'lettering', 'transitions', 'story', 'opening', 'music', 'ending'];
  const NEVER_TWICE = ['place', 'opening', 'music', 'ending'];
  const RECENT = 5, KEPT = 8, MUST_DIFFER = 7, LAST_MAX = 0.6, ANY_MAX = 0.75, LONGEST = 140;
  const SKIP = new Set('a an the of in on at to and or with from by its it is as for one into then over under that this every each while'.split(' '));

  const storeOf = (s) => { if (s) return s; try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; } };
  const read = (s) => { try { const l = JSON.parse(storeOf(s).getItem(KEY) || '[]'); return Array.isArray(l) ? l.filter((f) => f && f.dir && f.traits) : []; } catch { return []; } };
  const write = (list, s) => { try { storeOf(s).setItem(KEY, JSON.stringify(list.slice(-KEPT))); } catch { /* not kept */ } };

  const words = (text) => new Set((String(text || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter((w) => !SKIP.has(w)).map((w) => w.replace(/s$/, '').replace(/(?:ing|ed|e)$/, '') || w));
  function same(a, b) {
    const x = words(a), y = words(b);
    if (!x.size || !y.size) return false;
    return [...x].filter((w) => y.has(w)).length / Math.min(x.size, y.size) >= 0.5;
  }
  const overlap = (a, b) => (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.length ? a.reduce((n, v, i) => n + Math.min(v, b[i]), 0) : 0);

  /** The ten traits from what a model gave, each a few plain words; an error naming the ones missing. */
  function traitsOf(value) {
    const got = value && typeof value === 'object' ? value : {};
    const missing = TRAITS.filter((t) => !String(got[t] || '').trim());
    if (missing.length) throw new Error(`traits needs all ten, a few plain words each. Missing: ${missing.join(', ')}.`);
    return Object.fromEntries(TRAITS.map((t) => [t, String(got[t]).replace(/\s+/g, ' ').trim().slice(0, LONGEST)]));
  }

  /** The finished films a new one in `dir` is held against, the last first. */
  const recent = (dir, s) => read(s).filter((f) => f.done && f.dir !== dir).slice(-RECENT).reverse();

  /** What the last films used, for a model to stay away from, or ''. */
  function spent(dir, s) {
    const films = recent(dir, s).filter((f) => !f.priv);
    if (!films.length) return '';
    return ['The last films made here used these. Take none of it again, unless the person asks for the same look:',
      ...TRAITS.map((t) => `${t}: ${films.map((f) => f.traits[t]).join(' | ')}`)].join('\n');
  }

  /** What in a plan repeats an earlier film: a line for each film it is too close to. */
  function repeats(traits, dir, s) {
    return recent(dir, s).flatMap((f, i) => {
      const hit = TRAITS.filter((t) => same(traits[t], f.traits[t]));
      const stop = i === 0 ? hit.filter((t) => NEVER_TWICE.includes(t)) : [];
      if (TRAITS.length - hit.length >= MUST_DIFFER && !stop.length) return [];
      const which = i === 0 ? 'the last film' : `the film ${i + 1} before this one`;
      return [`Too close to ${which}: the same ${(stop.length && TRAITS.length - hit.length >= MUST_DIFFER ? stop : hit).join(', ')}.`];
    });
  }

  /** A line when these colours lie on an earlier film's, or ''. */
  function coloursLike(palette, dir, s) {
    const films = recent(dir, s), at = films.findIndex((f, i) => overlap(palette, f.palette) > (i === 0 ? LAST_MAX : ANY_MAX));
    return at < 0 ? '' : `Its colours lie ${Math.round(100 * overlap(palette, films[at].palette))}% on ${at === 0 ? 'the last film\'s' : 'an earlier film\'s'}. Change the light, the place or the palette, unless the person asked for the same look.`;
  }

  /** Keep a plan for the film in `dir`, and later its colours, and that it was made. */
  function keep(dir, more, s) {
    const list = read(s), i = list.findIndex((f) => f.dir === dir);
    const now = { dir, done: false, ...(i >= 0 ? list[i] : {}), ...more };
    if (!now.traits) return false;
    if (i >= 0) list.splice(i, 1);
    // One being planned is not among the finished ones the limit is for.
    write([...list.filter((f) => f.done).slice(-(KEPT - 2)), ...list.filter((f) => !f.done).slice(-1), now], s);
    return true;
  }
  const planned = (dir, s) => read(s).find((f) => f.dir === dir) || null;

  window.HCFilmMemory = { KEY, TRAITS, NEVER_TWICE, RECENT, MUST_DIFFER, LAST_MAX, ANY_MAX, same, overlap, traitsOf, recent, spent, repeats, coloursLike, keep, planned };
})();
