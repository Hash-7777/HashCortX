// ==============================================================
// The ERP's daily backup files
//
// A business's records live in the app's own storage. That storage is one
// folder on one disk, keyed to the app, and anything that clears the app's
// data clears them with it. A shop needs a copy it can open, move and restore
// from, made without anyone remembering to.
//
// So the ERP writes each system's backup — the same file "Backup (JSON)"
// saves, which "Restore a backup" reads — to:
//
//   ~/.hashcortx/erp-backups/<system id>/<YYYY-MM-DD>.json
//
// one file a day, replaced with the latest state each time records change
// that day, and the newest 30 days kept per system. The folder is under the
// app's own private folder (security/private_dir.rs).
//
// JS calls:
//   invoke("erp_backup_write", { system, day, content }) → the file's name
//   invoke("erp_backups_reveal")                       → opens the folder
//
// The caller names no path: the system id and the day are checked to be
// exactly what they say, so neither can point anywhere else, and the content
// must be a JSON object, so a broken write cannot replace a good backup.
// Written atomically: a temporary file beside it, then a rename.
// ==============================================================

use std::fs;
use std::path::{Path, PathBuf};

/// How many daily files are kept per system; older ones are removed.
const KEEP_DAYS: usize = 30;

/// The largest backup written. Generous for records kept as text; it exists so
/// a runaway caller cannot fill a disk.
const MAX_BACKUP_BYTES: usize = 64_000_000;

fn root_in(home: &Path) -> PathBuf {
    home.join(".hashcortx").join("erp-backups")
}

fn root() -> PathBuf {
    root_in(&dirs::home_dir().unwrap_or_else(|| PathBuf::from(".")))
}

/// A system id as the ERP makes them: letters, digits, `_` and `-`, nothing else.
fn system_ok(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// A day written YYYY-MM-DD, with a month and a day that can exist.
fn day_ok(day: &str) -> bool {
    let b = day.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return false;
    }
    let digits = |r: std::ops::Range<usize>| b[r].iter().all(u8::is_ascii_digit);
    if !(digits(0..4) && digits(5..7) && digits(8..10)) {
        return false;
    }
    let month: u32 = day[5..7].parse().unwrap_or(0);
    let date: u32 = day[8..10].parse().unwrap_or(0);
    (1..=12).contains(&month) && (1..=31).contains(&date)
}

/// Write one system's backup for one day, and keep only the newest days.
fn write_in(root: &Path, system: &str, day: &str, content: &str) -> Result<String, String> {
    if !system_ok(system) {
        return Err("that is not a system id".into());
    }
    if !day_ok(day) {
        return Err("that is not a day".into());
    }
    if content.len() > MAX_BACKUP_BYTES {
        return Err(format!(
            "the backup is too large to write ({} bytes, limit {MAX_BACKUP_BYTES})",
            content.len()
        ));
    }
    match serde_json::from_str::<serde_json::Value>(content) {
        Ok(serde_json::Value::Object(_)) => {}
        Ok(_) => return Err("a backup must be one JSON object".into()),
        Err(e) => return Err(format!("the backup is not valid JSON: {e}")),
    }

    let dir = root.join(system);
    crate::security::private_dir::create(&dir)
        .map_err(|e| format!("the backup folder could not be made: {e}"))?;
    let name = format!("{day}.json");
    let tmp = dir.join(format!(".{day}.{}.tmp", std::process::id()));
    fs::write(&tmp, content.as_bytes())
        .map_err(|e| format!("the backup could not be written: {e}"))?;
    fs::rename(&tmp, dir.join(&name)).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("the backup could not be put in place: {e}")
    })?;
    prune(&dir);
    Ok(name)
}

/// Remove all but the newest `KEEP_DAYS` daily files. Only files named as this
/// writes them are touched; anything else a person put there stays.
fn prune(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut days: Vec<String> = entries
        .filter_map(|e| e.ok())
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| n.len() == 15 && n.ends_with(".json") && day_ok(&n[..10]))
        .collect();
    days.sort();
    let extra = days.len().saturating_sub(KEEP_DAYS);
    for old in &days[..extra] {
        let _ = fs::remove_file(dir.join(old));
    }
}

/// Write a system's backup for the day. Returns the file's name.
#[tauri::command]
pub fn erp_backup_write(system: String, day: String, content: String) -> Result<String, String> {
    write_in(&root(), &system, &day, &content)
}

/// Open the backups folder in the system's file manager, making it if needed.
#[tauri::command]
pub fn erp_backups_reveal() -> Result<(), String> {
    let dir = root();
    crate::security::private_dir::create(&dir)
        .map_err(|e| format!("the backup folder could not be made: {e}"))?;
    tauri_plugin_opener::open_path(&dir, None::<&str>)
        .map_err(|e| format!("the backup folder could not be opened: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("hc-erp-backup-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    fn files(dir: &Path) -> Vec<String> {
        let mut v: Vec<String> = fs::read_dir(dir)
            .map(|r| {
                r.filter_map(|e| e.ok())
                    .filter_map(|e| e.file_name().into_string().ok())
                    .collect()
            })
            .unwrap_or_default();
        v.sort();
        v
    }

    #[test]
    fn backups_go_under_the_apps_own_folder_one_file_a_day_per_system() {
        assert_eq!(
            root_in(Path::new("/home/sam")),
            Path::new("/home/sam/.hashcortx/erp-backups")
        );
        let root = scratch("place");
        assert_eq!(
            write_in(&root, "sys_ab12", "2026-12-12", r#"{"name":"Shop"}"#).unwrap(),
            "2026-12-12.json"
        );
        assert_eq!(
            fs::read_to_string(root.join("sys_ab12").join("2026-12-12.json")).unwrap(),
            r#"{"name":"Shop"}"#
        );
    }

    #[test]
    fn the_same_day_is_replaced_with_the_latest_and_leaves_one_file() {
        let root = scratch("replace");
        write_in(&root, "s1", "2026-12-12", r#"{"v":1}"#).unwrap();
        write_in(&root, "s1", "2026-12-12", r#"{"v":2}"#).unwrap();
        assert_eq!(files(&root.join("s1")), vec!["2026-12-12.json".to_string()]);
        assert_eq!(
            fs::read_to_string(root.join("s1").join("2026-12-12.json")).unwrap(),
            r#"{"v":2}"#
        );
    }

    #[test]
    fn only_the_newest_days_are_kept_and_nothing_else_in_the_folder_is_touched() {
        let root = scratch("prune");
        fs::create_dir_all(root.join("s1")).unwrap();
        fs::write(root.join("s1").join("notes.txt"), "mine").unwrap();
        for d in 1..=(KEEP_DAYS + 5) {
            let day = format!("2026-{:02}-{:02}", 1 + (d - 1) / 28, 1 + (d - 1) % 28);
            write_in(&root, "s1", &day, "{}").unwrap();
        }
        let left = files(&root.join("s1"));
        assert_eq!(
            left.iter().filter(|n| n.ends_with(".json")).count(),
            KEEP_DAYS
        );
        assert!(left.contains(&"notes.txt".to_string()));
        assert!(
            !left.contains(&"2026-01-01.json".to_string()),
            "the oldest went first: {left:?}"
        );
    }

    #[test]
    fn an_id_or_a_day_that_could_name_another_place_is_refused() {
        let root = scratch("names");
        for id in ["", "../x", "a/b", "a\\b", "..", "sys 1", "s\u{0}"] {
            assert!(write_in(&root, id, "2026-12-12", "{}").is_err(), "{id:?}");
        }
        for day in [
            "",
            "2026-13-01",
            "2026-12-32",
            "2026/12/12",
            "../../a",
            "2026-12-1x",
            "2026-12-120",
        ] {
            assert!(write_in(&root, "s1", day, "{}").is_err(), "{day:?}");
        }
        assert!(!root.exists() || files(&root).is_empty());
    }

    #[test]
    fn content_that_is_not_one_object_is_refused_and_the_good_file_survives() {
        let root = scratch("content");
        write_in(&root, "s1", "2026-12-12", r#"{"keep":true}"#).unwrap();
        assert!(write_in(&root, "s1", "2026-12-12", "[1,2]").is_err());
        assert!(write_in(&root, "s1", "2026-12-12", "not json").is_err());
        let huge = format!("{{\"x\":\"{}\"}}", "y".repeat(MAX_BACKUP_BYTES));
        assert!(write_in(&root, "s1", "2026-12-12", &huge)
            .unwrap_err()
            .contains("too large"));
        assert_eq!(
            fs::read_to_string(root.join("s1").join("2026-12-12.json")).unwrap(),
            r#"{"keep":true}"#
        );
        assert_eq!(files(&root.join("s1")).len(), 1);
    }
}
