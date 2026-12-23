// ==============================================================
// The system sandbox around the agent's commands, on Windows
//
// agent_sandbox.rs says what the sandbox is for. Here it is made of a
// restricted copy of the account's own access: Windows then asks twice before
// it lets a program near anything, once for the account and once for a mark
// that only the agent's commands carry. The mark is allowed everything the
// account is, except where a place refuses it by name:
//   · the private places cannot be read, written or listed;
//   · the places that start a program by themselves can be read, not written.
// Nothing else carries the mark, so nothing changes for any other program.
// The refusals are entries in the access lists of the places and of what is in
// them, made before the first command and looked at again before each one, and
// left there. Something new made in a closed folder is closed as it is made.
//
// The command has no administrator rights, even where the app has, and what it
// started ends with it. It may not ask another program to start or to do
// something for it: neither the desktop's, nor a service's, nor a container's.
// Its network is not closed: Windows lets no ordinary program do that.
//
// WHAT DOES NOT WORK IN IT. Windows makes its own secure connections only for a
// program with the account's whole access. A tool that uses them (.NET, cargo,
// Windows' curl) cannot reach an https address from inside, and says so in
// words the app knows (platform/tauri/outside.js). git can make its own, and is
// told to; Node, Python, Go and Java always do.
//
// HOW IT IS STARTED. A program cannot give another an access list of its own
// choosing through Rust's standard library, so the app starts itself with
// `STAGE_ONE` before the command; that copy closes the places, makes the
// restricted access and starts itself once more inside it with `STAGE_TWO`,
// and that one starts the command, so Rust passes the arguments on.
// ==============================================================
use std::collections::VecDeque;
use std::ffi::{c_void, OsStr, OsString};
use std::io::{Error, Result};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::ptr::{null, null_mut};
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{CloseHandle, LocalFree, ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND, HANDLE, INVALID_HANDLE_VALUE};
use windows_sys::Win32::Security::Authorization::{
    GetSecurityInfo, SetEntriesInAclW, SetSecurityInfo, DENY_ACCESS, EXPLICIT_ACCESS_W, GRANT_ACCESS, SE_FILE_OBJECT, SE_REGISTRY_KEY, TRUSTEE_IS_SID, TRUSTEE_IS_UNKNOWN, TRUSTEE_W,
};
use windows_sys::Win32::Security::{
    CreateRestrictedToken, EqualSid, GetAce, GetTokenInformation, LookupAccountNameW, SetTokenInformation, TokenGroups, TokenIntegrityLevel, TokenOwner, TokenUser, ACCESS_DENIED_ACE, ACL, DACL_SECURITY_INFORMATION,
    DISABLE_MAX_PRIVILEGE, LUA_TOKEN, OWNER_SECURITY_INFORMATION, PSID, SID_AND_ATTRIBUTES, TOKEN_ALL_ACCESS, TOKEN_GROUPS, TOKEN_MANDATORY_LABEL, TOKEN_OWNER, TOKEN_USER,
};
use windows_sys::Win32::Storage::FileSystem::{
    CreateFileW, FILE_FLAG_BACKUP_SEMANTICS, FILE_LIST_DIRECTORY, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
};
use windows_sys::Win32::System::Console::{GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Registry::{RegCloseKey, RegCreateKeyExW, HKEY, HKEY_CURRENT_USER};
use windows_sys::Win32::System::Threading::{
    CreateProcessAsUserW, GetCurrentProcess, GetExitCodeProcess, OpenProcessToken, ResumeThread, TerminateProcess, WaitForSingleObject, CREATE_NO_WINDOW, CREATE_SUSPENDED, INFINITE, PROCESS_INFORMATION,
    STARTF_USESTDHANDLES, STARTUPINFOW,
};

/// Close the places and try the sandbox: ends with 0 when it works here.
pub const PREPARE: &str = "--agent-command-prepare";
pub const STAGE_ONE: &str = "--agent-command";
const STAGE_TWO: &str = "--agent-command-inside";
/// What the command's result is when the sandbox could not be made, so it was not run.
pub const NOT_RUN: i32 = 125;

const READ_CONTROL: u32 = 0x0002_0000;
const WRITE_DAC: u32 = 0x0004_0000;
/// A right that stands for nothing on a file, a folder or a registry key.
const NOTHING: u32 = 0x0400;
/// Every right there is to a file or a folder.
const EVERYTHING: u32 = 0x001F_01FF;
/// Every right that changes a file or a folder: data, names, attributes, the list itself, its owner.
const CHANGES: u32 = 0x0001_0000 | WRITE_DAC | 0x0008_0000 | 0x0002 | 0x0004 | 0x0010 | 0x0040 | 0x0100;
/// The same for a registry key: set a value, make a key or a link in it, delete it, its list, its owner.
const KEY_CHANGES: u32 = 0x0001_0000 | WRITE_DAC | 0x0008_0000 | 0x0002 | 0x0004 | 0x0020;

/// An account name in the form Windows keeps one.
#[repr(C)]
struct Sid<const N: usize> {
    revision: u8,
    count: u8,
    authority: [u8; 6],
    parts: [u32; N],
}
/// The mark. The number range is the one for names a program gives itself, so
/// Windows looks for it nowhere else.
static MARK: Sid<5> = Sid { revision: 1, count: 5, authority: [0, 0, 0, 0, 0, 9], parts: [1212240712, 1668444532, 1482645607, 1701733236, 1] };
/// "Whoever owns it": where a list names this, even to refuse it `NOTHING`,
/// owning a place no longer gives the right to change its list by itself. The
/// owner is then given that right by name, which the mark is refused first.
static OWNER: Sid<1> = Sid { revision: 1, count: 1, authority: [0, 0, 0, 0, 0, 3], parts: [4] };
/// "Whoever sits at the computer": what lets a program have another one started.
static INTERACTIVE: Sid<1> = Sid { revision: 1, count: 1, authority: [0, 0, 0, 0, 0, 5], parts: [4] };
static ADMINISTRATORS: Sid<2> = Sid { revision: 1, count: 2, authority: [0, 0, 0, 0, 0, 5], parts: [32, 544] };
/// The trust an ordinary program has.
static MEDIUM: Sid<1> = Sid { revision: 1, count: 1, authority: [0, 0, 0, 0, 0, 16], parts: [8192] };

fn psid<const N: usize>(sid: &'static Sid<N>) -> PSID {
    sid as *const Sid<N> as PSID
}

struct Open(HANDLE);
impl Drop for Open {
    fn drop(&mut self) {
        unsafe { CloseHandle(self.0) };
    }
}

fn wide(text: &OsStr) -> Vec<u16> {
    text.encode_wide().chain(Some(0)).collect()
}
fn ok(done: i32) -> Result<()> {
    if done == 0 { Err(Error::last_os_error()) } else { Ok(()) }
}
fn no_error(code: u32) -> Result<()> {
    if code == 0 { Ok(()) } else { Err(Error::from_raw_os_error(code as i32)) }
}

fn entry(sid: PSID, mode: i32, rights: u32, below: u32) -> EXPLICIT_ACCESS_W {
    EXPLICIT_ACCESS_W {
        grfAccessPermissions: rights,
        grfAccessMode: mode,
        grfInheritance: below,
        Trustee: TRUSTEE_W { pMultipleTrustee: null_mut(), MultipleTrusteeOperation: 0, TrusteeForm: TRUSTEE_IS_SID, TrusteeType: TRUSTEE_IS_UNKNOWN, ptstrName: sid as *mut u16 },
    }
}

/// Whether the list refuses the mark `rights` before it allows anyone anything,
/// and passes that on if `below` says so. Windows reads a list from the top.
unsafe fn refuses(list: *const ACL, rights: u32, below: u32) -> bool {
    for n in 0..u32::from((*list).AceCount) {
        let mut at: *mut c_void = null_mut();
        if GetAce(list, n, &mut at) == 0 {
            return false;
        }
        let ace = &*(at as *const ACCESS_DENIED_ACE);
        let flags = u32::from(ace.Header.AceFlags);
        // 8: an entry that is only passed on.
        if flags & 8 != 0 {
            continue;
        }
        if ace.Header.AceType != 1 {
            return false;
        }
        if ace.Mask & rights == rights && flags & below == below && EqualSid(&ace.SidStart as *const u32 as PSID, psid(&MARK)) != 0 {
            return true;
        }
    }
    false
}

/// Refuse the mark `rights` to one open file, folder or registry key, unless it
/// is refused already. `below` passes it on: 2 to the folders or keys in it, 1
/// to the files.
unsafe fn refuse(place: HANDLE, kind: i32, rights: u32, below: u32) -> Result<()> {
    let (mut list, mut owner, mut whole): (*mut ACL, PSID, _) = (null_mut(), null_mut(), null_mut());
    no_error(GetSecurityInfo(place, kind, DACL_SECURITY_INFORMATION | OWNER_SECURITY_INFORMATION, &mut owner, null_mut(), &mut list, null_mut(), &mut whole))?;
    let done = if list.is_null() {
        Err(Error::other("it has no access list to add to"))
    } else if refuses(list, rights, below) {
        Ok(())
    } else {
        let entries = [entry(psid(&MARK), DENY_ACCESS, rights, below), entry(psid(&OWNER), DENY_ACCESS, NOTHING, below), entry(owner, GRANT_ACCESS, READ_CONTROL | WRITE_DAC, below)];
        let mut new: *mut ACL = null_mut();
        no_error(SetEntriesInAclW(entries.len() as u32, entries.as_ptr(), list, &mut new)).and_then(|_| {
            let set = no_error(SetSecurityInfo(place, kind, DACL_SECURITY_INFORMATION, null_mut(), null_mut(), new, null()));
            LocalFree(new as _);
            set
        })
    };
    LocalFree(whole as _);
    done
}

/// Open a file or folder, or None where there is none.
fn open(path: &Path, access: u32, share: u32) -> Result<Option<Open>> {
    let h = unsafe { CreateFileW(wide(path.as_os_str()).as_ptr(), access, share, null(), OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, null_mut()) };
    if h != INVALID_HANDLE_VALUE {
        return Ok(Some(Open(h)));
    }
    let why = Error::last_os_error();
    match why.raw_os_error().map(|n| n as u32) {
        Some(ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND) => Ok(None),
        _ => Err(why),
    }
}

/// What a command may not reach, on this computer.
#[derive(Default)]
pub struct Places {
    /// Files and folders that are neither read nor written.
    pub private: Vec<PathBuf>,
    /// Files and folders that are read, never written, nor anything in them.
    pub start_up: Vec<PathBuf>,
    /// The same, for keys of the account's part of the registry.
    pub start_up_keys: Vec<&'static str>,
}

/// How much of what is in the closed folders is looked at before a command: a
/// browser's folder holds tens of thousands of files, all of them looked at
/// once, by `prepare`, when the app starts.
const A_LOOK: usize = 300;
const PREPARE_MOST: Duration = Duration::from_secs(40);

/// Refuse the mark `rights` to a file or a folder and to what is in it, looking
/// at `most` of them. What is passed on by a folder does not reach a file that
/// takes nothing from it, or that has an entry of its own allowing someone, so
/// each is looked at. A link is closed at what it leads to, by the first one.
/// A file in it whose list the account may not change is left as it is: its
/// folder is closed all the same.
fn close_one(place: &Path, rights: u32, most: usize, until: Instant) -> Result<()> {
    let mut left = most;
    let mut waiting = VecDeque::from([place.to_path_buf()]);
    while let Some(at) = waiting.pop_front() {
        let folder = at.is_dir();
        let closed = open(&at, READ_CONTROL | WRITE_DAC, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE).and_then(|h| match h {
            Some(h) => unsafe { refuse(h.0, SE_FILE_OBJECT, rights, if folder { 3 } else { 0 }) },
            None => Ok(()),
        });
        if at == place {
            closed?;
        }
        if !folder || left == 0 || Instant::now() > until {
            continue;
        }
        for e in std::fs::read_dir(&at).into_iter().flatten().flatten() {
            if left == 0 {
                break;
            }
            left -= 1;
            // What a link in it leads to is somewhere else, and not this place.
            if e.file_type().is_ok_and(|t| !t.is_symlink()) {
                waiting.push_back(e.path());
            }
        }
    }
    Ok(())
}

impl Places {
    /// Close every one that is there. What is returned keeps the start-up
    /// places where they are for as long as it is held: a folder with something
    /// open in it cannot be renamed, so another cannot be put in its place.
    fn close(&self, most: usize) -> Result<Vec<Open>> {
        let said = |p: &Path, e: Error| Error::other(format!("{}: {e}", p.display()));
        let until = Instant::now() + PREPARE_MOST;
        for p in &self.private {
            close_one(p, EVERYTHING, most, until).map_err(|e| said(p, e))?;
        }
        let mut held = Vec::new();
        for p in &self.start_up {
            close_one(p, CHANGES, most, until).map_err(|e| said(p, e))?;
            held.extend(open(p, FILE_LIST_DIRECTORY, FILE_SHARE_READ | FILE_SHARE_WRITE).map_err(|e| said(p, e))?);
        }
        for key in &self.start_up_keys {
            let mut at: HKEY = null_mut();
            let opened = unsafe { RegCreateKeyExW(HKEY_CURRENT_USER, wide(OsStr::new(key)).as_ptr(), 0, null(), 0, READ_CONTROL | WRITE_DAC, null(), &mut at, null_mut()) };
            let done = no_error(opened).and_then(|_| {
                let r = unsafe { refuse(at, SE_REGISTRY_KEY, KEY_CHANGES, 2) };
                unsafe { RegCloseKey(at) };
                r
            });
            done.map_err(|e| said(Path::new(key), e))?;
        }
        Ok(held)
    }
}

/// What a token holds of one kind, in memory laid out as Windows wants it.
unsafe fn about(token: HANDLE, what: i32) -> Result<Vec<u64>> {
    let mut size = 0;
    GetTokenInformation(token, what, null_mut(), 0, &mut size);
    let mut held = vec![0u64; (size as usize).div_ceil(8).max(1)];
    ok(GetTokenInformation(token, what, held.as_mut_ptr().cast(), (held.len() * 8) as u32, &mut size))?;
    Ok(held)
}

/// A group of this computer's by its name, if there is one.
fn local_group(name: &str) -> Option<Vec<u64>> {
    let mut full = std::env::var_os("COMPUTERNAME")?;
    full.push("\\");
    full.push(name);
    let (mut sid, mut domain, mut kind) = (vec![0u64; 9], [0u16; 256], 0);
    let (mut size, mut length) = ((sid.len() * 8) as u32, domain.len() as u32);
    let found = unsafe { LookupAccountNameW(null(), wide(&full).as_ptr(), sid.as_mut_ptr().cast(), &mut size, domain.as_mut_ptr(), &mut length, &mut kind) };
    (found != 0).then_some(sid)
}

/// The account's own access, asked a second time for the mark (see the top).
unsafe fn restricted() -> Result<Open> {
    let mut mine: HANDLE = null_mut();
    ok(OpenProcessToken(GetCurrentProcess(), TOKEN_ALL_ACCESS, &mut mine))?;
    let mine = Open(mine);
    let user = about(mine.0, TokenUser)?;
    let user = (*(user.as_ptr() as *const TOKEN_USER)).User.Sid;
    let groups = about(mine.0, TokenGroups)?;
    let groups = &*(groups.as_ptr() as *const TOKEN_GROUPS);
    let groups = std::slice::from_raw_parts(groups.Groups.as_ptr(), groups.GroupCount as usize);
    // Being one of these no longer lets it do anything.
    let docker = local_group("docker-users");
    let not: Vec<PSID> = [psid(&ADMINISTRATORS), psid(&INTERACTIVE)].into_iter().chain(docker.as_ref().map(|d| d.as_ptr() as PSID)).collect();
    // 0x10: only ever counts against it. 0x20: how trusted it is, not who it is.
    let mut also: Vec<SID_AND_ATTRIBUTES> = [user, psid(&MARK)].iter().map(|s| SID_AND_ATTRIBUTES { Sid: *s, Attributes: 0 }).collect();
    also.extend(groups.iter().filter(|g| g.Attributes & 0x30 == 0 && not.iter().all(|n| EqualSid(g.Sid, *n) == 0)).map(|g| SID_AND_ATTRIBUTES { Sid: g.Sid, Attributes: 0 }));
    let not: Vec<SID_AND_ATTRIBUTES> = not.iter().map(|n| SID_AND_ATTRIBUTES { Sid: *n, Attributes: 0 }).collect();
    let mut new: HANDLE = null_mut();
    ok(CreateRestrictedToken(mine.0, DISABLE_MAX_PRIVILEGE | LUA_TOKEN, not.len() as u32, not.as_ptr(), 0, null(), also.len() as u32, also.as_ptr(), &mut new))?;
    let new = Open(new);
    let owner = TOKEN_OWNER { Owner: user };
    ok(SetTokenInformation(new.0, TokenOwner, (&owner as *const TOKEN_OWNER).cast(), size_of::<TOKEN_OWNER>() as u32))?;
    // Started by an administrator, it would still be trusted as one.
    let trust = about(new.0, TokenIntegrityLevel)?;
    let trust = &*((*(trust.as_ptr() as *const TOKEN_MANDATORY_LABEL)).Label.Sid as *const Sid<1>);
    if trust.parts[0] > MEDIUM.parts[0] {
        let label = TOKEN_MANDATORY_LABEL { Label: SID_AND_ATTRIBUTES { Sid: psid(&MEDIUM), Attributes: 0x20 } };
        ok(SetTokenInformation(new.0, TokenIntegrityLevel, (&label as *const TOKEN_MANDATORY_LABEL).cast(), size_of::<TOKEN_MANDATORY_LABEL>() as u32))?;
    }
    Ok(new)
}

/// One argument as a Rust program reads it back.
fn quoted(arg: &OsStr, line: &mut Vec<u16>) {
    if !line.is_empty() {
        line.push(b' '.into());
    }
    line.push(b'"'.into());
    let mut slashes = 0;
    for c in arg.encode_wide() {
        if c == u16::from(b'\\') {
            slashes += 1;
        } else {
            if c == u16::from(b'"') {
                line.extend(std::iter::repeat_n(u16::from(b'\\'), slashes + 1));
            }
            slashes = 0;
        }
        line.push(c);
    }
    line.extend(std::iter::repeat_n(u16::from(b'\\'), slashes));
    line.push(b'"'.into());
}

/// Close the places, and run `command` with the restricted access until it ends.
fn stage_one(places: &Places, most: usize, command: &[OsString]) -> Result<i32> {
    let _held = places.close(most)?;
    let me = std::env::current_exe()?;
    let mut line = Vec::new();
    for a in [me.as_os_str(), OsStr::new(STAGE_TWO)].into_iter().chain(command.iter().map(|a| a.as_os_str())) {
        quoted(a, &mut line);
    }
    line.push(0);
    unsafe {
        let token = restricted()?;
        let job = Open(CreateJobObjectW(null(), null()));
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        ok(SetInformationJobObject(job.0, JobObjectExtendedLimitInformation, (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(), size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32))?;
        let mut start: STARTUPINFOW = std::mem::zeroed();
        start.cb = size_of::<STARTUPINFOW>() as u32;
        start.dwFlags = STARTF_USESTDHANDLES;
        (start.hStdInput, start.hStdOutput, start.hStdError) = (GetStdHandle(STD_INPUT_HANDLE), GetStdHandle(STD_OUTPUT_HANDLE), GetStdHandle(STD_ERROR_HANDLE));
        let mut made: PROCESS_INFORMATION = std::mem::zeroed();
        ok(CreateProcessAsUserW(token.0, wide(me.as_os_str()).as_ptr(), line.as_mut_ptr(), null(), null(), 1, CREATE_SUSPENDED | CREATE_NO_WINDOW, null(), null(), &start, &mut made))?;
        let (process, thread) = (Open(made.hProcess), Open(made.hThread));
        if let Err(e) = ok(AssignProcessToJobObject(job.0, process.0)) {
            TerminateProcess(process.0, NOT_RUN as u32);
            return Err(e);
        }
        ResumeThread(thread.0);
        WaitForSingleObject(process.0, INFINITE);
        let mut code = 0;
        ok(GetExitCodeProcess(process.0, &mut code))?;
        Ok(code as i32)
    }
}

/// Close every place, all of it, and try the sandbox on two files made for it:
/// 0 when a command in it reads the one and not the other.
fn prepare(mut places: Places) -> Result<i32> {
    let folder = std::env::temp_dir().join(format!("hashcortx-try-{}", std::process::id()));
    let tried = (|| {
        std::fs::create_dir_all(folder.join("closed"))?;
        std::fs::write(folder.join("open.txt"), "open")?;
        std::fs::write(folder.join("closed").join("in.txt"), "closed")?;
        std::env::set_current_dir(&folder)?;
        places.private.push(folder.join("closed"));
        let line = "type open.txt >nul && (type closed\\in.txt >nul 2>&1 && exit 5 || exit 7) || exit 6";
        stage_one(&places, usize::MAX, &["cmd", "/d", "/c", line].map(OsString::from))
    })();
    let _ = std::env::set_current_dir(std::env::temp_dir());
    let _ = std::fs::remove_dir_all(&folder);
    tried.map(|code| if code == 7 { 0 } else { NOT_RUN })
}

/// Inside: start the command, and end as it ends.
fn stage_two(command: &[OsString]) -> Result<i32> {
    let program = command.first().ok_or_else(|| Error::other("no command was given"))?;
    let ended = Command::new(program).args(&command[1..]).creation_flags(CREATE_NO_WINDOW).status();
    Ok(ended.map_err(|e| Error::new(e.kind(), format!("{}: {e}", program.to_string_lossy())))?.code().unwrap_or(-1))
}

/// When this copy of the app was started to run a command, run it: what to end with.
pub fn mode(places: impl FnOnce() -> Places) -> Option<i32> {
    let args: Vec<OsString> = std::env::args_os().skip(1).collect();
    let (first, rest) = args.split_first()?;
    let ended = match first.to_str()? {
        PREPARE => prepare(places()).map_err(|e| e.to_string()),
        STAGE_ONE => stage_one(&places(), A_LOOK, rest).map_err(|e| format!("The sandbox could not be made, so the command was not run. {e}")),
        STAGE_TWO => stage_two(rest).map_err(|e| e.to_string()),
        _ => return None,
    };
    Some(ended.unwrap_or_else(|why| {
        eprintln!("{why}");
        NOT_RUN
    }))
}

/// A `Command` that runs `program` in the sandbox, through the app at `app`.
pub fn command(app: &Path, program: &str) -> Command {
    let mut c = Command::new(app);
    c.arg(STAGE_ONE).arg(program);
    // git's own secure connections, in place of Windows' (see the top).
    c.env("GIT_CONFIG_COUNT", "1").env("GIT_CONFIG_KEY_0", "http.sslBackend").env("GIT_CONFIG_VALUE_0", "openssl");
    c
}
