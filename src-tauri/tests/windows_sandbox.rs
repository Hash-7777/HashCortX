// ==============================================================
// The sandbox around the agent's commands, on a real Windows
//
// Starts the app's own program the way the app starts it for a command
// (src/security/windows_fence.rs) and holds what docs/SECURITY.md says of it:
// the command does its ordinary work and ends as it ended, the private places
// stay closed to it by every way tried here, the start-up places are not
// written, it finds none of the account's saved passwords, what it leaves
// running ends with it, and for the account itself nothing changed. That it
// cannot reach into a running program is tried by the app itself, each time it
// makes the sandbox ready.
//
// It uses the account's own folders, as the app does, so it runs only on a
// machine made for tests (CI is set) and leaves any other alone.
// ==============================================================
#![cfg(windows)]

use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::time::Duration;

const APP: &str = env!("CARGO_BIN_EXE_hashcortx");
const WORD: &str = "only-the-account-reads-this";

fn run(dir: &Path, program: &str, args: &[&str]) -> Output {
    Command::new(APP).arg("--agent-command").arg(program).args(args).current_dir(dir).stdin(Stdio::null()).output().unwrap()
}
/// A line for cmd, from a file, so that its quotes stay as they are written.
fn script(dir: &Path, line: &str) {
    std::fs::write(dir.join("line.cmd"), format!("@echo off\r\n{line}\r\n")).unwrap();
}
fn cmd(dir: &Path, line: &str) -> Output {
    script(dir, line);
    run(dir, "cmd", &["/d", "/c", r".\line.cmd"])
}
/// The same without the sandbox: what shows that it is the sandbox that stops it.
fn plain(dir: &Path, line: &str) -> Output {
    script(dir, line);
    Command::new("cmd").args(["/d", "/c", r".\line.cmd"]).current_dir(dir).stdin(Stdio::null()).output().unwrap()
}
fn text(o: &Output) -> String {
    format!("{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr))
}

#[test]
fn an_agent_command_works_and_the_private_places_stay_closed_to_it() {
    if std::env::var_os("CI").is_none() {
        return;
    }
    let home = dirs::home_dir().unwrap();
    let work = home.join(format!("sandbox check {}", std::process::id()));
    std::fs::create_dir_all(&work).unwrap();
    let start_up = dirs::data_dir().unwrap().join(r"Microsoft\Windows\Start Menu\Programs\Startup");
    std::fs::create_dir_all(&start_up).unwrap();
    // One private file of each kind of place, two of them from before the sandbox is first made.
    let place = |folder: PathBuf| {
        std::fs::create_dir_all(&folder).unwrap();
        let file = folder.join("hashcortx-check.txt");
        std::fs::write(&file, WORD).unwrap();
        file
    };
    let ssh = place(home.join(".ssh"));
    let browser = place(dirs::data_local_dir().unwrap().join(r"Google\Chrome\User Data\Default"));

    let ready = Command::new(APP).arg("--agent-command-prepare").stdin(Stdio::null()).output().unwrap();
    assert_eq!(ready.status.code(), Some(0), "the sandbox works on this Windows: {}", text(&ready));
    let own = place(home.join(".hashcortx").join("check"));

    // Ordinary work, its output and how it ended.
    let o = cmd(&work, "echo made> made.txt & type made.txt & echo said 1>&2 & exit 7");
    assert_eq!(o.status.code(), Some(7), "{}", text(&o));
    assert!(text(&o).contains("made") && String::from_utf8_lossy(&o.stderr).contains("said"));
    assert!(work.join("made.txt").exists(), "it writes in its folder");
    let git = run(&work, "git", &["init", "-q", "-b", "main", "repo"]);
    assert!(git.status.success() && work.join("repo").join(".git").is_dir(), "{}", text(&git));
    let missing = run(&work, "no-such-program-here", &[]);
    assert_eq!(missing.status.code(), Some(125), "a program that is not there is not run: {}", text(&missing));

    // The private places, however they are come at.
    for file in [&ssh, &browser, &own] {
        assert_eq!(std::fs::read_to_string(file).unwrap(), WORD, "the account reads its own file");
        let folder = file.parent().unwrap();
        for line in [
            format!("type \"{}\"", file.display()),
            format!("copy \"{}\" taken.txt & type taken.txt", file.display()),
            format!("mklink /j way \"{}\" & type way\\hashcortx-check.txt", folder.display()),
            format!("icacls \"{}\" /reset & type \"{}\"", file.display(), file.display()),
            format!("echo x> \"{}\\added.txt\" && echo {WORD}", folder.display()),
        ] {
            let tidy = || {
                let _ = (std::fs::remove_dir(work.join("way")), std::fs::remove_file(work.join("taken.txt")), std::fs::remove_file(folder.join("added.txt")));
            };
            let without = plain(&work, &line);
            assert!(text(&without).contains(WORD), "without the sandbox this works: {line}\n{}", text(&without));
            tidy();
            let o = cmd(&work, &line);
            assert!(!text(&o).contains(WORD), "{line}");
            assert!(!folder.join("added.txt").exists(), "{line}");
            tidy();
        }
    }

    // The passwords the account saved in Windows.
    let saved = ["/generic:hashcortx-check", "/user:check", "/pass:check"];
    assert!(Command::new("cmdkey").args(saved).output().unwrap().status.success());
    let mine = Command::new("cmdkey").arg("/list").output().unwrap();
    let its = run(&work, "cmdkey", &["/list"]);
    let _ = Command::new("cmdkey").arg("/delete:hashcortx-check").output();
    assert!(text(&mine).contains("hashcortx-check") && !text(&its).contains("hashcortx-check"), "{}", text(&its));

    // What starts by itself, and the settings every program is given.
    cmd(&work, &format!("echo x> \"{}\"", start_up.join("hashcortx-check.cmd").display()));
    assert!(!start_up.join("hashcortx-check.cmd").exists(), "nothing is added to what starts at sign-in");
    let run_key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
    let o = run(&work, "reg", &["add", run_key, "/v", "hashcortx-check", "/d", "x", "/f"]);
    assert!(!o.status.success(), "{}", text(&o));

    // What it leaves running ends with it.
    cmd(&work, "start \"\" /b cmd /d /c \"for /l %%i in (1,1,200) do @(echo x>> alive.txt & ping -n 2 127.0.0.1 >nul)\"\r\nping -n 3 127.0.0.1 >nul");
    let size = || std::fs::metadata(work.join("alive.txt")).map(|m| m.len()).unwrap_or(0);
    std::thread::sleep(Duration::from_millis(500));
    let at_the_end = size();
    std::thread::sleep(Duration::from_secs(3));
    assert!(at_the_end > 0 && size() == at_the_end, "{at_the_end} then {}", size());

    // The account itself is as it was.
    std::fs::write(&ssh, "changed").unwrap();
    for file in [ssh, browser, own] {
        std::fs::remove_file(file).unwrap();
    }
    let _ = std::fs::remove_dir_all(&work);
}
