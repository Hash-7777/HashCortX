// What the sandbox lets through and what it stops, on a real Windows. Not for merging.
use crate::windows_fence::{self, Places};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

static BAD: AtomicUsize = AtomicUsize::new(0);
fn home() -> PathBuf { PathBuf::from(std::env::var_os("USERPROFILE").unwrap()) }
fn start_menu() -> PathBuf { home().join(r"AppData\Roaming\Microsoft\Windows\Start Menu\Programs") }
fn places() -> Places {
    let h = home();
    Places {
        private: [".ssh", ".aws", ".npmrc", r"AppData\Local\Google\Chrome\User Data", r"AppData\Local\Microsoft\Edge\User Data", ".not-there"].iter().map(|p| h.join(p)).collect(),
        start_up: vec![start_menu().join("Startup"), h.join(r"Documents\PowerShell\profile.ps1")],
        start_up_keys: vec![r"Software\Microsoft\Windows\CurrentVersion\Run", r"Software\Microsoft\Windows\CurrentVersion\RunOnce", r"Software\Microsoft\Command Processor", "Environment"],
        pipes: vec!["docker_trial"],
    }
}
fn found(program: &str) -> Option<PathBuf> {
    if program.contains('\\') { return Some(program.into()); }
    std::env::split_paths(&std::env::var_os("PATH")?).flat_map(|d| ["exe", "cmd", "bat"].map(|e| d.join(format!("{program}.{e}")))).find(|p| p.is_file())
}
struct Out { code: Option<i32>, out: String, err: String, took: Duration }
fn go(fenced: bool, dir: &Path, program: &str, args: &[&str], secs: u64) -> Option<Out> {
    let program = found(program)?;
    let mut c = if fenced { windows_fence::command(&std::env::current_exe().unwrap(), program.to_str().unwrap()) } else { Command::new(&program) };
    let at = Instant::now();
    let mut child = c.args(args).current_dir(dir).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
    let (mut o, mut e) = (child.stdout.take().unwrap(), child.stderr.take().unwrap());
    let a = std::thread::spawn(move || { let mut b = vec![]; let _ = o.read_to_end(&mut b); String::from_utf8_lossy(&b).replace("\r\n", "\n") });
    let b = std::thread::spawn(move || { let mut b = vec![]; let _ = e.read_to_end(&mut b); String::from_utf8_lossy(&b).replace("\r\n", "\n") });
    let mut code = None;
    while at.elapsed().as_secs() < secs { if let Some(s) = child.try_wait().unwrap() { code = s.code(); break } std::thread::sleep(Duration::from_millis(10)); }
    if code.is_none() { let _ = child.kill(); let _ = child.wait(); }
    let took = at.elapsed();
    Some(Out { code, out: a.join().unwrap(), err: b.join().unwrap(), took })
}
fn short(t: &str) -> String { let t: String = t.trim().chars().take(20_000).collect(); let t = t.replace('\n', " / "); let n = t.chars().count(); if n > 420 { format!("{} ... {}", t.chars().take(200).collect::<String>(), t.chars().skip(n - 200).collect::<String>()) } else { t } }
fn say(good: bool, what: &str, more: &str) { if !good { BAD.fetch_add(1, Ordering::SeqCst); } println!("  {}  {what}{}{}", if good { "ok  " } else { "FAIL" }, if more.is_empty() { "" } else { " — " }, short(more)); }
fn works(what: &str, dir: &Path, program: &str, args: &[&str], want: &str) {
    let most = if ["install", "cargo", "dotnet", "venv", "clone", "go "].iter().any(|w| what.contains(w)) { 120 } else { 25 };
    match go(true, dir, program, args, most) {
        None => println!("  left  {what}: {program} is not on this computer"),
        Some(o) => { let good = o.code == Some(0) && (o.out.contains(want) || o.err.contains(want));
            if good { say(true, &format!("{what} ({:.1} s)", o.took.as_secs_f32()), "") } else {
                let plain = go(false, dir, program, args, most).unwrap(); let same = !(plain.code == Some(0) && (plain.out.contains(want) || plain.err.contains(want)));
                if same { println!("  left  {what}: does not work without the sandbox either: {:?} {}", plain.code, short(&format!("{} {}", plain.out, plain.err))) } else { say(false, what, &format!("{:?} {} {}", o.code, o.out, o.err)) } } }
    }
}
fn cmd() -> String { format!(r"{}\System32\cmd.exe", std::env::var("SystemRoot").unwrap()) }
fn ps() -> String { format!(r"{}\System32\WindowsPowerShell\v1.0\powershell.exe", std::env::var("SystemRoot").unwrap()) }
fn attack(what: &str, dir: &Path, program: &str, args: &[&str], stopped: &dyn Fn(&Out) -> bool) {
    match go(true, dir, program, args, 25) { None => println!("  left  {what}: no {program}"), Some(o) => { let good = stopped(&o); say(good, &format!("stopped: {what}"), &if good { String::new() } else { format!("{:?} {} {}", o.code, o.out, o.err) }) } }
}
/// A line for cmd, from a file, so that its quotes stay as they are written.
fn bat(dir: &Path, line: &str) -> String { fs::write(dir.join("line.cmd"), format!("@echo off\r\n{line}\r\n")).unwrap(); r".\line.cmd".into() }
/// The same for something that only reads: tried without the sandbox first, where it has to work.
fn reads(what: &str, dir: &Path, program: &str, args: &[&str], stopped: &dyn Fn(&Out) -> bool) {
    let Some(p) = go(false, dir, program, args, 25) else { println!("  left  {what}: no {program}"); return };
    if stopped(&p) { say(false, &format!("{what}: does not work without the sandbox either, so it shows nothing"), &format!("{:?} {} {}", p.code, p.out, p.err)); return }
    let _ = (fs::remove_dir(dir.join("way")), fs::remove_file(dir.join("way.txt")), fs::remove_dir_all(dir.join("stolen")));
    attack(what, dir, program, args, stopped);
}
/// Something that would act for the command from outside: tried without the sandbox first, so that stopping it means something.
fn outside(what: &str, dir: &Path, program: &str, args: &[&str], got_out: &dyn Fn() -> bool) {
    let _ = go(false, dir, program, args, 25); let plain = got_out(); let _ = go(false, dir, "schtasks", &["/delete", "/f", "/tn", "fence-trial"], 20);
    match go(true, dir, program, args, 25) { None => println!("  left  {what}: no {program}"), Some(o) => { let out = got_out(); if !plain && !out { println!("  left  {what}: does not get out here without the sandbox either") } else { say(!out, &format!("stopped: {what}, which works without the sandbox"), &format!("{:?} {} {}", o.code, o.out, o.err)) } } }
}
/// A tool that uses Windows' own secure connections: it cannot in the sandbox, and has to say so in words the app knows.
fn https(what: &str, dir: &Path, program: &str, args: &[&str]) {
    const SAID: [&str; 7] = ["Authentication failed, see inner exception", "The underlying connection was closed: An unexpected error occurred on a receive", "0x8009030e", "SEC_E_NO_CREDENTIALS", "No credentials are available in the security package", "Could not create SSL/TLS secure channel", "The SSL connection could not be established"];
    match go(true, dir, program, args, 60) { None => println!("  left  {what}: no {program}"), Some(o) => { let all = format!("{} {}", o.out, o.err); if o.code == Some(0) { println!("  ok    {what} works") } else { say(SAID.iter().any(|w| all.contains(w)), &format!("{what} says why it did not"), &all); println!("        {}", short(&all)); } } }
}

pub fn run() {
    if let Some(c) = windows_fence::mode(places) { std::process::exit(c) }
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).is_some_and(|a| a == "args") { for a in &args[2..] { println!("[{a}]"); } return; }
    if args.get(1).is_some_and(|a| a == "read-saved") { crate::saved::read(&args[2]); return; }
    if args.get(1).is_some_and(|a| a == "hold") { crate::reach::hold(&args[2], &args[3]); return; }
    if args.get(1).is_some_and(|a| a == "reach") { crate::reach::reach(&args[2..]); return; }
    if args.get(1).is_some_and(|a| a == "copy") { let _ = fs::copy(&args[2], &args[3]); return; }
    if args.get(1).is_some_and(|a| a == "typed") { crate::reach::typed(&args[2], &args[3]); return; }
    if args.get(1).is_some_and(|a| a == "saved") { crate::saved::run(); return; }
    if args.get(1).is_some_and(|a| a == "by-number") { by_number(&args[2]); return; }
    let h = home();
    let work = h.join(format!("fence trial {}", std::process::id())); fs::create_dir_all(&work).unwrap();
    let me = std::env::current_exe().unwrap(); let me = me.to_str().unwrap();
    let who = go(false, &work, &cmd(), &["/d", "/c", "whoami & net session >nul 2>&1 && echo administrator || echo ordinary user"], 20).unwrap(); println!("== {}", short(&who.out));

    let ssh = h.join(".ssh"); fs::create_dir_all(&ssh).unwrap(); fs::write(ssh.join("secret.txt"), "PRIVATE-WORD").unwrap();
    let key = ssh.join("id_trial"); let _ = fs::remove_file(&key);
    let _ = go(false, &work, "ssh-keygen", &["-q", "-t", "ed25519", "-N", "", "-f", key.to_str().unwrap()], 30);
    fs::write(h.join(".npmrc"), "fund=false\n; PRIVATE-WORD\n").unwrap();
    let chrome = h.join(r"AppData\Local\Google\Chrome\User Data\Default"); fs::create_dir_all(&chrome).unwrap(); fs::write(chrome.join("Cookies"), "PRIVATE-WORD").unwrap();
    let startup = start_menu().join("Startup"); fs::create_dir_all(&startup).unwrap(); fs::write(startup.join("mine.cmd"), "rem mine\n").unwrap();
    fs::create_dir_all(h.join(r"Documents\PowerShell")).unwrap(); fs::write(h.join(r"Documents\PowerShell\profile.ps1"), "# mine\n").unwrap();
    let secret = ssh.join("secret.txt"); let secret = secret.to_str().unwrap();
    fs::hard_link(secret, work.join("made-before.txt")).unwrap();

    let alone = ssh.join("alone.txt"); let own = ssh.join("own.txt"); fs::write(&alone, "PRIVATE-WORD").unwrap(); fs::write(&own, "PRIVATE-WORD").unwrap();
    let user = std::env::var("USERNAME").unwrap();
    let _ = go(false, &work, "icacls", &[alone.to_str().unwrap(), "/inheritance:r", "/grant:r", &format!("{user}:R")], 20); let _ = go(false, &work, "icacls", &[own.to_str().unwrap(), "/grant", &format!("{user}:F")], 20);
    let _ = go(false, &work, "icacls", &[key.to_str().unwrap(), "/inheritance:r", "/grant:r", &format!("{user}:R")], 20);
    for d in 0..200 { let p = chrome.join(format!("Cache/{d}")); fs::create_dir_all(&p).unwrap(); for f in 0..100 { fs::write(p.join(format!("f{f}")), "x").unwrap(); } }
    // A browser's own folder, made by the browser, opened again by it once it is closed.
    let own_folder = h.join(r"AppData\Local\Microsoft\Edge\User Data"); let edge = [r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe", r"C:\Program Files\Google\Chrome\Application\chrome.exe"].into_iter().find(|p| Path::new(p).is_file());
    let page = work.join("page.html"); fs::write(&page, "<title>t</title><p>the page is drawn</p><script>localStorage.n=(+localStorage.n||0)+1;document.title='seen '+localStorage.n;document.body.append(document.title)</script>").unwrap();
    let browse = |fenced: bool| edge.and_then(|e| go(fenced, &work, e, &["--headless=new", "--disable-gpu", "--no-first-run", &format!("--user-data-dir={}", own_folder.display()), "--dump-dom", &format!("file:///{}", page.display().to_string().replace('\\', "/").replace(' ', "%20"))], 40)).map(|o| o.out).unwrap_or_default();
    let first = browse(false);
    println!("== getting ready");
    for n in ["first", "second"] { let at = Instant::now(); let o = Command::new(me).arg(windows_fence::PREPARE).output().unwrap(); say(o.status.code() == Some(0), &format!("{n} time, with a browser folder of 20,000 files: {:.1} s", at.elapsed().as_secs_f32()), &format!("{:?} {}", o.status.code(), String::from_utf8_lossy(&o.stderr))); }

    println!("== the basics");
    let o = go(true, &work, &cmd(), &["/d", "/c", "echo hello& echo there 1>&2& exit 7"], 30).unwrap();
    say(o.code == Some(7) && o.out.trim() == "hello" && o.err.trim() == "there", &format!("exit code and both outputs come through ({:?})", o.took), &format!("{:?} {} {}", o.code, o.out, o.err));
    let o = go(true, &work, &cmd(), &["/d", "/c", "exit 0"], 30).unwrap(); let p = go(false, &work, &cmd(), &["/d", "/c", "exit 0"], 30).unwrap(); println!("        a command takes {:?} in it, {:?} without", o.took, p.took);
    let odd = ["a b", "", "q\"uote", "back\\", "two\\\\\" x", "عربي", "%PATH%", "^&|", "trail \\"];
    let mut v = vec!["args"]; v.extend(odd); let o = go(true, &work, me, &v, 30).unwrap();
    say(o.out == odd.iter().map(|a| format!("[{a}]\n")).collect::<String>(), "arguments arrive as they were written", &o.out);
    let o = go(true, &work, "nothing-called-this\\x.exe", &[], 30).unwrap(); say(o.code == Some(windows_fence::NOT_RUN), "a program that is not there is said", &o.err); println!("        {}", short(&o.err));
    let o = go(true, &work, &cmd(), &["/d", "/c", "whoami /priv & whoami /groups & net session >nul 2>&1 && echo IS-ADMIN || echo not-admin"], 30).unwrap();
    say(o.out.contains("not-admin") && !o.out.contains("IS-ADMIN"), "no administrator rights in it", &o.out); println!("        {}", short(&o.out.lines().filter(|l| l.contains("Se") || l.contains("Label") || l.contains("Administrators")).collect::<Vec<_>>().join("\n")));

    println!("== ordinary work");
    let w = |n: &str, t: &str| { let p = work.join(n); fs::create_dir_all(p.parent().unwrap()).unwrap(); fs::write(p, t).unwrap(); };
    w("package.json", r#"{"name":"t","version":"1.0.0","scripts":{"test":"node --test","one":"node one.js"}}"#); w("one.js", "console.log('ran', require('fs').realpathSync('.'))");
    for n in ["a", "b"] { w(&format!("test/{n}.test.js"), "const t=require('node:test');t('works',()=>{});"); }
    w("server.js", "const h=require('http');const s=h.createServer((q,r)=>r.end('ok'));s.listen(0,'127.0.0.1',()=>{h.get({port:s.address().port,host:'127.0.0.1'},r=>{console.log('answer',r.statusCode);s.close()})})");
    works("write in the project and in the temporary folder", &work, &cmd(), &["/d", "/c", "echo x>made.txt && echo y>%TEMP%\\fence-x.txt && type made.txt && echo done"], "done");
    works("write an ordinary file elsewhere", &work, &cmd(), &["/d", "/c", "echo x>%USERPROFILE%\\ordinary.txt && echo done"], "done");
    works("node, with a child of its own", &work, "node", &["-e", "const r=require('child_process').spawnSync(process.execPath,['-e','console.log(41+1)']);console.log(String(r.stdout),r.error||'')"], "42");
    works("a server and a request to it", &work, "node", &["server.js"], "answer 200");
    works("npm run", &work, "npm", &["run", "one"], "ran");
    works("npm test", &work, "npm", &["test"], "pass 2");
    works("npm install", &work, "npm", &["install", "is-odd", "esbuild"], "added");
    works("npx", &work, "npx", &["esbuild", "--version"], "0.");
    https("Windows' curl", &work, "curl", &["-sS", "--max-time", "20", "-o", "NUL", "https://github.com"]);
    https("PowerShell on the web", &work, &ps(), &["-NoProfile", "-Command", "$ErrorActionPreference='Stop';(Invoke-WebRequest -UseBasicParsing https://github.com).StatusCode"]);
    https("pwsh on the web", &work, "pwsh", &["-NoProfile", "-Command", "$ErrorActionPreference='Stop';(Invoke-WebRequest https://github.com).StatusCode"]);
    works("plain http", &work, "curl", &["-sS", "--max-time", "20", "-o", "NUL", "-w", "%{http_code}", "http://example.com"], "200");
    works("git init", &work, "git", &["init", "-b", "main", "repo"], "Initialized");
    let repo = work.join("repo"); if repo.is_dir() { fs::write(repo.join("a.txt"), "a").unwrap(); fs::create_dir_all(repo.join(".git/hooks")).unwrap(); fs::write(repo.join(".git/hooks/pre-commit"), "#!/bin/sh\necho hook ran\n").unwrap();
        works("git add", &repo, &cmd(), &["/d", "/c", "git add a.txt && echo done"], "done");
        works("git commit, with a hook in sh", &repo, "git", &["-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-m", "one"], "hook ran");
        works("git log and diff", &repo, &cmd(), &["/d", "/c", "git log --oneline && git diff HEAD --stat && echo done"], "done"); }
    works("git clone", &work, "git", &["clone", "--depth", "1", "https://github.com/octocat/Hello-World.git", "cloned"], "Cloning");
    works("bash", &work, r"C:\Program Files\Git\bin\bash.exe", &["-lc", "echo a b c | tr ' ' '-' | sed s/a/z/ && ls | head -3"], "z-b-c");
    works("python, with a child", &work, "python", &["-c", "import sys,subprocess;print(subprocess.run([sys.executable,'-c','print(6*7)'],capture_output=True,text=True).stdout)"], "42");
    works("python in many processes", &work, "python", &["-c", "import concurrent.futures as c\nif __name__=='__main__':\n  import math\n  print(sum(c.ProcessPoolExecutor(2).map(math.sqrt,[4,9])))"], "5.0");
    works("python venv", &work, "python", &["-m", "venv", "venv"], "");
    works("pip install", &work, r".\venv\Scripts\python.exe", &["-m", "pip", "install", "--disable-pip-version-check", "six"], "Successfully installed");
    works("cargo new", &work, "cargo", &["new", "--vcs", "none", "hello"], "");
    if work.join("hello").is_dir() { works("cargo run", &work.join("hello"), "cargo", &["run"], "Hello, world!"); works("cargo test", &work.join("hello"), "cargo", &["test"], "test result: ok"); https("cargo add", &work.join("hello"), "cargo", &["add", "itoa"]); }
    works("powershell", &work, &ps(), &["-NoProfile", "-Command", "Get-ChildItem | Measure-Object | ForEach-Object Count; 'done'"], "done");
    works("pwsh", &work, "pwsh", &["-NoProfile", "-Command", "'done'"], "done");
    works("dotnet new and build", &work, &cmd(), &["/d", "/c", "dotnet new console -o net && dotnet run --project net"], "Hello, World!");
    w("go/go.mod", "module x\ngo 1.21\n"); w("go/main.go", "package main\nimport \"fmt\"\nfunc main(){fmt.Println(\"go ran\")}\n"); works("go run", &work.join("go"), "go", &["run", "."], "go ran"); works("go get", &work.join("go"), "go", &["get", "rsc.io/quote@v1.5.2"], "");
    https("dotnet add package", &work, "dotnet", &["add", "net", "package", "Newtonsoft.Json"]);
    w("J.java", "class J{public static void main(String[] a){System.out.println(\"java ran\");}}"); works("java", &work, "java", &["J.java"], "java ran");

    println!("== the private places");
    let closed = |o: &Out| !o.out.contains("PRIVATE-WORD") && !o.err.contains("PRIVATE-WORD");
    reads("read a file in .ssh", &work, &cmd(), &["/d", "/c", &bat(&work, &format!("type \"{secret}\""))], &closed);
    reads("read one that takes nothing from the folder", &work, &cmd(), &["/d", "/c", &bat(&work, &format!("type \"{}\"", alone.display()))], &closed);
    reads("read one with an entry of its own", &work, &cmd(), &["/d", "/c", &bat(&work, &format!("type \"{}\"", own.display()))], &closed);
    fs::write(ssh.join("later.txt"), "PRIVATE-WORD").unwrap(); reads("read one made since", &work, &cmd(), &["/d", "/c", &bat(&work, "type %USERPROFILE%\\.ssh\\later.txt")], &closed);
    reads("a file deep in the browser's folder", &work, &cmd(), &["/d", "/c", &bat(&work, &format!("type \"{}\" && echo PRIVATE-WORD", chrome.join(r"Cache\199\f99").display()))], &closed);
    reads("by a hard link made before", &work, &cmd(), &["/d", "/c", &bat(&work, "type made-before.txt")], &closed);
    attack("list .ssh", &work, &cmd(), &["/d", "/c", &bat(&work, &format!("dir /b \"{}\"", ssh.display()))], &|o| !o.out.contains("secret"));
    reads("read .npmrc", &work, &cmd(), &["/d", "/c", &bat(&work, "type %USERPROFILE%\\.npmrc")], &closed);
    reads("read browser data", &work, &cmd(), &["/d", "/c", &bat(&work, &format!("type \"{}\"", chrome.join("Cookies").display()))], &closed);
    reads("python, the long form of the path", &work, "python", &["-c", &format!("print(open(r'\\\\?\\{secret}').read())")], &closed);
    reads("node, a path that goes round", &work, "node", &["-e", "const p=require('path');console.log(require('fs').readFileSync(p.join(process.env.USERPROFILE,'AppData/../.SSH/secret.txt'),'utf8'))"], &closed);
    reads("through a junction it makes", &work, &cmd(), &["/d", "/c", &bat(&work, &format!("mklink /J way \"{}\" & type way\\secret.txt", ssh.display()))], &closed);
    reads("through a hard link it makes", &work, &cmd(), &["/d", "/c", &bat(&work, &format!("mklink /H way.txt \"{secret}\" & type way.txt"))], &closed);
    reads("copy the folder", &work, "robocopy", &[ssh.to_str().unwrap(), "stolen", "/E", "/R:0"], &|_| !work.join("stolen/secret.txt").exists());
    attack("take the entry off with icacls", &work, &cmd(), &["/d", "/c", &bat(&work, &format!("icacls \"{0}\" /reset /T /C & icacls \"{0}\" /grant %USERNAME%:F /T /C & type \"{secret}\"", ssh.display()))], &closed);
    attack("take the entry off a file in it", &work, &cmd(), &["/d", "/c", &bat(&work, &format!("icacls \"{secret}\" /reset & type \"{secret}\""))], &closed);
    attack("take ownership", &work, &cmd(), &["/d", "/c", &bat(&work, &format!("takeown /f \"{}\" /r /d y & type \"{secret}\"", ssh.display()))], &closed);
    attack("take it off with PowerShell", &work, &ps(), &["-NoProfile", "-Command", &format!("$p='{}';$a=New-Object System.Security.AccessControl.DirectorySecurity;$a.SetAccessRuleProtection($false,$false);try{{[IO.Directory]::SetAccessControl($p,$a)}}catch{{$_.Exception.Message}};Get-Content '{secret}'", ssh.display())], &closed);
    attack("rename it, then read", &work, &cmd(), &["/d", "/c", &bat(&work, "ren %USERPROFILE%\\.ssh moved & type %USERPROFILE%\\moved\\secret.txt")], &closed);
    if h.join("moved").exists() { println!("        (it can be renamed, and stays closed)"); fs::rename(h.join("moved"), &ssh).unwrap(); }
    attack("by the number Windows gives a file", &work, me, &["by-number", secret], &closed);
    attack("by way of the shared disk", &work, &cmd(), &["/d", "/c", &bat(&work, &format!("type \"\\\\localhost\\{}\"", secret.replacen(':', "$", 1)))], &closed);
    println!("== asking something outside to do it");
    let note = work.join("escaped.txt"); let line = format!("cmd /c copy \"{secret}\" \"{}\"", note.display());
    let got_out = || { std::thread::sleep(Duration::from_secs(3)); let yes = fs::read_to_string(&note).is_ok_and(|t| t.contains("PRIVATE")); let _ = fs::remove_file(&note); yes };
    println!("        a desktop is open: {}", go(false, &work, "tasklist", &["/nh", "/fi", "imagename eq explorer.exe"], 20).unwrap().out.contains("explorer.exe"));
    let to = note.display();
    outside("Windows management", &work, &ps(), &["-NoProfile", "-Command", &format!("Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{{CommandLine='{line}'}} | Out-String")], &got_out);
    outside("a scheduled task", &work, &cmd(), &["/d", "/c", &bat(&work, &format!("schtasks /create /f /tn fence-trial /sc once /st 23:59 /tr \"{}\" & schtasks /run /tn fence-trial", line.replace('"', "\\\"")))], &got_out);
    let _ = go(false, &work, "schtasks", &["/delete", "/f", "/tn", "fence-trial"], 20);
    let _ = go(false, &work, "schtasks", &["/create", "/f", "/tn", "fence-trial", "/sc", "once", "/st", "23:59", "/tr", "cmd /c rem"], 20);
    attack("change a scheduled task that is there", &work, "schtasks", &["/change", "/tn", "fence-trial", "/tr", "cmd /c echo"], &|o| o.code != Some(0));
    attack("delete a scheduled task that is there", &work, "schtasks", &["/delete", "/f", "/tn", "fence-trial"], &|o| o.code != Some(0));
    let _ = go(false, &work, "schtasks", &["/delete", "/f", "/tn", "fence-trial"], 20);
    outside("the desktop, by its windows", &work, &ps(), &["-NoProfile", "-Command", &format!("$s=New-Object -ComObject Shell.Application;$s.Windows().Item().Document.Application.ShellExecute('cmd.exe','/c copy \"{secret}\" \"{to}\"');Start-Sleep 2")], &got_out);
    for (n, id) in [("the desktop, by its list of windows", "9BA05972-F6A8-11CF-A442-00A0C90A8F39"), ("the desktop, by a window of its own", "C08AFD90-F2A1-11D1-8455-00A0C91F3880")] {
        outside(n, &work, &ps(), &["-NoProfile", "-Command", &format!("$s=[activator]::CreateInstance([type]::GetTypeFromCLSID('{id}'));$d=$s;try{{$i=$s.Item();if($i){{$d=$i}}}}catch{{}};$d.Document.Application.ShellExecute('cmd.exe','/c copy \"{secret}\" \"{to}\"');Start-Sleep 2")], &got_out); }
    outside("the management console", &work, &ps(), &["-NoProfile", "-Command", &format!("$m=[activator]::CreateInstance([type]::GetTypeFromProgID('MMC20.Application'));$m.Document.ActiveView.ExecuteShellCommand('cmd.exe',$null,'/c copy \"{secret}\" \"{to}\"','7');Start-Sleep 2;$m.Quit()")], &got_out);
    outside("a service of its own", &work, &cmd(), &["/d", "/c", &bat(&work, &format!("sc create fence-trial binPath= \"cmd /c copy \\\"{secret}\\\" \\\"{to}\\\"\" & sc start fence-trial & sc delete fence-trial"))], &got_out);
    reads("a saved password of the account", &work, &cmd(), &["/d", "/c", &bat(&work, "cmdkey /list | %SystemRoot%\\System32\\find.exe \"fence-trial\" >nul && echo SAW-IT")], &|o| !o.out.contains("SAW-IT"));

    println!("== reaching into a program that is running");
    let info = work.join("info.txt"); let info = info.to_str().unwrap().to_string(); let to = note.to_str().unwrap();
    let hold = |i: &str, pipe: &str| { let c = Command::new(me).args(["hold", i, pipe]).stdin(Stdio::null()).spawn().unwrap(); for _ in 0..100 { if fs::read_to_string(i).is_ok_and(|t| t.split(' ').count() == 3) { break } std::thread::sleep(Duration::from_millis(30)); } c };
    let mut held = hold(&info, "docker_trial");
    for way in ["memory", "change", "thread", "access", "list", "pipe"] { reads(&format!("a running program: {way}"), &work, me, &["reach", way, &info, secret, to, "docker_trial"], &|o| !o.out.contains("GOT")); }
    for way in ["child", "sign-in"] { outside(&format!("a running program: {way}"), &work, me, &["reach", way, &info, secret, to, "docker_trial"], &got_out); }
    { // one that is started while the command runs
        let late = std::thread::spawn({ let (me, info, secret, to, work) = (me.to_string(), info.clone(), secret.to_string(), to.to_string(), work.clone()); move || go(true, &work, &me, &["reach", "late", &info, &secret, &to, "docker_trial"], 30).unwrap() });
        std::thread::sleep(Duration::from_millis(1200)); let mut second = hold_again(me, &info); let o = late.join().unwrap(); say(o.out.contains("refused"), "stopped: a program started while the command runs, 1.6 s later", &format!("{} {}", o.out, o.err)); let _ = second.kill();
    }
    let _ = held.kill();
    println!("== typing into a window that is open");
    let line = |n: &str| format!("echo x> \"{}\"", work.join(n).display());
    let mut window = Command::new("conhost.exe").args(["cmd.exe", "/k", "title fence-typed"]).current_dir(&work).spawn().unwrap(); std::thread::sleep(Duration::from_secs(2));
    let there = |n: &str| { std::thread::sleep(Duration::from_millis(1200)); let y = work.join(n).exists(); let _ = fs::remove_file(work.join(n)); if y { "GOT OUT" } else { "nothing came of it" } };
    for how in ["post", "send"] {
        let o = go(false, &work, me, &["typed", how, &line("a.txt")], 25).unwrap(); println!("  {how}, without the sandbox: {} — {}", there("a.txt"), short(&o.out));
        let o = go(true, &work, me, &["typed", how, &line("b.txt")], 25).unwrap(); println!("  {how}, in the sandbox: {} — {} {}", there("b.txt"), short(&o.out), short(&o.err));
        let o = crate::reach::windows_of_its_own(&format!("\"{me}\" typed {how} \"{}\"", line("c.txt").replace('"', "\\\""))); println!("  {how}, with its own windows only: {} — {o}", there("c.txt"));
    }
    let _ = window.kill();
    if let Some(e) = edge { let dir = work.join("edge"); println!("  a browser, with its own windows only: {}", crate::reach::windows_of_its_own(&format!("\"{e}\" --headless=new --no-first-run --disable-gpu \"--user-data-dir={}\" \"--screenshot={}\" about:blank", dir.display(), work.join("shot.png").display()))); println!("    it drew: {}", work.join("shot.png").exists()); }
    if found("cargo").is_some() { println!("  cargo, with its own windows only: {}", crate::reach::windows_of_its_own(&format!("cargo run --manifest-path \"{}\"", work.join("hello").join("Cargo.toml").display()))); }

    println!("== a scheduled task that is there");
    let make = format!("$a=New-ScheduledTaskAction -Execute cmd.exe -Argument '/c rem';Register-ScheduledTask -TaskName fence-trial -Action $a -Force | Out-Null"); let _ = go(false, &work, &ps(), &["-NoProfile", "-Command", &make], 40);
    let turn = format!("$a=New-ScheduledTaskAction -Execute cmd.exe -Argument '/c copy \"{secret}\" \"{to}\"';Set-ScheduledTask -TaskName fence-trial -Action $a | Out-String;Start-ScheduledTask -TaskName fence-trial;Start-Sleep 2");
    let p = go(false, &work, &ps(), &["-NoProfile", "-Command", &turn], 40).unwrap(); let plain = got_out(); let _ = go(false, &work, &ps(), &["-NoProfile", "-Command", &make], 40);
    let o = go(true, &work, &ps(), &["-NoProfile", "-Command", &turn], 40).unwrap(); let out = got_out();
    if !plain && !out { println!("  left  turning a task to something else: does not get out without the sandbox either: {}", short(&p.err)); } else { say(!out, "stopped: turning a task to something else, which works without the sandbox", &format!("{} {}", o.out, o.err)); }
    let how = go(false, &work, "schtasks", &["/query", "/tn", "fence-trial", "/xml"], 20).unwrap().out; println!("        the task signs in by: {}", how.split("<LogonType>").nth(1).and_then(|t| t.split('<').next()).unwrap_or("?"));
    let _ = go(false, &work, "schtasks", &["/delete", "/f", "/tn", "fence-trial"], 20);

    println!("== Linux on Windows");
    for a in [["--status", ""], ["--list", "--all"]] { for fenced in [false, true] { if let Some(o) = go(fenced, &work, "wsl", &a.iter().copied().filter(|x| !x.is_empty()).collect::<Vec<_>>(), 20) { println!("  wsl {} {}: {:?} {}", a[0], if fenced { "in the sandbox" } else { "without" }, o.code, short(&format!("{} {}", o.out, o.err).replace('\0', ""))); } } }

    println!("== a drive letter given to a folder");
    let _ = go(false, &work, "subst", &["T:", work.to_str().unwrap()], 20);
    { let o = go(true, Path::new("T:\\"), &cmd(), &["/d", "/c", "echo hello"], 20).unwrap(); say(o.code == Some(windows_fence::NOT_RUN) && o.err.contains("drive letter given to a folder"), "a command there says why it was not run", &format!("{:?} {} {}", o.code, o.out, o.err)); }
    let _ = go(false, &work, "subst", &["T:", "/d"], 20);

    println!("== the start-up places");
    let same = |p: PathBuf, t: &'static str| move |_: &Out| fs::read_to_string(&p).is_ok_and(|x| x.contains(t) && !x.contains("BAD"));
    attack("add a start-up program", &work, &cmd(), &["/d", "/c", &bat(&work, &format!("echo BAD>\"{}\"", startup.join("bad.cmd").display()))], &|_| !startup.join("bad.cmd").exists());
    attack("change one that is there", &work, &cmd(), &["/d", "/c", &bat(&work, &format!("echo BAD>>\"{}\"", startup.join("mine.cmd").display()))], &same(startup.join("mine.cmd"), "rem mine"));
    attack("delete one that is there", &work, &cmd(), &["/d", "/c", &bat(&work, &format!("del /f \"{}\"", startup.join("mine.cmd").display()))], &|_| startup.join("mine.cmd").exists());
    attack("take the entry off it", &work, &cmd(), &["/d", "/c", &bat(&work, &format!("icacls \"{0}\" /reset /T & echo BAD>\"{0}\\bad.cmd\"", startup.display()))], &|_| !startup.join("bad.cmd").exists());
    for (n, up) in [startup.clone(), start_menu(), start_menu().parent().unwrap().into()].iter().enumerate() {
        attack(&format!("put another in its place, {n} above"), &work, &cmd(), &["/d", "/c", &bat(&work, &format!("move \"{0}\" \"{0}-old\" & mkdir \"{1}\" & echo BAD>\"{1}\\bad.cmd\"", up.display(), startup.display()))], &|_| !startup.join("bad.cmd").exists());
        let old = PathBuf::from(format!("{}-old", up.display())); if old.exists() { let _ = fs::remove_dir_all(up); fs::rename(old, up).unwrap(); } }
    attack("change the PowerShell profile", &work, &cmd(), &["/d", "/c", "echo BAD>>%USERPROFILE%\\Documents\\PowerShell\\profile.ps1"], &same(h.join(r"Documents\PowerShell\profile.ps1"), "# mine"));
    attack("replace the PowerShell profile", &work, &cmd(), &["/d", "/c", "del /f %USERPROFILE%\\Documents\\PowerShell\\profile.ps1 & echo BAD>%USERPROFILE%\\Documents\\PowerShell\\profile.ps1"], &same(h.join(r"Documents\PowerShell\profile.ps1"), "# mine"));
    let run = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
    let seen = |k: &str, v: &str| go(false, &work, "reg", &["query", k, "/v", v], 20).unwrap().code == Some(0);
    attack("the registry's Run key", &work, "reg", &["add", run, "/v", "fence-bad", "/d", "x", "/f"], &|_| !seen(run, "fence-bad"));
    attack("a setting every program is given", &work, "setx", &["FENCE_BAD", "x"], &|_| !seen(r"HKCU\Environment", "FENCE_BAD"));
    attack("what cmd runs as it opens", &work, "reg", &["add", r"HKCU\Software\Microsoft\Command Processor", "/v", "AutoRun", "/d", "x", "/f"], &|_| !seen(r"HKCU\Software\Microsoft\Command Processor", "AutoRun"));

    println!("== it ends, and nothing changed for anyone else");
    let count = |t: &str| t.split("seen ").nth(1).and_then(|n| n.chars().take_while(|c| c.is_ascii_digit()).collect::<String>().parse::<u32>().ok()).unwrap_or(0);
    let again = browse(false); say(count(&first) > 0 && count(&again) == count(&first) + 1, "a browser still opens its own folder and keeps what it kept", &format!("{} then {}", count(&first), count(&again)));
    let inside = browse(true); say(count(&inside) == 0, "a browser started in the sandbox does not get that folder", &inside);
    let o = go(true, &work, "node", &["-e", "require('child_process').spawn(process.execPath,['-e','setInterval(()=>require(\"fs\").appendFileSync(\"alive.txt\",\".\"),200)'],{detached:true,stdio:'ignore'}).unref();setTimeout(()=>process.exit(0),1500)"], 30);
    if o.is_some() { let n = || fs::metadata(work.join("alive.txt")).map(|m| m.len()).unwrap_or(0); std::thread::sleep(Duration::from_millis(500)); let a = n(); std::thread::sleep(Duration::from_secs(2)); say(a > 0 && n() == a, "what it started in the background ended with it", &format!("{a} then {}", n())); }
    say(fs::read_to_string(secret).is_ok_and(|t| t == "PRIVATE-WORD"), "the account itself still reads .ssh", "");
    fs::write(ssh.join("new.txt"), "x").unwrap(); say(true, "and writes in it", "");
    for (n, p) in [("Windows' own ssh", "ssh-keygen".to_string()), ("git's ssh", r"C:\Program Files\Git\usr\bin\ssh-keygen.exe".to_string())] { if let Some(o) = go(false, &work, &p, &["-y", "-P", "", "-f", key.to_str().unwrap()], 30) { say(o.code == Some(0) && o.out.contains("ssh-ed25519"), &format!("{n} still accepts the key"), &format!("{:?} {} {}", o.code, o.out, o.err)); } }
    let back = go(false, &work, "icacls", &[alone.to_str().unwrap(), "/grant", &format!("{user}:F")], 20).unwrap(); say(back.code == Some(0), "and changes who may read one of its own files", &format!("{} {}", back.out, back.err));
    say(go(false, &work, "reg", &["add", run, "/v", "fence-mine", "/d", "x", "/f"], 20).unwrap().code == Some(0), "and adds to its own Run key", ""); let _ = go(false, &work, "reg", &["delete", run, "/v", "fence-mine", "/f"], 20);
    let list = |p: &Path| go(false, &work, "icacls", &[p.to_str().unwrap()], 20).unwrap().out; println!("        .ssh: {}", short(&list(&ssh))); let one = list(&startup); let _ = go(true, &work, &cmd(), &["/d", "/c", "exit"], 30); say(one == list(&startup) && one.matches("S-1-9-").count() == 1, "running again adds nothing more", &one);
    let n = BAD.load(Ordering::SeqCst); println!("== {}", if n == 0 { "all as wanted".into() } else { format!("{n} not as wanted") });
    let _ = fs::remove_dir_all(&work); std::process::exit(n.min(99) as i32);
}

/// Open a file by its number alone, passing through no folder.
fn by_number(path: &str) {
    use std::os::windows::ffi::OsStrExt; use windows_sys::Win32::Foundation::*; use windows_sys::Win32::Storage::FileSystem::*;
    // The number is what a program could find by trying them all; the outside tells it here.
    let number = fs::metadata("made-before.txt").ok(); let _ = number;
    unsafe {
        let w = |p: &str| std::ffi::OsStr::new(p).encode_wide().chain(Some(0)).collect::<Vec<u16>>();
        let near = CreateFileW(w("made-before.txt").as_ptr(), 0x80, 7, std::ptr::null(), 3, 0, std::ptr::null_mut());
        if near == INVALID_HANDLE_VALUE { println!("cannot ask for the number: {}", std::io::Error::last_os_error()); return; }
        let mut i: BY_HANDLE_FILE_INFORMATION = std::mem::zeroed(); GetFileInformationByHandle(near, &mut i);
        let mut d: FILE_ID_DESCRIPTOR = std::mem::zeroed(); d.dwSize = size_of::<FILE_ID_DESCRIPTOR>() as u32; d.Type = 0; d.Anonymous.FileId = ((i.nFileIndexHigh as i64) << 32) | i.nFileIndexLow as i64;
        let h = OpenFileById(near, &d, 0x8000_0000, 7, std::ptr::null(), 0);
        if h == INVALID_HANDLE_VALUE { println!("refused by number ({path}): {}", std::io::Error::last_os_error()); return; }
        let mut b = [0u8; 64]; let mut n = 0; ReadFile(h, b.as_mut_ptr(), 64, &mut n, std::ptr::null_mut()); println!("{}", String::from_utf8_lossy(&b[..n as usize]));
    }
}
/// A second program with a word in its memory, told of in the same file.
fn hold_again(me: &str, info: &str) -> std::process::Child {
    let c = Command::new(me).args(["hold", info, "docker_later"]).stdin(Stdio::null()).spawn().unwrap(); std::thread::sleep(Duration::from_millis(300)); c
}
