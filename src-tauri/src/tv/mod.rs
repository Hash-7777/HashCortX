// ==============================================================
// TVs: finding one on the home network, and using its remote and apps
//
//   tv_find   the TVs and streamers that answer on this network
//   tv_act    one action on one of them: what it is, its apps, what is on, a
//             remote key, opening an app, a short message, pairing, forgetting
//
// The model names a TV, an action and a value. It never writes a request or a
// command: each kind of TV has a short fixed list of them here. Only an address
// of the home network is reached (link.rs), and only at the port that kind of
// TV listens on.
//
// What an action does decides whether the person is asked, and it is decided
// here, not in the page: `tv_act` answers `ask` instead of doing it until it is
// called again as approved.
//
//   read     what a TV that was found or used says about itself: not asked
//   remote   keys, apps, a message: asked, and may be allowed for the session
//   change   power, restart, pairing, forgetting: asked every time
//
// A TV that asks on its own screen is only ever made to by `pair`. The key it
// gives is kept in ~/.hashcortx/tv, for this account only (paired.rs).
// ==============================================================

mod find;
mod helpers;
mod lg;
mod link;
mod paired;
mod roku;
mod samsung;

use std::collections::HashSet;
use std::net::Ipv4Addr;
use std::sync::{Mutex, OnceLock};

use serde::Serialize;

use crate::commands::off_main;
use crate::commands::shell::StopFlag;

/// The kinds of TV and streamer there is something to do with.
pub const KINDS: &[&str] = &["roku", "lg", "samsung", "android", "apple", "cast"];

/// How much an action does.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Weight {
    Read,
    Remote,
    Change,
}

/// What came of an action: what the TV said, or the question to ask first.
#[derive(Debug, Serialize)]
pub struct TvAnswer {
    said: Option<String>,
    ask: Option<Weight>,
}

/// One remote key, by the name every kind of TV here shares, and what this
/// kind calls it.
type Keys = &'static [(&'static str, &'static str)];

/// What `table` calls the key named `value`, whatever its spaces, dashes and case.
fn key(table: Keys, value: &str, tv: &str) -> Result<&'static str, String> {
    let plain = |s: &str| s.to_lowercase().replace([' ', '-', '_'], "");
    let wanted = plain(value);
    table.iter().find(|(name, _)| plain(name) == wanted).map(|(_, code)| *code).ok_or_else(|| {
        let names: Vec<&str> = table.iter().map(|k| k.0).collect();
        format!("{tv} has no key {} here. Its keys are: {}.", value.trim(), names.join(", "))
    })
}

/// An app's name for itself, as `apps` lists it: nothing that could be more than a name.
fn app_id(value: &str) -> Result<&str, String> {
    let id = value.trim();
    if id.is_empty() || id.len() > 120 || id.starts_with('-') || !id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-')) {
        return Err("launch takes an app's id, as the action apps lists it.".into());
    }
    Ok(id)
}

/// Text a TV sent, shortened, with nothing in it that draws nothing.
fn plain(text: &str, most: usize) -> String {
    text.chars().filter(|c| !c.is_control()).take(most).collect::<String>().trim().to_string()
}

/// The lines `label: value` for the fields of `from` that are there.
fn lines(from: &serde_json::Value, fields: &[(&str, &str)]) -> String {
    let mut out = String::new();
    for (label, name) in fields {
        let said = match &from[*name] {
            serde_json::Value::String(s) => plain(s, 80),
            serde_json::Value::Number(n) => n.to_string(),
            serde_json::Value::Bool(b) => b.to_string(),
            _ => continue,
        };
        if !said.is_empty() {
            out.push_str(&format!("{label}: {said}\n"));
        }
    }
    out
}

/// What an action does, or that there is no such action.
fn weigh(action: &str, value: &str) -> Result<Weight, String> {
    match action {
        "info" | "apps" | "playing" => Ok(Weight::Read),
        "key" if value.to_lowercase().contains("power") => Ok(Weight::Change),
        "key" | "launch" | "message" => Ok(Weight::Remote),
        "pair" | "pair_code" | "restart" | "forget" => Ok(Weight::Change),
        _ => Err("The actions are: info, apps, playing, key, launch, message, pair, pair_code, restart and forget.".into()),
    }
}

/// The TVs found or used since the app started: these may be read without a question.
fn seen() -> &'static Mutex<HashSet<Ipv4Addr>> {
    static SEEN: OnceLock<Mutex<HashSet<Ipv4Addr>>> = OnceLock::new();
    SEEN.get_or_init(Default::default)
}

fn note_seen(ip: Ipv4Addr) {
    seen().lock().unwrap_or_else(|e| e.into_inner()).insert(ip);
}

/// The TVs and streamers that answer on this network within `seconds`.
#[tauri::command]
pub async fn tv_find(seconds: Option<u64>, cancel_key: Option<String>) -> Result<Vec<find::Found>, String> {
    let stop = StopFlag::register(cancel_key);
    off_main(move || {
        let found = find::find(std::time::Duration::from_secs(seconds.unwrap_or(4).clamp(2, 10)), &|| stop.is_set());
        for tv in &found {
            if let Ok((ip, _)) = link::home_address(&tv.host) {
                note_seen(ip);
            }
        }
        Ok(found)
    })
    .await
}

/// One action on the TV at `host`. Without `approved`, an action the person is
/// asked about is not done, and `ask` says how it is to be asked.
#[tauri::command]
pub async fn tv_act(
    kind: String,
    host: String,
    action: String,
    value: Option<String>,
    approved: Option<bool>,
    cancel_key: Option<String>,
) -> Result<TvAnswer, String> {
    let value = value.unwrap_or_default();
    let (ip, port) = link::home_address(&host)?;
    if !KINDS.contains(&kind.as_str()) {
        return Err(format!("The kinds are: {}. The action find says which one a TV is.", KINDS.join(", ")));
    }
    let mut weight = weigh(&action, &value)?;
    // An address nothing has said is a TV is not looked at unasked.
    if weight == Weight::Read && !seen().lock().unwrap_or_else(|e| e.into_inner()).contains(&ip) {
        weight = Weight::Remote;
    }
    if weight != Weight::Read && approved != Some(true) {
        return Ok(TvAnswer { said: None, ask: Some(weight) });
    }
    note_seen(ip);
    let stop = StopFlag::register(cancel_key);
    let said = off_main(move || {
        let stopped = || stop.is_set();
        if action == "forget" {
            return paired::forget(&kind, &ip.to_string());
        }
        match kind.as_str() {
            "roku" => roku::act(ip, &action, &value),
            "cast" => roku::cast(ip, &action),
            "lg" => lg::act(ip, &action, &value, &stopped),
            "samsung" => samsung::act(ip, &action, &value, &stopped),
            "android" => helpers::android(ip, port.unwrap_or(5555), &action, &value, &stopped),
            _ => helpers::apple(ip, &action, &value, &stopped),
        }
    })
    .await?;
    Ok(TvAnswer { said: Some(said), ask: None })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_action_is_weighed_by_what_it_does() {
        for a in ["info", "apps", "playing"] {
            assert_eq!(weigh(a, ""), Ok(Weight::Read));
        }
        for (a, v) in [("key", "home"), ("launch", "12"), ("message", "Dinner")] {
            assert_eq!(weigh(a, v), Ok(Weight::Remote));
        }
        for (a, v) in [("key", "power_off"), ("key", "Power On"), ("key", "POWER"), ("pair", ""), ("pair_code", "1234"), ("restart", ""), ("forget", "")] {
            assert_eq!(weigh(a, v), Ok(Weight::Change), "{a} {v}");
        }
        assert!(weigh("shell", "ls").is_err());
    }

    #[tokio::test]
    async fn nothing_is_sent_before_a_yes() {
        // A home address, put together here so none is written out whole. Nothing is sent to it.
        let host = Ipv4Addr::new(10, 255, 255, 1).to_string();
        let ask = |action: &str, value: &str| tv_act("roku".into(), host.clone(), action.into(), Some(value.into()), None, None);
        assert_eq!(ask("key", "home").await.unwrap().ask, Some(Weight::Remote));
        assert_eq!(ask("key", "power_off").await.unwrap().ask, Some(Weight::Change));
        assert_eq!(ask("info", "").await.unwrap().ask, Some(Weight::Remote), "an address nothing said is a TV");
        assert!(tv_act("toaster".into(), host.clone(), "info".into(), None, Some(true), None).await.is_err());
        assert!(tv_act("roku".into(), "example.org".into(), "info".into(), None, Some(true), None).await.is_err());
    }

    #[test]
    fn a_key_is_found_however_it_is_written_and_an_app_id_is_only_a_name() {
        const T: Keys = &[("volume_up", "UP"), ("home", "HOME")];
        assert_eq!(key(T, "Volume Up", "This TV"), Ok("UP"));
        assert_eq!(key(T, "volumeup", "This TV"), Ok("UP"));
        assert!(key(T, "explode", "This TV").unwrap_err().contains("volume_up, home"));
        assert_eq!(app_id(" com.example.tv-app "), Ok("com.example.tv-app"));
        for bad in ["", "a b", "x;reboot", "../x", "-s", "a/b", "a&b"] {
            assert!(app_id(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn only_the_fields_asked_for_are_passed_on() {
        let v = serde_json::json!({"name": "Den\u{7}", "wifiMac": "aa:bb", "up": 5, "on": true, "none": null});
        assert_eq!(lines(&v, &[("name", "name"), ("up for", "up"), ("on", "on"), ("none", "none")]), "name: Den\nup for: 5\non: true\n");
    }
}

/// A TV that is not one, for the tests: a real encrypted link, its certificate
/// made on the spot by `openssl`, which macOS and Linux have.
#[cfg(all(test, unix))]
mod stand_in {
    use std::io::{Read, Write};
    use std::net::{Ipv4Addr, Shutdown, SocketAddr, TcpListener, TcpStream};
    use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
    use std::sync::Mutex;
    use std::time::Duration;

    use tungstenite::{Message, WebSocket};

    pub struct Tv {
        pub at: SocketAddr,
        door: TcpListener,
        dir: std::path::PathBuf,
        paths: Mutex<Vec<String>>,
    }

    /// One link: what comes out of its encryption, and what goes in.
    pub struct Pipes {
        from: ChildStdout,
        to: ChildStdin,
        server: Child,
    }
    impl Drop for Pipes {
        fn drop(&mut self) {
            // What was said last is still on its way out.
            std::thread::sleep(Duration::from_millis(200));
            let _ = self.server.kill();
            let _ = self.server.wait();
        }
    }
    impl Read for Pipes {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            self.from.read(buf)
        }
    }
    impl Write for Pipes {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.to.write(buf)
        }
        fn flush(&mut self) -> std::io::Result<()> {
            self.to.flush()
        }
    }

    impl Tv {
        /// None where there is no `openssl`, and the test then has nothing to say.
        pub fn start() -> Option<Self> {
            static NEXT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
            let dir = std::env::temp_dir().join(format!("hashcortx-tv-{}-{}", std::process::id(), NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
            std::fs::create_dir_all(&dir).unwrap();
            let made = Command::new("openssl")
                .args(["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=tv", "-keyout", "key.pem", "-out", "cert.pem"])
                .current_dir(&dir)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
            let door = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
            let tv = Self { at: door.local_addr().unwrap(), door, dir, paths: Mutex::default() };
            made.is_ok_and(|s| s.success()).then_some(tv)
        }

        /// The next link made to this TV, its encryption taken off by `openssl`.
        fn link(&self) -> Pipes {
            let (outside, _) = self.door.accept().unwrap();
            let port = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap().local_addr().unwrap().port();
            let mut server = Command::new("openssl")
                .args(["s_server", "-quiet", "-accept", &port.to_string(), "-cert", "cert.pem", "-key", "key.pem"])
                .current_dir(&self.dir)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .unwrap();
            let inside = (0..100)
                .find_map(|_| {
                    std::thread::sleep(Duration::from_millis(20));
                    TcpStream::connect((Ipv4Addr::LOCALHOST, port)).ok()
                })
                .expect("openssl did not listen");
            for (mut from, mut to) in [(outside.try_clone().unwrap(), inside.try_clone().unwrap()), (inside, outside)] {
                std::thread::spawn(move || {
                    let _ = std::io::copy(&mut from, &mut to);
                    let _ = to.shutdown(Shutdown::Write);
                });
            }
            Pipes { from: server.stdout.take().unwrap(), to: server.stdin.take().unwrap(), server }
        }

        #[allow(clippy::result_large_err)]
        pub fn accept(&self) -> WebSocket<Pipes> {
            let ws = tungstenite::accept_hdr(self.link(), |r: &tungstenite::handshake::server::Request, answer| {
                self.paths.lock().unwrap().push(r.uri().to_string());
                Ok(answer)
            });
            ws.unwrap_or_else(|_| panic!("the link was not opened"))
        }

        pub fn paths(&self) -> Vec<String> {
            self.paths.lock().unwrap().clone()
        }

        /// Everything the next link sends in its first moments, once its encryption is made.
        pub fn heard(&self) -> String {
            let mut link = self.link();
            std::thread::sleep(Duration::from_millis(800));
            let _ = link.server.kill();
            let mut text = String::new();
            let _ = link.read_to_string(&mut text);
            text
        }

        pub fn hear(ws: &mut WebSocket<Pipes>) -> serde_json::Value {
            loop {
                if let Message::Text(t) = ws.read().unwrap() {
                    return serde_json::from_str(t.as_str()).unwrap();
                }
            }
        }

        pub fn say(ws: &mut WebSocket<Pipes>, value: serde_json::Value) {
            ws.send(Message::text(value.to_string())).unwrap();
        }
    }

    impl Drop for Tv {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }
}
