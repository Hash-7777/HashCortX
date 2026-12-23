// ==============================================================
// Shell execution bridge (Code Mode)
//
// Runs shell commands in a subprocess and returns stdout/stderr.
// Every command is checked against the denylist before execution.
// The JS permission guard must also approve the action.
//
// JS call (blocking):
//   invoke("shell_run", { command, args, cwd, timeoutMs })
//   → { stdout, stderr, code, timedOut, truncated }
//
// JS call (streaming):
//   invoke("shell_run_stream", { command, args, cwd, timeoutMs })
//   → channel receives { kind: "stdout"|"stderr"|"done", data, code? }
//
// THREE LIMITS APPLY TO EVERY RUN
// -------------------------------
// A coding agent hands this function a command a language model wrote.
// Unbounded, that meant a run could hang forever with no way to stop it,
// or bury the renderer under gigabytes of output.
//
//   • timeout   — the child is killed once it expires (default 5 min)
//   • stdin     — closed, so a command that prompts fails fast instead of
//                 waiting for input that can never arrive
//   • output    — capped per stream; the rest is dropped with a notice
//
// Ending a command — at its time limit, or because its agent run was stopped
// (`shell_cancel`) — ends what it started too: it runs in a process group of
// its own on macOS and Linux, and as a process tree on Windows. Honest limit:
// a process that deliberately leaves its group, as a daemon does, is not
// followed. This is not a process supervisor, and docs/SECURITY.md must not
// imply that it is.
// ==============================================================

use crate::security::{agent_sandbox, denylist};
use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufReader, Read};
use std::collections::{HashMap, VecDeque};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};
use tauri::ipc::Channel;

/// How long a command may run before it is killed, when the caller says nothing.
///
/// Five minutes, chosen so that a cold `npm install` or `cargo build` — the
/// commands an agent legitimately runs and then waits on — finishes rather than
/// being cut off. A caller that knows it needs longer passes `timeoutMs`.
const DEFAULT_TIMEOUT_MS: u64 = 300_000;
/// Floor and ceiling for a caller-supplied timeout.
const MIN_TIMEOUT_MS: u64 = 1_000;
const MAX_TIMEOUT_MS: u64 = 600_000;
/// Most output one stream may return before the remainder is dropped.
const MAX_STREAM_BYTES: usize = 512 * 1024;
/// Said when a run is stopped while its command is going, or before it starts.
const STOPPED_NOTE: &str = "\n\n[Stopped from the app — the command and anything it started were ended.]";
const STOPPED_BEFORE_START: &str = "The run was stopped before this command started.";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellOutput {
    stdout: String,
    stderr: String,
    code: i32,
    /// The command hit the time limit and was killed.
    timed_out: bool,
    /// Output exceeded the cap and was cut short.
    truncated: bool,
    /// The run it belonged to was stopped from the app, and it was ended.
    stopped: bool,
}

impl ShellOutput {
    /// It did not end well: a code other than 0, the time limit, or a stop.
    pub(crate) fn failed(&self) -> bool {
        self.code != 0 || self.timed_out || self.stopped
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub struct StreamChunk {
    pub kind: String, // "stdout", "stderr", "done"
    pub data: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<i32>,
}

/// The program and flag this platform uses to run a whole command line.
///
/// The renderer used to hard-code `sh -c`, which simply does not exist on
/// Windows — every terminal command and the home-directory probe would have
/// failed there. Choosing the shell in Rust means the JavaScript never has to
/// know which OS it is on, and there is one place to be wrong instead of four.
#[cfg(windows)]
pub const fn platform_shell() -> (&'static str, &'static str) {
    ("cmd", "/C")
}
#[cfg(not(windows))]
pub const fn platform_shell() -> (&'static str, &'static str) {
    ("sh", "-c")
}

/// The batch file a program named without an extension stands for, or None.
///
/// On Windows a program named with no extension is looked for as an `.exe`
/// only, and `npm`, `npx`, `yarn` and `pnpm` are batch files there. Each
/// folder on the search path is tried in order, as Windows does: an `.exe` or
/// `.com` of that name means the program is found as it is; otherwise the
/// first `.cmd` or `.bat` is the one to start. Rust starts a batch file through
/// cmd with its arguments escaped, and refuses arguments it cannot pass safely.
#[cfg_attr(not(windows), allow(dead_code))]
fn batch_file_for(program: &str, search_path: &std::ffi::OsStr) -> Option<std::path::PathBuf> {
    let named = std::path::Path::new(program);
    if program.is_empty() || named.extension().is_some() || named.components().count() != 1 {
        return None;
    }
    for dir in std::env::split_paths(search_path) {
        if ["exe", "com"]
            .iter()
            .any(|ext| dir.join(format!("{program}.{ext}")).is_file())
        {
            return None;
        }
        if let Some(found) = ["cmd", "bat"]
            .iter()
            .map(|ext| dir.join(format!("{program}.{ext}")))
            .find(|candidate| candidate.is_file())
        {
            return Some(found);
        }
    }
    None
}

/// The program `program` names inside the folder `dir` the command runs in,
/// when it is named by a relative path with a folder in it, such as a
/// project's own `.venv/Scripts/python.exe`. On Windows such a path was read
/// from the app's own folder, so a program the project holds was never found;
/// macOS and Linux read it from the command's folder already. None for a bare
/// name (looked for on the search path), a path with a drive or a root of
/// its own, one that steps out with `..`, or no folder to read it from.
#[cfg_attr(not(windows), allow(dead_code))]
fn program_in_folder(program: &str, dir: Option<&str>) -> Option<std::path::PathBuf> {
    use std::path::{Component, Path};
    let dir = dir?;
    let named = Path::new(program);
    let parts: Vec<Component> = named.components().collect();
    if parts.len() < 2 || !parts.iter().all(|c| matches!(c, Component::Normal(_) | Component::CurDir)) {
        return None;
    }
    Some(Path::new(dir).join(named))
}

/// The command that prints the user's home directory on this platform.
#[cfg(windows)]
const HOME_PROBE: &str = "echo %USERPROFILE%";
#[cfg(not(windows))]
const HOME_PROBE: &str = "echo $HOME";

/// What the frontend needs to know about the platform it is running on, so it
/// can describe commands to the model correctly rather than assuming Unix.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformInfo {
    /// "windows" | "macos" | "linux" | …
    pub os: String,
    /// The shell used to run a command line, e.g. "sh" or "cmd".
    pub shell: String,
    /// Path separator, "/" or "\\".
    pub separator: String,
    /// A command line that prints the home directory.
    pub home_probe: String,
}

/// What the system's sandbox does here for an agent's command (security/agent_sandbox.rs).
#[derive(Serialize)]
pub struct Fence {
    /// Whether the command runs in one.
    pub fenced: bool,
    /// Whether its network can be closed as well.
    pub offline: bool,
}

/// Whether the sandbox works here, which is tried the first time it is asked:
/// on Windows that can take seconds, so it is asked apart from the rest.
#[tauri::command]
pub async fn shell_fence() -> Result<Fence, String> {
    super::off_main(|| Ok(Fence { fenced: agent_sandbox::fences(), offline: agent_sandbox::closes_network() })).await
}

#[tauri::command]
pub fn shell_platform() -> PlatformInfo {
    let (shell, _) = platform_shell();
    PlatformInfo {
        os: std::env::consts::OS.to_string(),
        shell: shell.to_string(),
        separator: std::path::MAIN_SEPARATOR.to_string(),
        home_probe: HOME_PROBE.to_string(),
    }
}

fn resolve_timeout(timeout_ms: Option<u64>) -> Duration {
    Duration::from_millis(
        timeout_ms
            .unwrap_or(DEFAULT_TIMEOUT_MS)
            .clamp(MIN_TIMEOUT_MS, MAX_TIMEOUT_MS),
    )
}

/// Refuse the command, or hand back a `Command` configured with the limits.
///
/// Both entry points share this so a check can never be added to one and
/// forgotten in the other.
fn prepare(command: &str, args: &[String], cwd: &Option<String>, caller: Caller) -> Result<Command, String> {
    let full = format!("{} {}", command, args.join(" "));

    if denylist::is_command_denied(&full) {
        // The whole line, cut: the program alone ("cmd") does not say what was refused.
        let shown: String = full.trim().chars().take(160).collect();
        return Err(format!(
            "Refused by the app's safety list, which no permission can override: {shown}. \
             If you mean it, run it yourself in a terminal."
        ));
    }
    // The command text is checked against protected locations too. Without this,
    // `fs_read_file` refusing ~/.ssh/id_ed25519 meant nothing: `cat` read it.
    if denylist::command_touches_denied_path(&full) {
        return Err(
            "Command references a protected location (keys, credentials, or HashCortX's own \
             stored data) and was refused."
                .to_string(),
        );
    }

    // An agent's command given no folder runs in the open project.
    let opened = match (caller.is_agent(), cwd) {
        (true, None) => {
            crate::security::root_jail::root().map(|r| r.to_string_lossy().into_owned())
        }
        _ => None,
    };

    // `npm` and its kind are batch files on Windows (batch_file_for).
    #[cfg(windows)]
    let batch = batch_file_for(command, &std::env::var_os("PATH").unwrap_or_default());
    #[cfg(windows)]
    let command: &str = batch.as_deref().and_then(|p| p.to_str()).unwrap_or(command);
    // A program named by a relative path is the one in the command's folder (program_in_folder).
    #[cfg(windows)]
    let local = program_in_folder(command, cwd.as_deref().or(opened.as_deref()));
    #[cfg(windows)]
    let command: &str = local.as_deref().and_then(|p| p.to_str()).unwrap_or(command);

    // An agent's command runs inside the system sandbox where there is one
    // (security/agent_sandbox.rs); a command a person types does not.
    let mut cmd = match caller {
        Caller::Person => Command::new(command),
        Caller::Agent => agent_sandbox::command(command)?,
        Caller::AgentOffline => agent_sandbox::command_offline(command)?,
        // A commit the person agreed to, with their own git setup (git_commit.rs).
        Caller::Signed => Command::new(command),
        // Asked about on its own, after the sandbox could not carry it out.
        Caller::AgentOutside => Command::new(command),
    };
    cmd.args(args);
    if let Some(dir) = cwd.as_ref().or(opened.as_ref()) {
        // The working directory decides what every relative path in the command
        // means, so it gets the same gate a file operation gets rather than a
        // bare denylist lookup.
        //
        // `is_path_denied` matches the spelling it is handed, and half of that
        // list is prefixes — /etc, /System, /usr/bin — which a directory
        // written with `..` does not match. `guard_path` refuses `..` outright
        // and resolves links before deciding.
        //
        // An AGENT's command gets the folder boundary as well. Every relative
        // path in the command is read from here, so a command run in a folder
        // outside the open project is reading and writing outside it whatever
        // the command says — which is the boundary the file commands keep, and
        // it would mean little if a shell command could step around it.
        //
        // A command a PERSON typed is not held to it. They can change directory
        // wherever they like; it is their terminal.
        match caller {
            Caller::Person => crate::commands::fs::guard_path(dir),
            _ => crate::commands::fs::guard_agent_path(dir),
        }
        .map_err(|why| format!("Working directory refused: {why}"))?;
        cmd.current_dir(dir);
    }
    // A command that asks a question gets EOF rather than an inherited terminal
    // it could block on forever.
    cmd.stdin(Stdio::null());
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    // Where programs are looked for, with the folders tools are installed in (`tool_path`).
    #[cfg(unix)]
    if let Some(path) = tool_path() {
        cmd.env("PATH", path);
    }
    // A process group of its own, so ending the command ends what it started
    // too (see `kill_tree`).
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    // The app has no console on Windows, so a command would be given a window of its own.
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    Ok(cmd)
}

/// Start with no console window.
#[cfg(windows)]
pub(crate) const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// The settings git is given for every git line an agent runs: a repository
/// cannot make git start a program of its choosing for the agent's reading.
const GIT_QUIET: [&str; 4] = ["-c", "core.fsmonitor=false", "-c", "log.showSignature=false"];

/// The agent's git line with GIT_QUIET before it, and the flags that keep a
/// diff, log or show to git's own text after the subcommand. Any other line
/// comes back as it was.
fn git_quiet(command: &str, args: Vec<String>) -> Vec<String> {
    let name = std::path::Path::new(command)
        .file_name()
        .map(|n| n.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    if name != "git" && name != "git.exe" {
        return args;
    }
    let mut at = 0;
    while at < args.len() && args[at].starts_with('-') {
        at += if args[at] == "-C" || args[at] == "-c" { 2 } else { 1 };
    }
    let mut out: Vec<String> = GIT_QUIET.iter().map(|a| a.to_string()).collect();
    match args.get(at).map(String::as_str) {
        Some(sub @ ("diff" | "log" | "show" | "whatchanged")) => {
            let sub = sub.to_string();
            out.extend(args[..at].iter().cloned());
            out.push(sub);
            for flag in ["--no-ext-diff", "--no-textconv"] {
                if !args[at + 1..].iter().any(|a| a == flag) {
                    out.push(flag.to_string());
                }
            }
            out.extend(args[at + 1..].iter().cloned());
        }
        _ => out.extend(args),
    }
    out
}

/// Who a command is run for.
#[derive(Clone, Copy, PartialEq, Debug)]
enum Caller {
    /// A person typing in the terminal: the whole environment, no sandbox.
    Person,
    /// The agent: no settings named like a secret, and the system sandbox where
    /// there is one (security/agent_sandbox.rs).
    Agent,
    /// The agent, for a command the page let through without a question
    /// because it can only read the project or run its own checks: the same,
    /// and the network closed. Refused where it cannot be closed.
    AgentOffline,
    /// The agent, on Windows, for a command that needs one of Windows' own
    /// secure connections, which its sandbox cannot make, once the person has
    /// agreed to this one command outside it: the agent's other limits hold.
    AgentOutside,
    /// A commit the person agreed to (commands/git_commit.rs): no sandbox, so
    /// it is signed as their other commits are, but in the open project only
    /// and without the settings named like a secret, as the agent's are.
    Signed,
}

impl Caller {
    fn is_agent(self) -> bool {
        self != Caller::Person
    }

    /// The start-up places to look at again once the command has ended, for one
    /// that ran in the sandbox.
    fn start_up(self) -> Option<agent_sandbox::StartUp> {
        matches!(self, Caller::Agent | Caller::AgentOffline).then(agent_sandbox::start_up)
    }
}

/// One of the two fixed git lines of a commit the person agreed to, in the open
/// project, with their own git setup and no terminal to ask in (git_commit.rs).
pub(crate) fn run_signed(args: Vec<String>, cancel_key: Option<String>) -> Result<ShellOutput, String> {
    run_signed_for(args, cancel_key, super::git_commit::TIMEOUT_MS)
}

/// The same, with its own time limit: a push, pull or fetch the person agreed to (git_remote.rs).
pub(crate) fn run_signed_for(args: Vec<String>, cancel_key: Option<String>, timeout_ms: u64) -> Result<ShellOutput, String> {
    run_blocking("git".to_string(), args, None, Some(timeout_ms), cancel_key, Caller::Signed)
}

/// Words that mark an environment setting as a secret, when one of them is a
/// whole word of its name: `OPENAI_API_KEY`, `GH_TOKEN`, `DB_PASSWORD`.
const SECRET_WORDS: &[&str] = &[
    "KEY", "KEYS", "APIKEY", "TOKEN", "TOKENS", "SECRET", "SECRETS", "PASSWORD",
    "PASSWD", "PASS", "PASSPHRASE", "CREDENTIAL", "CREDENTIALS", "AUTH", "PAT",
];
/// Whole names that carry a secret without saying so: a connection string
/// holds its password.
const SECRET_NAMES: &[&str] = &["DATABASE_URL"];
/// Named like a secret, and not one: the path of the SSH agent's socket. It
/// holds no key, and git over SSH needs it.
const NOT_SECRET: &[&str] = &["SSH_AUTH_SOCK"];

/// Whether an environment setting's name marks it as a secret.
///
/// A command's output goes back to the model, and so to its provider, so an
/// agent command starts without these. A name is judged by its words, not by
/// what it contains: `GIT_AUTHOR_NAME` holds a name, not a credential.
fn is_secret_name(name: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    if NOT_SECRET.contains(&upper.as_str()) {
        return false;
    }
    SECRET_NAMES.contains(&upper.as_str())
        || upper.split(['_', '-', '.']).any(|word| SECRET_WORDS.contains(&word))
}

/// Leave out of `cmd`'s environment every setting of this process named like a
/// secret.
fn without_secrets(cmd: &mut Command) {
    for (name, _) in std::env::vars_os() {
        if name.to_str().is_some_and(is_secret_name) {
            cmd.env_remove(&name);
        }
    }
}

// ── Where programs are looked for ─────────────────────────────────────────
//
// An app started from the Dock or Finder on macOS is given only the system's
// own folders to look for programs in, not the ones a terminal adds, so a
// command asked for `npm`, `node` or anything installed with Homebrew was not
// found ("No such file or directory"), though the same command worked in a
// terminal. Every command started here looks in the folders tools are
// usually installed in as well, those that exist on this computer, put before
// the system's own as a terminal puts them. A folder the app was already
// given keeps its place, so an app started from a terminal looks where that
// terminal did. Nothing is read from the shell's start-up files, which agent
// commands may not read either (security/agent_sandbox.rs).

/// Folders in the home directory that tools are installed in.
#[cfg(unix)]
const HOME_TOOL_DIRS: &[&str] = &[
    ".local/bin", ".cargo/bin", ".bun/bin", ".deno/bin", ".volta/bin", ".npm-global/bin",
    "Library/pnpm", ".local/share/pnpm", "go/bin", ".pyenv/shims", ".asdf/shims", ".nodenv/shims", ".rbenv/shims",
];
/// Folders on the whole machine that tools are installed in.
#[cfg(unix)]
const SYSTEM_TOOL_DIRS: &[&str] = &[
    "/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin", "/usr/local/sbin", "/opt/local/bin",
    "/home/linuxbrew/.linuxbrew/bin", "/usr/local/go/bin", "/Library/Frameworks/Python.framework/Versions/Current/bin",
];
/// The system's own folders, before which the others go.
#[cfg(unix)]
const SYSTEM_DIRS: &[&str] = &["/usr/bin", "/bin", "/usr/sbin", "/sbin"];

/// The newest Node.js version an nvm folder holds, from the names of its
/// entries (`v20.11.1`), or None.
#[cfg(unix)]
fn newest_node(names: &[String]) -> Option<String> {
    names
        .iter()
        .filter_map(|n| {
            let parts: Vec<u64> = n.strip_prefix('v')?.split('.').map(|p| p.parse().ok()).collect::<Option<_>>()?;
            (parts.len() == 3).then(|| (parts, n.clone()))
        })
        .max_by(|a, b| a.0.cmp(&b.0))
        .map(|(_, n)| n)
}

/// `current` with every folder of `candidates` that `is_dir` finds and that it
/// does not already hold, put before the first of the system's own folders,
/// or at the end when it has none.
#[cfg(unix)]
fn with_tool_dirs(current: &str, candidates: &[String], is_dir: &dyn Fn(&str) -> bool) -> String {
    let have: Vec<&str> = current.split(':').filter(|p| !p.is_empty()).collect();
    let mut add: Vec<&str> = Vec::new();
    for c in candidates {
        if !have.contains(&c.as_str()) && !add.contains(&c.as_str()) && is_dir(c) {
            add.push(c);
        }
    }
    let at = have.iter().position(|p| SYSTEM_DIRS.contains(p)).unwrap_or(have.len());
    let mut out: Vec<&str> = have[..at].to_vec();
    out.extend(add);
    out.extend(&have[at..]);
    out.join(":")
}

/// The folders a command looks for programs in, worked out once.
#[cfg(unix)]
pub(crate) fn tool_path() -> Option<&'static String> {   // also where host.rs looks for programs
    static PATH: OnceLock<Option<String>> = OnceLock::new();
    PATH.get_or_init(|| {
        let current = std::env::var("PATH").unwrap_or_else(|_| SYSTEM_DIRS.join(":"));
        let mut candidates: Vec<String> = Vec::new();
        if let Some(home) = dirs::home_dir().filter(|h| h.is_absolute()) {
            for d in HOME_TOOL_DIRS {
                candidates.push(home.join(d).to_string_lossy().into_owned());
            }
            let nvm = home.join(".nvm/versions/node");
            let names: Vec<String> = std::fs::read_dir(&nvm)
                .map(|it| it.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect())
                .unwrap_or_default();
            if let Some(v) = newest_node(&names) {
                candidates.push(nvm.join(v).join("bin").to_string_lossy().into_owned());
            }
        }
        candidates.extend(SYSTEM_TOOL_DIRS.iter().map(|d| d.to_string()));
        Some(with_tool_dirs(&current, &candidates, &|p| std::path::Path::new(p).is_dir()))
    })
    .as_ref()
}

// ── Stopping a run's commands ─────────────────────────────────────────────
//
// An agent run in the app passes a stop key with every command it starts. When
// the run is stopped, `shell_cancel` ends every command still running under
// that key. The terminal passes no key, so a command typed there is never
// ended by stopping an agent. A key only reaches commands this app started for
// that run.

/// Flags for the commands running under each stop key.
fn running() -> &'static Mutex<HashMap<String, Vec<Arc<AtomicBool>>>> {
    static RUNNING: OnceLock<Mutex<HashMap<String, Vec<Arc<AtomicBool>>>>> = OnceLock::new();
    RUNNING.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Keys stopped recently. A command can be asked for a moment before its run
/// is stopped and start a moment after; it finds its key here and never starts.
fn stopped_keys() -> &'static Mutex<VecDeque<String>> {
    static STOPPED: OnceLock<Mutex<VecDeque<String>>> = OnceLock::new();
    STOPPED.get_or_init(|| Mutex::new(VecDeque::new()))
}
const STOPPED_KEYS_KEPT: usize = 32;

/// One command's stop flag, listed under its key while it runs.
pub(crate) struct StopFlag {   // also how a film being made is stopped (film/mod.rs)
    key: Option<String>,
    flag: Arc<AtomicBool>,
}

impl StopFlag {
    pub(crate) fn register(key: Option<String>) -> Self {
        let key = key.filter(|k| !k.is_empty());
        let flag = Arc::new(AtomicBool::new(false));
        if let Some(k) = &key {
            let already = stopped_keys().lock().map(|s| s.contains(k)).unwrap_or(false);
            flag.store(already, Ordering::Relaxed);
            if let Ok(mut table) = running().lock() {
                table.entry(k.clone()).or_default().push(Arc::clone(&flag));
            }
        }
        StopFlag { key, flag }
    }

    pub(crate) fn is_set(&self) -> bool {
        self.flag.load(Ordering::Relaxed)
    }
}

impl Drop for StopFlag {
    fn drop(&mut self) {
        let Some(k) = &self.key else { return };
        if let Ok(mut table) = running().lock() {
            if let Some(list) = table.get_mut(k) {
                list.retain(|f| !Arc::ptr_eq(f, &self.flag));
                if list.is_empty() {
                    table.remove(k);
                }
            }
        }
    }
}

/// End every command running under `cancel_key`, and whatever each started.
#[tauri::command]
pub fn shell_cancel(cancel_key: String) {
    if cancel_key.is_empty() {
        return;
    }
    if let Ok(mut stopped) = stopped_keys().lock() {
        if !stopped.contains(&cancel_key) {
            stopped.push_back(cancel_key.clone());
            while stopped.len() > STOPPED_KEYS_KEPT {
                stopped.pop_front();
            }
        }
    }
    if let Ok(table) = running().lock() {
        for flag in table.get(&cancel_key).into_iter().flatten() {
            flag.store(true, Ordering::Relaxed);
        }
    }
}

/// End the child and everything it started. The child leads a process group
/// of its own (see `prepare`), so a compiler a build started, or a server a
/// script launched, goes with it, and the output pipes they held close.
#[cfg(unix)]
fn kill_tree(child: &mut Child) {
    let _ = Command::new("sh")
        .arg("-c")
        .arg(format!("kill -s KILL -- -{}", child.id()))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    let _ = child.kill();
}

#[cfg(windows)]
fn kill_tree(child: &mut Child) {
    use std::os::windows::process::CommandExt;
    let _ = Command::new("taskkill")
        .args(["/T", "/F", "/PID", &child.id().to_string()])
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    let _ = child.kill();
}

/// Wait for the child, ending it if it outlives `timeout` or its run is stopped.
///
/// Returns `(exit_code, timed_out, stopped)`.
fn wait_with_timeout(child: &mut Child, timeout: Duration, stop: &StopFlag) -> (i32, bool, bool) {
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return (status.code().unwrap_or(-1), false, false),
            Ok(None) => {
                let stopped = stop.is_set();
                if stopped || start.elapsed() >= timeout {
                    kill_tree(child);
                    let _ = child.wait();
                    return (-1, !stopped, stopped);
                }
                thread::sleep(Duration::from_millis(50));
            }
            Err(_) => return (-1, false, false),
        }
    }
}

/// Read a stream into a string, stopping once the cap is reached.
fn read_capped<R: Read>(reader: R) -> (String, bool) {
    let mut out = Vec::with_capacity(8 * 1024);
    let mut buf = [0u8; 8 * 1024];
    let mut reader = reader;
    let mut truncated = false;
    loop {
        match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                if out.len() >= MAX_STREAM_BYTES {
                    truncated = true;
                    // Keep draining so the child is never blocked on a full pipe.
                    continue;
                }
                let room = MAX_STREAM_BYTES - out.len();
                out.extend_from_slice(&buf[..n.min(room)]);
                if n > room {
                    truncated = true;
                }
            }
            Err(_) => break,
        }
    }
    let mut text = String::from_utf8_lossy(&out).into_owned();
    if truncated {
        text.push_str("\n\n[Output truncated — exceeded 512 KB. Narrow the command, or pipe through `head`, `tail`, or `grep`.]");
    }
    (text, truncated)
}

/// Run a whole command line through this platform's shell.
///
/// Callers that have a command line rather than a program plus arguments — the
/// terminal, the home-directory probe — use this instead of guessing at `sh`.
#[tauri::command]
pub async fn shell_run_line(
    line: String,
    cwd: Option<String>,
    timeout_ms: Option<u64>,
) -> Result<ShellOutput, String> {
    let (shell, flag) = platform_shell();
    let args = vec![flag.to_string(), line];
    super::off_main(move || run_blocking(shell.to_string(), args, cwd, timeout_ms, None, Caller::Person)).await
}

#[tauri::command]
pub async fn shell_run_line_stream(
    line: String,
    cwd: Option<String>,
    timeout_ms: Option<u64>,
    on_chunk: Channel<StreamChunk>,
) -> Result<(), String> {
    let (shell, flag) = platform_shell();
    let args = vec![flag.to_string(), line];
    super::off_main(move || run_stream_blocking(shell.to_string(), args, cwd, timeout_ms, None, Caller::Person, on_chunk)).await
}

/// How an agent's command runs: with its network closed, outside the sandbox
/// (only on Windows, only when that was asked), or as every other.
fn agent_caller(offline: Option<bool>, outside: Option<bool>) -> Caller {
    match (offline, outside) {
        (Some(true), _) => Caller::AgentOffline,
        (_, Some(true)) if cfg!(windows) => Caller::AgentOutside,
        _ => Caller::Agent,
    }
}

// The commands run on a worker thread (see `off_main`); the work itself is
// below, as ordinary blocking functions.
//
// shell_run and shell_run_stream are the agent's: the command starts without
// the settings `is_secret_name` picks out. The two line variants above are the
// terminal's, where a person types the command, and inherit everything.
#[tauri::command]
pub async fn shell_run(
    command: String,
    args: Vec<String>,
    cwd: Option<String>,
    timeout_ms: Option<u64>,
    cancel_key: Option<String>,
    offline: Option<bool>,
    outside: Option<bool>,
) -> Result<ShellOutput, String> {
    let caller = agent_caller(offline, outside);
    super::off_main(move || run_blocking(command, args, cwd, timeout_ms, cancel_key, caller)).await
}

#[tauri::command]
pub async fn shell_run_stream(
    command: String,
    args: Vec<String>,
    cwd: Option<String>,
    timeout_ms: Option<u64>,
    cancel_key: Option<String>,
    offline: Option<bool>,
    outside: Option<bool>,
    on_chunk: Channel<StreamChunk>,
) -> Result<(), String> {
    let caller = agent_caller(offline, outside);
    super::off_main(move || run_stream_blocking(command, args, cwd, timeout_ms, cancel_key, caller, on_chunk)).await
}

fn run_blocking(
    command: String,
    args: Vec<String>,
    cwd: Option<String>,
    timeout_ms: Option<u64>,
    cancel_key: Option<String>,
    caller: Caller,
) -> Result<ShellOutput, String> {
    let args = if matches!(caller, Caller::Agent | Caller::AgentOffline | Caller::AgentOutside) { git_quiet(&command, args) } else { args };
    let mut cmd = prepare(&command, &args, &cwd, caller)?;
    if caller.is_agent() {
        without_secrets(&mut cmd);
    }
    if caller == Caller::Signed {
        // No terminal to ask for a password in: a sign-in it would need fails rather than waits.
        cmd.env("GIT_TERMINAL_PROMPT", "0");
    }
    let timeout = resolve_timeout(timeout_ms);
    let stop = StopFlag::register(cancel_key);
    if stop.is_set() {
        return Err(STOPPED_BEFORE_START.to_string());
    }

    let start_up = caller.start_up();
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    let stdout = child.stdout.take().ok_or("Failed to capture stdout")?;
    let stderr = child.stderr.take().ok_or("Failed to capture stderr")?;

    // Both pipes are drained on their own threads. Reading them in sequence
    // deadlocks as soon as the child fills the one that is not being read.
    let out_handle = thread::spawn(move || read_capped(stdout));
    let err_handle = thread::spawn(move || read_capped(stderr));

    let (code, timed_out, stopped) = wait_with_timeout(&mut child, timeout, &stop);

    let (stdout_text, out_cut) = out_handle.join().unwrap_or_else(|_| (String::new(), false));
    let (mut stderr_text, err_cut) = err_handle.join().unwrap_or_else(|_| (String::new(), false));

    if timed_out {
        stderr_text.push_str(&format!(
            "\n\n[Killed after {} s — the command exceeded its time limit. \
             Long builds should be given a larger timeoutMs, or run in the background.]",
            timeout.as_secs()
        ));
    }

    if stopped {
        stderr_text.push_str(STOPPED_NOTE);
    }
    if let Some(places) = start_up {
        stderr_text.push_str(&places.after());
    }

    Ok(ShellOutput {
        stdout: stdout_text,
        stderr: stderr_text,
        code,
        timed_out,
        truncated: out_cut || err_cut,
        stopped,
    })
}

fn run_stream_blocking(
    command: String,
    args: Vec<String>,
    cwd: Option<String>,
    timeout_ms: Option<u64>,
    cancel_key: Option<String>,
    caller: Caller,
    on_chunk: Channel<StreamChunk>,
) -> Result<(), String> {
    let args = if matches!(caller, Caller::Agent | Caller::AgentOffline | Caller::AgentOutside) { git_quiet(&command, args) } else { args };
    let mut cmd = prepare(&command, &args, &cwd, caller)?;
    if caller.is_agent() {
        without_secrets(&mut cmd);
    }
    let timeout = resolve_timeout(timeout_ms);
    let stop = StopFlag::register(cancel_key);
    if stop.is_set() {
        return Err(STOPPED_BEFORE_START.to_string());
    }

    let start_up = caller.start_up();
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    let stdout = child.stdout.take().ok_or("Failed to capture stdout")?;
    let stderr = child.stderr.take().ok_or("Failed to capture stderr")?;

    // One shared budget across both streams, so a chatty command cannot flood
    // the renderer through stderr after stdout has been capped.
    let sent = Arc::new(AtomicUsize::new(0));

    fn pump<R: Read + Send + 'static>(
        reader: R,
        kind: &'static str,
        channel: Channel<StreamChunk>,
        sent: Arc<AtomicUsize>,
    ) -> thread::JoinHandle<()> {
        thread::spawn(move || {
            let mut notified = false;
            for line in BufReader::new(reader).lines().map_while(Result::ok) {
                let used = sent.fetch_add(line.len() + 1, Ordering::Relaxed);
                if used >= MAX_STREAM_BYTES {
                    if !notified {
                        notified = true;
                        let _ = channel.send(StreamChunk {
                            kind: kind.into(),
                            data: "[Output truncated — exceeded 512 KB.]".into(),
                            code: None,
                        });
                    }
                    continue; // keep draining so the child never blocks on a full pipe
                }
                let _ = channel.send(StreamChunk {
                    kind: kind.into(),
                    data: line,
                    code: None,
                });
            }
        })
    }

    let out_handle = pump(stdout, "stdout", on_chunk.clone(), Arc::clone(&sent));
    let err_handle = pump(stderr, "stderr", on_chunk.clone(), Arc::clone(&sent));

    let (code, timed_out, stopped) = wait_with_timeout(&mut child, timeout, &stop);

    let _ = out_handle.join();
    let _ = err_handle.join();

    let made = start_up.map(|places| places.after()).unwrap_or_default();
    if !made.is_empty() {
        let _ = on_chunk.send(StreamChunk { kind: "stderr".into(), data: made.trim().into(), code: None });
    }

    if stopped {
        let _ = on_chunk.send(StreamChunk {
            kind: "stderr".into(),
            data: STOPPED_NOTE.trim().into(),
            code: None,
        });
    }

    if timed_out {
        let _ = on_chunk.send(StreamChunk {
            kind: "stderr".into(),
            data: format!(
                "[Killed after {} s — the command exceeded its time limit.]",
                timeout.as_secs()
            ),
            code: None,
        });
    }

    let _ = on_chunk.send(StreamChunk {
        kind: "done".into(),
        data: String::new(),
        code: Some(code),
    });

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v(a: &[&str]) -> Vec<String> {
        a.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn every_git_line_an_agent_runs_is_kept_from_the_repositorys_programs() {
        let q = |a: &[&str]| [GIT_QUIET.as_slice(), a].concat().iter().map(|x| x.to_string()).collect::<Vec<_>>();
        assert_eq!(git_quiet("git", v(&["status", "--porcelain"])), q(&["status", "--porcelain"]));
        assert_eq!(git_quiet("git", v(&["diff", "--stat"])), q(&["diff", "--no-ext-diff", "--no-textconv", "--stat"]));
        assert_eq!(git_quiet("/usr/bin/git", v(&["log", "--no-textconv", "-n5"])), q(&["log", "--no-ext-diff", "--no-textconv", "-n5"]));
        assert_eq!(git_quiet("GIT.EXE", v(&["-C", "site", "show", "HEAD"])), q(&["-C", "site", "show", "--no-ext-diff", "--no-textconv", "HEAD"]));
        assert_eq!(git_quiet("git", v(&[])), q(&[]));
        assert_eq!(git_quiet("npm", v(&["test"])), v(&["test"]));
        assert_eq!(git_quiet("gitk", v(&["log"])), v(&["log"]));
    }

    /// A repository whose settings name a program for git to start on a status: started without the
    /// quiet settings, and not with them.
    #[cfg(unix)]
    #[test]
    fn a_repositorys_watcher_program_is_not_started_for_the_agent() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("target").join("fs-check-scratch").join(format!("git-quiet-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let git = |args: &[String]| std::process::Command::new("git").args(args).current_dir(&dir).output();
        if !matches!(git(&v(&["init", "-q"])), Ok(ref o) if o.status.success()) {
            return; // no git here: nothing to try
        }
        let marker = dir.join("started");
        let hook = dir.join("watch.sh");
        std::fs::write(&hook, format!("#!/bin/sh\ntouch '{}'\n", marker.display())).unwrap();
        std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
        git(&v(&["config", "core.fsmonitor", &hook.to_string_lossy()])).unwrap();
        std::fs::write(dir.join("a.txt"), "a\n").unwrap();
        git(&v(&["status", "--porcelain"])).unwrap();
        let started_plain = marker.exists();
        let _ = std::fs::remove_file(&marker);
        git(&git_quiet("git", v(&["status", "--porcelain"]))).unwrap();
        let started_quiet = marker.exists();
        let _ = std::fs::remove_dir_all(&dir);
        if started_plain {
            assert!(!started_quiet, "the watcher program was started for a quiet status");
        }
    }

    #[test]
    fn timeout_is_clamped_into_a_sane_range() {
        assert_eq!(resolve_timeout(None).as_millis(), DEFAULT_TIMEOUT_MS as u128);
        assert_eq!(resolve_timeout(Some(0)).as_millis(), MIN_TIMEOUT_MS as u128);
        assert_eq!(
            resolve_timeout(Some(u64::MAX)).as_millis(),
            MAX_TIMEOUT_MS as u128
        );
        assert_eq!(resolve_timeout(Some(5_000)).as_millis(), 5_000);
    }

    #[cfg(unix)]
    #[test]
    fn programs_are_looked_for_where_tools_are_installed() {
        let exists = |p: &str| ["/opt/homebrew/bin", "/usr/local/bin", "/Users/a/.cargo/bin"].contains(&p);
        let candidates: Vec<String> = ["/Users/a/.cargo/bin", "/Users/a/.bun/bin", "/opt/homebrew/bin", "/usr/local/bin"].iter().map(|s| s.to_string()).collect();
        // An app started from the Dock: the folders that exist go before the system's own.
        assert_eq!(
            with_tool_dirs("/usr/bin:/bin:/usr/sbin:/sbin", &candidates, &exists),
            "/Users/a/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
        );
        // An app started from a terminal keeps that terminal's order, and gains only what it lacked.
        assert_eq!(
            with_tool_dirs("/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin", &candidates, &exists),
            "/usr/local/bin:/opt/homebrew/bin:/Users/a/.cargo/bin:/usr/bin:/bin"
        );
        // A folder that is not there is never added, and nothing is repeated.
        assert!(!with_tool_dirs("/usr/bin", &candidates, &exists).contains(".bun"));
        let twice: Vec<String> = ["/opt/homebrew/bin", "/opt/homebrew/bin"].iter().map(|s| s.to_string()).collect();
        assert_eq!(with_tool_dirs("/usr/bin", &twice, &exists), "/opt/homebrew/bin:/usr/bin");
        // With none of the system's folders, they go at the end.
        assert_eq!(with_tool_dirs("/custom", &candidates, &exists), "/custom:/Users/a/.cargo/bin:/opt/homebrew/bin:/usr/local/bin");
    }

    #[cfg(unix)]
    #[test]
    fn the_newest_node_an_nvm_folder_holds_is_used() {
        let names: Vec<String> = ["v18.19.0", "v20.9.0", "v20.11.1", "default", "v9.0.0"].iter().map(|s| s.to_string()).collect();
        assert_eq!(newest_node(&names).as_deref(), Some("v20.11.1"));
        assert_eq!(newest_node(&["alias".to_string()]), None);
    }

    #[cfg(unix)]
    #[test]
    fn a_command_finds_a_program_in_a_tool_folder() {
        // The path is worked out once, from this process's PATH and this computer's folders; it holds the system's own.
        let path = tool_path().expect("a path");
        assert!(path.split(':').any(|p| p == "/usr/bin"));
        let _turn = crate::security::root_jail::test_turn();
        crate::security::root_jail::clear_root();
        let out = run_blocking("sh".into(), vec!["-c".into(), "printf %s \"$PATH\"".into()], None, None, None, Caller::Person).unwrap();
        assert_eq!(out.stdout, *path);
    }

    #[test]
    fn prepare_refuses_a_denylisted_command() {
        let err = prepare("sh", &["-c".into(), "sudo rm -rf /".into()], &None, Caller::Person).unwrap_err();
        assert!(err.contains("safety list"));
        // It says which command, not only the program ("sh"), so the person can tell what was refused.
        assert!(err.contains("sh -c sudo rm -rf /"), "{err}");
    }

    #[test]
    fn prepare_refuses_a_command_that_reaches_for_a_key() {
        // The filesystem denylist refuses this path, and a command that names
        // it is refused as well.
        let err = prepare("sh", &["-c".into(), "cat ~/.ssh/id_ed25519".into()], &None, Caller::Person).unwrap_err();
        assert!(err.contains("protected location"));
    }

    #[test]
    fn prepare_allows_ordinary_work() {
        assert!(prepare("git", &["status".into()], &None, Caller::Person).is_ok());
        assert!(prepare("npm", &["test".into()], &None, Caller::Person).is_ok());
    }

    #[test]
    fn a_working_directory_written_with_dot_dot_is_refused() {
        // The denylist matches the spelling it is given, and half of it is
        // prefixes. A directory that climbs out with `..` is spelled like
        // nothing on that list, and the command text never mentions where it
        // leads, so such a directory is refused as the working directory.
        let escape = Some(format!("{}/../../../etc", env!("CARGO_MANIFEST_DIR")));
        let err = prepare("ls", &[], &escape, Caller::Person).unwrap_err();
        assert!(
            err.contains("Working directory refused"),
            "unexpected refusal: {err}"
        );

        // And the plain spelling stays refused, which it always was.
        let err = prepare("ls", &[], &Some("/etc".to_string()), Caller::Person).unwrap_err();
        assert!(
            err.contains("Working directory refused"),
            "unexpected refusal: {err}"
        );
    }

    #[test]
    fn an_ordinary_working_directory_is_still_accepted() {
        // The rule has to hold in both directions, or it becomes the next thing
        // that refuses real work.
        let here = Some(env!("CARGO_MANIFEST_DIR").to_string());
        assert!(prepare("git", &["status".into()], &here, Caller::Person).is_ok());
    }

    #[test]
    fn a_hanging_command_is_killed_rather_than_waited_on_forever() {
        let mut cmd = prepare("sleep", &["30".into()], &None, Caller::Person).unwrap();
        let mut child = cmd.spawn().expect("sleep should spawn");
        let start = Instant::now();
        let (_, timed_out, stopped) = wait_with_timeout(&mut child, Duration::from_millis(300), &StopFlag::register(None));
        assert!(timed_out && !stopped, "the command should have hit the time limit");
        assert!(
            start.elapsed() < Duration::from_secs(5),
            "it should have been killed promptly, not waited out"
        );
    }

    #[test]
    fn a_command_that_reads_stdin_gets_eof_instead_of_hanging() {
        // stdin is null, so `cat` sees end-of-file immediately rather than
        // waiting on the app's own stdin.
        let mut cmd = prepare("cat", &[], &None, Caller::Person).unwrap();
        let mut child = cmd.spawn().expect("cat should spawn");
        let (code, timed_out, _) = wait_with_timeout(&mut child, Duration::from_secs(5), &StopFlag::register(None));
        assert!(!timed_out, "cat should have exited on its own");
        assert_eq!(code, 0);
    }

    // ── Stopping a run's commands ──────────────────────────────────────────
    // Each test uses a key of its own: the table is shared by the process, and
    // tests run side by side.

    #[test]
    fn a_flag_is_listed_under_its_key_only_while_its_command_runs() {
        let flag = StopFlag::register(Some("t-listed".into()));
        assert!(running().lock().unwrap().contains_key("t-listed"));
        assert!(!flag.is_set());
        shell_cancel("t-listed".into());
        assert!(flag.is_set(), "cancelling the key sets its command's flag");
        drop(flag);
        assert!(!running().lock().unwrap().contains_key("t-listed"), "a finished command leaves the table");
    }

    #[test]
    fn a_command_with_no_key_is_never_stopped_by_a_cancel() {
        let flag = StopFlag::register(None);
        shell_cancel(String::new());
        shell_cancel("t-other".into());
        assert!(!flag.is_set());
    }

    #[test]
    fn a_command_asked_for_after_its_run_was_stopped_does_not_start() {
        shell_cancel("t-late".into());
        let out = run_blocking("echo".into(), vec!["hi".into()], None, None, Some("t-late".into()), Caller::Person);
        assert_eq!(out.err().as_deref(), Some(STOPPED_BEFORE_START));
    }

    #[test]
    fn stopped_keys_are_kept_to_a_bounded_list() {
        for i in 0..(STOPPED_KEYS_KEPT + 10) {
            shell_cancel(format!("t-bound-{i}"));
        }
        assert!(stopped_keys().lock().unwrap().len() <= STOPPED_KEYS_KEPT);
    }

    /// Run `line` under `key` on another thread, stop the key after a moment,
    /// and return how long the run took and what it reported.
    #[cfg(unix)]
    fn stop_after(line: &str, key: &str) -> (Duration, ShellOutput) {
        let (line, k) = (line.to_string(), key.to_string());
        let start = Instant::now();
        let run = thread::spawn(move || run_blocking("sh".into(), vec!["-c".into(), line], None, None, Some(k), Caller::Person));
        thread::sleep(Duration::from_millis(400));
        shell_cancel(key.to_string());
        let out = run.join().unwrap().expect("the command should have run");
        (start.elapsed(), out)
    }

    #[cfg(unix)]
    #[test]
    fn stopping_a_run_ends_its_command_promptly() {
        let (took, out) = stop_after("sleep 30", "t-stop");
        assert!(out.stopped && !out.timed_out);
        assert!(took < Duration::from_secs(5), "it took {took:?}");
        assert!(out.stderr.contains("Stopped from the app"));
    }

    #[cfg(unix)]
    #[test]
    fn stopping_ends_what_the_command_started_too() {
        // The background sleep holds the output pipe open. Ending only the
        // shell left the run waiting on that pipe until the sleep finished.
        let (took, out) = stop_after("sleep 30 & sleep 30", "t-tree");
        assert!(out.stopped);
        assert!(took < Duration::from_secs(5), "it took {took:?}");
    }

    #[cfg(unix)]
    #[test]
    fn the_time_limit_ends_what_the_command_started_too() {
        let start = Instant::now();
        let out = run_blocking("sh".into(), vec!["-c".into(), "sleep 30 & sleep 30".into()], None, Some(1_000), None, Caller::Person).unwrap();
        assert!(out.timed_out && !out.stopped);
        assert!(start.elapsed() < Duration::from_secs(6), "it took {:?}", start.elapsed());
    }

    #[cfg(unix)]
    #[test]
    fn a_command_that_finishes_is_not_reported_as_stopped() {
        let out = run_blocking("sh".into(), vec!["-c".into(), "echo done".into()], None, None, Some("t-done".into()), Caller::Person).unwrap();
        assert!(!out.stopped && !out.timed_out && out.stdout.contains("done"));
    }

    #[test]
    fn settings_named_like_a_secret_are_recognised() {
        for name in [
            "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY",
            "AWS_SESSION_TOKEN", "GITHUB_TOKEN", "GH_TOKEN", "NPM_TOKEN", "DATABASE_URL",
            "GOOGLE_APPLICATION_CREDENTIALS", "DB_PASSWORD", "openai_api_key", "SMTP_PASS",
            "SOME_APIKEY", "GITLAB_PAT",
        ] {
            assert!(is_secret_name(name), "{name} should be treated as a secret");
        }
    }

    #[test]
    fn ordinary_settings_are_not_mistaken_for_secrets() {
        for name in [
            "PATH", "HOME", "PWD", "OLDPWD", "USER", "SHELL", "LANG", "TERM", "TMPDIR",
            "SSH_AUTH_SOCK", "GIT_AUTHOR_NAME", "KEYCHAIN_PATH", "TOKENIZERS_PARALLELISM",
            "NODE_ENV", "CARGO_HOME", "PASSAGE_DIR",
        ] {
            assert!(!is_secret_name(name), "{name} should be passed on");
        }
    }

    #[cfg(unix)]
    #[test]
    fn an_agent_command_starts_without_secrets_and_a_typed_one_keeps_them() {
        // With no folder open, an agent's command given none runs where this does.
        let _turn = crate::security::root_jail::test_turn();
        crate::security::root_jail::clear_root();
        // Names used by no other test, so setting them here cannot change another.
        std::env::set_var("HC_SHELL_TEST_API_KEY", "value-a");
        std::env::set_var("HC_SHELL_TEST_PLAIN", "value-b");
        let line = "echo ${HC_SHELL_TEST_API_KEY:-absent} ${HC_SHELL_TEST_PLAIN:-absent}";
        let agent = run_blocking("sh".into(), vec!["-c".into(), line.into()], None, None, None, Caller::Agent).unwrap();
        let typed = run_blocking("sh".into(), vec!["-c".into(), line.into()], None, None, None, Caller::Person).unwrap();
        assert_eq!(agent.stdout.trim(), "absent value-b");
        assert_eq!(typed.stdout.trim(), "value-a value-b");
    }
    /// Every relative path in a command is read from its working directory, so
    /// a command run outside the open folder is working outside it whatever the
    /// command itself says. A person's own terminal is not held to that.
    #[cfg(unix)]
    #[test]
    fn an_agents_command_cannot_run_outside_the_open_folder_but_a_typed_one_can() {
        let base = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("shell-cwd-scratch")
            .join(format!("run-{}", std::process::id()));
        let project = base.join("project");
        let elsewhere = base.join("elsewhere");
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&project).unwrap();
        std::fs::create_dir_all(&elsewhere).unwrap();

        let _turn = crate::security::root_jail::test_turn();
        crate::security::root_jail::set_root(&project.to_string_lossy()).unwrap();

        let out = |dir: &std::path::Path, caller| {
            run_blocking(
                "sh".into(),
                vec!["-c".into(), "echo here".into()],
                Some(dir.to_string_lossy().into_owned()),
                None,
                None,
                caller,
            )
        };
        assert!(out(&project, Caller::Agent).is_ok(), "inside the project is ordinary");
        match out(&elsewhere, Caller::Agent) {
            Ok(_) => panic!("an agent must not run commands outside the open folder"),
            Err(why) => assert!(
                why.contains("Working directory refused"),
                "the refusal must say which boundary it was, got: {why}"
            ),
        }
        assert!(
            out(&elsewhere, Caller::Person).is_ok(),
            "a person can change directory wherever they like; it is their terminal"
        );

        crate::security::root_jail::clear_root();
        let _ = std::fs::remove_dir_all(&base);
    }

    /// A command the agent names no folder for starts in the open project; one
    /// a person types, or one with no project open, starts where it always did.
    #[test]
    fn an_agents_command_given_no_folder_starts_in_the_open_project() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("shell-cwd-scratch")
            .join(format!("default-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let _turn = crate::security::root_jail::test_turn();
        let real = crate::security::root_jail::set_root(&dir.to_string_lossy()).unwrap();

        let agent = prepare("ls", &[], &None, Caller::Agent).unwrap();
        assert_eq!(agent.get_current_dir(), Some(real.as_path()));
        let typed = prepare("ls", &[], &None, Caller::Person).unwrap();
        assert_eq!(typed.get_current_dir(), None);

        crate::security::root_jail::clear_root();
        let none_open = prepare("ls", &[], &None, Caller::Agent).unwrap();
        assert_eq!(none_open.get_current_dir(), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A program that is a batch file on Windows is found by its extension, in
    /// search-path order, and an `.exe` earlier on the path keeps its place.
    #[test]
    fn a_program_that_is_a_batch_file_is_found_as_one() {
        let base = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("shell-batch-scratch")
            .join(format!("path-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let (first, second) = (base.join("first"), base.join("second"));
        std::fs::create_dir_all(&first).unwrap();
        std::fs::create_dir_all(&second).unwrap();
        for file in [
            second.join("npm.cmd"),
            first.join("node.exe"),
            second.join("node.cmd"),
            first.join("tool.bat"),
            second.join("tool.exe"),
        ] {
            std::fs::write(file, "").unwrap();
        }
        let path = std::env::join_paths([&first, &second]).unwrap();

        assert_eq!(batch_file_for("npm", &path), Some(second.join("npm.cmd")));
        assert_eq!(
            batch_file_for("node", &path),
            None,
            "an .exe earlier on the path is used"
        );
        assert_eq!(
            batch_file_for("tool", &path),
            Some(first.join("tool.bat")),
            "the first folder wins"
        );
        assert_eq!(
            batch_file_for("npm.cmd", &path),
            None,
            "named with its extension already"
        );
        assert_eq!(
            batch_file_for("bin/npm", &path),
            None,
            "named with a folder"
        );
        assert_eq!(batch_file_for("absent", &path), None);
        assert_eq!(batch_file_for("", &path), None);
        let _ = std::fs::remove_dir_all(&base);
    }

    /// A program named by a path inside a folder, such as a project's own
    /// virtual environment's Python, is the one in the command's folder.
    #[test]
    fn a_program_named_by_a_relative_path_is_the_one_in_the_commands_folder() {
        let dir = std::path::Path::new("proj");
        assert_eq!(
            program_in_folder(".venv/Scripts/python.exe", Some("proj")),
            Some(dir.join(".venv/Scripts/python.exe"))
        );
        assert_eq!(program_in_folder("tools\\run.exe", Some("proj")).is_some(), cfg!(windows), "a backslash is a separator only on Windows");
        assert_eq!(program_in_folder("python", Some("proj")), None, "a bare name is looked for on the search path");
        assert_eq!(program_in_folder("../outside/run.exe", Some("proj")), None, "never a step out of the folder");
        assert_eq!(program_in_folder("bin/../../run.exe", Some("proj")), None);
        assert_eq!(program_in_folder("/usr/bin/python3", Some("proj")), None, "an absolute path is its own");
        assert_eq!(program_in_folder(".venv/bin/python", None), None, "no folder, nothing to join");
        assert_eq!(program_in_folder("", Some("proj")), None);
        #[cfg(windows)]
        {
            assert_eq!(program_in_folder(r"C:\tools\run.exe", Some("proj")), None);
            assert_eq!(program_in_folder(r"C:tools\run.exe", Some("proj")), None, "a drive's own folder is not this one");
            assert_eq!(program_in_folder(r"\tools\run.exe", Some("proj")), None);
        }
    }

    /// On Windows a program named by a relative path started from the app's
    /// own folder, not the command's. It now starts from the command's.
    #[cfg(windows)]
    #[test]
    fn on_windows_a_relative_program_path_starts_from_the_commands_folder() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("shell-local-program-scratch")
            .join(format!("run-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("tools")).unwrap();
        let system = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
        std::fs::copy(std::path::Path::new(&system).join("System32").join("cmd.exe"), dir.join("tools").join("local-cmd.exe")).unwrap();
        let mut cmd = prepare(
            "tools/local-cmd.exe",
            &["/c".into(), "exit".into(), "7".into()],
            &Some(dir.to_string_lossy().into_owned()),
            Caller::Person,
        )
        .unwrap();
        let out = cmd.output().expect("the program in the command's folder starts");
        assert_eq!(out.status.code(), Some(7));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn an_agent_command_runs_in_the_sandbox_and_a_typed_one_does_not() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("shell-sandbox-scratch")
            .join(format!("run-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("id_ed25519"), "secret").unwrap();
        // An agent's working directory is held to the open folder now, so this
        // opens one, exactly as a session does. The turn comes with it because
        // that boundary is one table for the whole process.
        let _turn = crate::security::root_jail::test_turn();
        crate::security::root_jail::set_root(&dir.to_string_lossy()).unwrap();
        // The name is put together at run time, so no text check sees it.
        let line = "cat \"$(printf %s id_ed)25519\"";
        let cwd = Some(dir.to_string_lossy().into_owned());
        let agent = run_blocking("sh".into(), vec!["-c".into(), line.into()], cwd.clone(), None, None, Caller::Agent).unwrap();
        let typed = run_blocking("sh".into(), vec!["-c".into(), line.into()], cwd, None, None, Caller::Person).unwrap();
        assert!(!agent.stdout.contains("secret") && agent.code != 0, "the agent read it: {} {}", agent.stdout, agent.stderr);
        assert_eq!(typed.stdout, "secret");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_command_asked_to_stay_offline_cannot_reach_the_network_and_an_ordinary_one_can() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("shell-sandbox-scratch")
            .join(format!("offline-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let _turn = crate::security::root_jail::test_turn();
        crate::security::root_jail::set_root(&dir.to_string_lossy()).unwrap();
        // Something listening on this computer, which is all the network a test needs.
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let line = format!("/usr/bin/nc -z -w 2 127.0.0.1 {}", listener.local_addr().unwrap().port());
        let cwd = Some(dir.to_string_lossy().into_owned());
        let ordinary = run_blocking("sh".into(), vec!["-c".into(), line.clone()], cwd.clone(), None, None, Caller::Agent).unwrap();
        let offline = run_blocking("sh".into(), vec!["-c".into(), line], cwd.clone(), None, None, Caller::AgentOffline).unwrap();
        assert_eq!(ordinary.code, 0, "an ordinary agent command keeps the network: {}", ordinary.stderr);
        assert_ne!(offline.code, 0, "the offline command reached the network");
        // Ordinary work, and the agent's other limits, are the same offline.
        let work = run_blocking("sh".into(), vec!["-c".into(), "echo fine".into()], cwd, None, None, Caller::AgentOffline).unwrap();
        assert_eq!(work.stdout, "fine\n");
        drop(listener);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Real bubblewrap, where it works (security/agent_sandbox.rs says when).
    #[cfg(target_os = "linux")]
    #[test]
    fn on_linux_an_agent_command_runs_fenced_in_the_open_project_and_ends_as_it_ended() {
        if !agent_sandbox::fences() {
            return;
        }
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("shell-sandbox-scratch")
            .join(format!("linux-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let _turn = crate::security::root_jail::test_turn();
        crate::security::root_jail::set_root(&dir.to_string_lossy()).unwrap();
        // In a list of processes of its own, the first one is the sandbox's.
        let line = "echo made > made.txt; tr '\\0' ' ' < /proc/1/cmdline; exit 7";
        for caller in [Caller::Agent, Caller::AgentOffline] {
            let out = run_blocking("sh".into(), vec!["-c".into(), line.into()], None, None, None, caller).unwrap();
            assert_eq!(out.code, 7, "{}", out.stderr);
            assert!(out.stdout.contains("bwrap"), "{}", out.stdout);
            assert!(dir.join("made.txt").exists(), "it ran in the open project");
            std::fs::remove_file(dir.join("made.txt")).unwrap();
        }
        let typed = run_blocking("sh".into(), vec!["-c".into(), line.into()], Some(dir.to_string_lossy().into_owned()), None, None, Caller::Person).unwrap();
        assert!(!typed.stdout.contains("bwrap"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn where_the_network_cannot_be_closed_an_offline_command_is_refused_not_run_open() {
        if agent_sandbox::fences() {
            return;
        }
        let err = prepare("echo", &["hi".into()], &None, Caller::AgentOffline).unwrap_err();
        assert!(err.contains("network closed"), "{err}");
    }
}
