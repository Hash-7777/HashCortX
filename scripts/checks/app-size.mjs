// ==============================================================
// Size ratchets — checks
//
// src/js/app.js is 8,682 lines in a single IIFE, holding sixteen separate
// responsibilities: state, projects, persistence, tabs, the agents UI, the
// agent editor, settings, cloud models, rendering, prompts, the send pipeline,
// agent tools, the Python sandbox, the knowledge base, boot, and the swarm.
//
// index.html is 2,373 lines, and 1,124 of them — nearly half — are the markup
// of full-screen modes that are hidden almost all of the time. Every launch
// parses all of it for the one mode the user is in.
//
// Neither file got that way by decision. They got that way because there was
// never a number that said no. A file with everything in it has no natural
// place to stop, so the next feature goes in it too, and each time the reason
// is good.
//
// This is the number that says no. It is a two-way ratchet, the same shape as
// the colour budgets in theme.mjs: a file may not grow past what is recorded,
// AND may not shrink without the record being updated. The second half is what
// makes paying it down deliberate — it turns "I moved some code out" into a
// line in a commit.
//
// Three measures, because lines alone are easy to game by moving a big file
// somewhere else:
//
//   1. Lines per file.
//   2. How many separate responsibilities app.js holds, counted by its own
//      section banners. Splitting it means this falls.
//   3. How much of index.html is mode markup rather than shell.
//
// Run with: npm run check:app-size
// ==============================================================
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = join(here, '..', '..', 'src');
const read = (f) => readFileSync(join(srcDir, f), 'utf8');
// Lines of text. A single trailing newline terminates the last line rather
// than starting an empty one — otherwise every file reads one line longer than
// `wc -l` says, and the budgets below would all be off by one.
const textLines = (s) => s.replace(/\n$/, '').split('\n');
const lines = (f) => textLines(read(f)).length;

let pass = 0, fail = 0;
function check(label, condition, detail = '') {
  if (condition) { pass++; console.log(`  ok    ${label}`); }
  else { fail++; console.log(`  FAIL  ${label}${detail ? ' — ' + detail : ''}`); }
}

/** A two-way ratchet: may not rise, and may not fall without being recorded. */
function ratchet(label, actual, budget, whenOver) {
  if (actual > budget) check(label, false, `${actual}, budget ${budget} — ${whenOver}`);
  else if (actual < budget) check(label, false, `${actual}, budget ${budget} — good, now lower the budget to ${actual}`);
  else check(`${label} (${actual})`, true);
}

// ── 1. Lines per file ────────────────────────────────────────────────────
//
// Only the files big enough to hide things in. A 300-line module does not need
// a ceiling; an 8,000-line one is where a dead branch survives for a year.
const LINE_BUDGET = {
  // 7075, up from 7059. The typewriter that types an agent's answer into the
  // bubble now answers a promise the agent loop waits for, instead of running
  // on detached frames that painted the raw markdown back over the rendered
  // reply after the turn had ended. The added lines are the promise, an
  // abort branch so a stopped answer is not left truncated, and the note
  // saying why the wait matters.
  // 7085, up from 7075. Ten lines of comment, no code: agent dispatch also
  // required the context-injection toggle, which defaults to off, so a new
  // install could select an agent and silently get plain chat. The condition
  // is now the agent alone, and the note records why that toggle never had
  // anything to say about it.
  // 7093, up eight. The chat fetch tool now says the page is being retrieved
  // while it is: approving released the request and the wait that followed was
  // silent, which read as the click having hung.
  // 7037, DOWN from 7093 — the first time this file has ever gone down.
  // Reading a provider's answer moved to src/js/providers.js, beside the rest
  // of what this app knows about providers: how many tokens it says it used,
  // which are the figures a separate application reads out of the usage log,
  // and what to tell somebody when a request failed, which is almost all of
  // what they see on a bad day.
  // 7009, down again. What the model is told and what it costs — packing
  // attachments into a message, reckoning its size, naming the conversation —
  // moved to src/js/chat/context.js. Asking the first of those a question
  // found that the attachment budget was not one: past about fifteen files
  // every one got the floor and the total went straight through the cap.
  // 6820, down again. Asking each provider what models it has moved to
  // src/js/cloud-model-fetch.js. Ten providers answer that question in ten
  // shapes, and they go out of date on their own as models are retired, so it
  // was the last code that should have been sitting where no check could run
  // it.
  // 6826, up six. What each provider last answered is now remembered across
  // launches, so a launch starts from the real list rather than from the
  // catalogue written by hand. The six lines are the seed and the storing;
  // the rest is in src/js/cloud-model-memory.js.
  // 6725, down from 6730. Which model to try after a failure is decided in
  // src/js/model-routes.js for every mode, and when to ask a provider for its
  // list again after a failure is in cloud-model-memory.js; comments left
  // behind by functions that had already moved out went too.
  // 6713, down from 6725. Asking the providers for their model lists and
  // keeping the answers moved to src/js/cloud-catalogue.js; every refused
  // request now keeps the provider's whole reply through one helper instead of
  // each call site reading it itself.
  // 6712, down one. The bridge gained the five members the Coder was
  // calling and never had; comments left by code that had moved out went.
  // 6541, down from 6712. Seven copies of the same OpenAI-shaped request
  // became one, which is also what sends SambaNova, NVIDIA and Kimi Code
  // through the app; the Kimi path aimed at four hosts that never answered
  // a Kimi Code key went with it.
  // 6519, down 22. execute_python hands its code to the sandbox worker and
  // gets back what was printed and written, instead of driving the runtime
  // from inside the page.
  // 6501, down 18. The calculate tool reads a model's arithmetic with
  // js/forge/expr.js instead of its own filter around Function().
  // 6505, up four: the app's own dialogs are published on _H, because the
  // modes' page dialogs could not ask a question in the desktop app.
  // 6482, down 23. Functions nothing called: a project filter, and the date
  // line the agents' datetime tool had long since replaced.
  // 6486, up four: chat's agents are told that what a tool returns is
  // material, not instructions — in the tool loop and the pre-fetch fallback.
  // 6490, up four: the cross that takes a file or image off the composer is
  // drawn, like every other mark beside it.
  // 6501, up eleven. The model lists used to be asked for once, at launch, and
  // never again: an app opened before the network came up spent the session on
  // a list written by hand. The schedule lives in js/model-refresh.js; these
  // lines are the app handing it the refresh it already had, what counts as a
  // provider having failed, and where to listen.
  // 6531, up thirty. Nine providers people were already using and this app did
  // not offer — Grok, Together, Fireworks, Z.ai, Qwen, Hugging Face, DeepInfra,
  // Novita and Venice. None brings a model list of its own; they list
  // themselves. It would have been forty-one lines, but three places that named
  // every provider by hand now read the one table instead: blanking old keys
  // out of plain storage, saving keys to the key store, and wiring each key box
  // to rebuild the menu. NVIDIA had been missing from that last one since it
  // was added, so a saved NVIDIA key did nothing until something else happened
  // to rebuild the menu.
  // 6554, up twenty-three. Cloudflare Workers AI, whose free tier needs no
  // card. It refuses a web page, so it goes through the app like SambaNova and
  // NVIDIA — but it is the only provider that needs two things rather than one,
  // because its account id is part of its address. bridgedRequest() is the one
  // place that adds it, so no call site can forget it: a missing account reads
  // as the provider refusing the key, which is the wrong thing to be told.
  // 6558, up four. A key an older version had written into plain settings was
  // read across into its box and left where it was: the clearing lived inside
  // saveSettings, which runs when a person changes something, so it never ran
  // for anyone who does not open Settings. Two lists that named every provider
  // by hand went with it, which is most of why four lines covers this.
  // 6597, up thirty-six. Every agent that shares this table can now search the
  // person's own documents. The Coder had a tool for that and nothing else did,
  // so an Agent Swarm could search the whole web, read pages and run Python,
  // and had no way at all to reach the one shelf of material the person had
  // chosen to give it — while the searching tools beside it wrote into that
  // same store as they went.
  // 6504, down ninety-three. The conversation PDF is laid out in
  // js/export-format.js, beside the Markdown export, where it is checked.
  // 6527, up twenty-three. A reply that says it succeeded while carrying a
  // failure in its body, or carrying nothing, now fails over like a refused
  // one; a free model that has not started in time is left; and the bubble
  // says "Thinking" while a reasoning model has not yet answered. The rules
  // are in js/stream/sse.js and js/stream/first-sign.js; this is the wiring.
  // 6524, down three. The chat's failover is the shared js/model-routes.js.
  // 6446, down fifty-one. The four requests to a local model and their four
  // readings of its reply are one client, js/local-client.js, which also reads
  // a thinking model's thinking; showing it is js/chat/thought.js.
  // 6459, up thirteen: a local model is loaded while the message is still
  // being written, and one the app unloads is sized afresh when it returns.
  // The loading and the sizing are in js/local-client.js and js/local-context.js.
  // 6463, up four: the calculate tool asks js/chat/exact.js first, so a whole
  // number past what ordinary numbers hold comes back exact, and a rounded
  // result says it was rounded.
  // 6484, up 21: a local model is asked only what it can do. One that cannot
  // take tools is told them in words, a picture for one that cannot see is
  // refused in words, and one only for search is listed but not offered. The
  // reading of what it can do is js/local-context.js; the words are
  // js/agent-shape.js.
  // 6526, up 42: a local agent's turn is taken in steps — it decides, the app
  // runs the tool, then it answers and the answer streams in — with what is
  // remembered placed just before the request. The steps, the app's own first
  // step and what is shown are js/chat/decide.js and js/chat/intent.js; this is
  // the wiring to the model, the tools and the reply on screen.
  // 6524, down two: the date tool's time anywhere is js/chat/clock.js.
  // 6526, up 2: a local model that thinks is asked not to when deciding on
  // a tool or reading back what one found.
  // 6522, down four: pasted pages, notes and looked-up context are framed as
  // material by js/chat/sources.js.
  // 6539, up seventeen: models on other local model apps on this computer are
  // found and offered beside Ollama's, with a port to name in Settings; every
  // local request for one goes on to js/local-apps.js, which finds, lists and
  // reads them. This is the menu, the setting and the agent's tool wording.
  // 6546, up seven: a connected system's tools join an agent's turn, run
  // through the one tool runner, and have their own Settings section; and a
  // chat holding a system's records is not sent to a model the system keeps
  // them from, in a turn or in Split. The rules, the protocol and the
  // connections are js/mcp/.
  // 6542, down four: Settings gained a HashGentic section, and the seven
  // section buttons are wired in one line rather than one line each.
  // 6541, down one: an OpenAI-shaped reply, streamed or whole, is read by
  // js/stream/sse.js openAIReply.
  // 6538, down three: a comment on images in replies says what the page does
  // now in fewer lines.
  // 6528, down ten: a usage line's shape is js/providers.js usageRecord.
  // 6530, up two: a local model app that is running and refuses this app's
  // page is told apart from one that is off, with the setting to change
  // (js/local-client.js refusedHint).
  // 6524, down six: a chat to a model on this computer is no longer given a
  // larger window of its own, so the three places that chose one are gone.
  // 6523, down one: the drawn close mark is defined once, before the chip that
  // uses it, and the error box and the agent chip draw it.
  // 6524, up one: the page says whether a search key is set (_H.tavilyReady),
  // so HashGentic's web search can name the service the question is about.
  // 6507, down seventeen: Mermaid is set up and run by js/chat/diagrams.js,
  // which loads it the first time a conversation shows a diagram.
  // 6500, down seven: an agent's web search asks first, from
  // js/chat/web-search.js, which also runs the services in turn.
  // 6501, up one: an agent turned on by "Look it up" or "Work it out" is
  // turned off again by New chat, unless it was chosen by hand.
  // 6504, up three: a cloud reply's footer shows the counts the provider
  // measured, carried back from the stream that read them.
  // 6487, down 17: provider marks, a local-model list and a label that
  // nothing read.
  // 6486, down one: the chat follows a reply through js/follow.js, in place
  // of its own scroll listener.
  // 6488, up two: every model turn, cloud stream and picture is counted for
  // the title bar's line naming the model answering (js/model-now.js).
  // 6489, up one: the agent's page reader also hands HashGentic the page as it
  // came, so its pictures, logo and contact details can be read
  // (js/page-facts.js).
  // 6490, up one: a message sent while a reply is written waits for it, and
  // is sent when it finishes (js/queue.js holds the queue and draws it).
  // 6463, down twenty-seven: the word-by-word comparison drawn under a
  // regenerated answer is gone; Regenerate replaces the answer.
  // 6464, up one: what was attached to a message queued while a reply is
  // written waits with it and goes with it (js/queue.js).
  // 6465, up one: an edited message or a regenerated answer stays in its
  // chat as a version, the others kept (js/chat/versions.js).
  // 6434, down 31: the chat's HashGentic branch, which no screen could reach,
  // is gone with the selection toolbar's Fix button and two bridge entries.
  // 6418, down 16: a PubMed search's papers are read in js/chat/papers.js.
  // 6417, down 1: Medical Lexi-Check's closing words are its notice, added by
  // js/chat/notice.js, not a paragraph of its instructions.
  // 6404, down 13: a chat agent's conversation is fitted to its model's
  // window in js/chat/trim.js, not cut to a fixed size here.
  // 6402, down 2: a request carrying pictures is shaped for the model in
  // js/agent-shape.js withPictures, instead of refused here.
  // 6385, down 17: what each picture provider is sent and sends back is
  // js/picture-make.js; only the sending is here.
  // 6362, down 23: a reply being written is formatted and paced by
  // js/chat/live-text.js, not written here as raw text.
  // 6363, up one: the chat can take a connected system's resource as an
  // attachment, picked with @ in the message box; the picking and the reading
  // are js/mcp/picker.js and js/mcp/connections.js.
  // 6364, up one: after a reply, a likely next message is offered faint in
  // the empty box; the reading, the asking and the drawing are
  // js/typing/predict.js.
  // 6360, down 4: the three conversation saves are one line each, through
  // js/save-watch.js, which shows a refused save instead of dropping it.
  // 6340, down 20: testing a key is js/key-test.js; only the button and the dot
  // are here. A chosen model its provider no longer lists stays in the menu.
  // 6311, down 29: the everyday agent and the coder share the rules every agent
  // has instead of carrying their own copy, and the coder is told how to choose
  // a look, not which one. Skills are js/skill-library.js; only their use is here.
  // 6315, up four: AI/ML API, one key for the models of many labs. Its key
  // box, its row in the key test, its menu group; the table that names every
  // provider's key carries the rest.
  // 6310, down 5: names nothing used are gone.
  // 6292, down 18: an agent that searches before it answers goes
  // through js/chat/web-search.js too, in place of its own copy of the order.
  // 6293, up one: the box above the chats searches them as it is typed in.
  // 6298, up five: what a message's element depends on besides its data, for
  // js/chat/drawn.js, which draws only the messages that changed.
  'js/app.js': 6298,
  // 4246, up from 4220. The repair pass can now fail over to another model
  // instead of the run abandoning a parsed spec and generating a fresh one from
  // nothing, and it states which validation issues it is repairing. Both are in
  // finalizeOrRepairGeneratedSpec, which is where the run's work was being
  // thrown away.
  // 4132, DOWN from 4246. Reading a model's answer and judging whether the
  // spec it holds is usable moved to src/js/systems/spec.js — the two
  // judgements everything in this mode rests on, and neither could be reached
  // by a check while it sat in here. This file had none at all before.
  // 4112, down again. The arithmetic under every generated record — totals,
  // due dates, sample figures — moved to src/js/systems/money.js. Asking one
  // of those functions a question in four time zones is what found that every
  // generated date had been a day early for everyone east of Greenwich.
  // 3552, down from 4112 and from 4246 where this began. Six hundred lines of
  // the app's own opinion about business software — which industry a
  // description belongs to and what a record in it should carry — moved to
  // src/js/systems/domain.js. Asking that opinion whether it satisfies this
  // mode's OWN validation gate found six kinds of record that did not.
  // 3270: two ERP builders that nothing called were removed.
  // 3272: every screen now names records, shows money and divides a board
  // through src/js/systems/view.js; reaching it takes two lines here.
  // 3271: the dashboards' figures come from src/js/systems/figures.js.
  // 3261: a generated entity keeps the model's fields instead of taking the
  // app's template for its kind of business on top.
  // 3196: stand-in values moved to src/js/systems/samples.js, without the
  // lists of other businesses' dishes, rooms and products.
  // 3219, up from 3196: the calendar moves month to month, says what lies in
  // other months and opens an entry; where it starts is in figures.js.
  // 3163: the icons and which module gets which moved to js/systems/icons.js.
  // 3170, up from 3163: clicking a row redraws a screen that has a detail
  // panel, so the panel shows that row, and puts the list back where it was.
  // 3243, up from 3170: records move through their stages — a board's cards
  // drag and step between columns, a detail panel moves its record on, and a
  // workflow shows its stage counts in place of a Run button that did nothing.
  // The rules for stages are in js/systems/stages.js.
  // 3182: a theme's colours are worked out in js/systems/theme.js.
  // 3244, up from 3182: records link to each other — a link is shown as
  // something to follow and set from the target's records — and numbers can
  // be worked out from others on the record. The rules are in
  // js/systems/relations.js; drawing and saving them is here.
  // 3205: the record form is drawn by js/systems/forms.js.
  // 3202: a system's design goes beyond colour — typeface, density, surface —
  // differs from the last one's, and suits its business; which shells suit
  // which business moved into js/systems/theme.js with the rest.
  // 3250, up from 3202: the opening dashboard has three layouts — the table
  // beside its charts, records by stage, one figure over twelve months — and
  // a new system's differs from the last one's.
  // 3109: the five shells a system is framed in moved to js/systems/shells.js.
  // 3182, up from 3109: a system can be changed by asking — the request, the
  // model's answer built on the system as it was, and the version kept. What
  // it is shown, what of the design is kept and what changed are in
  // js/systems/revise.js.
  // 3193, up from 3182: a system's books come from its own sales and follow
  // them on every save, read-only; one with no sales gets none. Where the
  // sales are and which are billed is in js/systems/books.js.
  // 3226, up from 3193: a system can be saved as one HTML file that runs it in
  // any browser, running this mode's own code; opening on that one system
  // under its own key is here, building the file in js/systems/export-app.js.
  // 3225, down one: a close button that could never be shown is gone.
  // 3226, up one: the run log's Copy button is wired here; reading the log
  // out as text is in src/js/trace-copy.js.
  // 3220, down six. Which model to ask after a failure moved to
  // src/js/model-routes.js, which also tries a retired model's provider again.
  // 3205, down 15: addRecord, which the record form replaced, and a confirm
  // helper nothing asked.
  // 3275, up seventy. A backup can be put back: restoreBackup reads the file
  // through js/systems/backup.js, asks, and adds the system beside the ones
  // already there rather than over them. The Import button became a menu, the
  // shape Export beside it already had, so the restore has somewhere to live.
  // The export itself shrank — it no longer assembles the file by hand.
  // 3290, up fifteen. The two long awaits in a generation — the attempt and
  // the repair pass — now write a line that keeps moving while they wait. One
  // measured run spent two minutes and seven seconds on a single attempt with
  // the line saying what it said at the start, which reads as a hang.
  // 3382, up ninety-two. A generated system could be made by asking and its
  // design changed by asking, and the thing somebody actually keeps a business
  // system for — "Seif paid his due expenses" — meant opening a table and
  // editing cells by hand. This is the run that does it: ask, work out which
  // records change, show exactly what would happen, and write only after that
  // is allowed. The checking of the model's answer and every word the person
  // reads are in js/systems/work.js, where they are read off in a test; these
  // lines are the failover, the confirmation, the snapshot Undo puts back and
  // the control that puts it back — offered only while there is something to
  // put back, and only for the system it was taken from.
  // 3415, up eighteen. A complete system is built before a model is asked
  // anything (js/systems/scaffold.js), so a run cannot end with nothing
  // because every provider was out of credit — which is what one measured run
  // did, ending on a model far too small to design a database.
  // 3421, up six. The system built here now goes through the same
  // finalise a model's answer goes through, which is what makes each screen
  // show its own table, a new record land where the screen reads it, and each
  // system keep its own records.
  // 3425, up four: three calls into js/systems/header-bar.js and the line
  // between them. The bar of controls used to be drawn wider than the header
  // that holds it, so its last controls were cut off and unreachable; the
  // ninety lines that put that right went into that file, not this one.
  // 3429, up four: asking what a system is for before building it — the
  // form and the model's questions. The four lines here hand the answer to the
  // builder; the four hundred that ask it are in js/systems/setup.js and
  // js/systems/setup-dialog.js.
  // 3428, down one. Every system is drawn in the app's own look (js/systems/theme.js).
  // 3229, down a hundred and ninety-nine. The header, the library, the
  // inspector, the run log and the setup form gave way to one thin bar and the
  // agent's conversation; what the agent is told is js/systems/agent.js and
  // its conversation js/systems/agent-chat.js. The per-trade colour lists in
  // the prompts went with the colours they chose.
  // 3206, up nine: a design change is asked for as a short list of edits the
  // app makes, what it plainly asks for read without a model, sent back once
  // with what could not be made, judged by the person's own words. The edits
  // are js/systems/edits.js, which replaced js/systems/revise.js.
  // 3232, up twenty-six: the ERP agent can read a connected system to answer
  // a question and bring records from one into a table, never changing it;
  // and a system holding such records, or a conversation holding such an
  // answer, is not sent to a model that system keeps them from. The reading,
  // the matching and the keeping are js/systems/connected.js; this is the
  // wiring, the confirmation and the Undo.
  // 3231, down one: a storage key nothing has read since the rebuild.
  // 3232, up one. Systems and records are kept in IndexedDB
  // (js/systems/store.js), so the first opening waits until what was kept is
  // read; and a change that could not be saved is shown over the system
  // (js/systems/save-alert.js) instead of being caught and dropped.
  // 3231, down one. Every save is compared with what was kept and the change
  // written down (js/systems/changes.js), with a Changes menu that puts one
  // back (js/systems/changes-view.js); putting back the built-with records and
  // deleting a system ask first; the reset that removed records outright is gone.
  // 3233, up two. Every save asks for the day's backup file of the system and
  // the Export menu's item is attached; the waiting, the writing, what the
  // item says and opening the folder are in js/systems/auto-backup.js.
  // 3237, up four. A shop's sales, purchases and stock are worked out on every
  // save, before the books and the record of changes; a shop is given its
  // tables when it is built; a worked-out field keeps that mark through the
  // gate. The arithmetic and the tables are in js/systems/commerce.js.
  // 3239, up two. A shop's till is a screen the ERP draws, and it is wired
  // once with the save path, the money and the printer; the screen, the day
  // close and the receipts are js/systems/checkout.js and receipt.js.
  // 3241, up two. A shop's reports are a screen the ERP draws, wired once with
  // what saves the shop's tax rate; the figures and the screen are
  // js/systems/shop-report.js.
  // 3242, up one. In a shop the agent can record a sale, a return, a delivery,
  // an expense or a count, or answer from the shop's figures; that is one line
  // here, and the matching, the preview and the answers are
  // js/systems/shop-agent.js.
  // 3253, up eleven. The agent's change to records is made to the records as
  // they are when it is saved, not as they were when it was asked for, so a
  // sale rung up at the till meanwhile is kept; and Undo puts back only what
  // that change did, record by record (js/systems/changes.js), not a whole
  // earlier copy that would take everything recorded since with it.
  // 3254, up one. A shop made by an earlier version is given the newer
  // tables and screens as it is opened (js/systems/commerce.js fit), which
  // only ran when a system was built.
  // 3260, up six. A change to a system itself, its tax rate or its design,
  // asks for the day's backup file too; the asking is one function both
  // saves share.
  // 3259, down 1: names nothing used are gone.
  'modes/systems/mode.js': 3259,
  // 3820, up from 3756. The trace drawer could be read and never taken: no
  // selection, no copy, no file. Most of these lines are the two handlers and
  // the single reader that turns the entries into text for both. The rest is
  // the observer that keeps the viewport's aspect when the drawer changes the
  // canvas's height without the window resizing.
  // 3872, up from 3820. The deterministic stage is now wired in: symmetry,
  // floor contact and unrenderable parts are settled in code before anything
  // is drawn, and the Audit Agent that used to be asked for them — and that
  // added marker geometry of its own — is gone from the pipeline.
  // 3552. The model is now set on the floor from the geometry that exists,
  // measured once the meshes are built, rather than from a part's declared
  // width and radius. A real run lifted a fish by 2.40 on the estimate and
  // left it hanging above the grid.
  // 3792, up from 3768. A model is drawn as one printed piece now — one
  // material for every part, matte, and solid once it has arrived — instead of
  // each part carrying its own colour on top of a colour for its role. The
  // added lines are the note saying why the joins, not the colours, are what a
  // person reads shape from.
  // 3663. The parts are no longer assembled on screen: the mote flight, the
  // scan line it was drawn with, and the per-part stagger are gone, and the
  // model simply fades up whole.
  // 3722, up from 3663. A part whose shape the app cannot build is now read as
  // the nearest one it can — a design that wrote an egg, a pipe and a ring used
  // to arrive as three identical cubes, silently. The run also says when a
  // design came back as plain blocks and balls, which was the model's doing and
  // looked like the app's.
  // 2962. 760 lines of hand-written subject geometry — spoons, knives, swords,
  // a phone, a laptop, a drone, a house, a tower, a human skeleton — reachable
  // from nothing. The only path to them was a padding pass whose caller had
  // already been switched off.
  // 3102, up from 2962. A model now knows how big it is in life: the size is
  // measured from the geometry that exists rather than assumed, shown on the
  // badge and in Properties, editable without rebuilding anything, and applied
  // when a file is written. The added lines are that lens and the note saying
  // why the scene span and the real size are deliberately two different things.
  // 3125, up from 3102. A design can do arithmetic and say "this part, twenty
  // four times around Y" instead of writing out twenty-four positions. The
  // added lines are the two fields that carry a repeat and the named values
  // through, and the prompt that tells a model both exist.
  // 3254, up from 3125. A model can be fused into one solid and cut: the
  // Solidify action builds the field, walks it into a single skin, puts that on
  // screen in place of the parts and writes it instead of them. The added lines
  // are that action and the note saying why it is a snapshot rather than a mode.
  // 3277, up from 3254. The fuse now says whether the thing could be made:
  // one line before export, then each finding with the number it was judged
  // against, so a person can disagree with the limit and not only the verdict.
  // 3283, up from 3277. The export path forced every material to an opacity
  // of 0.86 — a leftover of the reveal animation, harmless on screen and not
  // harmless in a file, because the GLB writer copies opacity into the base
  // colour's alpha. The added lines are the note saying why the number has to
  // be 1 and not merely high.
  // 3303, up from 3283. Mirroring can name its plane now, so an object laid
  // along X — which the prompt asks for — can have the symmetry it actually
  // has. The added lines are the reader that turns a request into a plane,
  // the plane carried onto both halves so a repair pass moves a twin the
  // right way, and the prompt sentence that offers the choice.
  // 3371, up from 3303. Saved projects moved out of the renderer's
  // localStorage and into a file. Most of the added lines are the difference
  // between a save that could fail silently and one that cannot: reading and
  // writing are now asynchronous, a store that could not be read switches
  // writing off rather than letting an empty list overwrite it, projects saved
  // by an older version are carried across once, and every caller says what
  // actually happened instead of assuming it worked.
  // 3397, up from 3371. Exports are written by this app now rather than by a
  // generic mesh exporter, so the bytes can be read back and measured. The
  // added lines are the collector that gathers the scene's meshes and their
  // placements — the placing, joining and mirrored-part winding all happen in
  // src/js/forge/io/scene.js, where they are plain arithmetic and are checked.
  // 3395, down two. OBJ is written by this app as well now, so the second
  // vendored exporter and the branch that loaded it are both gone.
  // 3402, up seven. A part can be exported as 3MF, the one format that states
  // its own unit, so it opens at the size it was designed at without anyone
  // typing a scale. The branch and the note saying why it is worth having.
  // 3413, up eleven. A part can be exported as STEP: a solid a CAD program
  // will edit, rather than a surface it will only look at. The added lines are
  // the branch and the notice that says every time that the body is faceted,
  // because the alternative is somebody opening the file expecting to fillet a
  // curve and finding a many-sided prism.
  // 3534, up from 3413. A part's own dimensions can be changed now — a
  // cylinder's radius rather than a scale factor on two axes that turns it
  // into an oval prism. Most of the added lines are the geometry asking
  // src/js/forge/params.js for every fallback instead of writing its own, so
  // the panel cannot show a number the part was not built with; the rest are
  // the fields and the one-part rebuild behind them.
  // 3604, up from 3534. The parts list is an ordered build list now, not a
  // flat set of labels: every part shows where it falls in the order, can be
  // moved earlier or later, and can be renamed. Order is not decoration — the
  // parts are folded into the solid in it, and cutting a bore then adding a
  // boss is a different object from the reverse.
  // 3604, DOWN from 3717. The selection panel's markup moved to
  // src/js/forge/panel-html.js, where it is a function from a plain
  // description of the selection to a string — so what the panel says can be
  // read in a check instead of matched against this file's source.
  // 3684, up from 3604. A mirrored pair stays a pair: changing what one half
  // IS — its dimensions, what it does to the material — now follows to the
  // other, and the two can be separated when they really should differ.
  // Widening one fin and leaving the other thin did not read as an edit, it
  // read as the app having lost the symmetry it made, and nothing said so.
  // 3722, up from 3684. The four formats this app writes can be opened by it
  // again — somebody who exported a part and wanted it back had been handed a
  // dead end. The reading, the centring and the change of lens from
  // millimetres to the scene's span are all in src/js/forge/io/import.js;
  // what is here is the branch that prefers it over the scene loader.
  // 3757, up from 3722. A mirrored pair follows a move, a turn and a resize as
  // well as a change of size — dragging one fin forward and leaving the other
  // back was the same defect as widening one and leaving the other thin.
  // 3840, up from 3757. A part can be dragged to a new place in the build
  // order. The arrows stay: they are the only way to do it from a keyboard,
  // and a long list is faster to nudge than to drag.
  // 3868, up from 3840. A model can be hollowed to a wall thickness when it
  // is fused — a real wall the geometry has, rather than a lattice a slicer
  // was asked for. The lines are the control, the millimetre conversion, and
  // carrying the number through the rebuilder so it is not dropped in silence.
  // 3896, up from 3868. Reordering a part no longer rebuilds the scene. It
  // took about two seconds on a model of two dozen parts — a long time to wait
  // for a list to move by one line — and threw the selection away and replayed
  // the arrival while it was at it. Nothing about the parts changes when only
  // the order does.
  // 3919, up from 3896. A run that stops now looks stopped. A failed one was
  // left with three stages lit in the working colour, one reading "failed" and
  // two reading "blocked" — the words were honest and the picture said the app
  // was still going. It also says what is left on screen, because a failed run
  // leaves the previous model there.
  // 3947, up from 3919. A generated model records what it was asked for, which
  // model answered, and under what settings — kept with the model rather than
  // in the run log, because the log is cleared on the next run and a saved
  // project outlives every trace.
  // 3961, up from 3947 — but the three model-judging heuristics moved OUT to
  // src/js/forge/capability.js, where they can be read and checked instead of
  // being a silent preference nobody could see. What is left here is the line
  // that says which of a person's own models should manage geometry, before a
  // run rather than after a disappointing one.
  // 3975, up fourteen. The viewport drops multisampling, soft shadows and
  // filmic tone mapping when there is no hardware renderer to resolve them —
  // the difference between a usable viewport and a slideshow on a machine
  // whose driver is too old for hardware compositing. Only the lighting
  // changes; the geometry and the exported file do not, which is the sentence
  // the comment there exists to make, along with why the judgement is read
  // from the host-profile flag and never from the low-gpu class.
  // 3874, down from 3891: copying the trace goes through the shared
  // src/js/trace-copy.js, which the Agent Swarm and the Systems run log use too.
  // 3873, down one: the planner's failover goes through src/js/model-routes.js.
  // 3855, down from 3873: waiting on a model while its plan keeps arriving is
  // src/js/model-routes.js's quietSignal, not a fixed limit of its own.
  // 3859, up four: the run says when a number written as arithmetic could not
  // be worked out. The working-out itself is in the plan gate,
  // src/js/forge/plan-normalize.js, where a sum used to be read as zero.
  // 3686, down from 3859: keeping one subject and centring it moved to
  // src/js/forge/prepare.js, the one path a design takes to the scene, where
  // they run after the assembler at the scene's size instead of before it.
  // 3683, down three: what the assembler found is put into words by
  // describeIssues in the same file, for every kind it can raise.
  // 3684, up one: the design prompt states one unit, millimetres, for every
  // length, in place of the lines that let a design pick its own scale.
  // 3682, down two: applying Improve's answer — in millimetres, and to both
  // sides of a mirrored pair — is src/js/forge/improve.js.
  // 3686, up four: a Scale typed in the panel is read against the scale the
  // model's parts share and keeps a mirror copy's sign. The sums themselves —
  // lengthScale and baseScale — are in src/js/forge/params.js.
  // 3658, down 28: seven small part builders that nothing called any more.
  // 3685, up 27: opening the Forge shows the mark at once as a plain image and
  // fades the 3D mark in when its picture is ready, instead of a dark view
  // while the 3D starts and a mark that appeared with its fade already spent.
  // 3684, down one: nothing added — the budget follows the file.
  // 3720, up thirty-six. hasUserModel() gives the Forge one answer to "is
  // there a model here?", which Export, Improve and the header each used to
  // decide for themselves — so the mark the void opens on was written to a
  // file, offered for correction, and counted as the person's parts. The
  // planner also says when no model is set up, instead of reporting that
  // every route failed.
  // 3724, up four. The three-way prompt classifier is gone, and with it the
  // routes it announced: it never reached the model, so a femur and a doorknob
  // were designed by identical instructions under different names. What a run
  // designs is now worked out per request in js/forge/subject.js and asked for
  // in js/forge/ask-subject.js, and the mode only calls them — four lines more
  // than the classifier it replaced, with two new files carrying the work.
  // 3721, down three: the intro mark is one copy of the picture, not two.
  // 3722, up one: the keyboard help names Ctrl rather than Command off a Mac.
  // 3710, down 12: a provider list and a debugging read-out nothing used.
  // 3712, up two: a click on the canvas picks a part only when its press did
  // not take hold of the gizmo or turn the camera; the rule is in
  // js/forge/press.js, and the mode notes where each press began.
  // 3710, down two: a prompt sent while a part is made waits for it (js/queue.js),
  // and the run's try and finally fit on one line.
  // 3709, down one: handing the 3D context back while away is
  // js/forge/runtime.js away/back.
  // 3726, up 17: where the graphics chip does not draw, or is lost and does not
  // come back, the view is drawn without it. The drawing is js/forge/flat.js;
  // here is the start, the wait and the one line that says so.
  // 3719, down 7: names nothing used are gone.
  'modes/forge/mode.js': 3719,
  // 2928, down from 2980. Whether a swarm's wiring contains a loop, how to
  // open one that does, and where each agent is drawn all moved to
  // src/js/swarm/graph.js. A loop there is not a wrong answer — it is a run
  // that never finishes, spending a person's quota until they stop it — and it
  // is now held to a property rather than an example: for any wiring at all,
  // what comes back has none left.
  // 2717, up seven from 2710 after the starter templates moved out to
  // src/data/swarm-templates.js. A finished run is now kept as a conversation
  // with versions of its files (src/js/swarm/runs.js); starting one and keeping
  // it are the only lines that had to be in the mode.
  // 2462, down from 2717. The output drawer, its file tabs and its site
  // download gave way to the Swarm Workspace (src/js/swarm/workspace.js and
  // workspace-view.js), which shows a kept run as a conversation beside its
  // files and renders agent text only through the shared sanitising renderer.
  // 2472, up from 2462. The agent editor's role icons and temperature readout
  // were wired with handlers written into the markup, which a release never
  // runs; the listeners that replace them take a few more lines.
  // 2419, down from 2472: building a site into one page moved to
  // src/js/swarm/site.js, which inserts files as written.
  // 2424, up from 2419. The Workspace can now ask one of the run's agents for
  // a change (src/js/swarm/talk.js); handing it the way to call an agent is
  // the only line that had to be in the mode.
  // 2437, up from 2424. A kept run's team can run another pass with feedback
  // from the Workspace, carrying on the same conversation. What the team is
  // told and how its work is kept are in talk.js and runs.js; the lines here
  // are the run itself taking a run to continue instead of the top bar's task.
  // 2357, down from 2437. Reading what kind of task a swarm was given, and
  // what that asks of a team, moved to src/js/swarm/task-kind.js unchanged.
  // 2356: a run applies the website rules to a copy of the team, not to the
  // saved team.
  // 2352, down from 2356: section headers left behind by code that moved out.
  // 2277, down from 2352. The per-role provider tables and the failover that
  // took the first model of each provider in menu order gave way to
  // src/js/model-routes.js, shared with the Systems builder and the Forge.
  // 2275, down two. What a web task's agents are told about the site moved to
  // src/js/swarm/web-brief.js; the final agent now runs on what arrived, and
  // a cut-off answer is carried on by the shared router.
  // 2277, up two: an agent with tools is told that what they return is
  // material, not instructions.
  // 2281, up four: the topology and aggregation menus show a saved value they
  // do not list, instead of going blank.
  // 2285, up four: an empty answer fails over instead of counting as done. The
  // cancelling of a call that runs out of time is js/model-routes.js's
  // callWithin.
  // 2275, down ten: which agent plans, makes, checks and delivers is
  // src/js/swarm/team-shape.js.
  // 2305, up 30: a new run asks for details only the person can give before it
  // starts, and ends cleanly when they cancel. What to ask is
  // src/js/swarm/clarify.js and the asking itself src/js/swarm/ask.js; what is
  // left here is handing them the model call and the trace.
  // 2295, down ten: every role's mark moved to src/js/swarm/role-icons.js,
  // which the Result view draws from too.
  // 2299, up four. The trace's zero is now a run clock that is reset where a
  // run begins, rather than a start time fixed when this module loaded — which
  // stamped every run with how long the app had been open.
  // 2320, up twenty-one. What a team owes is worked out from the task in
  // src/js/swarm/deliverables.js instead of being looked up by category, so
  // attachPlanningMetadata reads the architect's own answer, has it checked,
  // and takes the room per dependency from the size of what is being made.
  // Three fixed lists left js/swarm/task-kind.js in the same change.
  // 2349, up twenty-nine. A run works out what it owes for the task being run
  // rather than the one the team was made for, so a saved team run on a
  // different request no longer carries the first request's deliverables. Both
  // run paths now work on a copy, and the trace names what the run owes.
  // 2380, up thirty-one. A run asks a model what this task needs handed back
  // before the team is built — js/swarm/ask.js makes the call, the same way it
  // asks the person for details only they can give — and what comes back is
  // written into the copy the run works from. The two askings now share one
  // set of dependencies.
  // 2395, up fifteen. Each agent is told which deliverable is its own and
  // which belong to the others, from js/swarm/deliverables.js, and an input
  // that had to be cut short now says so instead of arriving looking whole.
  // 2396, up one. The tool picker offers the person's own documents, which it
  // had no entry for — so the one source a team is most likely to be wanted to
  // read could not be switched on for it.
  // 2412, up sixteen. An agent's turn is one await, minutes long on a queued
  // free model, and the line above it never moved — so a team of five looked
  // the same whether it was working or dead. The words are decided in
  // js/trace-live.js; this is the wiring and the deadline it is given.
  // 2454, up forty-two. A run reported "task done" while two of its six agents
  // had returned an error, and nothing ever looked at what the team handed
  // back. The reading is in js/swarm/project-check.js, which needs no model;
  // what is here is counting the agents that could not answer, and saying in
  // the trace what that reading found.
  // 2452, down two: what an agent is shown of the work before it moved to
  // js/swarm/context.js, where it can be checked on its own.
  // 2471, up nineteen: one round putting right what the app's own reading
  // found. The reading is in js/swarm/project-check.js and the asking is in
  // js/swarm/ask.js beside the run's other two calls; this is the wiring, and
  // the run status while it happens.
  // 2438, down five: a team is sized to its task and to one computer when it
  // is local; a short task's team is built without a designer call; an answer
  // that is only a call is not taken as work; each agent is given the tools a
  // run allows; and the deliverer's answer is the result. The rules are
  // js/swarm/task-kind.js, js/swarm/team-shape.js, js/swarm/clarify.js and
  // js/swarm/deliverables.js, and what a build agent is held to moved to
  // js/swarm/team-shape.js.
  // 2453, up fifteen: a pass whose agents did not all finish can be finished,
  // running only those agents and the ones after them, with what the rest
  // answered kept. Which agents, and what the run keeps to do it, are
  // js/swarm/runs.js and js/swarm/schedule.js; this is the wiring.
  // 2461, up eight: a run whose task is about a connected system is offered
  // its reading tools, only when every model the run uses may see its
  // records, and a run holding records is not run again or answered on a
  // model its system keeps them from. The deciding is js/mcp/connections.js
  // offerForRun and heldForModels; this is the wiring.
  // 2462, up one: a finished run keeps the trace it left, for the report on
  // it (js/swarm/debug-report.js).
  // 2466, up four: a task typed in the bar for a new God Agent team is that
  // team's goal, and the blueprint that was open keeps its own task.
  // 2463, down three: dragging an agent is listened to once in mount, in
  // place of a page-wide listener for each agent at each redraw, and the
  // canvas reads its wheel through js/wheel.js.
  // 2461, down 2: names nothing used are gone.
  'modes/agent-maker/mode.js': 2459,
  // 2582, down from 2705. Reading money and adding it up moved to
  // src/js/finance/amounts.js. Asking it what it made of a figure found that a
  // debit written the way every ledger writes one — in brackets — was being
  // read as positive, so money going out was counted as money coming in.
  // 2377, up one: renderReport gives every chart its own id before drawing,
  // through ensureChartIds in src/js/finance/charts.js.
  // 2376, down one: a parseAmt wrapper nothing called.
  // 2357, up four: a request naming a connected system reads it first, as an
  // attachment, and a conversation holding records a model may not see is
  // not sent to it. The deciding is js/finance/connected.js; this is the wiring.
  // 2361, up four: a request sent while one is under way waits in the queue
  // and is sent when it ends (js/queue.js).
  // 2358, down 2: names nothing used are gone.
  'modes/finance/mode.js': 2358,
  // 2692, down from 2715 — the first time this file has moved. Deciding which
  // model to try when one will not answer went to src/js/chat/failover.js.
  //
  // Worth recording about this file: most of it is CoderMode, one closure of
  // about two thousand lines holding the Coder's screen code and its shared
  // state. legacyRun, which an earlier note here named instead, is about fifty
  // lines; that figure came from measuring to the next top-level function
  // rather than parsing. The closure's separable pieces — terminal colour,
  // export, file names — have moved out; splitting the rest is restructuring,
  // not extraction.
  // 2630, down one: the context meter reads the model's own context from
  // js/model-limits.js instead of a comment promising it one day.
  // 2611, down 19: an explorer toggle with no button, a failover wrapper, and
  // a pickProject and state getter on HC_CODE that nothing reached.
  // 2608, down three: a reply is drawn by HCMarkdown.renderUntrusted.
  // 2619, up 11: a Keep/Undo row only for a change that happened, and a move
  // gets the two rows its two records need.
  // 2624, up five: a stopped or failed run closes its unfinished turn, so the
  // next message is one a provider accepts.
  // 2632, up eight: a run gives its commands a stop key, and Stop ends them.
  // 2636, up four: Undo asks before putting a file back over edits made
  // since the agent's change, and a no leaves the button as it was.
  // 2603, down thirty-three: its two loops built the tool list from two
  // identical copies of one function, now platform/tauri/hashgentic.js toolList.
  // 2608, up five: a single run is offered the tools of a connected system its
  // request is about, runs them through the one approval gate, and does not
  // send a conversation that read records to a model that system keeps them
  // from. The deciding is js/mcp/connections.js forRun; this is the wiring.
  // 2642, up 34: a run keeps a record of what it changed and what proved it,
  // is sent back to run the project's test when it finishes after changing
  // code with nothing proven, and ends by saying what was proven; the rules
  // are js/code/verify.js, and this is the wiring and the project's checks
  // being found once.
  // 2652, up ten: a small local model is given the tools a coding task needs
  // and a short set of steps, chosen by its size before each run; the tools
  // and the steps are in platform/tauri/hashgentic.js.
  // 2650, down two: the panel's rarely used controls moved to Settings, and a
  // new conversation redraws the panel's own empty screen instead of a copy.
  // 2653, up three: a request carries the files and pictures attached to it,
  // and a saved conversation leaves the pictures out; reading, packing and the
  // panel's attach button, paste and drop are js/code/attach.js.
  // 2664, up eleven: HashGentic is wired once however often it is opened, and
  // a saved conversation is drawn as it ran, with its steps and without the
  // replies the agent was sent back from.
  // 2665, up one: Stop answers no to a question the run left waiting (guard.js).
  // 2651, down fourteen: the model's words as it works are drawn by
  // js/code/live.js, which replaced the waiting dots and the reasoning box.
  // 2653, up two: a request to build a site puts the bar the Swarm's sites
  // are held to into HashGentic's instructions (hashgentic.js siteBrief).
  // 2655, up two: changes left from a last session are one row a file,
  // kept or undone together (platform/tauri/undo.js byFile).
  // 2642, down thirteen: what belongs to one request leaves the instructions
  // for js/code/context.js, so the instructions stay the same between requests.
  // 2636, down six: a comment on what the model is shown says it in a line,
  // the rules being in js/agent-context.js.
  // 2635, down one: the system turn, with the project's notes beside it, is
  // built by js/code/context.js systemTurn.
  // 2634, down one: a nudge and the plan read back go on one copy of the
  // request, and the misplaced comment above toolObject moved onto it.
  // 2637, up three: the loop counts each turn's edits to a file, with
  // whether a check passed in it, for js/agent-policy.js editLoop.
  // 2568, down sixty-nine: the helpers that split a task between agents
  // writing at once are gone, and a second look at a larger change
  // (js/code/review.js) takes their place in a few lines.
  // 2573, up five: the switch that keeps lessons about each project and the
  // button that forgets them, and the lessons read into the start of a
  // conversation (js/code/lessons.js).
  // 2535, down thirty-eight: the Symbols list finds what a file defines
  // through js/code/codemap.js instead of patterns of its own.
  // 2543, up eight: a larger model is given a map of the project's code,
  // made as a conversation begins (js/code/codemap.js).
  // 2545, up two: the loop tells the stop rules whether files changed and
  // whether the plan is done, so a finished agent is told to finish.
  // 2554, up nine: a site the run changed is read the way a browser would
  // before it is called done (js/code/site.js).
  // 2553, down one: a run's steps are drawn, folded and settled by
  // js/code/steps.js, which the mode calls.
  // 2545, down eight: the X that left HashGentic is gone, and with it the
  // code that chose where to go.
  // 2546, up one: a request's asks go with it and to the checks before
  // finishing (js/code/asks.js), and what is left of its plan is said.
  // 2548, up two: a site is read each time the run would finish, and what
  // the last reading found is said under the answer (verify.js proofLine).
  // 2550, up two: a path a model writes from the project's folder is
  // written out from it before the tool runs, in both places tools run
  // (js/code/paths.js).
  // 2551, up one: an answer naming files the project does not have is
  // sent back to find them (js/code/verify.js namedPaths).
  // 2552, up one: the test a small model was told to run and did not is
  // run for it (js/code/verify.js stopCheck).
  // 2553, up one: a model on this computer is shown a small project whole
  // as a conversation begins, where a larger one gets the map
  // (js/code/context.js wholeProject).
  // 2465, down 88: the panel's own list of providers to try, its chain and
  // its ordering are gone, the run being routed by js/code/router.js with the
  // rules the chat's agents use.
  // 2475, up ten: the details its pages state as fact are looked for in what
  // the run was told and read, and sent back once (js/code/facts.js).
  // 2479, up four: how much HashGentic may do without asking is counted from
  // the start of a run to its end, a refusal by the native side is counted,
  // and the menu that chooses it is mounted (js/code/permissions.js).
  // 2480, up one: where a model on this computer runs is read after each run,
  // and said when part of it runs on the processor (js/local-fit.js).
  // 2484, up four: a greeting to a small or mid-sized model is answered without
  // its tools, and a reply that is the tools written back is set aside
  // (js/code/talk.js).
  // 2485, up one: a second look, which is a model call with nothing else on
  // the screen, shows the live line (js/code/live.js).
  // 2483, down two: a new launch starts a new conversation, and the old
  // restore of the last one is gone.
  // 2482, down one: following the answer as it is written is decided by
  // js/follow.js, which the panel calls.
  // 2476, down six: a change waiting to be kept or undone is shown with the
  // session that made it, picked out by platform/tauri/undo.js ofSession, and
  // the comment on rebuilding the rows says it in fewer lines.
  // 2477, up one: an error that ends a run after it changed files says what
  // it made is kept (js/code/router.js keptNote).
  // 2478, up one: the switch that lets HashGentic use long-term memory, off
  // until it is turned on, is wired.
  // 2489, up eleven: light mode for small models. The panel asks js/code/light.js
  // whether a run is in it, offers no tools then, shows the model its history
  // as plain text, turns the files in its answer into the calls a larger model
  // makes, asks again for a file not written whole, has the tests run for it,
  // and wires the setting that chooses which models get it.
  // 2491, up two: the project is read before a run finishes, for a name the
  // request changes that is still written (js/code/verify.js renameOf) and
  // for files the run changed that are not joined up (js/code/wiring.js).
  // 2490, down one: a project folder that cannot be opened again at launch is
  // closed rather than listed, and the file panel lists without asking.
  // 2481, down 9: New chat saves the empty conversation instead of
  // removing what is kept, so the open project survives a restart.
  // 2485, up four: a run that stops at its step limit, or stuck after changing
  // files, runs its finishing checks and asks once for an account of what it
  // did (js/agent-policy.js wrapUp holds the rest).
  // 2486, up one: a request that gives an address or asks for a lookup, on a
  // model given no web tools, is read or searched by the app first
  // (js/code/lookup.js).
  // 2487, up one: what a run took out unasked and is still gone sends it back
  // once before it finishes, then is said under the answer (js/code/keep.js).
  // 2488, up one: a change a smaller model writes as a diff in its reply is
  // made through patch_file, beside light mode's files (js/code/diffs.js).
  // 2469, down nineteen: each tool's word and the argument shown beside it
  // moved to js/code/steps.js, which draws the steps, and a message sent
  // while a run works is read at its next step (js/queue.js).
  // 2471, up two: "Send now" stops only the model step under way, and the
  // run gives that step up for the message and goes on (js/queue.js).
  // 2468, down three: a step's time and its end are drawn by js/code/steps.js.
  // 2470, up two: a request can be brought back to the box to change and
  // send again, from an edit beside its copy.
  // 2469, down one: the words that close a stopped or failed run are made
  // by js/agent-shape.js endedBy.
  // 2353, down 116: the one-shot run the chat called and the tool blocks it
  // drew after a chat render went, with the chat's HashGentic branch.
  // 2354, up one: an empty reply to a note is asked once more, the one line
  // that calls js/code/verify.js askAgainAfterNote.
  // 2355, up one: the files a request needs, found before its first step,
  // the one line that calls js/code/find.js before.
  // 2334, down 21: what the agent loop shows goes through one object, the
  // error in the reply and the change rows among it.
  // 2143, down 191: the loop itself moved to js/agent-loop.js; the mode keeps
  // what it shows, its finishing checks and what it hands the loop.
  // 2141, down 2: Regenerate's own run went to js/code/rewind.js, which
  // rewinds to the request before the reply; the mode keeps how to run it.
  // 2140, down 1: names nothing used are gone.
  'modes/code/mode.js': 2140,
};

console.log('\nFile sizes go down, never up:');
for (const [file, budget] of Object.entries(LINE_BUDGET)) {
  ratchet(file, lines(file), budget, 'move something into its own file rather than growing this one');
}

// index.html is measured differently, on purpose.
//
// A plain line count punishes the thing it is supposed to reward. Moving a
// block of code out of app.js into its own file adds one <script> line here,
// so a shell budget counted naively fails on exactly the change that makes the
// app smaller — and the way to make it pass would be to not extract anything.
//
// So the asset lines are excluded. They are a manifest of what the page loads,
// not content the shell is carrying, and in Stage 3 they stop being written by
// hand at all. What is counted is markup: the shell's own structure, plus the
// mode panels that should not be in it. That number may only fall.
// 627, up two from 625. A comment line and the blank after it, for the one
// script that has to be loaded before the stylesheets rather than by boot.js:
// it decides whether the app's cheap drawing mode is already on for the first
// frame, so loading it late would be the same as not loading it. The tag
// itself is an asset line and was never counted; what is counted is the
// sentence saying why it cannot move, which is the part a reader needs.
// 618, down from 627: the launch background's style block left the page for
// base.css — see production-policy.mjs.
// 615, down three: the selection toolbar's Fix button, shown only where the
// toolbar never appears.
const SHELL_MARKUP_BUDGET = 615;

console.log('\nThe shell holds no more markup than it did:');
{
  const isAsset = (l) => /<script\s+src=|<link[^>]+rel="stylesheet"/.test(l);
  const markup = textLines(read('index.html')).filter((l) => !isAsset(l));
  ratchet('index.html markup lines', markup.length, SHELL_MARKUP_BUDGET,
    'new markup in the shell belongs to whatever owns it');
}

// ── 2. How many things app.js is responsible for ─────────────────────────
//
// Counted from the file's own `// ========= Name =========` banners. Those
// banners are already an admission: someone drew a line because the file had
// stopped being one thing. Sixteen lines drawn inside one closure means
// sixteen things that can see each other's variables whether they should or
// not, which is the actual cost — not the length.
//
// This falls by one every time a section becomes a file.
const RESPONSIBILITY_BUDGET = 14;

console.log('\napp.js holds fewer separate responsibilities over time:');
{
  const banners = read('js/app.js').match(/^\s*\/\/ ={5,} .* ={5,}$/gm) || [];
  ratchet('app.js sections', banners.length, RESPONSIBILITY_BUDGET,
    'a new section in this file is a new file that was not created');
}

// ── 3. No mode markup comes back to the shell ────────────────────────────
//
// These were 1,124 lines — 47% of index.html — of full-screen panels sitting
// in the shared document, parsed on every launch for the one mode the user is
// in. They are now in src/modes/<id>/panel.html and inserted at boot.
//
// The budget is zero and stays zero. This is no longer a debt being paid down;
// it is a line that has been drawn, and the check is what keeps the next
// mode's markup from being pasted into the shell because it was quicker.
const MODE_WRAPS = [
  'sandbox-wrap', 'forge-mode-wrap', 'agent-maker-wrap',
  'system-maker-wrap', 'coder-mode-wrap',
];
const MODE_MARKUP_BUDGET = 0;

console.log('\nMode markup leaves the shell:');
{
  const src = textLines(read('index.html'));
  let total = 0;
  const per = [];
  for (const id of MODE_WRAPS) {
    const start = src.findIndex((l) => l.includes(`id="${id}"`));
    if (start === -1) { per.push(`${id}: gone`); continue; }
    // Walk div depth from the opening tag until it closes. Depth goes above
    // zero on the opening line, so the first time it returns to zero is the
    // wrap's own closing tag.
    let depth = 0, end = start;
    for (let i = start; i < src.length; i++) {
      depth += (src[i].match(/<div\b/g) || []).length - (src[i].match(/<\/div>/g) || []).length;
      if (depth <= 0) { end = i; break; }
    }
    const n = end - start + 1;
    total += n;
    per.push(`${id}: ${n}`);
  }
  console.log(`        ${per.join('  ·  ')}`);
  ratchet('lines of mode markup in index.html', total, MODE_MARKUP_BUDGET,
    'a mode\'s markup belongs in the mode\'s own folder');
}

console.log(`\n${pass} passed, ${fail} failed  (size ratchets)`);
process.exit(fail ? 1 : 0);
