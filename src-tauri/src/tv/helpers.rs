//! Android TV and Apple TV, through the one program each has for this: Android's
//! own `adb`, and `atvremote` from pyatv. HashCortX installs neither. Each
//! action is one fixed command, started directly and never through a shell here.
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::Ipv4Addr;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use super::{app_id, key, plain, Keys};
use crate::commands::host::program;

const WAIT: Duration = Duration::from_secs(30);

fn command(path: PathBuf, args: &[String]) -> Command {
    let mut c = Command::new(path);
    c.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(crate::commands::shell::CREATE_NO_WINDOW);
    }
    c
}

/// Wait for a started program: what it said, both kinds together, and whether it went well.
fn finish(mut child: Child, stopped: &dyn Fn() -> bool) -> Result<(String, bool), String> {
    // Read on their own threads, so a program that says a lot is never held up.
    let reader = |from: Option<Box<dyn Read + Send>>| {
        std::thread::spawn(move || {
            let mut text = Vec::new();
            if let Some(from) = from {
                let _ = from.take(256 * 1024).read_to_end(&mut text);
            }
            String::from_utf8_lossy(&text).into_owned()
        })
    };
    let out = reader(child.stdout.take().map(|s| Box::new(s) as _));
    let err = reader(child.stderr.take().map(|s| Box::new(s) as _));
    let end = Instant::now() + WAIT;
    let ok = loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            break status.success();
        }
        let gone = stopped();
        if gone || Instant::now() > end {
            let _ = child.kill();
            let _ = child.wait();
            return Err(if gone { "Stopped." } else { "The TV did not answer in time." }.into());
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    // `adb` leaves a helper of its own running that can hold these open, so they are not waited for long.
    let end = Instant::now() + Duration::from_secs(1);
    while !(out.is_finished() && err.is_finished()) && Instant::now() < end {
        std::thread::sleep(Duration::from_millis(20));
    }
    let text = |t: std::thread::JoinHandle<String>| if t.is_finished() { t.join().unwrap_or_default() } else { String::new() };
    Ok((format!("{}{}", text(out), text(err)), ok))
}

fn run(path: PathBuf, args: &[String], stopped: &dyn Fn() -> bool) -> Result<(String, bool), String> {
    let child = command(path, args).spawn().map_err(|e| format!("The helper program could not start: {e}"))?;
    finish(child, stopped)
}

/// A program's own words, a few lines of them.
fn said(text: &str, most: usize) -> String {
    text.lines().map(|l| plain(l, 160)).filter(|l| !l.is_empty()).take(most).collect::<Vec<_>>().join("\n")
}

// ── Android TV and Google TV ──────────────────────────────────────────────

const ANDROID_KEYS: Keys = &[
    ("home", "KEYCODE_HOME"),
    ("back", "KEYCODE_BACK"),
    ("select", "KEYCODE_DPAD_CENTER"),
    ("up", "KEYCODE_DPAD_UP"),
    ("down", "KEYCODE_DPAD_DOWN"),
    ("left", "KEYCODE_DPAD_LEFT"),
    ("right", "KEYCODE_DPAD_RIGHT"),
    ("play", "KEYCODE_MEDIA_PLAY"),
    ("pause", "KEYCODE_MEDIA_PAUSE"),
    ("volume_up", "KEYCODE_VOLUME_UP"),
    ("volume_down", "KEYCODE_VOLUME_DOWN"),
    ("mute", "KEYCODE_VOLUME_MUTE"),
    ("power_off", "KEYCODE_SLEEP"),
    ("power_on", "KEYCODE_WAKEUP"),
];

/// The fixed `adb` line for an action on the TV at `tv` (address:port).
fn android_args(ip: Ipv4Addr, tv: &str, action: &str, value: &str) -> Result<Vec<String>, String> {
    let on = |rest: &[&str]| ["-s", tv, "shell"].iter().chain(rest).map(|s| s.to_string()).collect::<Vec<_>>();
    Ok(match action {
        "pair" if value.trim().is_empty() => vec!["connect".into(), tv.into()],
        "pair" => {
            let words: Vec<&str> = value.split_whitespace().collect();
            let [port, code] = words[..] else {
                return Err("For an Android TV, pair takes the pairing port and the code on its screen, such as \"37123 482911\".".into());
            };
            if port.parse::<u16>().is_err() || code.len() > 12 || !code.bytes().all(|b| b.is_ascii_digit()) {
                return Err("The pairing port and the code are both digits.".into());
            }
            vec!["pair".into(), format!("{ip}:{port}"), code.into()]
        }
        "info" => on(&["getprop", "ro.product.model"]),
        "apps" => on(&["pm", "list", "packages", "-3"]),
        "key" => on(&["input", "keyevent", key(ANDROID_KEYS, value, "An Android TV")?]),
        "launch" => on(&["monkey", "-p", app_id(value)?, "-c", "android.intent.category.LEANBACK_LAUNCHER", "1"]),
        "restart" => vec!["-s".into(), tv.into(), "reboot".into()],
        _ => return Err("An Android TV does info, apps, key, launch, pair and restart.".into()),
    })
}

pub fn android(ip: Ipv4Addr, port: u16, action: &str, value: &str, stopped: &dyn Fn() -> bool) -> Result<String, String> {
    let args = android_args(ip, &format!("{ip}:{port}"), action, value)?;
    let adb = program("adb").ok_or("An Android TV is used through adb, Android's own tool, which is not on this computer. Tell the person: it is part of Android's platform tools, and HashCortX does not install it.")?;
    let (text, ok) = run(adb, &args, stopped)?;
    let low = text.to_lowercase();
    if !ok || ["failed", "unable to connect", "cannot connect", "no activities found"].iter().any(|w| low.contains(w)) {
        return Err(format!("{}\nIf this TV is not paired yet: on the TV, Developer options, Wireless debugging, Pair device with pairing code. Then pair with that port and code, and pair again with no value to connect.", said(&text, 4)));
    }
    Ok(match action {
        "info" => format!("model: {}", said(&text, 1)),
        "apps" => said(&text.replace("package:", ""), 80),
        "pair" => said(&text, 3),
        "restart" => "Asked the TV to restart.".into(),
        _ => "Sent to the TV.".into(),
    })
}

// ── Apple TV ──────────────────────────────────────────────────────────────

const APPLE_KEYS: Keys = &[
    ("up", "up"),
    ("down", "down"),
    ("left", "left"),
    ("right", "right"),
    ("select", "select"),
    ("back", "menu"),
    ("home", "home"),
    ("play", "play"),
    ("pause", "pause"),
    ("next", "next"),
    ("previous", "previous"),
    ("volume_up", "volume_up"),
    ("volume_down", "volume_down"),
    ("power_off", "turn_off"),
    ("power_on", "turn_on"),
];

/// The fixed `atvremote` line for an action.
fn apple_args(ip: Ipv4Addr, action: &str, value: &str) -> Result<Vec<String>, String> {
    let last = match action {
        "info" => "device_info".to_string(),
        "playing" => "playing".into(),
        "apps" => "app_list".into(),
        "key" => key(APPLE_KEYS, value, "An Apple TV")?.into(),
        "launch" => format!("launch_app={}", app_id(value)?),
        "pair" => return Ok(["-s", &ip.to_string(), "--protocol", "companion", "pair"].map(String::from).to_vec()),
        _ => return Err("An Apple TV does info, playing, apps, key, launch, pair and pair_code.".into()),
    };
    Ok(vec!["-s".into(), ip.to_string(), last])
}

/// Pairings waiting for the code on the screen, by address.
fn waiting() -> &'static Mutex<HashMap<Ipv4Addr, Child>> {
    static WAITING: OnceLock<Mutex<HashMap<Ipv4Addr, Child>>> = OnceLock::new();
    WAITING.get_or_init(Default::default)
}

pub fn apple(ip: Ipv4Addr, action: &str, value: &str, stopped: &dyn Fn() -> bool) -> Result<String, String> {
    let lock = || waiting().lock().unwrap_or_else(|e| e.into_inner());
    if action == "pair_code" {
        let code: String = value.chars().filter(char::is_ascii_digit).take(8).collect();
        if code.len() < 4 {
            return Err("pair_code takes the digits on the Apple TV's screen.".into());
        }
        let mut child = lock().remove(&ip).ok_or("No Apple TV is waiting for a code. Use pair first.")?;
        if let Some(mut to) = child.stdin.take() {
            let _ = to.write_all(format!("{code}\n").as_bytes());
        }
        let (text, ok) = finish(child, stopped)?;
        return if ok && !text.to_lowercase().contains("fail") { Ok("Paired. pyatv keeps the pairing on this computer.".into()) } else { Err(format!("The Apple TV was not paired: {}", said(&text, 4))) };
    }
    let args = apple_args(ip, action, value)?;
    let remote = program("atvremote").ok_or("An Apple TV is used through atvremote, from the pyatv package, which is not on this computer. Tell the person: HashCortX does not install it.")?;
    if action == "pair" {
        let child = command(remote, &args).stdin(Stdio::piped()).spawn().map_err(|e| format!("The helper program could not start: {e}"))?;
        if let Some(mut old) = lock().insert(ip, child) {
            let _ = old.kill();
            let _ = old.wait();
        }
        return Ok("The Apple TV shows a code on its screen. Ask the person for it, then use pair_code with it.".into());
    }
    let (text, ok) = run(remote, &args, stopped)?;
    if ok { Ok(said(&text, 80)) } else { Err(format!("{}\nIf this Apple TV is not paired yet, use pair.", said(&text, 4))) }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TV: Ipv4Addr = Ipv4Addr::new(192, 0, 2, 9);

    #[test]
    fn an_android_action_is_one_fixed_line() {
        let line = |a, v| android_args(TV, "192.0.2.9:5555", a, v).map(|l| l.join(" "));
        assert_eq!(line("key", "power off").unwrap(), "-s 192.0.2.9:5555 shell input keyevent KEYCODE_SLEEP");
        assert_eq!(line("pair", "37123 482911").unwrap(), "pair 192.0.2.9:37123 482911");
        assert_eq!(line("pair", "").unwrap(), "connect 192.0.2.9:5555");
        for (a, v) in [("launch", "x; reboot"), ("launch", "$(id)"), ("key", "KEYCODE_HOME; ls"), ("pair", "1 2 3"), ("pair", "99999 1"), ("pair", "1 a"), ("shell", "ls")] {
            assert!(line(a, v).is_err(), "{a} {v}");
        }
    }

    #[test]
    fn an_apple_action_is_one_fixed_line() {
        assert_eq!(apple_args(TV, "key", "Volume Up").unwrap()[2], "volume_up");
        assert_eq!(apple_args(TV, "launch", "com.example.tv").unwrap()[2], "launch_app=com.example.tv");
        assert!(apple_args(TV, "launch", "a b").is_err() && apple_args(TV, "key", "device_info").is_err());
        assert!(apple(TV, "pair_code", "12", &|| false).unwrap_err().contains("digits"));
        assert!(apple(TV, "pair_code", "1234", &|| false).unwrap_err().contains("pair first"));
    }

    #[cfg(unix)]
    #[test]
    fn a_program_is_waited_for_heard_and_stopped() {
        let sh = |script: &str| [String::from("-c"), script.into()];
        let (text, ok) = run("/bin/sh".into(), &sh("echo one; echo two >&2; exit 3"), &|| false).unwrap();
        assert!(!ok && text.contains("one") && text.contains("two"));
        let from = Instant::now();
        assert_eq!(run("/bin/sh".into(), &sh("sleep 20"), &|| from.elapsed() > Duration::from_millis(200)), Err("Stopped.".into()));
        assert!(from.elapsed() < Duration::from_secs(5));
    }
}
