// ==============================================================
// Settings — Web search
//
// Google closes its Custom Search on 1 January 2027 and takes no new
// customers. So its two boxes are shown only to a person who saved a key
// there, folded into one row that says when it closes, or that it has; for
// everyone else Web search is Tavily's box. A saved key is left where it is:
// this reads whether there is one, never what it is, and changes nothing.
//
// Also the way here from a chat: open() is the button under a reply that was
// searched another way because Google has closed (js/chat/view.js).
//
// The day is js/chat/web-search.js's. Published as window.HCSearchPane; the
// keys pane calls refresh() when it is shown and filter() as the person
// types. Checked by scripts/checks/search-pane.mjs.
// ==============================================================
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);

  /** Bring the row up to date: whether it is shown, and what it says. */
  function refresh(now = Date.now()) {
    const fold = $('googleFold');
    if (!fold) return;
    const closed = window.HCWebSearch.googleClosed(now);
    fold.hidden = !(($('googleKey')?.value || '').trim() || ($('googleCx')?.value || '').trim());
    fold.open = false;
    $('googleFoldWhen').textContent = `${closed ? 'Closed' : 'Closes'} on 1 January 2027`;
    $('googleFoldNote').textContent = closed ? 'No longer used, since Google closed the service. You can clear it' : 'Used after Tavily and Keenable, until Google closes the service';
    fold.dataset.kept = fold.hidden ? '' : '1';
    if ($('apiSearch')?.value) filter($('apiSearch').value);
  }

  /** The filter above the keys: whether the row is found by `needle`. Found by a word, it opens. */
  function filter(needle) {
    const fold = $('googleFold');
    if (!fold || !fold.dataset.kept) return false;
    const word = String(needle || '').trim().toLowerCase();
    const hit = !word || (fold.textContent || '').toLowerCase().includes(word);
    fold.hidden = !hit;
    fold.open = !!word && hit;
    return hit;
  }

  /** Settings, at the Tavily box. */
  function open() {
    $('openSettings')?.click();
    const typed = $('apiSearch');
    if (typed?.value) { typed.value = ''; typed.dispatchEvent(new Event('input')); }   // a filter left there could be hiding the box
    $('stab-apis')?.click();
    requestAnimationFrame(() => {
      const box = $('tavilyKey');
      box?.scrollIntoView({ block: 'center' });
      box?.focus({ preventScroll: true });
    });
  }

  window.HCSearchPane = { refresh, filter, open };
})();
