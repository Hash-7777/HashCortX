// ==============================================================
// Telling Chrome where the helper is, and taking that back
//
// Chrome starts a native helper only when a small file names it, and only
// for the extensions that file lists. Connect in Settings writes that file
// for this app, naming the HashCortX extension alone; Disconnect removes it,
// and Chrome can no longer start the helper at all.
//
//   macOS    ~/Library/Application Support/Google/Chrome/NativeMessagingHosts
//   Linux    ~/.config/google-chrome/NativeMessagingHosts
//   Windows  the file in ~/.hashcortx/browser, named by a key under
//            HKEY_CURRENT_USER\Software\Google\Chrome\NativeMessagingHosts
//
// The exact strings Chrome requires live here and nowhere else.
// ==============================================================

use serde_json::json;
use std::path::PathBuf;

/// The extension's id, fixed by the public key in extension/manifest.json.
pub const EXTENSION_ID: &str = "ecagldkhndpmohbciblledbjpabehfbi";
/// The helper's name, as the extension asks Chrome for it.
pub const HOST_NAME: &str = "com.hashcortx.browser";

/// The address Chrome gives the extension: the only caller that may start the helper.
pub fn origin() -> String {
    format!("chrome-extension://{EXTENSION_ID}/")
}

/// ~/.hashcortx/browser: the link, the site list, and on Windows the helper file.
pub fn link_dir() -> Option<PathBuf> {
    Some(dirs::home_dir()?.join(".hashcortx").join("browser"))
}

/// Chrome's own folder for this account; it is there once Chrome has run.
pub fn chrome_dir() -> Option<PathBuf> {
    let home = dirs::home_dir()?;
    if cfg!(target_os = "macos") {
        Some(home.join("Library/Application Support/Google/Chrome"))
    } else if cfg!(windows) {
        Some(dirs::data_local_dir()?.join("Google").join("Chrome").join("User Data"))
    } else {
        Some(home.join(".config/google-chrome"))
    }
}

/// Where the helper file is written.
pub fn host_file() -> Option<PathBuf> {
    let name = format!("{HOST_NAME}.json");
    if cfg!(windows) {
        Some(link_dir()?.join(name))
    } else {
        Some(chrome_dir()?.join("NativeMessagingHosts").join(name))
    }
}

/// The program Chrome is to start: this app, where it will still be next time.
///
/// An AppImage runs from a folder made fresh at every start, so the path
/// written is the AppImage file itself. A Mac app opened from a download
/// that macOS has not let settle runs from a temporary copy, and a path to
/// that copy would stop working; the person is asked to move the app first.
pub fn program() -> Result<PathBuf, String> {
    if let Some(image) = std::env::var_os("APPIMAGE") {
        let image = PathBuf::from(image);
        if image.is_file() {
            return Ok(image);
        }
    }
    let exe = std::env::current_exe().map_err(|_| "The app's own location was not found.".to_string())?;
    if exe.to_string_lossy().contains("/AppTranslocation/") {
        return Err("Move HashCortx into the Applications folder and open it from there, then connect Chrome.".into());
    }
    Ok(exe)
}

/// The helper file's text, naming `program` and the HashCortX extension only.
pub fn host_manifest(program: &std::path::Path) -> String {
    serde_json::to_string_pretty(&json!({
        "name": HOST_NAME,
        "description": "Lets the HashCortX extension reach the HashCortX app on this computer",
        "path": program.to_string_lossy(),
        "type": "stdio",
        "allowed_origins": [origin()],
    }))
    .unwrap_or_default()
}

/// Whether Chrome would start this app as the helper now.
pub fn connected() -> bool {
    let (Some(file), Ok(program)) = (host_file(), program()) else { return false };
    let named = std::fs::read(&file)
        .ok()
        .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
        .is_some_and(|v| v["path"].as_str() == Some(program.to_string_lossy().as_ref()) && v["allowed_origins"][0].as_str() == Some(origin().as_str()));
    named && registered(&file)
}

/// Writes the helper file, and on Windows the key that names it.
pub fn connect() -> Result<(), String> {
    let chrome = chrome_dir().filter(|d| d.is_dir()).ok_or("Chrome was not found for this account. Open Chrome once, then try again.")?;
    let program = program()?;
    let file = host_file().ok_or("Chrome's folder was not found.")?;
    let dir = file.parent().ok_or("Chrome's folder was not found.")?;
    if cfg!(windows) {
        crate::security::private_dir::create(dir).map_err(|_| "The app's folder could not be written.".to_string())?;
    } else {
        std::fs::create_dir_all(dir).map_err(|_| format!("Chrome's folder {} could not be written.", chrome.display()))?;
    }
    std::fs::write(&file, host_manifest(&program)).map_err(|_| "The helper file could not be written.".to_string())?;
    register(&file)
}

/// Removes the helper file and the key, so Chrome can no longer start the helper.
pub fn disconnect() -> Result<(), String> {
    unregister()?;
    match host_file() {
        Some(f) if f.exists() => std::fs::remove_file(f).map_err(|_| "The helper file could not be removed.".to_string()),
        _ => Ok(()),
    }
}

/// The extension's files, carried inside the app so a person who installed
/// the app has them: written to a folder they can drag onto Chrome's
/// Extensions page.
macro_rules! carried {
    ($($name:literal),* $(,)?) => {
        &[$(($name, include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/../extension/", $name)) as &[u8])),*]
    };
}
pub const EXTENSION_FILES: &[(&str, &[u8])] = carried![
    "manifest.json",
    "background.js",
    "page.js",
    "sites.js",
    "popup.html",
    "popup.css",
    "popup.js",
    "icons/icon-16.png",
    "icons/icon-32.png",
    "icons/icon-48.png",
    "icons/icon-128.png",
    "icons/mark.png",
];

/// ~/.hashcortx/browser/extension: where the extension's files are written.
pub fn extension_dir() -> Option<PathBuf> {
    Some(link_dir()?.join("extension"))
}

/// Writes the extension's files, this build's, into `dir`; files no longer carried are left alone.
pub fn write_extension(dir: &std::path::Path) -> Result<(), String> {
    for (name, bytes) in EXTENSION_FILES {
        let file = dir.join(name);
        if let Some(parent) = file.parent() {
            crate::security::private_dir::create(parent).map_err(|_| "The extension folder could not be made.".to_string())?;
        }
        std::fs::write(&file, bytes).map_err(|_| "The extension's files could not be written.".to_string())?;
    }
    Ok(())
}

#[cfg(windows)]
mod registry {
    use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegDeleteKeyW, RegGetValueW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_WRITE,
        REG_OPTION_NON_VOLATILE, REG_SZ, RRF_RT_REG_SZ,
    };

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn key() -> Vec<u16> {
        wide(&format!(r"Software\Google\Chrome\NativeMessagingHosts\{}", super::HOST_NAME))
    }

    pub fn set(file: &std::path::Path) -> Result<(), String> {
        let value = wide(&file.to_string_lossy());
        unsafe {
            let mut k: HKEY = std::ptr::null_mut();
            let made = RegCreateKeyExW(HKEY_CURRENT_USER, key().as_ptr(), 0, std::ptr::null(), REG_OPTION_NON_VOLATILE, KEY_WRITE, std::ptr::null(), &mut k, std::ptr::null_mut());
            if made != ERROR_SUCCESS {
                return Err("Chrome's setting for the helper could not be written.".into());
            }
            let set = RegSetValueExW(k, std::ptr::null(), 0, REG_SZ, value.as_ptr().cast(), (value.len() * 2) as u32);
            RegCloseKey(k);
            if set != ERROR_SUCCESS {
                return Err("Chrome's setting for the helper could not be written.".into());
            }
        }
        Ok(())
    }

    pub fn names(file: &std::path::Path) -> bool {
        let mut buf = vec![0u16; 1024];
        let mut len = (buf.len() * 2) as u32;
        let got = unsafe { RegGetValueW(HKEY_CURRENT_USER, key().as_ptr(), std::ptr::null(), RRF_RT_REG_SZ, std::ptr::null_mut(), buf.as_mut_ptr().cast(), &mut len) };
        if got != ERROR_SUCCESS {
            return false;
        }
        let n = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        String::from_utf16_lossy(&buf[..n]) == file.to_string_lossy()
    }

    pub fn remove() -> Result<(), String> {
        let gone = unsafe { RegDeleteKeyW(HKEY_CURRENT_USER, key().as_ptr()) };
        if gone == ERROR_SUCCESS || gone == ERROR_FILE_NOT_FOUND {
            Ok(())
        } else {
            Err("Chrome's setting for the helper could not be removed.".into())
        }
    }
}

#[cfg(windows)]
fn register(file: &std::path::Path) -> Result<(), String> {
    registry::set(file)
}
#[cfg(windows)]
fn registered(file: &std::path::Path) -> bool {
    registry::names(file)
}
#[cfg(windows)]
fn unregister() -> Result<(), String> {
    registry::remove()
}

#[cfg(not(windows))]
fn register(_file: &std::path::Path) -> Result<(), String> {
    Ok(())
}
#[cfg(not(windows))]
fn registered(_file: &std::path::Path) -> bool {
    true
}
#[cfg(not(windows))]
fn unregister() -> Result<(), String> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_helper_file_names_this_app_and_the_extension_only() {
        let text = host_manifest(std::path::Path::new("/Applications/HashCortx.app/Contents/MacOS/hashcortx"));
        let v: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(v["name"], HOST_NAME);
        assert_eq!(v["type"], "stdio");
        assert_eq!(v["allowed_origins"], json!([origin()]));
        assert_eq!(v["allowed_origins"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn the_app_carries_every_file_of_the_extension() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../extension");
        let mut on_disk = Vec::new();
        for dir in [root.clone(), root.join("icons")] {
            for entry in std::fs::read_dir(&dir).unwrap().flatten() {
                if entry.path().is_file() {
                    let rel = entry.path().strip_prefix(&root).unwrap().to_string_lossy().replace('\\', "/");
                    on_disk.push(rel);
                }
            }
        }
        on_disk.sort();
        let mut carried: Vec<String> = EXTENSION_FILES.iter().map(|(n, _)| n.to_string()).collect();
        carried.sort();
        assert_eq!(carried, on_disk);
    }

    #[test]
    fn the_extension_is_written_whole() {
        let dir = std::env::temp_dir().join(format!("hc-ext-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        write_extension(&dir).unwrap();
        for (name, bytes) in EXTENSION_FILES {
            assert_eq!(&std::fs::read(dir.join(name)).unwrap(), bytes);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_manifests_key_gives_this_id() {
        use sha2::{Digest, Sha256};
        let manifest: serde_json::Value = serde_json::from_slice(EXTENSION_FILES[0].1).unwrap();
        let key = manifest["key"].as_str().unwrap();
        let der = base64_decode(key);
        let hash = Sha256::digest(&der);
        let id: String = hash.iter().take(16).flat_map(|b| [b >> 4, b & 15]).map(|n| (b'a' + n) as char).collect();
        assert_eq!(id, EXTENSION_ID);
    }

    fn base64_decode(s: &str) -> Vec<u8> {
        let table = |c: u8| match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            _ => 63,
        };
        let bytes: Vec<u8> = s.bytes().filter(|&c| c != b'=').map(table).collect();
        bytes.chunks(4).flat_map(|c| {
            let n = c.iter().enumerate().fold(0u32, |a, (i, &v)| a | (u32::from(v) << (18 - 6 * i)));
            let out = [(n >> 16) as u8, (n >> 8) as u8, n as u8];
            out[..c.len() - 1].to_vec()
        }).collect()
    }

    #[test]
    fn the_extension_id_is_one_chrome_can_give() {
        assert_eq!(EXTENSION_ID.len(), 32);
        assert!(EXTENSION_ID.bytes().all(|b| (b'a'..=b'p').contains(&b)));
        assert_eq!(origin(), format!("chrome-extension://{EXTENSION_ID}/"));
    }
}
