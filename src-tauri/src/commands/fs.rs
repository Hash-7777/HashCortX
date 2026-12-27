// ==============================================================
// Phase 4 — Real Filesystem bridge (Code Mode)
//
// All operations check the denylist BEFORE touching the disk.
// The JS permission guard must also approve the action before
// calling these commands — this is the second layer of defense.
//
// JS calls:
//   invoke("fs_read_file",    { path })
//   invoke("fs_write_file",   { path, content })
//   invoke("fs_list_dir",     { path })
//   invoke("fs_delete_file",  { path })
//   invoke("fs_search_files", { dir, pattern })
// ==============================================================

use crate::security::denylist;
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Serialize)]
pub struct DirEntry {
    name:     String,
    path:     String,
    is_dir:   bool,
    size:     u64,
    modified: u64,
}

/// The gate for anything an agent's tools reach.
///
/// `guard_path` is the shared one: no traversal, nothing the denylist names,
/// judged on the resolved path as well as the written one. This adds the
/// boundary the Permission Guard promises — the folder the person opened —
/// and enforces it HERE rather than only in the renderer that draws the
/// dialog. See src-tauri/src/security/root_jail.rs for what that does and does
/// not buy.
///
/// `export_write_file` deliberately does NOT use this one. Its destination
/// comes from the native save dialog, where the person named the file and
/// chose where it goes, and writing outside the project is the whole point of
/// it. The denylist still applies there.
pub(crate) fn guard_agent_path(path: &str) -> Result<(), String> {
    guard_path(path)?;
    crate::security::root_jail::check(path)
}

pub(crate) fn guard_path(path: &str) -> Result<(), String> {
    // Reject any path that contains .. components — prevents traversal attacks
    // even on non-existent paths where canonicalize() would silently succeed.
    if Path::new(path).components().any(|c| c == std::path::Component::ParentDir) {
        return Err(format!("Path traversal sequences (..) are not allowed: {path}"));
    }
    // Check the literal path first (catches obvious attempts before any I/O).
    if denylist::is_path_denied(path) {
        return Err(format!("Path is protected and cannot be accessed: {path}"));
    }
    // Resolve symlinks and check the real destination too, preventing an attacker
    // from creating a symlink inside the project that points to ~/.ssh or /etc.
    //
    // For a file that is not there yet — every new file a write creates — the
    // nearest folder that does exist is resolved instead, and the rest of the
    // name put back on it, since canonicalize answers nothing for such a path.
    if let Some(real) = resolve_for_containment(Path::new(path)) {
        let real = real.to_string_lossy();
        if denylist::is_path_denied(&real) {
            return Err(format!("Path resolves to a protected location and cannot be accessed: {real}"));
        }
    }
    Ok(())
}

/// Where a path really is, even when nothing is there yet.
///
/// `canonicalize` needs the file to exist, and half the paths this is asked
/// about are files about to be written. So the nearest ancestor that does exist
/// is resolved and the remaining names are appended to it. A symlink in the part
/// that exists is therefore followed, which is the entire point: a new file
/// under a link that leads out of the project is not a path inside the project,
/// however it is spelled.
///
/// `None` on anything that cannot be judged — a `..` component has no file name,
/// and a path that resolves to nothing has no location. Callers treat `None` as
/// "not inside", so an unanswerable question refuses rather than allows.
fn resolve_for_containment(path: &Path) -> Option<PathBuf> {
    if let Ok(real) = fs::canonicalize(path) {
        return Some(real);
    }
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    let mut cursor = path;
    loop {
        let parent = cursor.parent()?;
        tail.push(cursor.file_name()?.to_os_string());
        if let Ok(real) = fs::canonicalize(parent) {
            let mut out = real;
            for name in tail.iter().rev() {
                out.push(name);
            }
            return Some(out);
        }
        cursor = parent;
    }
}

/// Is `path` genuinely inside `root`, once every link in it has been followed?
///
/// The Permission Guard auto-approves reading, listing, searching and writing
/// inside the folder the user opened, and asks about everything else. A string
/// comparison cannot decide that: a symlink is spelled like an ordinary path,
/// so only where the path really leads can say whether it is inside. The
/// renderer cannot resolve a link, so the question is answered here.
///
/// `false` on anything unresolvable, which makes the guard ask rather than
/// assume — the safe direction for a check that decides whether to show a
/// dialog.
/// Open a folder as the project the agent may work in.
///
/// Called when the person picks a project. Everything inside is reachable by
/// the agent's file tools; everything outside needs approving one path at a
/// time. Replaces any folder opened before it, and forgets what was approved
/// for that one — an approval was given about a different piece of work.
#[tauri::command]
pub fn fs_set_root(path: String) -> Result<String, String> {
    crate::security::root_jail::set_root(&path).map(|p| p.to_string_lossy().into_owned())
}

/// Forget the open folder, and every path approved while it was open.
#[tauri::command]
pub fn fs_clear_root() {
    crate::security::root_jail::clear_root();
}

/// Record that the person approved one path outside the open folder.
///
/// This is what the permission dialog calls when somebody clicks Allow. It
/// approves that path and nothing around it: a file does not bring its folder,
/// and a folder does not bring its parent.
#[tauri::command]
pub fn fs_grant_path(path: String) -> Result<(), String> {
    crate::security::root_jail::grant(&path)
}

#[tauri::command]
pub fn fs_path_inside_root(root: String, path: String) -> bool {
    if root.trim().is_empty() || path.trim().is_empty() {
        return false;
    }
    let Ok(real_root) = fs::canonicalize(&root) else {
        return false;
    };
    match resolve_for_containment(Path::new(&path)) {
        Some(real) => real.starts_with(&real_root),
        None => false,
    }
}

/// Returns `true` when a directory entry is a symlink the walk must not follow:
/// one leading somewhere the denylist refuses, or simply out of the folder the
/// caller asked about.
///
/// The recursive walkers below descend with `is_dir()`, which follows symlinks,
/// and the directory the caller named is the only one the guard sees: a link
/// inside it could lead a walk, and what `fs_grep` returns, anywhere.
///
/// Refusing only denylisted destinations would not be enough. The denylist is a
/// list of secrets; the boundary the guard actually promises is the folder the
/// user opened, and a link to any ordinary directory outside it — a home
/// folder, a sibling project — would hand its files to a search that raises no
/// dialog. So a link is judged against the searched root, not only against the
/// denylist.
///
/// Only links are resolved, so an ordinary tree costs nothing extra. A link that
/// cannot be resolved is treated as one to avoid: it cannot be read anyway.
fn link_escapes_root(root: &Path, entry: &fs::DirEntry) -> bool {
    match entry.file_type() {
        Ok(kind) if kind.is_symlink() => match fs::canonicalize(entry.path()) {
            Ok(real) => denylist::is_path_denied(&real.to_string_lossy()) || !real.starts_with(root),
            Err(_) => true,
        },
        _ => false,
    }
}

/// The folder a walk may not leave: the caller's directory with every link in it
/// already followed, so the comparisons below are between real locations.
fn walk_root(dir: &str) -> Result<PathBuf, String> {
    fs::canonicalize(dir).map_err(|e| format!("Cannot access \"{dir}\": {e}"))
}

/// How to look inside a binary file, on the machine this build is running on.
///
/// This used to name `sips` and `xxd` to everyone. Both are Unix tools and
/// `sips` is macOS-only, so on Windows the agent was told to run commands that
/// cannot exist there — and a tool result is the one place a model treats as
/// fact about its environment, so it would try them, fail, and try again.
/// Chosen at compile time, because a build only ever runs on one platform.
fn inspect_hint(path: &str) -> String {
    if cfg!(target_os = "windows") {
        format!(
            "`certutil -dump \"{path}\"`, or PowerShell `Format-Hex -Path \"{path}\" -Count 128`. \
             For archives: `tar -tf \"{path}\"`. For databases: `sqlite3 \"{path}\" .tables`."
        )
    } else if cfg!(target_os = "macos") {
        format!(
            "`file \"{path}\"`, `xxd -l 128 \"{path}\"`. \
             For archives: `unzip -l` or `tar -tf`. For images: `sips -g all \"{path}\"`. \
             For databases: `sqlite3 \"{path}\" .tables`."
        )
    } else {
        format!(
            "`file \"{path}\"`, `xxd -l 128 \"{path}\"`. \
             For archives: `unzip -l` or `tar -tf`. For images: `identify \"{path}\"` if ImageMagick is installed. \
             For databases: `sqlite3 \"{path}\" .tables`."
        )
    }
}

#[tauri::command]
pub async fn fs_read_file(path: String) -> Result<String, String> {
    super::reading(move || read_file_blocking(path)).await
}

fn read_file_blocking(path: String) -> Result<String, String> {
    guard_agent_path(&path)?;
    let p = Path::new(&path);

    let meta = fs::metadata(p).map_err(|e| format!("Cannot access \"{path}\": {e}"))?;
    let size = meta.len();
    let ext  = p.extension().unwrap_or_default().to_string_lossy().to_lowercase();
    let name = p.file_name().unwrap_or_default().to_string_lossy();

    // Known binary formats — return metadata rather than garbled bytes
    const BINARY_EXTS: &[&str] = &[
        "png","jpg","jpeg","gif","webp","ico","bmp","tiff","avif","heic",
        "pdf","doc","docx","xls","xlsx","ppt","pptx","odt","ods",
        "zip","tar","gz","bz2","xz","7z","rar","dmg","pkg","iso","deb","rpm",
        "exe","dll","so","dylib","bin","class","pyc","wasm","o","a",
        "mp3","mp4","avi","mov","mkv","wav","flac","aac","ogg","opus","m4a","m4v",
        "ttf","otf","woff","woff2","eot",
        "db","sqlite","sqlite3",
    ];
    if BINARY_EXTS.contains(&ext.as_str()) {
        let kb = size.div_ceil(1024);
        return Ok(format!(
            "[Binary file: \"{name}\" · {ext} · {kb}KB] Not text-readable. \
             Use shell_run to inspect: {}",
            inspect_hint(&path)
        ));
    }

    // Safety cap — don't load huge files into memory at all
    const MAX_LOAD: u64 = 8_000_000; // 8MB
    if size > MAX_LOAD {
        return Ok(format!(
            "[File too large: {name} is {}MB. Use shell_run with `grep -n \"pattern\" \"{path}\"`, \
             `head -200 \"{path}\"`, or `wc -l \"{path}\"` to work with it in sections.]",
            size / 1_000_000
        ));
    }

    // Read raw bytes. UTF-16 text with its mark is decoded as such; anything
    // else is binary when its null bytes are dense.
    let raw = fs::read(p).map_err(|e| e.to_string())?;
    let content = match utf16_text(&raw) {
        Some(text) => text,
        None => {
            let null_count = raw.iter().filter(|&&b| b == 0).count();
            if raw.len() > 512 && null_count > raw.len() / 50 {
                let kb = size.div_ceil(1024);
                return Ok(format!(
                    "[Binary file: \"{name}\" · {kb}KB — contains non-text data (detected {null_count} null bytes). \
                     Use shell_run to inspect: {}]",
                    inspect_hint(&path)
                ));
            }
            String::from_utf8_lossy(&raw).into_owned()
        }
    };

    // Truncate large text files — show first 100KB with hint
    const SHOW_CHARS: usize = 100_000;
    if content.len() > SHOW_CHARS {
        let truncated: String = content.chars().take(SHOW_CHARS).collect();
        let total_lines = content.lines().count();
        let shown_lines = truncated.lines().count();
        return Ok(format!(
            "{truncated}\n\n\
             [TRUNCATED — showing first {shown_lines} of ~{total_lines} lines \
             ({}KB shown of {}KB total). \
             Use grep_code to search for specific symbols, or shell_run with \
             `grep -n \"pattern\" \"{path}\"` to jump to specific lines.]",
            SHOW_CHARS / 1024,
            size.div_ceil(1024)
        ));
    }

    Ok(content)
}

/// The byte order of a UTF-16 file, told by the byte-order mark it starts
/// with. Windows writes text this way in places (PowerShell redirects, some
/// editors and generated project files), and its bytes are half zeros, so
/// without this such a file read as binary and could be neither patched nor
/// put back by Undo. Only a file that starts with the mark is taken for
/// UTF-16: without one there is no telling it from binary. The mark of
/// UTF-32 starts the same way and is left alone.
#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) enum Utf16 {
    Little,
    Big,
}

impl Utf16 {
    fn of(head: &[u8]) -> Option<Self> {
        match head {
            [0xFF, 0xFE, 0, 0, ..] => None,
            [0xFF, 0xFE, ..] => Some(Self::Little),
            [0xFE, 0xFF, ..] => Some(Self::Big),
            _ => None,
        }
    }

    fn named(name: &str) -> Option<Self> {
        match name.to_ascii_lowercase().as_str() {
            "utf-16le" => Some(Self::Little),
            "utf-16be" => Some(Self::Big),
            _ => None,
        }
    }

    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::Little => "utf-16le",
            Self::Big => "utf-16be",
        }
    }

    /// `text` in this order, with exactly one mark first.
    fn bytes(self, text: &str) -> Vec<u8> {
        let body = text.strip_prefix('\u{FEFF}').unwrap_or(text);
        std::iter::once(0xFEFF_u16)
            .chain(body.encode_utf16())
            .flat_map(|u| match self {
                Self::Little => u.to_le_bytes(),
                Self::Big => u.to_be_bytes(),
            })
            .collect()
    }
}

/// A UTF-16 file's text, its mark kept as the first character (as a UTF-8
/// file's mark is), or None when the bytes are not whole UTF-16 text.
pub(crate) fn utf16_text(raw: &[u8]) -> Option<String> {
    let order = Utf16::of(raw)?;
    if raw.len() % 2 != 0 {
        return None;
    }
    let units: Vec<u16> = raw
        .chunks_exact(2)
        .map(|p| match order {
            Utf16::Little => u16::from_le_bytes([p[0], p[1]]),
            Utf16::Big => u16::from_be_bytes([p[0], p[1]]),
        })
        .collect();
    String::from_utf16(&units).ok()
}

/// The order of the UTF-16 file at `path`, or None when there is no such file
/// or it is not whole UTF-16 text. The whole file is read only when its first
/// bytes are a UTF-16 mark.
pub(crate) fn utf16_file(path: &Path) -> Option<Utf16> {
    use std::io::Read;
    let mut head = [0u8; 4];
    let n = fs::File::open(path).and_then(|mut f| f.read(&mut head)).ok()?;
    let order = Utf16::of(&head[..n])?;
    let raw = fs::read(path).ok()?;
    utf16_text(&raw).map(|_| order)
}

/// Windows' codes for a file another program holds open: a sharing violation
/// and a lock violation. A program such as a spreadsheet or a running build
/// holds its files that way, and Windows then refuses to replace, move or
/// delete them, where macOS and Linux let it happen.
const HELD_OPEN_CODES: [i32; 2] = [32, 33];

/// Whether `code` is Windows saying another program holds the file open.
/// Judged as a Windows code only on Windows: elsewhere 32 is a broken pipe.
fn held_open(code: Option<i32>, windows: bool) -> bool {
    windows && code.is_some_and(|c| HELD_OPEN_CODES.contains(&c))
}

/// What went wrong with the file at `path`: in plain words when another
/// program holds it open, so the model and the person know what to do,
/// rather than a system code; the system's own words otherwise.
fn io_words_on(e: &std::io::Error, path: &str, windows: bool) -> String {
    if !held_open(e.raw_os_error(), windows) {
        return e.to_string();
    }
    let name = path.rsplit(['/', '\\']).find(|n| !n.is_empty()).unwrap_or(path);
    format!(
        "The file is open in another program: \"{name}\". Windows does not let a file be replaced, moved or deleted while another program holds it. Close it there, then try again."
    )
}

pub(crate) fn io_words(e: &std::io::Error, path: &str) -> String {
    io_words_on(e, path, cfg!(windows))
}

/// Names Windows keeps for devices: a file cannot be written under one, with
/// or without an ending (`NUL.txt` is the device too).
const RESERVED_NAMES: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// Why a path cannot be written as named on Windows, or None: a name Windows
/// keeps for a device, or a name ending in a dot or a space, which Windows
/// takes off, so the file would land under another name. Every name in the
/// path is judged, since the folders are made too. Checked on Windows only:
/// elsewhere these are ordinary names. The page says the same before it asks
/// anything (src/js/code/paths.js windowsNameProblem).
#[cfg_attr(not(windows), allow(dead_code))]
fn windows_name_problem(path: &str) -> Option<String> {
    for name in path.split(['/', '\\']) {
        if name.is_empty() || name == "." || name == ".." || (name.len() == 2 && name.ends_with(':')) {
            continue;
        }
        if name.ends_with('.') || name.ends_with(' ') {
            return Some(format!(
                "\"{name}\" ends in a dot or a space, which Windows takes off, so the file would be written under another name. Choose a name without it."
            ));
        }
        let stem = name.split('.').next().unwrap_or("").trim_end().to_uppercase();
        if RESERVED_NAMES.contains(&stem.as_str()) {
            return Some(format!(
                "\"{name}\" is a name Windows keeps for a device ({stem}), so no file can be written under it. Choose another name."
            ));
        }
    }
    None
}

/// `encoding` is "utf-16le" or "utf-16be" for UTF-16, anything else for UTF-8;
/// left out, a UTF-16 file stays UTF-16 and everything else is written as
/// UTF-8, as it always was. Undo names it to put back a UTF-16 file that is
/// no longer there.
#[tauri::command]
pub async fn fs_write_file(path: String, content: String, encoding: Option<String>) -> Result<(), String> {
    super::changing(move || write_file_blocking(path, content, encoding)).await
}

fn write_file_blocking(path: String, content: String, encoding: Option<String>) -> Result<(), String> {
    #[cfg(windows)]
    if let Some(why) = windows_name_problem(&path) {
        return Err(why);
    }
    guard_agent_path(&path)?;
    if let Some(parent) = Path::new(&path).parent() {
        // Guard the parent dir too — create_dir_all would otherwise bypass denylist
        let parent_str = parent.to_string_lossy();
        if !parent_str.is_empty() {
            guard_agent_path(&parent_str)?;
        }
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let order = match &encoding {
        Some(name) => Utf16::named(name),
        None => utf16_file(Path::new(&path)),
    };
    match order {
        Some(order) => write_whole(Path::new(&path), &order.bytes(&content)),
        None => write_whole(Path::new(&path), content.as_bytes()),
    }
    .map_err(|e| io_words(&e, &path))
}

/// Replace a file's contents so that a failure part-way through — the app
/// closing, the disk filling, the power going — leaves the previous contents
/// whole instead of part of a file.
///
/// The bytes go to a hidden file beside the target, take the target's
/// permissions, are flushed to the disk, and are renamed over the target in
/// one step. Where a rename would change more than the contents, the file is
/// written in place instead, as it always was:
///   · a file with more than one name (a hard link) — a rename would give this
///     name a new file and leave the others holding the old contents;
///   · a file owned by another account or group than a new one would be;
///   · a read-only file, which the write should fail on as before;
///   · a folder that will not take a new file although the file is writable;
///   · a rename the system refuses, as Windows does while another program has
///     the file open.
/// A link is followed, so the file it names is replaced and the link stays.
/// What a rename does not carry over: extended attributes, such as Finder tags
/// on macOS, and the file's creation date.
pub(crate) fn write_whole(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);

    let target = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let old = fs::metadata(&target).ok();
    if old.as_ref().is_some_and(|m| !m.is_file() || m.permissions().readonly() || has_other_names(m)) {
        return fs::write(&target, bytes);
    }
    let (Some(dir), Some(name)) = (target.parent(), target.file_name()) else {
        return fs::write(&target, bytes);
    };
    let tmp = dir.join(format!(
        ".{}.hc-{}-{}.tmp",
        name.to_string_lossy(),
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    let Ok(mut file) = fs::OpenOptions::new().write(true).create_new(true).open(&tmp) else {
        return fs::write(&target, bytes);
    };
    if let Some(old) = &old {
        if !same_owner(old, &file) {
            drop(file);
            let _ = fs::remove_file(&tmp);
            return fs::write(&target, bytes);
        }
    }
    let written = file
        .write_all(bytes)
        .and_then(|_| match &old {
            Some(old) => file.set_permissions(old.permissions()),
            None => Ok(()),
        })
        .and_then(|_| file.sync_all());
    drop(file);
    if let Err(e) = written {
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }
    if fs::rename(&tmp, &target).is_err() {
        let _ = fs::remove_file(&tmp);
        return fs::write(&target, bytes);
    }
    Ok(())
}

/// Whether the file has a name besides this one.
#[cfg(unix)]
fn has_other_names(meta: &fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    meta.nlink() > 1
}
#[cfg(not(unix))]
fn has_other_names(_meta: &fs::Metadata) -> bool {
    false
}

/// Whether a new file made here has the owner and group the old one had.
#[cfg(unix)]
fn same_owner(old: &fs::Metadata, new: &fs::File) -> bool {
    use std::os::unix::fs::MetadataExt;
    new.metadata().is_ok_and(|m| m.uid() == old.uid() && m.gid() == old.gid())
}
#[cfg(not(unix))]
fn same_owner(_old: &fs::Metadata, _new: &fs::File) -> bool {
    true
}

#[tauri::command]
pub async fn fs_list_dir(path: String) -> Result<Vec<DirEntry>, String> {
    super::reading(move || list_dir_blocking(path)).await
}

fn list_dir_blocking(path: String) -> Result<Vec<DirEntry>, String> {
    guard_agent_path(&path)?;
    let entries = fs::read_dir(&path).map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let meta    = entry.metadata().map_err(|e| e.to_string())?;
        let is_dir  = meta.is_dir();
        let size    = if is_dir { 0 } else { meta.len() };
        let name    = entry.file_name().to_string_lossy().into_owned();
        let path_s  = entry.path().to_string_lossy().into_owned();
        // When it last changed, in milliseconds since 1970, or 0 where the
        // system cannot say: the project map reads again only what changed.
        let modified = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        out.push(DirEntry { name, path: path_s, is_dir, size, modified });
    }
    out.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then(a.name.cmp(&b.name)));
    Ok(out)
}

#[tauri::command]
pub async fn fs_delete_file(path: String) -> Result<(), String> {
    super::changing(move || delete_file_blocking(path)).await
}

fn delete_file_blocking(path: String) -> Result<(), String> {
    guard_agent_path(&path)?;
    let p = Path::new(&path);
    if p.is_dir() {
        return Err(format!("Cannot delete a directory with fs_delete_file: {path}"));
    }
    fs::remove_file(p).map_err(|e| io_words(&e, &path))
}

/// The raw bytes of a file, base64-encoded.
///
/// `fs_read_file` answers for a PDF or an image with a sentence describing it,
/// because neither is text and returning the bytes as lossy UTF-8 would hand a
/// model a screenful of noise. That sentence is all the agent could ever get:
/// it could see that a PDF existed and never read a word of it.
///
/// This returns the bytes instead, so the renderer can do what it already does
/// for an attached file — run a PDF through pdf.js for its text, or hand an
/// image to a model that can look at one.
///
/// The same denylist applies as to every other read. The size cap is the point
/// of difference: this is base64, which is a third larger again, and all of it
/// crosses the IPC bridge as one string.
#[tauri::command]
pub async fn fs_read_base64(path: String, max_bytes: Option<u64>) -> Result<FileBytes, String> {
    super::reading(move || read_base64_blocking(path, max_bytes)).await
}

fn read_base64_blocking(path: String, max_bytes: Option<u64>) -> Result<FileBytes, String> {
    guard_agent_path(&path)?;
    let p = Path::new(&path);

    let meta = fs::metadata(p).map_err(|e| format!("Cannot access \"{path}\": {e}"))?;
    if meta.is_dir() {
        return Err(format!("\"{path}\" is a directory, not a file."));
    }

    let cap = max_bytes.unwrap_or(DEFAULT_BYTES_CAP).min(HARD_BYTES_CAP);
    if meta.len() > cap {
        // Refused rather than truncated. Half a PDF is not a shorter PDF, and
        // half an image is not a smaller image — both simply fail to parse,
        // which would read to the model as a corrupt file rather than a large
        // one.
        return Err(format!(
            "\"{path}\" is {} MB, over the {} MB limit for reading a file whole.",
            meta.len() / 1_000_000,
            cap / 1_000_000
        ));
    }

    let raw = fs::read(p).map_err(|e| format!("Cannot read \"{path}\": {e}"))?;
    Ok(FileBytes {
        bytes: raw.len() as u64,
        base64: encode_base64(&raw),
    })
}

/// What a file holds, for the formats that are not text.
#[derive(Serialize, Debug)]
pub struct FileBytes {
    pub base64: String,
    pub bytes: u64,
}

/// Default ceiling for reading a whole file across the bridge.
const DEFAULT_BYTES_CAP: u64 = 12_000_000;
/// A caller may ask for less than the default, never more than this.
const HARD_BYTES_CAP: u64 = 25_000_000;

pub(crate) fn encode_base64(bytes: &[u8]) -> String {
    const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = ((b[0] as u32) << 16) | ((b[1] as u32) << 8) | b[2] as u32;
        out.push(ALPHABET[(n >> 18) as usize & 63] as char);
        out.push(ALPHABET[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { ALPHABET[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { ALPHABET[n as usize & 63] as char } else { '=' });
    }
    out
}

/// Move or rename a file.
///
/// There was no way to do this except `shell_run mv`, which the undo system
/// cannot see. Every other change the agent makes is checkpointed and can be
/// taken back; a rename was the one that could not, which is the worst kind of
/// gap — the safety net looks complete and has a hole in it at the point where
/// a file changes its name and the old one stops existing.
///
/// Both ends are guarded, because a move is a write to one path and a delete of
/// another, and each has to pass the same rules a write and a delete would.
///
/// It refuses to overwrite. `mv` would, and the destination's contents would be
/// gone in a single call the model chose the arguments for. Deleting first is a
/// separate action with its own approval, which is the right shape for it.
#[tauri::command]
pub async fn fs_move_file(from: String, to: String) -> Result<(), String> {
    super::changing(move || move_file_blocking(from, to)).await
}

fn move_file_blocking(from: String, to: String) -> Result<(), String> {
    #[cfg(windows)]
    if let Some(why) = windows_name_problem(&to) {
        return Err(why);
    }
    guard_agent_path(&from)?;
    guard_agent_path(&to)?;

    let source = Path::new(&from);
    let target = Path::new(&to);

    if !source.exists() {
        return Err(format!("There is nothing at \"{from}\" to move."));
    }
    if source.is_dir() {
        return Err(format!(
            "\"{from}\" is a directory. This moves one file at a time, so that what it held can be \
             checkpointed and the move taken back."
        ));
    }
    if target.exists() {
        return Err(format!(
            "\"{to}\" already exists. Delete it first if replacing it is what you meant — that is a \
             separate action, and it is checkpointed."
        ));
    }
    if let Some(parent) = target.parent() {
        let parent_str = parent.to_string_lossy();
        if !parent_str.is_empty() {
            guard_agent_path(&parent_str)?;
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
    }

    match fs::rename(source, target) {
        Ok(()) => Ok(()),
        // rename cannot cross a filesystem boundary, and a project on an
        // external disk is an ordinary thing. Copy and remove is what `mv`
        // falls back to as well.
        Err(_) => {
            fs::copy(source, target).map_err(|e| format!("Could not move \"{from}\": {}", io_words(&e, &from)))?;
            fs::remove_file(source).map_err(|e| {
                // The copy landed, so leaving it is safer than reporting success
                // for a move that only half happened.
                let _ = fs::remove_file(target);
                format!("Could not remove \"{from}\" after copying it: {}", io_words(&e, &from))
            })
        }
    }
}

#[tauri::command]
pub async fn fs_search_files(dir: String, pattern: String) -> Result<Vec<String>, String> {
    super::off_main(move || search_files_blocking(dir, pattern)).await
}

fn search_files_blocking(dir: String, pattern: String) -> Result<Vec<String>, String> {
    guard_agent_path(&dir)?;
    let root = walk_root(&dir)?;
    let pattern_lower = pattern.to_lowercase();
    let mut results   = Vec::new();
    // The walk starts at the path the caller wrote, not at its resolved form, so
    // the paths handed back are the ones they asked about. `root` is only there
    // to say where the walk may not go.
    search_recursive(&root, Path::new(&dir), &pattern_lower, &mut results, 0)?;
    Ok(results)
}

fn search_recursive(
    root:    &Path,
    dir:     &Path,
    pattern: &str,
    results: &mut Vec<String>,
    depth:   usize,
) -> Result<(), String> {
    if depth > 8 { return Ok(()); }
    let entries = fs::read_dir(dir).map_err(|e| e.to_string())?;
    for entry in entries.flatten() {
        let p    = entry.path();
        let name = p.file_name().unwrap_or_default().to_string_lossy().to_lowercase();
        if name.starts_with('.') || name == "node_modules" || name == "target" { continue; }
        if link_escapes_root(root, &entry) { continue; }
        if name.contains(pattern) {
            results.push(p.to_string_lossy().into_owned());
        }
        if p.is_dir() && results.len() < 200 {
            let _ = search_recursive(root, &p, pattern, results, depth + 1);
        }
    }
    Ok(())
}

// ── Fuzzy file finder ─────────────────────────────────────────────────────────

#[derive(Serialize)]
pub struct FuzzyMatch {
    pub path:  String,
    pub name:  String,
    pub score: u32,   // 0 = exact, lower is better
}

fn levenshtein(a: &str, b: &str) -> usize {
    let a: Vec<char> = a.chars().collect();
    let b: Vec<char> = b.chars().collect();
    let (la, lb) = (a.len(), b.len());
    if la == 0 { return lb; }
    if lb == 0 { return la; }
    let mut dp = vec![vec![0usize; lb + 1]; la + 1];
    for (i, row) in dp.iter_mut().enumerate() { row[0] = i; }
    for (j, cell) in dp[0].iter_mut().enumerate() { *cell = j; }
    for i in 1..=la {
        for j in 1..=lb {
            let cost = if a[i-1] == b[j-1] { 0 } else { 1 };
            dp[i][j] = (dp[i-1][j] + 1).min((dp[i][j-1] + 1).min(dp[i-1][j-1] + cost));
        }
    }
    dp[la][lb]
}

fn is_subsequence(query: &str, text: &str) -> bool {
    let mut it = query.chars();
    let mut cur = it.next();
    for ch in text.chars() {
        if Some(ch) == cur { cur = it.next(); }
        if cur.is_none() { return true; }
    }
    false
}

fn fuzzy_score(query: &str, name: &str, stem: &str) -> u32 {
    if name == query           { return 0; }
    if name.starts_with(query) { return 1; }
    if name.contains(query)    { return 2; }
    if is_subsequence(query, name) { return 3; }
    let dist = levenshtein(query, stem).min(levenshtein(query, name));
    if dist <= 1 { return 10; }
    if dist <= 2 { return 20; }
    if dist <= 3 { return 30; }
    999
}

#[tauri::command]
pub async fn fs_fuzzy_find(dir: String, query: String) -> Result<Vec<FuzzyMatch>, String> {
    super::off_main(move || fuzzy_find_blocking(dir, query)).await
}

fn fuzzy_find_blocking(dir: String, query: String) -> Result<Vec<FuzzyMatch>, String> {
    guard_agent_path(&dir)?;
    let root = walk_root(&dir)?;
    let q = query.to_lowercase();
    let mut results = Vec::new();
    fuzzy_recursive(&root, Path::new(&dir), &q, &mut results, 0)?;
    results.sort_by_key(|r| r.score);
    results.truncate(15);
    Ok(results)
}

fn fuzzy_recursive(root: &Path, dir: &Path, query: &str, results: &mut Vec<FuzzyMatch>, depth: usize) -> Result<(), String> {
    if depth > 7 || results.len() >= 100 { return Ok(()); }
    let entries = fs::read_dir(dir).map_err(|e| e.to_string())?;
    for entry in entries.flatten() {
        let p    = entry.path();
        let name = p.file_name().unwrap_or_default().to_string_lossy().to_lowercase();
        if skipped_entry(&name, p.is_dir(), &[]) { continue; }
        if link_escapes_root(root, &entry) { continue; }
        if p.is_dir() {
            let _ = fuzzy_recursive(root, &p, query, results, depth + 1);
        } else {
            let stem = p.file_stem().unwrap_or_default().to_string_lossy().to_lowercase();
            let score = fuzzy_score(query, &name, &stem);
            if score < 999 {
                results.push(FuzzyMatch { path: p.to_string_lossy().into_owned(), name, score });
            }
        }
    }
    Ok(())
}

// ── Code grep (search inside file contents) ───────────────────────────────────

#[derive(Serialize)]
pub struct GrepMatch {
    pub path:    String,
    pub line_no: usize,
    pub line:    String,
    pub context: String,
}

const TEXT_EXTS: &[&str] = &[
    "js","ts","jsx","tsx","mjs","cjs","mts","cts","rs","py","go","java","kt","kts","swift","cs","scala","dart",
    "c","cpp","cc","h","hpp","m","mm","lua","ex","exs","erl","rb","php","sql","graphql","gql","proto","prisma",
    "css","scss","sass","less","html","htm","vue","svelte","astro","ejs","erb","hbs","twig","xml",
    "json","toml","yaml","yml","ini","cfg","gradle","tf","md","txt","sh","bash","zsh","env","gitignore",
];

/// The words a pattern this search cannot read is refused with. The agent's
/// grep_code (src/platform/tauri/hashgentic.js) reads them to search the
/// pattern as plain text instead, and says so.
pub const NOT_A_PATTERN: &str = "Not a pattern this search reads";

/// What a line is searched for: plain text, or a regular expression. Both
/// ignore case. A pattern is compiled by the regex crate, which matches in
/// time linear in the line, so no pattern can make a search run away, and
/// reads Unicode classes such as `\p{Emoji}` and characters outside the
/// basic plane as one character each.
enum Needle {
    Text(String),
    Pattern(regex::Regex),
}

impl Needle {
    fn new(pattern: &str, regex: bool) -> Result<Needle, String> {
        if !regex {
            return Ok(Needle::Text(pattern.to_lowercase()));
        }
        regex::RegexBuilder::new(pattern)
            .case_insensitive(true)
            .size_limit(1 << 20)
            .dfa_size_limit(1 << 20)
            .build()
            .map(Needle::Pattern)
            .map_err(|_| NOT_A_PATTERN.to_string())
    }

    fn finds(&self, line: &str) -> bool {
        match self {
            Needle::Text(text) => line.to_lowercase().contains(text.as_str()),
            Needle::Pattern(re) => re.is_match(line),
        }
    }
}

#[tauri::command]
pub async fn fs_grep(dir: String, pattern: String, file_ext: Option<String>, regex: Option<bool>, skip: Option<Vec<String>>) -> Result<Vec<GrepMatch>, String> {
    guard_agent_path(&dir)?;   // refused at the door, and again where the walk starts
    super::off_main(move || grep_skipping(dir, pattern, file_ext, regex.unwrap_or(false), skip.unwrap_or_default())).await
}

/// `skip`: folder names left out besides SKIP_DIRS, the plain names a
/// project's top .gitignore gives, read by the agent's grep_code.
fn grep_skipping(dir: String, pattern: String, file_ext: Option<String>, regex: bool, skip: Vec<String>) -> Result<Vec<GrepMatch>, String> {
    guard_agent_path(&dir)?;
    let root = walk_root(&dir)?;
    let needle     = Needle::new(&pattern, regex)?;
    let ext_filter = file_ext.map(|e| e.to_lowercase());
    let skip: Vec<String> = skip.into_iter().map(|s| s.to_lowercase()).filter(|s| !s.is_empty()).collect();
    let mut results = Vec::new();
    grep_recursive(&root, Path::new(&dir), &needle, &ext_filter, &skip, &mut results, 0)?;
    Ok(results)
}

#[cfg(test)]
fn grep_blocking(dir: String, pattern: String, file_ext: Option<String>, regex: bool) -> Result<Vec<GrepMatch>, String> {
    grep_skipping(dir, pattern, file_ext, regex, Vec::new())
}

/// Folders of dependencies and build output: what a search inside the
/// project leaves out, the same list the project map uses
/// (src/js/code/codemap.js SKIP). A search started inside one still reads it.
const SKIP_DIRS: &[&str] = &[
    "node_modules", "bower_components", "jspm_packages", "vendor", "third_party", "target", "dist",
    "build", "out", "coverage", "__pycache__", "venv", "site-packages", "pods", "deriveddata", "carthage",
];

/// Whether a walk leaves this entry out: anything hidden, and a folder of
/// dependencies or build output or one the project's .gitignore names.
fn skipped_entry(name: &str, is_dir: bool, skip: &[String]) -> bool {
    name.starts_with('.') || (is_dir && (SKIP_DIRS.contains(&name) || skip.iter().any(|s| s == name)))
}

/// The most files a record of the project names, and how deep it looks.
pub const SNAPSHOT_MOST: usize = 2_000;
const SNAPSHOT_DEPTH: usize = 12;

#[derive(Serialize)]
pub struct SnapFile {
    path: String,
    size: u64,
    modified: u64,
}

/// A quick record of the project's files, by place, size and last-changed time.
#[derive(Serialize)]
pub struct Snapshot {
    files: Vec<SnapFile>,
    /// More files were there than SNAPSHOT_MOST: the record is of the first ones only.
    cut: bool,
}

/// The files under the open project, as the search walks it: hidden entries,
/// folders of dependencies and build output, and links all left out, so a
/// record taken before a command and one after tell what the command changed.
/// Nothing is read but each file's size and time.
#[tauri::command]
pub async fn fs_snapshot(root: String) -> Result<Snapshot, String> {
    guard_agent_path(&root)?;
    super::off_main(move || snapshot_blocking(&root)).await
}

fn snapshot_blocking(root: &str) -> Result<Snapshot, String> {
    let base = walk_root(root)?;
    let mut files = Vec::new();
    let mut cut = false;
    snapshot_walk(&base, &base, 0, &mut files, &mut cut);
    Ok(Snapshot { files, cut })
}

fn snapshot_walk(base: &Path, dir: &Path, depth: usize, out: &mut Vec<SnapFile>, cut: &mut bool) {
    if depth > SNAPSHOT_DEPTH || *cut {
        return;
    }
    let Ok(read) = fs::read_dir(dir) else { return };
    let mut entries: Vec<_> = read.flatten().collect();
    entries.sort_by_key(|e| e.file_name());
    for e in entries {
        let name = e.file_name().to_string_lossy().into_owned();
        let Ok(meta) = fs::symlink_metadata(e.path()) else { continue };
        if meta.file_type().is_symlink() || skipped_entry(&name, meta.is_dir(), &[]) {
            continue;
        }
        if meta.is_dir() {
            snapshot_walk(base, &e.path(), depth + 1, out, cut);
            if *cut {
                return;
            }
            continue;
        }
        if out.len() >= SNAPSHOT_MOST {
            *cut = true;
            return;
        }
        let rel = e.path().strip_prefix(base).map(|r| r.to_string_lossy().replace('\\', "/")).unwrap_or(name);
        let modified = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64).unwrap_or(0);
        out.push(SnapFile { path: rel, size: meta.len(), modified });
    }
}

/// A file written by a tool rather than a person, whose lines would drown
/// the project's own: a lock file, or a minified or bundled script.
fn generated_file(name: &str) -> bool {
    name.ends_with(".lock") || name == "package-lock.json" || name == "pnpm-lock.yaml" || name == "npm-shrinkwrap.json"
        || name.contains(".min.") || name.contains(".bundle.") || name.ends_with(".map")
}

/// Past this a file is not searched: generated data, not code a person wrote.
const GREP_FILE_BYTES: u64 = 1_000_000;

fn grep_recursive(
    root: &Path, dir: &Path, needle: &Needle, ext_filter: &Option<String>, skip: &[String],
    results: &mut Vec<GrepMatch>, depth: usize,
) -> Result<(), String> {
    if depth > 8 || results.len() >= 300 { return Ok(()); }
    let entries = fs::read_dir(dir).map_err(|e| e.to_string())?;
    for entry in entries.flatten() {
        let p    = entry.path();
        let name = p.file_name().unwrap_or_default().to_string_lossy().to_lowercase();
        let is_dir = p.is_dir();
        if skipped_entry(&name, is_dir, skip) { continue; }
        if link_escapes_root(root, &entry) { continue; }
        if is_dir {
            let _ = grep_recursive(root, &p, needle, ext_filter, skip, results, depth + 1);
        } else {
            let file_ext = p.extension().unwrap_or_default().to_string_lossy().to_lowercase();
            if let Some(ref want) = ext_filter {
                if &file_ext != want { continue; }
            } else if !TEXT_EXTS.contains(&file_ext.as_str()) || generated_file(&name) {
                continue;
            }
            if entry.metadata().map(|m| m.len() > GREP_FILE_BYTES).unwrap_or(false) { continue; }
            if let Ok(content) = fs::read_to_string(&p) {
                let lines: Vec<&str> = content.lines().collect();
                for (i, line) in lines.iter().enumerate() {
                    if !needle.finds(line) { continue; }
                    let ctx_start = i.saturating_sub(2);
                    let ctx_end   = (i + 3).min(lines.len());
                    let context   = lines[ctx_start..ctx_end]
                        .iter().enumerate()
                        .map(|(j, l)| format!("{:>4} {}{}", ctx_start + j + 1, if ctx_start + j == i { "▶ " } else { "  " }, l))
                        .collect::<Vec<_>>().join("\n");
                    results.push(GrepMatch {
                        path:    p.to_string_lossy().into_owned(),
                        line_no: i + 1,
                        line:    line.to_string(),
                        context,
                    });
                    if results.len() >= 300 { break; }
                }
            }
        }
    }
    Ok(())
}

// Symlinks are only creatable without privileges on Unix, so the escape these
// cover is a Unix-shaped one and the tests are too.
#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    /// A scratch tree under the build directory, named per test so two running
    /// at once cannot collide.
    ///
    /// Not the OS temp directory: on macOS that resolves under `/private/var`,
    /// which the denylist refuses outright, so every one of these tests would
    /// fail for a reason that has nothing to do with what it is checking.
    /// The folder for one test, opened as its project.
    ///
    /// Opening it is what a real session does, and without it every command
    /// below is refused by the folder boundary — src/security/root_jail.rs.
    /// The turn comes back with it because that boundary is one table for the
    /// whole process, exactly as it is in the running app, and tests run side
    /// by side.
    fn temp_root(name: &str) -> (std::path::PathBuf, std::sync::MutexGuard<'static, ()>) {
        let turn = crate::security::root_jail::test_turn();
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("fs-check-scratch")
            .join(format!("{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        crate::security::root_jail::set_root(&dir.to_string_lossy()).unwrap();
        (dir, turn)
    }

    #[test]
    fn a_new_file_under_a_link_into_a_protected_folder_is_refused() {
        // `vendor` is spelled like any folder in the project and leads into a
        // key store. For a file that is not there yet canonicalize has nothing
        // to resolve, so the link itself has to be followed — the new file's
        // real place is inside the protected folder, whatever the path says.
        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("fs-check-scratch")
            .join(format!("link-new-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let keys = root.join(".ssh");
        let project = root.join("project");
        fs::create_dir_all(&keys).unwrap();
        fs::create_dir_all(&project).unwrap();
        std::os::unix::fs::symlink(&keys, project.join("vendor")).unwrap();

        let through = project.join("vendor").join("authorized_keys");
        assert!(
            guard_path(&through.to_string_lossy()).is_err(),
            "a new file reached through a link into .ssh must be refused"
        );
        // The ordinary case is untouched: a new file in a real folder.
        assert!(guard_path(&project.join("notes.txt").to_string_lossy()).is_ok());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_search_does_not_follow_a_link_out_to_a_protected_directory() {
        let (root, _turn) = temp_root("escape");
        // `.aws` anywhere in a path is refused by the denylist, so this stands
        // in for the real credential store without touching the user's own.
        let secrets = root.join(".aws");
        fs::create_dir_all(&secrets).unwrap();
        fs::write(secrets.join("credentials.txt"), "aws_secret_access_key = SENTINEL").unwrap();

        let project = root.join("project");
        fs::create_dir_all(&project).unwrap();
        fs::write(project.join("main.txt"), "ordinary source").unwrap();
        // The link is named like an ordinary folder: nothing about the name
        // itself gives away where it leads.
        symlink(&secrets, project.join("shared")).unwrap();

        let hits = grep_blocking(
            project.to_string_lossy().into_owned(),
            "sentinel".into(),
            Some("txt".into()),
            false,
        )
        .unwrap();
        assert_eq!(
            hits.len(),
            0,
            "a search of the project read a file through a link into a protected directory"
        );

        let found = search_files_blocking(project.to_string_lossy().into_owned(), "credentials".into())
            .unwrap();
        assert_eq!(found.len(), 0, "a filename search walked through the same link");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_search_does_not_follow_a_link_out_of_the_folder_it_was_given() {
        // The denylist is a list of secrets. The boundary the Permission Guard
        // actually promises is the folder the user opened — searching inside it
        // raises no dialog — so a link to any ordinary directory outside it is
        // not followed. Nothing here is denylisted; the folder simply is not
        // the one being searched.
        let (root, _turn) = temp_root("outside");
        let elsewhere = root.join("elsewhere");
        fs::create_dir_all(&elsewhere).unwrap();
        fs::write(elsewhere.join("notes.txt"), "private SENTINEL").unwrap();

        let project = root.join("project");
        fs::create_dir_all(&project).unwrap();
        fs::write(project.join("main.txt"), "ordinary source").unwrap();
        symlink(&elsewhere, project.join("shared")).unwrap();

        let hits = grep_blocking(
            project.to_string_lossy().into_owned(),
            "sentinel".into(),
            Some("txt".into()),
            false,
        )
        .unwrap();
        assert_eq!(hits.len(), 0, "a search read a file outside the folder it was given");

        let found = search_files_blocking(project.to_string_lossy().into_owned(), "notes".into()).unwrap();
        assert_eq!(found.len(), 0, "a filename search walked out through the same link");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn an_ordinary_link_inside_the_searched_folder_is_still_followed() {
        // The rule refuses links by where they lead, not by being links. A
        // project that symlinks one of its own folders must keep working, or
        // the rule just becomes the next thing that breaks ordinary work.
        let (root, _turn) = temp_root("ordinary");
        let project = root.join("project");
        let real = project.join("packages").join("lib");
        fs::create_dir_all(&real).unwrap();
        fs::write(real.join("helper.txt"), "shared helper SENTINEL").unwrap();
        symlink(&real, project.join("lib")).unwrap();

        let hits = grep_blocking(
            project.to_string_lossy().into_owned(),
            "sentinel".into(),
            Some("txt".into()),
            false,
        )
        .unwrap();
        // Twice: once at its real path, once through the link. Being reachable
        // both ways is the point — the walk was not cut short.
        assert_eq!(hits.len(), 2, "a link to a folder inside the project was skipped");

        let _ = fs::remove_dir_all(&root);
    }

    // ── The boundary the guard asks about ────────────────────────────────────

    #[test]
    fn a_link_out_of_the_project_is_not_a_path_inside_the_project() {
        // The question the Permission Guard asks before it lets a read or a
        // write through without a dialog. A link inside the project is spelled
        // like a path inside the project and may lead anywhere, so the answer
        // comes from where the path leads, not from how it is spelled.
        let (root, _turn) = temp_root("inside-root");
        let outside = root.join("outside");
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("tax.pdf"), "private").unwrap();

        let project = root.join("project");
        fs::create_dir_all(project.join("src")).unwrap();
        fs::write(project.join("src").join("main.rs"), "fn main() {}").unwrap();
        symlink(&outside, project.join("vendor")).unwrap();

        let p = project.to_string_lossy().into_owned();
        assert!(
            fs_path_inside_root(p.clone(), project.join("src/main.rs").to_string_lossy().into_owned()),
            "an ordinary file in the project must still be free of a dialog"
        );
        assert!(
            !fs_path_inside_root(p.clone(), project.join("vendor/tax.pdf").to_string_lossy().into_owned()),
            "a file reached through a link out of the project is not inside it"
        );
        // A file that does not exist yet is the write case, and it is the one
        // canonicalize cannot answer on its own.
        assert!(
            fs_path_inside_root(p.clone(), project.join("src/new.rs").to_string_lossy().into_owned()),
            "a new file in the project must not start asking"
        );
        assert!(
            !fs_path_inside_root(p.clone(), project.join("vendor/new.txt").to_string_lossy().into_owned()),
            "a new file written through the link lands outside the project"
        );
        // A sibling whose name merely begins the same way is not inside it.
        let sibling = root.join("project-notes");
        fs::create_dir_all(&sibling).unwrap();
        assert!(
            !fs_path_inside_root(p.clone(), sibling.join("a.md").to_string_lossy().into_owned()),
            "matching a prefix of the folder name is not being inside the folder"
        );

        let _ = fs::remove_dir_all(&root);
    }

}

// Containment has nothing platform-specific about it once links are out of the
// picture, and these run everywhere on purpose: a rule only exercised on macOS
// is a rule nobody notices rotting on the two platforms CI also builds for.
#[cfg(test)]
mod pattern_tests {
    use super::*;

    fn finds(pattern: &str, line: &str) -> bool {
        Needle::new(pattern, true).unwrap().finds(line)
    }

    #[test]
    fn a_pattern_of_alternatives_finds_each_one_even_a_single_character() {
        assert!(finds("love|\u{2728}", "Spin now \u{2728}"));
        assert!(finds("a|b", "b"));
        assert!(!finds("love|\u{2728}", "Spin now"));
    }

    #[test]
    fn a_class_of_pictures_and_a_unicode_class_find_them() {
        assert!(finds("[\u{1F495}\u{1F3B2}]", "Made with \u{1F495} for date night"));
        assert!(!finds("[\u{1F495}\u{1F3B2}]", "Made with care"));
        assert!(finds("\\p{Extended_Pictographic}", "Roll \u{1F3B2}"));
        assert!(!finds("\\p{Extended_Pictographic}", "Roll the dice"));
    }

    #[test]
    fn a_pattern_ignores_case_as_plain_text_does() {
        assert!(finds("spinWheel|confetti", "function SpinWheel() {}"));
        assert!(Needle::new("SPINWHEEL", false).unwrap().finds("const spinwheel = 1;"));
    }

    #[test]
    fn plain_text_is_read_as_written() {
        let text = Needle::new("price ($)", false).unwrap();
        assert!(text.finds("<p>Price ($) per night</p>"));
        assert!(!text.finds("<p>Price per night</p>"));
    }

    #[test]
    fn a_pattern_that_cannot_be_read_or_is_too_large_is_refused_by_name() {
        for bad in ["(unclosed", "[z-a]", "a{1000}{1000}{1000}"] {
            match Needle::new(bad, true) {
                Err(e) => assert_eq!(e, NOT_A_PATTERN, "{bad}"),
                Ok(_) => panic!("{bad} was read as a pattern"),
            }
        }
    }
}

#[cfg(test)]
mod containment_tests {
    use super::*;

    /// The folder for one test, opened as its project.
    ///
    /// Opening it is what a real session does, and without it every command
    /// below is refused by the folder boundary — src/security/root_jail.rs.
    /// The turn comes back with it because that boundary is one table for the
    /// whole process, exactly as it is in the running app, and tests run side
    /// by side.
    fn scratch(name: &str) -> (PathBuf, std::sync::MutexGuard<'static, ()>) {
        // Not env::temp_dir(): on macOS it resolves under /private/var, which
        // the denylist refuses outright.
        let turn = crate::security::root_jail::test_turn();
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("fs-check-scratch")
            .join(format!("{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        crate::security::root_jail::set_root(&dir.to_string_lossy()).unwrap();
        (dir, turn)
    }

    #[test]
    fn a_record_of_the_project_tells_what_changed_and_leaves_dependencies_out() {
        let (dir, _turn) = scratch("snapshot");
        fs::create_dir_all(dir.join("src")).unwrap();
        fs::create_dir_all(dir.join("node_modules/pkg")).unwrap();
        fs::create_dir_all(dir.join(".git")).unwrap();
        fs::write(dir.join("src/cart.js"), "a").unwrap();
        fs::write(dir.join("node_modules/pkg/index.js"), "x").unwrap();
        fs::write(dir.join(".git/HEAD"), "x").unwrap();
        let before = snapshot_blocking(&dir.to_string_lossy()).unwrap();
        let names: Vec<&str> = before.files.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(names, vec!["src/cart.js"]);
        assert!(!before.cut);
        fs::write(dir.join("src/cart.js"), "abc").unwrap();
        fs::write(dir.join("src/new.js"), "n").unwrap();
        let after = snapshot_blocking(&dir.to_string_lossy()).unwrap();
        let cart = after.files.iter().find(|f| f.path == "src/cart.js").unwrap();
        assert_eq!(cart.size, 3);
        assert!(after.files.iter().any(|f| f.path == "src/new.js"));
    }

    #[test]
    fn a_search_leaves_out_dependencies_build_output_named_folders_and_generated_files() {
        let (root, _turn) = scratch("skips");
        for (dir, file) in [("src", "app.js"), ("node_modules/pkg", "index.js"), ("dist", "app.js"), ("venv/lib", "util.py"),
            ("Vendor/lib", "x.js"), ("cache", "a.js"), ("src", "app.min.js"), ("src", "yarn.lock")] {
            fs::create_dir_all(root.join(dir)).unwrap();
            fs::write(root.join(dir).join(file), "const marker = 1;\n").unwrap();
        }
        fs::write(root.join("src").join("big.js"), "const marker = 2;\n".repeat(80_000)).unwrap();
        let dir = root.to_string_lossy().into_owned();

        let hits = grep_skipping(dir.clone(), "marker".into(), None, false, vec!["Cache".into()]).unwrap();
        let paths: Vec<String> = hits.iter().map(|m| m.path.replace('\\', "/")).collect();
        assert_eq!(hits.len(), 1, "{paths:?}");
        assert!(paths[0].ends_with("src/app.js"), "{paths:?}");
        // Started inside a skipped folder, the search reads it.
        let inside = grep_blocking(root.join("node_modules").to_string_lossy().into_owned(), "marker".into(), None, false).unwrap();
        assert_eq!(inside.len(), 1);
        // A folder only the .gitignore names is read when it is not passed.
        assert_eq!(grep_blocking(dir, "marker".into(), None, false).unwrap().len(), 2);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_search_reads_a_pattern_across_the_folder_and_refuses_one_it_cannot_read() {
        let (root, _turn) = scratch("pattern");
        fs::write(root.join("index.html"), "<h1>Plan B</h1>\n<p>Made with \u{1F495}</p>\n").unwrap();
        fs::write(root.join("app.js"), "const total = 1;\n").unwrap();
        let dir = root.to_string_lossy().into_owned();

        let hits = grep_blocking(dir.clone(), "\u{1F495}|TOTAL".into(), None, true).unwrap();
        let lines: Vec<&str> = hits.iter().map(|m| m.line.as_str()).collect();
        assert_eq!(hits.len(), 2, "{lines:?}");
        assert!(grep_blocking(dir.clone(), "\u{1F495}|TOTAL".into(), None, false).unwrap().is_empty());
        assert_eq!(grep_blocking(dir, "(unclosed".into(), None, true).err().as_deref(), Some(NOT_A_PATTERN));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_question_that_cannot_be_answered_is_answered_no() {
        // The guard shows a dialog when this says no, so refusing on anything
        // unresolvable means an unanswerable case asks rather than assumes.
        let (root, _turn) = scratch("unanswerable");
        let project = root.join("project");
        fs::create_dir_all(&project).unwrap();
        let p = project.to_string_lossy().into_owned();

        assert!(!fs_path_inside_root(String::new(), p.clone()));
        assert!(!fs_path_inside_root(p.clone(), String::new()));
        assert!(!fs_path_inside_root(p.clone(), "   ".into()));
        // `..` has no file name to resolve, so containment cannot be judged and
        // the answer is no. `guard_path` refuses these outright as well.
        assert!(!fs_path_inside_root(p.clone(), format!("{p}/../escape.txt")));
        assert!(!fs_path_inside_root(
            root.join("not-here").to_string_lossy().into_owned(),
            p,
        ));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_protected_folder_spelled_in_other_letters_is_still_protected() {
        // macOS and Windows find `.SSH` when asked for `.ssh`. A file that does
        // not exist yet has nothing for canonicalize to resolve, so the only
        // thing standing between a new key file and the real folder is the
        // spelling check — and it must not care about case.
        let (root, _turn) = scratch("case");
        fs::create_dir_all(root.join(".ssh")).unwrap();
        for spelled in [".SSH", ".Ssh", ".sSh"] {
            let new_file = root.join(spelled).join("authorized_keys");
            assert!(
                guard_path(&new_file.to_string_lossy()).is_err(),
                "{spelled}/authorized_keys must be refused"
            );
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn bytes_come_back_as_base64_that_decodes_to_the_file() {
        let (root, _turn) = scratch("read-bytes");
        let f = root.join("thing.bin");
        // Every byte value, so a sign error or a masking mistake shows up.
        let raw: Vec<u8> = (0u16..=255).map(|b| b as u8).collect();
        fs::write(&f, &raw).unwrap();

        let out = read_base64_blocking(f.to_string_lossy().into_owned(), None).expect("a readable file");
        assert_eq!(out.bytes, 256);
        assert_eq!(decode(&out.base64), raw, "what came back must be the file");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn every_trailing_group_is_padded_correctly() {
        // 0, 1 and 2 bytes past a group is where base64 padding is decided.
        let (root, _turn) = scratch("read-bytes-pad");
        for len in 0..=8usize {
            let f = root.join(format!("f{len}"));
            let raw: Vec<u8> = (0..len).map(|i| (i * 37 + 11) as u8).collect();
            fs::write(&f, &raw).unwrap();
            let out = read_base64_blocking(f.to_string_lossy().into_owned(), None).unwrap();
            assert_eq!(decode(&out.base64), raw, "length {len} did not survive");
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_file_over_the_cap_is_refused_rather_than_cut_short() {
        // Half a PDF is not a shorter PDF — it fails to parse, which reads to
        // a model as a corrupt file rather than a large one.
        let (root, _turn) = scratch("read-bytes-cap");
        let f = root.join("big.bin");
        fs::write(&f, vec![7u8; 4096]).unwrap();
        let err = read_base64_blocking(f.to_string_lossy().into_owned(), Some(1024))
            .expect_err("over the cap must be refused");
        assert!(err.contains("limit"), "unexpected refusal: {err}");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn reading_bytes_obeys_the_same_denylist_as_reading_text() {
        let home = dirs::home_dir().expect("a home directory");
        assert!(read_base64_blocking(
            home.join(".ssh").join("id_ed25519").to_string_lossy().into_owned(),
            None
        )
        .is_err());
    }

    /// Base64 back to bytes, so the tests check a round trip rather than
    /// re-stating whatever the encoder happened to produce.
    fn decode(s: &str) -> Vec<u8> {
        const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut out = Vec::new();
        let mut acc = 0u32;
        let mut bits = 0u32;
        for ch in s.bytes() {
            if ch == b'=' {
                break;
            }
            let v = ALPHABET.iter().position(|&a| a == ch).expect("base64 alphabet") as u32;
            acc = (acc << 6) | v;
            bits += 6;
            if bits >= 8 {
                bits -= 8;
                out.push((acc >> bits) as u8);
            }
        }
        out
    }

    #[test]
    fn a_file_can_be_moved_and_what_it_held_arrives_intact() {
        let (root, _turn) = scratch("move");
        let src = root.join("old-name.txt");
        let dst = root.join("nested").join("new-name.txt");
        fs::write(&src, "contents that must survive\n").unwrap();

        move_file_blocking(
            src.to_string_lossy().into_owned(),
            dst.to_string_lossy().into_owned(),
        )
        .expect("an ordinary move");

        assert!(!src.exists(), "the source must be gone");
        assert_eq!(
            fs::read_to_string(&dst).unwrap(),
            "contents that must survive\n"
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_move_refuses_to_destroy_what_is_already_there() {
        // `mv` would overwrite. The destination's contents would be gone in one
        // call whose arguments the model chose.
        let (root, _turn) = scratch("move-clobber");
        let src = root.join("a.txt");
        let dst = root.join("b.txt");
        fs::write(&src, "source").unwrap();
        fs::write(&dst, "must not be lost").unwrap();

        let err = move_file_blocking(
            src.to_string_lossy().into_owned(),
            dst.to_string_lossy().into_owned(),
        )
        .expect_err("an existing destination must be refused");
        assert!(err.contains("already exists"), "unexpected refusal: {err}");
        assert_eq!(fs::read_to_string(&dst).unwrap(), "must not be lost");
        assert!(src.exists(), "a refused move must not have moved anything");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_move_cannot_reach_a_protected_location_at_either_end() {
        let (root, _turn) = scratch("move-guard");
        let src = root.join("a.txt");
        fs::write(&src, "x").unwrap();
        let home = dirs::home_dir().expect("a home directory");

        // Out of a protected location…
        assert!(move_file_blocking(
            home.join(".ssh").join("id_ed25519").to_string_lossy().into_owned(),
            root.join("stolen.txt").to_string_lossy().into_owned(),
        )
        .is_err());
        // …and into one.
        assert!(move_file_blocking(
            src.to_string_lossy().into_owned(),
            home.join(".ssh").join("authorized_keys").to_string_lossy().into_owned(),
        )
        .is_err());
        assert!(src.exists(), "a refused move must leave the source alone");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_directory_is_not_moved() {
        // What a directory held cannot be checkpointed, so moving one would be
        // the single change the undo history could not describe.
        let (root, _turn) = scratch("move-dir");
        let dir = root.join("a-folder");
        fs::create_dir_all(&dir).unwrap();
        let err = move_file_blocking(
            dir.to_string_lossy().into_owned(),
            root.join("b-folder").to_string_lossy().into_owned(),
        )
        .expect_err("a directory must be refused");
        assert!(err.contains("directory"), "unexpected refusal: {err}");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn an_ordinary_path_in_the_folder_is_inside_it_and_a_sibling_is_not() {
        let (root, _turn) = scratch("plain");
        let project = root.join("project");
        fs::create_dir_all(project.join("src")).unwrap();
        fs::write(project.join("src").join("main.rs"), "fn main() {}").unwrap();
        let sibling = root.join("project-notes");
        fs::create_dir_all(&sibling).unwrap();

        let p = project.to_string_lossy().into_owned();
        assert!(fs_path_inside_root(p.clone(), project.join("src/main.rs").to_string_lossy().into_owned()));
        assert!(fs_path_inside_root(p.clone(), project.join("src/new.rs").to_string_lossy().into_owned()));
        assert!(fs_path_inside_root(p.clone(), p.clone()), "the folder is inside itself");
        // Sharing the first characters of the name is not being inside it.
        assert!(!fs_path_inside_root(p, sibling.join("a.md").to_string_lossy().into_owned()));

        let _ = fs::remove_dir_all(&root);
    }

    /// Every file in `dir` whose name marks it as a write's temporary file.
    fn leftovers(dir: &Path) -> Vec<String> {
        fs::read_dir(dir).unwrap().flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n.contains(".hc-") && n.ends_with(".tmp"))
            .collect()
    }

    #[test]
    fn a_write_replaces_the_whole_file_and_leaves_nothing_behind() {
        let (dir, _turn) = scratch("write-whole");
        let file = dir.join("notes.txt");
        fs::write(&file, "the old contents, which are longer than the new ones\n").unwrap();
        write_file_blocking(file.to_string_lossy().into_owned(), "new\n".into(), None).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "new\n");
        let fresh = dir.join("fresh.txt");
        write_file_blocking(fresh.to_string_lossy().into_owned(), "made\n".into(), None).unwrap();
        assert_eq!(fs::read_to_string(&fresh).unwrap(), "made\n");
        assert!(leftovers(&dir).is_empty(), "left behind: {:?}", leftovers(&dir));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_listing_says_when_each_file_last_changed() {
        let (dir, _turn) = scratch("list-modified");
        fs::write(dir.join("a.txt"), "a\n").unwrap();
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as u64;
        let listed = list_dir_blocking(dir.to_string_lossy().into_owned()).unwrap();
        let entry = serde_json::to_value(&listed[0]).unwrap();
        let modified = entry["modified"].as_u64().unwrap_or(0);
        assert!(modified > now.saturating_sub(120_000) && modified <= now + 120_000, "{entry}");
        let _ = fs::remove_dir_all(&dir);
    }

    /// `text` as UTF-16 in the given order, with its byte-order mark first.
    fn utf16(text: &str, little: bool) -> Vec<u8> {
        std::iter::once(0xFEFF_u16).chain(text.encode_utf16())
            .flat_map(|u| if little { u.to_le_bytes() } else { u.to_be_bytes() })
            .collect()
    }

    #[test]
    fn a_utf16_file_is_read_as_its_text_with_its_mark_first() {
        let (dir, _turn) = scratch("utf16-read");
        // Long enough that its zero bytes would have marked it as binary.
        let words = "Grüße, état, 東京\r\n".repeat(60);
        for (name, little) in [("le.txt", true), ("be.txt", false)] {
            let file = dir.join(name);
            fs::write(&file, utf16(&words, little)).unwrap();
            let read = read_file_blocking(file.to_string_lossy().into_owned()).unwrap();
            assert_eq!(read, format!("\u{FEFF}{words}"), "{name}");
        }
        // A short one too, and one with nothing after its mark.
        let short = dir.join("short.txt");
        fs::write(&short, utf16("hi\n", true)).unwrap();
        assert_eq!(read_file_blocking(short.to_string_lossy().into_owned()).unwrap(), "\u{FEFF}hi\n");
        let empty = dir.join("empty.txt");
        fs::write(&empty, utf16("", true)).unwrap();
        assert_eq!(read_file_blocking(empty.to_string_lossy().into_owned()).unwrap(), "\u{FEFF}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn bytes_that_only_start_like_utf16_are_not_read_as_it() {
        // An odd number of bytes after the mark, a lone half of a pair, and
        // the mark of UTF-32: none is whole UTF-16 text.
        let odd = [0xFF, 0xFE, b'a', 0, b'b'];
        let lone = [0xFF, 0xFE, 0x00, 0xD8, b'a', 0];
        let wide = [0xFF, 0xFE, 0, 0, b'a', 0, 0, 0];
        for bytes in [&odd[..], &lone[..], &wide[..]] {
            assert!(utf16_text(bytes).is_none(), "{bytes:?}");
        }
        assert!(utf16_text(b"plain text").is_none());
        assert_eq!(utf16_text(&utf16("ok", false)).as_deref(), Some("\u{FEFF}ok"));
    }

    #[test]
    fn a_utf16_file_is_written_back_as_utf16_in_its_own_order() {
        let (dir, _turn) = scratch("utf16-write");
        for (name, little) in [("le.txt", true), ("be.txt", false)] {
            let file = dir.join(name);
            fs::write(&file, utf16("old\r\n", little)).unwrap();
            let path = file.to_string_lossy().into_owned();
            // Text as read, mark first: written with one mark, not two.
            write_file_blocking(path.clone(), "\u{FEFF}new\r\n".into(), None).unwrap();
            assert_eq!(fs::read(&file).unwrap(), utf16("new\r\n", little), "{name}");
            // Text without the mark, as a whole rewrite gives it: the mark is put back.
            write_file_blocking(path, "again\n".into(), None).unwrap();
            assert_eq!(fs::read(&file).unwrap(), utf16("again\n", little), "{name}");
        }
        assert!(leftovers(&dir).is_empty(), "left behind: {:?}", leftovers(&dir));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_file_that_is_not_utf16_is_written_as_utf8_as_before() {
        let (dir, _turn) = scratch("utf8-write");
        let plain = dir.join("plain.txt");
        fs::write(&plain, "old\n").unwrap();
        write_file_blocking(plain.to_string_lossy().into_owned(), "\u{FEFF}new\n".into(), None).unwrap();
        assert_eq!(fs::read(&plain).unwrap(), "\u{FEFF}new\n".as_bytes());
        // A binary file that merely starts with the mark is not taken for UTF-16.
        let binary = dir.join("data.bin");
        fs::write(&binary, [0xFF, 0xFE, 0x00, 0x01, 0x80]).unwrap();
        write_file_blocking(binary.to_string_lossy().into_owned(), "text\n".into(), None).unwrap();
        assert_eq!(fs::read(&binary).unwrap(), b"text\n");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_file_another_program_holds_is_said_so_in_words_only_on_windows() {
        // Windows' sharing and lock violations; elsewhere 32 is a broken pipe.
        assert!(held_open(Some(32), true) && held_open(Some(33), true));
        assert!(!held_open(Some(32), false) && !held_open(Some(5), true) && !held_open(None, true));
        let held = std::io::Error::from_raw_os_error(32);
        let said = io_words_on(&held, r"C:\proj\report.xlsx", true);
        assert!(said.starts_with("The file is open in another program"), "{said}");
        assert!(said.contains("\"report.xlsx\"") && said.contains("Close it there"), "{said}");
        let other = std::io::Error::new(std::io::ErrorKind::PermissionDenied, "denied");
        assert_eq!(io_words_on(&other, "/p/a.txt", true), "denied");
        assert_eq!(io_words_on(&held, "/p/a.txt", false), held.to_string());
    }

    #[test]
    fn a_named_encoding_is_used_even_where_no_file_is_yet() {
        // How Undo puts back a UTF-16 file it deleted.
        let (dir, _turn) = scratch("utf16-named");
        let file = dir.join("gone.txt");
        write_file_blocking(file.to_string_lossy().into_owned(), "\u{FEFF}back\n".into(), Some("utf-16be".into())).unwrap();
        assert_eq!(fs::read(&file).unwrap(), utf16("back\n", false));
        // Named, it wins over what the file is now.
        write_file_blocking(file.to_string_lossy().into_owned(), "le\n".into(), Some("utf-16le".into())).unwrap();
        assert_eq!(fs::read(&file).unwrap(), utf16("le\n", true));
        write_file_blocking(file.to_string_lossy().into_owned(), "eight\n".into(), Some("utf-8".into())).unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"eight\n");
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn an_ordinary_file_is_swapped_in_whole_and_keeps_its_permissions() {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};
        let (dir, _turn) = scratch("write-swap");
        let file = dir.join("build.sh");
        fs::write(&file, "echo old\n").unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
        let before = fs::metadata(&file).unwrap().ino();
        write_file_blocking(file.to_string_lossy().into_owned(), "echo new\n".into(), None).unwrap();
        let after = fs::metadata(&file).unwrap();
        // A new file renamed over the old one, never the old one rewritten.
        assert_ne!(after.ino(), before);
        assert_eq!(after.permissions().mode() & 0o777, 0o755);
        assert_eq!(fs::read_to_string(&file).unwrap(), "echo new\n");
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_stays_a_link_and_the_file_it_names_is_written() {
        let (dir, _turn) = scratch("write-link");
        let real = dir.join("real.txt");
        let link = dir.join("link.txt");
        fs::write(&real, "old\n").unwrap();
        std::os::unix::fs::symlink(&real, &link).unwrap();
        write_file_blocking(link.to_string_lossy().into_owned(), "new\n".into(), None).unwrap();
        assert!(fs::symlink_metadata(&link).unwrap().file_type().is_symlink());
        assert_eq!(fs::read_to_string(&real).unwrap(), "new\n");
        assert!(leftovers(&dir).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_file_with_two_names_is_written_in_place_so_both_see_it() {
        use std::os::unix::fs::MetadataExt;
        let (dir, _turn) = scratch("write-hardlink");
        let one = dir.join("one.txt");
        let two = dir.join("two.txt");
        fs::write(&one, "old\n").unwrap();
        fs::hard_link(&one, &two).unwrap();
        let before = fs::metadata(&one).unwrap().ino();
        write_file_blocking(one.to_string_lossy().into_owned(), "new\n".into(), None).unwrap();
        assert_eq!(fs::metadata(&one).unwrap().ino(), before);
        assert_eq!(fs::read_to_string(&two).unwrap(), "new\n");
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_that_takes_no_new_file_still_lets_its_file_be_written() {
        use std::os::unix::fs::PermissionsExt;
        let (dir, _turn) = scratch("write-closed-dir");
        let file = dir.join("config.txt");
        fs::write(&file, "old\n").unwrap();
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o555)).unwrap();
        let result = write_file_blocking(file.to_string_lossy().into_owned(), "new\n".into(), None);
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o755)).unwrap();
        result.unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "new\n");
        assert!(leftovers(&dir).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_read_only_file_is_still_refused() {
        let (dir, _turn) = scratch("write-readonly");
        let file = dir.join("locked.txt");
        fs::write(&file, "old\n").unwrap();
        let mut perms = fs::metadata(&file).unwrap().permissions();
        perms.set_readonly(true);
        fs::set_permissions(&file, perms.clone()).unwrap();
        let result = write_file_blocking(file.to_string_lossy().into_owned(), "new\n".into(), None);
        #[allow(clippy::permissions_set_readonly_false)]
        perms.set_readonly(false);
        fs::set_permissions(&file, perms).unwrap();
        assert!(result.is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), "old\n");
        assert!(leftovers(&dir).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod windows_name_tests {
    use super::windows_name_problem;

    #[test]
    fn a_name_windows_keeps_for_a_device_is_named_as_the_reason() {
        for p in [r"C:\p\CON", r"C:\p\nul.txt", "src/com1.js", r"C:\p\LPT9\a.txt", "aux .md"] {
            let why = windows_name_problem(p).unwrap_or_default();
            assert!(why.contains("keeps for a device"), "{p}: {why}");
        }
    }

    #[test]
    fn a_name_ending_in_a_dot_or_a_space_is_named_as_the_reason() {
        for p in [r"C:\p\notes.", "src/readme ", r"C:\p\dir.\a.txt"] {
            let why = windows_name_problem(p).unwrap_or_default();
            assert!(why.contains("ends in a dot or a space"), "{p}: {why}");
        }
    }

    #[test]
    fn ordinary_names_and_the_drive_pass() {
        for p in [r"C:\p\console.js", r"C:\p\src\Context.tsx", "src/com10.js", "lpt.txt", r"C:\p\.env.example", "./a/../b.txt"] {
            assert_eq!(windows_name_problem(p), None, "{p}");
        }
    }
}

/// What only Windows can show: a reserved name refused, a long path written
/// and read, and another drive outside the project.
#[cfg(all(test, windows))]
mod windows_path_tests {
    use super::*;

    fn scratch(name: &str) -> (PathBuf, std::sync::MutexGuard<'static, ()>) {
        let turn = crate::security::root_jail::test_turn();
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("fs-check-scratch")
            .join(format!("{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        crate::security::root_jail::set_root(&dir.to_string_lossy()).unwrap();
        (dir, turn)
    }

    #[test]
    fn a_reserved_name_is_refused_before_anything_is_written() {
        let (dir, _turn) = scratch("win-reserved");
        let target = dir.join("NUL.txt");
        let err = write_file_blocking(target.to_string_lossy().into_owned(), "x".into(), None).unwrap_err();
        assert!(err.contains("keeps for a device"), "{err}");
        let err = write_file_blocking(dir.join("notes.").to_string_lossy().into_owned(), "x".into(), None).unwrap_err();
        assert!(err.contains("ends in a dot or a space"), "{err}");
        crate::security::root_jail::clear_root();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_path_longer_than_the_old_limit_is_written_and_read() {
        let (dir, _turn) = scratch("win-long");
        let mut deep = dir.clone();
        while deep.to_string_lossy().len() < 300 {
            deep = deep.join("a-folder-name-that-makes-the-path-long");
        }
        let file = deep.join("file.txt");
        write_file_blocking(file.to_string_lossy().into_owned(), "long\n".into(), None).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "long\n");
        crate::security::root_jail::clear_root();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_file_another_program_holds_open_is_said_so_for_a_write_a_move_and_a_delete() {
        use std::os::windows::fs::OpenOptionsExt;
        let (dir, _turn) = scratch("win-held");
        let file = dir.join("held.txt");
        fs::write(&file, "old\n").unwrap();
        let path = file.to_string_lossy().into_owned();
        // Opened with no sharing, as a program that locks its file does.
        let hold = fs::OpenOptions::new().read(true).share_mode(0).open(&file).unwrap();
        let wrote = write_file_blocking(path.clone(), "new\n".into(), None).unwrap_err();
        assert!(wrote.contains("open in another program"), "{wrote}");
        let moved = move_file_blocking(path.clone(), dir.join("moved.txt").to_string_lossy().into_owned()).unwrap_err();
        assert!(moved.contains("open in another program"), "{moved}");
        let deleted = delete_file_blocking(path.clone()).unwrap_err();
        assert!(deleted.contains("open in another program"), "{deleted}");
        assert!(leftovers(&dir).is_empty(), "left behind: {:?}", leftovers(&dir));
        drop(hold);
        write_file_blocking(path, "new\n".into(), None).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "new\n");
        crate::security::root_jail::clear_root();
        let _ = fs::remove_dir_all(&dir);
    }

    /// Every file in `dir` whose name marks it as a write's temporary file.
    fn leftovers(dir: &Path) -> Vec<String> {
        fs::read_dir(dir).unwrap().flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n.contains(".hc-") && n.ends_with(".tmp"))
            .collect()
    }

    #[test]
    fn another_drive_is_outside_the_project() {
        let (dir, _turn) = scratch("win-outside");
        assert!(crate::security::root_jail::check(r"C:\hcx-not-the-project\a.txt").is_err());
        assert!(crate::security::root_jail::check(&dir.join("inside.txt").to_string_lossy()).is_ok());
        crate::security::root_jail::clear_root();
        let _ = fs::remove_dir_all(&dir);
    }
}
