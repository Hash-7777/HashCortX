// ==============================================================
// Word and Excel files for the coding agent
//
// JS calls: invoke("office_text", { path }) -> the file as lines,
//           invoke("office_change", { path, was, now }) -> what it now
//             shows, how much changed, and what is worth saying.
// Called only by js/code/office.js, after the Permission Guard said yes, and
// by platform/tauri/undo.js to put a change back that was undone.
//
// The reading and writing itself is in src/office. A file is held to the
// rules every other file the agent touches is held to: the open project, the
// places never opened, and a write that leaves the old file whole if it
// fails part-way. Only a file that is there is changed; nothing is made.
// ==============================================================

use std::fs;
use std::path::Path;

use serde::Serialize;

use super::{fs as files, off_main};
use crate::office;

/// The largest file read or changed.
const LARGEST: u64 = 25_000_000;

#[derive(Serialize)]
pub struct Changed {
    text: String,
    count: usize,
    what: &'static str,
    notes: Vec<String>,
    bytes: usize,
}

fn open(path: &str) -> Result<(office::Kind, Vec<u8>), String> {
    files::guard_agent_path(path)?;
    let p = Path::new(path);
    let kind = office::kind_of(p).ok_or_else(|| format!("\"{path}\" is not a .docx or .xlsx file."))?;
    let meta = fs::metadata(p).map_err(|e| format!("Cannot access \"{path}\": {e}"))?;
    if !meta.is_file() {
        return Err(format!("\"{path}\" is a folder, not a file."));
    }
    if meta.len() > LARGEST {
        return Err(format!("\"{path}\" is {} MB, over the {} MB a Word or Excel file is worked with at.", meta.len() / 1_000_000, LARGEST / 1_000_000));
    }
    Ok((kind, fs::read(p).map_err(|e| files::io_words(&e, path))?))
}

#[tauri::command]
pub async fn office_text(path: String) -> Result<String, String> {
    off_main(move || {
        let (kind, bytes) = open(&path)?;
        office::view(kind, bytes)
    })
    .await
}

#[tauri::command]
pub async fn office_change(path: String, was: String, now: String) -> Result<Changed, String> {
    off_main(move || change(&path, &was, &now)).await
}

fn change(path: &str, was: &str, now: &str) -> Result<Changed, String> {
    let (kind, bytes) = open(path)?;
    let done = office::change(kind, bytes, was, now)?;
    files::write_whole(Path::new(path), &done.bytes).map_err(|e| files::io_words(&e, path))?;
    Ok(Changed { text: done.text, count: done.count, what: done.what, notes: done.notes, bytes: done.bytes.len() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_word_or_excel_file_inside_the_project_is_opened() {
        let _turn = crate::security::root_jail::test_turn();
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("target").join("office-scratch").join(format!("open-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("in")).unwrap();
        crate::security::root_jail::set_root(&dir.join("in").to_string_lossy()).unwrap();
        let at = |n: &str| dir.join(n).to_string_lossy().into_owned();
        for n in ["in/a.docx", "out.docx", "in/a.txt"] {
            fs::write(at(n), "not a package").unwrap();
        }
        assert!(open(&at("in/a.docx")).is_ok());
        assert!(open(&at("out.docx")).is_err(), "a file outside the open project");
        assert!(open(&at("in/a.txt")).err().unwrap().contains("not a .docx or .xlsx"));
        assert!(open(&at("in/none.xlsx")).err().unwrap().contains("Cannot access"));
        // What is not really one is left exactly as it was.
        assert!(change(&at("in/a.docx"), "", "x").is_err());
        assert_eq!(fs::read_to_string(at("in/a.docx")).unwrap(), "not a package");
        let _ = fs::remove_dir_all(&dir);
    }
}
