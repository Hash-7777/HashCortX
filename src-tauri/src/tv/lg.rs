//! LG TVs (webOS). Pairing makes the TV ask on its screen; the key it gives is
//! sent the next times, over a link held to the certificate it showed then.
use std::net::{Ipv4Addr, SocketAddr};
use std::time::Duration;

use serde_json::{json, Value};

use super::{app_id, key, lines, link::Link, paired, plain, Keys};

/// What the TV is asked to allow, which it shows on its screen: no more than is used here.
const ALLOW: &[&str] = &["LAUNCH", "CONTROL_AUDIO", "CONTROL_INPUT_MEDIA_PLAYBACK", "CONTROL_POWER", "READ_INSTALLED_APPS", "READ_RUNNING_APPS", "READ_UPDATE_INFO", "WRITE_NOTIFICATION_TOAST"];

const KEYS: Keys = &[
    ("volume_up", "audio/volumeUp"),
    ("volume_down", "audio/volumeDown"),
    ("mute", "audio/setMute?true"),
    ("unmute", "audio/setMute?false"),
    ("play", "media.controls/play"),
    ("pause", "media.controls/pause"),
    ("stop", "media.controls/stop"),
    ("rewind", "media.controls/rewind"),
    ("forward", "media.controls/fastForward"),
    ("power_off", "system/turnOff"),
];

pub fn act(ip: Ipv4Addr, action: &str, value: &str, stopped: &dyn Fn() -> bool) -> Result<String, String> {
    let (tv, host) = (SocketAddr::from((ip, 3001)), ip.to_string());
    if action == "pair" {
        let (key, fingerprint) = pair(tv, stopped)?;
        paired::keep("lg", &host, &key, &fingerprint)?;
        return Ok("Paired. The TV's key is kept on this computer.".into());
    }
    let request = request(action, value)?;
    let had = paired::needed("lg", &host)?;
    run(tv, &had.key, &had.fingerprint, action, request, stopped)
}

/// Open a link and register, with the key when there is one.
fn register(tv: SocketAddr, key: Option<&str>, kept: Option<&str>, wait: Duration, stopped: &dyn Fn() -> bool) -> Result<(Link, String), String> {
    let mut link = Link::open(tv, "/", kept)?;
    let mut hello = json!({"type": "register", "id": "register", "payload": {"forcePairing": false, "pairingType": "PROMPT", "manifest": {"manifestVersion": 1, "permissions": ALLOW}}});
    if let Some(key) = key {
        hello["payload"]["client-key"] = json!(key);
    }
    link.send(&hello)?;
    loop {
        let said = link.next(wait, stopped)?;
        match said["type"].as_str() {
            Some("registered") => {
                let given = said["payload"]["client-key"].as_str().unwrap_or_default().to_string();
                return Ok((link, given));
            }
            Some("error") => return Err(format!("The TV said no: {}", plain(said["error"].as_str().unwrap_or("no reason given"), 120))),
            // It is asking on its screen though it was paired: it has forgotten this computer.
            _ if key.is_some() && said["payload"]["pairingType"].is_string() => return Err("The TV no longer knows this computer. Use pair again.".into()),
            _ => {}
        }
    }
}

fn pair(tv: SocketAddr, stopped: &dyn Fn() -> bool) -> Result<(String, String), String> {
    let (link, key) = register(tv, None, None, Duration::from_secs(60), stopped)?;
    let fingerprint = link.fingerprint.clone();
    link.close();
    if key.is_empty() {
        return Err("The TV gave no key, so it is not paired.".into());
    }
    Ok((key, fingerprint))
}

/// What an action asks of the TV: its address there, and what goes with it.
fn request(action: &str, value: &str) -> Result<(String, Value), String> {
    let plain_one = |uri: &str| Ok((format!("ssap://{uri}"), json!({})));
    match action {
        "info" => plain_one("com.webos.service.update/getCurrentSWInformation"),
        "apps" => plain_one("com.webos.applicationManager/listLaunchPoints"),
        "playing" => plain_one("com.webos.applicationManager/getForegroundAppInfo"),
        "launch" => Ok(("ssap://system.launcher/launch".into(), json!({"id": app_id(value)?}))),
        "message" => {
            let text = plain(value, 120);
            if text.is_empty() {
                return Err("message takes the words to show on the TV.".into());
            }
            Ok(("ssap://system.notifications/createToast".into(), json!({"message": text})))
        }
        "key" => {
            let code = key(KEYS, value, "An LG TV")?;
            Ok(match code.split_once('?') {
                Some((uri, on)) => (format!("ssap://{uri}"), json!({"mute": on == "true"})),
                None => (format!("ssap://{code}"), json!({})),
            })
        }
        _ => Err("An LG TV does info, apps, playing, key, launch, message, pair and forget.".into()),
    }
}

fn run(tv: SocketAddr, key: &str, kept: &str, action: &str, (uri, payload): (String, Value), stopped: &dyn Fn() -> bool) -> Result<String, String> {
    let wait = Duration::from_secs(10);
    let (mut link, _) = register(tv, Some(key), Some(kept), wait, stopped)?;
    link.send(&json!({"type": "request", "id": "ask", "uri": uri, "payload": payload}))?;
    let said = loop {
        let m = link.next(wait, stopped)?;
        if m["id"] == "ask" {
            break m;
        }
    };
    link.close();
    if said["type"] == "error" {
        return Err(format!("The TV said: {}", plain(said["error"].as_str().unwrap_or("it could not do that"), 120)));
    }
    let told = &said["payload"];
    Ok(match action {
        "info" => lines(told, &[("system", "product_name"), ("model", "model_name"), ("software", "major_ver"), ("update", "minor_ver")]),
        "apps" => told["launchPoints"].as_array().into_iter().flatten().map(|p| format!("{}  {}\n", plain(p["id"].as_str().unwrap_or(""), 80), plain(p["title"].as_str().unwrap_or(""), 60))).collect(),
        "playing" => match told["appId"].as_str().map(|a| plain(a, 80)).filter(|a| !a.is_empty()) {
            Some(app) => format!("Open now: {app}"),
            None => "Nothing the TV names.".into(),
        },
        "key" => "Pressed.".into(),
        "launch" => "Asked the TV to open it.".into(),
        _ => "Shown on the TV.".into(),
    })
}

#[cfg(all(test, unix))]
mod tests {
    use super::super::stand_in::Tv;
    use super::*;

    const GO: &dyn Fn() -> bool = &|| false;

    #[test]
    fn an_lg_tv_is_paired_once_then_used_with_its_key() {
        let Some(tv) = Tv::start() else { return };
        let at = tv.at;
        let screen = std::thread::spawn(move || {
            // The first link: the person says yes on the TV.
            let mut ws = tv.accept();
            let hello = Tv::hear(&mut ws);
            assert!(hello["payload"]["client-key"].is_null());
            Tv::say(&mut ws, json!({"type": "response", "id": "register", "payload": {"pairingType": "PROMPT"}}));
            Tv::say(&mut ws, json!({"type": "registered", "id": "register", "payload": {"client-key": "k-1"}}));
            drop(ws);
            // The second: known by its key, and asked for its apps.
            let mut ws = tv.accept();
            assert_eq!(Tv::hear(&mut ws)["payload"]["client-key"], "k-1");
            Tv::say(&mut ws, json!({"type": "registered", "id": "register", "payload": {"client-key": "k-1"}}));
            let asked = Tv::hear(&mut ws);
            assert_eq!(asked["uri"], "ssap://com.webos.applicationManager/listLaunchPoints");
            Tv::say(&mut ws, json!({"type": "response", "id": "ask", "payload": {"launchPoints": [{"id": "youtube.leanback.v4", "title": "Videos"}]}}));
            drop(ws);
            // The third: it has forgotten this computer.
            let mut ws = tv.accept();
            Tv::hear(&mut ws);
            Tv::say(&mut ws, json!({"type": "response", "id": "register", "payload": {"pairingType": "PROMPT"}}));
        });
        let (key, fingerprint) = pair(at, GO).unwrap();
        assert_eq!((key.as_str(), fingerprint.len()), ("k-1", 64));
        let said = run(at, &key, &fingerprint, "apps", request("apps", "").unwrap(), GO).unwrap();
        assert_eq!(said, "youtube.leanback.v4  Videos\n");
        assert!(run(at, &key, &fingerprint, "apps", request("apps", "").unwrap(), GO).unwrap_err().contains("pair again"));
        screen.join().unwrap();
    }

    #[test]
    fn another_device_at_that_address_is_sent_nothing() {
        let Some(tv) = Tv::start() else { return };
        let at = tv.at;
        let heard = std::thread::spawn(move || tv.heard());
        let why = run(at, "k-1", &"0".repeat(64), "apps", request("apps", "").unwrap(), GO).unwrap_err();
        assert!(why.contains("not the TV that was paired"), "{why}");
        assert_eq!(heard.join().unwrap(), "", "neither the key nor the request was sent");
    }

    #[test]
    fn stop_ends_the_wait_for_the_screen() {
        let Some(tv) = Tv::start() else { return };
        let at = tv.at;
        let screen = std::thread::spawn(move || {
            let mut ws = tv.accept();
            Tv::hear(&mut ws);
            std::thread::sleep(Duration::from_secs(1));
        });
        let from = std::time::Instant::now();
        assert_eq!(pair(at, &|| from.elapsed() > Duration::from_millis(600)).unwrap_err(), "Stopped.");
        assert!(from.elapsed() < Duration::from_secs(5));
        screen.join().unwrap();
    }

    #[test]
    fn an_action_is_one_fixed_request() {
        assert_eq!(request("key", "mute").unwrap(), ("ssap://audio/setMute".into(), json!({"mute": true})));
        assert_eq!(request("message", "Dinner\u{1b}[2J").unwrap().1, json!({"message": "Dinner[2J"}));
        for (a, v) in [("key", "home"), ("launch", "a b"), ("message", " "), ("restart", "")] {
            assert!(request(a, v).is_err(), "{a} {v}");
        }
    }
}
