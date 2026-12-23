// ==============================================================
// Settings — Skills
//
// Every skill there is, as cards: the person's own, the ones that come with
// the app, and the open project's. Each has a switch and says where it is
// used; the person's and the app's open in an editor. A new one is written
// here, added as a folder, or pasted.
//
//   · What a folder or a paste brings was written by someone else, and a
//     model follows it. So it opens in the editor first, switched off, and is
//     used only once the person has read it and pressed Save.
//   · One of the app's that was changed can be put back as it came.
//   · Delete asks for a second press, and moves the skill out of the way
//     rather than erasing it (src-tauri/src/commands/skill_store.rs).
//
// What the skills are and which goes with a request is js/skill-library.js;
// the disk is js/skill-files.js. This only shows them and changes them.
//
// Loaded after skill-library.js and the panel. Published as
// window.HCSkillsPane. Checked by scripts/checks/skill-library.mjs.
// ==============================================================
(function () {
  'use strict';

  const by = (id) => document.getElementById(id);
  const lib = () => window.HCSkills;
  const files = () => window.HCSkillFiles;
  const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const why = (e) => String(e?.message || e || 'It did not work.').replace(/^Error:\s*/, '').replace(/^./, (c) => c.toUpperCase());
  const MOST_OWN = 40;   // what the native side reads (src-tauri/src/commands/skills.rs)
  const NEW_MODES = ['chats', 'code'];

  /** What is open in the editor: the skill, whether it is new, and whether it came from someone else. */
  let open = null;
  let project = [];

  // ── Reading a skill someone pasted ────────────────────────────────────

  /** A whole SKILL.md as `{ name, about, guide }`, or null when it has no such lines at its top. */
  function fromPasted(text) {
    const m = /^\s*---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)([\s\S]*)$/.exec(String(text || '').replace(/\r\n/g, '\n'));
    if (!m) return null;
    const got = {};
    let field = '';
    for (const line of m[1].split('\n')) {
      const top = /^([A-Za-z-]+):[ \t]*(.*)$/.exec(line);
      if (top) { field = top[1].toLowerCase(); got[field] = /^[|>][+-]?$/.test(top[2].trim()) ? '' : top[2].trim(); } else if (field && /^\s/.test(line)) got[field] = `${got[field]} ${line.trim()}`.trim();
    }
    const plain = (t) => String(t || '').replace(/^(["'])([\s\S]*)\1$/, '$2').trim();
    return got.name || got.description ? { name: plain(got.name), about: plain(got.description), guide: m[2].trim() } : null;
  }

  /** A name for the folder and for /name, from a title: "Weekly report" is weekly-report. */
  function nameFrom(title, taken = []) {
    const base = String(title || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 56).replace(/-+$/, '') || 'skill';
    let name = base;
    for (let n = 2; taken.some((t) => String(t).toLowerCase() === name); n++) name = `${base}-${n}`;
    return name;
  }

  // ── The cards ─────────────────────────────────────────────────────────

  const usedIn = (s) => lib().MODES.filter(([id]) => s.modes.includes(id)).map(([, name]) => name).join(', ');

  function card(s) {
    const badge = s.edited ? 'Changed' : '';
    return `<div class="sk-card${s.on ? '' : ' sk-off'}">
      <div class="sk-name">${esc(s.title)}${badge ? `<span class="sk-badge">${badge}</span>` : ''}</div>
      <div class="sk-about">${esc(s.about)}</div>
      <div class="sk-where">${esc(usedIn(s))}</div>
      <div class="sk-foot">
        <label class="sk-switch"><input type="checkbox" class="check-box" data-skill-on="${esc(s.name)}"${s.on ? ' checked' : ''} aria-label="Use ${esc(s.title)}" />${s.on ? 'On' : 'Off'}</label>
        ${s.from === 'project' ? '' : `<button class="ghost set-btn" type="button" data-skill-edit="${esc(s.name)}">Edit</button>`}
      </div>
    </div>`;
  }
  const tile = (what, title, about) => `<button type="button" class="sk-card sk-add" data-skill-add="${what}"><span class="sk-name">${title}</span><span class="sk-about">${about}</span></button>`;

  function draw() {
    const L = lib(), all = L.all();
    by('cdrSetSkills').checked = L.on();
    by('skList').classList.toggle('sk-all-off', !L.on());
    by('skOwn').innerHTML = all.filter((s) => s.from === 'own').map(card).join('');
    by('skAdd').innerHTML = tile('new', 'New skill', 'Write one here, a step to a line.')
      + tile('folder', 'Add a folder', 'One you downloaded or made, with a SKILL.md in it.')
      + tile('paste', 'Paste a guide', 'The text of a SKILL.md, or steps from anywhere.');
    by('skApp').innerHTML = all.filter((s) => s.from === 'app').map(card).join('');
    by('skProject').innerHTML = project.map((s) => card({ ...s, title: s.title || s.name, modes: ['code'], from: 'project', on: L.isOn(s.name) })).join('');
    by('skProjectHead').hidden = !project.length;
  }

  async function refresh() {
    if (!lib() || !by('skList')) return;
    if (!open) show(null);
    draw();
    await lib().refresh();
    try { project = (await files().list()).filter((s) => !s.own); } catch { project = []; }
    draw();
  }

  // ── The editor ────────────────────────────────────────────────────────

  const note = (text, bad = false) => { const n = by('skNote'); n.textContent = text || ''; n.classList.toggle('sk-bad', bad); };
  /** Lines of a guide that speak to AI systems rather than say how the work is done. */
  const speaking = (text) => (window.HCSources ? String(text || '').split('\n').filter((l) => window.HCSources.speaksToModel(l)).length : 0);

  function show(what) {
    open = what;
    by('skList').hidden = !!what;
    by('skEdit').hidden = !what;
    if (!what) return;
    const s = what.skill;
    by('skTitle').value = s.title || '';
    by('skAbout').value = s.about || '';
    by('skWords').value = s.words || '';
    by('skGuide').value = s.guide || '';
    by('skModes').innerHTML = lib().MODES.map(([id, name]) => `<label class="sk-mode"><input type="checkbox" class="check-box" value="${id}"${s.modes.includes(id) ? ' checked' : ''} />${name}</label>`).join('');
    by('skPutBack').hidden = !(s.from === 'app' && s.edited);
    by('skDelete').hidden = !(s.from === 'own' && !what.fresh);
    by('skDelete').textContent = 'Delete';
    by('skSave').textContent = what.others ? 'Save and use' : 'Save';
    sayName();
    note(what.say || '');
    by('skEdit').closest('.settings-pane')?.scrollTo?.(0, 0);
    by(what.paste ? 'skGuide' : 'skTitle').focus();
  }

  const nameNow = () => (open.skill.name || nameFrom(by('skTitle').value, lib().all().map((s) => s.name)));
  function sayName() { by('skName').textContent = by('skTitle').value.trim() || open.skill.name ? `Ask for it by typing /${nameNow()}` : ''; }

  const OTHERS = 'Someone else wrote this, and a model will follow it. Read it through, choose where it is used, then save. Until then it is off.';
  const othersSay = (guide) => { const n = speaking(guide); return n ? `${OTHERS} ${n === 1 ? 'One line speaks' : `${n} lines speak`} to AI systems directly: look at ${n === 1 ? 'it' : 'them'} first.` : OTHERS; };

  async function edit(name, extra = {}) {
    const s = lib().find(name);
    if (!s) return;
    let skill = s;
    if (s.from === 'own') {
      try { const f = await files().read(name); skill = { ...s, ...f, title: f.title || s.title, modes: lib().modesOf(f.modes) }; } catch (e) { say(why(e)); return; }
    }
    show({ skill, was: s.name, ...extra, say: extra.others ? othersSay(skill.guide) : skill.beside ? `${skill.beside === 1 ? 'One file lies' : `${skill.beside} files lie`} beside this guide in its folder. They are kept as they are.` : '' });
  }

  /** Said over the list, where there is no editor to say it in. */
  const say = (text) => { by('skSaid').textContent = text || ''; };

  async function add(what) {
    say('');
    if (lib().all().filter((s) => s.from === 'own').length >= MOST_OWN) { say(`You have ${MOST_OWN} skills, which is the most. Delete one first.`); return; }
    if (what === 'folder') {
      try {
        const name = await files().addFolder();
        if (!name) return;
        lib().switchOne(name, false);
        await lib().refresh();
        await edit(name, { others: true });
      } catch (e) { say(why(e)); }
      return;
    }
    show({ fresh: true, was: null, paste: what === 'paste', skill: { name: '', title: '', about: '', words: '', guide: '', modes: NEW_MODES, from: 'own' },
      say: what === 'paste' ? 'Paste it into Steps. When it begins with a name and a description, those are filled in for you.' : '' });
  }

  function pasted() {
    const got = open && open.fresh && fromPasted(by('skGuide').value);
    if (!got) return;
    by('skGuide').value = got.guide;
    if (!by('skTitle').value.trim()) by('skTitle').value = got.name;
    if (!by('skAbout').value.trim()) by('skAbout').value = got.about;
    open.others = true;
    by('skSave').textContent = 'Save and use';
    sayName();
    note(othersSay(got.guide));
  }

  async function save() {
    const value = (id) => by(id).value.trim();
    const modes = [...by('skModes').querySelectorAll('input')].filter((b) => b.checked).map((b) => b.value);
    const skill = { name: nameNow(), title: value('skTitle'), about: value('skAbout'), words: value('skWords'), modes: modes.join(' '), guide: value('skGuide') };
    const missing = [!skill.title && 'a name', !skill.about && 'when to use it', !skill.guide && 'its steps', !modes.length && 'where it is used'].filter(Boolean);
    if (missing.length) { note(`It still needs ${missing.join(', ').replace(/, ([^,]*)$/, ' and $1')}.`, true); return; }
    by('skSave').disabled = true;
    try {
      if (open.skill.from === 'app') { if (!lib().edit(open.skill.name, skill)) throw new Error('It could not be kept on this computer.'); } else await files().write(skill, open.was);
      if (open.others) lib().switchOne(skill.name, true);
      show(null);
      await refresh();
    } catch (e) { note(why(e), true); } finally { by('skSave').disabled = false; }
  }

  async function remove() {
    const b = by('skDelete');
    if (b.textContent === 'Delete') { b.textContent = 'Press again to delete'; return; }
    try {
      const where = await files().remove(open.was);
      lib().switchOne(open.was, true);   // a new one of the same name is not born switched off
      show(null);
      await refresh();
      say(`Deleted. Its folder was moved to ${where}, in case you want it back.`);
    } catch (e) { note(why(e), true); }
  }

  // ── What is clicked ───────────────────────────────────────────────────

  function start() {
    const pane = by('skillsPane');
    if (!pane || !lib()) return;
    by('cdrSetSkills').addEventListener('change', (e) => { window.HCCodeSkills?.switchOn(e.target.checked); draw(); });
    pane.addEventListener('change', (e) => { const name = e.target.dataset?.skillOn; if (name) { lib().switchOne(name, e.target.checked); draw(); } });
    pane.addEventListener('click', (e) => {
      const b = e.target.closest?.('[data-skill-edit],[data-skill-add]');
      if (b) { say(''); if (b.dataset.skillEdit) edit(b.dataset.skillEdit); else add(b.dataset.skillAdd); }
    });
    by('skTitle').addEventListener('input', sayName);
    by('skGuide').addEventListener('input', pasted);
    by('skSave').addEventListener('click', save);
    by('skDelete').addEventListener('click', remove);
    for (const id of ['skBack', 'skCancel']) by(id).addEventListener('click', () => { show(null); draw(); });
    by('skPutBack').addEventListener('click', () => { lib().putBack(open.skill.name); show(null); draw(); });
    by('skReveal').addEventListener('click', () => files().reveal().catch((e) => say(why(e))));
    draw();
  }
  start();

  window.HCSkillsPane = { refresh, fromPasted, nameFrom };
})();
