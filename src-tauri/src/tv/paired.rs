//! The TVs that agreed to be used from this computer: the key each gave, and
//! the certificate it showed then. Kept in ~/.hashcortx/tv, a folder only this
//! account can enter.
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Paired {
    pub kind: String,
    pub host: String,
    pub key: String,
    pub fingerprint: String,
}

/// One change to the file at a time.
static TURN: Mutex<()> = Mutex::new(());

fn file() -> Result<PathBuf, String> {
    let home = dirs::home_dir().ok_or("This account has no home folder to keep a pairing in.")?;
    Ok(home.join(".hashcortx").join("tv").join("paired.json"))
}

fn all(path: &Path) -> Vec<Paired> {
    std::fs::read_to_string(path).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

fn save(path: &Path, list: &[Paired]) -> Result<(), String> {
    use std::io::Write;
    let why = |e: std::io::Error| format!("The pairing could not be kept: {e}");
    let dir = path.parent().unwrap_or(Path::new("."));
    crate::security::private_dir::create(dir).map_err(why)?;
    let next = path.with_extension("new");
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(&next).map_err(why)?.write_all(&serde_json::to_vec_pretty(list).unwrap_or_default()).map_err(why)?;
    std::fs::rename(&next, path).map_err(why)
}

fn put(path: &Path, tv: Paired) -> Result<(), String> {
    let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
    let mut list = all(path);
    list.retain(|p| !(p.kind == tv.kind && p.host == tv.host));
    list.push(tv);
    save(path, &list)
}

fn drop_from(path: &Path, kind: &str, host: &str) -> Result<bool, String> {
    let _turn = TURN.lock().unwrap_or_else(|e| e.into_inner());
    let mut list = all(path);
    let before = list.len();
    list.retain(|p| !(p.kind == kind && p.host == host));
    if list.len() == before {
        return Ok(false);
    }
    save(path, &list)?;
    Ok(true)
}

pub fn get(kind: &str, host: &str) -> Option<Paired> {
    all(&file().ok()?).into_iter().find(|p| p.kind == kind && p.host == host)
}

/// The pairing with this TV, or what to do to have one.
pub fn needed(kind: &str, host: &str) -> Result<Paired, String> {
    get(kind, host).ok_or_else(|| "This TV is not paired with HashCortX yet. Use the action pair: the TV asks on its own screen, and the person says yes there.".into())
}

pub fn keep(kind: &str, host: &str, key: &str, fingerprint: &str) -> Result<(), String> {
    put(&file()?, Paired { kind: kind.into(), host: host.into(), key: key.into(), fingerprint: fingerprint.into() })
}

pub fn forget(kind: &str, host: &str) -> Result<String, String> {
    Ok(if drop_from(&file()?, kind, host)? {
        "Forgotten: the key this TV gave is gone from this computer. The TV's own list of devices is cleared on the TV.".into()
    } else {
        "HashCortX keeps nothing for that TV.".into()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pairing_is_kept_once_for_this_account_only_and_forgotten() {
        let dir = std::env::temp_dir().join(format!("hashcortx-tv-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let path = dir.join("paired.json");
        let tv = |host: &str, key: &str| Paired { kind: "lg".into(), host: host.into(), key: key.into(), fingerprint: "f".into() };
        put(&path, tv("a", "1")).unwrap();
        put(&path, tv("b", "2")).unwrap();
        put(&path, tv("a", "3")).unwrap();
        assert_eq!(all(&path), [tv("b", "2"), tv("a", "3")]);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        }
        assert_eq!(drop_from(&path, "samsung", "a"), Ok(false));
        assert_eq!(drop_from(&path, "lg", "a"), Ok(true));
        assert_eq!(all(&path), [tv("b", "2")]);
        std::fs::write(&path, "not json").unwrap();
        assert!(all(&path).is_empty());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
