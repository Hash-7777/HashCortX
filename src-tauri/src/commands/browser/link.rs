// ==============================================================
// The private way between the helper and the running app
//
// No network port is opened. On macOS and Linux it is a socket file in
// ~/.hashcortx/browser, a folder only this account can enter, and the file
// itself is this account's only. On Windows it is a named pipe whose access
// list names this account alone, that refuses callers from other computers,
// and that the app makes as the first of its name, so nothing made earlier
// under the same name is used; the helper also checks that the pipe it
// reached is served by a program running as the same account.
//
// One message each way per connection: the helper's request, the app's
// answer, both framed as Chrome frames them (mod.rs read_frame).
// ==============================================================

use std::io;

/// One connection, read and written as a stream.
pub trait Conn: io::Read + io::Write + Send {}
impl<T: io::Read + io::Write + Send> Conn for T {}

#[cfg(unix)]
mod imp {
    use super::Conn;
    use std::io;
    use std::os::unix::net::{UnixListener, UnixStream};
    use std::path::PathBuf;
    use std::time::Duration;

    fn socket() -> Option<PathBuf> {
        Some(super::super::install::link_dir()?.join("link.sock"))
    }

    /// Listens for the helper; calls `each` on its own thread for every connection.
    pub fn serve(each: impl Fn(Box<dyn Conn>) + Send + Sync + 'static) -> io::Result<()> {
        use std::os::unix::fs::PermissionsExt;
        let dir = super::super::install::link_dir().ok_or_else(|| io::Error::other("no home folder"))?;
        crate::security::private_dir::create(&dir)?;
        let path = socket().ok_or_else(|| io::Error::other("no home folder"))?;
        // A socket left by an earlier run of the app is replaced; anything
        // else at that name is not a socket this app made and is left alone.
        if let Ok(meta) = std::fs::symlink_metadata(&path) {
            use std::os::unix::fs::FileTypeExt;
            if !meta.file_type().is_socket() {
                return Err(io::Error::other("something else is where the link belongs"));
            }
            std::fs::remove_file(&path)?;
        }
        let listener = UnixListener::bind(&path)?;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
        let each = std::sync::Arc::new(each);
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let each = each.clone();
                std::thread::spawn(move || {
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
                    each(Box::new(stream));
                });
            }
        });
        Ok(())
    }

    /// The helper's connection to the running app.
    pub fn connect() -> io::Result<Box<dyn Conn>> {
        let path = socket().ok_or_else(|| io::Error::other("no home folder"))?;
        let stream = UnixStream::connect(path)?;
        // Longer than the app's own longest wait (steps.rs ACT_WAIT, POLL_WAIT).
        stream.set_read_timeout(Some(Duration::from_secs(75)))?;
        Ok(Box::new(stream))
    }
}

#[cfg(windows)]
mod imp {
    use super::Conn;
    use std::fs::File;
    use std::io;
    use std::os::windows::io::FromRawHandle;
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, LocalFree, ERROR_PIPE_BUSY, ERROR_PIPE_CONNECTED, GENERIC_READ, GENERIC_WRITE,
        HANDLE, INVALID_HANDLE_VALUE,
    };
    use windows_sys::Win32::Security::Authorization::{
        ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
    };
    use windows_sys::Win32::Security::{EqualSid, GetTokenInformation, TokenUser, SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER};
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, FlushFileBuffers, FILE_FLAG_FIRST_PIPE_INSTANCE, OPEN_EXISTING, PIPE_ACCESS_DUPLEX,
        SECURITY_IDENTIFICATION, SECURITY_SQOS_PRESENT,
    };
    use windows_sys::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, GetNamedPipeServerProcessId, WaitNamedPipeW,
        PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_UNLIMITED_INSTANCES, PIPE_WAIT,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION};

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// A process's account, as its token says, in a buffer that holds the SID.
    fn account_of(process: HANDLE) -> io::Result<Vec<u8>> {
        unsafe {
            let mut token: HANDLE = std::ptr::null_mut();
            if OpenProcessToken(process, TOKEN_QUERY, &mut token) == 0 {
                return Err(io::Error::last_os_error());
            }
            let mut len = 0u32;
            GetTokenInformation(token, TokenUser, std::ptr::null_mut(), 0, &mut len);
            let mut buf = vec![0u8; len.max(64) as usize];
            let ok = GetTokenInformation(token, TokenUser, buf.as_mut_ptr().cast(), buf.len() as u32, &mut len);
            CloseHandle(token);
            if ok == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(buf)
        }
    }

    fn sid_of(buf: &[u8]) -> *mut core::ffi::c_void {
        unsafe { (*(buf.as_ptr() as *const TOKEN_USER)).User.Sid }
    }

    /// This account's id, written out as Windows writes it ("S-1-5-21-...").
    fn my_id() -> io::Result<String> {
        let me = account_of(unsafe { GetCurrentProcess() })?;
        unsafe {
            let mut p: *mut u16 = std::ptr::null_mut();
            if ConvertSidToStringSidW(sid_of(&me), &mut p) == 0 {
                return Err(io::Error::last_os_error());
            }
            let mut n = 0;
            while *p.add(n) != 0 {
                n += 1;
            }
            let s = String::from_utf16_lossy(std::slice::from_raw_parts(p, n));
            LocalFree(p.cast());
            Ok(s)
        }
    }

    /// The pipe's name, with this account's id in it.
    fn name() -> io::Result<Vec<u16>> {
        Ok(wide(&format!(r"\\.\pipe\hashcortx-browser-{}", my_id()?)))
    }

    /// An access list that names this account alone, as the pipe's security.
    fn this_account_only() -> io::Result<*mut core::ffi::c_void> {
        let sddl = wide(&format!("D:P(A;;GA;;;{})", my_id()?));
        let mut sd: *mut core::ffi::c_void = std::ptr::null_mut();
        if unsafe { ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.as_ptr(), SDDL_REVISION_1, &mut sd, std::ptr::null_mut()) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(sd)
    }

    fn attributes(sd: *mut core::ffi::c_void) -> SECURITY_ATTRIBUTES {
        SECURITY_ATTRIBUTES { nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32, lpSecurityDescriptor: sd, bInheritHandle: 0 }
    }

    /// One served connection: closed off politely when dropped.
    struct Served(File, HANDLE);
    unsafe impl Send for Served {}
    impl io::Read for Served {
        fn read(&mut self, b: &mut [u8]) -> io::Result<usize> {
            io::Read::read(&mut self.0, b)
        }
    }
    impl io::Write for Served {
        fn write(&mut self, b: &[u8]) -> io::Result<usize> {
            io::Write::write(&mut self.0, b)
        }
        fn flush(&mut self) -> io::Result<()> {
            io::Write::flush(&mut self.0)
        }
    }
    impl Drop for Served {
        fn drop(&mut self) {
            unsafe {
                FlushFileBuffers(self.1);
                DisconnectNamedPipe(self.1);
            }
        }
    }

    fn instance(name: &[u16], sa: &SECURITY_ATTRIBUTES, first: bool) -> io::Result<HANDLE> {
        let open = PIPE_ACCESS_DUPLEX | if first { FILE_FLAG_FIRST_PIPE_INSTANCE } else { 0 };
        let mode = PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS;
        let h = unsafe { CreateNamedPipeW(name.as_ptr(), open, mode, PIPE_UNLIMITED_INSTANCES, 1 << 16, 1 << 16, 0, sa) };
        if h == INVALID_HANDLE_VALUE {
            Err(io::Error::last_os_error())
        } else {
            Ok(h)
        }
    }

    /// Listens for the helper; calls `each` on its own thread for every connection.
    pub fn serve(each: impl Fn(Box<dyn Conn>) + Send + Sync + 'static) -> io::Result<()> {
        let name = name()?;
        // Kept for the life of the app: every instance of the pipe is made with it.
        let sd = this_account_only()?;
        // The first instance is made here, so a pipe of this name made by
        // anything before the app is refused rather than shared.
        let first = instance(&name, &attributes(sd), true)?;
        let each = std::sync::Arc::new(each);
        // A handle is a pointer, which a thread cannot take; it crosses as a number.
        let sd_addr = sd as usize;
        let first_addr = first as usize;
        std::thread::spawn(move || {
            let sa = attributes(sd_addr as *mut core::ffi::c_void);
            let mut next = Some(first_addr as HANDLE);
            loop {
                let h = match next.take() {
                    Some(h) => h,
                    None => match instance(&name, &sa, false) {
                        Ok(h) => h,
                        Err(_) => return,
                    },
                };
                let ok = unsafe { ConnectNamedPipe(h, std::ptr::null_mut()) } != 0 || unsafe { GetLastError() } == ERROR_PIPE_CONNECTED;
                if !ok {
                    unsafe { CloseHandle(h) };
                    continue;
                }
                let each = each.clone();
                let conn = Served(unsafe { File::from_raw_handle(h) }, h);
                std::thread::spawn(move || each(Box::new(conn)));
            }
        });
        Ok(())
    }

    /// The helper's connection to the running app, once it is known to be this account's.
    pub fn connect() -> io::Result<Box<dyn Conn>> {
        let name = name()?;
        let mut tries = 0;
        let h = loop {
            let h = unsafe {
                CreateFileW(name.as_ptr(), GENERIC_READ | GENERIC_WRITE, 0, std::ptr::null(), OPEN_EXISTING, SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION, std::ptr::null_mut())
            };
            if h != INVALID_HANDLE_VALUE {
                break h;
            }
            if unsafe { GetLastError() } != ERROR_PIPE_BUSY || tries > 3 {
                return Err(io::Error::last_os_error());
            }
            tries += 1;
            unsafe { WaitNamedPipeW(name.as_ptr(), 2_000) };
        };
        let file = unsafe { File::from_raw_handle(h) };
        let mut pid = 0u32;
        if unsafe { GetNamedPipeServerProcessId(h, &mut pid) } == 0 {
            return Err(io::Error::other("the link's owner could not be checked"));
        }
        let server = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if server.is_null() {
            return Err(io::Error::other("the link's owner could not be checked"));
        }
        let theirs = account_of(server);
        unsafe { CloseHandle(server) };
        let theirs = theirs?;
        let mine = account_of(unsafe { GetCurrentProcess() })?;
        if unsafe { EqualSid(sid_of(&theirs), sid_of(&mine)) } == 0 {
            return Err(io::Error::other("the link belongs to another account"));
        }
        Ok(Box::new(file))
    }
}

#[cfg(not(any(unix, windows)))]
mod imp {
    use super::Conn;
    use std::io;
    pub fn serve(_each: impl Fn(Box<dyn Conn>) + Send + Sync + 'static) -> io::Result<()> {
        Err(io::Error::other("not on this system"))
    }
    pub fn connect() -> io::Result<Box<dyn Conn>> {
        Err(io::Error::other("not on this system"))
    }
}

pub use imp::{connect, serve};
