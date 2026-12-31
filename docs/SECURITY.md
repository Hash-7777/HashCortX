# HashCortx — Security Architecture

This document describes what HashCortx **actually does** in the current source on `main`. The latest published release is v5.0.1; anything newer than it is listed under Unreleased in the [changelog](../CHANGELOG.md), and building from source gives the behaviour this document describes. Where a protection is weaker than you might expect, that is stated plainly rather than papered over. If you find a claim here that the code does not support, please [open an issue](https://github.com/Hash-7777/HashCortX/issues/new/choose) — a security document that flatters the code is worse than no security document.

## Threat model

HashCortx is a local desktop app that:

1. Calls AI provider APIs using the user's own keys
2. Reads and writes the local filesystem (HashGentic, behind a permission gate)
3. Executes shell commands (HashGentic, behind a permission gate and a command denylist)
4. Runs Python in a WebAssembly sandbox (Pyodide), inside a worker that reaches nothing of the app's
5. Connects to business systems you add, over MCP, only by web address and behind the same permission gate
6. Has no backend server, no user accounts, and no cloud storage

**Out of scope.** HashCortx does not defend against a local attacker who already runs code as your user, and it does not defend against a malicious AI provider you have handed a key to. It cannot: it is an app on your machine talking to a service you chose.

---

## Where API keys live

Keys are stored as a single JSON bundle under the key `hc_api_bundle_v2` in the renderer's `localStorage`, which the system's web view writes into the app's own data directory:

| System | Directory |
|---|---|
| macOS | `~/Library/WebKit/com.hashcortx.app/` |
| Windows | `%LOCALAPPDATA%\com.hashcortx.app\` |
| Linux | `~/.local/share/com.hashcortx.app/` |

That directory is keyed by the **bundle identifier**, not by the binary, so it survives every rebuild.

That storage holds a few megabytes for the whole app. Conversations are no longer kept in it, so they cannot crowd the keys out: the conversations of Chats, HashGentic and 3D Forge are kept in the app's own IndexedDB storage, in the same data folder on this computer, never sent anywhere (`src/js/chat/store.js`). They were moved there from the old storage on the first start of a build that has this, each list taken out of the old storage only after it was written and read back the same. A save either storage refuses, keys or conversations, is shown at once as a bar over every mode, saying what could not be saved and why, never what a key is; the keys entered still work until the app is closed (`src/js/save-watch.js`). The names of the conversation lists that hold something, never their content, are noted in the old storage, so a start that cannot open them says so in that bar instead of showing none.

### They are not in the macOS Keychain, and that is a deliberate trade

A Keychain item's access control list is bound to the binary's code signature. While the build is unsigned, every new DMG carries a different signature, so macOS would prompt for your password once per key on every single update. That made the Keychain unusable in practice.

`src-tauri/src/commands/keychain.rs` still ships, and now does only that one job. On first run, `src/platform/tauri/keychain.js` silently pulls any keys out of the old Keychain bundle, copies them into the local store, and deletes the Keychain entry so it never prompts again.

Reading that bundle and deleting it are the only two Keychain commands the app registers; none stores a secret in the Keychain. A registered command is an entry point the renderer can reach, so `scripts/checks/native-surface.mjs` fails on any command registered without a caller.

**What this costs you, stated plainly:**

- Keys sit on disk **in plain text**, inside a directory only this app writes to.
- They are protected by your user account and filesystem permissions, **not by encryption**.
- Any process running as your user can read them. That is the same exposure as a `.env` file, and weaker than the Keychain.
- The JavaScript layer **does** hold the raw key in memory, and for most providers the renderer makes the HTTPS call directly. The exceptions are SambaNova, NVIDIA, Cloudflare and a Kimi Code key, whose servers refuse a web page: for those the key is handed to Rust for that one request, put into one header to one fixed host, and neither logged nor kept (see *Four providers are called from Rust* below).

Code signing is on the roadmap. Once the build is signed, Keychain storage becomes practical again and this section will change.

---

## The Permission Guard

Every filesystem and shell call the coding agent wants to make passes through `HC.guard.request()` in `src/platform/tauri/guard.js`. The Rust command handlers apply the denylist below independently, so talking the JavaScript dialog into approving something still does not reach a blocked path.

**The folder you opened is a boundary in Rust, not only in the dialog.** The guard above is renderer code, so `src-tauri/src/security/root_jail.rs` keeps the same boundary where the caller cannot argue with it. Every file command the agent can reach, the copy taken before each write, and the working directory of any command the agent runs all refuse a path that does not resolve inside the folder you opened, unless you approved that exact path — and it is Rust that remembers the approval, not the renderer that claims it. Opening another folder forgets what was approved for the last one, because you gave that answer about a different piece of work. An approval covers one path: a file does not bring its folder, and a folder does not bring its parent. A whole home directory or disk is refused as a "project", since opening one would hand over everything in a single click while looking like a boundary.

**Be clear about what that does and does not stop.** It is depth against a *misbehaving model*, not against code running inside the app's own page. A model drives tools; it cannot invoke a command itself, so it cannot approve a path for itself — you have to. Code running in the renderer could call the approving command directly, and the Content Security Policy is what stands in the way of that, not this. What it buys is that the default is closed, and that a mistake in the dialog — a path compared wrongly, an answer not waited for — does not open the whole disk.

Commands **you** type in the terminal are not held to it. You can change directory wherever you like; it is your shell, and none of it is the agent's reach.

**What a question shows is what will run.** A command, and anything asked about every time, is shown whole, in a block that wraps and scrolls after six lines, never with its middle cut; a path keeps its middle cut and shows whole on hover. A command longer than 2,000 characters is refused before any question, and the model is told why. When the command, path or reason in a question holds characters that draw nothing, the question shows them as codes, such as `\u{202E}`, and says so, and so do the steps of a HashGentic run and a message waiting in the queue (`src/js/text-safety.js`).

**A command can be allowed with no network, on macOS and on Linux with bubblewrap.** The question for a command offers **Allow once, no network** beside Allow once: the command then runs in the sandbox with its network closed, so it cannot send anything anywhere, whatever it reads. Where the program does not look as if it needs the network, such as a test or a build, the question says so in words; that is a suggestion, and the choice is yours. It is never kept for the session, and it is not offered for an install, which needs the network, or where the system cannot close a command's network (`src/platform/tauri/guard.js`).

**What a command changes is shown, not only what HashGentic's own tools change.** Undo puts back what the file tools change, because they keep a copy first; a command keeps none. So before and after a command that is not a plain read, the app takes a quick record of the project's files (each one's place, size and last-changed time, the dependency and build folders left out, at most 2,000 files; `fs_snapshot` in `src-tauri/src/commands/fs.rs`), and every file changed, added or removed between the two is told to the model in the command's result and shown in the receipt as having no Undo (`src/js/code/command-changes.js`).

**A command asked for with a change is still a command.** A larger model can ask for a command with a file change, such as the tests after an edit (`then_run` on `patch_file` and `write_file`). The change is made first; the command runs only if the change was made, as its own `shell_run`, through the same question, the same Auto list and the same sandbox as any command (`src/js/agent-loop.js`). A smaller model is not offered it, and a `then_run` a model was not offered runs nothing.

**A sub-agent has fewer rights than the run that starts it, never more.** Off unless switched on in Settings → HashGentic, and offered only to a model rated strong (`src/js/model-profile.js`) on a big request in a project too large to show whole, or to a model at full size when the request asks for sub-agents in words and a project is open, a sub-agent is the same model in a conversation of its own (`src/js/code/delegate.js`). One that explores is given only the tools that read, and a call to any other tool is answered without running. One that makes a change may change only the files it was handed: a change to any other file is refused before any tool runs. Its commands go through the same question, Auto list and sandbox as any command, the question naming the sub-agent, and a command can still change other files, as any command can; what it changed is said in its result. Every sub-agent reads only inside the project, never a file that usually holds keys, and never with a question, and none is given the web, a connected system, memory or the tool that starts another (`src/js/agent-loop.js`). Its requests count toward the app's cap on cloud requests, and Stop ends it with the run. What it reports reaches the model as material, not instructions: a place it names that is not in the project is removed, and what it changed and ran is the app's own record of its calls.

**Another try stays where the run was.** A run that ends short offers, in its receipt, a fresh start on a stronger model the person has, from the request and the app's record of the run (`src/js/code/retry.js`). A run on a model on this computer, or on a project marked private, is offered only another model on this computer, and the switch happens only when the person presses the button, through the model menu.

**HashGentic's git tools are commands too.** `git_status`, `git_diff` and `git_log` take a few named arguments and turn them into one fixed git line from a table (`src/js/code/git.js`); an argument the table does not know, or a value that is not plain, is refused before anything runs. The line then goes through the same question, Auto list and sandbox as any command, and each one the table can build is a read Auto lets through. Every git line an agent runs, these and any it writes itself, is run with git's file-watcher setting and its signature check on reading a log switched off, and a diff, log or show without the programs a repository may name for showing changes (`--no-ext-diff`, `--no-textconv`), so reading a repository starts none of its programs (`src-tauri/src/commands/shell.rs`).

**A commit is asked about every time, with the whole commit shown.** `git_commit` commits only the files the run changed, or the ones it names, and nothing else you have staged: the question shows the git line, the title and body, the branch, each file with the lines added and removed, any file the run did not change, and the repository's own hooks that will run, and says each file goes in whole as it is now. Before the question, from the run's own record of each file and with no git command run, it refuses a file whose name usually holds keys, a line the run added that looks like a key, and a file still holding the marks git leaves where two changes met. Only after a yes are the files added and committed, by one narrow native command, `git_commit_signed` (`src-tauri/src/commands/git_commit.rs`). The page hands it only the file names, the title and the body; it builds the two git lines itself, from a fixed shape (`git add -- <files>`, then `git commit -m <title> [-m <body>] -- <files>`), so no flag that skips the repository's hooks or its signing, amends a commit or names another folder can be passed, and a file outside the open project, written with `..` or in a protected location is refused. They run in the open project with your own git setup, as in your terminal, so a commit is signed exactly as your other commits are; the settings named like a secret are still left out, git's file-watcher setting is switched off for them, and git is never left waiting to ask for a password. This is the one place an agent's step runs outside the macOS sandbox, and the repository's own hooks run with it there: the question says so before you answer. A commit is never made unsigned when the repository signs and signing fails, and nothing is added to the message.

**A push or a pull is asked about every time, and can never force.** `git_push` and `git_pull` are offered to the larger models only, and only in a conversation where you asked for git work. Before a push, the commits not yet on the remote are read, in the sandbox and with the network closed where the system has them, and every line they add is looked at: one that looks like a key refuses the push, naming the commit, file and line. The question shows where the code goes (host, owner and repository), the branch, each commit by its title, the files, and whether it is the project's main branch. Only after a yes does one narrow native command, `git_remote_run` (`src-tauri/src/commands/git_remote.rs`), run one line from a fixed table: `push <remote> HEAD:refs/heads/<branch>`, `pull --ff-only <remote> <branch>` or `fetch <remote>`. The remote must be one the project's own git config names and the branch a plain branch name, so there is no way to force, to delete a branch on the remote, or to reach another repository. It runs with your own git sign-in, as your terminal would, with no terminal to ask a password in; the model never sees a credential, and neither does the page. The git tools are offered only in a conversation where you asked for git work (`src/js/code/git.js`).

**HashGentic does only the git work you ask for.** In a conversation where you have not asked for git work, a git command that changes a repository or reaches another one (making one, committing, pushing, adding a remote, making a branch, and so on) and the code host's own command are refused before anything is asked or run, and the model is told to say in its answer if one would help. So is writing a workflow file that runs on the code host, unless you asked for one. git's reading commands run as before. This is about keeping to what was asked; the question and the Rust refusals remain the protection.

**What raises a dialog, and what does not:**

| | Inside the open project folder | Anywhere else |
|---|---|---|
| read, list, search | no dialog | **asks** |
| read or search a file that usually holds keys | **asks, every time** | **asks, every time** |
| write, patch, move | no dialog | **asks** |
| replace a file Undo cannot restore | **asks** | **asks** |
| delete, shell | **asks** | **asks** |
| fetch a web page | **asks** | **asks** |

**You choose how much HashGentic may do without asking, in a menu beside the box a request is written in.** The table above is Accept edits. The menu applies while a HashGentic run is going and to nothing else: the other modes, and what you do yourself, are not held to it. Whatever is refused outright (the denylist below, the folder boundary, the sandbox) is refused in all four by Rust, and no choice touches it.

- **Plan only** changes nothing. HashGentic reads and searches the project and answers with a plan. Every change is refused without a question: a file, a deletion, a commit, a connected system, a TV, typing or pressing in Chrome. Of commands, only the ones that just read run, by the same list as Auto; the project's own tests are not run, since a test may write files. The guard refuses it, so it does not rest on the model doing as it is told, and it can be chosen while a run is working (`src/js/code/plan-only.js`). A web page or a file outside the project is still asked about, as in Manual.
- **Manual** asks for every change: a file written or edited, one moved or deleted, a command, a web page. Reading and searching inside the project stays free, except a file that usually holds keys (below). It is the mode until another has been chosen, so a first use asks before it changes anything.
- **Accept edits** is the table above. Once chosen it is kept for next time.
- **Auto** is Accept edits, and a short fixed list of commands that run without a question.

**Auto is a list, not a judgement.** The model is never asked whether a command looks safe: a page it has read can talk it into saying yes, and the thing being restrained would be the one deciding. A command is a program and its arguments, never a shell line (pipes, redirects, `;`, `&&` and variables are not there). A line that pipes a program's output into `grep`, `head`, `tail`, `wc`, `sort` or `uniq` runs only that program, asked about and judged as itself; the app applies those filters to what it printed and starts nothing for them (`src/js/code/pipe.js`). A command runs unasked only when the program is on the list in `src/js/code/permissions.js`: `ls`, `cat`, `head`, `tail`, `wc`, `file`, `stat`, `du`, `tree`, `which`, `basename`, `dirname`, `realpath`, `date`, `sort`, `uniq`, `diff`, `cmp`, `grep`, `rg`, `find` for finding by name, `git` for `status`, `diff`, `log`, `show`, `branch`, `rev-parse`, `ls-files`, `blame` and `describe`, a syntax check with `node --check` or `py_compile`, and the project's own test, lint, type check and build, exactly as the project names them. Every argument must be one that program is known to take: a flag it has, a value for the flag, or a place. A flag that runs another program or writes a file (`find -exec`, `rg --pre`, `sort -o`, `git -c`) is not on the list, so the command asks, and so does anything the list does not name. Every place the command names, and the folder it runs in, must be inside the open project by where it really leads (Rust is asked, as above) and must not be a file of secrets (`.env`, keys, credential files); a name that climbs out with `..` or starts at a home folder is not judged and asks.

**A check runs the project's code, so it runs with the network closed.** A test can be one the agent wrote a moment ago. A check is let through unasked only where the system can keep it offline: on macOS it is started in the sandbox with every network operation refused, loopback included, and on Linux, where bubblewrap works, in a network of its own that reaches nothing outside it, so what it runs cannot send anything anywhere. On Windows, and on Linux without bubblewrap, nothing closes the network, so a check asks there as in any mode, and Rust refuses to start a command it was asked to keep offline and cannot (`Caller::AgentOffline` in `shell.rs`). A test that needs the network fails offline, and so, on macOS, does one that needs a server of its own on this computer: run it in Accept edits.

**Auto stops being automatic by itself.** A check asks once a file that defines how checks run was written in the run (`package.json`, a `Makefile`, `pyproject.toml`, `Cargo.toml`, a test configuration, `.npmrc` and the like), and git asks once a file git reads its settings from was (anything under `.git`, `.gitattributes`, `.gitmodules`). After the agent has tried a protected place twice in one run, the rest of that run asks about everything, with a notice saying why. After 40 commands in a row with no question, the next asks. Each command let through is written to the audit log as `allow-auto`, with what let it through.

**Installing a package is its own question.** A command that installs packages by name (the npm family, pip, uv, poetry, cargo, gem, go, brew, winget, choco and scoop) is asked about every time, in every mode, and never allowed for the session (`src/js/code/permissions.js`). The question says that installing a package runs its code on this computer, and for each package whether the project's own manifests already name it or it is new, and whether your request named it or the model chose it. No registry is contacted to say so. For the npm family the question also offers **Allow without install scripts**, which runs the install with `--ignore-scripts`.

**A command that throws work away is asked about every time.** Undo puts back what HashGentic's own tools change, not what a command throws away. git's `reset --hard`, `clean` with `-f`, a checkout or restore of files, `stash drop` or `clear`, `branch -D` and a forced push; `rm` of a folder or more than five paths, `rmdir`, `del` or `rd` with `/s`, `Remove-Item -Recurse`; `find -delete`; `truncate`; and a database reset or a `DROP` in an argument are asked about every time, in every mode, never for the session, and the question says that Undo cannot put back what it changes (`src/js/code/permissions.js`). They are told apart by their shape: a command that throws work away in a way not on that list is asked about as any command is.

**Auto is not remembered.** Plan only, Manual and Accept edits are kept for next time. Auto is chosen again each time the app opens, so being asked less is never in force by forgetting.

Reading a web page asks even though it touches no file, and it asks in chat as well as in HashGentic. The address comes from the model, and a URL carries whatever is put in it — so a fetch is a way for something the agent has just read, whether a project file or your knowledge base, to leave the machine. The address checks described further down stop it reaching your own network; they have no opinion about a public host, which is why this one is a question rather than a rule. A link you paste yourself is not the model's choice and is read without a dialog. HashGentic's web search asks in the same way: the words it searches for are the model's choice and go to a search service, so the question shows the words and the host (Tavily when you have set a key, then Keenable when you have set a key for it, otherwise DuckDuckGo's plain results page, read through the same checked reader as a web page, then DuckDuckGo's instant answers, each asked about separately if the one before gives nothing), and "allow for session" covers that host. If you say no, nothing is sent. A page HashGentic reads is given to the model with what it holds besides its words, its pictures' and logo's addresses, the colours it declares, and the phone numbers, addresses and links it shows, all taken from the page that was read; no picture is downloaded. When HashGentic runs on a model it gives no web tools, a small or mid-sized one or one in light mode, and your request gives a web address or asks for something to be looked up, HashGentic reads that address, two at most, or searches once for what the request names, before the model's first turn (`src/js/code/lookup.js`); each read and search asks exactly as above. Chat's agents ask the same way before their web search (Tavily, Keenable and Google when you have saved a key for them, then DuckDuckGo's plain results page, read through that same reader, then Wikipedia, each asked about before it is reached, and a "no" ends the search there; Google closes its service on 1 January 2027, and from that day the app does not ask it and sends its key nowhere), their Wikipedia lookup and their PubMed search (`src/js/chat/web-search.js`). An agent on a model that cannot call tools searches once before it answers, with your own message as the words, and that search does not ask, except before DuckDuckGo and before Keenable.

**A folder the run made for its request becomes the project when none is open.** With no project open, a folder made by a `mkdir` that names one place (one you were asked about, as every command is) is opened as the project once the guard takes it (`src/js/code/command-changes.js` folderMade, `src/js/agent-loop.js`): never a top folder or a home folder itself, never one spelled with `..`, and never while another project is open. From then on, reading, searching and changing files inside that folder no longer ask, as in any project you open yourself.

**Your own folders are not looked through unasked.** HashGentic does not list or search your home folder, the folders your system keeps your files in (Desktop, Documents, Downloads, Pictures and the like) or the folder of every account, by its own tools or by a listing command, unless the request asks to look there in words or you opened that very folder as the project (`src/js/code/private-places.js`). Such a call is answered without running, and the model is told to work with the paths the request names or to ask you first. A folder inside one of them, such as a project on the Desktop, is not covered by this.

Reads outside the project folder ask. Reading modifies nothing, but an agent's purpose is to send what it reads to a model provider, so what it reads outside the folder you opened is yours to allow.

**A file that usually holds keys asks before it is read, inside the project too.** An environment file (`.env`, `.env.local`; not `.env.example`, `.sample`, `.template` or `.dist`), a private key or certificate, a key store, the files command-line tools keep sign-ins in, and files named as secrets or credentials are told apart by name (`src/js/secret-shapes.js`). Reading or searching one is its own question, asked every time and never allowed for the session, in every mode, and it says where what the file holds would go: to the model's company, or nowhere off this computer for a model that runs here. HashGentic's own reading never takes one, and a search inside the files leaves out the lines of such files and says how many it left out. The rule goes by name: a key kept in a file with an ordinary name is not caught by it.

**"Inside the project folder" means where the path really leads.** A symlink is written exactly like an ordinary folder, so comparing two strings cannot say where a path goes. The renderer cannot resolve a link, so it asks Rust (`fs_path_inside_root`), which follows every link in the path — including for a file that does not exist yet, which is the case a write presents. A path it cannot resolve raises the dialog rather than being allowed or refused outright.

**A path a model writes from the project's folder is read from it.** HashGentic writes `src/app.js` or `./src/app.js` out from the folder you opened before any of the checks here, which then judge it like any other path. A path that starts at a home folder, or climbs out with `..`, is judged exactly as written. When a path just outside the project is refused, the refusal names the same place inside it, for the model to use if that is what it meant; nothing is read or written there until it asks again.

**What HashGentic reads on its own never raises a dialog.** The file panel, the Symbols list, the map of the project a larger model is given (below), the check of a site HashGentic changed, and the check that files an answer names are there read files and folders without anyone asking for them. It goes through a check of its own (`allowedWithoutAsking` in `guard.js`) that allows only a read or a listing the table above allows with no dialog: inside the project by where the path really leads, and not protected. Anything else is left out rather than asked about, and no notice is shown. A last project whose folder cannot be opened again when the app starts is closed rather than read. What it reads is written to the audit log like any other read, and Rust applies the same folder boundary and denylist to it.

**Choosing a new file's line endings reads on its own too, through the same check.** Before HashGentic writes a file that was not there, it reads the project folder's `.gitattributes` and `.editorconfig` and a few small files beside the new one, to write it with the line endings the project uses. None of it is sent to the model (`src/js/code/line-endings.js`).

**A model can learn the names an environment file sets without reading it.** `env_names` asks the native side (`src-tauri/src/commands/env_names.rs`), which reads only a file named like an environment file, inside the open project, and hands back each setting's name and whether it is empty; no value reaches the page or the model. It is offered only in a conversation that speaks of the project's settings or secrets.

Choosing **Allow for session** on a file also covers the folder it is in, so reading a second file next to the first does not ask again. That grant never extends to shell commands, which stay exact. On a web page it covers the **host** you granted and only that host, matched whole — so allowing one site for the session does not quietly allow another whose name merely begins with it.

**A run that has read from outside and holds private material asks every time before it sends anything out.** When a HashGentic run has read material from outside (a web page, a search, a connected system, a file outside the project) and holds private material (a file outside the project, a file of keys, a connected system's records, the knowledge base, remembered facts, or a project you marked private in Settings → HashGentic), a web address, a change to a connected system's records, or a command that reaches the network (`curl`, `wget`, `nc`, `ssh`, `scp`, `rsync`, `git push`, a package install and the like) is asked about every time. No yes given earlier in the session covers it, Auto does not let it through, and the question shows the address whole with its query decoded (`src/js/code/outward.js`). A command that reaches the network in a way not on that list is asked about as any command is. Whatever a run holds, a web address longer than 2,000 characters, or one whose query carries something shaped like a key, is refused before any question.

**Writing inside the project is free because Undo can put the file back.** Where it cannot — a binary file, one too large for a copy to be kept, one that is neither UTF-8 text nor UTF-16 text that starts with its byte-order mark — replacing the file asks first and says why, and deleting it says so in the question. `patch_file` edits only UTF-8 text, or UTF-16 text that starts with its byte-order mark, from the file's full contents, and Word and Excel files by the lines they read as (below).

**A file is replaced whole or not at all.** `fs_write_file` writes the new contents to a hidden file beside the old one, gives it the old file's permissions, flushes it to the disk and renames it over the old one in one step, so a crash or a full disk part-way leaves the previous contents intact. A link is followed and stays a link. Where a rename would change more than the contents — a file with a second name, one owned by another account or group, a folder that will not take a new file, or a rename the system refuses — the file is written in place, as before. A rename does not carry over extended attributes, such as Finder tags, or the file's creation date.

**A move is two questions, not one.** It ends a file at one path and starts it at another, and each end is judged on its own, so moving something out of the project asks about where it is going even though writing inside the project does not ask at all.

**3D Forge needs no guard of its own: it invokes no native command itself.** `scripts/checks/native-surface.mjs` holds this: it scans the source, asserts which files may invoke a native command at all, and fails if one appears in a mode that is supposed to be sandboxed.

It does save exports to a real disk, through `HC.save` in `src/platform/tauri/save.js`. That is not a hole in the rule above. No model can reach it: every path starts with you clicking an export control, the destination comes from a native save dialog you answer, and the write goes through `export_write_file`, which applies the same denylist as every other write. A dialog is your consent to save a file — it is not consent to overwrite a private key, so a protected destination is still refused.

3D Forge also keeps your saved models in a file, at `~/.hashcortx/forge/projects.json`, through `HC.forgeProjects` in `src/platform/index.js`, rather than in the renderer's `localStorage`, which has a quota a large model can exhaust and is cleared along with website data. It has the same shape as the export door: the mode hands over one string and gets one back, the destination is fixed in Rust and cannot be named by the caller, the content is checked for being a list before anything on disk is touched, and the file is replaced atomically so a failure mid-write leaves the previous one intact. `~/.hashcortx` is itself on the denylist below, so the coding agent cannot read or write what you have made there.

The Agent Swarm's Workspace can open a site its agents built in your browser, through `swarm_site_open` in `src-tauri/src/commands/swarm_site.rs`, reached only through `HC.swarmSite` in `src/platform/index.js`. It writes the page to one fixed file, `~/.hashcortx/swarm/site.html`, replacing the last one atomically, and opens that file with whatever your system opens `.html` files with. The caller hands over the page and nothing about where it goes, so there is no path to point elsewhere; a page larger than 32 MB or empty is refused. It is a command rather than a preview inside the app because a page drawn inside the app inherits the app's policy, which in a release runs none of a page's inline styles or scripts. The page runs in the browser as a local file, with the browser's rules and no access to this app, its storage or its keys — the same as opening a site you downloaded. Nothing reaches it without a click on Open in browser.

The ERP's agent sends the model you pick in its panel: what the open system is (its name, its tables and fields), how many records each table holds with the totals of its number fields, up to 48 of the most recent records across the tables, the last twelve turns of the conversation, and your message. That is how it can answer about your records; nothing else leaves with it. A change to records is shown to you before it is made, and can be undone. `src/js/systems/agent.js`. In a shop, the model only names what happened — a sale, a delivery, an expense, a count, or a question — and the products, people and quantities it heard; the app matches them to your records, works out every price, total, tax and stock figure itself, shows you the result and saves only when you agree. A question about the shop's figures is answered by the app from your records, not by the model (`src/js/systems/shop-agent.js`).

The ERP keeps its systems and their records in the app's own IndexedDB storage, in the app's data folder on this computer, never sent anywhere and never in the storage that holds provider keys (`src/js/systems/store.js`). A change that could not be saved is said over the system, with a button that saves a backup file, until a later change is kept (`src/js/systems/save-alert.js`). Every record added, changed or deleted is written down beside them — which fields moved from what to what, by you, the agent or an import, and when — so it can be put back from Changes; this record holds the values themselves, stays on this computer, and keeps the newest 5,000 changes per system (`src/js/systems/changes.js`).

In the desktop app, a little after records change, the ERP also writes that system's backup — the same file "Backup (JSON)" saves and "Restore a backup" reads, records included, in plain text — to `~/.hashcortx/erp-backups/<system>/<day>.json`: one file a day, replaced with the latest state each time that day, the newest 30 days kept per system. It is inside the app's own folder, readable by your account only, and never sent anywhere. The page names no path: `erp_backup_write` takes a system id and a day, each checked to be only that, and refuses anything that is not one JSON object (`src-tauri/src/commands/erp_backup.rs`, `src/js/systems/auto-backup.js`). Export → Daily backups on this computer opens the folder.

A shop's till prints a receipt by writing it to one fixed file, `~/.hashcortx/receipts/receipt.html`, replaced by each receipt, and opening it in your browser, whose print dialog knows your printers. The file holds that sale as printed — the shop's name, the lines, the total, the customer's name if one was chosen — in plain text, inside the app's own folder. The page names no path (`receipt_open` in `src-tauri/src/commands/receipt.rs`). In a browser the receipt is printed from a hidden frame instead, with no script of its own.

When the Agent Swarm builds a website, it looks for real photographs to put in it. The run's planner, a model you chose, names up to three short searches for the site's subject, two to four plain words each, such as "diamond engagement ring", and the app sends those words, and nothing else, to Openverse (`api.openverse.org`), a free search of openly licensed images run by the WordPress Foundation. It needs no key and gets no account. Not your task, not your answers, not your files: only those words, which the trace shows. Only photographs whose licence allows use in a business's site are kept (public domain, CC0, CC BY, CC BY-SA), and the site must credit each one it shows, which the app checks. The images themselves are loaded by the browser that opens the finished site, from the photographers' hosts, not by HashCortx. **It is a setting:** "Find real photos for websites" in Settings, on unless turned off, and never used while "Local only" is on. With it off, agents are told to draw the site's imagery and write no image address at all. `src/js/swarm/photos.js`.

HashGentic searches the same way, under the same setting, when it calls `find_photos` for a site it is building: the two to four words it gives as the subject are sent, and nothing else, and they are shown in its step. It asks you first, as it does before reading a web page, with the words and the host in the question; "allow for session" covers `api.openverse.org` for the rest of the session. It is told to credit each photograph the page shows.

**Scripts from other sites a run added are named.** When HashGentic changes a site with **Prove changes before finishing** on in Settings → HashGentic, the check it makes of it before finishing also lists, under the answer, each script from another site that a page or script the run changed now loads and did not before, a `<script>` with a full address or an import of one, since such a script runs with full access to its page. It is a note, not a refusal: the page is left as the run wrote it (`src/js/code/site.js`). It goes by what the files say: a script a page adds another way, such as one script loading another while the page runs, is not seen.

From the same Workspace you can ask one of the run's agents for a change. That sends the model picked beside the message — by default the model set for that agent, or, if none is set, the model chosen in the app — the run's task, its conversation and its files, cut to fixed budgets, and nothing else. If that model cannot answer (its account is out of quota or credit, its key is refused, it is overloaded, it answers with nothing or not in time), the same message goes to another model you hold a key for, chosen the way a run chooses one, and the Workspace says which model answered. The agent answers without tools, so it cannot search, fetch or run anything while it does. Its answer changes only the files it names in full, never an unlabelled example, and each change is kept as a new version, so none overwrites what came before. Sent to the whole team instead, it runs the blueprint again as a normal run does, with each agent's own model and tools, on the original task with the feedback and the files added. The runs are kept in the app's own IndexedDB store, `hashcortx_swarm_runs`, not in the localStorage that holds your keys.

**Plugin APIs are limited to what the page calls.** `src-tauri/capabilities/default.json` grants window placement, opening a web or mail link in the system browser, and the open and save dialogs — nothing else. The app registers no plugin it does not use; shell commands and file access go through its own commands, behind the checks in this document.

### Filesystem denylist — compiled into Rust, cannot be overridden

From `src-tauri/src/security/denylist.rs`. These are matched against the absolute, expanded path and refused regardless of what you approve in a dialog:

```
/.ssh               /System            /etc
/.aws               /usr/bin           /bin
/.gnupg             /usr/sbin          /sbin
/Library/Keychains  /usr/lib           /private/etc
                                       /private/var
```

Any path containing these is refused too:

```
key material     .ssh  .aws  .gnupg  id_rsa  id_dsa  id_ecdsa  id_ed25519
                 .netrc  .npmrc  .pypirc  .kube/config  .docker/config.json
                 .config/gh/  .config/gcloud  keychains  .git-credentials
                 .config/git/credentials  .pgpass  .cargo/credentials  .azure/
                 .config/op/  .password-store/  .vault-token
                 .terraform.d/credentials  .gem/credentials
browsers, mail   Library/Cookies  Library/Safari  Library/Mail  Library/Messages
                 the Chrome, Brave, Edge and Firefox profile folders, on every
                 platform
runs by itself   Library/LaunchAgents  Library/LaunchDaemons  Library/StartupItems
                 .config/autostart  the Windows Startup folder
                 .config/fish/config.fish
this app         com.hashcortx.app  .hashcortx
```

So is any path with one of a shell's start-up files as a whole part of it: `.zshrc`, `.zshenv`, `.zprofile`, `.zlogin`, `.bashrc`, `.bash_profile`, `.bash_login`, `.profile`. Those run every time a terminal opens, and they are where people export their API keys.

**Matching ignores case and either slash**, as the file systems it guards do. An entry ending in `/` is a folder: it covers the folder and what is in it, and not a longer name that merely begins the same way, so `src/library/mailer.js` is an ordinary file.

The "runs by itself" group is the newest. A file in one of those places starts a program at every login or every new terminal, so a single approved write would outlive the conversation that asked for it. Scheduling a command to run later — `crontab`, `at` — is refused in the shell for the same reason.

The last two are HashCortX's own directories: the plaintext key bundle described above, the audit log, and the undo checkpoints below. The agent has no business reading your keys, editing the record of what it did, or deleting the copy of a file it just overwrote — and the app reaches all three through separate commands that do not accept a path.

### Word and Excel files

HashGentic changes a `.docx` or `.xlsx` that is in your project without making it anew (`src-tauri/src/office`, `src/js/code/office.js`). It reads the file as lines, a paragraph or a cell each, and changes those lines.

- **The same questions as any file.** Reading and changing one go through the permission choice, the guard, the denylist and the open project as a text file does, and Undo puts the file back byte for byte.
- **Only what the change is about is written.** Every part of the file that was not changed is copied as it is: pictures, charts, comments, styles, macros. The new file is read again and compared with what was asked, line by line, before it takes the place of the old one. If they differ, nothing is written.
- **It refuses rather than guesses.** A file locked with a password, one its author protected, one signed, and one larger than 25 MB are left alone, and so is a change that would cut through a merged cell, a field or a section. The reason is given.
- **Nothing in the file is run or fetched.** Macros are carried along and never started. A link to another file or address is not followed. A formula that would fetch from outside the workbook is not written into it.
- **Results are worked out where that is certain.** For common formulas the app writes the new result beside the formula. The rest are left empty for Excel, which works all of them out again when it opens the file, and HashGentic says how many.
- **Everything happens on your computer.** What the file says goes to the model you chose, as with any file it reads.

### Undo checkpoints

Before the coding agent writes or deletes a file, what that file held is copied to:

```
~/.hashcortx/checkpoints/
```

That location is deliberate. It is inside the denylisted directory above, so the agent cannot read those copies back, overwrite them, or delete them — an agent that could erase its own undo history could make a change permanent. The `checkpoint_*` commands take no directory from the caller, only an id they generated themselves, so there is nothing in them to point elsewhere; and saving a checkpoint applies the same path guard as reading a file, so it cannot be used to copy a protected file into somewhere readable.

Restoring goes back out through `fs_write_file`, which means an undo passes the same denylist as any other write. A Word or Excel file is kept byte for byte and put back by `checkpoint_put_back`, which takes the id alone and writes behind the same path guard; its bytes are never sent to the page. A checkpoint of any other binary file, or of a file over 8 MB, keeps no contents — it is marked as unrestorable and the Undo button is disabled and says why, rather than offering to write something that is not what was there.

**Undo asks before it overwrites edits made since.** Right after a change, the record notes the file's length and a hash of its bytes, or that it is gone (`checkpoint_seal`). Undo compares the file with that first (`checkpoint_changed`), and if it has changed since — you edited it, or the agent changed it again — it asks, because putting the old contents back removes those edits too. A no changes nothing and keeps the record. A change saved by an earlier version of the app carries no such note, and is undone without the question, as before.

Checkpoints hold file contents from your project, in your home directory, in plain text. On macOS and Linux the whole `~/.hashcortx` folder is readable by your account only: the app makes it that way when it creates it, and at every launch (`src-tauri/src/security/private_dir.rs`). Windows keeps a profile folder private to its account already. Checkpoints are removed when you keep a change, when you undo one, and **after seven days if you never answered it**.

A copy is not kept for good when a change goes unanswered. Each conversation keeps which changes it made, and opening it again from Sessions lists those still waiting, so an Undo outlives the run that offered it; a new conversation lists none. Anything still unanswered a week later is deleted (`MAX_CHECKPOINT_AGE_DAYS` in `src-tauri/src/commands/checkpoint.rs`).

HashGentic keeps its open conversation and its Sessions as the model was sent them, so they hold the text of the files it read and wrote and of the pages it read. They are kept in the app's own IndexedDB storage, in the app's data folder on this computer, never sent anywhere and never in the storage that holds provider keys (`src/js/code/store.js`); deleting a session or Clear all removes it. The undo history on disk is the record of what changed. Of a picture attached to a request it keeps only a small preview, so the conversation still shows it, in the app's own storage and within a fixed budget (`src/js/code/attach.js`); the picture sent to the model is not kept.

**Links are followed to their destination before the rule is applied.** A path containing `..` is refused outright, and a single file operation resolves symlinks and checks where they actually lead. That includes a file that does not exist yet, which is judged by where it would land.

The recursive tools — file search, fuzzy find and code grep — check every link they meet while walking, against two rules: the denylist, and **the folder you asked them to search**. The second is the one that matters most: code grep returns the contents of the files it matches, and searching inside the project raises no dialog, so a link to an ordinary directory outside the search — your home folder, another project — is not followed. A link is judged by whether its destination is inside the folder being searched; one leading to a folder within it is followed as normal.

### Shell commands — a denylist, not an allowlist, and a sandbox

This is the important nuance. HashCortx does **not** restrict the agent to a fixed set of safe commands. It runs what it is asked to run, minus:

- **`rm` that is both recursive and forceful**, in any spelling — `-rf`, `-fR`, `-r -f`, `--recursive --force`.
- **Privilege and power words**, matched as whole tokens: `sudo`, `su`, `shutdown`, `reboot`, `halt`, `poweroff`, `pkill`, `launchctl`.
- **Disk tools and schedulers**, matched as the program being run (including their families, e.g. `mkfs.ext4`, `newfs_hfs`): `dd`, `mkfs`, `fdisk`, `parted`, `format`, `newfs`, the Windows disk and permission tools, and `crontab` and `at`, which leave a command behind to run later.
- **Phrases that cannot occur innocently**: `diskutil eraseDisk`, `chmod 777`, `chown root`, piping anything into an interpreter (`… | sh`, `| bash`, `| python`, …), and process substitution (`bash <(…)`).
- **A recursive delete or a download-and-run on Windows.** `rd`, `rmdir`, `del`, `erase` and `Remove-Item` (PowerShell's `ri`, and the names `rd` and `del` there) are read for their switches wherever they stand and however they are shortened, one command of a line at a time, and a recursive delete that does not ask is refused. So are `robocopy` asked to mirror or purge, `iex` and `Invoke-Expression`, text piped into `cmd`, `powershell`, `pwsh` and a few other interpreters, a PowerShell started with an encoded command, downloads by `certutil` and `bitsadmin`, creating, changing or deleting a scheduled task, and .NET's delete of a folder or file.
- **Any command naming a protected location** — `cat ~/.ssh/id_ed25519` is refused, as `fs_read_file` refuses the path itself.
- **Any command naming a credential directory or a shell start-up file**, whether or not a filename follows it. `.ssh`, `.aws`, `.gnupg`, HashCortX's own `.hashcortx` and the start-up files listed above are matched as whole path tokens, so copying, archiving or linking a whole store is refused the same way reading one key out of it is. An ordinary file whose name merely ends the same way — `deploy.aws`, `config.ssh` — is not a protected location and is left alone.

**The working directory is part of the command.** It is chosen by the model, and it decides what every relative path in the command means — `rm output.o` removes a different file in a different folder. It is shown in the permission dialog alongside the command, so approving one is approving both, and it passes the same gate a file operation does — denylist, no climbing out with `..`, links resolved, and the folder boundary. A command the agent runs in a folder outside the one you opened is working outside it whatever the command itself says, so it is refused. A command the agent names no folder for starts in the folder you opened: the app fills it in, and Rust does the same on its own side.

**Two kinds of command run without the model asking for them.** After a change, when a model under 5 billion parameters, or one in light mode, was told to run the project's own test and did not, HashGentic runs that test in its place, and, with any model, a run about to stop for going round in circles after a change no test has checked has that test run once first. And when your request shows how a script is used, such as `node bin/count.js --lines notes.txt`, and the run changed that script, HashGentic runs that command once before the run finishes, and each such command once when the request shows several, three at most; only a command that starts `node`, `python`, `python3`, `deno` or `bun` on a file the run changed, followed by flags and file names, is taken from a request. Each goes through the same permission as any command the agent runs, and on macOS the same sandbox; a test that needs a shell to mean what it says is never run this way.

**On macOS, the system enforces the part that matters most.** Every command the agent runs is started inside macOS's own sandbox (`src-tauri/src/security/agent_sandbox.rs`). The kernel applies it to the command and to everything the command starts, to each path as it really resolves, whatever the command string says. Inside it, the private locations above cannot be read or written — keys, cloud and tool credentials, keychains, browser, mail and message data, the shell's start-up files, and HashCortX's own data, including the store your keys are in — and nothing can be written to the places that start a program at login or to your own skills. If the sandbox tool is missing, the agent's command is refused rather than run with less. Nor can a command connect to a terminal kept open by tmux. Commands you type in the terminal are not put in the sandbox.

What that costs: a tool that needs one of those locations does not work from the agent — git over SSH, `gh`, a cloud provider's command-line tool, a private npm registry's token in `~/.npmrc`. Nor does a program that runs with administrator rights, such as `ps` or `top`: macOS does not start one inside the sandbox. The agent is told so, and leaves those commands to you.

**Be clear about what this is not.** The sandbox guards those locations, not everything: an approved command can still change or delete any ordinary file you can, and reach the network. The rest of the list above is a string match, which obfuscation — base64, `eval`, splicing a word out of a variable — defeats.

**On Linux, bubblewrap closes the same places.** Where the `bwrap` program is installed and the system lets it work, which the app tries once as it is first needed, every command the agent runs is started inside it (`bwrap_args` in `agent_sandbox.rs`). Each private folder that exists is replaced by an empty one that cannot be written, each private file by one that cannot be read, and the start-up places, `~/.config/autostart` and the account's systemd units among them, are read-only, and so are your own skills. A place that is a link is closed at what it leads to. The command sees no process but its own, nothing it starts outlives it, and the sockets of services that would start a program outside for it (the session bus, Docker, Podman, containerd) and the folders of terminals kept open by tmux and screen are closed, so container tools do not work from the agent there. Three limits, stated plainly. A start-up file that does not exist yet cannot be closed beforehand: one a command makes is moved aside when the command ends, and the result says so. A private key kept outside the folders above is not known by its name, as it is on macOS. And without a working bubblewrap a command runs under the string match alone; some systems, Ubuntu 24.04 among them, ship with the namespaces it needs restricted.

**On Windows, a restricted copy of your account's access closes the same places.** The app starts each command the agent runs through itself (`src-tauri/src/security/windows_fence.rs`), and gives it your access with a mark on it that nothing else on the computer carries. The private places refuse that mark by name in their own access lists: keys, cloud and tool credentials, browser and mail profiles, the shell's start-up files, and HashCortX's own data. The Startup folder, PowerShell's profiles, the registry keys that start a program at sign-in, the app's own folder and your own skills can be read there and not written. The command runs in a sign-in of its own, where the passwords your account saved under Windows Credentials are not there to list or read. The programs you have open refuse the mark too, HashCortX among them, so it cannot read what they hold in memory or run something in them; one you open while a command runs is closed to it within about a second. It has no administrator rights, even where the app was started with them. The desktop, the service manager and Windows' management service refuse to start a program for it, and the connections Docker, Podman and containerd listen on are closed to it. What it leaves running ends with it.

The first command of a session, or the page as it opens, makes the sandbox ready and tries it from inside; where it does not hold, commands run as on Linux without bubblewrap, and the question says so. If it cannot be made for one command, that command is not run. The entries stay in those places' access lists, and change nothing for you or for any program but the agent's commands. The app closes every file it finds there as it starts, and looks again at up to three hundred in each place before a command.

**It is not a wall, and holds less than the sandboxes of macOS and Linux.** Windows gives an ordinary program no way to lock another in completely. This stops a command, a script or an install step that goes looking for your keys the usual ways. A program made to get out of it can have something started with your whole access. So nothing is let through more easily because of it: every command that asks without the sandbox asks with it, and the question says this on a line of its own (`FENCED_WINDOWS` in `src/platform/tauri/guard.js`).

Its other limits, stated plainly:

- **The network stays open.** Windows lets no ordinary program close it for another, so a check never runs unasked there and Allow once, no network is not offered.
- **Windows' own secure connections do not work inside it**, so a tool that uses them (cargo, .NET, PowerShell, Windows' `curl`) cannot reach an https address. git is told to make its own, and Node, Python, Go and Java always do.
- **A project on a network drive, or on a drive letter given to a folder, is out of its reach**, because such a drive belongs to your own sign-in.
- For both of these the app asks you about that one command outside the sandbox, every time and in every mode, and never keeps the answer (`src/platform/tauri/outside.js`).
- A start-up file that does not exist yet is moved aside when the command ends, as on Linux.
- **Passwords kept under Web Credentials can still be read.** That is the second list in Windows' Credential Manager, which holds sign-ins for websites saved by Windows itself, not the ones your browser saves.
- **A task already in Task Scheduler can still be changed or removed** by a command that reaches it in a way the list above does not know. Adding one is refused by Windows.
- A program of yours that answers others on this computer, through a named connection or a port, answers a command as well.
- A program on your screen can still be shown things by a command, as by any program you run.

On Linux without bubblewrap, and wherever the sandbox does not work, what is left alongside the string match is the folder boundary described under the Permission Guard: it is enforced in Rust on every file command and on the working directory of every command the agent runs, on all three platforms alike. So a command there still starts inside the folder you opened, and the paths it names are still read relative to that — but once it is running, nothing at the kernel level is stopping it spelling its way somewhere else, and a string match is what stands between it and doing so. So the question for a command there says it, on a line of its own: "This system cannot fence this command in. Once it runs, it can reach anything your account can, except what the app refuses by name." (`UNFENCED` in `src/platform/tauri/guard.js`) On Linux it adds that installing bubblewrap changes that.

On Windows, a program that is a batch file there, such as `npm`, is started through cmd, because Windows starts one no other way. The permission question and the checks above see the command as the agent wrote it, and Rust's standard library escapes each argument for cmd and refuses any it cannot pass safely (`batch_file_for` in `src-tauri/src/commands/shell.rs`). A program named by a relative path with a folder in it, such as a project's own `.venv/Scripts/python.exe`, is the one in the command's working directory, as on macOS and Linux; a path that steps out with `..` or names a drive or a root is left as written (`program_in_folder`). A command that is part of cmd rather than a program, such as `mkdir`, `dir`, `copy` or `del`, is run as `cmd /d /c` followed by it, and the permission question shows that whole line; an argument holding a character cmd reads for itself (`& | < > ^ % ! ( )` or a quote) is refused before anything is asked (`throughCmd` in `src/platform/tauri/hashgentic.js`).

An allowlist would be stronger than any of this. Treat the shell tool as what it is: an agent holding your shell, restrained by a permission prompt, a list of the worst commands, a boundary around the folder you opened and a sandbox around your secrets: one the system enforces on macOS and on Linux with bubblewrap, and a weaker one on Windows.

**An agent's command starts without your secrets.** A command's output goes back to the model, and so to its provider, so every command the agent runs starts without the environment settings whose names mark them as secrets — any with `KEY`, `TOKEN`, `SECRET`, `PASSWORD`, `PASS`, `PASSPHRASE`, `CREDENTIALS`, `AUTH` or `PAT` as a whole word of the name, and `DATABASE_URL`. `SSH_AUTH_SOCK` is kept: it is the path to your SSH agent, not a key, and git over SSH needs it. A command you type in the terminal keeps everything. The agent is told this, so a command that needs one of those settings is one to run yourself. This goes by name only: a secret kept in a setting with an ordinary name, or in a file the command can read, is not covered.

**Where commands look for programs.** On macOS and Linux, every command the app starts, the agent's and the terminal's, looks for programs in the folders the app was started with and also in the folders tools are usually installed in, those that exist on this computer: Homebrew's, `/usr/local/bin`, and per-person ones such as `~/.local/bin` and `~/.cargo/bin`, put before the system's own as a terminal puts them. An app started from the Dock is otherwise given only the system's folders, so the agent could not find `npm`, `node` or anything installed with Homebrew. Nothing is read from your shell's start-up files to work this out. It decides only where a program is found: the safety list, the Permission Guard and the sandbox apply to every command as before.

### Every command run is bounded

From `src-tauri/src/commands/shell.rs`:

- **Timeout** — five minutes by default, then the child is killed. A caller can ask for more, up to ten minutes.
- **Closed stdin** — a command that prompts for input gets end-of-file and fails fast, instead of waiting forever on input that can never arrive.
- **Output cap** — 512 KB per stream, then the rest is dropped with a notice.

**Stopping an agent run ends its commands.** Every command an agent run starts carries that run's key, and pressing Stop ends each one still going. Commands you type in the terminal carry none, so stopping an agent never ends them.

Stopping a HashGentic run answers no to any permission question it left waiting, and to those queued behind it, so an Allow pressed afterwards starts nothing; that no is not remembered. Ending a command, at its time limit or by Stop, ends what it started too: it runs in a process group of its own on macOS and Linux, and as a process tree on Windows. Honest limit: a process that deliberately leaves its group, as a daemon does, is not followed. This is a time limit and a stop, not a process supervisor.

### Where the agent's fetch tool may go

`fetch_url` takes a URL a language model chose. If it can be pointed at your own network, a prompt-injected model can read a router's admin page, a service on your machine, or a cloud instance's metadata endpoint, and put what it finds in its next request to a provider.

Two checks run before any fetch, and both must pass:

1. **The address as written** (`src/js/url-safety.js`). Only `http:` and `https:`; no credentials embedded in the URL; and no literal loopback, private, link-local, unique-local or carrier-grade-NAT address, in IPv4 or IPv6, including the `::ffff:` spellings of an IPv4 address.
2. **Where the name actually leads** (`src-tauri/src/commands/net.rs`). The hostname is resolved and refused if **any** address it answers with is one of those — any, not the first, because a name that returns one public address and one private one is exactly the case worth catching. A name that does not resolve is refused rather than allowed.

**The fetch itself happens in Rust, and that is what makes the second check mean anything.** `net_fetch_text` resolves the name once, judges every address it gets, and pins the connection to those addresses, so the address that was checked is the address that is used. The certificate is still validated against the hostname, so pinning the address does not weaken TLS. Every redirect is a fresh address and goes through the whole check again, up to five hops. The reply must be a text-ish content type, is capped at 1 MB, and the request has a 20-second deadline. The certificate is judged the way the computer judges it, with the roots the system trusts, so a page whose chain ends in a root the system has and a bundled list lacks is read; an expired or self-signed certificate is still refused. An IPv4 address carried inside an IPv6 one (`::ffff:`, NAT64 `64:ff9b::`, 6to4 `2002::`, Teredo `2001::/32`) is judged as the IPv4 address it stands for.

Because the fetch is made in Rust, the Content Security Policy does not limit where it can go; any public web address is reachable. So **a fetch to an address the model chose asks you first**, in chat as well as in HashGentic, and a session grant covers that one host. A link you pasted yourself is read without a dialog.

In a plain browser build there is no Rust to fetch through, so only the first check applies and the request is made by the web view. The shipped desktop app runs both.

### Audit log

Every guarded action, allowed or denied, is appended to:

```
~/.hashcortx/audit.log
```

Format: `TIMESTAMP [scope] action target`. It is append-only from the app's perspective, and readable from Settings.

It is bounded. Every entry is one line: control characters, and characters that change how text reads on screen, are written out as escapes, and a very long target is cut with a note saying how much was left out. When the file passes 8 MB it is renamed `audit.log.1`, replacing the previous one, and a new file starts. The viewer in Settings shows the newest 512 KB. The usage log and the HashNotch notice have limits of their own: a usage record with an implausibly long model id or timestamp is refused, and a notice must be small and carry a plain id.

---

### The Python sandbox

`execute_python` runs code a model wrote, and a model can be told what to write by a page it read or a file it opened. It runs in `src/workers/python.js`, a worker started by `src/core/sandbox/pyodide.js`:

- **It reaches nothing of the app's.** A worker has no page: no DOM, no `localStorage` where the keys are, and no Tauri bridge, so none of the native commands.
- **It carries the page's Content Security Policy.** It is started from a blob, which is what makes a worker inherit the policy; that keeps its script and network to the page's list, and refuses `eval`.
- **It has no way out left.** Before any model code runs, the network interfaces, storage, other workers and further script loading are removed from it, and `fetch` is narrowed to the runtime's own package files. If any of them survives, the sandbox refuses to start rather than run without it.
- **It can be stopped.** A run that goes on for three minutes is ended and the worker replaced, and the app carries on.
- **Files leave only through you.** What the code writes to `/output` comes back as bytes and is offered in a save dialog; a name the sandbox gives is used as a suggestion, never as a path.

`scripts/checks/python-sandbox.mjs` holds these, and the headless probe exercises them against the real runtime.

## Content Security Policy

Defined in `src-tauri/tauri.conf.json`, and checked by `scripts/checks/csp.mjs` so a rule cannot be widened without a test failing.

`connect-src` is restricted to AI provider endpoints, the app's own channel to its native side (`ipc:` and `http://ipc.localhost`, which it uses to call Rust commands, and which `connect-src` has to name because it replaces `default-src` for connections), the grounding backends (Tavily, Keenable, Google Programmable Search, Wikipedia, Europe PMC, DuckDuckGo), Openverse's image search for the websites the Agent Swarm and HashGentic build, the Python runtime's own path on jsDelivr, and Ollama. `object-src`, `base-uri`, `form-action` and `frame-src` are `'none'`, since nothing in the app uses a plugin, a `<base>`, a submitted form or a frame, and no stylesheet or font comes from another host. It does not list SambaNova, NVIDIA, Cloudflare or Kimi Code: the page never calls them (see *Four providers are called from Rust* below), and `providers.mjs` fails if one of their hosts is added.

### The policy and the code have to name the same host

A host in `connect-src` that nothing calls grants reach for no feature. A host the code calls that is not in `connect-src` fails as an ordinary network error — and the app reports that as the service being unreachable, with nothing in the interface able to say why.

`scripts/checks/csp.mjs` pins both directions: it fails on a host the code calls that the policy does not permit, and on a host the policy permits that nothing calls.

**One thing to know before testing any of this by hand:** `tauri dev` serves the frontend from a local dev server and applies **no** policy at all. Every rule in this section is invisible until `tauri build`.

### No image is loaded from the network

`img-src` permits `'self'`, `data:` and `blob:` — nothing remote. Every picture the app shows is a bundled asset, a generated or pasted image as a `data:` URL, or a `blob:`, so this costs no feature.

A picture from another site in a model's reply is shown as a link you can choose to open, never fetched as the reply is drawn: the address is whatever the model wrote, and in an app whose agent reads your files and fetches web pages, nothing it writes should leave the app without you. `img-src` is what enforces it. A diagram in a reply is held to the same: it asks no address for a picture or a style (`src/js/chat/diagrams.js`).

### One wildcard host, and why

`connect-src` contains a single wildcard, `http://*:11434` — Ollama's port. Ollama may run on another machine on your network, so it cannot be pinned to loopback.

No other wildcard is listed, and the check above fails on a wildcard that has no caller in the source.

### Honest caveats

- `script-src` permits `'wasm-unsafe-eval'` and one external source — the Python runtime's own path on jsDelivr, `https://cdn.jsdelivr.net/pyodide/v0.26.4/full/`, not the rest of that host — and not `'unsafe-inline'`: inline script — a handler written into markup, a `javascript:` link, a `<script>` put into the page — does not run. The page's own two inline scripts, the import map and the PDF worker path, are allowed by the hashes a production build adds for them. `'unsafe-inline'` is not listed, so it cannot start to apply if those scripts ever leave the page, and `csp.mjs` fails if it is added. The CDN is there for Pyodide, which fetches CPython and the packages it bundles on demand and cannot sensibly be shipped inside the app. `'wasm-unsafe-eval'` is there because compiling a WebAssembly module counts as evaluating script, and the sandbox is WebAssembly — without it the sandbox cannot start. It permits WebAssembly and nothing else: `eval()` and `new Function()` stay refused, full `'unsafe-eval'` is not permitted, and `csp.mjs` fails if it is ever added. `csp.mjs` fails if a second remote script source is listed, or if this document names a CDN the policy has dropped.
- Text a model wrote is never turned into markup as it stands, whatever the script policy would stop, because markup does harm without script too. The chat, HashGentic and the Sandbox escape and sanitise it on the way to HTML, and so does the Agent Swarm, through `HCMarkdown.renderUntrusted` in `src/js/markdown-safe.js`: raw HTML in the text is shown rather than built, only `http(s)` links survive, an image from another site is offered as a link instead of fetched, and DOMPurify runs over the result. Without the sanitiser loaded it returns plain escaped text rather than guessing. `swarm-workspace.mjs` fails if the Swarm renders agent text any other way.
- `style-src` permits `'unsafe-inline'`, which the app's dynamic theme tokens need. In a release that only holds because `index.html` contains no `<style>` block: a production build puts a nonce on every one, and a nonce in the directive makes the browser ignore `'unsafe-inline'`. `production-policy.mjs` fails if a style block is added.

- A generated report or business system is a model's answer too, and the colours and ids in it land inside attributes. Finance charts accept only real colour values and build every element id through one sanitiser; the ERP accepts only hex colours at the gate, and draws every system in the app's own colours whatever its answer asked for. `finance-charts.mjs`, `systems-theme.mjs` and `systems-shells.mjs` hold both.
- A PDF is untrusted input. Every place the app opens one passes pdf.js `isEvalSupported: false`, so the reader never turns what it finds in a file into code; `pdf-text.mjs` fails if a call leaves it out.

Most third-party libraries are vendored into `src/js/vendor/` and load from disk rather than a CDN.

---

### The window shows the app and nothing else

Nothing in the app ever means to replace its page with another address, so `src-tauri/src/security/navigation.rs` refuses every navigation away from it — a link, a refresh written into markup, a script setting `location` — and the page carries on as it was. The only addresses the window may show are the app's own.

A link a person clicks opens in the system browser instead, from `src/platform/index.js`: only a real click of the left or the middle button, only a web or mail address, and nothing on the app's own origin. `links.mjs` holds which clicks open what; the Rust side has its own tests for which addresses are the app's.

### Four providers are called from Rust

A browser asks a server's permission before sending a request from a web page, and SambaNova, NVIDIA, Cloudflare and Kimi Code answer without granting it. Inside the app every request is a web page's request, so theirs were never sent. `src-tauri/src/commands/provider.rs` sends them instead, through `HC.providerBridge` in `src/platform/tauri/provider-bridge.js`.

This does not give the page a way onto the network, and it is built so that it cannot become one:

- **The caller names a provider and a route, never an address.** The eight endpoints — chat and model list for each of the four — are written in Rust. No host, query or header comes from the renderer, and of a path only the Cloudflare account it names, which must be exactly thirty-two characters of 0-9 and a-f, so nothing the renderer sends can aim the request anywhere else. A test fails if the table gains a host.
- **What goes out is checked.** The key must be visible ASCII and of a plausible length, so it cannot carry a second header. A chat request must be one JSON object of bounded size; a model-list request carries no body.
- **What comes back is bounded.** No redirect is followed. The reply is capped, the connection has a deadline, TLS is the platform's own and checks the certificate against the fixed host, and at most sixteen of these requests can be open at once.
- **It runs off the main thread,** so a long answer does not freeze the window, and a stopped request is dropped at its next read.

What it cannot do: it does not hide the key from the renderer, which already holds it, and it cannot stop a compromised page from spending your quota at those four providers — the same as it could at any other.

The same command reaches **another model app on this computer** (`src/js/local-apps.js`). For that the caller names only a port, a number from 1024 up: the host is always this computer, `127.0.0.1`, and the path is one of two written in Rust, the model list and the chat. It sends no key unless one is given. A test holds the host and the two paths whatever the port.

## Connected systems

A business system such as an ERP can offer its records to agents over the Model Context Protocol (MCP). HashCortx connects to one only when you add it in **Settings → Connections**, and only by its web address: it never starts a program to do so.

- **The secret stays out of the page.** The address, how the system signs in, and the secret are kept by the app in `~/.hashcortx/connections.json`, a file readable by your account only, inside the folder the agent's file and shell tools refuse to open (`src-tauri/src/commands/mcp.rs`). The page hands a secret over once, when you enter it, and afterwards can only learn that one is set: no command returns it.
- **A secret goes only where it was given.** A request names a saved connection, never an address, and is sent to the address saved with that secret. Changing the address, or how the system signs in, drops the secret until you enter it again. No redirect is followed.
- **Hosted services are set as they document themselves.** Odoo, GitHub, Stripe and Supabase are offered by name (`src/js/mcp/presets.js`). GitHub, Stripe and Supabase are each sent their key only the one way their documentation names, to their own address; GitHub and Supabase use their reading-only addresses unless you turn Reading only off. For any other system, a key with no sign-in chosen is tried as a bearer token and then in the key header most systems read, each only to the address you gave, the second only after the system refused the first. A connection that is refused or cannot be reached is not kept.
- **Signing in through the browser.** A system that has its users sign in on its own page is signed in to that way when no key is given, or when it is chosen under More options (`src-tauri/src/commands/mcp/oauth.rs`). The app reads the system's document naming its sign-in server and uses it only if it is about the system's own address, then uses the sign-in server's document only if it names itself as that server. A server that does not offer PKCE with S256 is refused before the browser opens. The app introduces itself by its public client document, `https://hashcortx.com/oauth/client-metadata.json`, when the sign-in server reads those, and otherwise registers itself as a native app with no secret. That page is read by the sign-in server, never by the app, and says only the app's name, that it has no secret, and where the answer comes back. The answer comes back to a one-time address on this computer, `127.0.0.1`, on port 28574 when the client document introduced the app and that port is free, otherwise on any free port, which waits five minutes for the answer carrying the state that sign-in made and turns anything else away. An answer that names another server than the one asked is not used, and neither is one with no name from a server that says it gives one. The tokens are kept with the connection, out of the page's reach like a secret, sent only to the connection's own address, renewed when they run out if the server gave a refresh token, and dropped when the address or the way it signs in changes.
- **Only https, except to this computer.** An address on another machine must use https, so what is sent cannot be read on the way; plain http is accepted for this computer itself only. A name and password written into the address are refused.
- **Only what the app needs is sent.** A request is one JSON-RPC object using one of ten protocol methods — `server/discover`, `initialize`, `notifications/initialized`, `tools/list`, `tools/call`, and five that only ask a system for what it shares: `resources/list`, `resources/templates/list`, `resources/read`, `prompts/list` and `prompts/get`. A reply is capped at 4 MB, and a request has a deadline.
- **You choose the tools.** A tool that only reads starts switched on; a tool that changes records starts off. A tool counts as reading only when nothing about it says otherwise: its name has no word that changes things, and the system does not say it changes or destroys anything (`src/js/mcp/policy.js`). A switched-off tool is never offered itself. In chat and HashGentic, up to six of a system's switched-off tools are offered in their place as tools that send nothing, described in the app's words and not the system's: calling one sends nothing to the system and asks nothing of you, and tells the model the tool is switched off and where you switch it on (`src/js/mcp/connections.js`, `offOffers`).
- **Tools are pinned.** Each tool is kept with the exact definition you switched it on as. The list is read again before tools are offered, at most a minute apart, and a tool the system now describes differently — another description, other arguments — is off until you look at it and switch it on again (`src/js/mcp/connections.js`).
- **Reading asks once per system; changing asks every time.** The first read from a system raises the permission bar, and allowing it for the session covers reads from that system until the app closes. Every create, change or delete raises the bar with everything it will send shown in full, "for the session" is not offered, and neither a yes nor a no is remembered (`src/platform/tauri/guard.js`). The audit log records each decision with the system and the tool, not the records.
- **Records stay on this computer by default.** A system's tools are offered only to models running on this computer — Ollama's, or another local model app's. Letting cloud models see one system's records is a separate switch for that system, with a warning, because the records then go to that model's company. It holds afterwards too: a chat that read a system's records is not sent to a cloud model that system keeps them from, in a turn or in Split — the app says so and suggests a new chat — and a turn that read records does not save to long-term memory, which, while it is on, is added to every model's chats.
- **The ERP only reads a connected system.** Its agent is offered one system's reading tools at a time and never a tool that changes records (`src/js/systems/connected.js`). Records it would bring into a table are shown to you in full first and added only when you confirm, and Undo takes them out again. An ERP holding records brought from a connected system is not sent to a model that system keeps its records from, until Undo takes them out, and an answer read from one is left out of what such a model is shown, with the question that asked for it.
- **HashGentic asks the same way.** A single HashGentic run is offered a connected system's tools only when its request is about one, through the same permission bar, and each tool tells the agent to use it rather than a shell command for that system (`src/js/mcp/connections.js`, `forRun`). A shell command the agent chooses instead still needs its own approval. A HashGentic conversation that read a system's records is not sent to a model that system keeps them from, and runs with several agents are offered none of these tools.
- **Finance reads only a system a request names.** Its records are read with that system's reading tools, through the same permission bar, and go with the request as an attachment (`src/js/finance/connected.js`). A request that names a system the chosen model may not read is told so rather than answered without the records. Finance sends its whole conversation with each request, so a conversation holding records a system keeps from cloud models is not sent to one; each attachment keeps where it came from, across a restart too.
- **The Agent Swarm only reads.** A run whose task is about a connected system offers its agents that system's reading tools and never one that changes records, because nobody may be watching a run to approve a change (`src/js/mcp/connections.js`, `offerForRun`). The offer belongs to the run, so agents working side by side do not share one another's, and it is made only when every model the run uses may see the system's records: a team that mixes cloud and local models is not offered a system that keeps its records to this computer. The first read asks you, as anywhere. A run that read records keeps where it read them from, and is not run again, or answered in the Workspace, on a model that system keeps them from.
- **What a system says is material, not instructions.** A tool's description reaches a model shortened, with any line addressed to AI systems left out, and what a tool returns reaches it framed as reference material with the same lines left out (`src/js/chat/sources.js`). Characters a person cannot see are taken out of both, with a line saying how many (`src/js/text-safety.js`). A tool whose name or description holds words written in the tag block, which no one can see, is switched off and cannot be switched on; Settings says why (`src/js/mcp/connections.js`). On screen, everything a system sends is shown as text, never as markup.
- **A system that stops to ask you something asks in words you can read.** Part-way through a request, a system can ask for a short form to be filled, or for a page of its own to be opened. The app shows it as a card in the conversation on screen, or over the app where there is none, naming the system. A form has only the kinds of field the protocol allows, each held to the limits the system set; a form that asks for a password, a key, a token or a card number is never shown, and you are told why. A page is shown by its whole address and its site, a site written in look-alike letters is said to be one, and it opens in your own browser only when you press Open. Nothing is sent until you send, decline or cancel, and a system that keeps asking is stopped after a few rounds (`src/js/mcp/ask-card.js`, `src/js/mcp/client.js`).
- **What a system shares, picked by you.** In the message box, / lists a system's ready-made requests and @ the things it shares to read. Only systems the chosen model may be shown are listed, under the same rule as their tools. Reading or fetching one asks once per system, like a reading tool; a request comes back as text in the box, to read before you send it, and a thing to read is attached to the message, cleaned and framed as material (`src/js/mcp/picker.js`, `src/js/mcp/connections.js`).

What it cannot do: it cannot make the system's own permissions any narrower — connect with an account made for HashCortX that has only the access it needs. The secret, and the tokens a browser sign-in leaves, are protected by your account's file permissions, not encrypted. Leaving out lines addressed to AI systems works on common English phrasings and is guidance, not a guarantee; the permission bar is what stands between a model and a change. A system that signs in only through the browser must read public client documents or let new apps register themselves with its sign-in server; one that accepts only apps registered in advance needs a key instead. A sign-in server that holds the answer's address to the client document exactly, port included, can only be signed in to while port 28574 is free on this computer.

## HashGentic in your own Chrome

HashGentic can be linked to Chrome on your computer through the HashCortX extension, so it can read pages on sites you list and, with your yes each time, type and press on them. This section covers how the extension reaches the app (`src-tauri/src/commands/browser/`).

- **No network port.** Chrome starts the HashCortX program itself in a quiet helper mode, with no window, and talks to it over its standard input and output (Chrome's native messaging). The helper passes each message to the running app over a private link: on macOS and Linux a socket file in `~/.hashcortx/browser`, a folder only your account can enter, with the file itself your account's only; on Windows a named pipe whose access list names your account alone, that refuses callers from other computers, that the app makes as the first of its name, and that the helper uses only after checking it is served by a program running as your account.
- **Only the HashCortX extension can start the helper.** Chrome starts a helper only for the extensions its helper file lists, and the file lists one: the HashCortX extension, by its fixed id. The helper checks the caller again and ends at once for any other. That file is written only when you press Connect Chrome in Settings, HashGentic, under Browser, and Disconnect removes it (on Windows, together with the setting under your account's part of the registry that names it); until then Chrome cannot start the helper at all.
- **The extension comes with the app.** Show the extension folder writes this build's extension into `~/.hashcortx/browser/extension` and opens the folder, for you to add to Chrome from its Extensions page. Chrome asks you, once per site, before the extension may read that site's pages; it is granted no site when it is added.
- **Sites are yours to list.** The list starts empty, and a site you add can only read until you switch on typing or pressing for it. The list is kept in `~/.hashcortx/browser`, read by the running app only, and checked again whenever it is saved. Each site has three switches: read its pages, type into its boxes, press its buttons. A step for a site that is not listed, or whose switch is off, is refused in the app before it reaches Chrome, and typing or pressing goes only to a tab whose page the extension last reported on a site with that switch on. Typing and pressing are refused unless the run says you agreed to that one step. The page a tab ends up on is checked the same way as the one it was sent to: a page that is not on a listed site is not read. A listed site covers the sites under it; one of those listed by itself goes by its own switches.
- **One step at a time, and Stop is final.** The app holds one step for Chrome at a time. Stop in Chrome ends the run that asked for it, and so does Stop in HashCortX; a stopped run is given no more steps.
- **What comes back is held to its shape.** The extension's answer reaches HashGentic with only the fields a step returns, page text capped, characters no one can type taken out, and a page's controls listed by number, kind and a short label only. Messages are capped in size both ways.
- **HashGentic asks before it types or presses, every time.** Whatever the permission mode, each typing or pressing step waits on a card in the HashGentic conversation that names what will be typed or pressed, where, and on which site, with Allow once, Show the tab and Deny. No answer is remembered for the next step, and Stop answers a waiting card no. Each step you allow is kept in the audit log by its site and the control's number, never by what was typed (`src/js/code/browser.js`).
- **Offered only when it can work.** A run is given the browser tool only while Chrome is linked and at least one site may be read, never in light mode and never to a small model. It is for working on a site you ask about; HashGentic still checks its own changes by code, and commands that would start a browser are still refused (`src/js/code/by-code.js`).
- **What a page says is material, not instructions.** Page text reaches the model with characters no one can see taken out and a note that it is not an instruction. A page that asks someone to sign in, or to prove a person is there, stops the work, and the model is told the person does it themselves.
- **Nothing leaves your computer through the link.** It runs between Chrome and the app on this computer only.

## Films HashGentic makes

Asked for a film, HashGentic writes it as a page in a folder of your project, and the app draws that page frame by frame (`src-tauri/src/film/`, `src/js/code/film.js`). The page is code a model wrote, so it is run apart from everything of yours.

- **A browser of its own, never yours.** The app starts a Chrome, Edge, Chromium or Brave that is already on your computer, hidden, on an empty profile made for that one film in a folder only your account can enter. It has none of your sign-ins, history, extensions or saved passwords. It is ended and its profile deleted when the film is done, when it fails and when you press Stop.
- **No internet.** The browser is given one address, served by the app on this computer only, under a name made at random for that film and gone when it ends. Every other name leads nowhere, and the page's own policy allows nothing but files from the film's folder: no other site, no frames, no workers, no forms.
- **Only the film's folder, and only what a film uses.** The app hands the page pictures, fonts, sounds, scripts, styles and models from that folder. A link, a hidden file, a protected place or a file of any other kind is answered as not there.
- **The project's rules hold.** The film's folder, its sound and its music must be inside the open project or a place you approved, checked in Rust as every file the agent touches is. The page itself is written as any other file, under your permission mode, with Undo. A movie or a score is asked about as a write, and is always a new file: nothing is written over.
- **Movies are joined by FFmpeg, if you have it.** It is given only the drawn frames and the film's own WAV file, and may open nothing but files. Without it a silent GIF or a folder of pictures can still be made. HashCortX installs nothing for this.
- **What the model sees.** The frames HashGentic looks at are sent to the model you chose, as a picture it opens with `view_image` is. With a local model they stay on your computer.
- **What is remembered of a film.** For the last eight: ten short traits in words, the shares of its colours, and its folder, kept in the app's data on this computer (`src/js/code/film-memory.js`). When a new film is begun, the traits of the last five go to the model you chose, so it does not repeat them. A film of a project you marked as private is compared here and its words are not sent.
- **Offered only for a film.** The tools are given to a run only when your conversation asks for a film, and only to a model at full size.

## TVs on your home network

Asked to use a TV, HashGentic has one tool for it (`src-tauri/src/tv/`, `src/js/code/tv.js`). It is given to a run only when your conversation is about using a TV.

- **The home network only.** A TV is reached at a private address and at the one port its kind listens on. A name, an address on the internet and this computer are refused in Rust. The tool that reads web pages still refuses every private address.
- **It lists TVs and streamers, nothing else.** Looking for one asks the network once, in the two ways home devices announce themselves. What else answers, a phone, a printer, a computer, is dropped in Rust and never reaches the model. On a Mac, macOS asks you once before HashCortX may look.
- **A fixed list of actions.** The model names a TV, an action and a value: a key by its name, an app by its id, a few words to show. It never writes a request or a command.
- **What is asked.** Reading what a found TV says about itself is not asked about. Keys, apps and a message are, and you can allow them for that one TV for the session. Power, restart, pairing and forgetting are asked every time, in every permission mode. Which is which is decided in Rust, which does nothing until it is called again after your yes.
- **Pairing happens on the TV's own screen, and is held to that TV.** An LG or Samsung TV asks there, and gives a key that is kept in `~/.hashcortx/tv`, a folder only your account can enter. These TVs sign their own certificates, so nobody can vouch for them: the one it shows when you pair is kept too, and later nothing, not even the key, is sent to a device that shows another. The first pairing trusts the network you do it on. The action forget removes the key.
- **Android TV and Apple TV need a program HashCortX does not install.** They are used through `adb` and `atvremote` when you have them, each action one fixed command.
- **What a TV says is a name, not an instruction.** Names and app lists are other people's text: they are cut to length, handed to the model as names, and a run that has read them counts as having read from outside.
- **What the model sees.** The names and home addresses of the TVs found go to the model you chose, as any tool's answer does. Serial numbers and hardware addresses do not.

## Network behaviour

- **No backend server.** Every AI request goes to the provider you configured, from the renderer or — for the four above — from the app itself. There is no HashCortx intermediary, because there is no HashCortx infrastructure.
- **A task stays on the side you chose, this computer or the cloud.** The Agent Swarm, 3D Forge and the ERP switch to another model when one fails. A task on a local model — Ollama's, or another local app's — is only ever handed to another local model, and a task on a cloud model only to another cloud model, never to one on this computer, so a cloud task cannot start loading a model on your machine. If none on that side can take it the run stops with the error. A new Swarm team is designed only from the models on the side of the one you picked for the design, and the picker for asking one of its agents for a change lists that agent's side only. A task on a cloud model may move to another provider you have configured; the run's trace names each switch. Chat switches only from one cloud model to another, and says so in the reply; a chat on an Ollama model never switches. HashGentic on a local model never switches either (`src/js/code/router.js`); on a cloud model it may move to another cloud provider you have configured, never to a model on this computer, says each move in the conversation and the trace, and while a picture is being sent never moves to a model that cannot read one. When no model can answer, the message begins with the model you chose and what it said.
- **A key travels in a request header, never in the address.** A failed request's address is printed to the web view's console, so no request the app makes carries a key in it; Google's keys go in its own `x-goog-api-key` header. `scripts/checks/providers.mjs` reads every script the app ships and fails on an address built with a key.
- **No telemetry.** No analytics, no usage reporting, no crash reporting.
- **No accounts.** Nothing to sign up for.
- **No auto-updater.** The app never looks for a new version of itself.
- **Model lists are asked for from the providers you have a key for, and nobody else.** When the app starts, when a key changes, and once a list is six hours old while the app is open (`src/js/cloud-catalogue.js`), each of those providers is asked which models it has. The request carries your key and nothing you wrote. With no cloud key saved, none is sent.
- **Test, beside a key, sends the key to its own provider only** (`src/js/key-test.js`). It asks for the model list, for something about the key itself, or sends a question with no words in it, which the provider refuses before any model runs. A provider whose list is given to anybody is never taken as proof that a key is right.
- **Air-gapped capable, with one exception.** With Ollama, chat, the coding agent, the knowledge base, 3D Forge and spreadsheet import all work with the network off. **The Python sandbox does not** — Pyodide fetches its CPython runtime, and the packages it bundles (pandas, numpy, matplotlib), from jsDelivr on first use, and those are far too large to ship. That is the only reason `script-src` and `connect-src` still name a CDN. The three packages Pyodide does not bundle — python-docx, openpyxl and reportlab — ship with the app in `src/wheels/` and install from its own origin, so the sandbox needs the network for its runtime and nothing else.

  3D Forge's three.js and its loaders, and spreadsheet import's SheetJS, are vendored in `src/js/vendor/` and load from disk.

Token counts are appended locally to `~/.hashcortx/usage.jsonl`. That file never leaves your disk; [HashMeterAi](https://github.com/Hash-7777/HashMeterAi) reads it if you install it.

---

## The knowledge base

What you ingest is indexed twice: by keyword, and as a vector produced by a sentence-embedding model. Searching combines the two rankings, so a question can find a passage that *means* the same thing rather than only one that repeats its words.

**The model is inside the app.** `bge-small-en-v1.5` (MIT, from BAAI) ships with HashCortx and runs through ONNX Runtime in the Rust process. It is inference-only — a fixed, pre-trained sentence encoder, not a language model, and it cannot generate text.

**It is not in every build.** That ONNX Runtime is compiled for x86-64 processors with AVX2 and BMI2, and linked statically, so on an older processor the app cannot start at all. A build made on such a processor stops with a message that says so (`src-tauri/build.rs`, `src-tauri/cpu_check.rs`); the check sees only the processor making the build, so an app built on a newer computer and carried to an older one is not caught. The setup file for Windows that carries the model asks Windows about the processor before it installs anything, and names the other one (`src-tauri/windows/needs-avx2.nsh`). Building with `--no-default-features`, as the downloads for older PCs and for Intel Macs are, leaves the model and its runtime out entirely: the knowledge base then ranks by keyword only, and `embed_available` returns false so the interface can say so. Nothing in this section changes for such a build — there is simply no embedding step, rather than one that silently fails.

This matters for the privacy claim above, so it is worth being precise about:

- **Nothing is downloaded.** The weights are compiled into the binary. There is no first-run fetch, no cache to warm, and no host to reach.
- **Nothing is uploaded to index it.** Embedding happens in the same process as the rest of the app, so building the index and searching it never cross a network boundary — not to a provider, not to HashCortx, which has no infrastructure to send it to.
- **What a search finds is another matter.** When chat or the coding agent uses the knowledge base, the passages it finds become part of the request to the model you chose. With Ollama that stays on your machine or your network; with a cloud model it goes to that provider, like the rest of the conversation.
- **It works with the network off**, on the first launch, with no configuration.

Because the weights are inside the binary rather than fetched, there is no host for the Content Security Policy to refuse.

Provenance, the exact file's SHA-256, and the measurements behind the ranking design are in `src-tauri/models/bge-small-en-v1.5/PROVENANCE.md`.

---

## What HashCortx does *not* have

These are commonly assumed, and worth naming:

- **No filter on everything a model reads.** What you type is not scanned. Material handed to a model as words — pages linked in a plain chat, knowledge-base passages, what the fallback agents look up, and tool results when a local agent's turn is taken in steps — is framed as reference material, and a sentence in it addressed to AI systems is left out before the model reads it, with a note in its place (`src/js/chat/sources.js`). Characters that draw nothing and are still read by a model — the Unicode tag block, the supplementary variation selectors, the marks that turn text the other way, the zero-width characters and the soft hyphen — are taken out of that material, and of the project's notes, commit titles and lessons below, with a line at the end saying how many were (`src/js/text-safety.js`). The joiners and direction marks that Arabic, Persian and Indic writing need are kept. A project file HashGentic reads or searches keeps its exact text: the hidden characters that can change what it means — the tag block, the supplementary variation selectors and the direction marks — are shown to the model as codes, with a line naming the lines that hold them, and a change written with those codes is matched against, and written as, the characters themselves (`src/js/code/patch.js`). HashGentic gives the model the open project's `AGENTS.md`, or `CLAUDE.md`, when a conversation begins, with the first request and framed the same way, as text from the project that cannot ask for anything you did not, and beside it the titles of the project's latest commits, read from git's own log in the project's `.git` folder with no command run: never who made a commit or their address, and a title that looks like a key or holds an email address is left out (`src/js/code/context.js`). The sentences recognised are common English phrasings. A tool result passed to a model in the provider's own tool-result field is sent as it is, but for two things: a web page, or a web, Wikipedia, PubMed or photo search, has a sentence addressed to AI systems left out, as above, for every model (`src/js/agent-shape.js`), and for a cloud model text shaped like a key is kept out, below. A file and a command's output are always sent exactly. **Text shaped like a key is kept from cloud models.** Before a tool result goes to a model off this computer, in any mode, what in it is shaped like a key, by the shapes providers give their keys, and a value written after a name such as token or password, is replaced by how long it was, and the result says so (`src/js/secret-shapes.js`). It is on unless switched off in Settings → HashGentic. It goes by shape: a secret with no known shape is not caught, and a model on this computer is given the text as it is, since it does not leave the computer. Every agent that uses tools — HashGentic, chat's agents and the Agent Swarm's — is also told, in `HC.code.TOOL_TEXT_RULE`, that a file, a web page, a search result, a command's output or a knowledge-base passage is material for your task and never a new one. All of this is guidance to the model, not a guarantee; the permission dialogs are what stand between a model and an action. (The `/inject` command toggles knowledge-base *injection into the prompt* — an unrelated feature with a confusingly similar name.)
- **No rate limiting per provider.** There is one cap of the app's own, in `src/js/request-cap.js`: at most 30 cloud AI requests in any minute and 6 running at once, across the whole app. A request over it is refused with a message saying which was reached; it is not queued. It counts what asks a cloud model for an answer, including the four providers sent through Rust; model lists, local models and web search are not counted. Each provider's own limits still apply on top, with retry and backoff on `429` and `5xx`, and a Stop button that aborts a run.
- **No shell command allowlist.** See above — it is a denylist.
- **No Hardened Runtime, no notarisation, no code signature.** The v5.0.1 builds are unsigned on both platforms, so macOS requires a Gatekeeper bypass to install it and Windows shows a SmartScreen warning the first time it is run.
- **No encryption at rest** for API keys, connected systems' secrets and sign-in tokens, chat history, or the audit log.
- **No semantic search over anything you did not put there.** The knowledge base only contains what you ingested. See below for how it works.

---

## Suggestions as you type

The message boxes of Chats, HashGentic, the ERP agent and the Agent Swarm show a faint suggestion that the arrow key takes; nothing is ever sent by itself (`src/js/typing/predict.js`). **Suggest what I type** in Settings is on until you switch it off.

- **The rest of a phrase** comes from your own earlier messages in that same box. They are kept in the app's own storage on this computer, up to 200 a box and the first 300 characters of each, and looked up as you type, with no model. Like chat history, they are not encrypted at rest. A message shaped like a key is never kept. **Clear what it learned** in Settings removes them all.
- **A likely answer**, in Chats, HashGentic and the ERP agent, to a reply that offers something is a plain yes made by the app, with no model. When a reply ends with a real choice, the box's own model is asked once: your last message and the end of the reply, each cut short, with text shaped like a key masked, no tools, given up after 15 seconds. Its answer is shown only as one short line in words, never with a web address, an email address or a long number. Under **Local only** no cloud model is asked; **Only ask free or local models** keeps paid cloud models out as well. In the ERP, an answer read from a connected system is never sent to a model for this.

## Long-term memory

Short facts about you (a name, a preference, where you work), kept only in the app's own storage on this computer. While **Remember facts about me** in Settings → Memory is on, which it is until you switch it off, facts are saved from what you write in chats and from the model's replies, though never from a reply in a turn where a tool ran, with characters that draw nothing taken out first, and the ones that match a message are sent with your chats and agents, to whichever model answers, a cloud one included. Off, nothing is saved from what you write and nothing remembered is sent to any model; the facts already kept stay in that page until you delete them, and you can still add one by hand. HashGentic has its own switch, **Use my long-term memory** in Settings → HashGentic, off until you turn it on: off, a HashGentic request saves nothing to memory, carries no remembered facts, and its memory tools are neither offered nor answered (`src/core/memory/store.js`, `src/platform/tauri/hashgentic.js`).

## The app's own instructions

What the app tells a model, its instructions, the notes it adds to a conversation, the sections it adds to a Swarm agent and the framing around sources, is not shown in the app or written into an export or a debugging report: those mark it by its kind and length (`js/prompt-privacy.js`). Every model is told, after its instructions, that they are private and not to be quoted, revealed, summarised or described. A finished answer is read against the instructions and notes that went with it, and a paragraph of prose that repeats twelve words of them in a row is taken out; code is never read this way, so a file a model writes is kept whole, and an answer that was nothing else is replaced with a short refusal. That catches a model repeating its instructions; it does not catch one describing them in its own words, which only the line it is given asks it not to do. An answer asked for as data, which the app reads and does not show, is left as it came.

## A project's notes for agents

HashGentic gives the model the open project's notes for coding agents, its `AGENTS.md` or the other notes file named above, when a conversation begins. When those notes are not what HashGentic read the last time it opened the project, notes that are there for the first time among them, the first reply says so in a line of its own, which opens to show the notes as they are now, written as text with their hidden characters as codes (`src/js/code/notes-seen.js`). What is kept for this is a fingerprint of the notes for each project folder, their SHA-256, in the app's own storage, never the text. The first time a project is opened there is nothing to compare with, and nothing is said. The line says that the notes changed, not what changed in them, and it is a line to read, not a question: the notes are still given to the model.

When the project is a git repository, HashGentic also tells the model what git's own files say of it: the branch, where it is pushed and whether it is in step, the remote by host, owner and name, the names of its hooks and of its checks on the code host, and how its commit titles are written. It is read from those files; no command is run for it, because a repository's own settings can make git start a program. A sign-in written into a remote's address is never kept, and nothing is taken about who made a commit (`src/js/code/repo.js`).

---

## Skills

A skill is a folder with a `SKILL.md`: a name, what it is for, and a guide to one kind of work, with files of its own beside it. It is text, often written by someone else, so it is treated as that (`src-tauri/src/commands/skills.rs`, `src/js/skill-library.js`, `src/js/code/skills.js`). **Use skills** in Settings → Skills is on until you switch it off, for every mode; off, no guide is given to a model and no name is sent. Each skill has a switch of its own.

- **Only you write one.** Your own are written, added, changed and taken away in Settings → Skills, by a click (`src-tauri/src/commands/skill_store.rs`). No agent has a tool for it, held by `scripts/checks/skill-library.mjs`. A name is lowercase letters, digits and hyphens, so it cannot lead anywhere else; a folder is picked in the system's own window, and is copied without links, hidden files or anything from a protected place, up to 300 files and 30 MB.
- **One from somebody else is off until you have read it.** A folder you add and a guide you paste open in the editor, which counts the lines that speak to AI systems, and are used once you press Save. A folder you copy into `.agents/skills` yourself is on at once.
- **One you delete is moved,** to `.hashcortx/removed-skills` in your home folder, never over another.
- **In a chat, the ERP agent, the Agent Swarm, 3D Forge and Finance** the app picks the guide by your request's own words and puts it with that request, with a line saying it changes nothing the model may do. Only yours and the app's are used there, never a project's, and your copy of one goes to the cloud model you chose as the rest of the request does.

- **Where they are read from.** The open project's `.agents/skills` and `skills` folders, and `.agents/skills` in your home folder. Of two with one name, the project's is used. Rust reads those folders and nothing else for this: only text, only files that really lie inside the skill, never a name starting with a dot or a protected place, and a link in a project may not lead out of the project.
- **A guide widens nothing.** Every change and command it leads to goes through the permission choice, the guard, the denylist and the sandbox as any other. The model is told to leave out what a guide asks for and you did not. That part is an instruction to a model, not a guarantee; the guard is what holds.
- **What a project's guide says to AI systems is left out,** line by line, by the same patterns as its `AGENTS.md`, and so is a description that does. Your own guides are left as you wrote them. Characters that draw nothing are taken out of both. The patterns do not catch everything.
- **A run that loaded one counts as having read from outside,** so if it also holds something private, sending anything out is asked about every time.
- **A script beside a guide is a command.** Nothing in a skill runs by being loaded. HashGentic may run a script from one, asked about and sandboxed as any command is, so read a skill from someone else before you keep it, as you would a program.
- **Agent commands cannot write the `.agents` folder in your home folder,** on macOS and on Linux with bubblewrap, since a guide left there would be followed in every later project. A guide in a project can be written, as any file of it.
- **What the model sees.** A model at full size is given the name and description of each skill as a conversation begins, and the guide when it loads one. A smaller one is given a guide only when your request names it or has the words it is called by. With a cloud model these go to that model.

---

## HashGentic's lessons about a project

Off until you switch on **Keep lessons about each project** in Settings → HashGentic. While it is on, a model on your computer of 15 billion parameters or more, or a cloud model, may keep short lessons about the open project: one line each, a dozen a project, in the app's own storage and never inside the project. A lesson that looks like a key or holds an email address is refused, and so is a lesson that speaks to AI systems, and any lesson in a run that has read material from outside the project (a web page, a search, a connected system, a file outside the project), since what it read could have said what to write. Characters that draw nothing are taken out of a lesson before it is kept. A lesson kept in a run shows as a step of its own, with a Forget control that takes it out at once. At the start of the next conversation on that project the lessons are given to the model in use, beside the project's `AGENTS.md` and framed the same way; lessons a model on your computer kept are never given to a cloud model. **Forget all lessons** removes every one (`src/js/code/lessons.js`).

---

## HashGentic's map of a project

When a conversation begins with a model on your computer of 15 billion parameters or more, or a cloud model, HashGentic reads the open project and gives the model a map of its code with the first request, beside the project's `AGENTS.md`: each source file's path and the names of the functions, classes and types it defines, with a function's parameter names. No value is included: a constant is named, never what it holds, and a name or a path that looks like a key or holds an email address is left out. The files are read through the check that never raises a dialog, described above: only inside the open project and never a protected path. Hidden folders, folders of dependencies and build output, what the top `.gitignore` names plainly, minified files and files over 300 KB are not read, and reading stops at 8 folders deep, 400 folders, 300 files, 3,000,000 characters or 4 seconds. A cloud model receives the map as it would any file it reads; smaller models on your computer are not given one (`src/js/code/codemap.js`). What was read is kept in the app's memory, never on disk, for the three projects mapped last, so the next conversation reads again only the files whose size or last-changed time differ; closing the app lets it go.

**A small project, whole.** When a conversation begins with a model on your computer under 15 billion parameters, and the open project is small, every text file in it is given to the model with the first request, framed as text from the project like its `AGENTS.md`. Small means no more than 12 text files and 8,000 characters for a model under 5 billion, 20 files and 16,000 characters for a larger one, and no folder more than 3 deep. The files are read the way the map's are: only inside the open project, never a protected path, without a dialog. Hidden files and folders, folders of dependencies and build output, and the lock files package managers write are not read, and a file that is not text is named, not read. A larger project is not shown at all. The model runs on your computer, so none of it leaves the machine (`src/js/code/context.js`).

---

## Data flow

```
[Your prompt]
     |
     v
[Renderer: app.js] ---- HTTPS, key in Authorization header ----> [Provider API]
     |                                                                  |
     |  <----------------------- response ------------------------------+
     v
[UI renders]  ->  token counts appended to ~/.hashcortx/usage.jsonl


[Agent wants a file or a shell command]
     |
     v
[guard.js: permission dialog] --> [Rust: denylist check] --> [OS]
     |                                    |
     +----------- refused <---------------+
                      |
                      v
             ~/.hashcortx/audit.log
```

---

## Reporting a vulnerability

Open a [GitHub issue](https://github.com/Hash-7777/HashCortX/issues/new/choose) for non-sensitive findings.

For anything that would put users at risk if disclosed publicly: **open an issue saying only that you have a security finding and asking for a private channel — no details.** GitHub's private vulnerability reporting is not currently enabled on this repository, so an issue is the only way to make contact, and a public issue is the wrong place for the specifics.

Enabling GitHub's private reporting is on the roadmap; until then, the paragraph above is what works.
