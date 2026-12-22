//! How a TV is reached: only at an address of the home network, by a plain web
//! request or, for the kinds that pair, an encrypted link held to the
//! certificate the TV first showed.
use std::io::ErrorKind;
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::time::{Duration, Instant};

use native_tls::{HandshakeError, TlsConnector, TlsStream};
use sha2::{Digest, Sha256};
use tungstenite::protocol::WebSocketConfig;
use tungstenite::{Message, WebSocket};

/// How long a TV has to answer at all.
const ANSWER: Duration = Duration::from_secs(8);
/// The most a TV may send back at once.
const MOST: usize = 2 * 1024 * 1024;

/// The home-network address in `host`, written alone or with a port: a private
/// or link-local IPv4 one. A name is not looked up, and nothing on the
/// internet or on this computer is one.
pub fn home_address(host: &str) -> Result<(Ipv4Addr, Option<u16>), String> {
    let host = host.trim();
    let (ip, port) = match host.split_once(':') {
        Some((ip, port)) => (ip, Some(port.parse::<u16>().ok().filter(|p| *p > 0).ok_or("The port in that address is not a number.")?)),
        None => (host, None),
    };
    let ip: Ipv4Addr = ip.parse().map_err(|_| "That is not a TV's address. The action find gives it.".to_string())?;
    if !(ip.is_private() || ip.is_link_local()) {
        return Err("That address is not on the home network, and a TV is reached nowhere else.".into());
    }
    Ok((ip, port))
}

fn agent(wait: Duration) -> ureq::Agent {
    ureq::Agent::new_with_config(
        ureq::config::Config::builder()
            .proxy(None)
            .max_redirects(0)
            .http_status_as_error(false)
            .timeout_global(Some(wait))
            .user_agent("HashCortx")
            .build(),
    )
}

/// The status and text of a page a device on the home network serves.
pub fn get(at: SocketAddr, path: &str, wait: Duration) -> Result<(u16, String), String> {
    let mut r = agent(wait).get(format!("http://{at}{path}")).call().map_err(|_| no_answer())?;
    let status = r.status().as_u16();
    let text = r.body_mut().with_config().limit(MOST as u64).lossy_utf8(true).read_to_string().map_err(|_| "The TV's answer could not be read.".to_string())?;
    Ok((status, text))
}

/// The same, waiting as long as a person would.
pub fn read(at: SocketAddr, path: &str) -> Result<(u16, String), String> {
    get(at, path, ANSWER)
}

/// Press, open: a request with nothing in it. Its status.
pub fn post(at: SocketAddr, path: &str) -> Result<u16, String> {
    agent(ANSWER).post(format!("http://{at}{path}")).send_empty().map(|r| r.status().as_u16()).map_err(|_| no_answer())
}

fn no_answer() -> String {
    let mac = if cfg!(target_os = "macos") { " On a Mac, HashCortX also needs Local Network switched on for it in System Settings, Privacy & Security." } else { "" };
    format!("The TV did not answer. It may be off, asleep, or on another network.{mac}")
}

/// An encrypted link to a TV, and the fingerprint of the certificate it showed.
pub struct Link {
    ws: WebSocket<TlsStream<TcpStream>>,
    pub fingerprint: String,
}

impl Link {
    /// Open one at `path`. A TV signs its own certificate, so no authority can
    /// vouch for it: whatever it shows when it is paired is kept, and after
    /// that nothing is sent to anything that shows another.
    pub fn open(at: SocketAddr, path: &str, kept: Option<&str>) -> Result<Self, String> {
        let stream = TcpStream::connect_timeout(&at, ANSWER).map_err(|_| no_answer())?;
        let _ = stream.set_read_timeout(Some(ANSWER));
        let _ = stream.set_write_timeout(Some(ANSWER));
        let tls = TlsConnector::builder()
            .danger_accept_invalid_certs(true)
            .danger_accept_invalid_hostnames(true)
            .use_sni(false)
            .build()
            .map_err(|e| e.to_string())?
            .connect(&at.ip().to_string(), stream)
            .map_err(|e| match e {
                HandshakeError::Failure(e) => format!("The TV's encrypted link could not be opened: {e}"),
                HandshakeError::WouldBlock(_) => no_answer(),
            })?;
        let shown = tls.peer_certificate().ok().flatten().and_then(|c| c.to_der().ok()).ok_or("The TV showed no certificate, so nothing was sent to it.")?;
        let fingerprint: String = Sha256::digest(&shown).iter().map(|b| format!("{b:02x}")).collect();
        if kept.is_some_and(|k| k != fingerprint) {
            return Err("This is not the TV that was paired at that address, so nothing was sent to it. If it is a new or reset TV, use forget and then pair.".into());
        }
        let limits = WebSocketConfig::default().max_message_size(Some(MOST)).max_frame_size(Some(MOST));
        let (ws, _) = tungstenite::client::client_with_config(format!("ws://{at}{path}"), tls, Some(limits)).map_err(|_| "The TV would not open the link.".to_string())?;
        // Read in short waits from here, so Stop is noticed.
        let _ = ws.get_ref().get_ref().set_read_timeout(Some(Duration::from_millis(250)));
        Ok(Self { ws, fingerprint })
    }

    pub fn send(&mut self, value: &serde_json::Value) -> Result<(), String> {
        self.ws.send(Message::text(value.to_string())).map_err(|_| "The link to the TV closed.".into())
    }

    /// The next message, as JSON, within `wait`.
    pub fn next(&mut self, wait: Duration, stopped: &dyn Fn() -> bool) -> Result<serde_json::Value, String> {
        let end = Instant::now() + wait;
        while Instant::now() < end {
            if stopped() {
                return Err("Stopped.".into());
            }
            match self.ws.read() {
                Ok(Message::Text(text)) => return serde_json::from_str(text.as_str()).map_err(|_| "The TV sent something that could not be read.".into()),
                Ok(_) => {}
                Err(tungstenite::Error::Io(e)) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {}
                Err(_) => return Err("The TV closed the link.".into()),
            }
        }
        Err("The TV did not answer in time.".into())
    }

    pub fn close(mut self) {
        let _ = self.ws.close(None);
        let _ = self.ws.flush();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_home_address_is_reached() {
        // Put together here so no home address is written out whole.
        let at = |a: u8, b: u8| format!("{a}.{b}.1.20");
        for (a, b) in [(192, 168), (10, 0), (172, 16), (169, 254)] {
            assert!(home_address(&at(a, b)).is_ok());
        }
        assert_eq!(home_address(&format!("{}:37123", at(10, 0))).unwrap().1, Some(37123));
        let home = at(10, 0);
        for bad in ["8.8.8.8", "127.0.0.1", "0.0.0.0", "tv.example.org", "[::1]", "", &at(172, 32), &format!("{home}:0"), &format!("{home}:x"), &format!("{home}/a")] {
            assert!(home_address(bad).is_err(), "{bad}");
        }
    }
}
