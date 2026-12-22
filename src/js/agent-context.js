// ==============================================================
// Agent context budgeting
//
// Decides what the model actually sees of a long agent run.
//
// WHAT STAYS WHOLE
// ----------------
// The newest tool results arrive whole: they are what the agent is reasoning
// about, and a file it has just asked to read is no use to it cut short. The
// request is never taken away, however long the run.
//
// WHAT GIVES WAY, AND WHEN
// ------------------------
// Output the agent has already acted on gives way first. An older result is
// replaced by a line saying what it was and how to see it again, the long
// arguments of the call that produced it are not repeated, and a picture it
// opened long ago is not sent again. Older requests in a long conversation
// roll into a note of what they left standing (js/run-ledger.js).
//
// All of that happens in STEPS, never one message per turn. A model reads
// a request from the start, and a provider or a model on this computer can
// reuse the work of reading everything up to the first thing that changed
// since the previous request. Hiding one more result at every turn changed
// something near the start at every turn, so the whole run was read again at
// every turn. Here a result is hidden only when the results shown pass the
// budget, and then enough of them go at once to bring what is shown down to
// half of it; by count, several at once. Between those steps each request is
// the previous one with more on the end.
//
// The rules are worked out from the messages alone, with no state kept
// between turns: the same conversation always comes out the same way, and a
// message's hidden or cut form depends only on its own content and position.
//
// Pure functions: no DOM, no storage, no network. Checked by
// scripts/checks/agent-context.mjs.
// ==============================================================

(function () {
  'use strict';

  const DEFAULTS = {
    /** Characters of tool output shown whole; past this, older results are hidden. */
    toolBudget: 60000,
    /** A step of hiding brings what is shown down to this share of the budget. */
    hideTo: 0.5,
    /** One result longer than this is cut to it, its head and tail kept. */
    maxResult: 60000,
    /** No more than this many newest results... */
    keepResults: 10,
    /** ...counting from the last step, older ones hidden this many at a time. */
    hideStep: 6,
    /** Requests kept with everything that followed them; older ones roll into a note. */
    keepRequests: 3,
    /** Older requests roll into the note this many at a time. */
    requestStep: 2,
    /** Characters past which earlier requests roll whatever the count, mid-request too; set from a known window (optionsFor). */
    rollAt: Infinity,
    /** An argument longer than this, in a call whose result is hidden, is not repeated. */
    longArgument: 300,
    /** A search inside the files shows this many lines; past it, the files and how to narrow it (js/code/search.js). */
    searchLines: 100,
    /** ...and names at most this many files. */
    searchFiles: 40,
    /** How long the note on earlier requests may be: a size js/run-ledger.js MOST names. */
    noteSize: 'full',
  };

  // ── Sized to the model ──────────────────────────────────────────────────
  //
  // How much a model is shown follows what it can use. A small model on this
  // computer reads slowly and loses the thread in a long request, so it is
  // shown the newest few results and a command's output in short; a large
  // cloud model is shown the most. `shellOutput` is how much of a command's
  // output is given before it is shortened (js/code/digest.js), and
  // `searchLines` / `searchFiles` how much of a search (js/code/search.js).
  const TIERS = {
    small: { toolBudget: 12000, maxResult: 10000, keepResults: 4, hideStep: 4, hideTo: 0.4, shellOutput: 3000, searchLines: 25, searchFiles: 12, noteSize: 'small' },
    mid: { toolBudget: 24000, maxResult: 16000, keepResults: 5, hideStep: 5, hideTo: 0.4, shellOutput: 6000, searchLines: 40, searchFiles: 20, noteSize: 'mid' },
    local: { toolBudget: 40000, maxResult: 30000, keepResults: 8, hideStep: 5, shellOutput: 12000, searchLines: 60, searchFiles: 30 },
    cloud: { toolBudget: 60000, maxResult: 60000, keepResults: 10, hideStep: 6, shellOutput: 20000, searchLines: 100, searchFiles: 40 },
  };

  /** The most characters of tool output ever shown whole, however wide the window. */
  const MOST_SHOWN = 600000;

  /**
   * The options for a model of this size ('small', 'mid' or 'full', as
   * hashgentic.js sizeOf gives it), `local` when it runs on this computer.
   *
   * A large model is sized from what it can take when `limits` says
   * (js/model-limits.js forContext: `window`, `answer` and `perMinuteIn` in
   * tokens, `charsPerToken`, and `fixed`, the characters of the instructions
   * and tools): of what it can read in one request, or in a minute where a
   * provider allows less, six tenths go to tool output, less what is sent
   * with every request, and one result may take a third of that, up to
   * twice its tier. Never less than its tier, so a model whose limits are
   * known never sees less than one whose limits are not. A small or mid
   * model on this computer keeps its tier: its window is itself chosen from
   * what it is sent (js/local-context.js).
   */
  function optionsFor(size, local, limits) {
    const tier = size === 'small' ? TIERS.small : size === 'mid' ? TIERS.mid : local ? TIERS.local : TIERS.cloud;
    const out = Object.assign({}, DEFAULTS, tier);
    if (size === 'small' || size === 'mid') return out;
    const l = limits && typeof limits === 'object' ? limits : {};
    const pos = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
    const window = pos(l.window), chars = pos(l.charsPerToken);
    if (!window || !chars) return out;
    const usable = Math.min(window - pos(l.answer), pos(l.perMinuteIn) ? pos(l.perMinuteIn) * 0.8 : Infinity);
    if (!(usable > 0)) return out;
    const toolBudget = Math.min(Math.max(Math.floor(usable * 0.6 * chars) - pos(l.fixed), out.toolBudget), MOST_SHOWN);
    const maxResult = Math.max(out.maxResult, Math.min(out.maxResult * 2, Math.floor(toolBudget / 3)));
    // Past eight and a half tenths of what it can read, earlier requests roll without waiting for a stop (compressHistory).
    return Object.assign(out, { toolBudget, maxResult, rollAt: Math.floor(usable * 0.85 * chars) });
  }

  function truncateResult(content, keep, id) {
    // Keep the head — for a file read or a directory listing that is the part
    // carrying structure. Keep a little of the tail too, because a command's
    // exit message and a compiler's final error both live at the end, and
    // dropping them turns a diagnosable failure into a mystery.
    const headLen = Math.floor(keep * 0.75);
    const tailLen = keep - headLen;
    const dropped = content.length - keep;
    const head = content.slice(0, headLen);
    const tail = tailLen > 0 ? content.slice(-tailLen) : '';
    // With the result's id, the lines left out by number, from the one the head stops in to the one the
    // tail starts in, and how to read them back (resultLines): the loop keeps every result whole.
    const lineAt = (i) => content.slice(0, i).split('\n').length;
    const how = id != null && id !== ''
      ? `: lines ${lineAt(headLen)} to ${lineAt(content.length - tailLen)} of ${content.split('\n').length}. Read them with read_file, result "${id}", start_line ${lineAt(headLen)}, end_line ${lineAt(content.length - tailLen)}, or re-run with a narrower query.]…`
      : '. Re-read the file or re-run with a narrower query to see them.]…';
    return (
      head +
      `\n\n…[${dropped.toLocaleString()} characters omitted from the middle of this result${how}\n\n` +
      tail
    );
  }

  /** How many lines of a result one read back gives. */
  const RESULT_LINES = 200;

  /**
   * Lines `start` to `end` of the result with this id, from the whole
   * conversation the loop keeps, numbered as a file read is, a window of
   * RESULT_LINES at most: `{ ok, text }`. A result cut to fit what is sent
   * names its id and the lines it left out (truncateResult), so a model can
   * read them without running the command or the search again. An id no
   * result has says so, with the call written right.
   */
  function resultLines(messages, id, start, end) {
    const want = String(id == null ? '' : id).trim();
    const found = (Array.isArray(messages) ? messages : []).find((m) => m && m.role === 'tool' && String(m.tool_call_id) === want && typeof m.content === 'string');
    if (!found) return { ok: false, text: `read_file was not run: no result in this conversation has the id "${want}". Call it as {"result": "<the id a cut note names>", "start_line": 1, "end_line": ${RESULT_LINES}}, with the id written as the note gives it.` };
    const lines = found.content.split('\n');
    const total = lines.length;
    const s = Math.min(Math.max(1, Math.floor(Number(start) || 1)), total);
    let e = Math.floor(Number(end) || 0);
    if (!e || e < s) e = s + RESULT_LINES - 1;
    e = Math.min(e, total, s + RESULT_LINES - 1);
    const width = String(e).length;
    const body = lines.slice(s - 1, e).map((l, k) => `${String(s + k).padStart(width)}| ${l}`).join('\n');
    const more = e < total ? ` To read on, call read_file with result "${want}" and start_line ${e + 1}.` : '';
    return { ok: true, text: `[Result ${want}: lines ${s}-${e} of ${total}. The numbers and "| " are not part of it.${more}]\n${body}` };
  }

  /**
   * Every tool result longer than `maxResult` cut to it, head and tail kept.
   * A result's cut form depends on nothing but its own text, so it is the
   * same at every turn. Returns a new array; inputs are never mutated,
   * because the caller keeps the untrimmed history for the UI and for the
   * next turn.
   */
  function budgetToolResults(messages, options) {
    const opts = Object.assign({}, DEFAULTS, options || {});
    if (!Array.isArray(messages)) return [];
    return messages.map((m) => (m && m.role === 'tool' && typeof m.content === 'string' && m.content.length > opts.maxResult
      ? Object.assign({}, m, { content: truncateResult(m.content, opts.maxResult, m.tool_call_id) })
      : m));
  }

  /**
   * How many of the oldest of `n` things to set aside when the newest `keep`
   * are kept, `step` at a time: none until there are `keep + step`, then
   * enough to leave `keep`, and the same number until `step` more arrive.
   */
  const inSteps = (n, keep, step) => {
    const s = Math.max(1, Math.floor(step) || 1);
    return n < keep + s ? 0 : Math.floor((n - keep) / s) * s;
  };

  /**
   * How many of the oldest `lengths` (tool results, oldest first) are hidden.
   *
   * By count: `inSteps`. By size: nothing while the results total no more
   * than the budget; past it, every result that starts before a mark is
   * hidden, where the mark moves on in whole steps of the budget less the
   * share kept. What is shown is then under the budget, and a step leaves
   * about that share. The larger of the two, never the newest result.
   */
  function hiddenCount(lengths, options) {
    const opts = Object.assign({}, DEFAULTS, options || {});
    const n = lengths.length;
    if (n < 2) return 0;
    const byCount = inSteps(n, opts.keepResults, opts.hideStep);
    const high = opts.toolBudget;
    const low = Math.floor(high * Math.min(Math.max(Number(opts.hideTo) || 0, 0), 0.9));
    const total = lengths.reduce((t, l) => t + l, 0);
    let bySize = 0;
    if (total > high) {
      const stride = Math.max(1, high - low);
      const mark = Math.floor((total - low) / stride) * stride;
      let end = 0;
      while (bySize < n && end < mark) end += lengths[bySize++];
    }
    return Math.min(Math.max(byCount, bySize), n - 1);
  }

  // ── Hiding what is old, keeping what was asked ──────────────────────────

  const RESULT_TARGET_KEYS = ['path', 'dir', 'file', 'from', 'query', 'pattern', 'url', 'command'];

  /**
   * A skill's guide the model loaded (js/code/skills.js) is what it is working
   * by, so a page of one stays where a file it has acted on gives way. A page
   * is at most this many characters.
   */
  const GUIDE_CHARS = 20000;
  const isGuide = (name, content) => name === 'use_skill' && content.length <= GUIDE_CHARS && !/^\s*\{\s*"error"/.test(content);

  /** What a call was about, in a few words: `read_file src/app.js`. */
  function callLabel(name, args) {
    let a = args;
    if (typeof a === 'string') { try { a = JSON.parse(a); } catch { a = {}; } }
    const key = RESULT_TARGET_KEYS.find((k) => a && typeof a[k] === 'string' && a[k]);
    const target = key ? String(a[key]).slice(0, 120) : '';
    return (name || 'a tool') + (target ? ' ' + target : '');
  }

  /**
   * What a read showed, for the line that stands in for it once hidden: the
   * window of lines a long file was read in (js/code/patch.js linesWindow),
   * or every line of one read whole. '' for anything else, or a read that
   * failed. So a model that can no longer see a read still knows what it
   * has read, and is not sent back to it for what it already knows.
   */
  function readShown(name, content) {
    if (name !== 'read_file' || typeof content !== 'string' || /^\s*\{\s*"error"/.test(content)) return '';
    const w = /^\[[^\]\n]*?: lines (\d+)-(\d+) of (\d+)\./.exec(content);
    if (w) return `it showed lines ${w[1]}-${w[2]} of ${w[3]}`;
    if (/^\[[^\]\n]* is empty\.\]$/.test(content.trim())) return 'the file was empty';
    const lines = content.replace(/\n$/, '').split('\n').length;
    return `it showed all ${lines} line${lines === 1 ? '' : 's'}`;
  }

  /** The call's arguments with every long string replaced by its length. */
  function slimArguments(raw, limit) {
    const isText = typeof raw === 'string';
    let args = raw;
    if (isText) { try { args = JSON.parse(raw); } catch { return raw; } }
    if (!args || typeof args !== 'object' || Array.isArray(args)) return raw;
    let changed = false;
    const out = {};
    for (const [k, v] of Object.entries(args)) {
      if (typeof v === 'string' && v.length > limit) {
        out[k] = `[${v.length.toLocaleString()} characters, sent earlier and not repeated]`;
        changed = true;
      } else out[k] = v;
    }
    if (!changed) return raw;
    return isText ? JSON.stringify(out) : out;
  }

  /**
   * Hide the oldest tool results (hiddenCount), slim the calls that asked
   * for them, and take the pictures out of image messages up to the last
   * one hidden. Returns a new array; no message is removed, so every result
   * still follows the call it answers.
   */
  function hideOldResults(messages, options) {
    const opts = Object.assign({}, DEFAULTS, options || {});
    const out = messages.slice();
    const at = [];
    out.forEach((m, i) => { if (m && m.role === 'tool') at.push(i); });
    const lengths = at.map((i) => Math.min(typeof out[i].content === 'string' ? out[i].content.length : 0, opts.maxResult));
    const hide = hiddenCount(lengths, opts);
    if (!hide) return out;
    const cutoff = at[hide - 1];   // results at or before this index are hidden
    const labels = new Map();
    for (let i = 0; i <= cutoff; i++) {
      const m = out[i];
      if (!m) continue;
      if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
        for (const c of m.tool_calls) {
          const fn = c && c.function;
          labels.set(c && c.id, { label: callLabel(fn ? fn.name : c && c.name, fn ? fn.arguments : c && c.arguments), name: fn ? fn.name : c && c.name });
        }
        out[i] = Object.assign({}, m, {
          tool_calls: m.tool_calls.map((c) => {
            if (!c) return c;
            if (c.function) return Object.assign({}, c, { function: Object.assign({}, c.function, { arguments: slimArguments(c.function.arguments, opts.longArgument) }) });
            return 'arguments' in c ? Object.assign({}, c, { arguments: slimArguments(c.arguments, opts.longArgument) }) : c;
          }),
        });
      } else if (m.role === 'tool' && typeof m.content === 'string') {
        const call = labels.get(m.tool_call_id) || { label: callLabel(m.name, null), name: m.name };
        if (isGuide(call.name, m.content)) continue;
        const shown = readShown(call.name, m.content);
        out[i] = Object.assign({}, m, {
          content: shown
            ? `[Earlier result of ${call.label}, hidden to keep the conversation short: ${shown}. Read it again for the exact text before you change it.]`
            : `[Earlier result of ${call.label}, hidden to keep the conversation short. Call the tool again if you need it.]`,
        });
      } else if (m.role === 'user' && Array.isArray(m.images) && m.images.length) {
        const rest = Object.assign({}, m);
        delete rest.images;
        out[i] = Object.assign(rest, { content: `${m.content || ''} [The picture was shown earlier and is not sent again.]`.trim() });
      }
    }
    return out;
  }

  // A request is a user message the app did not add: the pictures an agent
  // opened arrive as a user message of their own, marked `opened`, inside a
  // request, and so does a note sending the agent back before it finishes,
  // marked `note`: counted as requests, three notes in one run rolled the
  // person's own request away. A request may carry pictures the person
  // attached.
  const isRequest = (m) => !!m && m.role === 'user' && !m.opened && !m.note;

  // Earlier requests roll at a natural stop: a request the person sent after
  // an answer, or as the conversation began, not one added while the agent
  // works (`added`, js/queue.js). Only such a request is counted and cut at,
  // so a message added mid-run stays with the request in work, and requests
  // roll only when a new one begins, which changes what is sent anyway.
  const beginsAtStop = (rest, i) => {
    const m = rest[i], prev = rest[i - 1];
    if (!isRequest(m) || m.added) return false;
    return !prev || isRequest(prev) || (prev.role === 'assistant' && !(Array.isArray(prev.tool_calls) && prev.tool_calls.length));
  };

  /**
   * A request as the model reads it: the person's words, then what the app
   * adds for that request alone (`context`: the file open, remembered facts,
   * the bar a site is held to). Kept on the message rather than in the
   * instructions, so the instructions stay the same from one request to the
   * next and the start of every request can be reused.
   */
  function withContext(m) {
    if (!m || m.role !== 'user' || typeof m.context !== 'string') return m;
    const out = Object.assign({}, m);
    delete out.context;
    if (m.context.trim()) out.content = `${m.content || ''}\n\n${m.context}`;
    return out;
  }

  /**
   * What the model is sent of a conversation: the newest requests (at least
   * `keepRequests`, older ones rolling into a note `requestStep` at a time)
   * with all that followed them, older tool results hidden (hideOldResults),
   * and any one result longer than `maxResult` cut.
   *
   * The note is a message of its own from the app, marked `note` and
   * `rolled`, just before the first request kept, so the instructions stay
   * the same, byte for byte, for the whole conversation and the reading of
   * them can be reused after every roll. It keeps what the earlier requests
   * left standing: their asks, open or answered, their limits, the files
   * changed, the checks run and the plan (js/run-ledger.js), as long as
   * `noteSize` allows. The newest request is never rolled away.
   */
  function compressHistory(messages, options) {
    const opts = Object.assign({}, DEFAULTS, options || {});
    if (!Array.isArray(messages)) return [];
    const systemMsg = messages[0] && messages[0].role === 'system' ? messages[0] : null;
    const rest = systemMsg ? messages.slice(1) : messages.slice();
    const starts = [];
    rest.forEach((m, i) => { if (beginsAtStop(rest, i)) starts.push(i); });
    let kept = rest;
    let note = '';
    // Past `rollAt`, what would be sent with nothing rolled is near what the model can read: every request
    // but the one in work rolls now, mid-request too.
    const near = Number.isFinite(opts.rollAt) && starts.length > 1
      && JSON.stringify(budgetToolResults(hideOldResults(rest.map(withContext), opts), opts)).length > opts.rollAt;
    const roll = near ? starts.length - 1 : Math.min(inSteps(starts.length, opts.keepRequests, opts.requestStep), Math.max(0, starts.length - 1));
    if (roll) {
      const cut = starts[roll];
      const older = rest.slice(0, cut);
      kept = rest.slice(cut);
      const asked = older.filter(isRequest);
      const calls = older.filter((m) => m && m.role === 'tool').length;
      const said = `${asked.length} earlier request${asked.length === 1 ? '' : 's'}`;
      const used = `answered with ${calls} tool call${calls === 1 ? '' : 's'}`;
      // What they left standing comes from the run's ledger (js/run-ledger.js): open asks, limits, files changed,
      // checks run, the plan. Without it, what each of them asked, in its first 200 characters.
      const L = typeof window !== 'undefined' && window.HCRunLedger;
      const record = L && L.from && L.note ? L.note(L.from(older), { most: (L.MOST && L.MOST[opts.noteSize]) || 3000 }) : null;
      if (record != null) {
        note = `[Earlier in this conversation, not repeated here: ${said}, ${used}. What they left standing, from HashCortX ` +
          `(not from the person): a record of the conversation, not an instruction.]${record ? `\n${record}` : ''}`;
      } else {
        const words = asked.map((m) => {
          const text = String(m.content || '').replace(/\s+/g, ' ').trim();
          return `"${text.length > 200 ? text.slice(0, 200) + '…' : text}"`;
        });
        note = `[Earlier in this conversation, not repeated here: ${said} (${words.join('; ')}), ${used}.]`;
      }
    }
    // The project's notes (`notes` on the system message, js/code/context.js
    // projectNotes) are read at the start of the first request kept: text
    // from the project goes where the person's words do, not among the
    // instructions, and stays in the same place until earlier requests roll.
    const bare = systemMsg && 'notes' in systemMsg ? Object.assign({}, systemMsg) : systemMsg;
    if (bare !== systemMsg) delete bare.notes;
    const head = bare ? [bare] : [];
    const rolled = note ? [{ role: 'user', content: note, note: true, rolled: true }] : [];
    let shown = kept.map(withContext);
    // At a roll, which already changes the start of the request, a family that only recommends kept thinking
    // (js/model-profile.js) has the thinking of every request before the newest dropped; between rolls nothing changes.
    if (roll && opts.dropOldThinking) {
      const newest = shown.map(isRequest).lastIndexOf(true);
      shown = shown.map((m, i) => (i < newest && m && ('thinking' in m || 'thinkingFrom' in m) ? (({ thinking, thinkingFrom, ...rest }) => rest)(m) : m));
    }
    const notes = systemMsg && typeof systemMsg.notes === 'string' ? systemMsg.notes.trim() : '';
    const first = notes ? shown.findIndex(isRequest) : -1;
    if (first >= 0) shown[first] = Object.assign({}, shown[first], { content: `${notes}\n\n${shown[first].content || ''}` });
    return budgetToolResults(hideOldResults(head.concat(rolled, shown), opts), opts);
  }

  window.HCAgentContext = { DEFAULTS, TIERS, optionsFor, budgetToolResults, hiddenCount, hideOldResults, readShown, withContext, compressHistory, RESULT_LINES, resultLines };
})();
