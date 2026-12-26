// ==============================================================
// Undo checkpoints for the coding agent
//
// Before the agent writes or deletes a file, the previous contents are saved
// here so the change can be put back. Records live at:
//   ~/.hashcortx/checkpoints/<id>.json
//
// JS calls:
//   invoke("checkpoint_save", { path })  → record   (reads the file itself)
//   invoke("checkpoint_seal", { id })               (after the change)
//   invoke("checkpoint_changed", { id }) → bool | null
//   invoke("checkpoint_read", { id })    → record
//   invoke("checkpoint_put_back", { id })           (a Word or Excel file)
//   invoke("checkpoint_drop", { id })
//
// WHY THE FILE IS READ HERE RATHER THAN PASSED IN
// -----------------------------------------------
// `fs_read_file` does not always return a file's contents. For a binary file or
// one over its size cap it returns a human-readable note about the file
// instead. That is right for a model reading code and catastrophic for a
// checkpoint: restoring one would overwrite the user's file with a sentence
// describing it. Reading here means the record either holds the real text or
// is honestly marked as something that cannot be restored.
//
// The path still goes through the same guard as `fs_read_file` — without it,
// saving a checkpoint of a protected file and reading it straight back would
// be a way around the filesystem denylist.
//
// WHY THIS IS A RUST COMMAND AND NOT A FILE WRITE
// -----------------------------------------------
// `~/.hashcortx` is in the filesystem denylist, so `fs_write_file` refuses it
// and so does the shell. That is deliberate: it keeps the agent out of the
// audit log. It has to keep the agent out of the undo history too — an agent
// that can delete the record of what a file used to be can make a change
// unrecoverable. These commands take no caller-supplied directory, only an id
// this file generated, so there is nothing here to point somewhere else.
//
// A text file is NOT restored here. The renderer reads the record back and
// writes it through `fs_write_file`, which means a restore passes the same
// denylist as any other write. A Word or Excel file is: its bytes never leave
// this side, and `checkpoint_put_back` writes them behind the same gate.
// ==============================================================

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

/// Largest file whose previous contents are kept.
///
/// Matches the read cap in `fs.rs`: past this size the agent is working with
/// excerpts anyway, and copying hundreds of megabytes into the home directory
/// to make a button work is a worse outcome than saying the button cannot.
const MAX_CHECKPOINT_BYTES: usize = 8_000_000;

/// How long a checkpoint nobody answered is kept.
///
/// Records are removed when the change is kept and when it is undone, and for a
/// long time that was the only way one ever went away. Closing the app with a
/// change still pending left the copy behind for good — so a directory of file
/// contents, in plain text, in the home directory, only ever grew.
///
/// A week, because a checkpoint exists so a change can be taken back shortly
/// after it was made. Long after that the file has moved on, and writing the old
/// contents over it would be a change of its own rather than an undo.
const MAX_CHECKPOINT_AGE_DAYS: i64 = 7;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Checkpoint {
    pub id: String,
    /// The file this record can restore.
    pub path: String,
    /// The contents before the change. `None` when the file did not exist, so
    /// undoing means deleting it rather than writing something back.
    pub content: Option<String>,
    /// Whether the file was there at all before the change.
    pub existed: bool,
    /// Set when the file existed but its contents could not be kept — too
    /// large, or not text. Recorded rather than skipped silently, so the panel
    /// can say the change cannot be undone instead of offering a button that
    /// would write the wrong thing.
    #[serde(default)]
    pub unrestorable: Option<String>,
    pub saved_at: String,
    /// What the file looked like right after the change: its length and a
    /// hash of its bytes, or "absent". Undo compares the file with it, so
    /// putting the old contents back over edits made since is asked about
    /// first. `None` on a record saved before this existed.
    #[serde(default)]
    pub after: Option<String>,
    /// "utf-16le" or "utf-16be" when the file was UTF-16, so a restore writes
    /// it back that way even where the file is no longer there. `None` for
    /// UTF-8, and on a record saved before this existed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub encoding: Option<String>,
    /// For a Word or Excel file, whose `content` is the lines it reads as:
    /// its own bytes, base64, kept in the record on the disk and never sent
    /// to the page. `checkpoint_put_back` writes them again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub packed: Option<String>,
    /// Whether it is such a file, told to the page in place of the bytes.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub office: bool,
}

impl Checkpoint {
    /// The record as the page sees it.
    fn told(mut self) -> Self {
        self.packed = None;
        self
    }
}

fn checkpoint_dir() -> PathBuf {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    home.join(".hashcortx").join("checkpoints")
}

/// Ids are generated here and used as a filename, so they must not be able to
/// name anything but a file in the checkpoint directory.
fn is_safe_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

fn record_path(id: &str) -> Result<PathBuf, String> {
    if !is_safe_id(id) {
        return Err("Invalid checkpoint id.".to_string());
    }
    Ok(checkpoint_dir().join(format!("{id}.json")))
}

/// A Word or Excel file as the lines it reads as and its bytes, or None for any other file.
fn capture_office(path: &str) -> Option<(String, String)> {
    let kind = crate::office::kind_of(std::path::Path::new(path))?;
    if fs::metadata(path).ok()?.len() as usize > MAX_CHECKPOINT_BYTES {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    let packed = crate::commands::fs::encode_base64(&bytes);
    // One that cannot be read as lines, locked with a password for one, is still put back whole.
    let text = crate::office::view(kind, bytes).unwrap_or_else(|why| format!("[{why}]\n"));
    Some((text, packed))
}

fn new_id() -> String {
    // Unique per write without pulling in a uuid crate: the time in
    // nanoseconds, plus a counter for the case where two writes land inside the
    // same tick — which a batch of parallel tool calls can genuinely do.
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{nanos:x}-{seq:x}")
}

/// Read what a file holds right now, ready to be put back later.
///
/// Returns `(content, existed, unrestorable)`.
fn capture(path: &str) -> (Option<String>, bool, Option<String>) {
    let meta = match fs::metadata(path) {
        Ok(m) => m,
        // No file is a perfectly good thing to remember: undoing the creation
        // of a file means deleting it again.
        Err(_) => return (None, false, None),
    };
    if meta.is_dir() {
        return (None, true, Some("that path is a directory".into()));
    }
    if meta.len() as usize > MAX_CHECKPOINT_BYTES {
        return (None, true, Some("the file is too large to keep a copy of".into()));
    }
    match fs::read(path) {
        // Only valid UTF-8, or UTF-16 that starts with its mark, is kept.
        // Writing back a lossy conversion of a binary file would corrupt it,
        // and a corrupted restore is worse than none. checkpoint_save names a
        // UTF-16 file's encoding, so Undo writes it back the same way.
        Ok(bytes) => match String::from_utf8(bytes) {
            Ok(text) => (Some(text), true, None),
            Err(e) => match crate::commands::fs::utf16_text(e.as_bytes()) {
                Some(text) => (Some(text), true, None),
                None => (None, true, Some("the file is not text".into())),
            },
        },
        Err(e) => (None, true, Some(format!("the file could not be read: {e}"))),
    }
}

#[tauri::command]
pub async fn checkpoint_save(path: String) -> Result<Checkpoint, String> {
    super::reading(move || checkpoint_save_blocking(path)).await
}

fn checkpoint_save_blocking(path: String) -> Result<Checkpoint, String> {
    // The same gate `fs_read_file` applies, boundary included. Without it this
    // command would read any file into a record that `checkpoint_read` hands
    // straight back — which is the denylist undone, and now the folder
    // boundary with it.
    crate::commands::fs::guard_agent_path(&path)?;

    let dir = checkpoint_dir();
    crate::security::private_dir::create(&dir).map_err(|e| e.to_string())?;

    let (content, existed, unrestorable, packed) = match capture_office(&path) {
        Some((text, packed)) => (Some(text), true, None, Some(packed)),
        None => {
            let (content, existed, unrestorable) = capture(&path);
            (content, existed, unrestorable, None)
        }
    };
    let encoding = content
        .as_ref()
        .and_then(|_| crate::commands::fs::utf16_file(std::path::Path::new(&path)))
        .map(|order| order.name().to_string());
    let record = Checkpoint {
        id: new_id(),
        path,
        content,
        existed,
        unrestorable,
        saved_at: chrono::Local::now().to_rfc3339(),
        after: None,
        encoding,
        office: packed.is_some(),
        packed,
    };

    let file = record_path(&record.id)?;
    let json = serde_json::to_string(&record).map_err(|e| e.to_string())?;
    fs::write(&file, json).map_err(|e| e.to_string())?;
    Ok(record.told())
}

/// What the panel needs to show a pending change, without its contents.
///
/// Deliberately not the whole record. Listing is done at startup, over every
/// change the user has not answered yet, and each record can hold up to 8 MB of
/// file text — pulling all of that into the renderer to draw a row saying which
/// file changed would be the wrong trade. The contents come back through
/// `checkpoint_read`, when someone actually asks to see or undo one.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointSummary {
    pub id: String,
    pub path: String,
    pub existed: bool,
    pub unrestorable: Option<String>,
    pub saved_at: String,
    /// How much text the record holds, so the panel can say something true
    /// about the change without reading it.
    pub bytes: u64,
}

/// Every change still waiting to be kept or undone, newest first.
///
/// Without this the undo history was write-only. Records were saved to disk and
/// only ever read back out of a map in the renderer's memory, so closing the app
/// with a change pending meant the button was gone on the next launch while the
/// copy stayed on disk for ever. Nothing listed the directory, so nothing could
/// offer the change back or clear it away.
///
/// Expired records are removed here rather than in a separate sweep: this is the
/// one call that already reads every file in the directory, and a cleanup that
/// only runs when someone is looking is a cleanup that cannot be forgotten.
#[tauri::command]
pub async fn checkpoint_list() -> Result<Vec<CheckpointSummary>, String> {
    super::changing(checkpoint_list_blocking).await
}

fn checkpoint_list_blocking() -> Result<Vec<CheckpointSummary>, String> {
    let dir = checkpoint_dir();
    let entries = match fs::read_dir(&dir) {
        Ok(e) => e,
        // No directory means no checkpoints, which is a perfectly good answer.
        Err(_) => return Ok(Vec::new()),
    };

    let cutoff = chrono::Local::now() - chrono::Duration::days(MAX_CHECKPOINT_AGE_DAYS);
    let mut out: Vec<CheckpointSummary> = Vec::new();

    for entry in entries.flatten() {
        let file = entry.path();
        if file.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let Ok(raw) = fs::read_to_string(&file) else {
            continue;
        };
        let Ok(record) = serde_json::from_str::<Checkpoint>(&raw) else {
            // A record that cannot be parsed cannot be restored either. Age it
            // out by the file's own timestamp so a corrupt one does not sit
            // there for ever, but never try to interpret it.
            let stale = entry
                .metadata()
                .and_then(|m| m.modified())
                .map(|t| chrono::DateTime::<chrono::Local>::from(t) < cutoff)
                .unwrap_or(false);
            if stale {
                let _ = fs::remove_file(&file);
            }
            continue;
        };

        let expired = chrono::DateTime::parse_from_rfc3339(&record.saved_at)
            .map(|t| t.with_timezone(&chrono::Local) < cutoff)
            // An unreadable timestamp falls back to the file's own, rather than
            // being treated as new for ever.
            .unwrap_or_else(|_| {
                entry
                    .metadata()
                    .and_then(|m| m.modified())
                    .map(|t| chrono::DateTime::<chrono::Local>::from(t) < cutoff)
                    .unwrap_or(false)
            });
        if expired {
            let _ = fs::remove_file(&file);
            continue;
        }

        out.push(CheckpointSummary {
            bytes: record.content.as_ref().map(|c| c.len() as u64).unwrap_or(0),
            id: record.id,
            path: record.path,
            existed: record.existed,
            unrestorable: record.unrestorable,
            saved_at: record.saved_at,
        });
    }

    // Newest first: the most recent change is the one someone is most likely to
    // be looking for.
    out.sort_by(|a, b| b.saved_at.cmp(&a.saved_at));
    Ok(out)
}

/// A file's length and a hash of its bytes, or "absent" when there is none.
///
/// Only compared with itself, to tell whether a file is still exactly as a
/// change left it. The hash is FNV-1a: stable across builds, with no crate to
/// add, and a change that is not an attack never lands on the same value.
fn fingerprint(path: &str) -> String {
    match fs::read(path) {
        Ok(bytes) => {
            let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
            for b in &bytes {
                hash ^= u64::from(*b);
                hash = hash.wrapping_mul(0x0100_0000_01b3);
            }
            format!("{}:{hash:016x}", bytes.len())
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => "absent".into(),
        Err(_) => "unreadable".into(),
    }
}

fn read_record(id: &str) -> Result<Checkpoint, String> {
    let file = record_path(id)?;
    let raw = fs::read_to_string(&file).map_err(|_| "That checkpoint is no longer available.")?;
    serde_json::from_str(&raw).map_err(|e| e.to_string())
}

/// Remember what the file looks like now, just after the change.
#[tauri::command]
pub async fn checkpoint_seal(id: String) -> Result<(), String> {
    super::changing(move || checkpoint_seal_blocking(id)).await
}

fn checkpoint_seal_blocking(id: String) -> Result<(), String> {
    let mut record = read_record(&id)?;
    crate::commands::fs::guard_path(&record.path)?;
    record.after = Some(fingerprint(&record.path));
    let json = serde_json::to_string(&record).map_err(|e| e.to_string())?;
    fs::write(record_path(&id)?, json).map_err(|e| e.to_string())
}

/// Whether the file has changed since the change was made: `None` when the
/// record carries nothing to compare with.
#[tauri::command]
pub async fn checkpoint_changed(id: String) -> Result<Option<bool>, String> {
    super::reading(move || checkpoint_changed_blocking(id)).await
}

fn checkpoint_changed_blocking(id: String) -> Result<Option<bool>, String> {
    let record = read_record(&id)?;
    crate::commands::fs::guard_path(&record.path)?;
    Ok(record.after.map(|after| {
        // A different length says so without reading the file.
        let len = fs::metadata(&record.path).map(|m| m.len().to_string()).ok();
        match (after.split_once(':'), len) {
            (Some((was, _)), Some(now)) if was != now => true,
            _ => fingerprint(&record.path) != after,
        }
    }))
}

#[tauri::command]
pub async fn checkpoint_read(id: String) -> Result<Checkpoint, String> {
    super::reading(move || checkpoint_read_blocking(id)).await
}

fn checkpoint_read_blocking(id: String) -> Result<Checkpoint, String> {
    read_record(&id).map(Checkpoint::told)
}

/// Put a Word or Excel file back exactly as it was, from the bytes in its
/// record. It takes the record's id and nothing else, so what is written and
/// where are both what was saved here; the path passes the same gate as any
/// write the agent makes.
#[tauri::command]
pub async fn checkpoint_put_back(id: String) -> Result<(), String> {
    super::changing(move || checkpoint_put_back_blocking(id)).await
}

fn checkpoint_put_back_blocking(id: String) -> Result<(), String> {
    use base64::Engine;
    let record = read_record(&id)?;
    crate::commands::fs::guard_agent_path(&record.path)?;
    let packed = record.packed.ok_or("That change can no longer be undone: its saved copy is gone.")?;
    let bytes = base64::engine::general_purpose::STANDARD.decode(packed).map_err(|_| "That change can no longer be undone: its saved copy cannot be read.")?;
    let path = std::path::Path::new(&record.path);
    if let Some(dir) = path.parent() {
        crate::commands::fs::guard_agent_path(&dir.to_string_lossy())?;
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    crate::commands::fs::write_whole(path, &bytes).map_err(|e| crate::commands::fs::io_words(&e, &record.path))
}

#[tauri::command]
pub async fn checkpoint_drop(id: String) -> Result<(), String> {
    super::changing(move || checkpoint_drop_blocking(id)).await
}

fn checkpoint_drop_blocking(id: String) -> Result<(), String> {
    let file = record_path(&id)?;
    // Already gone is the state the caller wanted.
    let _ = fs::remove_file(file);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_id_cannot_name_a_file_outside_the_checkpoint_directory() {
        // The id becomes a filename, so traversal and separators are the whole
        // risk. Ids this file generates are hex and a dash.
        assert!(!is_safe_id("../../etc/passwd"));
        assert!(!is_safe_id("a/b"));
        assert!(!is_safe_id("a\\b"));
        assert!(!is_safe_id(".."));
        assert!(!is_safe_id(""));
        assert!(!is_safe_id(&"a".repeat(65)));
        assert!(record_path("../secret").is_err());
    }

    #[test]
    fn a_generated_id_is_accepted_and_ids_do_not_repeat() {
        let a = new_id();
        let b = new_id();
        assert!(is_safe_id(&a), "generated id must pass its own check: {a}");
        assert_ne!(a, b, "two checkpoints in a row must not share an id");
    }

    #[test]
    fn a_record_round_trips_including_the_file_did_not_exist_case() {
        let created = Checkpoint {
            id: "abc123".into(),
            path: "/tmp/x.txt".into(),
            content: None,
            existed: false,
            unrestorable: None,
            saved_at: "2026-08-03T00:00:00+00:00".into(),
            after: None,
            encoding: None,
            packed: None,
            office: false,
        };
        let json = serde_json::to_string(&created).unwrap();
        let back: Checkpoint = serde_json::from_str(&json).unwrap();
        // `existed: false` is what tells the panel to undo by deleting the file
        // rather than writing something back into it.
        assert!(!back.existed);
        assert!(back.content.is_none());
        assert!(back.unrestorable.is_none());
        assert_eq!(back.path, "/tmp/x.txt");
    }

    // ── What `capture` must never do ─────────────────────────────────────────

    /// The folder for one test, opened as its project.
    ///
    /// Opening it is what a real session does, and without it every command
    /// below is refused by the folder boundary — src/security/root_jail.rs.
    /// The turn comes back with it because that boundary is one table for the
    /// whole process, exactly as it is in the running app, and tests run side
    /// by side.
    fn scratch(name: &str) -> (std::path::PathBuf, std::sync::MutexGuard<'static, ()>) {
        // Not the OS temp dir: on macOS it resolves under /private/var, which
        // the denylist refuses, so these would fail for an unrelated reason.
        let turn = crate::security::root_jail::test_turn();
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("checkpoint-scratch")
            .join(format!("{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        crate::security::root_jail::set_root(&dir.to_string_lossy()).unwrap();
        (dir, turn)
    }

    #[test]
    fn a_missing_file_is_remembered_as_missing_rather_than_empty() {
        let (dir, _turn) = scratch("missing");
        let (content, existed, why) = capture(&dir.join("not-here.txt").to_string_lossy());
        assert!(!existed, "a file that is not there did not exist");
        assert!(content.is_none());
        assert!(why.is_none(), "this is a normal case, not a failure");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn text_is_kept_byte_for_byte() {
        let (dir, _turn) = scratch("text");
        let file = dir.join("a.txt");
        let original = "line one\nline two\r\n\ttabbed\n";
        fs::write(&file, original).unwrap();
        let (content, existed, why) = capture(&file.to_string_lossy());
        assert!(existed);
        assert!(why.is_none());
        // Line endings and whitespace must survive: a restore that "tidies" the
        // file is not a restore.
        assert_eq!(content.as_deref(), Some(original));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_utf16_file_is_kept_as_its_text_and_its_encoding() {
        let (dir, _turn) = scratch("utf16");
        let file = dir.join("notes.txt");
        let bytes: Vec<u8> = std::iter::once(0xFEFF_u16).chain("Grüße\r\n".encode_utf16()).flat_map(|u| u.to_le_bytes()).collect();
        fs::write(&file, &bytes).unwrap();
        let (content, existed, why) = capture(&file.to_string_lossy());
        assert!(existed);
        assert!(why.is_none(), "{why:?}");
        assert_eq!(content.as_deref(), Some("\u{FEFF}Grüße\r\n"));
        let record = checkpoint_save_blocking(file.to_string_lossy().into_owned()).unwrap();
        assert_eq!(record.encoding.as_deref(), Some("utf-16le"));
        let _ = checkpoint_drop_blocking(record.id);
        // A plain text file names none.
        fs::write(&file, "plain\n").unwrap();
        let plain = checkpoint_save_blocking(file.to_string_lossy().into_owned()).unwrap();
        assert!(plain.encoding.is_none());
        let _ = checkpoint_drop_blocking(plain.id);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_binary_file_is_marked_unrestorable_rather_than_mangled() {
        let (dir, _turn) = scratch("binary");
        let file = dir.join("a.bin");
        fs::write(&file, [0xff, 0xfe, 0x00, 0x01, 0x80]).unwrap();
        let (content, existed, why) = capture(&file.to_string_lossy());
        assert!(existed);
        // Keeping a lossy conversion would let the panel offer an undo that
        // corrupts the file. Refusing is the only safe answer.
        assert!(content.is_none(), "binary contents must not be kept as text");
        assert!(why.is_some(), "the reason has to reach the user");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_word_or_excel_file_is_kept_byte_for_byte_and_its_bytes_stay_here() {
        let (dir, _turn) = scratch("office");
        let file = dir.join("deal.docx");
        // Not a whole document, as one locked with a password is not to this app: kept all the same.
        let bytes = [0xD0, 0xCF, 0x11, 0xE0, 0x00, 0xFF, 0x80, 0x01];
        fs::write(&file, bytes).unwrap();
        let saved = checkpoint_save_blocking(file.to_string_lossy().into_owned()).unwrap();
        assert!(saved.office && saved.unrestorable.is_none() && saved.packed.is_none());
        assert!(saved.content.as_deref().is_some_and(|c| c.contains("password")));
        assert!(checkpoint_read_blocking(saved.id.clone()).unwrap().packed.is_none());
        fs::write(&file, b"changed").unwrap();
        checkpoint_put_back_blocking(saved.id.clone()).unwrap();
        assert_eq!(fs::read(&file).unwrap(), bytes);
        // Taken away altogether, it comes back too.
        fs::remove_file(&file).unwrap();
        checkpoint_put_back_blocking(saved.id.clone()).unwrap();
        assert_eq!(fs::read(&file).unwrap(), bytes);
        let _ = checkpoint_drop_blocking(saved.id);
        // A text file has no bytes kept this way, and is not put back by this.
        let text = dir.join("a.txt");
        fs::write(&text, "plain\n").unwrap();
        let plain = checkpoint_save_blocking(text.to_string_lossy().into_owned()).unwrap();
        assert!(!plain.office && checkpoint_put_back_blocking(plain.id.clone()).is_err());
        let _ = checkpoint_drop_blocking(plain.id);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_checkpoint_survives_being_written_read_back_and_dropped() {
        // The whole point of the feature: what the file held has to come back
        // out of the record byte for byte, from disk, after the file itself has
        // moved on.
        let (dir, _turn) = scratch("roundtrip");
        let file = dir.join("main.rs");
        let original = "fn main() {\n    println!(\"before\");\n}\n";
        fs::write(&file, original).unwrap();

        let saved = checkpoint_save_blocking(file.to_string_lossy().into_owned()).unwrap();
        assert!(saved.existed);
        assert!(saved.unrestorable.is_none());

        // The agent's change lands.
        fs::write(&file, "fn main() {}\n").unwrap();

        let read_back = checkpoint_read_blocking(saved.id.clone()).unwrap();
        assert_eq!(read_back.content.as_deref(), Some(original));
        assert_eq!(read_back.path, file.to_string_lossy());

        checkpoint_drop_blocking(saved.id.clone()).unwrap();
        assert!(
            checkpoint_read_blocking(saved.id).is_err(),
            "a dropped checkpoint must not still be readable"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn dropping_a_checkpoint_that_is_already_gone_is_not_an_error() {
        // Keeping and undoing both drop the record, and the panel may do either
        // twice on a double click. Being asked to remove nothing is success.
        assert!(checkpoint_drop_blocking("deadbeef-0".to_string()).is_ok());
    }

    // ── Listing, and clearing away what nobody answered ──────────────────────
    //
    // These write into the real checkpoint directory, because that is the only
    // place the commands look. Each one uses a file of its own and removes its
    // own records, so a developer's genuine pending changes are left alone.

    #[test]
    fn a_saved_checkpoint_can_be_found_again_without_knowing_its_id() {
        // The whole point: after a restart nothing remembers the id, so a
        // history that can only be read by id is a history nobody can reach.
        let (dir, _turn) = scratch("listed");
        let file = dir.join("main.rs");
        fs::write(&file, "fn main() {}\n").unwrap();

        let saved = checkpoint_save_blocking(file.to_string_lossy().into_owned()).unwrap();
        let listed = checkpoint_list_blocking().unwrap();
        let mine = listed
            .iter()
            .find(|c| c.id == saved.id)
            .expect("the saved record is listed");

        assert_eq!(mine.path, file.to_string_lossy());
        assert!(mine.existed);
        assert!(mine.unrestorable.is_none());
        assert_eq!(mine.bytes, "fn main() {}\n".len() as u64);

        checkpoint_drop_blocking(saved.id.clone()).unwrap();
        assert!(
            !checkpoint_list_blocking().unwrap().iter().any(|c| c.id == saved.id),
            "a dropped record must leave the list"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_list_carries_no_file_contents() {
        // Listing happens at startup over every unanswered change, and a record
        // can hold megabytes. Drawing a row that names a file must not pull the
        // file into the renderer — that is what checkpoint_read is for.
        let (dir, _turn) = scratch("no-content");
        let file = dir.join("secret.txt");
        fs::write(&file, "SENTINEL-not-in-the-list").unwrap();
        let saved = checkpoint_save_blocking(file.to_string_lossy().into_owned()).unwrap();

        let listed = checkpoint_list_blocking().unwrap();
        let json = serde_json::to_string(&listed).unwrap();
        assert!(
            !json.contains("SENTINEL-not-in-the-list"),
            "the summary must not carry what the file held"
        );
        // …and reading it back by id still does.
        assert_eq!(
            checkpoint_read_blocking(saved.id.clone())
                .unwrap()
                .content
                .as_deref(),
            Some("SENTINEL-not-in-the-list")
        );

        checkpoint_drop_blocking(saved.id).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_record_nobody_answered_is_cleared_away_once_it_is_old() {
        // Records went away when a change was kept and when it was undone, and
        // in no other case. Closing the app with a change pending left a copy of
        // the file, in plain text, in the home directory, for ever.
        let (dir, _turn) = scratch("expiry");
        let file = dir.join("old.txt");
        fs::write(&file, "contents").unwrap();
        let saved = checkpoint_save_blocking(file.to_string_lossy().into_owned()).unwrap();

        // Age the record past the limit by rewriting its own timestamp — the
        // same thing the passage of time would do.
        let record_file = record_path(&saved.id).unwrap();
        let mut aged: Checkpoint =
            serde_json::from_str(&fs::read_to_string(&record_file).unwrap()).unwrap();
        aged.saved_at = (chrono::Local::now()
            - chrono::Duration::days(MAX_CHECKPOINT_AGE_DAYS + 1))
        .to_rfc3339();
        fs::write(&record_file, serde_json::to_string(&aged).unwrap()).unwrap();

        let listed = checkpoint_list_blocking().unwrap();
        assert!(
            !listed.iter().any(|c| c.id == saved.id),
            "an expired record must not be offered as something to undo"
        );
        assert!(
            !record_file.exists(),
            "and the copy of the file must be gone from disk, not merely hidden"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_recent_record_is_kept() {
        // The rule has to hold in both directions, or the feature is just a
        // delayed way of losing an undo.
        let (dir, _turn) = scratch("kept");
        let file = dir.join("fresh.txt");
        fs::write(&file, "contents").unwrap();
        let saved = checkpoint_save_blocking(file.to_string_lossy().into_owned()).unwrap();

        assert!(
            checkpoint_list_blocking().unwrap().iter().any(|c| c.id == saved.id),
            "a change made moments ago must still be undoable"
        );
        assert!(record_path(&saved.id).unwrap().exists());

        checkpoint_drop_blocking(saved.id).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_protected_path_cannot_be_copied_into_a_checkpoint() {
        // Otherwise saving a checkpoint and reading it back would be a way
        // around the filesystem denylist.
        assert!(checkpoint_save_blocking("~/.ssh/id_ed25519".to_string()).is_err());
        assert!(checkpoint_save_blocking("/etc/passwd".to_string()).is_err());
    }

    #[test]
    fn a_file_left_as_the_change_made_it_reads_as_unchanged() {
        let (dir, _turn) = scratch("seal-same");
        let file = dir.join("a.txt");
        fs::write(&file, "before\n").unwrap();
        let saved = checkpoint_save_blocking(file.to_string_lossy().into_owned()).unwrap();
        fs::write(&file, "the agent's version\n").unwrap();
        checkpoint_seal_blocking(saved.id.clone()).unwrap();
        assert_eq!(checkpoint_changed_blocking(saved.id.clone()).unwrap(), Some(false));
        checkpoint_drop_blocking(saved.id).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_edit_made_after_the_change_is_noticed_even_at_the_same_length() {
        let (dir, _turn) = scratch("seal-edited");
        let file = dir.join("a.txt");
        fs::write(&file, "before\n").unwrap();
        let saved = checkpoint_save_blocking(file.to_string_lossy().into_owned()).unwrap();
        fs::write(&file, "agent\n").unwrap();
        checkpoint_seal_blocking(saved.id.clone()).unwrap();
        fs::write(&file, "yours\n").unwrap();
        assert_eq!(checkpoint_changed_blocking(saved.id.clone()).unwrap(), Some(true));
        fs::write(&file, "agent, and then some of yours\n").unwrap();
        assert_eq!(checkpoint_changed_blocking(saved.id.clone()).unwrap(), Some(true));
        checkpoint_drop_blocking(saved.id).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_deleted_file_that_is_back_again_is_noticed() {
        let (dir, _turn) = scratch("seal-deleted");
        let file = dir.join("a.txt");
        fs::write(&file, "before\n").unwrap();
        let saved = checkpoint_save_blocking(file.to_string_lossy().into_owned()).unwrap();
        fs::remove_file(&file).unwrap();
        checkpoint_seal_blocking(saved.id.clone()).unwrap();
        assert_eq!(checkpoint_changed_blocking(saved.id.clone()).unwrap(), Some(false));
        fs::write(&file, "a new file of yours\n").unwrap();
        assert_eq!(checkpoint_changed_blocking(saved.id.clone()).unwrap(), Some(true));
        checkpoint_drop_blocking(saved.id).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_record_with_nothing_to_compare_says_so() {
        let (dir, _turn) = scratch("seal-none");
        let file = dir.join("a.txt");
        fs::write(&file, "before\n").unwrap();
        let saved = checkpoint_save_blocking(file.to_string_lossy().into_owned()).unwrap();
        assert_eq!(checkpoint_changed_blocking(saved.id.clone()).unwrap(), None);
        // A record written before `after` existed reads back the same way.
        let old = r#"{"id":"x","path":"/p","content":"a","existed":true,"savedAt":"2026-08-03T00:00:00+00:00"}"#;
        assert!(serde_json::from_str::<Checkpoint>(old).unwrap().after.is_none());
        checkpoint_drop_blocking(saved.id).unwrap();
        let _ = fs::remove_dir_all(&dir);
    }
}
