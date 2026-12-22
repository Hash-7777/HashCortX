// ==============================================================
// Settings — whether HashGentic uses skills, and which there are
//
// The switch in Settings → HashGentic for the guides HashGentic loads when a
// task calls for one, and the names of the ones found now, in the open
// project and in the person's own folder. How they are found and used is in
// js/code/skills.js; this only shows the switch and changes it.
//
// Loaded with the other settings panes, after the panel is in the page.
// Published as window.HCSkillsPane. Checked by scripts/checks/code-skills.mjs.
// ==============================================================
(function () {
  'use strict';

  const skillsBox = document.getElementById('cdrSetSkills');
  const skillsLine = document.getElementById('cdrSkillRows');
  const SKILLS_NAMED = 12;

  /** "film, sound and 3 more". */
  const skillNames = (list) => list.slice(0, SKILLS_NAMED).map((s) => s.name).join(', ') + (list.length > SKILLS_NAMED ? ` and ${list.length - SKILLS_NAMED} more` : '');

  /** The line under the switch, for the skills there are. */
  function skillsSaid(list, on) {
    if (!on) return 'Off. No guide is read, and no name is sent.';
    if (!list.length) return 'None found. Yours go in .agents/skills in your home folder; a project\'s go in its skills folder.';
    const own = list.filter((s) => s.own), here = list.filter((s) => !s.own);
    return [here.length ? `In this project: ${skillNames(here)}.` : '', own.length ? `Yours: ${skillNames(own)}.` : ''].filter(Boolean).join(' ');
  }

  async function refreshSkills() {
    const skills = window.HCCodeSkills;
    if (!skillsBox || !skills) return;
    skillsBox.checked = skills.on();
    const list = await skills.found();
    if (skillsLine) skillsLine.textContent = skillsSaid(list, skillsBox.checked);
  }

  if (skillsBox) skillsBox.addEventListener('change', () => { window.HCCodeSkills?.switchOn(skillsBox.checked); refreshSkills(); });
  refreshSkills();

  window.HCSkillsPane = { refresh: refreshSkills, line: skillsSaid };
})();
