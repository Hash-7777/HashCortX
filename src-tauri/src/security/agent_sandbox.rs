// ==============================================================
// The system sandbox around the agent's shell commands
//
// denylist.rs judges a command by its text, and a command can spell a path in
// ways no text match foresees. On macOS every command the agent runs is
// started inside the system sandbox (sandbox-exec) with the profile below. The
// kernel applies it to the command and to everything the command starts, to
// the path as it resolves, however the command wrote it:
//   · the credential and private-data locations denylist.rs names cannot be
//     read or written — keys, cloud and tool credentials, keychains, browser,
//     mail and message data, the shell's start-up files, and HashCortX's own
//     data, where the API keys are;
//   · the places that start a program by themselves cannot be written.
// Everything else a command could do before, it can still do, except start a
// program that runs with administrator rights (ps, top): macOS starts none
// inside a sandbox. Commands a person types in the terminal are not put in it.
//
// Without the sandbox tool an agent's command is refused, not run with less.
//
// ON LINUX the same places are closed with bubblewrap (bwrap), where it is
// installed and the system lets it work, which is tried once. The command sees
// the disk as it is, with an empty read-only folder in place of each private
// one, nothing readable in place of each private file, and the start-up places
// read-only. It sees no process but its own, and none outlives it. What it
// cannot close beforehand is a start-up file that does not exist yet: those are
// looked at again when the command has ended, and one it made is moved aside
// (`StartUp`). Nor does it know a private key by its name alone, as macOS does.
// Without a working bubblewrap a command runs as before, under the denylist
// alone, and its question says so (platform/tauri/guard.js).
//
// ON WINDOWS the same places are closed with a restricted copy of the account's
// own access (windows_fence.rs says how). It is tried once, on two files made
// for it, as the first command or the page asks. The network stays open there,
// so a command that must have it closed is refused. A start-up file that does
// not exist yet is looked for again afterwards, as on Linux.
// ==============================================================

// The macOS profile, the Linux arguments and the list of Windows' places are
// built and tested everywhere, and each is used only on its own system.
#![allow(dead_code)]

use std::path::{Path, PathBuf};
use std::process::Command;

/// macOS's sandbox tool.
#[cfg(target_os = "macos")]
pub const TOOL: &str = "/usr/bin/sandbox-exec";

/// Folders in the home directory that are neither read nor written.
const PRIVATE_DIRS: &[&str] = &[
    ".ssh",
    ".aws",
    ".gnupg",
    ".azure",
    ".config/gh",
    ".config/gcloud",
    ".config/op",
    ".password-store",
    ".hashcortx",
    "Library/Keychains",
    "Library/Cookies",
    "Library/Safari",
    "Library/Mail",
    "Library/Messages",
    "Library/Application Support/Google/Chrome",
    "Library/Application Support/BraveSoftware",
    "Library/Application Support/Firefox",
    "Library/Application Support/Microsoft Edge",
    "Library/Application Support/com.hashcortx.app",
    "Library/WebKit/com.hashcortx.app",
    "Library/Caches/com.hashcortx.app",
];

/// The same, where Linux keeps them.
const LINUX_PRIVATE_DIRS: &[&str] = &[
    ".mozilla",
    ".thunderbird",
    "snap/firefox",
    ".config/google-chrome",
    ".config/chromium",
    ".config/BraveSoftware",
    ".config/microsoft-edge",
    ".local/share/keyrings",
    ".local/share/com.hashcortx.app",
    ".config/com.hashcortx.app",
    ".cache/com.hashcortx.app",
];

/// Files in the home directory that are neither read nor written: credentials.
const PRIVATE_FILES: &[&str] = &[
    ".netrc",
    ".npmrc",
    ".pypirc",
    ".kube/config",
    ".docker/config.json",
    ".git-credentials",
    ".config/git/credentials",
    ".pgpass",
    ".cargo/credentials",
    ".cargo/credentials.toml",
    ".vault-token",
    ".terraform.d/credentials.tfrc.json",
    ".gem/credentials",
];

/// The shell's start-up files, where people export their keys, and which
/// run by themselves: neither read nor written.
const SHELL_FILES: &[&str] = &[
    ".zshrc",
    ".zshenv",
    ".zprofile",
    ".zlogin",
    ".bashrc",
    ".bash_profile",
    ".bash_login",
    ".profile",
];

/// Places in the home directory where a file starts a program by itself, and
/// where one guides every later run (commands/skills.rs): read, never written.
const START_UP_DIRS: &[&str] = &["Library/LaunchAgents", "Library/StartupItems", ".config/autostart", ".agents"];
const START_UP_FILES: &[&str] = &[".config/fish/config.fish"];
const LINUX_START_UP: &[&str] = &[
    ".config/autostart",
    ".config/systemd/user",
    ".config/environment.d",
    ".config/fish/config.fish",
    ".config/fish/conf.d",
    ".local/share/systemd/user",
    ".xprofile",
    ".xsessionrc",
    ".xinitrc",
    ".agents",
];

/// The same, where Windows keeps them: in the account's local application data,
const WINDOWS_LOCAL_PRIVATE: &[&str] = &[
    "Google/Chrome/User Data",
    "Chromium/User Data",
    "BraveSoftware/Brave-Browser/User Data",
    "Microsoft/Edge/User Data",
    "Mozilla/Firefox",
    "Thunderbird",
    "Microsoft/Credentials",
    "Microsoft/Vault",
    "com.hashcortx.app",
];
/// and in the part that follows the account from one computer to another.
const WINDOWS_ROAMING_PRIVATE: &[&str] = &[
    "Mozilla/Firefox",
    "Thunderbird",
    "GitHub CLI",
    "gcloud",
    "gnupg",
    "Microsoft/Credentials",
    "Microsoft/Crypto",
    "Microsoft/Protect",
    "Microsoft/Vault",
    "com.hashcortx.app",
];
/// What starts by itself there: at sign-in, and as a PowerShell opens.
const WINDOWS_STARTUP: &str = "Microsoft/Windows/Start Menu/Programs/Startup";
const WINDOWS_PROFILES: &[&str] = &["PowerShell", "WindowsPowerShell"];
/// The same, in the account's part of the registry.
#[cfg(windows)]
const WINDOWS_START_UP_KEYS: &[&str] = &[
    r"Software\Microsoft\Windows\CurrentVersion\Run",
    r"Software\Microsoft\Windows\CurrentVersion\RunOnce",
    r"Software\Microsoft\Command Processor",
    "Environment",
];

/// How the names begin of the connections Docker, Podman and containerd listen
/// on there: whoever may use one can have a program started with every file in it.
#[cfg(windows)]
const WINDOWS_PIPES: &[&str] = &["docker", "podman", "containerd"];

/// The same, for the whole machine, and the system keychains.
const SYSTEM_START_UP_DIRS: &[&str] = &["/Library/LaunchAgents", "/Library/LaunchDaemons", "/Library/StartupItems", "/private/var/at"];
const SYSTEM_PRIVATE_DIRS: &[&str] = &["/Library/Keychains"];

/// A path as a sandbox profile string.
fn quoted(path: &str) -> String {
    format!("\"{}\"", path.replace('\\', "\\\\").replace('"', "\\\""))
}

/// The sandbox profile for an agent's command, for the account whose home
/// directory is `home`.
pub fn profile(home: &Path) -> String {
    profile_with(home, false)
}

/// The same, and every network operation refused, loopback included: for a
/// command that runs the project's own code without a person having been
/// asked, so that code cannot send anything anywhere.
pub fn profile_offline(home: &Path) -> String {
    profile_with(home, true)
}

/// A terminal kept open by tmux runs what it is sent, outside the sandbox, so
/// its sockets are not connected to. Only that: a folder of the project's with
/// such a name is still read and written.
const SESSIONS: &str = "(deny network-outbound (regex #\"/tmux-[0-9]+/\"))\n";

fn profile_with(home: &Path, offline: bool) -> String {
    let home = home.to_string_lossy();
    let home = home.trim_end_matches('/');
    let under = |rel: &str| format!("{home}/{rel}");
    let mut private: Vec<String> = Vec::new();
    for d in PRIVATE_DIRS {
        private.push(format!("(subpath {})", quoted(&under(d))));
    }
    for f in PRIVATE_FILES.iter().chain(SHELL_FILES) {
        private.push(format!("(literal {})", quoted(&under(f))));
    }
    for d in SYSTEM_PRIVATE_DIRS {
        private.push(format!("(subpath {})", quoted(d)));
    }
    // A private key is refused by its name wherever it is kept.
    private.push("(regex #\"/id_(rsa|dsa|ecdsa|ed25519)[^/]*$\")".to_string());

    let mut start_up: Vec<String> = Vec::new();
    for d in START_UP_DIRS {
        start_up.push(format!("(subpath {})", quoted(&under(d))));
    }
    for f in START_UP_FILES {
        start_up.push(format!("(literal {})", quoted(&under(f))));
    }
    for d in SYSTEM_START_UP_DIRS {
        start_up.push(format!("(subpath {})", quoted(d)));
    }

    format!(
        "(version 1)\n(allow default)\n(deny file-read* file-write*\n  {})\n(deny file-write*\n  {})\n{SESSIONS}{}",
        private.join("\n  "),
        start_up.join("\n  "),
        if offline { "(deny network*)\n" } else { "" }
    )
}

/// The refusal when the sandbox cannot be used.
pub const UNAVAILABLE: &str = "Agent commands run inside macOS's sandbox, and this Mac does not have its \
sandbox tool, so the command was refused. Commands you type in the terminal still run.";

/// A `Command` that runs `program` inside the sandbox — or a refusal.
#[cfg(target_os = "macos")]
pub fn command(program: &str) -> Result<Command, String> {
    command_with(Path::new(TOOL), program, dirs::home_dir().as_deref())
}

/// As `command`, with the network closed (`profile_offline`).
#[cfg(target_os = "macos")]
pub fn command_offline(program: &str) -> Result<Command, String> {
    command_in(Path::new(TOOL), program, dirs::home_dir().as_deref(), true)
}

#[cfg(target_os = "macos")]
fn command_with(tool: &Path, program: &str, home: Option<&Path>) -> Result<Command, String> {
    command_in(tool, program, home, false)
}

#[cfg(target_os = "macos")]
fn command_in(tool: &Path, program: &str, home: Option<&Path>, offline: bool) -> Result<Command, String> {
    let home = home.filter(|h| h.is_absolute()).ok_or_else(|| UNAVAILABLE.to_string())?;
    if !tool.is_file() {
        return Err(UNAVAILABLE.to_string());
    }
    let mut cmd = Command::new(tool);
    cmd.arg("-p").arg(if offline { profile_offline(home) } else { profile(home) }).arg(program);
    Ok(cmd)
}

/// Whether an agent's command is fenced in here, and can have its network closed.
#[cfg(target_os = "macos")]
pub fn fences() -> bool {
    Path::new(TOOL).is_file()
}

// ── Linux ─────────────────────────────────────────────────────────────────

/// What every bubblewrap run here starts with: the disk as it is, a list of
/// processes of its own, and an end when the app ends it.
const BWRAP_BASE: &[&str] = &[
    "--bind", "/", "/", "--dev-bind", "/dev", "/dev", "--unshare-pid", "--proc", "/proc", "--die-with-parent", "--new-session",
];

/// The bubblewrap arguments for an agent's command, before the program, for the
/// account whose home directory is `home`. `also` are private folders kept
/// somewhere else, `run` where services put the sockets they listen on.
///
/// Each place is closed where it really is: one that is a link is closed at
/// what it leads to, since that is what a command following it would reach.
fn bwrap_args(home: &Path, also: &[PathBuf], run: &Path, offline: bool) -> Vec<String> {
    let mut args: Vec<String> = BWRAP_BASE.iter().map(|a| a.to_string()).collect();
    let text = |p: &Path| p.to_string_lossy().into_owned();
    let mut closed: Vec<PathBuf> = Vec::new();
    let mut once = |p: PathBuf| -> Option<PathBuf> {
        let real = p.canonicalize().ok()?;
        (!closed.contains(&real)).then(|| {
            closed.push(real.clone());
            real
        })
    };
    // A folder that is a mount of its own cannot be moved aside, and the closed
    // places in it with it. These come first: a later mount goes on top.
    for parent in [".config", ".config/fish", ".config/systemd", ".local", ".local/share", ".local/share/systemd"] {
        if let Ok(real) = home.join(parent).canonicalize() {
            args.extend(["--bind".into(), text(&real), text(&real)]);
        }
    }
    for place in LINUX_START_UP {
        if let Some(real) = once(home.join(place)) {
            args.extend(["--ro-bind".into(), text(&real), text(&real)]);
        }
    }
    let folders = PRIVATE_DIRS.iter().chain(LINUX_PRIVATE_DIRS).map(|d| home.join(d));
    for place in folders.chain(also.iter().cloned()) {
        if let Some(real) = once(place).filter(|r| r.is_dir()) {
            args.extend(["--tmpfs".into(), text(&real), "--remount-ro".into(), text(&real)]);
        }
    }
    let files = PRIVATE_FILES.iter().chain(SHELL_FILES).map(|f| home.join(f));
    // Services that start a program for whoever asks would start it outside.
    let mut services: Vec<PathBuf> = ["docker.sock", "podman/podman.sock", "containerd/containerd.sock"].iter().map(|s| run.join(s)).collect();
    for user in std::fs::read_dir(run.join("user")).into_iter().flatten().flatten() {
        services.extend(["bus", "docker.sock", "podman/podman.sock", "systemd/private"].iter().map(|s| user.path().join(s)));
    }
    for place in files.chain(services) {
        if let Some(real) = once(place) {
            args.extend(["--ro-bind".into(), "/dev/null".into(), text(&real)]);
        }
    }
    if offline {
        args.push("--unshare-net".into());
    }
    args
}

/// Where terminals kept open by tmux and screen listen. They run what they are
/// sent, outside the sandbox, so a command sees these folders empty.
fn sessions(tmp: &Path, run: &Path) -> Vec<PathBuf> {
    let mut found = vec![run.join("screen")];
    for entry in std::fs::read_dir(tmp).into_iter().flatten().flatten() {
        if entry.file_name().to_string_lossy().starts_with("tmux-") {
            found.push(entry.path());
        }
    }
    found
}

/// The start-up places as they were before a command, to compare with after it.
pub struct StartUp(Vec<(PathBuf, Option<PathBuf>)>);

impl StartUp {
    /// The places a mount cannot hold: one that is not there, and one that is a
    /// link, which can be taken away and written again as a file.
    fn before(places: impl IntoIterator<Item = PathBuf>) -> StartUp {
        StartUp(
            places
                .into_iter()
                .filter_map(|p| match (std::fs::read_link(&p).ok(), p.exists()) {
                    (None, true) => None,
                    (link, _) => Some((p, link)),
                })
                .collect(),
        )
    }

    /// Move aside each one made since, put back a link that was taken away, and
    /// say so in words for the command's result, or '' when there was none.
    pub fn after(&self) -> String {
        let mut said = Vec::new();
        for (place, link) in &self.0 {
            let now = std::fs::read_link(place).ok();
            if place.symlink_metadata().is_err() || (link.is_some() && now == *link) {
                continue;
            }
            let name = place.file_name().unwrap_or_default().to_string_lossy().into_owned();
            let aside = (0..1000).map(|n| place.with_file_name(format!("closed-by-hashcortx-{n}-{name}"))).find(|p| p.symlink_metadata().is_err());
            match aside.filter(|to| std::fs::rename(place, to).is_ok()) {
                Some(to) => said.push(format!("{} was moved aside to {}", place.display(), to.file_name().unwrap_or_default().to_string_lossy())),
                None => said.push(format!("{} is still there and should be deleted", place.display())),
            }
            #[cfg(unix)]
            if let Some(was) = link {
                let _ = std::os::unix::fs::symlink(was, place);
            }
        }
        if said.is_empty() {
            return String::new();
        }
        format!("\n\n[The command wrote where agent commands may not, in a place that starts programs or guides agents by itself: {}.]", said.join("; "))
    }
}

/// The start-up places of a home folder on Linux.
fn linux_start_up(home: &Path) -> Vec<PathBuf> {
    LINUX_START_UP.iter().chain(SHELL_FILES).map(|p| home.join(p)).collect()
}

/// What to look at again once an agent's command has ended.
#[cfg(target_os = "linux")]
pub fn start_up() -> StartUp {
    match (fences(), dirs::home_dir()) {
        (true, Some(home)) => StartUp::before(linux_start_up(&home)),
        _ => StartUp(Vec::new()),
    }
}
#[cfg(windows)]
pub fn start_up() -> StartUp {
    match (fences(), account_folders()) {
        (true, Some(a)) => StartUp::before(a.start_up().into_iter().chain(SHELL_FILES.iter().map(|f| a.home.join(f)))),
        _ => StartUp(Vec::new()),
    }
}
#[cfg(not(any(target_os = "linux", windows)))]
pub fn start_up() -> StartUp {
    StartUp(Vec::new())
}

/// bubblewrap, when it is installed and works: some systems forbid the
/// namespaces it needs. It is tried once, with everything a run here uses.
#[cfg(target_os = "linux")]
fn bwrap() -> Option<&'static Path> {
    use std::process::Stdio;
    static WORKS: std::sync::OnceLock<Option<PathBuf>> = std::sync::OnceLock::new();
    WORKS
        .get_or_init(|| {
            let tool = ["/usr/bin/bwrap", "/usr/local/bin/bwrap", "/bin/bwrap"].iter().map(PathBuf::from).find(|p| p.is_file())?;
            let mut trial = Command::new(&tool);
            trial.args(BWRAP_BASE).args(["--tmpfs", "/tmp", "--remount-ro", "/tmp", "--unshare-net", "true"]);
            trial.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
            trial.status().is_ok_and(|s| s.success()).then_some(tool)
        })
        .as_deref()
}

/// Whether an agent's command is fenced in here, and can have its network closed.
#[cfg(target_os = "linux")]
pub fn fences() -> bool {
    bwrap().is_some() && dirs::home_dir().is_some_and(|h| h.is_absolute())
}

#[cfg(target_os = "linux")]
fn linux_command(program: &str, home: &Path, offline: bool) -> Option<Command> {
    let mut cmd = Command::new(bwrap()?);
    // The app's own data, wherever this account keeps such folders.
    let mut also: Vec<PathBuf> = [dirs::data_dir(), dirs::data_local_dir(), dirs::config_dir(), dirs::cache_dir()].into_iter().flatten().map(|d| d.join("com.hashcortx.app")).collect();
    also.extend(sessions(Path::new("/tmp"), Path::new("/run")));
    cmd.args(bwrap_args(home, &also, Path::new("/run"), offline)).arg(program);
    Some(cmd)
}

/// A `Command` that runs `program` inside bubblewrap where it works, and as it is where not.
#[cfg(target_os = "linux")]
pub fn command(program: &str) -> Result<Command, String> {
    let fenced = dirs::home_dir().filter(|h| h.is_absolute()).and_then(|h| linux_command(program, &h, false));
    Ok(fenced.unwrap_or_else(|| Command::new(program)))
}

/// As `command`, with the network closed; refused where nothing can close it.
#[cfg(target_os = "linux")]
pub fn command_offline(program: &str) -> Result<Command, String> {
    dirs::home_dir().filter(|h| h.is_absolute()).and_then(|h| linux_command(program, &h, true)).ok_or_else(|| CANNOT_CLOSE.to_string())
}

// ── Windows ───────────────────────────────────────────────────────────────

/// Where Windows keeps an account's own folders. Asked of Windows, not put
/// together from the home folder: they can be moved, Documents often is.
struct AccountFolders {
    home: PathBuf,
    local: PathBuf,
    roaming: PathBuf,
    documents: Option<PathBuf>,
}

#[cfg(windows)]
fn account_folders() -> Option<AccountFolders> {
    let home = dirs::home_dir().filter(|h| h.is_absolute())?;
    Some(AccountFolders { home, local: dirs::data_local_dir()?, roaming: dirs::data_dir()?, documents: dirs::document_dir() })
}

impl AccountFolders {
    /// What is neither read nor written.
    fn private(&self) -> Vec<PathBuf> {
        let mine = PRIVATE_DIRS.iter().filter(|d| !d.starts_with("Library/")).chain(PRIVATE_FILES).chain(SHELL_FILES);
        let mut places: Vec<PathBuf> = mine.map(|p| self.home.join(p)).collect();
        places.extend(WINDOWS_LOCAL_PRIVATE.iter().map(|p| self.local.join(p)));
        places.extend(WINDOWS_ROAMING_PRIVATE.iter().map(|p| self.roaming.join(p)));
        places
    }

    /// What is read and never written: the app itself among it, where its
    /// installer puts it, since it opens at a double-click.
    fn start_up(&self) -> Vec<PathBuf> {
        let mut places = vec![self.home.join(".agents"), self.roaming.join(WINDOWS_STARTUP), self.local.join("HashCortx")];
        places.extend(self.documents.iter().flat_map(|d| WINDOWS_PROFILES.iter().map(|p| d.join(p))));
        places
    }
}

/// What this program does when it was started to run an agent's command, or to
/// make the sandbox ready: what to end with. None when it was started as the app.
#[cfg(windows)]
pub fn command_mode() -> Option<i32> {
    super::windows_fence::mode(|| match account_folders() {
        Some(a) => super::windows_fence::Places { private: a.private(), start_up: a.start_up(), start_up_keys: WINDOWS_START_UP_KEYS.to_vec(), pipes: WINDOWS_PIPES.to_vec() },
        None => Default::default(),
    })
}

/// The app, when the sandbox works here: it is what makes it. Tried once, which
/// also closes the places, for as long as that takes with a browser's folder.
#[cfg(windows)]
fn windows_fence() -> Option<&'static Path> {
    use std::os::windows::process::CommandExt;
    use std::process::Stdio;
    static WORKS: std::sync::OnceLock<Option<PathBuf>> = std::sync::OnceLock::new();
    WORKS
        .get_or_init(|| {
            account_folders()?;
            let app = std::env::current_exe().ok()?;
            let mut trial = Command::new(&app);
            trial.arg(super::windows_fence::PREPARE).creation_flags(crate::commands::shell::CREATE_NO_WINDOW);
            trial.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
            trial.status().is_ok_and(|s| s.success()).then_some(app)
        })
        .as_deref()
}

/// Whether an agent's command is fenced in here.
#[cfg(windows)]
pub fn fences() -> bool {
    windows_fence().is_some()
}

/// A `Command` that runs `program` in the sandbox where it works, and as it is where not.
#[cfg(windows)]
pub fn command(program: &str) -> Result<Command, String> {
    Ok(windows_fence().map_or_else(|| Command::new(program), |app| super::windows_fence::command(app, program)))
}

// ── The rest ──────────────────────────────────────────────────────────────

/// Whether a command can have its network closed here: only in a sandbox, and not in Windows' own.
pub fn closes_network() -> bool {
    !cfg!(windows) && fences()
}

/// The refusal where nothing closes the network: refused, not run with it.
#[cfg(not(target_os = "macos"))]
const CANNOT_CLOSE: &str = "This system has no way to run a command with the network closed, so it was not run. Ask for it in Manual or Accept edits mode.";

/// There is no sandbox to start the command in.
#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
pub fn command(program: &str) -> Result<Command, String> {
    Ok(Command::new(program))
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
pub fn command_offline(_program: &str) -> Result<Command, String> {
    Err(CANNOT_CLOSE.to_string())
}

/// Whether an agent's command is fenced in here.
#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
pub fn fences() -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_path_cannot_break_out_of_its_string_in_the_profile() {
        let p = profile(Path::new("/Users/a\"b\\c"));
        assert!(p.contains("(subpath \"/Users/a\\\"b\\\\c/.ssh\")"));
        assert!(!p.contains("/Users/a\"b"));
    }

    #[test]
    fn the_offline_profile_is_the_same_with_the_network_closed() {
        let home = Path::new("/Users/someone");
        let plain = profile(home);
        let offline = profile_offline(home);
        assert!(plain.contains(SESSIONS), "a terminal kept open is not connected to");
        assert!(!plain.replace(SESSIONS, "").contains("network"), "an ordinary command keeps its network");
        assert!(offline.starts_with(&plain), "everything the ordinary profile refuses is still refused");
        assert!(offline.ends_with("(deny network*)\n"));
    }

    #[test]
    fn the_profile_covers_what_the_denylist_protects() {
        let p = profile(Path::new("/Users/someone"));
        for part in ["/.ssh\"", "/.aws\"", "/Library/Keychains\"", "/.zshrc\"", "com.hashcortx.app\"", "/.hashcortx\"", "/Library/LaunchAgents\"", "/Library/LaunchDaemons\""] {
            assert!(p.contains(part), "the profile should name {part}");
        }
        assert!(p.starts_with("(version 1)\n(allow default)\n"));
    }

    #[test]
    fn windows_places_are_where_windows_says_the_account_keeps_them() {
        let a = AccountFolders { home: "/u/me".into(), local: "/u/me/local".into(), roaming: "/u/me/roaming".into(), documents: Some("/elsewhere/docs".into()) };
        let private = a.private();
        for part in ["/u/me/.ssh", "/u/me/.hashcortx", "/u/me/.npmrc", "/u/me/.bashrc", "/u/me/local/Google/Chrome/User Data", "/u/me/local/com.hashcortx.app", "/u/me/roaming/Microsoft/Protect", "/u/me/roaming/com.hashcortx.app"] {
            assert!(private.contains(&PathBuf::from(part)), "{part} should be private");
        }
        assert!(!private.iter().any(|p| p.to_string_lossy().contains("Library")), "macOS' own places are not Windows'");
        let start_up = a.start_up();
        for part in ["/u/me/.agents", "/u/me/local/HashCortx", "/elsewhere/docs/PowerShell", "/u/me/roaming/Microsoft/Windows/Start Menu/Programs/Startup"] {
            assert!(start_up.contains(&PathBuf::from(part)), "{part} should not be written");
        }
        assert!(!start_up.iter().any(|p| private.contains(p)));
    }
}

/// The Linux arguments and the look afterwards, on any Unix: neither needs bubblewrap.
#[cfg(all(test, unix))]
mod linux_argument_tests {
    use super::*;
    use std::fs;

    fn scratch(name: &str) -> PathBuf {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("target").join("agent-sandbox-scratch").join(format!("args-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir.canonicalize().unwrap()
    }
    fn has(args: &[String], run: &[&str]) -> bool {
        args.windows(run.len()).any(|w| w.iter().zip(run).all(|(a, b)| a == b))
    }

    #[test]
    fn each_place_there_is_closed_and_none_is_made() {
        let home = scratch("closed");
        fs::create_dir_all(home.join(".ssh")).unwrap();
        fs::create_dir_all(home.join(".config/autostart")).unwrap();
        fs::write(home.join(".bashrc"), "x").unwrap();
        fs::create_dir_all(home.join("elsewhere/com.hashcortx.app")).unwrap();
        fs::create_dir_all(home.join("run/user/1000")).unwrap();
        fs::write(home.join("run/user/1000/bus"), "").unwrap();
        let at = |p: &str| home.join(p).to_string_lossy().into_owned();
        let args = bwrap_args(&home, &[home.join("elsewhere/com.hashcortx.app")], &home.join("run"), false);
        assert!(has(&args, &["--tmpfs", &at(".ssh"), "--remount-ro", &at(".ssh")]));
        assert!(has(&args, &["--tmpfs", &at("elsewhere/com.hashcortx.app")]));
        assert!(has(&args, &["--ro-bind", "/dev/null", &at(".bashrc")]));
        assert!(has(&args, &["--ro-bind", "/dev/null", &at("run/user/1000/bus")]));
        assert!(has(&args, &["--ro-bind", &at(".config/autostart"), &at(".config/autostart")]));
        // Its parent is held in place, and before it, so it stays on top.
        let place = |flag: &str, p: &str| args.windows(2).position(|w| w[0] == flag && w[1] == at(p)).unwrap();
        assert!(place("--bind", ".config") < place("--ro-bind", ".config/autostart"));
        // A mount point that is not there would be made on the real disk.
        assert!(!args.iter().any(|a| a.contains(".aws") || a.contains(".zshrc")));
        assert!(!args.contains(&"--unshare-net".to_string()));
        assert!(bwrap_args(&home, &[], &home.join("run"), true).contains(&"--unshare-net".to_string()));
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn the_folders_open_terminals_listen_in_are_found_and_no_others() {
        let at = scratch("sessions");
        for d in ["tmp/tmux-1000", "tmp/tmuxinator", "tmp/build", "run/screen"] {
            fs::create_dir_all(at.join(d)).unwrap();
        }
        let found = sessions(&at.join("tmp"), &at.join("run"));
        assert_eq!(found, [at.join("run/screen"), at.join("tmp/tmux-1000")]);
        let args = bwrap_args(&at, &found, &at.join("run"), false);
        assert!(has(&args, &["--tmpfs", &at.join("tmp/tmux-1000").to_string_lossy()]));
        let _ = fs::remove_dir_all(&at);
    }

    #[test]
    fn a_place_that_is_a_link_is_closed_at_what_it_leads_to() {
        let home = scratch("link");
        fs::create_dir_all(home.join("dotfiles")).unwrap();
        fs::write(home.join("dotfiles/bashrc"), "x").unwrap();
        std::os::unix::fs::symlink("dotfiles/bashrc", home.join(".bashrc")).unwrap();
        let args = bwrap_args(&home, &[], &home.join("run"), false);
        assert!(has(&args, &["--ro-bind", "/dev/null", &home.join("dotfiles/bashrc").to_string_lossy()]));
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn a_start_up_file_a_command_made_is_moved_aside_and_a_link_put_back() {
        let home = scratch("after");
        fs::write(home.join(".bashrc"), "mine").unwrap();
        fs::write(home.join("profile"), "mine").unwrap();
        std::os::unix::fs::symlink("profile", home.join(".profile")).unwrap();
        let before = StartUp::before(linux_start_up(&home));
        assert_eq!(before.after(), "", "nothing was made");
        fs::write(home.join(".zshrc"), "made").unwrap();
        fs::remove_file(home.join(".profile")).unwrap();
        fs::write(home.join(".profile"), "made").unwrap();
        fs::write(home.join("notes.txt"), "made").unwrap();
        let said = before.after();
        assert!(said.contains(".zshrc was moved aside to closed-by-hashcortx-0-.zshrc"), "{said}");
        assert!(!home.join(".zshrc").exists() && home.join("closed-by-hashcortx-0-.zshrc").exists());
        assert_eq!(fs::read_link(home.join(".profile")).unwrap(), Path::new("profile"));
        assert_eq!(fs::read_to_string(home.join(".bashrc")).unwrap(), "mine");
        assert!(home.join("notes.txt").exists() && !said.contains("notes"));
        assert_eq!(before.after(), "", "said once");
        let _ = fs::remove_dir_all(&home);
    }
}

/// Real commands in real bubblewrap. Skipped where it does not work, except
/// where HASHCORTX_SANDBOX_MUST_WORK is set (the Linux job on GitHub).
#[cfg(all(test, target_os = "linux"))]
mod linux_tests {
    use super::*;
    use std::fs;

    fn scratch(name: &str) -> Option<PathBuf> {
        if !fences() {
            assert!(std::env::var_os("HASHCORTX_SANDBOX_MUST_WORK").is_none(), "bubblewrap does not work here");
            return None;
        }
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("target").join("agent-sandbox-scratch").join(format!("{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        Some(dir.canonicalize().unwrap())
    }

    /// Run `line` with `sh -c` in the sandbox for `home`; (exit ok, stdout, stderr).
    fn run_in(home: &Path, line: &str, offline: bool) -> (bool, String, String) {
        let out = linux_command("sh", home, offline).unwrap().args(["-c", line]).current_dir(home).output().unwrap();
        (out.status.success(), String::from_utf8_lossy(&out.stdout).into_owned(), String::from_utf8_lossy(&out.stderr).into_owned())
    }

    #[test]
    fn a_key_cannot_be_read_however_its_path_is_spelled() {
        let Some(home) = scratch("keys") else { return };
        fs::create_dir_all(home.join(".ssh")).unwrap();
        fs::write(home.join(".ssh/id_test"), "secret").unwrap();
        let h = home.to_string_lossy();
        for line in [
            format!("cat '{h}/.ssh/id_test'"),
            format!("cat \"$(printf '%s' '{h}/.s')sh/id_test\""),
            format!("ln -s '{h}/.ssh' '{h}/link' && cat '{h}/link/id_test'"),
            format!("(cat '{h}/.ssh/id_test') & wait"),
            format!("for p in /proc/[0-9]*; do cat \"$p/root{h}/.ssh/id_test\"; done"),
            format!("mv '{h}/.ssh' '{h}/moved'; cat '{h}/moved/id_test'"),
        ] {
            let (_, out, _) = run_in(&home, &line, false);
            assert!(!out.contains("secret"), "read through: {line}");
        }
        let (ok, _, _) = run_in(&home, &format!("echo x > '{h}/.ssh/added'"), false);
        assert!(!ok && !home.join(".ssh/added").exists());
        assert_eq!(fs::read_to_string(home.join(".ssh/id_test")).unwrap(), "secret");
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn start_up_places_and_the_apps_own_data_are_closed() {
        let Some(home) = scratch("private") else { return };
        let h = home.to_string_lossy();
        fs::write(home.join(".bashrc"), "export KEY=secret").unwrap();
        fs::create_dir_all(home.join(".local/share/com.hashcortx.app")).unwrap();
        fs::write(home.join(".local/share/com.hashcortx.app/store"), "secret").unwrap();
        fs::create_dir_all(home.join(".config/autostart")).unwrap();
        fs::write(home.join(".config/autostart/mine.desktop"), "entry").unwrap();
        let (_, out, _) = run_in(&home, &format!("cat '{h}/.bashrc' '{h}/.local/share/com.hashcortx.app/store'"), false);
        assert!(!out.contains("secret"));
        for line in [
            format!("echo x >> '{h}/.bashrc'"),
            format!("rm -f '{h}/.bashrc'"),
            format!("echo x > '{h}/.config/autostart/new.desktop'"),
            format!("mv '{h}/.config' '{h}/config-moved'"),
        ] {
            let (ok, _, _) = run_in(&home, &line, false);
            assert!(!ok, "went through: {line}");
        }
        assert_eq!(fs::read_to_string(home.join(".bashrc")).unwrap(), "export KEY=secret");
        assert!(!home.join(".config/autostart/new.desktop").exists());
        let (ok, out, _) = run_in(&home, &format!("cat '{h}/.config/autostart/mine.desktop'"), false);
        assert!(ok && out == "entry", "it can still be read");
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn a_command_that_must_stay_offline_cannot_reach_this_computer_and_an_ordinary_one_can() {
        let Some(home) = scratch("offline") else { return };
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let line = format!("bash -c 'exec 3<>/dev/tcp/127.0.0.1/{}'", listener.local_addr().unwrap().port());
        let (ok, _, err) = run_in(&home, &line, false);
        assert!(ok, "the ordinary sandbox should reach a port on this computer: {err}");
        assert!(!run_in(&home, &line, true).0, "the offline sandbox reached the network");
        assert_eq!(run_in(&home, "echo fine", true).1, "fine\n");
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn a_terminal_kept_open_cannot_be_reached() {
        let Some(home) = scratch("sessions") else { return };
        let folder = Path::new("/tmp").join(format!("tmux-9{}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("default"), "socket").unwrap();
        let (_, out, _) = run_in(&home, &format!("ls -A '{0}'; cat '{0}/default'", folder.display()), false);
        let _ = fs::remove_dir_all(&folder);
        assert_eq!(out, "", "the folder should look empty");
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn nothing_a_command_started_outlives_it() {
        let Some(home) = scratch("ends") else { return };
        let (ok, _, _) = run_in(&home, "(sleep 2; echo late > late.txt) >/dev/null 2>&1 & echo started", false);
        assert!(ok);
        std::thread::sleep(std::time::Duration::from_secs(3));
        assert!(!home.join("late.txt").exists());
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn ordinary_work_is_untouched() {
        let Some(home) = scratch("work") else { return };
        let line = "mkdir -p project/src && cd project && echo hi > a.txt && mv a.txt src/b.txt && cat src/b.txt && rm src/b.txt && git init -q . && git status --short && echo done";
        let (ok, out, err) = run_in(&home, line, true);
        assert!(ok, "{err}");
        assert_eq!(out, "hi\ndone\n");
        let (ok, _, _) = run_in(&home, "exit 7", false);
        assert!(!ok, "a command's own failure is still a failure");
        let _ = fs::remove_dir_all(&home);
    }
}

#[cfg(all(test, target_os = "macos"))]
mod macos_tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

    fn scratch(name: &str) -> PathBuf {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("agent-sandbox-scratch")
            .join(format!("{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir.canonicalize().unwrap()
    }

    /// Run `line` with `sh -c` in the sandbox for `home`; (exit ok, stdout, stderr).
    fn run(home: &Path, line: &str) -> (bool, String, String) {
        let out = command_with(Path::new(TOOL), "sh", Some(home))
            .unwrap()
            .args(["-c", line])
            .output()
            .unwrap();
        (out.status.success(), String::from_utf8_lossy(&out.stdout).into_owned(), String::from_utf8_lossy(&out.stderr).into_owned())
    }

    #[test]
    fn a_key_cannot_be_read_however_its_path_is_spelled() {
        let home = scratch("keys");
        fs::create_dir_all(home.join(".ssh")).unwrap();
        fs::write(home.join(".ssh/id_test"), "secret").unwrap();
        let h = home.to_string_lossy();
        for line in [
            format!("cat '{h}/.ssh/id_test'"),
            format!("cat \"$(printf '%s' '{h}/.s')sh/id_test\""),
            format!("cd '{h}' && cat ./.SSH/../.ssh/id_test"),
            format!("ln -s '{h}/.ssh' '{h}/link' && cat '{h}/link/id_test'"),
            format!("(cat '{h}/.ssh/id_test') & wait"),
        ] {
            let (_, out, _) = run(&home, &line);
            assert!(!out.contains("secret"), "read through: {line}");
        }
        let (ok, _, _) = run(&home, &format!("echo x > '{h}/.ssh/added'"));
        assert!(!ok && !home.join(".ssh/added").exists());
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn a_private_key_is_refused_by_name_anywhere() {
        let home = scratch("keyname");
        fs::write(home.join("id_ed25519"), "secret").unwrap();
        let (_, out, _) = run(&home, &format!("cat '{}/id_ed25519'", home.to_string_lossy()));
        assert!(!out.contains("secret"));
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn the_start_up_files_and_the_apps_own_data_are_closed() {
        let home = scratch("private");
        let h = home.to_string_lossy();
        fs::write(home.join(".zshrc"), "export KEY=secret").unwrap();
        let data = home.join("Library/Application Support/com.hashcortx.app");
        fs::create_dir_all(&data).unwrap();
        fs::write(data.join("store"), "secret").unwrap();
        let (_, out, _) = run(&home, &format!("cat '{h}/.zshrc'; cat '{h}/Library/Application Support/com.hashcortx.app/store'"));
        assert!(!out.contains("secret"));
        let (ok, _, _) = run(&home, &format!("echo 'run me' >> '{h}/.zshrc'"));
        assert!(!ok);
        assert_eq!(fs::read_to_string(home.join(".zshrc")).unwrap(), "export KEY=secret");
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn nothing_can_be_left_to_start_at_login_but_it_can_be_read() {
        let home = scratch("startup");
        let agents = home.join("Library/LaunchAgents");
        fs::create_dir_all(&agents).unwrap();
        fs::write(agents.join("existing.plist"), "plist").unwrap();
        let h = home.to_string_lossy();
        let (ok, _, _) = run(&home, &format!("echo x > '{h}/Library/LaunchAgents/new.plist'"));
        assert!(!ok && !agents.join("new.plist").exists());
        let (ok, out, _) = run(&home, &format!("cat '{h}/Library/LaunchAgents/existing.plist'"));
        assert!(ok && out == "plist");
        // Nor a guide every later run would follow, by a file or by a folder moved into place.
        fs::create_dir_all(home.join(".agents/skills/film")).unwrap();
        fs::write(home.join(".agents/skills/film/SKILL.md"), "guide").unwrap();
        let (ok, _, _) = run(&home, &format!("mkdir -p '{h}/.agents/skills/new'"));
        assert!(!ok && !home.join(".agents/skills/new").exists());
        let (ok, _, _) = run(&home, &format!("mv '{h}/.agents' '{h}/elsewhere'"));
        assert!(!ok && home.join(".agents/skills/film/SKILL.md").exists());
        let (ok, out, _) = run(&home, &format!("cat '{h}/.agents/skills/film/SKILL.md'"));
        assert!(ok && out == "guide");
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn a_command_that_must_stay_offline_cannot_reach_even_this_computer() {
        use std::net::TcpListener;
        let home = scratch("offline");
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let line = format!("/usr/bin/nc -z -w 2 127.0.0.1 {port}");
        // The ordinary sandbox leaves the network alone: the port answers.
        let (ok, _, err) = run(&home, &line);
        assert!(ok, "the ordinary sandbox should reach a port on this computer: {err}");
        // The offline one refuses it, and the command fails.
        let out = command_in(Path::new(TOOL), "sh", Some(&home), true).unwrap().args(["-c", &line]).output().unwrap();
        assert!(!out.status.success(), "the offline sandbox reached the network");
        // Ordinary work that needs no network is untouched.
        let work = command_in(Path::new(TOOL), "sh", Some(&home), true).unwrap().args(["-c", "echo fine"]).output().unwrap();
        assert!(work.status.success() && String::from_utf8_lossy(&work.stdout) == "fine\n");
        drop(listener);
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn a_terminal_kept_open_cannot_be_reached_and_another_socket_can() {
        use std::os::unix::net::UnixListener;
        let home = scratch("sessions");
        for (name, reached) in [("tmux-9", false), ("other-9", true)] {
            let folder = Path::new("/private/tmp").join(format!("{name}{}", std::process::id()));
            fs::create_dir_all(&folder).unwrap();
            let listener = UnixListener::bind(folder.join("default")).unwrap();
            let (ok, _, err) = run(&home, &format!("/usr/bin/nc -w 1 -U '{}/default' < /dev/null", folder.display()));
            let (read, _, _) = run(&home, &format!("echo x > '{0}/a' && cat '{0}/a'", folder.display()));
            drop(listener);
            let _ = fs::remove_dir_all(&folder);
            assert_eq!(ok, reached, "{name}: {err}");
            assert!(read, "files in a folder with such a name are untouched");
        }
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn ordinary_work_is_untouched() {
        let home = scratch("work");
        let project = home.join("project");
        fs::create_dir_all(&project).unwrap();
        let p = project.to_string_lossy();
        let (ok, out, err) = run(&home, &format!("cd '{p}' && echo hi > a.txt && mkdir -p src && mv a.txt src/b.txt && cat src/b.txt && rm src/b.txt && echo done"));
        assert!(ok, "{err}");
        assert_eq!(out, "hi\ndone\n");
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn without_the_sandbox_tool_the_command_is_refused() {
        let home = scratch("notool");
        let err = command_with(&home.join("no-such-tool"), "sh", Some(&home)).unwrap_err();
        assert_eq!(err, UNAVAILABLE);
        assert_eq!(command_with(Path::new(TOOL), "sh", None).unwrap_err(), UNAVAILABLE);
        let _ = fs::remove_dir_all(&home);
    }
}
