// ==============================================================
// Films: motion graphics HashGentic makes from a page it writes
//
// Asked for a short film, an animated title or a GIF, a coding agent has the
// one skill it needs, writing a page that draws, and no way to see it move or
// hand it over. Three tools give it that:
//
//   film_guide    how a film is made, a chapter at a time, and the page a new
//                 one begins from; what the last films used, and whether a plan
//                 repeats one (js/code/film-memory.js)
//   film_render   chosen frames shown to the model with checks (stills), a
//                 quick movie (preview), and the finished file (final)
//   film_score    music and sound effects from notes the model writes
//
// They are offered only to a conversation in which the person asked for a
// film, and to a model at full size: every tool offered costs a model some of
// its accuracy, and a page with a video on it is not a film. The page itself is
// written with write_file, so the permission mode, Keep and Undo hold for it as
// for any file. The drawing is done natively, in a hidden browser that reaches
// nothing but the film's own folder (src-tauri/src/film).
//
// Loaded after platform/tauri/hashgentic.js, before the Coder mode.
// Published as window.HCCodeFilm. Checked by scripts/checks/code-film.mjs.
// ==============================================================
(function () {
  'use strict';

  const CHAPTERS = ['start', 'ideas', 'hook', 'kit', 'brief', 'direction', 'banned', 'timing', 'text', 'camera', '3d', 'cad', 'record', 'sound', 'formats', 'checks', 'critic',
    'product-film', 'reel', 'explainer', 'editing', 'shots', 'reference', 'music', 'sync', 'engines'];
  const FORMATS = ['landscape-1080', 'landscape-4k', 'reel', 'short', 'reel-4k', 'square', 'portrait', 'hevc', 'prores', 'prores-alpha', 'webm', 'gif', 'png'];
  const MODES = ['stills', 'preview', 'final'];
  const NAMES = ['film_guide', 'film_render', 'film_score'];
  const TRAITS = window.HCFilmMemory ? window.HCFilmMemory.TRAITS : [];

  // ── Only when asked ───────────────────────────────────────────────────

  /** Words that name the craft, whatever is said around them. */
  const CRAFT = /\bmotion[- ](?:graphics?|design)\b|\b(?:promo|teaser|explainer|launch|product|title|animated|short)[- ](?:films?|movies?|videos?|trailers?|reels?)\b|\b(?:films?|movies?|videos?)\s+(?:trailer|teaser|intro|outro)\b|\btitle sequence\b|\blower thirds?\b|\banimated gifs?\b/i;
  /** A film asked to be made: a word for making, then the film, with no page, player or program between them. */
  const MAKE = /\b(?:make|create|produce|render|generate|animate|design|build|export|turn|do|need|want)\b([^.!?\n]{0,80}?)\b(?:films?|movies?|videos?|trailers?|teasers?|reels?|gifs?|mp4|\d+[- ]?(?:s|secs?|seconds?|minutes?|mins?)[- ]animations?)\b(?!\s*(?:-|(?:tags?|elements?|backgrounds?|players?|pages?|sites?|websites?|apps?|galler(?:y|ies)|sections?|embeds?|uploads?|uploaders?|calls?|chats?|games?|links?|urls?|files?|formats?|streams?|streaming|downloads?|downloaders?|converters?|editors?|cards?|lists?|grids?|thumbnails?|components?|platforms?|stores?|librar(?:y|ies)|databases?|catalogues?|catalogs?|APIs?|ratings?|reviews?|tickets?|rentals?|conferenc\w*)\b))/ig;
  /** What stands between the two when it is a page or a program that is made, which only holds a film. */
  const HOLDS = /\b(?:sites?|websites?|web ?pages?|pages?|apps?|applications?|components?|sections?|heroes|hero|players?|gallery|scripts?|functions?|servers?|tools?|bots?|forms?|buttons?|modals?|plugins?|extensions?|dashboards?|tests?|classes|class|cli|programs?|endpoints?|downloaders?|converters?|play|plays|embed\w*|upload\w*|download\w*|convert\w*|stream\w*|fix\w*)\b/i;

  /** Whether the text of a request asks for a film to be made. */
  function wanted(text) {
    const t = String(text || '');
    for (const m of t.matchAll(MAKE)) if (!HOLDS.test(m[1])) return true;
    const craft = CRAFT.exec(t);
    return !!craft && !/\b(?:background|player|embed|autoplay|gallery|section|page|site|website)\b/i.test(t.slice(craft.index + craft[0].length, craft.index + craft[0].length + 24));
  }

  /** The text of what the person sent, never the app's own notes or the pictures an agent opened. */
  const personsTexts = (messages) => (Array.isArray(messages) ? messages : []).filter((m) => m && m.role === 'user' && !m.note && !m.opened)
    .map((m) => (typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join(' ') : ''));

  /** Whether this conversation is about a film: the person asked for one, or one was already being made. */
  function asked(messages) {
    if (personsTexts(messages).some(wanted)) return true;
    return (Array.isArray(messages) ? messages : []).some((m) => m && m.role === 'assistant' && Array.isArray(m.tool_calls)
      && m.tool_calls.some((c) => NAMES.includes((c && c.function && c.function.name) || (c && c.name))));
  }

  /** Whether a tool is offered to this run: the film tools only where they are of use, a conversation about a film and a model at full size; any other always. */
  function only(size, messages) {
    const film = size === 'full' && asked(messages);
    return (t) => film || !NAMES.includes(t.function ? t.function.name : t.name);
  }

  /** Whether a page is a film's: it draws an instant it is asked for, and is no page of a site. */
  const isFilm = (html) => /\bwindow\s*\.\s*__film\s*=/.test(String(html || ''));

  // ── Reading a call ────────────────────────────────────────────────────

  const slash = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const root = () => window.HC?.guard?.projectRoot?.() || '';
  const full = (p) => (window.HCCodePaths ? window.HCCodePaths.fromRoot(String(p), root()) : String(p));
  const key = () => window.HC?.code?.shellCancelKey || null;
  /** A value a model may have written as JSON inside a string. */
  function parsed(value, name) {
    if (typeof value !== 'string') return value;
    try { return JSON.parse(value); } catch { throw new Error(`${name} could not be read: it is not whole JSON. Write it again.`); }
  }
  const numbers = (list, name) => {
    const got = parsed(list, name);
    if (!Array.isArray(got) || got.some((n) => typeof n !== 'number' || !Number.isFinite(n))) throw new Error(`${name} is a list of numbers, such as [0, 1.5].`);
    return got;
  };

  /** The folder a film tool was given, whole, with nothing but a film in it: never the project itself. */
  function folder(tool, dir) {
    if (!root()) throw new Error(`${tool} was not run: a film is kept in a folder of the open project, and none is open. Ask the person to open one.`);
    if (!String(dir || '').trim()) throw new Error(`${tool} was not run: it needs dir, a folder of the project that holds the film alone, such as film.`);
    const at = full(dir);
    if (slash(at) === slash(root())) throw new Error(`${tool} was not run: dir is the whole project. Keep the film in a folder of its own, such as film.`);
    return at;
  }

  /** The native arguments for looking at a film, or for making it, from what the model gave. */
  function plan(a) {
    if (!MODES.includes(a.mode)) throw new Error(`film_render was not run: mode is one of ${MODES.join(', ')}.`);
    const dir = folder('film_render', a.dir);
    const fps = a.fps == null ? 30 : Number(a.fps);
    if (![24, 30, 60].includes(fps)) throw new Error('film_render was not run: fps is 24, 30 or 60.');
    const format = a.mode === 'preview' ? 'phone-preview' : String(a.format || 'landscape-1080');
    if (a.mode !== 'preview' && !FORMATS.includes(format)) throw new Error(`film_render was not run: format is one of ${FORMATS.join(', ')}.`);
    if (a.mode === 'stills') {
      const times = a.times == null ? [] : numbers(a.times, 'times');
      if (times.length && a.cut_page != null) throw new Error('film_render was not run: give times or cut_page, not both.');
      const expected = a.expected == null || a.expected === '' ? null : parsed(a.expected, 'expected');
      if (expected && !times.length) throw new Error('film_render was not run: expected is checked at times, so give times too.');
      return { mode: 'stills', args: { folder: dir, format, fps, times, cutPage: times.length ? null : Math.max(1, Math.floor(Number(a.cut_page) || 1)), expected } };
    }
    let frames = a.frames == null ? null : numbers(a.frames, 'frames');
    if (frames && !frames.length) frames = null;
    if (frames && !(frames.length === 2 && frames.every((n) => Number.isInteger(n) && n >= 0) && frames[1] > frames[0])) throw new Error('film_render was not run: frames is [first, end], the end not included, such as [0, 60].');
    if (a.audio && ['gif', 'png'].includes(format)) throw new Error('film_render was not run: a GIF or a folder of pictures carries no sound. Leave audio out, or choose a movie format.');
    const name = String(a.name || '').trim() || (a.mode === 'preview' ? 'preview' : 'film');
    return { mode: a.mode, args: { folder: dir, name, format, fps, audio: a.audio ? full(a.audio) : null, frames, motionBlur: a.motion_blur === true } };
  }

  /** A score as the native side reads it: marks written as a list become names and seconds. */
  function scoreOf(value) {
    const s = parsed(value, 'score');
    if (!s || typeof s !== 'object' || Array.isArray(s)) throw new Error('film_score was not run: it needs score, with seconds, bpm and notes. film_guide chapter music has a whole example.');
    if (!Array.isArray(s.marks)) return s;
    const marks = {};
    for (const m of s.marks) {
      if (!m || !String(m.name || '').trim() || typeof m.at !== 'number') throw new Error('film_score was not run: each mark has a name and at, in seconds.');
      marks[String(m.name)] = m.at;
    }
    return { ...s, marks };
  }

  // ── What a look and a film say beside their pictures ──────────────────

  const memory = () => window.HCFilmMemory;
  /** The colours last seen of each film, for the memory once it is made. */
  const seenColours = new Map();
  const minutes = (s) => (s < 50 ? `${Math.max(5, Math.round(s / 5) * 5)} seconds` : s < 90 ? 'a minute' : `${Math.round(s / 60)} minutes`);

  /** About how long the finished film takes to draw, from what one frame took: pages are drawn one at a time here and up to four at once there. */
  function estimateOf(look, fps) {
    if (!(look.frame_ms > 0) || !(look.seconds > 0)) return '';
    const s = (look.seconds * fps * look.frame_ms) / 1000;
    return `The whole film at this size and ${fps} frames a second takes about ${minutes(s / 2)} to draw, four times that with motion_blur. Tell the person when it is more than a few minutes.`;
  }
  /** What is left of a render, once a tenth of it says how fast it goes. */
  const leftOf = (done, total, ms) => (done > 0 && total > done && ms > 3000 ? ` · about ${minutes(((ms / done) * (total - done)) / 1000)} left` : '');

  // ── Running one ───────────────────────────────────────────────────────

  const short = (p) => (window.HCCodePaths ? window.HCCodePaths.relativeFromRoot(p, root()) : p);

  async function stills(args) {
    const HC = window.HC;
    if (!(await HC.guard.request('read', args.folder, 'Looking at the film'))) throw await HC.code.refused('read', args.folder);
    const look = await HC.invoke('film_stills', { ...args, cancelKey: key() });
    for (const p of look.pictures) HC.code.pendingVision.push({ path: args.folder, name: `the film at ${p.time.toFixed(2)} s`, base64: p.base64 });
    const palette = Array.isArray(look.palette) && look.palette.length ? look.palette : null;
    if (palette) { seenColours.delete(args.folder); seenColours.set(args.folder, palette); if (seenColours.size > 8) seenColours.delete(seenColours.keys().next().value); }
    const alike = palette && memory() ? memory().coloursLike(palette, args.folder) : '', takes = estimateOf(look, args.fps);
    return JSON.stringify({
      ok: true, times: look.pictures.map((p) => Number(p.time.toFixed(3))), review: look.review, ...(alike ? { colours: alike } : {}), ...(takes ? { time: takes } : {}),
      note: 'These frames are attached, in this order, and you can see them from your next message onward. Judge what is in them. If you cannot see pictures, go by the review, and say that nobody has looked at the film yet.',
    });
  }

  async function make(mode, args) {
    const HC = window.HC, Channel = window.__TAURI__?.core?.Channel;
    if (!Channel) throw new Error('A film can be made only in the desktop app.');
    const label = `film ${mode} · ${short(args.folder)} · ${args.format} at ${args.fps} frames a second`;
    HC.code.leaveAlone?.(args.folder);
    if (!(await HC.guard.request('write', `${args.folder}/${args.name}`, `Making a new film file (${args.format})`))) throw await HC.code.refused('write', args.folder);
    if (args.audio && !(await HC.guard.request('read', args.audio, 'The film\'s sound'))) throw await HC.code.refused('read', args.audio);
    const say = (data, kind = 'stdout') => { try { HC.code.onShellChunk?.({ kind, data }, label); } catch { /* a sink must never break a run */ } };
    const began = Date.now();
    let tenth = -1;
    const onProgress = new Channel();
    onProgress.onmessage = (p) => {
      const now = p && p.total ? Math.floor((10 * p.done) / p.total) : 0;
      if (now > tenth) { tenth = now; say(`${now * 10}% · ${p.done} of ${p.total} frames${leftOf(p.done, p.total, Date.now() - began)}`); }
    };
    const made = await HC.invoke('film_export', { ...args, cancelKey: key(), onProgress });
    say(`Made ${short(made.path)}`);
    const { watched = [], ...file } = made;
    let remembered = true;
    if (mode === 'final' && !args.frames && memory()) remembered = memory().keep(args.folder, { done: true, priv: !!window.HCCodeOutward?.isPrivate(root()), ...(seenColours.has(args.folder) ? { palette: seenColours.get(args.folder) } : {}) });
    return JSON.stringify({ ok: true, ...file, path: short(made.path), sound: !!args.audio, ...(watched.length ? { frames_show: watched } : {}),
      note: `Tell the person where the file is, its length and its size. ${watched.length ? 'Tell them what frames_show says, and offer to mend it unless it was meant. ' : ''}It has not been watched: say so, and what you looked at in stills.${remembered ? '' : ' It is not remembered, so the next film may repeat it: call film_guide chapter ideas with dir and its traits.'}` });
  }

  async function render(p) {
    const { mode, args } = plan(p || {});
    return mode === 'stills' ? stills(args) : make(mode, args);
  }

  async function guide(p) {
    const chapter = String((p && p.chapter) || 'start').trim().toLowerCase();
    if (!CHAPTERS.includes(chapter)) throw new Error(`film_guide has no chapter ${chapter}. They are: ${CHAPTERS.join(', ')}.`);
    const take = Math.floor(Number(p && p.take));
    if (chapter === 'ideas' && p && p.traits) return judged(p);
    const text = await window.HC.invoke('film_guide', { chapter, brief: (p && p.brief) || null, take: take > 0 ? take : null });
    const used = (chapter === 'start' || chapter === 'ideas') && memory() ? memory().spent(p && p.dir && root() ? full(p.dir) : '') : '';
    return used ? `${text}\n\n${used}` : text;
  }

  /** A plan, or a film described by who looked at it, held against the last films. */
  function judged(p) {
    const M = memory(), traits = M.traitsOf(parsed(p.traits, 'traits')), dir = folder('film_guide', p.dir);
    const had = M.planned(dir), again = M.repeats(traits, dir);
    M.keep(dir, { traits, done: !!(had && had.done) });
    return again.length
      ? `${again.join('\n')}\nChange those parts in what the film is, not only in the words for them, and call this again. When the person asked for the same look, go on as it is.`
      : 'It repeats none of the last films. Go on.';
  }

  async function score(p) {
    const HC = window.HC, a = p || {};
    const dir = folder('film_score', a.dir);
    const written = scoreOf(a.score);
    HC.code.leaveAlone?.(dir);
    if (!(await HC.guard.request('write', dir, 'Writing the film\'s music'))) throw await HC.code.refused('write', dir);
    const mix = await HC.invoke('film_score', { folder: dir, score: written });
    return JSON.stringify({ ok: true, audio: short(mix.path), loudness: Number(mix.loudness.toFixed(1)), peak: Number(mix.peak.toFixed(1)), note: 'Pass audio to film_render. It has not been listened to: say so.' });
  }

  /** The words a step is listed by. */
  function stepLine(name, a) {
    const o = a || {};
    if (name === 'film_guide') return String(o.chapter || 'start');
    return [name === 'film_render' ? o.mode : '', short(String(o.dir || ''))].filter(Boolean).join(' · ');
  }

  // ── The tools ─────────────────────────────────────────────────────────

  const NOTE = { type: 'array', items: { type: 'object', properties: {
    voice: { type: 'string', enum: ['sine', 'triangle', 'saw', 'pluck', 'kick', 'noise'], description: 'The instrument' },
    midi: { type: 'number', description: 'Pitch, 60 is middle C' }, beat: { type: 'number', description: 'When it starts, in beats' }, beats: { type: 'number', description: 'How long it lasts, in beats' },
    gain: { type: 'number', description: '0 to 1; low for layers' }, pan: { type: 'number', description: '-1 left to 1 right' },
  } } };
  const CHORDS = { type: 'array', items: { type: 'array', items: { type: 'integer' } }, description: 'Chords as lists of pitches, one after another' };

  const TOOLS = [
    {
      name: 'film_guide',
      description: 'How to make a film, motion graphics or an animated GIF here, one chapter at a time. Read chapter start before anything else for a new film: it gives the page to begin from and, with brief, a direction for it. Then kit, and the others as you need them.',
      parameters: {
        chapter: { type: 'string', enum: CHAPTERS, description: 'The chapter to read.' },
        brief: { type: 'string', description: 'For start: what the film shows, its subject, mood and colour, in a sentence or two.' },
        take: { type: 'integer', description: 'For start: 2 or more for a different direction on the same brief.' },
        dir: { type: 'string', description: 'For ideas with traits: the film\'s folder, such as film.' },
        ...(TRAITS.length ? { traits: { type: 'object', description: 'For ideas: the film in ten traits, a few plain words each. The answer says what repeats an earlier film.', properties: Object.fromEntries(TRAITS.map((t) => [t, { type: 'string' }])) } } : {}),
      },
      optional: ['brief', 'take', 'dir', 'traits'],
      fn: guide,
    },
    {
      name: 'film_render',
      description: 'Look at a film or make its file, from the page you wrote as index.html in a folder that holds the film alone (film_guide chapter start). mode stills draws chosen seconds (times), or the frames around each cut (cut_page), shows them to you and checks them: this is how a film is looked at, so the rule against opening a page does not hold here. mode preview makes a small movie quickly; final makes the finished one. Look at stills and mend what they show before a preview, and make a final one only when the person wants it. Nothing from the web loads in a film. Each file is a new one beside the page; nothing is written over.',
      parameters: {
        dir: 'Absolute path of the film\'s folder',
        mode: { type: 'string', enum: MODES, description: 'stills to look, preview for a quick movie, final for the finished file.' },
        times: { type: 'array', items: { type: 'number' }, description: 'For stills: up to twelve times in seconds.' },
        cut_page: { type: 'integer', description: 'For stills, in place of times: 1 for the frames around the first three cuts, 2 for the next three.' },
        expected: { type: 'string', description: 'For stills with times: as JSON, a list of what state(t) should hold at each time, such as [{"count":0},{"count":3}].' },
        format: { type: 'string', enum: FORMATS, description: 'For stills and final: landscape-1080 unless given. gif and png need nothing installed; a movie needs FFmpeg.' },
        fps: { type: 'integer', description: '24, 30 or 60; 30 unless given.' },
        name: { type: 'string', description: 'For preview and final: the file\'s name, without its ending.' },
        audio: { type: 'string', description: 'For preview and final: a WAV file of the project, such as the mix.wav film_score made.' },
        frames: { type: 'array', items: { type: 'integer' }, description: 'For preview and final: only these frames, as [first, end], the end not included.' },
        motion_blur: { type: 'boolean', description: 'For final: true for soft motion, four times slower to make.' },
      },
      optional: ['times', 'cut_page', 'expected', 'format', 'fps', 'name', 'audio', 'frames', 'motion_blur'],
      fn: render,
    },
    {
      name: 'film_score',
      description: 'Write original music and sound effects for a film from notes, as WAV files in a new folder: mix.wav is the one to pass to film_render. Read film_guide chapter music first; it has a whole example. No speech and no singing.',
      parameters: {
        dir: 'Absolute path of a new folder for the sound, inside the project, such as film/score-1',
        score: { type: 'object', description: 'The music.', required: ['seconds'], properties: {
          seconds: { type: 'number', description: 'Length, 0.4 to 120' }, bpm: { type: 'number', description: 'Beats a minute, 20 to 300' }, reverb: { type: 'number', description: '0 to 1' },
          notes: NOTE, chords: CHORDS, chord_beats: { type: 'number', description: 'How many beats each chord lasts' },
          sections: { type: 'array', description: 'Parts that start at a beat, each with its own notes and chords', items: { type: 'object', properties: { beat: { type: 'number', description: 'The beat this part starts at' }, chord_beats: { type: 'number' }, chords: CHORDS, notes: NOTE } } },
          marks: { type: 'array', description: 'Named moments of the film', items: { type: 'object', properties: { name: { type: 'string' }, at: { type: 'number', description: 'Seconds' } } } },
          hits: { type: 'array', description: 'Sounds on a mark', items: { type: 'object', properties: { mark: { type: 'string', description: 'The mark\'s name' }, voice: { type: 'string', enum: ['sine', 'triangle', 'saw', 'pluck', 'kick', 'noise'] }, midi: { type: 'number' }, gain: { type: 'number' }, seconds: { type: 'number', description: 'How long it lasts' }, offset: { type: 'number', description: 'Seconds before or after the mark' } } } },
        } },
      },
      optional: [],
      fn: score,
    },
  ];

  const HC = window.HC;
  if (HC?.code?.TOOL_DEFINITIONS && !HC.code.TOOL_DEFINITIONS.some((t) => t.name === 'film_render')) {
    for (const { optional, ...tool } of TOOLS) {
      HC.code.TOOL_DEFINITIONS.push(tool);
      HC.code.OPTIONAL_FOR[tool.name] = optional;
    }
  }

  window.HCCodeFilm = { NAMES, CHAPTERS, FORMATS, MODES, TOOLS, wanted, asked, only, isFilm, plan, scoreOf, estimateOf, leftOf, stepLine };
})();
