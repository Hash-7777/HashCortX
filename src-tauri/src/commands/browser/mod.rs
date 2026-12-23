// ==============================================================
// HashGentic in the person's own Chrome
//
// How the HashCortX extension reaches the running app, with no network port:
//
//   extension -> Chrome's native messaging -> this app, started as the
//   helper (helper.rs) -> a private link only this account can use
//   (link.rs) -> the running app (here)
//
// Only the extension with the fixed id may start the helper: Chrome holds
// that through the helper file (install.rs), and the helper checks it again.
// The app answers four messages: hello (the site list, for the extension's
// own checks), poll (wait for HashGentic's next step), result (what a step
// did) and stop (Stop pressed in Chrome). HashGentic's steps are checked
// against the person's site list before they leave (steps.rs, sites.rs),
// and what comes back is held to its shape and sizes before the run sees it.
//
// Nothing here sends anything off this computer.
// ==============================================================

mod helper;
pub mod install;
mod link;
pub mod sites;
pub mod steps;

pub use helper::helper_mode;

use serde_json::{json, Value};
use std::io::{Read, Write};
use std::sync::Mutex;
use tauri::Manager;

use sites::Site;
use steps::Slot;

/// The longest message the extension may send (a page's text, read and cut down in the extension first).
pub const MAX_IN: usize = 512 * 1024;
/// The longest answer Chrome takes from a helper.
pub const MAX_OUT: usize = 1024 * 1024;
const SITES_FILE: &str = "sites.json";

/// The app's side of the link: the step slot and the person's site list.
#[derive(Default)]
pub struct Browser {
    pub slot: Slot,
    sites: Mutex<Vec<Site>>,
}

impl Browser {
    fn sites(&self) -> Vec<Site> {
        self.sites.lock().map(|s| s.clone()).unwrap_or_default()
    }
}

/// One message: its length in four bytes in this computer's order, as Chrome writes it, then JSON.
pub fn read_frame(r: &mut impl Read, max: usize) -> Result<Vec<u8>, String> {
    let mut len = [0u8; 4];
    r.read_exact(&mut len).map_err(|_| "no message".to_string())?;
    let n = u32::from_ne_bytes(len) as usize;
    if n == 0 || n > max {
        return Err("message too large".into());
    }
    let mut body = vec![0u8; n];
    r.read_exact(&mut body).map_err(|_| "message cut short".to_string())?;
    Ok(body)
}

pub fn write_frame(w: &mut impl Write, body: &[u8]) -> std::io::Result<()> {
    w.write_all(&(body.len() as u32).to_ne_bytes())?;
    w.write_all(body)?;
    w.flush()
}

fn read_sites() -> Vec<Site> {
    let Some(file) = install::link_dir().map(|d| d.join(SITES_FILE)) else { return Vec::new() };
    std::fs::read(file)
        .ok()
        .and_then(|b| serde_json::from_slice::<Vec<Site>>(&b).ok())
        .map(sites::clean_list)
        .unwrap_or_default()
}

/// The list as the extension checks pages against it.
fn sites_json(list: &[Site]) -> Value {
    json!(list)
}

/// One message from the extension, answered.
fn answer(app: &tauri::AppHandle, request: &Value) -> Value {
    let browser = app.state::<Browser>();
    match request["type"].as_str() {
        Some("hello") => json!({ "ok": true, "app": "HashCortX", "version": env!("CARGO_PKG_VERSION"), "sites": sites_json(&browser.sites()) }),
        Some("poll") => {
            let mut reply = browser.slot.poll(steps::POLL_WAIT);
            if let Some(o) = reply.as_object_mut() {
                o.insert("sites".into(), sites_json(&browser.sites()));
            }
            reply
        }
        Some("result") => match request["id"].as_u64() {
            Some(id) => {
                browser.slot.answer(id, &request["result"]);
                json!({ "ok": true })
            }
            None => json!({ "ok": false, "error": "Unknown step." }),
        },
        Some("stop") => {
            browser.slot.stop_from_page();
            let _ = tauri::Emitter::emit(app, "browser-stopped", ());
            json!({ "ok": true })
        }
        _ => json!({ "ok": false, "error": "Unknown request." }),
    }
}

/// The answer carries the message's number, so the extension, which has several open at once, matches the two.
fn with_req(mut reply: Value, request: &Value) -> Value {
    if let (Some(n), Some(o)) = (request["req"].as_u64(), reply.as_object_mut()) {
        o.insert("req".into(), json!(n));
    }
    reply
}

/// Opens the link at launch. Best effort: without it the app runs as before and Settings says Chrome is not linked.
pub fn start(app: &tauri::AppHandle) {
    let browser = app.state::<Browser>();
    if let Ok(mut s) = browser.sites.lock() {
        *s = read_sites();
    }
    let handle = app.clone();
    let _ = link::serve(move |mut conn| {
        let reply = match read_frame(&mut conn, MAX_IN).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()) {
            Some(request) => with_req(answer(&handle, &request), &request),
            None => json!({ "ok": false, "error": "The message could not be read." }),
        };
        let _ = write_frame(&mut conn, reply.to_string().as_bytes());
    });
}

/// Whether Chrome is there, connected to this app, and linked now; and the site list.
#[tauri::command]
pub fn browser_status(browser: tauri::State<Browser>) -> Value {
    json!({
        "chrome": install::chrome_dir().is_some_and(|d| d.is_dir()),
        "connected": install::connected(),
        "linked": browser.slot.linked(),
        "extension": install::EXTENSION_ID,
        "sites": browser.sites(),
    })
}

/// Lets Chrome start this app as the helper for the HashCortX extension.
#[tauri::command]
pub fn browser_connect() -> Result<(), String> {
    install::connect()
}

/// Writes this build's extension into ~/.hashcortx/browser/extension and opens that folder,
/// for the person to drag onto Chrome's Extensions page.
#[tauri::command]
pub fn browser_extension_show() -> Result<(), String> {
    let dir = install::extension_dir().ok_or("The app's folder was not found.")?;
    install::write_extension(&dir)?;
    tauri_plugin_opener::open_path(&dir, None::<&str>).map_err(|_| "The extension folder could not be opened.".to_string())
}

/// Takes that back: Chrome can no longer start the helper.
#[tauri::command]
pub fn browser_disconnect() -> Result<(), String> {
    install::disconnect()
}

/// Saves the person's site list, checked; the list as kept.
#[tauri::command]
pub fn browser_sites_save(browser: tauri::State<Browser>, sites: Vec<Site>) -> Result<Vec<Site>, String> {
    let list = sites::clean_list(sites);
    let dir = install::link_dir().ok_or("The app's folder was not found.")?;
    crate::security::private_dir::create(&dir).map_err(|_| "The app's folder could not be written.".to_string())?;
    let text = serde_json::to_string_pretty(&list).map_err(|e| e.to_string())?;
    std::fs::write(dir.join(SITES_FILE), text).map_err(|_| "The site list could not be saved.".to_string())?;
    *browser.sites.lock().map_err(|_| "busy".to_string())? = list.clone();
    Ok(list)
}

/// A site as the person typed it, in the form the list keeps it, or why it is not one.
#[tauri::command]
pub fn browser_site_check(site: String) -> Result<String, String> {
    sites::normalise_site(&site)
}

/// One HashGentic step in Chrome: checked against the list, carried out, and its answer cleaned.
#[tauri::command]
pub async fn browser_act(app: tauri::AppHandle, run: String, step: Value) -> Result<Value, String> {
    super::off_main(move || {
        let browser = app.state::<Browser>();
        let list = browser.sites();
        let checked = steps::check_step(&step, &list, |t| browser.slot.tab_host(t))?;
        // Each typing or pressing step the person allowed is kept in the audit log: the site, never what was typed.
        if let Some(action @ ("type" | "press")) = checked["action"].as_str() {
            let site = checked["tab"].as_u64().and_then(|t| browser.slot.tab_host(t)).unwrap_or_default();
            let _ = super::audit::audit_log_append("browser-allow-once".into(), action.into(), format!("{site} control {}", checked["control"]));
        }
        browser.slot.act(&run, checked).map(|r| steps::only_listed(r, &list))
    })
    .await
}

/// Stop pressed in HashCortX: the run gets no more steps, and Chrome is told.
#[tauri::command]
pub fn browser_stop(browser: tauri::State<Browser>, run: String) {
    browser.slot.stop(&run);
}

/// The run is over: the frame and the card leave the pages.
#[tauri::command]
pub fn browser_end(browser: tauri::State<Browser>, run: String) {
    browser.slot.end(&run);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_answer_carries_its_messages_number() {
        assert_eq!(with_req(json!({ "ok": true }), &json!({ "type": "hello", "req": 7 }))["req"], 7);
        assert!(with_req(json!({ "ok": true }), &json!({ "type": "hello" })).get("req").is_none());
    }

    #[test]
    fn frames_carry_one_message_within_their_limit() {
        let mut buf = Vec::new();
        write_frame(&mut buf, br#"{"type":"hello"}"#).unwrap();
        assert_eq!(read_frame(&mut buf.as_slice(), 100).unwrap(), br#"{"type":"hello"}"#);
        assert!(read_frame(&mut buf.as_slice(), 4).is_err());
        assert!(read_frame(&mut [0u8, 0, 0, 0].as_slice(), 100).is_err());
        assert!(read_frame(&mut [9u8, 0, 0, 0, b'{'].as_slice(), 100).is_err());
    }

    // Chrome takes at most 1 MB from a helper, and a page's text fits in a message with room to spare.
    const _: () = assert!(MAX_OUT <= 1024 * 1024);
    const _: () = assert!(steps::MAX_TEXT * 4 < MAX_IN);
}
