// ==============================================================
// Plan only: a run that reads, and answers with a plan
//
// The strictest of the choices beside the message box (js/code/permissions.js).
// HashGentic reads and searches the project and answers with what it would do;
// it changes no file, and runs only the commands on the fixed list of ones
// that read. Nothing about it is left to the model's word:
//
//   the guard      refuses every change and every other command, with no
//                  question (platform/tauri/guard.js), whatever asked for it;
//   this module    refuses the tools that do not go through the guard, and
//                  leaves the ones that change something out of what the model
//                  is offered;
//   the loop       reads no file or change out of a reply, and does not send
//                  the model back to make one (js/agent-loop.js).
//
// The choice is read as a run begins, for what the model is told and offered.
// The guard reads it at every step, so choosing Plan only while a run works
// stops its changes from the next one on.
//
// Pure but for reading the choice. Loaded after js/code/permissions.js, before
// the Coder mode. Published as window.HCCodePlanOnly. Checked by
// scripts/checks/plan-only.mjs.
// ==============================================================
(function () {
  'use strict';

  /** Tools that only change, make or keep something: not offered, and refused if called. */
  const CHANGES = new Set(['write_file', 'patch_file', 'delete_file', 'move_file', 'git_commit', 'git_branch', 'git_push', 'git_pull',
    'execute_python', 'film_render', 'film_score', 'save_lesson', 'remember_fact']);
  /** The app's checklist of a run's work: the plan is the answer here, and a list left open would ask to be worked through. */
  const NOT_NEEDED = new Set(['update_plan']);
  /** Of a tool that both reads and acts, what it may do: the argument that says which, and the values that read. */
  const READS = {
    browser: ['action', new Set(['tabs', 'open', 'go', 'read', 'scroll', 'close'])],
    tv: ['action', new Set(['find', 'info', 'apps', 'playing'])],
    delegate: ['kind', new Set(['explore'])],
  };

  const nameOf = (t) => (t && t.function ? t.function.name : t && t.name) || '';

  /** Whether Plan only is the choice now. */
  const chosen = () => window.HC?.guard?.mode?.() === 'plan';

  /** Which of a run's tools are offered: with Plan only, the ones that read. */
  const only = (planning) => (t) => !planning || !(CHANGES.has(nameOf(t)) || NOT_NEEDED.has(nameOf(t)));

  const WHY = 'Plan only is on, so nothing was done. The person chose it: do not look for another way. Put this in your plan as a step instead.';

  /** Why a call is not made, `{ ok, result }` as the loop takes an early answer, or null. The guard refuses the rest. */
  function refuse(call) {
    if (!chosen() || !call) return null;
    const args = call.arguments || {}, both = READS[call.name];
    if (!CHANGES.has(call.name) && !NOT_NEEDED.has(call.name) && (!both || both[1].has(String(args[both[0]] || '').trim().toLowerCase()))) return null;
    return { ok: false, result: JSON.stringify({ error: `${call.name} was not run. ${WHY}` }) };
  }

  /** What goes with the request: it comes before the instructions, which tell the model to make the change. */
  const LINE = 'Plan only is on for this request. Read and search the project, then answer with a plan; change nothing. This comes before every instruction above about making changes, writing files, running tests or keeping replies short. ' +
    'Look at the files the change would touch before you plan it. The plan says, in order: each step, the file it changes and what changes in it; anything new it needs; how to check that it worked; and what could go wrong or needs a decision from the person. ' +
    'Name only files and code you have seen, and say which are new. If the request is a question, answer it.';

  /** Asked at the step limit, in place of an account of what was changed. */
  const WRAP = 'Note from HashCortX, not from the person: this request has used all the steps it is given, so no tool can be called. Plan only is on: give the plan now, from what the steps above show. Say what you did not get to read.';

  /** Said to a run that goes round in circles, in place of "make the change now". */
  const NUDGE = 'Your last steps repeated what you had already done. What you read is above: do not read it again. Look at something new, or give the plan now.';

  /** The line under the answer, when the run really changed nothing. */
  const after = (changed) => (changed ? '' : 'Nothing was changed. To carry it out, choose another mode beside the message box and say go ahead.');

  /** The finishing checks a plan is still held to: that it did not claim a search it never made. */
  const KEEPS = new Set(['claim']);
  const finishing = (checks, planning) => (planning ? checks.filter((c) => KEEPS.has(c.id)) : checks);

  window.HCCodePlanOnly = { CHANGES, READS, LINE, WRAP, NUDGE, WHY, chosen, only, refuse, after, finishing };
})();
