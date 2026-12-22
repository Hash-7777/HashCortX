//! Samsung TVs. Pairing makes the TV ask on its screen to allow HashCortX; the
//! key it gives is sent the next times, over a link held to the certificate it
//! showed then.
use std::net::{Ipv4Addr, SocketAddr};
use std::time::Duration;

use base64::Engine;
use serde_json::{json, Value};

use super::{app_id, key, lines, link, link::Link, paired, plain, Keys};

const KEYS: Keys = &[
    ("home", "KEY_HOME"),
    ("back", "KEY_RETURN"),
    ("select", "KEY_ENTER"),
    ("up", "KEY_UP"),
    ("down", "KEY_DOWN"),
    ("left", "KEY_LEFT"),
    ("right", "KEY_RIGHT"),
    ("play", "KEY_PLAY"),
    ("pause", "KEY_PAUSE"),
    ("stop", "KEY_STOP"),
    ("volume_up", "KEY_VOLUP"),
    ("volume_down", "KEY_VOLDOWN"),
    ("mute", "KEY_MUTE"),
    ("source", "KEY_SOURCE"),
    ("power", "KEY_POWER"),
];

/// What is sent for an action, and the answer to wait for, if there is one.
type Ask = (Value, Option<&'static str>);

pub fn act(ip: Ipv4Addr, action: &str, value: &str, stopped: &dyn Fn() -> bool) -> Result<String, String> {
    if action == "info" {
        return info(SocketAddr::from((ip, 8001)));
    }
    let (tv, host) = (SocketAddr::from((ip, 8002)), ip.to_string());
    if action == "pair" {
        let (link, key) = open(tv, None, None, Duration::from_secs(60), stopped)?;
        let fingerprint = link.fingerprint.clone();
        link.close();
        paired::keep("samsung", &host, &key, &fingerprint)?;
        return Ok("Paired. The TV's key is kept on this computer.".into());
    }
    let ask = ask(action, value)?;
    let had = paired::needed("samsung", &host)?;
    run(tv, &had.key, &had.fingerprint, ask, stopped)
}

fn info(tv: SocketAddr) -> Result<String, String> {
    let (_, text) = link::read(tv, "/api/v2/")?;
    let v: Value = serde_json::from_str(&text).map_err(|_| "The TV's answer could not be read.".to_string())?;
    Ok(lines(&v["device"], &[("name", "name"), ("model", "modelName"), ("system", "OS"), ("power", "PowerState")]))
}

fn open(tv: SocketAddr, key: Option<&str>, kept: Option<&str>, wait: Duration, stopped: &dyn Fn() -> bool) -> Result<(Link, String), String> {
    // The name the TV shows when it asks.
    let name = base64::engine::general_purpose::URL_SAFE.encode("HashCortX");
    let mut path = format!("/api/v2/channels/samsung.remote.control?name={name}");
    if let Some(key) = key.filter(|k| !k.is_empty()) {
        path.push_str(&format!("&token={key}"));
    }
    let mut link = Link::open(tv, &path, kept)?;
    let hello = link.next(wait, stopped)?;
    match hello["event"].as_str() {
        Some("ms.channel.connect") => {
            // Only letters and digits, since it goes in an address the next time.
            let given = match &hello["data"]["token"] {
                Value::String(s) => s.clone(),
                Value::Number(n) => n.to_string(),
                _ => String::new(),
            };
            Ok((link, given.chars().filter(char::is_ascii_alphanumeric).take(64).collect()))
        }
        Some("ms.channel.unauthorized") if key.is_some() => Err("The TV no longer knows this computer. Use pair again.".into()),
        Some("ms.channel.unauthorized") => Err("The TV was told not to allow HashCortX.".into()),
        Some("ms.channel.timeOut") => Err("Nobody answered on the TV's screen in time.".into()),
        _ => Err("The TV answered in a way that is not known here.".into()),
    }
}

fn ask(action: &str, value: &str) -> Result<Ask, String> {
    let emit = |params: Value| json!({"method": "ms.channel.emit", "params": params});
    match action {
        "key" => {
            let code = key(KEYS, value, "A Samsung TV")?;
            Ok((json!({"method": "ms.remote.control", "params": {"Cmd": "Click", "DataOfCmd": code, "Option": "false", "TypeOfRemote": "SendRemoteKey"}}), None))
        }
        "apps" => Ok((emit(json!({"event": "ed.installedApp.get", "to": "host"})), Some("ed.installedApp.get"))),
        "launch" => Ok((emit(json!({"event": "ed.apps.launch", "to": "host", "data": {"appId": app_id(value)?, "action_type": "DEEP_LINK"}})), None)),
        _ => Err("A Samsung TV does info, apps, key, launch, pair and forget.".into()),
    }
}

fn run(tv: SocketAddr, key: &str, kept: &str, (message, answer): Ask, stopped: &dyn Fn() -> bool) -> Result<String, String> {
    let wait = Duration::from_secs(10);
    let (mut link, _) = open(tv, Some(key), Some(kept), wait, stopped)?;
    link.send(&message)?;
    let said = match answer {
        None => "Sent to the TV.".to_string(),
        Some(event) => loop {
            let m = link.next(wait, stopped)?;
            if m["event"] == event {
                break match m["data"]["data"].as_array() {
                    Some(list) => list.iter().map(|a| format!("{}  {}\n", plain(a["appId"].as_str().unwrap_or(""), 80), plain(a["name"].as_str().unwrap_or(""), 60))).collect(),
                    None => "This TV does not list its apps.".into(),
                };
            }
        },
    };
    link.close();
    Ok(said)
}

#[cfg(all(test, unix))]
mod tests {
    use super::super::stand_in::Tv;
    use super::*;

    const GO: &dyn Fn() -> bool = &|| false;

    #[test]
    fn a_samsung_tv_is_paired_once_then_used_with_its_key() {
        let Some(tv) = Tv::start() else { return };
        let at = tv.at;
        let screen = std::thread::spawn(move || {
            let mut ws = tv.accept();
            Tv::say(&mut ws, json!({"event": "ms.channel.connect", "data": {"token": "55&x=1"}}));
            drop(ws);
            let mut ws = tv.accept();
            Tv::say(&mut ws, json!({"event": "ms.channel.connect", "data": {}}));
            assert_eq!(Tv::hear(&mut ws)["params"]["DataOfCmd"], "KEY_MUTE");
            drop(ws);
            let mut ws = tv.accept();
            Tv::say(&mut ws, json!({"event": "ms.channel.connect", "data": {}}));
            assert_eq!(Tv::hear(&mut ws)["params"]["event"], "ed.installedApp.get");
            Tv::say(&mut ws, json!({"event": "ed.installedApp.get", "data": {"data": [{"appId": "111", "name": "Films"}]}}));
            drop(ws);
            let mut ws = tv.accept();
            Tv::say(&mut ws, json!({"event": "ms.channel.unauthorized"}));
            tv.paths()
        });
        let (link, key) = open(at, None, None, Duration::from_secs(5), GO).unwrap();
        let kept = link.fingerprint.clone();
        link.close();
        assert_eq!(key, "55x1", "nothing in the key could change the address");
        assert_eq!(run(at, &key, &kept, ask("key", "mute").unwrap(), GO).unwrap(), "Sent to the TV.");
        assert_eq!(run(at, &key, &kept, ask("apps", "").unwrap(), GO).unwrap(), "111  Films\n");
        assert!(run(at, &key, &kept, ask("apps", "").unwrap(), GO).unwrap_err().contains("pair again"));
        let paths = screen.join().unwrap();
        assert!(paths[0].ends_with("?name=SGFzaENvcnRY") && paths[1].ends_with("&token=55x1"), "{paths:?}");
    }

    #[test]
    fn an_action_is_one_fixed_message() {
        assert_eq!(ask("launch", "111").unwrap().0["params"]["data"]["appId"], "111");
        for (a, v) in [("key", "explode"), ("launch", "1\"}"), ("message", "hello"), ("restart", "")] {
            assert!(ask(a, v).is_err(), "{a} {v}");
        }
    }
}
