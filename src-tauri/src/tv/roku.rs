//! Roku TVs and players, over the control port they keep open for remotes, and
//! what a Chromecast says about itself.
use std::net::{Ipv4Addr, SocketAddr};

use super::{app_id, key, lines, link, plain, Keys};

const KEYS: Keys = &[
    ("home", "Home"),
    ("back", "Back"),
    ("select", "Select"),
    ("up", "Up"),
    ("down", "Down"),
    ("left", "Left"),
    ("right", "Right"),
    ("play", "Play"),
    ("pause", "Play"),
    ("rewind", "Rev"),
    ("forward", "Fwd"),
    ("info", "Info"),
    ("volume_up", "VolumeUp"),
    ("volume_down", "VolumeDown"),
    ("mute", "VolumeMute"),
    ("power_off", "PowerOff"),
    ("power_on", "PowerOn"),
    ("hdmi1", "InputHDMI1"),
    ("hdmi2", "InputHDMI2"),
    ("hdmi3", "InputHDMI3"),
    ("hdmi4", "InputHDMI4"),
];

/// The text between `<name>` and `</name>`.
pub fn tag<'a>(xml: &'a str, name: &str) -> Option<&'a str> {
    let open = format!("<{name}>");
    let from = xml.find(&open)? + open.len();
    let to = from + xml[from..].find(&format!("</{name}>"))?;
    Some(xml[from..to].trim())
}

/// Each `<app id="..">name</app>`, as "id  name".
fn apps(xml: &str) -> String {
    let mut out = String::new();
    for part in xml.split("<app ").skip(1) {
        let id = part.split("id=\"").nth(1).and_then(|s| s.split('"').next()).unwrap_or("");
        let name = part.split('>').nth(1).and_then(|s| s.split('<').next()).unwrap_or("");
        out.push_str(&format!("{}  {}\n", plain(id, 40), plain(&unescaped(name), 60)));
    }
    out
}

fn unescaped(text: &str) -> String {
    text.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&")
}

fn checked(status: u16) -> Result<(), String> {
    match status {
        200..=299 => Ok(()),
        401 | 403 => Err("The Roku refuses other devices. On the Roku: Settings, System, Advanced system settings, Control by mobile apps, Network access, Enabled.".into()),
        _ => Err(format!("The Roku answered {status} and did nothing.")),
    }
}

pub fn act(ip: Ipv4Addr, action: &str, value: &str) -> Result<String, String> {
    at(SocketAddr::from((ip, 8060)), action, value)
}

fn at(roku: SocketAddr, action: &str, value: &str) -> Result<String, String> {
    let read = |path: &str| link::read(roku, path).and_then(|(status, text)| checked(status).map(|()| text));
    match action {
        "info" => {
            let xml = read("/query/device-info")?;
            let mut out = String::new();
            for (label, name) in [("name", "user-device-name"), ("model", "model-name"), ("software", "software-version"), ("power", "power-mode"), ("network", "network-type")] {
                if let Some(said) = tag(&xml, name) {
                    out.push_str(&format!("{label}: {}\n", plain(&unescaped(said), 80)));
                }
            }
            Ok(out)
        }
        "apps" => Ok(apps(&read("/query/apps")?)),
        "playing" => Ok(match apps(&read("/query/active-app")?).lines().next() {
            Some(app) => format!("Open now: {app}"),
            None => "The home screen.".into(),
        }),
        "key" => {
            let code = key(KEYS, value, "A Roku")?;
            checked(link::post(roku, &format!("/keypress/{code}"))?)?;
            Ok(format!("Pressed {}.", value.trim()))
        }
        "launch" => {
            let id = app_id(value)?;
            checked(link::post(roku, &format!("/launch/{id}"))?)?;
            Ok(format!("Asked the Roku to open {id}."))
        }
        _ => Err("A Roku does info, apps, playing, key and launch.".into()),
    }
}

/// A Chromecast says what it is; playing something on one is done from the app that casts.
pub fn cast(ip: Ipv4Addr, action: &str) -> Result<String, String> {
    if action != "info" {
        return Err("A Cast device does info only. Something is played on it from the phone or the app that casts.".into());
    }
    let (status, text) = link::read(SocketAddr::from((ip, 8008)), "/setup/eureka_info?options=detail")?;
    if status != 200 {
        return Err("This one keeps its details to itself, as newer ones do.".into());
    }
    let v = serde_json::from_str(&text).map_err(|_| "Its answer could not be read.".to_string())?;
    Ok(lines(&v, &[("name", "name"), ("software", "build_version")]))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    /// A stand-in Roku: answers each request in turn, and hands back what it was asked.
    fn stand_in(answers: Vec<(u16, &'static str)>) -> (SocketAddr, std::thread::JoinHandle<Vec<String>>) {
        let socket = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let at = socket.local_addr().unwrap();
        let asked = std::thread::spawn(move || {
            answers
                .into_iter()
                .map(|(status, body)| {
                    let (mut s, _) = socket.accept().unwrap();
                    let mut buf = [0; 2048];
                    let n = s.read(&mut buf).unwrap();
                    write!(s, "HTTP/1.1 {status} X\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
                    String::from_utf8_lossy(&buf[..n]).lines().next().unwrap_or("").to_string()
                })
                .collect()
        });
        (at, asked)
    }

    #[test]
    fn a_roku_is_read_and_its_keys_are_pressed() {
        let (roku, asked) = stand_in(vec![
            (200, "<device-info><user-device-name>Den &amp; Bar</user-device-name><serial-number>X1</serial-number><model-name>Ultra</model-name></device-info>"),
            (200, "<apps><app id=\"12\" type=\"appl\">Films</app><app id=\"tv.1\">Live</app></apps>"),
            (200, "<active-app><app>Home</app></active-app>"),
            (200, ""),
            (200, ""),
            (403, ""),
        ]);
        assert_eq!(at(roku, "info", "").unwrap(), "name: Den & Bar\nmodel: Ultra\n");
        assert_eq!(at(roku, "apps", "").unwrap(), "12  Films\ntv.1  Live\n");
        assert_eq!(at(roku, "playing", "").unwrap(), "The home screen.");
        assert_eq!(at(roku, "key", "Volume Up").unwrap(), "Pressed Volume Up.");
        assert!(at(roku, "launch", "12").unwrap().contains("open 12"));
        assert!(at(roku, "key", "home").unwrap_err().contains("Control by mobile apps"));
        assert!(at(roku, "launch", "12/../x").is_err() && at(roku, "key", "nothing").is_err() && at(roku, "restart", "").is_err());
        assert_eq!(asked.join().unwrap(), ["GET /query/device-info HTTP/1.1", "GET /query/apps HTTP/1.1", "GET /query/active-app HTTP/1.1", "POST /keypress/VolumeUp HTTP/1.1", "POST /launch/12 HTTP/1.1", "POST /keypress/Home HTTP/1.1"]);
    }
}
