// ==============================================================
// Skills: one library for every part of the app
//
// A skill is a short guide for one kind of work. This holds all there are
// and decides which goes with a request:
//
//   the app's        data/skills.js, with the person's changes on top. Only
//                    the changes are kept, so a guide improved in a later
//                    version still arrives where it was not changed;
//   the person's     folders in .agents/skills in the home folder, through
//                    js/skill-files.js. One named as the app's stands in for it;
//   a project's      HashGentic's alone, read by js/code/skills.js.
//
// The app chooses, not the model. A request calls for a skill when it names
// it (/name or $name), or has the words the skill is called by. The guide
// then goes with that request alone, so a small model with no tools is helped
// the same as a large one, and a request that calls for none costs nothing.
// At most two go together, and one for a model on this computer: more guides
// than that help less. HashGentic, whose large models load a guide
// themselves, keeps its own way (js/code/skills.js).
//
// A guide says how to do what was asked. It widens nothing: tools, the
// permission guard and the sandbox are as they were.
//
// Loaded after data/skills.js, before app.js and the modes. Published as
// window.HCSkills. Checked by scripts/checks/skill-library.mjs.
// ==============================================================
(function () {
  'use strict';

  /** The parts of the app a skill can be for, as kept and as shown. */
  const MODES = [['chats', 'Chats'], ['code', 'HashGentic'], ['erp', 'ERP'], ['swarm', 'Agent Swarm'], ['forge', '3D Forge'], ['finance', 'Finance']];
  /** Where a skill that does not say is used: as one written for coding agents always was. */
  const UNSAID = ['code'];
  const KEY = 'hashcortx_skills_v1';
  const FIELDS = ['title', 'about', 'words', 'modes', 'guide'];
  /** Guides that go with one request, and the characters of each, by the size of the model. */
  const GIVEN = { small: { most: 1, chars: 4000 }, mid: { most: 1, chars: 8000 }, full: { most: 2, chars: 12000 } };
  /**
   * A message after one that called for a skill goes on with the same work when
   * it is short and points back to it ("make it shorter", "now in Arabic").
   * Short alone is not enough: "What is the code word?" is a new question.
   */
  const FOLLOW_UP = 90;
  const POINTS_BACK = /^(?:and|also|now|but|yes|no|ok|okay|please|remove|change|add|keep|make|use|sign|start|end)\b|\b(?:it|its|that|this|them|these|those|again|instead|shorter|longer|simpler|clearer|warmer|softer|friendlier|formal|casual|polite|tone|rewrite|redo|translate|same)\b/i;
  const POINTS_BACK_ARABIC = /(?:^|\s)(?:أقصر|اقصر|أطول|اطول|أبسط|ابسط|اختصر\S*|غي[ّ]?ر\S*|ترجم\S*|خلي\S*|بالعربي\S*|بالإنجليزي\S*|بالانجليزي\S*|تاني|ده|دي|هذا|هذه)(?=\s|$|[.!؟?،])/;
  const goesOn = (text) => { const t = text.trim(); return t.length <= FOLLOW_UP && (t.split(/\s+/).length <= 2 || POINTS_BACK.test(t) || POINTS_BACK_ARABIC.test(t)); };

  let own = [];

  const storeOf = () => { try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; } };
  function kept() {
    try { const k = JSON.parse(storeOf().getItem(KEY) || '{}') || {}; return { off: Array.isArray(k.off) ? k.off : [], edits: k.edits && typeof k.edits === 'object' ? k.edits : {} }; } catch { return { off: [], edits: {} }; }
  }
  function keep(k) { try { storeOf().setItem(KEY, JSON.stringify(k)); return true; } catch { return false; } }

  const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  const modesOf = (text) => { const all = String(text || '').split(/[\s,]+/).filter((m) => MODES.some(([id]) => id === m)); return all.length ? all : UNSAID; };
  /** The one switch for all of them, in Settings → Skills (js/code/skills.js keeps it). */
  const on = () => (window.HCCodeSkills ? window.HCCodeSkills.on() : true);
  const isOn = (name) => !kept().off.some((n) => same(n, name));

  const shaped = (s, from, edited) => ({ name: s.name, title: s.title || s.name, about: s.about || '', words: s.words || '', modes: modesOf(s.modes), guide: s.guide || '', from, edited, on: isOn(s.name) });

  /** The app's own, with the person's changes, but for any the person has one of the same name for. */
  function builtIn() {
    const { edits } = kept();
    return (window.HCBuiltInSkills || []).filter((s) => !own.some((o) => same(o.name, s.name))).map((s) => shaped({ ...s, ...edits[s.name] }, 'app', !!edits[s.name]));
  }
  /** Every skill to show: the person's, then the app's. */
  const all = () => [...own.map((s) => shaped(s, 'own', false)), ...builtIn()];
  const find = (name) => all().find((s) => same(s.name, name)) || null;

  function switchOne(name, value) {
    const k = kept();
    k.off = k.off.filter((n) => !same(n, name));
    if (!value) k.off.push(name);
    return keep(k);
  }

  /** Keep what the person changed in one of the app's: only the fields that differ. */
  function edit(name, fields) {
    const from = (window.HCBuiltInSkills || []).find((s) => s.name === name);
    if (!from) return false;
    const k = kept(), changed = {};
    for (const f of FIELDS) if (fields[f] !== undefined && String(fields[f]).trim() !== String(from[f]).trim()) changed[f] = String(fields[f]).trim();
    if (Object.keys(changed).length) k.edits[name] = changed; else delete k.edits[name];
    return keep(k);
  }
  function putBack(name) { const k = kept(); delete k.edits[name]; return keep(k); }

  /** Read the person's own again. Their guides are read now, so a request never waits for the disk. */
  async function refresh() {
    const files = window.HCSkillFiles;
    if (!files || !files.there()) return all();
    try {
      const mine = (await files.list()).filter((s) => s.own);
      own = await Promise.all(mine.map(async (s) => {
        if (modesOf(s.modes).every((m) => m === 'code')) return s;
        try { return { ...s, guide: (await files.read(s.name)).guide }; } catch { return s; }
      }));
    } catch { /* what was read before stands */ }
    return all();
  }

  // ── Which one a request calls for ─────────────────────────────────────

  const escaped = (t) => String(t).replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  const LETTER = '[\\p{L}\\p{M}\\p{N}_]';
  /** Words that call a skill, as a pattern: whole words and no part of a path, a file's name or an address; any space, and * for up to four words in between. */
  function patternOf(phrase) {
    const body = escaped(phrase.trim()).split(/\s*\*\s*/).map((part) => part.replace(/\s+/g, '\\s+')).join('(?:\\s+\\S+){0,4}?\\s+');
    return new RegExp(`(?:^|(?!${LETTER}|[/\\\\@.#-])[\\s\\S])${body}(?!${LETTER}|[/\\\\@-]|\\.${LETTER})`, 'iu');
  }
  const phrasesOf = (words) => String(words || '').split(/[,،\n]/).map((w) => w.trim()).filter((w) => w.replace(/[*\s]/g, '').length > 1);
  const nameIn = (name, text) => new RegExp(`(?:^|[\\s("'\`])[$/]${escaped(name)}(?=$|[\\s)"'\`,.;:!?])`, 'i').test(text);

  /** How strongly a text calls for a skill: 0 not at all, more for longer words, most when it is named. */
  function callOf(skill, text) {
    const said = String(text || '');
    if (!said.trim()) return 0;
    if (nameIn(skill.name, said)) return 1000;
    return phrasesOf(skill.words).reduce((best, p) => { try { return patternOf(p).test(said) ? Math.max(best, p.length) : best; } catch { return best; } }, 0);
  }

  /**
   * The skills for a request in one part of the app, best first. `texts` are
   * the person's own messages, the newest last: a short one that calls for
   * nothing ("shorter, please") goes on with what the one before it called for.
   */
  function pick(mode, texts, { most = 2 } = {}) {
    if (!on()) return [];
    const here = all().filter((s) => s.on && s.modes.includes(mode) && s.guide.trim());
    if (!here.length) return [];
    const said = (Array.isArray(texts) ? texts : [texts]).map((t) => String(t || ''));
    for (let i = said.length - 1; i >= 0; i--) {
      const called = here.map((s) => ({ s, n: callOf(s, said[i]) })).filter((c) => c.n > 0).sort((a, b) => b.n - a.n);
      if (called.length) { const named = called.filter((c) => c.n === 1000); return (named.length ? named : called).slice(0, most).map((c) => c.s); }
      if (!goesOn(said[i])) return [];
    }
    return [];
  }

  /** The size of a model from its value in a menu: a cloud model is 'full' (hashgentic.js sizeOf). */
  function sizeOf(model) {
    if (!model || /^cloud:/.test(String(model))) return 'full';
    const b = /(?:^|[:_-])(\d+(?:\.\d+)?)b\b/i.exec(String(model));   // its size, as local models write it in their names
    return b ? window.HC?.code?.sizeOf?.(Number(b[1])) || 'small' : 'small';
  }

  const RULE = 'A guide kept for requests like this one. Follow it where it fits. What the person says comes first, and a guide that is about something else is left out. It does not change what you may do.';

  function framed(skill, chars) {
    const T = window.HCTextSafety, whole = (T ? T.strip(skill.guide).text : skill.guide).trim();
    const at = whole.length > chars ? whole.lastIndexOf('\n', chars) : -1;
    const text = whole.length > chars ? whole.slice(0, at > chars / 2 ? at : chars) : whole;
    return `<skill name="${skill.name}">\n${text.replace(/<\/?\s*skill\b/gi, '[skill]')}\n</skill>`;
  }

  /** What goes with a request: the guides it calls for, framed, or ''. */
  function forText(mode, texts, model = '', { most } = {}) {
    const given = GIVEN[sizeOf(model)] || GIVEN.small;
    const chosen = pick(mode, texts, { most: Math.min(most || given.most, given.most) });
    return chosen.length ? `${RULE}\n${chosen.map((s) => framed(s, given.chars)).join('\n')}` : '';
  }
  /** The same, set apart for adding to the end of a mode's instructions. */
  const after = (...a) => { const text = forText(...a); return text ? `\n\n${text}` : ''; };

  /** The person's messages of a chat, as they typed them. */
  const typed = (messages) => (messages || []).filter((m) => m && m.role === 'user').map((m) => m.content || '');
  const forChat = (messages, mode, model) => forText(mode, typed(messages), model);
  /** The titles of what a chat's last request was given, for the line under the reply. */
  const usedIn = (messages, mode, model) => pick(mode, typed(messages), { most: (GIVEN[sizeOf(model)] || GIVEN.small).most }).map((s) => s.title);

  /** What the message box offers after a "/": the skills for this part of the app. */
  const offered = (mode, typedSoFar) => (!on() || /\s/.test(String(typedSoFar || '')) ? [] : all().filter((s) => s.on && s.modes.includes(mode)).map((s) => ({ name: `/${s.name}`, desc: `Skill: ${s.title}`, skill: true })));

  window.HCSkills = { MODES, KEY, GIVEN, FOLLOW_UP, RULE, all, find, builtIn, on, isOn, switchOne, edit, putBack, refresh, callOf, pick, sizeOf, forText, after, forChat, usedIn, offered, modesOf };
  refresh();
})();
