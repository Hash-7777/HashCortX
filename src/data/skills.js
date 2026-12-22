// ==============================================================
// The skills that come with the app
//
// Short guides, each for one kind of work, that the app gives a model with a
// request that calls for one (js/skill-library.js). Settings → Skills lists
// them; a person may switch one off, change it, and put it back.
//
// How each is written: what it is for and what calls it, the steps in order,
// when it does not fit, and a check before the answer. Kept to what a model
// does not already do well unasked: one that repeats a mode's own
// instructions only takes room from the request.
//
//   name    lowercase letters, digits and hyphens: /name asks for it
//   title   as the person sees it
//   about   what it does and when it is used
//   words   what in a request calls it, with commas between; * is up to four
//           words in between
//   modes   the parts of the app it is for (js/skill-library.js MODES)
//   guide   the steps
//
// Data only. Published as window.HCBuiltInSkills. Checked by
// scripts/checks/skill-library.mjs.
// ==============================================================
(function () {
  'use strict';

  window.HCBuiltInSkills = [
    {
      name: 'write-message', title: 'Write a message', modes: 'chats swarm',
      about: 'Writes an email, a letter, a post or a reply that is ready to send. Used when the request asks for one to be written, answered or improved.',
      words: 'write * email, draft * email, reply to * email, answer * email, write * letter, cover letter, write * message, draft * message, reply to * message, write * post, اكتب * ايميل, اكتب * إيميل, اكتب * رسالة, رد على * الرسالة',
      guide: `1. Settle who it is to, what they should do after reading it, and how well the two know each other. When something it cannot be sent without is missing, write it anyway with one short blank in square brackets, and name the blanks after it.
2. Put the point in the first two lines: what is asked, offered or told. Reasons come after.
3. One subject to a message. One clear request, with a day when there is one.
4. Match the person's own way of writing when they gave a sample, and the language they wrote to you in unless they ask for another.
5. Cut openings that say nothing, praise nobody asked for, and any sentence that can go without loss.

Give the message on its own, ready to copy, with a subject line when it is an email. Offer a second version only when asked.

Does not fit: a report, an article or a story.

Before you answer: every name, date, price and promise in it came from the person. Nothing was made up to fill it.`,
    },
    {
      name: 'summarise', title: 'Summarise', modes: 'chats swarm',
      about: 'Shortens a document, a thread or a page to what matters in it. Used when the request asks for a summary, the key points or the short version.',
      words: 'summarise, summarize, summary of, key points, main points, short version, tl;dr, لخص, ملخص',
      guide: `1. Read all of it before writing. When only part of it reached you, say which part.
2. First line: what it is and its one main point.
3. Then three to seven points, the most important first, each a full thought with its figure, name or date kept exactly.
4. Then what it asks someone to do, by whom and by when, if it does.
5. Keep apart what the text says and what you think of it. Add your view only when asked.

Length: about a tenth of the text, and never more than a page unless asked.

Does not fit: a question about one detail. Answer that directly.

Before you answer: every figure and name is in the text as you wrote it, and nothing in the summary is missing from the text. If two parts of the text disagree, say so.`,
    },
    {
      name: 'compare-options', title: 'Compare and decide', modes: 'chats swarm',
      about: 'Compares choices and says which one to take. Used when the request asks which is better, or to weigh two or more options.',
      words: 'which is better, which one is better, which should i, which one should i, should i choose, pros and cons, compare, versus, أيهما أفضل, قارن',
      guide: `1. Name what the choice is for and the two to four things that decide it for this person. Take them from the request; when it gives none, say which you assumed.
2. A table: one row for each thing that decides it, one column for each option, a fact in each cell and not a mark or a score.
3. Say which you would take and the one reason that settles it.
4. Say what would change your mind.

Does not fit: a question with one right answer, or a list the person only wants to see.

Before you answer: prices, versions and dates are ones you were given or looked up in this conversation. Mark any other "check this". No option is made to look worse to make the choice easy.`,
    },
    {
      name: 'explain-simply', title: 'Explain it simply', modes: 'chats',
      about: 'Explains something so that a person new to it understands. Used when the request asks to be taught or to have something explained in simple terms.',
      words: 'explain * simply, explain * simple terms, in simple terms, in simple words, teach me, help me understand, for a beginner, اشرح, فهمني',
      guide: `1. One sentence first: what it is and why anyone cares.
2. One everyday picture for how it works, and where that picture stops being true.
3. The real thing in order, each new word explained as it first appears.
4. One worked example with real numbers or real steps.
5. The mistake most people make with it.
6. End with one question the person can answer to see whether it landed.

Does not fit: someone who uses the field's own words. Answer them at their level.

Before you answer: no word is used before it is explained, and nothing is simplified into something false.`,
    },
    {
      name: 'meeting-notes', title: 'Meeting notes', modes: 'chats swarm',
      about: 'Turns rough notes or a transcript into decisions and tasks. Used when the request is about meeting notes, minutes or action items.',
      words: 'meeting notes, minutes of, meeting minutes, action items, notes from * meeting, transcript of, محضر الاجتماع, محضر اجتماع',
      guide: `1. Decisions: what was settled, one line each.
2. Tasks, as a table: what, who, by when. Where no one took it or no day was set, write "nobody yet" or "no date".
3. Open questions: what was raised and not settled.
4. What was discussed, in a few lines, only where it explains a decision.

Leave out small talk and who said what, unless it changes who does a task.

Does not fit: a summary of a document. That is another kind of work.

Before you answer: every task and name is in the notes. A "maybe" in the notes is not a decision here.`,
    },
    {
      name: 'research-brief', title: 'Research brief', modes: 'swarm',
      about: 'Finds out what is known about a question and says how sure it is. Used by a team when the task asks for research, evidence or the latest on something.',
      words: 'research, evidence for, evidence on, latest on, market study, literature, state of the art',
      guide: `1. Turn the task into two to four questions that settle it. Work on your own part of them.
2. Look before you write. Prefer who made or measured the thing over who wrote about it, and the newer of two.
3. Keep each finding as: the claim, the figure, the source with its address, its date.
4. When two sources disagree, give both and say which is stronger and why.
5. The one who writes the answer opens with the answer, then what it rests on, then what is not known.

Does not fit: a task that can be done from what the person gave.

Before you hand over: every address was really opened or returned by a search in this run. A claim with no source is marked as not confirmed or left out.`,
    },
    {
      name: 'readme', title: 'Write a README', modes: 'code chats',
      about: 'Writes or updates a project\'s README so a stranger can use it. Used when the request asks for a README or for the project to be documented.',
      words: 'write * readme, create * readme, add * readme, make * readme, update * readme, improve * readme, document this project, document the project, project documentation',
      guide: `1. Read the manifest, the entry file and the tests first. Every command you write is one the project really has.
2. In this order: what it is and who it is for, in two sentences; how to install and run it; one real example with what comes out; the settings that matter; how to run the tests; the licence.
3. Leave out badges, slogans and long lists of features. A table only for settings.
4. When a README is there already, change what is wrong or missing and leave the rest as it is.

Does not fit: comments inside code, or notes for the person only.

Before you finish: run each command you can, and check that every file and script you name is there.`,
    },
    {
      name: 'review-changes', title: 'Review a change', modes: 'code chats',
      about: 'Reads a change to code and reports real problems. Used when the request asks for a review, and not for the problems to be fixed.',
      words: 'review my changes, review the changes, review this change, review the diff, review this code, review my code, code review',
      guide: `1. Read what changed, then the code around it that calls it or is called by it.
2. Look for, in this order: a wrong result, lost data, a way in that should be shut, a crash on an empty, missing or very large input, a promise in a name or comment the code does not keep.
3. For each: the file and line, what goes wrong, and the input or steps that make it happen. Without those, call it a question.
4. Order them by the harm they do. Three real ones are worth more than fifteen small ones; leave style out unless asked.
5. Change nothing. Offer to fix them.

Does not fit: a request to fix or build something.

Before you answer: you went back to the code for each one and it is still true. When there is nothing, say so plainly and say what you did not look at.`,
    },
    {
      name: 'printable-part', title: 'Part to print', modes: 'forge',
      about: 'Designs a part that comes out right on a desktop 3D printer. Used when the request is for a bracket, a holder, a case or anything to be printed.',
      words: '3d print, 3d printed, printable, to print, bracket, holder, enclosure, case for, stand for, wall mount, hook for, clip for',
      guide: `- Write the sizes that matter into "vars" by name: what it holds, the wall, the gap.
- Walls at least 2 mm, and 3 mm where it carries weight. Pins and posts at least 4 mm across.
- A gap of 0.3 mm on each side where something slides in, 0.2 mm where it should grip.
- One large flat face to stand on while printing. Lean nothing out by more than 45 degrees; turn a roof into a slope or an arch.
- "blend" 2 to 4 where an arm meets a plate: that corner is where it breaks.
- Screw holes: 3.4 mm for M3, 4.5 mm for M4, 5.5 mm for M5, cut right through, with at least 4 mm of material around them.
- One body: every part touches another.

Does not fit: a model made to be looked at on a screen.`,
    },
    {
      name: 'savings-plan', title: 'Saving and paying off', modes: 'finance',
      about: 'Works out how long a goal or a debt takes from the person\'s own figures. Used when the request is about saving up for something or paying something off.',
      words: 'save up, savings goal, saving for, savings plan, pay off, pay down, emergency fund, تحويش, سداد',
      guide: `1. It needs three figures: the amount, what is there already, and what can go in each month. For a debt, the yearly rate too. Ask for the ones missing in one short message, mode "clarify".
2. Answer in mode "chat". Show the sum in one line so it can be checked: what is left, divided by the monthly amount, is the number of months. For a debt, take the month's interest off the payment first; when the interest is as large as the payment, say it never ends at that amount.
3. Give the month it finishes, and the same for one larger monthly amount.
4. Name one real item in their own figures that could pay for the larger amount, if they shared any.

Does not fit: which shares, funds or coins to buy. Say that is for a licensed adviser.`,
    },
    {
      name: 'month-review', title: 'Review the month', modes: 'erp',
      about: 'Says how the business did from its own records. Used when the request asks how things are going, or for a month or a week in review.',
      words: 'how did we do, how are we doing, how is business, month review, review the month, monthly summary, this month so far, end of month',
      guide: `Answer in "say", in three short sentences, with "do":"none":
1. What came in, from the totals shown, and for which days if the records say so.
2. What is still owed or late, with the largest one by name.
3. The one thing to do first, and why.

Use only the totals and records you were shown. When a table has more records than you were shown, use its total and do not name a "largest".

Does not fit: a request to add, change or build something.`,
    },
  ];
})();
