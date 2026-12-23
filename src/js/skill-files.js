// ==============================================================
// The person's own skills on the disk
//
// The one place that asks the native side to read, write, add or take away a
// skill of the person's own (src-tauri/src/commands/skill_store.rs). Every
// one that changes something starts with a click in Settings → Skills. No
// model is given a tool for any of them: a guide kept here is followed in
// later conversations, so a person puts it there, not an agent.
//
// A folder is picked in the system's own window, opened by the native side,
// so no path is ever sent from here.
//
// Loaded before js/skill-library.js. Published as window.HCSkillFiles.
// Checked by scripts/checks/skill-library.mjs.
// ==============================================================
(function () {
  'use strict';

  const there = () => !!(window.HC && window.HC.isTauri);
  const HC = () => { if (!there()) throw new Error('Skills of your own are kept by the desktop app.'); return window.HC; };

  window.HCSkillFiles = {
    there,
    /** Every skill found now: the open project's and the person's. */
    list: async () => (there() ? window.HC.invoke('skills_find') : []),
    read: async (name) => HC().invoke('skill_read', { name }),
    /** Save one; `was` is the name it had, or null for a new one. Gives its name. */
    write: async (skill, was = null) => HC().invoke('skill_write', { skill, was }),
    /** Pick a folder and copy it in. Gives its name, or null when nothing was picked. */
    addFolder: async () => HC().invoke('skill_add_folder'),
    /** Move one out of the way. Gives where it is now. */
    remove: async (name) => HC().invoke('skill_remove', { name }),
    reveal: async () => HC().invoke('skills_reveal'),
  };
})();
