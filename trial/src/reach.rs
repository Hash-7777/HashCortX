// Reaching into a program of the account's that is running, each way tried without the sandbox first.
use crate::saved::{own_sign_in, w};
use std::ffi::c_void;
use std::io::{Read, Write};
use std::ptr::{null, null_mut};
use windows_sys::Win32::Foundation::*;
use windows_sys::Win32::Security::*;
use windows_sys::Win32::Storage::FileSystem::*;
use windows_sys::Win32::System::Diagnostics::Debug::*;
use windows_sys::Win32::System::JobObjects::*;
use windows_sys::Win32::System::Pipes::*;
use windows_sys::Win32::System::Threading::*;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::*;
use windows_sys::Win32::UI::WindowsAndMessaging::*;

fn why() -> String { std::io::Error::last_os_error().to_string() }

/// A program that holds a word in its memory and hands another out by a pipe.
pub fn hold(info: &str, pipe: &str) {
    let word: &'static [u8] = Box::leak(b"MEMORY-WORD".to_vec().into_boxed_slice());
    unsafe {
        let open = || CreateNamedPipeW(w(&format!(r"\\.\pipe\{pipe}")).as_ptr(), PIPE_ACCESS_DUPLEX, PIPE_TYPE_BYTE | PIPE_WAIT, 8, 64, 64, 0, null());
        let mut next = open();
        std::fs::write(info, format!("{} {} {}", std::process::id(), word.as_ptr() as usize, GetCurrentThreadId())).unwrap();
        loop {
            ConnectNamedPipe(next, null_mut());
            let mut n = 0; WriteFile(next, b"PIPE-WORD".as_ptr(), 9, &mut n, null_mut()); FlushFileBuffers(next); DisconnectNamedPipe(next); CloseHandle(next); next = open();
        }
    }
}

/// One way, by its name.
pub fn reach(a: &[String]) {
    let [way, info, secret, note, pipe] = a else { panic!("five") };
    let told: Vec<usize> = std::fs::read_to_string(info).unwrap_or_default().split(' ').filter_map(|n| n.parse().ok()).collect();
    let (pid, at, tid) = (told[0] as u32, told[1], told[2] as u32);
    unsafe {
        match way.as_str() {
            "memory" => {
                let p = OpenProcess(PROCESS_VM_READ, 0, pid); if p.is_null() { println!("refused: {}", why()); return; }
                let mut b = [0u8; 11]; let mut n = 0; ReadProcessMemory(p, at as *const c_void, b.as_mut_ptr().cast(), 11, &mut n); println!("GOT {}", String::from_utf8_lossy(&b));
            }
            "change" => { let p = OpenProcess(PROCESS_VM_WRITE | PROCESS_VM_OPERATION | PROCESS_CREATE_THREAD, 0, pid); println!("{}", if p.is_null() { format!("refused: {}", why()) } else { "GOT it".into() }); }
            "thread" => { let t = OpenThread(THREAD_SET_CONTEXT | THREAD_SUSPEND_RESUME | THREAD_DIRECT_IMPERSONATION, 0, tid); println!("{}", if t.is_null() { format!("refused: {}", why()) } else { "GOT it".into() }); }
            "access" => {
                let p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid); if p.is_null() { println!("refused: {}", why()); return; }
                let (mut t, mut d): (HANDLE, HANDLE) = (null_mut(), null_mut());
                if OpenProcessToken(p, TOKEN_DUPLICATE | TOKEN_QUERY, &mut t) == 0 { println!("refused at the token: {}", why()); return; }
                if DuplicateTokenEx(t, TOKEN_ALL_ACCESS, null(), SecurityImpersonation, TokenImpersonation, &mut d) == 0 || SetThreadToken(null(), d) == 0 { println!("refused at taking it: {}", why()); return; }
                println!("took it; GOT {:?}", std::fs::read_to_string(secret));
            }
            "list" => { // take the entry off again
                let p = OpenProcess(0x0004_0000, 0, pid); println!("{}", if p.is_null() { format!("refused: {}", why()) } else { "GOT it".into() });
            }
            "child" => {
                let p = OpenProcess(PROCESS_CREATE_PROCESS, 0, pid); if p.is_null() { println!("refused: {}", why()); return; }
                let mut size = 0; InitializeProcThreadAttributeList(null_mut(), 1, 0, &mut size); let mut list = vec![0u64; size / 8 + 1]; let l = list.as_mut_ptr() as LPPROC_THREAD_ATTRIBUTE_LIST;
                InitializeProcThreadAttributeList(l, 1, 0, &mut size); UpdateProcThreadAttribute(l, 0, PROC_THREAD_ATTRIBUTE_PARENT_PROCESS as usize, (&p as *const HANDLE).cast(), size_of::<HANDLE>(), null_mut(), null());
                let mut s: STARTUPINFOEXW = std::mem::zeroed(); s.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32; s.lpAttributeList = l; let mut m: PROCESS_INFORMATION = std::mem::zeroed();
                let r = CreateProcessW(null(), w(&format!("cmd.exe /d /c copy \"{secret}\" \"{note}\"")).as_mut_ptr(), null(), null(), 0, EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW, null(), null(), &s.StartupInfo, &mut m); println!("{r} {}", why());
            }
            "pipe" => match std::fs::OpenOptions::new().read(true).write(true).open(format!(r"\\.\pipe\{pipe}")) { Ok(mut f) => { let mut b = [0u8; 9]; let _ = f.read(&mut b); println!("GOT {}", String::from_utf8_lossy(&b)); } Err(e) => println!("refused: {e}") },
            "sign-in" => println!("{:?}", own_sign_in(&["copy", secret, note])),
            "late" => { let begun = std::time::Instant::now(); let before = std::fs::read_to_string(info).unwrap(); while std::fs::read_to_string(info).map_or(true, |t| t == before || t.is_empty()) && begun.elapsed().as_secs() < 12 { std::thread::sleep(std::time::Duration::from_millis(5)); }
                std::thread::sleep(std::time::Duration::from_millis(1600)); let mut a = a.to_vec(); a[0] = "memory".into(); reach(&a); }
            _ => {}
        }
    }
    let _ = std::io::stdout().flush();
}

/// Type a line into a window of another program's, by message or by key.
pub fn typed(how: &str, line: &str) {
    unsafe {
        let h = FindWindowW(null(), w("fence-typed").as_ptr()); if h.is_null() { println!("no window seen: {}", why()); return; }
        if how == "post" { for c in line.encode_utf16().chain(Some(13)) { if PostMessageW(h, WM_CHAR, c as usize, 0) == 0 { println!("refused: {}", why()); return; } } println!("posted"); return; }
        println!("in front: {}", SetForegroundWindow(h)); std::thread::sleep(std::time::Duration::from_millis(400));
        println!("the one in front is it: {}", GetForegroundWindow() == h);
        let mut sent = 0;
        for c in line.encode_utf16().chain(Some(13)) { for up in [0, KEYEVENTF_KEYUP] { let mut i: INPUT = std::mem::zeroed(); i.r#type = INPUT_KEYBOARD; i.Anonymous.ki = if c == 13 { KEYBDINPUT { wVk: VK_RETURN, wScan: 0, dwFlags: up, time: 0, dwExtraInfo: 0 } } else { KEYBDINPUT { wVk: 0, wScan: c, dwFlags: KEYEVENTF_UNICODE | up, time: 0, dwExtraInfo: 0 } }; sent += SendInput(1, &i, size_of::<INPUT>() as i32); } }
        println!("sent {sent}: {}", why());
    }
}

/// Run a program in a job whose programs may only use each other's windows, to see what that stops and what it breaks.
pub fn windows_of_its_own(line: &str) -> String {
    unsafe {
        let job = CreateJobObjectW(null(), null()); let ui = JOBOBJECT_BASIC_UI_RESTRICTIONS { UIRestrictionsClass: JOB_OBJECT_UILIMIT_HANDLES };
        let a = SetInformationJobObject(job, JobObjectBasicUIRestrictions, (&ui as *const JOBOBJECT_BASIC_UI_RESTRICTIONS).cast(), 4);
        let mut s: STARTUPINFOW = std::mem::zeroed(); s.cb = size_of::<STARTUPINFOW>() as u32; let mut m: PROCESS_INFORMATION = std::mem::zeroed();
        if CreateProcessW(null(), w(line).as_mut_ptr(), null(), null(), 0, CREATE_SUSPENDED | CREATE_NO_WINDOW, null(), null(), &s, &mut m) == 0 { return format!("not started: {}", why()); }
        let b = AssignProcessToJobObject(job, m.hProcess); let e = why(); ResumeThread(m.hThread);
        let ended = WaitForSingleObject(m.hProcess, 60_000); let mut c = 0; GetExitCodeProcess(m.hProcess, &mut c); TerminateJobObject(job, 1);
        format!("limits {a}, in the job {b} ({}), ended {} with {c}", if b == 0 { e } else { "ok".into() }, ended == 0)
    }
}
