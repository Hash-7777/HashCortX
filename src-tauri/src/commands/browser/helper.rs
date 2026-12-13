// ==============================================================
// Helper mode: what Chrome starts for the HashCortX extension
//
// Chrome starts this same program with the extension's address as its first
// argument, and talks to it over its standard input and output. Started that
// way it opens no window and loads nothing else: it passes each message from
// the extension to the running app over the private link (link.rs) and
// writes the app's answer back. Each message travels on a connection of its
// own, so an ask for work that waits never holds up an answer behind it.
// When Chrome closes the link the helper finishes what is open and ends.
//
// Started by any other extension, it ends at once.
// ==============================================================

use super::{install, link, read_frame, write_frame, MAX_IN, MAX_OUT};
use std::sync::Mutex;

/// Some(exit code) when Chrome started this program as the helper, None otherwise.
pub fn helper_mode() -> Option<i32> {
    let first = std::env::args().nth(1)?;
    if !first.starts_with("chrome-extension://") {
        return None;
    }
    if first != install::origin() {
        return Some(2);
    }
    Some(if pass_all() { 0 } else { 1 })
}

fn reply(text: &[u8]) {
    // One writer at a time, so two answers never interleave.
    static OUT: Mutex<()> = Mutex::new(());
    if let Ok(_turn) = OUT.lock() {
        let _ = write_frame(&mut std::io::stdout().lock(), text);
    }
}

/// The running app's answer to one message, or a short answer saying why there is none.
fn pass(message: &[u8]) -> Vec<u8> {
    let mut conn = match link::connect() {
        Ok(c) => c,
        Err(_) => return br#"{"ok":false,"offline":true,"error":"Open HashCortX, then try again."}"#.to_vec(),
    };
    if write_frame(&mut conn, message).is_err() {
        return br#"{"ok":false,"error":"HashCortX did not take the message."}"#.to_vec();
    }
    match read_frame(&mut conn, MAX_OUT) {
        Ok(answer) => answer,
        Err(_) => br#"{"ok":false,"error":"HashCortX did not answer."}"#.to_vec(),
    }
}

fn pass_all() -> bool {
    let mut input = std::io::stdin().lock();
    let mut open: Vec<std::thread::JoinHandle<()>> = Vec::new();
    let mut any = false;
    while let Ok(message) = read_frame(&mut input, MAX_IN) {
        any = true;
        open.retain(|t| !t.is_finished());
        // Chrome sends one message at a time and waits on few; more than a
        // handful open at once is not the extension, and is not followed.
        if open.len() >= 8 {
            reply(br#"{"ok":false,"error":"Too many requests at once."}"#);
            continue;
        }
        open.push(std::thread::spawn(move || reply(&pass(&message))));
    }
    for t in open {
        let _ = t.join();
    }
    any
}
