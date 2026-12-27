# HashCortx — Architecture

Tauri v2 desktop application. Rust core, native system webview, vanilla JavaScript frontend. No bundler, no framework, no build step for the frontend — `tauri.conf.json` serves `src/` directly via `"frontendDist": "../src"`.

Roughly **82,000 lines of JavaScript** in `src/` (plus ~20,000 more in vendored libraries) and **about 29,700 lines of Rust** in `src-tauri/src/`, its tests included, measured on 26 December 2026, as are the per-file sizes below; the budgets that stop the large files growing are in `scripts/checks/app-size.mjs`, which is the place to look for a current figure.

> This document describes the tree as it exists today. An earlier version described a planned `core/` + `platform/` split full of files that were never written; that plan is preserved at the bottom under *Abandoned plan* so the intent is not lost.

---

## Real directory structure

```
HashCortX/
├── src/                             frontend, served as-is
│   ├── index.html              634  the shell: the intro screen, the sidebar
│   │                                and the chat column. Nothing else.
│   ├── boot.js                      puts the hidden panels in, then runs
│   │                                every script in order
│   ├── main.js                      bootstrap
│   ├── styles.css                   the second design system, linked last
│   ├── css/                         the shared stylesheets: tokens, base,
│   │                                sidebar, tabs, main, composer, modes, modals,
│   │                                a chat agent's thinking view, and the skills
│   │                                cards
│   │
│   ├── modes/                       one folder per mode. Adding a mode is a
│   │   │                            folder and one line in the manifest.
│   │   ├── manifest.js              the only place a mode is named
│   │   ├── boot.js                  turns that list into the stylesheet, the
│   │   │                            tab button, the markup and the script
│   │   ├── forge/            3,719  offline parametric part generator
│   │   │                            (lines of mode.js; each folder also holds
│   │   │                            mode.css and panel.html)
│   │   ├── systems/          3,259  ERP: the system full screen, and its agent
│   │   ├── agent-maker/      2,452  chain / vote / failover
│   │   ├── code/             2,140  HashGentic: what its agent loop shows, its
│   │   │                            finishing checks, what it hands the loop
│   │   ├── finance/          2,358  financial document analysis
│   │   └── sandbox/            557  security scanner
│   │
│   ├── core/                        pieces taken out of app.js, each with
│   │   │                            its own markup beside it
│   │   ├── settings/  panel.html + memory-pane.js + local-model.js
│   │   │              + model-lists.js (Update model lists)
│   │   │              + search-pane.js (Google's search key,
│   │   │              folded away, since the service closes)
│   │   │              + cloud-keys.js (the switch for key-shaped
│   │   │              text kept from cloud models)
│   │   │              + private-project.js (the open project
│   │   │              marked private)
│   │   │              + browser-pane.js (Chrome and the sites
│   │   │              HashGentic may use, under HashGentic)
│   │   │              + model-temperature.js (each model's
│   │   │              recommended temperature)
│   │   │              + sub-agents.js (the switch for sub-agents,
│   │   │              off to begin with)
│   │   ├── memory/    store.js + map.js + map-panel.html
│   │   ├── agents/    panel.html
│   │   ├── rag/       knowledge-base.js
│   │   ├── sandbox/   pyodide.js    starts, feeds and stops the Python
│   │   │                            worker, with a time limit on each
│   │   └── overlays/  panel.html   templates, preview, the alert dialog
│   │
│   ├── workers/python.js            the Python sandbox: a worker with no
│   │                                way out, loaded only by pyodide.js
│   ├── wheels/                      the Python packages Pyodide does not
│   │                                bundle — python-docx, openpyxl,
│   │                                reportlab and two dependencies. Shipped
│   │                                rather than fetched, because micropip
│   │                                takes them from PyPI, which the policy
│   │                                does not permit. See PROVENANCE.md
│   │
│   ├── data/                        content, not behaviour
│   │   ├── prompts.js          284  every preset prompt and chip row
│   │   ├── cloud-models.js     141  the fallback model catalogue
│   │   ├── skills.js           183  the skills that come with the app
│   │   ├── forge-sample.js      26  the part 3D Forge loads as a sample
│   │   └── swarm-templates.js  135  the Agent Swarm's starter teams
│   │
│   ├── js/                          app.js, and the pieces taken out of it and
│   │   │                            out of the modes. Each piece is pure where
│   │   │                            it can be and has a check file of its own
│   │   ├── app.js            6,298  core: state, chat, agents, tools, providers
│   │   ├── request-cap.js      139  the cap on cloud AI requests: 30 a minute, 6 at once
│   │   ├── providers.js        629  each provider's endpoint and auth, plus
│   │   │                            Moonshot's two hosts and account systems,
│   │   │                            which four the app sends for itself,
│   │   │                            which models read pictures, and the
│   │   │                            tokens each reports, cached ones apart
│   │   ├── picture-make.js     115  what each provider that makes pictures is
│   │   │                            sent, with the pictures to work from, and
│   │   │                            how its pictures are read back
│   │   ├── cloud-model-fetch.js 416 asking each provider what models it has,
│   │   │                            with each model's limits and whether
│   │   │                            its list says it reads pictures
│   │   ├── cloud-catalogue.js  134  keeping those lists, asking again once one
│   │   │                            is six hours old, and what each provider
│   │   │                            answered last time
│   │   ├── model-refresh.js    115  when to look: each half hour, on coming
│   │   │                            back to the window, and once online again
│   │   ├── key-test.js         118  Test, beside a key: asks each provider
│   │   │                            something a wrong key is refused for
│   │   ├── skill-library.js    180  every skill there is, which a request calls
│   │   │                            for in each mode, and what goes with it
│   │   ├── skill-files.js       35  the only way to the person's own on the
│   │   │                            disk, from Settings alone
│   │   ├── skill-pane.js       226  Settings, Skills: the cards, the editor,
│   │   │                            and adding one by hand, folder or paste
│   │   ├── model-limits.js     349  how long an answer each request asks for,
│   │   │                            the limits a provider names when it refuses,
│   │   │                            what a conversation is sized by, and
│   │   │                            whether a model can hold a whole job
│   │   │                            before it is started on it
│   │   ├── cloud-model-memory.js 151 the model list a provider gave last time,
│   │   │                            and when to ask again after it failed
│   │   ├── model-names.js      219  provider, display name, size class,
│   │   │                            and the line telling a model which it is
│   │   ├── model-now.js        141  the model answering now, in the title bar
│   │   │                            of every workspace
│   │   ├── model-speed.js      140  how long each model's answers take and when
│   │   │                            one ran out of time, so a model is chosen
│   │   │                            by how it answers, not only by its name
│   │   ├── model-routes.js     445  which model a run asks next, by why the last
│   │   │                            one failed, what it can hold and how it has
│   │   │                            answered; models a provider says are gone;
│   │   │                            waiting on a stream; a call cancelled when
│   │   │                            its time is up; one question asked until a
│   │   │                            model can answer it
│   │   ├── local-context.js    188  how much a local model is given room to
│   │   │                            read: sized to the request, so Ollama never
│   │   │                            drops its instructions, from 4,096 up; the
│   │   │                            window it is loaded with kept unless it is
│   │   │                            measured pushing the model off the graphics
│   │   │                            chip; and what it can do: tools, pictures,
│   │   │                            or search only
│   │   ├── local-apps.js       201  models on another local model app: found
│   │   │                            on the usual ports, offered, and read the
│   │   │                            way an Ollama reply is
│   │   ├── local-keep.js        87  how long a local model stays loaded once
│   │   │                            it is not used: the setting, and nothing
│   │   │                            that holds it for good
│   │   ├── local-place.js      101  where a local model runs: Automatic, the
│   │   │                            graphics chip only, or main memory
│   │   ├── local-fit.js         87  whether a local model fits on the graphics
│   │   │                            chip, and how much of it is in main memory
│   │   ├── local-speed.js       95  how fast each local model writes on this
│   │   │                            computer, so a step that costs a slow
│   │   │                            model a long wait can be left out
│   │   ├── local-client.js     297  the one request to a local model and the one
│   │   │                            reading of its reply: words, thinking and
│   │   │                            tool calls as they arrive, each answer
│   │   │                            ending where its window does; loading
│   │   │                            a model while the message is written;
│   │   │                            a model that ran out of graphics memory
│   │   │                            asked once more with Ollama placing it;
│   │   │                            and what to say when the local model app
│   │   │                            refuses this app
│   │   ├── tool-text.js        559  a tool call a model wrote in its words, in
│   │   │                            each of the ways local models write one,
│   │   │                            its JSON broken by a file's text included
│   │   ├── model-profile.js    205  what each model family needs: whether it
│   │   │                            thinks, whether its thinking goes back
│   │   │                            with tool work, the sampling it takes,
│   │   │                            and whether it is rated strong enough
│   │   │                            to start sub-agents
│   │   ├── agent-shape.js      886  images, tools and tool results per provider,
│   │   │                            a model that cannot take tools held by
│   │   │                            Ollama to one answer shape, or told them in
│   │   │                            words, carrying on an answer that was
│   │   │                            cut off, timing every answer, and tool calls
│   │   │                            or Python runs a model wrote as text, and
│   │   │                            where a conversation's reusable start ends
│   │   ├── agent-context.js    430  what the model sees of a long agent run,
│   │   │                            sized to the model and to its window when
│   │   │                            known, older output set aside
│   │   │                            in steps so each request is the last with
│   │   │                            more on the end, the project's notes with
│   │   │                            the first request, earlier requests rolled
│   │   │                            into the ledger's note as a new one begins
│   │   ├── run-ledger.js       259  what a run left standing, from its messages
│   │   │                            alone: each request's open asks and limits,
│   │   │                            the files changed, the checks run, the plan;
│   │   │                            written as a note of a set size
│   │   ├── agent-policy.js     401  what may run together, when to stop, and
│   │   │                            when the same file is changed too often
│   │   ├── run-view.js         683  a run's steps grouped into phases on the
│   │   │                            rail, Finding to Reviewing, each folding to
│   │   │                            one line of what it did; the brief: each
│   │   │                            ask of the request with its state; the
│   │   │                            receipt under the answer, each row from a
│   │   │                            record, with Keep all and Undo all; and a
│   │   │                            card for each sub-agent, side by side
│   │   │                            while they work at once; another try
│   │   │                            offered when a run ends short
│   │   ├── run-signal.js       229  the run signal: one line for a run, a wave
│   │   │                            per phase as wide as it took and as tall
│   │   │                            as it did, with marks where the app
│   │   │                            checked in, you added a message or a step
│   │   │                            failed
│   │   ├── agent-loop.js       373  the HashGentic agent loop, from a request
│   │   │                            to its answer, with no screen of its own:
│   │   │                            what it shows and needs is handed in, and
│   │   │                            the sub-agents a strong model may start
│   │   │                            in it, their changes joining its record
│   │   ├── rag-search.js       119  knowledge-base ranking: keywords,
│   │   │                            cosine, rank fusion
│   │   ├── rag-store.js        123  how a document becomes passages —
│   │   │                            chunking must cover the whole text
│   │   ├── memory.js           285  reading facts from a message, ranking them
│   │   ├── vector-map.js       404  placing memory vectors on a flat picture
│   │   ├── url-safety.js       103  addresses the fetch tool may reach
│   │   ├── page-text.js        137  a fetched web page, as text a model can read
│   │   ├── page-facts.js       248  what a fetched page holds besides its words:
│   │   │                            pictures, logo, colours, contact details and
│   │   │                            its other pages; and a plain results page read
│   │   │                            as search results
│   │   ├── pdf-text.js         125  a PDF, as text
│   │   ├── markdown-safe.js    208  link sanitiser, escaping, and the renderer
│   │   │                            for text a model wrote
│   │   ├── fences.js           139  code fences, read as the chat draws them —
│   │   │                            everything that looks for code uses it
│   │   ├── follow.js            98  following words as they arrive, and letting
│   │   │                            go when the reader scrolls up — every chat,
│   │   │                            mode and trace scrolls through it
│   │   ├── wheel.js             68  a wheel on a canvas, read as a pinch, a
│   │   │                            mouse notch or two fingers moving the view
│   │   ├── prompt-privacy.js   127  the app's own instructions, kept to the
│   │   │                            model: never shown, exported or repeated
│   │   ├── text-safety.js      131  characters a person cannot see and a
│   │   │                            model still reads: found, taken out of
│   │   │                            material, or shown as codes
│   │   ├── secret-shapes.js    103  the files that usually hold keys, told
│   │   │                            apart by name, and text shaped like a
│   │   │                            key, kept from cloud models and from
│   │   │                            every report
│   │   ├── save-watch.js       119  saving conversations and keys to the web
│   │   │                            view's storage, and a bar over every mode
│   │   │                            when a save is refused, with a backup, or
│   │   │                            when kept conversations cannot be opened
│   │   ├── export-format.js    471  the shared half of every export, and the
│   │   │                            chat's PDF layout
│   │   ├── diff.js             171  line and word diffs behind the change views
│   │   ├── edit-history.js      90  undo and redo for hand edits
│   │   ├── trace-copy.js        81  a run's trace, selected and copied as text
│   │   ├── trace-time.js        88  when a trace line was written, as a stopwatch
│   │   ├── trace-live.js       191  a trace line that says what is happening
│   │   │                            while a model is being waited for
│   │   ├── queue.js            373  messages sent while a model is working, kept
│   │   │                            above the box until it is free
│   │   ├── drop.js              65  a file dropped on a workspace goes to that
│   │   │                            workspace
│   │   ├── model-plan.js     1,078  a generated 3D model's parts, made trustworthy
│   │   ├── power.js            260  stops work nobody can see
│   │   ├── retired-storage.js   41  clears what a removed feature saved
│   │   ├── host-profile.js     141  whether this machine can draw, and its OS,
│   │   │                            known before the first frame
│   │   ├── stream/             390  reading a streamed answer off the wire —
│   │   │                            the one place a response body is read;
│   │   │                            a failure sent inside a 200 reply, thinking
│   │   │                            told from the answer, and a free model that
│   │   │                            never starts left after 45 s
│   │   ├── chat/             3,183  what a model is told, which to try next
│   │   │                            (an agent's turns too), the web searches
│   │   │                            an agent makes, what its code printed,
│   │   │                            what a model thought before it answered,
│   │   │                            a reply formatted as it is written,
│   │   │                            whole-number arithmetic and the days between
│   │   │                            dates done exactly, the time anywhere, what
│   │   │                            a model reads kept apart from what it is
│   │   │                            asked, only the messages that changed
│   │   │                            drawn again (drawn.js), and a
│   │   │                            local agent's turn in steps: the app or the
│   │   │                            model decides, the app acts, the model answers,
│   │   │                            and a reply's diagrams, with Mermaid loaded
│   │   │                            the first time one is shown, and what an
│   │   │                            agent's answer is held to before it is
│   │   │                            shown on the shared loop: every part of
│   │   │                            the question, no search said that did not
│   │   │                            happen, no detail or cited paper nothing read
│   │   │                            gives, no grade without a search behind it, and
│   │   │                            a chat agent's run handed to that loop with a
│   │   │                            state of its own (every agent but HashCortx
│   │   │                            Lite, those a person makes included, on a cloud
│   │   │                            model; those on this computer keep the chat's
│   │   │                            older loop, their conversation fitted to the
│   │   │                            model's window and the person told what it
│   │   │                            could not see; a message sent while it works is
│   │   │                            read at its next step), and a chat's title,
│   │   │                            written once by its own model after the first
│   │   │                            answer, never over the person's own, and a
│   │   │                            PubMed search's papers with the retracted and
│   │   │                            the preprints marked, and the notice an agent's
│   │   │                            answer closes with, added by the app, and the
│   │   │                            record a reply's view of an agent's work is
│   │   │                            drawn from, written from its steps, and
│   │   │                            where the conversations of Chats, HashGentic
│   │   │                            and 3D Forge are kept (IndexedDB, moved
│   │   │                            across once from localStorage, read back
│   │   │                            before the old copy goes)
│   │   ├── mcp/              1,829  connected systems over MCP: which of a
│   │   │                            system's tools only read, each tool pinned
│   │   │                            to what was switched on, what an agent is
│   │   │                            told of one switched off, the protocol in
│   │   │                            both generations, the ready-made ones and
│   │   │                            how a key is presented, the connections
│   │   │                            with their Settings section, what the
│   │   │                            HashGentic and a Swarm run are offered of them,
│   │   │                            and reading a system's records, which the
│   │   │                            ERP and Finance share
│   │   ├── typing/             407  suggestions in the message boxes: a likely
│   │   │                            next message after a reply, the rest of a
│   │   │                            phrase typed before in that box, kept on
│   │   │                            this computer, and the faint layer over the
│   │   │                            box that draws them
│   │   ├── code/             12,832  HashGentic: terminal colour, export, file names,
│   │   │                            patch_file's text work and numbered reads,
│   │   │                            the line endings a new file takes from
│   │   │                            the project,
│   │   │                            the film and TV tools and when they are
│   │   │                            offered, and what the last films looked
│   │   │                            like so the next is another,
│   │   │                            where a name is defined and every place
│   │   │                            that uses it, in one answer (uses_of),
│   │   │                            the record of what proved a change and what
│   │   │                            sends it back before finishing, the files
│   │   │                            attached to a request, the live line
│   │   │                            while the model works, what the app adds
│   │   │                            to a request beside the person's words, the
│   │   │                            project's top folder, notes and latest
│   │   │                            commits at the start, its repository as
│   │   │                            git's own files record it, its git tools
│   │   │                            as fixed lines, whether those notes
│   │   │                            changed since last time, a small project
│   │   │                            whole for a model on this computer, and
│   │   │                            an outline of a larger one's folders,
│   │   │                            a command's output in short for the model,
│   │   │                            and narrowed by the filters it is piped into,
│   │   │                            the commands it does not run because they
│   │   │                            would look at the result, not check it,
│   │   │                            the person's own Chrome on the sites they
│   │   │                            list, asking before it types or presses,
│   │   │                            a search's matches grouped by file and
│   │   │                            sized to the model, what a message sent
│   │   │                            while it works is (a correction, more, or
│   │   │                            for after), the files a request
│   │   │                            needs, found before its first step, a
│   │   │                            file read before it is changed, and the
│   │   │                            files that use a name a change alters,
│   │   │                            what a run that has read from outside and
│   │   │                            holds private material may send out,
│   │   │                            the plan it keeps for a request, whether an
│   │   │                            edit left brackets or quotes unbalanced, a
│   │   │                            second look at a larger change, the
│   │   │                            lessons it may keep about a project, and
│   │   │                            what each source file defines, for the
│   │   │                            Symbols list and the map of the project
│   │   │                            a larger model is given, a site it
│   │   │                            changed, read as a browser would, with
│   │   │                            the scripts from other sites it added, the
│   │   │                            steps of a run as the reply shows them,
│   │   │                            a request's asks as a checklist, what an
│   │   │                            edit took away unasked, what a
│   │   │                            request says to leave alone, the details
│   │   │                            its pages state as fact that nothing it
│   │   │                            read says, what it looks up first for a
│   │   │                            model given no web tools, and how much
│   │   │                            it may do without asking (Plan only, Manual,
│   │   │                            Accept edits, Auto) with the menu that
│   │   │                            chooses it and what Plan only leaves out,
│   │   │                            the skills it may use, told of or put
│   │   │                            with a request by the model's size,
│   │   │                            Word and Excel files read and changed as
│   │   │                            lines,
│   │   │                            and the rules for a sub-agent a strong
│   │   │                            model may start for part of a big task:
│   │   │                            what each kind is given, its own
│   │   │                            conversation and limits, and its report
│   │   │                            checked by the app, off until switched
│   │   │                            on in Settings, and another try offered
│   │   │                            to a run that ended short: once more
│   │   │                            with a hint, or a new conversation on a
│   │   │                            stronger model the person has,
│   │   │                            and where its conversation and Sessions
│   │   │                            are kept (IndexedDB, moved across once
│   │   │                            from localStorage), and the person's own
│   │   │                            folders, never looked through unasked
│   │   ├── swarm/            5,132  Agent Swarm: what kind of task it is,
│   │   │                            how many agents it needs, here or in
│   │   │                            the cloud, and a team cut to that,
│   │   │                            how strong each model is for its roles,
│   │   │                            what THIS task's deliverables are, the
│   │   │                            one call that asks a model for them and
│   │   │                            which agent writes which of them,
│   │   │                            who plans, makes, checks and delivers,
│   │   │                            what to ask the person before a run,
│   │   │                            the mark drawn beside each agent,
│   │   │                            layout, scheduling, fencing, what a web
│   │   │                            task's agents are told about the site,
│   │   │                            the openly licensed photographs found
│   │   │                            for it on Openverse,
│   │   │                            a site's files and the one page built
│   │   │                            from them, each run kept as a
│   │   │                            conversation with versions (IndexedDB),
│   │   │                            and the Result view that shows it, where
│   │   │                            its agents, or the whole team, can be
│   │   │                            asked for changes, the agents that did
│   │   │                            not finish run again on their own, and
│   │   │                            two versions of a file compared
│   │   ├── forge/            6,366  Forge: fields, surfaces, units, the plan
│   │   │                            gate, the one path a design takes to the
│   │   │                            scene and whether it holds together,
│   │   │                            applying Improve's answer, whether a click
│   │   │                            picks a part, the 3D runtime read once,
│   │   │                            frames drawn only when the view changes,
│   │   │                            the view drawn by the processor where the
│   │   │                            graphics chip does not draw (flat.js),
│   │   │                            and io/ — STL, OBJ, 3MF and STEP
│   │   ├── systems/          7,692  ERP: where systems and records are kept
│   │   │                            (IndexedDB) and the warning shown when a
│   │   │                            change could not be, every change to the
│   │   │                            records and putting one back, a backup
│   │   │                            file a day, a shop's sales, purchases and
│   │   │                            stock worked out on every save, the till,
│   │   │                            its receipts and the day close, a shop's
│   │   │                            reports: profit, expenses, reorder list,
│   │   │                            and the agent's work in a shop, spec, money, domain,
│   │   │                            the generated books,
│   │   │                            a design change as a short list of edits
│   │   │                            the app makes, how every screen shows a record, the
│   │   │                            figures its dashboards are worked out from,
│   │   │                            stand-ins for values a model left out, and
│   │   │                            the agent: what it is shown and what is
│   │   │                            done with what it says (a build asked about
│   │   │                            before a name or place is made up, no change
│   │   │                            claimed that did not happen), its
│   │   │                            conversation, what its builder is told, and
│   │   │                            reading a connected system: answering from
│   │   │                            its records and bringing them into a table
│   │   ├── finance/            976  Finance: reading amounts, working out a
│   │   │                            report from its figures, drawing charts,
│   │   │                            what the model is told, and a connected
│   │   │                            system's records read into a report
│   │   ├── sandbox/            161  Sandbox: the instant pattern scan, run
│   │   │                            before any model reads the code, and the
│   │   │                            code as its models are given it
│   │   ├── io/zip.js           181  a stored zip, used by 3MF and downloads
│   │   └── vendor/                  marked, highlight.js, DOMPurify, mermaid,
│   │                                pdf.js, jsPDF, SheetJS, and three/ —
│   │                                core + module + add-ons + utils, r184,
│   │                                all local, none fetched; PROVENANCE.md
│   │
│   └── platform/
│       ├── index.js                 detects browser vs Tauri
│       └── tauri/
│           ├── hashgentic.js        HC.code.* file and shell tools, the list
│           │                        of them a model is offered, and how
│           │                        HashGentic is set up for a model's size
│           ├── guard.js             HC.guard.request() permission dialog, and
│           │                        the check that never asks, for what the
│           │                        app reads on its own
│           ├── outside.js           a command Windows' sandbox could not carry
│           │                        out: which failures, and what is asked
│           ├── undo.js              saves what a file held, and puts it back
│           │                        and, for Redo, an undone change again
│           ├── provider-bridge.js   the four providers a web page cannot call,
│           │                        sent by the app and read back as a Response
│           ├── save.js              puts a file the person asked for on their disk,
│           │                        where a save dialog says
│           ├── browser.js           HashGentic's link to the person's own Chrome,
│           │                        nine commands by name
│           └── keychain.js          API key bundle (localStorage, see SECURITY.md)
│
├── src-tauri/
│   ├── src/
│   │   ├── main.rs                  entry point, and the helper Chrome starts
│   │   ├── lib.rs                   plugin registration and builder
│   │   ├── app_menu.rs         100  the menu bar on macOS
│   │   ├── commands/
│   │   │   ├── shell.rs     1,487   process execution: denylist, timeout, stop,
│   │   │   │                        closed stdin, output cap, no secrets for the agent,
│   │   │   │                        programs found where tools are installed,
│   │   │   │                        and on Windows a project's own program by
│   │   │   │                        its path from the command's folder
│   │   │   ├── host.rs        158   which programs of a fixed list are here,
│   │   │   │                        found as files, nothing run, names only
│   │   │   ├── git_commit.rs 436   a commit the person agreed to: two fixed git
│   │   │   │                        lines, run with their own git setup, so it
│   │   │   │                        is signed as their commits are
│   │   │   ├── git_remote.rs 292   a push, pull or fetch the person agreed to:
│   │   │   │                        one line from a fixed table, their own
│   │   │   │                        sign-in, no way to force
│   │   │   ├── embed.rs       376   sentence embeddings, run natively
│   │   │   ├── env_names.rs   145   the settings an environment file names,
│   │   │   │                        never their values
│   │   │   ├── skills.rs      390   the skills of the project and the person,
│   │   │   │                        from fixed folders, text only, read only
│   │   │   ├── skill_store.rs 394   the person's own written, added and moved
│   │   │   │                        out of the way, from Settings alone
│   │   │   ├── office.rs       95   a Word or Excel file read, or changed, inside
│   │   │   │                        the project's rules
│   │   │   ├── checkpoint.rs  819   what a file held before the agent changed it,
│   │   │   │                        and whether it has changed since
│   │   │   ├── net.rs         872   resolves a hostname and refuses private ones
│   │   │   ├── provider.rs    694   SambaNova, NVIDIA, Cloudflare and Kimi
│   │   │   │                        Code, at fixed addresses only; and a
│   │   │   │                        model app on this computer, by port
│   │   │   ├── mcp.rs         850   connected systems: address and secret kept
│   │   │   │                        together, out of the page's reach; requests
│   │   │   │                        only to that address, ten methods, no redirect
│   │   │   ├── mcp/oauth.rs 1,456   signing in to one through the browser: where
│   │   │   │                        to sign in, PKCE, the answer on a one-time
│   │   │   │                        address, the tokens kept here and renewed
│   │   │   ├── fs.rs        1,980   filesystem bridge, applies the denylist;
│   │   │   │                        a write replaces a file whole or not at all;
│   │   │   │                        UTF-16 text stays UTF-16; a file another
│   │   │   │                        program holds open is said so in words
│   │   │   ├── keychain.rs    102   one-time migration out of the old Keychain
│   │   │   ├── export.rs      265   writes a file the user named in a save dialog
│   │   │   ├── erp_backup.rs  247   the ERP's daily backup files, in
│   │   │   │                        ~/.hashcortx/erp-backups, the newest 30 kept
│   │   │   ├── forge_projects.rs 185 saved Forge models, in ~/.hashcortx/forge
│   │   │   ├── receipt.rs     97   a till receipt, opened in the browser to print
│   │   │   ├── swarm_site.rs  137   a Swarm-built site, opened in the browser
│   │   │   ├── usage_log.rs   142   appends token counts to usage.jsonl
│   │   │   ├── notch.rs       201   HashNotch live-activity ping
│   │   │   ├── audit.rs       231   append-only audit log, bounded
│   │   │   └── browser/              HashGentic in the person's own Chrome:
│   │   │       ├── mod.rs     244   the four messages the extension sends,
│   │   │       │                    and the commands Settings and HashGentic use
│   │   │       ├── helper.rs   72   what Chrome starts: passes messages, no window
│   │   │       ├── link.rs    283   the private link: a socket file, or on
│   │   │       │                    Windows a pipe for this account only
│   │   │       ├── install.rs 319   the helper file Chrome reads, and on
│   │   │       │                    Windows the key that names it; the
│   │   │       │                    extension's files, carried in the app
│   │   │       ├── sites.rs   272   the person's site list and its switches
│   │   │       └── steps.rs   510   one step at a time, checked; answers cleaned
│   │   ├── office/                  Word and Excel files, changed in place:
│   │   │   ├── mod.rs           84  a file as lines, and a change to those lines
│   │   │   │                        put back into it, then read again and
│   │   │   │                        compared before anything is written
│   │   │   ├── pack.rs         344  the package both are: its parts, their check
│   │   │   │                        sums and sizes, a part not changed copied as
│   │   │   │                        it is
│   │   │   ├── xml.rs, parts.rs     a part's tags by their place in it, and how
│   │   │   │                        parts are joined
│   │   │   ├── sheet.rs, book.rs    a workbook: a line for each cell, sheets,
│   │   │   │                        tables, styles
│   │   │   ├── values.rs, formula.rs, calc.rs
│   │   │   │                        what a cell holds, a formula read whole, and
│   │   │   │                        the results a change reaches, where they are
│   │   │   │                        certain
│   │   │   └── word.rs, page.rs     a document: a line for each paragraph and
│   │   │                            table row, changed word by word
│   │   ├── film/                    films HashGentic makes from a page it wrote:
│   │   │   ├── mod.rs          326   the four commands: a chapter of the guide, chosen
│   │   │   │                       frames with checks, a whole film, and its music
│   │   │   ├── render.rs       477   draws each instant in order, in several tabs
│   │   │   ├── browser.rs      401   the hidden browser: found, started on an empty
│   │   │   │                       profile with nowhere to go, and ended
│   │   │   ├── serve.rs        270   the film's folder, at a random address on this
│   │   │   │                       computer only
│   │   │   ├── encode.rs       609   frames joined into a movie, a GIF or pictures
│   │   │   ├── presets.rs      143   the shapes and formats
│   │   │   ├── audio.rs        459   notes and hits into sound, at an even loudness
│   │   │   ├── compose.rs       98   a score checked, and written whole or not at all
│   │   │   ├── check.rs        675   what is wrong with a drawn frame, in words
│   │   │   ├── watch.rs        183   what the finished frames show: an empty
│   │   │   │                       opening, black, nothing moving; and colours
│   │   │   ├── direction.rs    341   a look suggested for a brief
│   │   │   ├── guide.rs         74   the chapters, one at a time
│   │   │   ├── live.rs         351   tests with a real browser and FFmpeg, run by name
│   │   │   └── kit/                 the page a film begins from, what it draws
│   │   │                            with, and the chapters
│   │   ├── tv/                      TVs on the home network, a fixed list of actions:
│   │   │   ├── mod.rs         368   the two commands, what each action weighs, and
│   │   │   │                       the stand-in TV the tests pair with
│   │   │   ├── find.rs        349   asks the network once, and keeps only TVs
│   │   │   ├── link.rs        150   the home network only; the encrypted link held
│   │   │   │                       to the certificate a TV first showed
│   │   │   ├── paired.rs      113   the keys TVs gave, for this account only
│   │   │   ├── roku.rs        155   Roku, and what a Cast device says it is
│   │   │   ├── lg.rs          198   LG
│   │   │   ├── samsung.rs     161   Samsung
│   │   │   └── helpers.rs     238   Android TV through adb, Apple TV through
│   │   │                           atvremote, one fixed line each
│   │   └── security/
│   │       ├── agent_sandbox.rs 982 the sandbox around the agent's commands:
│   │       │                    macOS's own, bubblewrap on Linux, and on
│   │       │                    Windows the places windows_fence.rs closes
│   │       ├── windows_fence.rs 632 how it is made on Windows: a marked,
│   │       │                    restricted copy of the account's access, in
│   │       │                    a sign-in of its own
│   │       ├── denylist.rs  1,071   hardcoded blocked paths and commands
│   │       ├── root_jail.rs   370   the open folder as a boundary, and the paths
│   │       │                    outside it the person approved
│   │       ├── navigation.rs   75   the window shows the app and nothing else
│   │       └── private_dir.rs 146   ~/.hashcortx, readable by its owner only
│   ├── tests/windows_sandbox.rs     the sandbox on a real Windows, in GitHub's
│   │                                checks: the app's own program is started
│   ├── models/bge-small-en-v1.5/    bundled embedding model, MIT, 34 MB
│   │                                compiled into the binary; PROVENANCE.md
│   ├── build.rs                     the build script; stops a build that would
│   │                                close at once on the computer making it
│   ├── cpu_check.rs                 the decision it makes, and its tests
│   ├── cpu-check/                   a package with no dependencies whose build
│   │                                script asks the same, so the refusal comes
│   │                                before the rest is compiled
│   ├── capabilities/default.json
│   ├── windows/                     the setup file with the search model: its
│   │                                look at the processor, and what adds it
│   ├── icons/
│   ├── Cargo.toml
│   └── tauri.conf.json
│
├── extension/                       the HashCortX extension for Chrome, so
│   │                                HashGentic can work on sites the person lists
│   ├── manifest.json            20  four permissions; each site asked for apart
│   ├── background.js           319  the link to the app and HashGentic's steps,
│   │                                one at a time, in its own tabs only
│   ├── page.js                 273  reads a page, types and presses; never into
│   │                                a secret box; stops at a sign-in or a check
│   ├── sites.js                 52  the site list, read as the app reads it
│   └── popup.*                 163  Stop, and asking Chrome for each site
│
├── scripts/run-checks.mjs           npm run check: runs the list in package.json
│                                    several at a time, prints each whole, in order
│
├── scripts/checks/                  the automated frontend checks — 270 files,
│   │                                all loading the real source
│   ├── syntax.mjs                   every loaded script parses
│   ├── guard.mjs                    what the Permission Guard refuses,
│   │                                asks about, and lets through
│   ├── rag.mjs                      how retrieval orders its results
│   ├── agent-context.mjs            what the model sees of a long run
│   ├── agent-loop.mjs               the agent loop run with a scripted model
│   │                                and no page at all
│   ├── replay.mjs                   invented runs replayed step by step:
│   │                                what each request sends, and that it
│   │                                changes its start only where the rules
│   │                                say it may
│   ├── provider-replies.mjs         invented replies in each provider's
│   │                                shape, read by the app as what they are
│   ├── lib/                         what several checks share: the assets
│   │                                the page loads, invented runs, invented
│   │                                provider replies, the order of HashGentic's
│   │                                finishing checks
│   ├── agent-policy.mjs             what may run in parallel, when to stop
│   ├── export.mjs                   CSV, PDF text, filenames, markdown
│   ├── layout.mjs                   the CSS mistakes that clip text
│   ├── power.mjs                    what stops when nobody is looking
│   ├── native-surface.mjs           which files may reach the machine
│   ├── usage.mjs                    every path records real token counts
│   ├── dom-ids.mjs                  every element lookup resolves, or is
│   │                                written down as deliberately absent
│   ├── diff.mjs                     both files rebuild exactly from the diff
│   │                                the HashGentic panel shows before you undo
│   ├── undo.mjs                     a change is put back, or refused — never
│   │                                reported as undone while it still stands
│   ├── rag-store.mjs                chunking covers every character of a
│   │                                document, over random inputs
│   ├── url-safety.mjs               where the agent's fetch tool may go
│   ├── providers.mjs                every provider endpoint is inside the
│   │                                Content Security Policy
│   ├── live-text.mjs                a reply being written: formatted, never
│   │                                a mark shown, at a reading pace
│   ├── picture-make.mjs             each picture provider's request and
│   │                                answer, pictures to work from included
│   ├── imports.mjs                  every import resolves to a file that is
│   │                                actually there
│   ├── markdown-safe.mjs            which links in a reply are safe to click
│   ├── agent-shape.mjs              how the conversation reaches each provider
│   ├── model-names.mjs              provider, name and class of a model
│   ├── memory.mjs                   what is remembered, and found again
│   ├── save.mjs                     where a file the user exports ends up
│   ├── retired-storage.mjs          what is cleared at launch, and that
│   │                                nothing still in use is
│   ├── forge.mjs                    what 3D Forge reports as finished
│   ├── theme.mjs                    the colour budget per stylesheet
│   ├── no-emoji.mjs                 no mark is a picture typed as text —
│   │                                the app, the checks, the Rust, the build
│   │                                config, the hooks and the docs, plus what
│   │                                the app asks a model to write
│   ├── controls.mjs                 every control the markup offers is wired
│   ├── csp.mjs                      the security policy against the code:
│   │                                every host the source builds is allowed,
│   │                                every host allowed has something that
│   │                                builds it, and only WebAssembly may be
│   │                                compiled from a string
│   ├── modes.mjs                    a mode is a folder named once
│   ├── css-layers.mjs               no selector is declared in two sheets
│   ├── app-size.mjs                 the ratchets: app.js and the shell may
│   │                                shrink, never grow
│   ├── extraction.mjs               a module taken out of app.js is loaded
│   │                                first and reads no name it does not own
│   └── bridge.mjs                   window._H exposes what is called, and
│                                    only what is called
│
├── scripts/app-test/                the real app, built, opened and used by a
│                                    script in every mode on macOS, Windows and
│                                    Linux, with a picture of each (run.mjs);
│                                    page.js is what runs inside the page;
│                                    installed.* open a finished download
│
├── scripts/bench/coder/             the HashGentic benchmark: twenty-two tasks
│                                    with hidden checks, run in a sandbox
│
├── .github/workflows/ci.yml         runs both, plus cargo check and test, and
│                                    the app itself on each system;
│                                    on Windows, check:windows as well
├── .github/workflows/installers.yml makes the four downloads and tries each;
│                                    started by hand, publishes nothing
│
├── docs/
│   ├── ARCHITECTURE.md              (this file)
│   ├── BRAND.md
│   ├── SECURITY.md
│   ├── future/build.yml             an early build workflow, not in use
│   └── assets/                      the README's pictures and awards, and the
│                                    art of the release pages
│
├── scripts/gen-icon.py              legacy — does NOT produce the shipped icon
├── MODES_GUIDE.txt
├── LICENSE                          MIT
└── README.md
```

There is no `ai.rs`, no `allowlist.rs`, and no `platform/browser.js`. `core/` holds only what has been taken out of app.js: the settings panes, memory, the knowledge base, the start of the Python sandbox, and the markup of the agents panel and the overlays. `.github/workflows/ci.yml` only checks the code. The downloads are made by `.github/workflows/installers.yml`, started by hand on the release's commit: two for macOS and two for Windows, each installed and opened before it is kept. It publishes nothing; a release is still made by hand.

---

## How the layers actually talk

```
src/js/*.js  ──▶  window.HC.*        ──▶  Tauri IPC  ──▶  src-tauri/src/commands/*.rs
(renderer)        (platform/tauri/)                        (Rust, applies denylist)
```

A command written without `async` runs on the main thread, and the window waits for it. Every command that can take more than a moment — the shell, a page read, a search over a project, reading, writing and moving a project's files and their safety copies, an export, loading the embedding model, a provider request — is `async` and does its work on a worker thread; `off_main` in `commands/mod.rs` is the shared way to do that. Work on the agent's files goes through `reading` and `changing` beside it, so a change is still made alone, as it was on one thread. `scripts/checks/native-surface.mjs` lists the commands that may stay on the main thread.

**Two things worth knowing, because they surprise people:**

1. **Most AI requests do not go through Rust.** `app.js` calls `fetch()` in the renderer, straight to the provider, with the person's key in a request header. The exceptions are SambaNova, NVIDIA, Cloudflare and Kimi Code, whose servers refuse a web page: `commands/provider.rs` sends those, to fixed addresses, and it also reaches a model app on this computer at a port the person's app uses. A connected business system is reached only through `commands/mcp.rs`, which keeps its sign-in secret, and the tokens a browser sign-in leaves (`commands/mcp/oauth.rs`), away from the renderer. Rust also reads web pages for the agent's fetch tool (`net.rs`) and handles the filesystem, the shell, embeddings, undo checkpoints, exports, and the audit and usage logs.

2. **The denylist is enforced in Rust, not JavaScript.** `guard.js` raises the permission dialog, but `fs.rs` and `shell.rs` consult `security/denylist.rs` independently. A compromised prompt that talks its way past the dialog still cannot read `~/.ssh` — through either door: `fs.rs` judges the path, and `shell.rs` judges the working directory and the command text. Both doors are covered by tests in `denylist.rs` and `shell.rs`.

---

## The cross-module bridge

`app.js` is a monolith, and the mode files load after it as separate `<script>` tags, written by `modes/boot.js` from the manifest. They share state through a global bridge that `app.js` publishes near the bottom of the file:

```js
window._H = {
  get state() { return state; },
  runOneTool,
  memAdd, memRecall, memAutoExtract,
  appendAssistantToolCallTurn,
  appendToolResult,
  ...
};
```

This is the seam to respect when adding a mode: **never import across mode files directly** — go through `_H`. It holds 35 members: the 34 something calls, plus `registerMode`, which is the documented way for a mode to register itself even though every mode currently writes `window._registeredModes` directly.

`scripts/checks/bridge.mjs` holds that to equality in both directions, because both ways of getting it wrong are silent. It was 38 members with 23 of them unused — and, worse, three names were *called and never exposed*: `memAdd`, `memRecall` and `memAutoExtract`. HashGentic agent's `remember_fact` and `recall_facts` tools call through this object and the system prompt tells the model it has them, but the call sites are written defensively, so the model was told "Memory not available" every time instead of anything failing. That feature had never worked.

`modes/code/mode.js` additionally exposes `window.HC_CODE`, which the chat uses to open HashGentic's audit log. HashGentic runs in its own workspace with its own message box; the chat never sends to it.

---

## Design rules

1. `src/platform/` is the only place allowed to touch `window.__TAURI__`. Enforced by `scripts/checks/native-surface.mjs`, which also pins the set of files outside it that may invoke a command, and the modes that must invoke none.
2. Every file, shell and fetch action an agent can take goes through `guard.js` before it runs, and the file and shell ones are checked again in Rust against the denylist. The other native commands take nothing an agent chooses a destination with: a fixed file under `~/.hashcortx`, a path from a save dialog the user answered, or a provider picked from a fixed table.
3. Every guarded action is appended to the audit log, allowed or denied.
4. `src/main.js` only bootstraps — no feature code.
5. One folder per mode in `src/modes/<id>/` — `mode.js`, `mode.css`, `panel.html` — named once in `modes/manifest.js`. Nothing else in the app names a mode. Cross-module access goes through `window._H`. Enforced by `scripts/checks/modes.mjs`, which also counts how many shared files still name each mode and refuses to let that number rise.
6. Third-party libraries are vendored into `src/js/vendor/`, never fetched from a CDN at runtime — **with exactly one exception**: Pyodide, whose CPython runtime and bundled wheels (pandas, numpy, matplotlib) are fetched on first use and are far too large to ship. It is the only reason `script-src` and `connect-src` still name a CDN, and they name only the runtime's own path on it. The three packages Pyodide does *not* bundle — python-docx, openpyxl and reportlab — are vendored in `src/wheels/` and installed from the app's own origin, because the alternative was permitting PyPI, and this rule is what says vendor the library instead. three.js, its four loaders and SheetJS used to be fetched too; they are vendored now, which is what makes 3D Forge and spreadsheet import work offline.
7. No bundler and no framework. This is a constraint, not an oversight: it keeps the application itself small, and it lets a reader trace a button to the Rust function it triggers without a source map. The download for Apple chips is 45 MB and the one for Intel Macs, which leaves out the 34 MB embedding model, is 13 MB — a cost paid once, deliberately, so the knowledge base works offline.

---

## Known architectural debt

- `app.js` is still a 6,298-line monolith, down from 8,682. Out so far: the prompt library, the fallback model catalogue, the settings panes, the provider endpoints and model lists, the agent's context and request shapes, the reading of a streamed answer, and of a PubMed search's papers. What is left is mostly the send pipeline, message rendering and the agent loop, which are tied to the app's shared state rather than being separable pieces, and `scripts/checks/app-size.mjs` holds the ceiling so it cannot drift back.
- The HashGentic mode is one closure of shared state holding most of its screen code; its separable pieces — terminal colour, export and file names — are out, and what is left needs restructuring rather than moving.
- The header rework only touched normal chat, and six modes restyle the topbar without having been checked against it.
- The frontend's automated coverage is `scripts/checks/` — 14,549 checks over retrieval, the Permission Guard, the agent loop, exports, layout, idle power, the native surface, the usage log, element lookups, diffs, undo, knowledge-base chunking, fetch addresses, cloud providers, module imports, markdown safety, agent request shapes, model identifiers, memory, the vector map, names that are called, functions used as values, and each mode's extracted pieces — the Forge plan gate, the generated ERP books, agent scheduling, the Finance charts, HashGentic's terminal, export and patching, and stream reading. They load the real source.
- **`npm run models` asks each provider what still exists.** The fallback
  catalogue in `src/data/cloud-models.js` is what the picker shows before any
  provider has been asked, and it is a table of other people's decisions.
  Some of it had been retired each time this was run. OpenRouter, SambaNova and
  NVIDIA publish their catalogues with no key; the rest are read from the page
  each publishes about its models, or from its catalogue when a key is in the
  environment, and it says which of the two it went by. Not in CI — it needs
  the network.
- **`npm run align` measures every button.** An icon button drawn 28px tall
  kept the app's general button padding, leaving 8px of room inside it for a
  15px mark: the mark could not fit, so centring it had nothing to centre in
  and it sat below the middle. Every rule involved was correct on its own, so
  nothing that reads the stylesheet could find it. This opens each mode and
  compares where a button's contents ended up with the box they had to sit in.
  Like the sweep it needs a real browser, so it is not in CI.
- **`npm run bench:coder` measures HashGentic on real tasks.** Twenty small
  projects and two large ones, each with a task and a hidden check the agent
  never sees: fix a bug a test exposes, add a feature to a written spec,
  rename across files, refactor with the tests kept green, edit a settings
  file, build a page, answer a question without changing anything, and, in a
  project of a few hundred files with a server, a web app, dependencies and
  build output, find where a change belongs and rename a function used
  across it. A large project is grown from a few files by a script beside
  the task, so its many files are not kept in the repository. It runs the real app in a
  headless browser with a local model, or a cloud one whose key is set in the
  terminal that starts it, and records what passed, the minutes, steps,
  failed edits, tokens (those a provider served from its cache apart) and the
  seconds a local model spent reading, so a change to the agent is measured
  rather than guessed at. A cloud key reaches only the headless browser, the
  browser reaches only that provider, and every record is scrubbed of keys
  before it is kept. Everything happens in one temporary folder: file requests
  outside the task's project are refused, and every command runs in the macOS
  sandbox with writing allowed only in that folder, the home folder unreadable
  and no network. `--self-test` shows each check fails on the untouched
  project and passes on a reference answer, and `--smoke` runs one task with a
  scripted stand-in for a model, to show in seconds that the loop still sends
  the agent back to make a change it wrote into its reply, lands the edit,
  sends it back to prove it, and tells the person what was proven. It needs macOS, a browser and, except for those two, a local model,
  so it is not in CI.
- **`scripts/app-test` opens the real app.** The GitHub checks build a copy of it on macOS, Windows and Linux, open it in its own window and use every mode as a person does: a chat, a HashGentic run with Undo, the Skills screen, 3D Forge, Finance, the Sandbox, the ERP, an Agent Swarm team, Python, a PDF, and a restart. The native side and the security policy are the real ones; the model is a stand-in, and the file dialogs are answered for. It fails on a script error, a refusal by the policy, a screen with nothing drawn on it, or a 3D view without the part in it. It does not cover a real model, a TV, a linked Chrome or a cloud provider.
- **`npm run sweep` drives the UI**, which the checks cannot: it opens each mode in a headless browser, clicks every control visible from a cold start, and reports what throws. It is not in CI — it needs a real browser — and it covers each mode from cold, not states that need content. Before it existed nothing caught a broken button; it was written after a menu was found that opened, closed, wrote no file and said nothing.
- The build is unsigned. See [SECURITY.md](SECURITY.md).

---

## Abandoned plan

The original design called for a platform-agnostic `core/` layer — pure JS, testable in a browser without Tauri — sitting behind a `platform/` abstraction with `browser.js` and `tauri/` implementations, so that a mobile target would need only a new `platform/` folder. Phase 1 got as far as pulling the mode files out of `app.js` into `src/js/`, and they have since moved again into `src/modes/<id>/`. `core/` has now been started — it holds the settings panes taken out of app.js — but it is nothing like the platform-agnostic layer that was planned, and `platform/` still holds just the Tauri bridge files.

It is recorded here because the goal is still sound. It is not recorded as current structure, because it is not.
