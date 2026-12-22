//! Finding TVs: one question each in the two ways home devices announce
//! themselves (mDNS and SSDP), asked on this network only.
//!
//! Only what is a TV or a streamer is passed on. The other devices that answer,
//! a phone, a printer, a computer, are nobody's business here.
use std::collections::BTreeMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, UdpSocket};
use std::time::{Duration, Instant};

use serde::Serialize;

use super::{link, plain, roku::tag};

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Found {
    /// The address to use it by; for Android's wireless debugging, with its port.
    pub host: String,
    pub name: String,
    /// What it can be used as, the most useful first.
    pub kinds: Vec<String>,
}

const CAST: &str = "_googlecast._tcp.local";
const ANDROID: &str = "_androidtvremote2._tcp.local";
const ANDROID_DEBUG: &str = "_adb-tls-connect._tcp.local";
const AIRPLAY: &str = "_airplay._tcp.local";

/// Something one device said about itself.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Said {
    ip: Ipv4Addr,
    port: Option<u16>,
    name: String,
    kind: &'static str,
}

pub fn find(wait: Duration, stopped: &(dyn Fn() -> bool + Sync)) -> Vec<Found> {
    let (mut said, ssdp) = std::thread::scope(|s| {
        let mdns = s.spawn(|| mdns(wait, stopped));
        let ssdp = s.spawn(|| ssdp(wait, stopped));
        (mdns.join().unwrap_or_default(), ssdp.join().unwrap_or_default())
    });
    // What each says it is, from the page it points to on itself.
    let pages: Vec<_> = std::thread::scope(|s| {
        let asked: Vec<_> = ssdp.iter().take(16).map(|(ip, server, at)| s.spawn(move || describe(*ip, server, at.as_deref()))).collect();
        asked.into_iter().filter_map(|t| t.join().ok().flatten()).collect()
    });
    said.extend(pages);
    gathered(said)
}

/// One entry for each address, its kinds in the order they are worth using.
fn gathered(said: Vec<Said>) -> Vec<Found> {
    let mut by: BTreeMap<Ipv4Addr, Vec<Said>> = BTreeMap::new();
    for s in said {
        by.entry(s.ip).or_default().push(s);
    }
    by.into_iter()
        .map(|(ip, list)| {
            let kinds: Vec<String> = super::KINDS.iter().filter(|k| list.iter().any(|s| s.kind == **k)).map(|k| k.to_string()).collect();
            let port = list.iter().find_map(|s| s.port);
            let name = kinds.iter().find_map(|k| list.iter().find(|s| s.kind == k && !s.name.is_empty())).map(|s| s.name.clone()).unwrap_or_default();
            Found { host: port.map_or(ip.to_string(), |p| format!("{ip}:{p}")), name, kinds }
        })
        .collect()
}

/// Send one question and hand every answer to `heard` until `wait` is over.
fn ask(question: &[u8], to: SocketAddr, wait: Duration, stopped: &(dyn Fn() -> bool + Sync), mut heard: impl FnMut(Ipv4Addr, &[u8])) {
    let Ok(socket) = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)) else { return };
    let _ = socket.set_read_timeout(Some(Duration::from_millis(200)));
    if socket.send_to(question, to).is_err() {
        return;
    }
    let end = Instant::now() + wait;
    let mut buf = [0; 9000];
    let mut left = 400;
    while Instant::now() < end && left > 0 && !stopped() {
        if let Ok((n, SocketAddr::V4(from))) = socket.recv_from(&mut buf) {
            left -= 1;
            if from.ip().is_private() || from.ip().is_link_local() {
                heard(*from.ip(), &buf[..n]);
            }
        }
    }
}

// ── SSDP ──────────────────────────────────────────────────────────────────

/// Each address that answered, what it says it runs, and the page about itself.
fn ssdp(wait: Duration, stopped: &(dyn Fn() -> bool + Sync)) -> Vec<(Ipv4Addr, String, Option<String>)> {
    let mut out: BTreeMap<(Ipv4Addr, Option<String>), String> = BTreeMap::new();
    let to = SocketAddr::from(([239, 255, 255, 250], 1900));
    let question = "M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: \"ssdp:discover\"\r\nMX: 2\r\nST: ssdp:all\r\n\r\n";
    ask(question.as_bytes(), to, wait, stopped, |ip, bytes| {
        let text = String::from_utf8_lossy(bytes);
        let header = |name: &str| text.lines().filter_map(|l| l.split_once(':')).find(|(n, _)| n.trim().eq_ignore_ascii_case(name)).map(|(_, v)| v.trim().to_string());
        let what = format!("{} {}", header("server").unwrap_or_default(), header("st").unwrap_or_default());
        let all = out.entry((ip, header("location"))).or_default();
        if all.len() < 2000 {
            all.push_str(&what);
            all.push(' ');
        }
    });
    out.into_iter().map(|((ip, at), what)| (ip, what, at)).collect()
}

/// The port and path of a page, only when it is on the device itself.
fn own_page(ip: Ipv4Addr, at: &str) -> Option<(SocketAddr, String)> {
    let rest = at.strip_prefix("http://")?.strip_prefix(&ip.to_string())?;
    let (port, path) = match rest.strip_prefix(':') {
        Some(r) => r.split_once('/').unwrap_or((r, "")),
        None => ("80", rest.strip_prefix('/')?),
    };
    let plain = path.len() < 200 && path.bytes().all(|b| b.is_ascii_graphic());
    plain.then_some((SocketAddr::from((ip, port.parse().ok()?)), format!("/{path}")))
}

fn describe(ip: Ipv4Addr, says: &str, at: Option<&str>) -> Option<Said> {
    let page = at.and_then(|at| own_page(ip, at)).and_then(|(to, path)| link::get(to, &path, Duration::from_secs(2)).ok()).filter(|(status, _)| *status == 200).map(|(_, text)| text).unwrap_or_default();
    let kind = kind_of(says, tag(&page, "manufacturer").unwrap_or(""), &page)?;
    Some(Said { ip, port: None, name: plain(tag(&page, "friendlyName").unwrap_or(""), 60), kind })
}

/// Which kind of TV a description is of, or none.
fn kind_of(says: &str, maker: &str, page: &str) -> Option<&'static str> {
    let (says, maker) = (says.to_lowercase(), maker.to_lowercase());
    // Both makers sell other things that answer: a soundbar, a fridge.
    let plays = says.contains("mediarenderer") || says.contains("dial") || page.contains("MediaRenderer") || page.contains("RemoteControlReceiver");
    if says.contains("roku") || maker.contains("roku") {
        Some("roku")
    } else if says.contains("webos") || (maker.starts_with("lg") && plays) {
        Some("lg")
    } else if maker.contains("samsung") && plays {
        Some("samsung")
    } else {
        None
    }
}

// ── mDNS ──────────────────────────────────────────────────────────────────

fn mdns(wait: Duration, stopped: &(dyn Fn() -> bool + Sync)) -> Vec<Said> {
    let mut out: Vec<Said> = Vec::new();
    let to = SocketAddr::from((IpAddr::from([224, 0, 0, 251]), 5353));
    ask(&question(&[CAST, ANDROID, ANDROID_DEBUG, AIRPLAY]), to, wait, stopped, |ip, bytes| {
        for s in read(ip, bytes) {
            if !out.contains(&s) {
                out.push(s);
            }
        }
    });
    out
}

/// A question for the devices of each service, to be answered to this computer alone.
fn question(services: &[&str]) -> Vec<u8> {
    let mut p = vec![0, 0, 0, 0, 0, services.len() as u8, 0, 0, 0, 0, 0, 0];
    for service in services {
        for label in service.split('.') {
            p.push(label.len() as u8);
            p.extend_from_slice(label.as_bytes());
        }
        p.extend_from_slice(&[0, 0, 12, 0x80, 1]);
    }
    p
}

/// One record of an answer: its name, its kind, and where its content is.
struct Record {
    name: String,
    kind: u16,
    from: usize,
    to: usize,
}

fn number(p: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_be_bytes([*p.get(at)?, *p.get(at + 1)?]))
}

/// A name at `at`, following the short cuts names are written with, and where it ends.
fn name(p: &[u8], mut at: usize) -> Option<(String, usize)> {
    let (mut labels, mut end) = (Vec::new(), None);
    for _ in 0..64 {
        let len = *p.get(at)? as usize;
        if len == 0 {
            return Some((labels.join("."), end.unwrap_or(at + 1)));
        }
        if len & 0xc0 == 0xc0 {
            end.get_or_insert(at + 2);
            at = (len & 0x3f) << 8 | *p.get(at + 1)? as usize;
            continue;
        }
        labels.push(String::from_utf8_lossy(p.get(at + 1..at + 1 + len)?).into_owned());
        at += 1 + len;
    }
    None
}

fn records(p: &[u8]) -> Option<Vec<Record>> {
    let mut at = 12;
    for _ in 0..number(p, 4)? {
        at = name(p, at)?.1 + 4;
    }
    let mut out = Vec::new();
    for _ in 0..number(p, 6)? as usize + number(p, 8)? as usize + number(p, 10)? as usize {
        let Some((owner, next)) = name(p, at) else { break };
        let (Some(kind), Some(len)) = (number(p, next), number(p, next + 8)) else { break };
        let (from, to) = (next + 10, next + 10 + len as usize);
        if to > p.len() {
            break;
        }
        out.push(Record { name: owner, kind, from, to });
        at = to;
    }
    Some(out)
}

/// What the TVs in one answer are.
fn read(ip: Ipv4Addr, p: &[u8]) -> Vec<Said> {
    let all = records(p).unwrap_or_default();
    let texts = |instance: &str| {
        // A TXT record: short lines, each after its length.
        let mut out = Vec::new();
        for r in all.iter().filter(|r| r.kind == 16 && r.name == instance) {
            let mut at = r.from;
            while at < r.to {
                let len = p[at] as usize;
                out.push(String::from_utf8_lossy(&p[at + 1..(at + 1 + len).min(r.to)]).into_owned());
                at += 1 + len;
            }
        }
        out
    };
    let mut out = Vec::new();
    for r in all.iter().filter(|r| r.kind == 12) {
        let Some((instance, _)) = name(p, r.from) else { continue };
        let about = texts(&instance);
        let has = |key: &str| about.iter().find_map(|t| t.strip_prefix(key)).map(|v| plain(v, 60));
        let (kind, port) = match r.name.to_lowercase().as_str() {
            CAST => ("cast", None),
            ANDROID => ("android", None),
            ANDROID_DEBUG => ("android", all.iter().find(|s| s.kind == 33 && s.name == instance).and_then(|s| number(p, s.from + 4))),
            // Many things take AirPlay; only an Apple TV is one to use from here.
            AIRPLAY if has("model=").is_some_and(|m| m.starts_with("AppleTV")) => ("apple", None),
            _ => continue,
        };
        // Wireless debugging names a device by its serial number, which is not passed on.
        let shown = if r.name.eq_ignore_ascii_case(ANDROID_DEBUG) { String::new() } else { has("fn=").unwrap_or_else(|| plain(instance.strip_suffix(&format!(".{}", r.name)).unwrap_or(""), 60)) };
        out.push(Said { ip, port, name: shown, kind });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const IP: Ipv4Addr = Ipv4Addr::new(192, 0, 2, 7);

    fn put(p: &mut Vec<u8>, full: &str) {
        // The last four labels of a service are the service; what is before is one label.
        for label in full.split('|') {
            p.push(label.len() as u8);
            p.extend_from_slice(label.as_bytes());
        }
        p.push(0);
    }

    fn answer(records: &[(&str, u16, Vec<u8>)]) -> Vec<u8> {
        let mut p = vec![0, 0, 0x84, 0, 0, 0, 0, records.len() as u8, 0, 0, 0, 0];
        for (owner, kind, content) in records {
            put(&mut p, owner);
            p.extend_from_slice(&kind.to_be_bytes());
            p.extend_from_slice(&[0, 1, 0, 0, 0, 120]);
            p.extend_from_slice(&(content.len() as u16).to_be_bytes());
            p.extend_from_slice(content);
        }
        p
    }
    fn named(full: &str) -> Vec<u8> {
        let mut p = Vec::new();
        put(&mut p, full);
        p
    }
    fn text(lines: &[&str]) -> Vec<u8> {
        lines.iter().flat_map(|l| std::iter::once(l.len() as u8).chain(l.bytes())).collect()
    }

    #[test]
    fn tvs_are_read_from_an_answer_and_other_devices_are_not() {
        let p = answer(&[
            ("_googlecast|_tcp|local", 12, named("tv-1|_googlecast|_tcp|local")),
            ("tv-1|_googlecast|_tcp|local", 16, text(&["id=1", "fn=Living Room TV"])),
            ("_adb-tls-connect|_tcp|local", 12, named("adb-SERIAL|_adb-tls-connect|_tcp|local")),
            ("adb-SERIAL|_adb-tls-connect|_tcp|local", 33, [vec![0, 0, 0, 0, 0x91, 0x03], named("tv|local")].concat()),
            ("_airplay|_tcp|local", 12, named("A laptop|_airplay|_tcp|local")),
            ("A laptop|_airplay|_tcp|local", 16, text(&["model=Mac16,1"])),
        ]);
        let said = read(IP, &p);
        assert_eq!(said.len(), 2, "{said:?}");
        let found = gathered(said);
        assert_eq!(found, [Found { host: format!("{IP}:37123"), name: "Living Room TV".into(), kinds: vec!["android".into(), "cast".into()] }]);
        let p = answer(&[("_airplay|_tcp|local", 12, named("Den|_airplay|_tcp|local")), ("Den|_airplay|_tcp|local", 16, text(&["model=AppleTV14,1"]))]);
        assert_eq!(read(IP, &p), [Said { ip: IP, port: None, name: "Den".into(), kind: "apple" }]);
    }

    #[test]
    fn an_answer_cut_short_or_made_to_loop_is_read_no_further() {
        let whole = answer(&[("_googlecast|_tcp|local", 12, named("tv|_googlecast|_tcp|local")), ("tv|_googlecast|_tcp|local", 16, text(&["fn=Den"]))]);
        for n in 0..whole.len() {
            let _ = read(IP, &whole[..n]);
        }
        for at in 0..whole.len() {
            for with in [0, 0x3f, 0xc0, 0xff] {
                let mut p = whole.clone();
                p[at] = with;
                let _ = read(IP, &p);
            }
        }
        assert!(name(&[0xc0, 0], 0).is_none());
    }

    #[test]
    fn the_question_names_every_service() {
        let p = question(&[CAST, AIRPLAY]);
        assert_eq!(number(&p, 4), Some(2));
        let (first, next) = name(&p, 12).unwrap();
        assert_eq!((first.as_str(), number(&p, next)), (CAST, Some(12)));
        assert_eq!(name(&p, next + 4).unwrap().0, AIRPLAY);
    }

    #[test]
    fn a_page_is_read_only_from_the_device_that_answered() {
        assert_eq!(own_page(IP, "http://192.0.2.7:9197/dmr"), Some((SocketAddr::from((IP, 9197)), "/dmr".into())));
        for other in ["http://192.0.2.70:80/x", "http://192.0.2.7@example.org/", "https://192.0.2.7/x", "http://example.org/x", "http://192.0.2.7:x/", "http://192.0.2.7:80/a b", "file:///etc"] {
            assert_eq!(own_page(IP, other), None, "{other}");
        }
    }

    #[test]
    fn a_maker_of_tvs_is_not_a_tv() {
        assert_eq!(kind_of("Linux WebOS/4.1 ssdp:all", "", ""), Some("lg"));
        assert_eq!(kind_of("Roku/9 UPnP/1.0 roku:ecp", "", ""), Some("roku"));
        assert_eq!(kind_of("SHP urn:dial-multiscreen-org:service:dial:1", "Samsung Electronics", ""), Some("samsung"));
        assert_eq!(kind_of("Linux", "Samsung Electronics", "<deviceType>Fridge</deviceType>"), None);
        assert_eq!(kind_of("Router InternetGatewayDevice", "Somebody", ""), None);
    }
}
