// ==============================================================
// HashCortX extension: what runs inside a page HashGentic works on
//
// Put into a tab, after sites.js, only by the extension's own background script, and only
// into a tab HashGentic opened on a site the person listed. It does four
// things and nothing else:
//
//   read()            the page's text from where the screen is, and its
//                     boxes, buttons and links, numbered for HashGentic
//   type(n, text)     types into box n of the last reading
//   press(n)          presses control n of the last reading
//   show / hide       the green frame, the card in the corner with Stop,
//                     and HashGentic's own cursor
//
// What it holds to, whatever HashGentic asks:
//   · it never types into a password, card, security-code or one-time-code
//     box, and never chooses a file;
//   · a page asking someone to sign in, or to prove they are a person, stops
//     the work: it says so and does nothing on that page;
//   · it never follows a link to a site that is not on the list;
//   · it reads what a person can see: no cookies, no site storage, no hidden
//     fields.
//
// The frame, the card and the cursor live in a closed shadow root, so the
// page cannot read or press them, and Stop answers only a real press.
// ==============================================================

(() => {
  'use strict';
  if (globalThis.__hashcortxPage) return;

  const MAX_TEXT = 12_000;
  const MAX_CONTROLS = 80;
  const MAX_LABEL = 120;

  /** Words that name a box no one should type into for someone else. */
  const SECRET_BOX = /pass(word|code|phrase)?|pwd|card.?(number|no)|cc.?(num|number)|cvv|cvc|csc|security.?code|iban|routing|one.?time|otp|2fa|mfa|verification.?code|ssn/i;
  const SECRET_AUTOCOMPLETE = /^(current-password|new-password|one-time-code|cc-number|cc-csc|cc-exp(-month|-year)?|cc-name|cc-type)$/;
  /** Words a page uses when it wants to know a person is there. */
  const PERSON_CHECK = /verify (that )?you are (a )?human|are you a robot|confirm you('| a)re (a )?human|i('| a)m not a robot|checking (if|that) (the site connection|you are human)|complete the security check|unusual traffic from your (computer|network)/i;
  const CHECK_FRAMES = /recaptcha|hcaptcha|challenges\.cloudflare|turnstile|arkoselabs|funcaptcha/i;

  let controls = [];   // the elements of the last reading, by number - 1
  let ui = null;       // the frame, card and cursor

  const visible = (el) => {
    if (!(el instanceof Element)) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const s = getComputedStyle(el);
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05;
  };
  const onScreen = (el, below = 1) => {
    const r = el.getBoundingClientRect();
    return r.bottom > 0 && r.top < innerHeight * (1 + below) && r.right > 0 && r.left < innerWidth;
  };
  const tidy = (s, max) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

  /** A box this extension never types into. */
  function secretBox(el) {
    if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return false;
    if (el instanceof HTMLInputElement && ['password', 'file', 'hidden'].includes(el.type)) return true;
    const ac = String(el.getAttribute('autocomplete') || '').toLowerCase().split(/\s+/).pop();
    if (SECRET_AUTOCOMPLETE.test(ac)) return true;
    const words = [el.name, el.id, el.getAttribute('aria-label'), el.placeholder, labelOf(el)].join(' ');
    return SECRET_BOX.test(words);
  }

  /** Why the work stops on this page, or ''. */
  function stopReason() {
    const pw = [...document.querySelectorAll('input[type=password]')].some((el) => visible(el));
    if (pw) return 'sign-in';
    const frames = [...document.querySelectorAll('iframe')].some((f) => CHECK_FRAMES.test(f.src || '') && visible(f));
    if (frames) return 'check';
    const words = (document.body?.innerText || '').slice(0, 20_000);
    if (PERSON_CHECK.test(words)) return 'check';
    return '';
  }

  function labelOf(el) {
    const aria = el.getAttribute('aria-label') || '';
    if (aria) return aria;
    const by = el.getAttribute('aria-labelledby');
    if (by) {
      const t = by.split(/\s+/).map((id) => document.getElementById(id)?.innerText || '').join(' ');
      if (t.trim()) return t;
    }
    if (el.labels && el.labels.length) return [...el.labels].map((l) => l.innerText).join(' ');
    return el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('name') || '';
  }

  function kindOf(el) {
    const tag = el.tagName;
    if (tag === 'SELECT') return 'choice';
    if (tag === 'TEXTAREA' || el.isContentEditable) return 'box';
    if (tag === 'INPUT') {
      const t = el.type;
      if (t === 'checkbox' || t === 'radio') return 'check';
      if (['submit', 'button', 'reset', 'image'].includes(t)) return 'button';
      if (['hidden', 'file', 'range', 'color'].includes(t)) return '';
      return 'box';
    }
    if (tag === 'A' && el.hasAttribute('href')) return 'link';
    if (tag === 'BUTTON' || tag === 'SUMMARY' || el.getAttribute('role') === 'button' || el.getAttribute('role') === 'link') return 'button';
    return '';
  }

  /** The page's text from the top of the screen down, and its controls, numbered. */
  function read() {
    const stopped = stopReason();
    const parts = [];
    let size = 0;
    const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const p = node.parentElement;
        if (!p || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        if (p.closest('script,style,noscript,template,[hidden],[aria-hidden="true"]')) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let lastBlock = null;
    for (let n = walker.nextNode(); n && size < MAX_TEXT; n = walker.nextNode()) {
      const el = n.parentElement;
      const r = el.getBoundingClientRect();
      if (r.bottom < 0 || r.width === 0 || !visible(el)) continue;
      const block = el.closest('p,li,tr,h1,h2,h3,h4,h5,h6,td,th,dt,dd,div,section,article,label,button,a') || el;
      const piece = tidy(n.nodeValue, 2_000);
      const join = block === lastBlock ? ' ' : '\n';
      lastBlock = block;
      parts.push(parts.length ? join + piece : piece);
      size += piece.length + 1;
    }
    controls = [];
    const found = document.querySelectorAll('input,textarea,select,button,a[href],summary,[role=button],[role=link],[contenteditable=""],[contenteditable=true]');
    const list = [];
    for (const el of found) {
      if (list.length >= MAX_CONTROLS) break;
      const kind = kindOf(el);
      if (!kind || !visible(el) || !onScreen(el)) continue;
      controls.push(el);
      const text = kind === 'box' || kind === 'choice' ? labelOf(el) : (el.innerText || el.value || labelOf(el));
      const label = tidy(text, MAX_LABEL) + (secretBox(el) ? ' (never typed into)' : '');
      list.push({ n: controls.length, kind, label });
    }
    return {
      ok: !stopped,
      url: location.href,
      title: tidy(document.title, 300),
      text: parts.join('').slice(0, MAX_TEXT),
      controls: list,
      ...(stopped ? { stopped, error: stopped === 'sign-in' ? 'This page asks someone to sign in. HashGentic does not sign in: the person signs in themselves, then asks again.' : 'This page checks that a person is there. HashGentic never answers that check: the person does it themselves, then asks again.' } : {}),
    };
  }

  function control(n) {
    const el = controls[n - 1];
    if (!el || !el.isConnected) throw Error('That control is not on the page any more. Read the page again and use its new number.');
    return el;
  }

  /** The control comes into view and the cursor moves to it. */
  async function reach(el) {
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    moveCursor(r.left + Math.min(r.width / 2, 40), r.top + r.height / 2);
    await new Promise((done) => setTimeout(done, 450));
  }

  async function type(n, text) {
    const stopped = stopReason();
    if (stopped) return { ok: false, stopped, error: 'This page stopped the work; see the last reading.' };
    const el = control(n);
    if (kindOf(el) !== 'box') throw Error('That control is not a box to type into.');
    if (secretBox(el)) throw Error('HashGentic never types into a password, card or code box. The person fills that in themselves.');
    if (el.disabled || el.readOnly) throw Error('That box cannot be typed into now.');
    await reach(el);
    el.focus();
    if (el.isContentEditable) {
      document.getSelection()?.selectAllChildren(el);
      document.execCommand('insertText', false, text);
    } else {
      // The setter the page's own framework watches, then the events a typing person causes.
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, text);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return { ok: true, typed: true };
  }

  async function press(n, sites) {
    const stopped = stopReason();
    if (stopped) return { ok: false, stopped, error: 'This page stopped the work; see the last reading.' };
    const el = control(n);
    const kind = kindOf(el);
    if (!kind || kind === 'box') throw Error('That control is not one to press. Use type for a box.');
    if (el.disabled) throw Error('That control cannot be pressed now.');
    if (el instanceof HTMLInputElement && el.type === 'file') throw Error('HashGentic never chooses a file.');
    const link = el.closest('a[href]');
    if (link && !globalThis.__hashcortxSites.allows(link.href, 'read', sites)) throw Error('That link goes to a site that is not on the list. The person can add the site in HashCortX, in Settings, HashGentic, under Browser.');
    await reach(el);
    el.click();
    return { ok: true, pressed: true };
  }

  function scroll(way) {
    scrollBy({ top: (way === 'up' ? -1 : 1) * Math.round(innerHeight * 0.85), behavior: 'instant' });
    return read();
  }

  // ── The frame, the card and the cursor ────────────────────────────────

  const CSS = `
  :host { all: initial; }
  .frame { position: fixed; inset: 0; border: 2px solid #39ff81; pointer-events: none; z-index: 2147483646; }
  .card { position: fixed; right: 16px; bottom: 16px; width: 300px; z-index: 2147483647; box-sizing: border-box;
    background: #0d1117; color: #ece7dc; border: 1px solid rgba(255,255,255,.16); border-radius: 12px;
    font: 12.5px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    box-shadow: 0 26px 70px rgba(0,0,0,.42), 0 10px 28px rgba(0,0,0,.28); overflow: hidden; }
  .head { display: flex; align-items: center; gap: 8px; padding: 11px 14px; font-weight: 600; }
  .head .sub { margin-left: auto; font-weight: 400; color: #8a8375; font-size: 11.5px; }
  .run { height: 1px; background: rgba(255,255,255,.08); position: relative; overflow: hidden; }
  .run::after { content: ""; position: absolute; top: 0; left: 0; width: 30%; height: 1px; background: #39ff81; animation: run 1.6s ease-in-out infinite; }
  @keyframes run { from { transform: translateX(-100%); } to { transform: translateX(334%); } }
  .body { padding: 12px 14px; color: #a39d91; overflow-wrap: anywhere; }
  .foot { padding: 0 14px 12px; }
  button { display: inline-flex; align-items: center; gap: 7px; height: 30px; padding: 0 14px; cursor: pointer;
    background: transparent; color: #f87171; border: 1px solid rgba(248,113,113,.5); border-radius: 8px;
    font: 500 12px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
  button:hover { border-color: #f87171; }
  button:focus-visible { outline: 1px solid #39ff81; outline-offset: 2px; }
  svg { width: 14px; height: 14px; flex: 0 0 auto; }
  .cursor { position: fixed; left: 0; top: 0; z-index: 2147483647; pointer-events: none; display: flex; align-items: flex-start; gap: 4px;
    transition: transform .4s cubic-bezier(.2,.7,.2,1); }
  .cursor svg { width: 22px; height: 22px; filter: drop-shadow(0 2px 3px rgba(0,0,0,.35)); }
  .cursor span { margin-top: 10px; font: 600 11px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    background: #0d1117; color: #39ff81; padding: 2px 7px; border-radius: 6px; white-space: nowrap; }
  @media (prefers-reduced-motion: reduce) { .run::after { animation: none; } .cursor { transition: none; } }`;

  const MARK = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="4" y="4" width="8" height="8" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>';
  const ARROW = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3l14 7.5-6.2 1.6L9.6 18z" fill="#39ff81" stroke="#06140b" stroke-width="1.4" stroke-linejoin="round"/></svg>';

  function show(step, onStop) {
    if (!ui) {
      const host = document.createElement('hashcortx-hashgentic');
      const root = host.attachShadow({ mode: 'closed' });
      root.innerHTML = `<style>${CSS}</style><div class="frame"></div>
        <div class="card" role="status" aria-live="polite"><div class="head">HashGentic<span class="sub"></span></div><div class="run"></div>
        <div class="body"></div><div class="foot"><button type="button">${MARK}Stop</button></div></div>
        <div class="cursor">${ARROW}<span>HashGentic</span></div>`;
      const stop = root.querySelector('button');
      stop.addEventListener('click', (e) => { if (e.isTrusted) onStop(); });
      (document.body || document.documentElement).appendChild(host);
      ui = { host, root, sub: root.querySelector('.sub'), body: root.querySelector('.body'), cursor: root.querySelector('.cursor') };
      moveCursor(innerWidth * 0.5, innerHeight * 0.4);
    } else if (!ui.host.isConnected) {
      (document.body || document.documentElement).appendChild(ui.host);
    }
    ui.sub.textContent = step.count ? `Step ${step.count}` : '';
    ui.body.textContent = step.text || 'Working on this page';
  }

  function moveCursor(x, y) {
    if (ui) ui.cursor.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }

  function hide() {
    ui?.host.remove();
    ui = null;
  }

  globalThis.__hashcortxPage = { read, type, press, scroll, show, hide, stopReason, secretBox };
})();
