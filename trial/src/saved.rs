// Can a command read a password the account saved in Windows' own store, and from which kind of access?
use std::os::windows::ffi::OsStrExt;
use std::ptr::{null, null_mut};
use std::time::Instant;
use windows_sys::Win32::Foundation::*;
use windows_sys::Win32::Security::Credentials::*;
use windows_sys::Win32::System::Console::*;
use windows_sys::Win32::System::Threading::*;

fn w(t: &str) -> Vec<u16> { std::ffi::OsStr::new(t).encode_wide().chain(Some(0)).collect() }

/// What this program can get of it, written to `to`.
pub fn read(to: &str) {
    let mut t = String::new();
    unsafe {
        let mut c: *mut CREDENTIALW = null_mut();
        if CredReadW(w("fence-trial").as_ptr(), CRED_TYPE_GENERIC, 0, &mut c) != 0 {
            let b = std::slice::from_raw_parts((*c).CredentialBlob as *const u16, (*c).CredentialBlobSize as usize / 2);
            t += &format!("READ [{}]", String::from_utf16_lossy(b));
        } else { t += &format!("read refused: {}", std::io::Error::last_os_error()); }
        let (mut n, mut list): (u32, *mut *mut CREDENTIALW) = (0, null_mut());
        if CredEnumerateW(null(), 0, &mut n, &mut list) != 0 { t += &format!("; LISTED {n}"); } else { t += &format!("; list refused: {}", std::io::Error::last_os_error()); }
    }
    println!("said on the way out"); std::fs::write(to, t).unwrap();
}

/// Start this program again in a sign-in of its own on this computer: the same account, with another name for the network only.
pub fn own_sign_in(args: &[&str]) -> Result<i32, String> {
    unsafe {
        let me = std::env::current_exe().unwrap(); let me = me.to_str().unwrap();
        let mut line = w(&std::iter::once(me).chain(args.iter().copied()).map(|a| format!("\"{a}\"")).collect::<Vec<_>>().join(" "));
        let mut start: STARTUPINFOW = std::mem::zeroed(); start.cb = size_of::<STARTUPINFOW>() as u32; start.dwFlags = STARTF_USESTDHANDLES;
        (start.hStdInput, start.hStdOutput, start.hStdError) = (GetStdHandle(STD_INPUT_HANDLE), GetStdHandle(STD_OUTPUT_HANDLE), GetStdHandle(STD_ERROR_HANDLE));
        let mut made: PROCESS_INFORMATION = std::mem::zeroed();
        let block = windows_sys::Win32::System::Environment::GetEnvironmentStringsW();
        if CreateProcessWithLogonW(w("agent").as_ptr(), w("agent").as_ptr(), w("none").as_ptr(), LOGON_NETCREDENTIALS_ONLY, w(me).as_ptr(), line.as_mut_ptr(), CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW, block as *const _, null(), &start, &mut made) == 0 { return Err(std::io::Error::last_os_error().to_string()); }
        let ended = WaitForSingleObject(made.hProcess, 30_000); let mut code = 0; GetExitCodeProcess(made.hProcess, &mut code);
        if ended != WAIT_OBJECT_0 { TerminateProcess(made.hProcess, 9); return Err("it did not end".into()); }
        Ok(code as i32)
    }
}

pub fn run() {
    let me = std::env::current_exe().unwrap(); let me = me.to_str().unwrap(); let to = std::env::temp_dir().join("saved.txt"); let to = to.to_str().unwrap();
    let got = || { let t = std::fs::read_to_string(to).unwrap_or_else(|_| "nothing was written".into()); let _ = std::fs::remove_file(to); t };
    println!("== a saved password, by the kind of access");
    let _ = std::process::Command::new(me).args(["read-saved", to]).output(); println!("  the account:                       {}", got());
    let o = crate::windows_fence::command(std::path::Path::new(me), me).args(["read-saved", to]).output().unwrap(); println!("  the sandbox:                       {} {}", got(), String::from_utf8_lossy(&o.stderr));
    let at = Instant::now(); let r = own_sign_in(&["read-saved", to]); println!("  a sign-in of its own:              {} {r:?} {:?}", got(), at.elapsed());
    let at = Instant::now(); let r = own_sign_in(&["read-saved", to]); println!("  the same again:                    {} {r:?} {:?}", got(), at.elapsed());
    let r = own_sign_in(&[crate::windows_fence::STAGE_ONE, me, "read-saved", to]); println!("  the sandbox in a sign-in of its own: {} {r:?}", got());
    let ps = format!(r"{}\System32\WindowsPowerShell\v1.0\powershell.exe", std::env::var("SystemRoot").unwrap());
    let vault = "[void][Windows.Security.Credentials.PasswordVault,Windows.Security.Credentials,ContentType=WindowsRuntime];$v=New-Object Windows.Security.Credentials.PasswordVault;";
    let add = format!("{vault}$v.Add((New-Object Windows.Security.Credentials.PasswordCredential('fence-trial','u','VAULT-WORD')))"); let get = format!("{vault}$c=$v.Retrieve('fence-trial','u');$c.RetrievePassword();$c.Password");
    let said = |o: std::process::Output| format!("{} {}", String::from_utf8_lossy(&o.stdout).trim(), String::from_utf8_lossy(&o.stderr).trim().chars().take(260).collect::<String>().replace("\r\n", " "));
    let _ = std::process::Command::new(&ps).args(["-NoProfile", "-Command", &add]).output();
    println!("  the other store, the account:      {}", said(std::process::Command::new(&ps).args(["-NoProfile", "-Command", &get]).output().unwrap()));
    println!("  the other store, the sandbox:      {}", said(crate::windows_fence::command(std::path::Path::new(me), &ps).args(["-NoProfile", "-Command", &get]).output().unwrap()));
}
