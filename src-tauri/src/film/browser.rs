//! A headless browser with its own temporary profile and a private film origin.
use super::serve::{token, Server};
use base64::Engine;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::io::{Error, Result};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::process::{Child, Command};
use tokio::time::{sleep, timeout};
use tokio_tungstenite::{connect_async, tungstenite::Message, MaybeTlsStream, WebSocketStream};

type Socket = WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>;

pub fn executable() -> Option<PathBuf> {
    let mut paths: Vec<PathBuf> = Vec::new();
    #[cfg(windows)]
    for base in ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"]
        .iter()
        .filter_map(std::env::var_os)
    {
        for file in [
            r"Google\Chrome\Application\chrome.exe",
            r"Microsoft\Edge\Application\msedge.exe",
            r"Chromium\Application\chrome.exe",
            r"BraveSoftware\Brave-Browser\Application\brave.exe",
        ] {
            paths.push(Path::new(&base).join(file));
        }
    }
    #[cfg(target_os = "macos")]
    for base in [
        Some(PathBuf::from("/Applications")),
        std::env::var_os("HOME").map(|p| PathBuf::from(p).join("Applications")),
    ]
    .into_iter()
    .flatten()
    {
        for name in ["Google Chrome", "Microsoft Edge", "Chromium", "Brave Browser"] {
            paths.push(base.join(format!("{name}.app/Contents/MacOS/{name}")));
        }
    }
    let names: &[&str] = if cfg!(windows) {
        &["chrome.exe", "msedge.exe", "chromium.exe", "brave.exe"]
    } else {
        &[
            "google-chrome",
            "google-chrome-stable",
            "microsoft-edge",
            "chromium",
            "chromium-browser",
            "brave-browser",
            "brave",
        ]
    };
    if let Some(path) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path).filter(|p| p.is_absolute()) {
            paths.extend(names.iter().map(|n| dir.join(n)));
        }
    }
    paths.into_iter().find(|p| p.is_file())
}

fn endpoint(text: &str) -> Option<String> {
    let mut lines = text.lines();
    let port = lines.next()?.parse::<u16>().ok()?;
    let id = lines.next()?.strip_prefix("/devtools/browser/")?;
    if port == 0 || id.is_empty() || !id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
        return None;
    }
    Some(format!("ws://127.0.0.1:{port}/devtools/browser/{id}"))
}

async fn connect(child: &mut Child, dir: &Path) -> Result<(Socket, String)> {
    let file = dir.join("DevToolsActivePort");
    loop {
        if child.try_wait()?.is_some() {
            return Err(Error::other("The browser closed before the film opened."));
        }
        if let Ok(text) = tokio::fs::read_to_string(&file).await {
            if let Some(url) = endpoint(&text) {
                if let Ok((socket, _)) = connect_async(&url).await {
                    return Ok((socket, url));
                }
            }
        }
        sleep(Duration::from_millis(40)).await;
    }
}

// Keep the profile alive until the child has exited, including on cancellation.
struct Process {
    child: Option<Child>,
    profile: PathBuf,
}

async fn clean(mut child: Child, profile: PathBuf) {
    if !matches!(timeout(Duration::from_secs(2), child.wait()).await, Ok(Ok(_))) {
        let _ = child.kill().await;
    }
    for _ in 0..10 {
        if tokio::fs::remove_dir_all(&profile).await.is_ok() {
            break;
        }
        sleep(Duration::from_millis(100)).await;
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.start_kill();
            if let Ok(runtime) = tokio::runtime::Handle::try_current() {
                runtime.spawn(clean(child, self.profile.clone()));
            } else {
                let _ = std::fs::remove_dir_all(&self.profile);
            }
        }
    }
}

pub struct Browser {
    process: Process,
    endpoint: String,
    page: Page,
}

impl std::ops::Deref for Browser {
    type Target = Page;
    fn deref(&self) -> &Page {
        &self.page
    }
}
impl std::ops::DerefMut for Browser {
    fn deref_mut(&mut self) -> &mut Page {
        &mut self.page
    }
}

pub struct Page {
    socket: Socket,
    session: String,
    next: u64,
    url: String,
}

impl Browser {
    pub async fn start(server: &Server) -> Result<Self> {
        let program = executable().ok_or_else(|| Error::other("A film is drawn in a browser on this computer, and none of Google Chrome, Microsoft Edge, Chromium or Brave was found. Tell the person one of them is needed."))?;
        let profile = std::env::temp_dir().join(format!("film-{}", token()?));
        let mut dir = std::fs::DirBuilder::new();
        dir.recursive(false);
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            dir.mode(0o700);
        }
        dir.create(&profile)?;
        let mut profile_arg = std::ffi::OsString::from("--user-data-dir=");
        profile_arg.push(&profile);
        let address = server.origin().trim_start_matches("http://");
        let mut cmd = Command::new(program);
        cmd.arg(profile_arg).args([
            "--headless",
            "--remote-debugging-port=0",
            "--remote-debugging-address=127.0.0.1",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-background-networking",
            "--disable-background-timer-throttling",
            "--disable-renderer-backgrounding",
            "--disable-backgrounding-occluded-windows",
            "--disable-extensions",
            "--disable-sync",
            "--disable-gpu",
            "--disable-quic",
            "--disable-component-update",
            "--hide-scrollbars",
            "--force-color-profile=srgb",
            "--mute-audio",
            "--disable-breakpad",
            "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
            "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
            "--proxy-server=http://offline.invalid:1",
            &format!("--proxy-bypass-list=<-loopback>;{address}"),
        ]);
        if cfg!(target_os = "macos") {
            cmd.arg("--use-mock-keychain");
        }
        let child = cmd
            .arg("about:blank")
            .kill_on_drop(true)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .inspect_err(|_| {
                let _ = std::fs::remove_dir_all(&profile);
            })?;
        let mut process = Process {
            child: Some(child),
            profile,
        };
        let (socket, endpoint) = timeout(
            Duration::from_secs(30),
            connect(process.child.as_mut().unwrap(), &process.profile),
        )
        .await
        .map_err(|_| Error::other("The browser took too long to start."))??;
        let page = Page::attach(socket, server.url()).await?;
        Ok(Self {
            process,
            endpoint,
            page,
        })
    }

    pub(super) async fn tab(&self) -> Result<Page> {
        let (socket, _) = timeout(Duration::from_secs(10), connect_async(&self.endpoint))
            .await
            .map_err(|_| Error::other("The browser took too long to open a tab."))?
            .map_err(Error::other)?;
        Page::attach(socket, &self.url).await
    }

    pub async fn stop(mut self) {
        let _ = timeout(Duration::from_secs(2), self.call("Browser.close", json!({}))).await;
        if let Some(child) = self.process.child.take() {
            clean(child, self.process.profile.clone()).await;
        }
    }
}

impl Page {
    async fn attach(socket: Socket, url: &str) -> Result<Self> {
        let mut browser = Self {
            socket,
            session: String::new(),
            next: 0,
            url: url.into(),
        };
        let target = browser
            .call("Target.createTarget", json!({"url":"about:blank"}))
            .await?;
        let attached = browser
            .call(
                "Target.attachToTarget",
                json!({"targetId":target["targetId"],"flatten":true}),
            )
            .await?;
        browser.session = attached["sessionId"]
            .as_str()
            .ok_or_else(|| Error::other("The browser did not open a page."))?
            .into();
        browser.call("Page.enable", json!({})).await?;
        browser.call("Network.enable", json!({})).await?;
        browser
            .call("Network.setBypassServiceWorker", json!({"bypass":true}))
            .await?;
        Ok(browser)
    }

    async fn exchange(&mut self, method: &str, params: Value) -> Result<Value> {
        self.next += 1;
        let mut req = json!({"id":self.next,"method":method,"params":params});
        if !self.session.is_empty() && method != "Browser.close" {
            req["sessionId"] = json!(self.session);
        }
        self.socket
            .send(Message::Text(req.to_string().into()))
            .await
            .map_err(Error::other)?;
        while let Some(msg) = self.socket.next().await {
            let Message::Text(text) = msg.map_err(Error::other)? else {
                continue;
            };
            let reply: Value = serde_json::from_str(&text)?;
            if reply["id"] != self.next {
                continue;
            }
            if let Some(err) = reply.get("error") {
                return Err(Error::other(format!(
                    "The browser could not run {method}. {}",
                    err["message"]
                )));
            }
            return reply
                .get("result")
                .cloned()
                .ok_or_else(|| Error::other("The browser sent no result."));
        }
        Err(Error::other("The browser connection closed."))
    }

    pub(super) async fn call(&mut self, method: &str, params: Value) -> Result<Value> {
        timeout(Duration::from_secs(30), self.exchange(method, params))
            .await
            .map_err(|_| Error::other(format!("The browser took too long to run {method}.")))?
    }

    async fn navigate(&mut self, url: &str) -> Result<()> {
        let result = self.call("Page.navigate", json!({"url":url})).await?;
        if result.get("errorText").is_some() {
            return Err(Error::other("The browser could not open the film."));
        }
        timeout(Duration::from_secs(15), async {
            let ready = format!("location.href === {} && document.readyState === 'complete'", json!(url));
            loop {
                if self.evaluate(&ready).await? == true {
                    return Ok(());
                }
                sleep(Duration::from_millis(25)).await;
            }
        })
        .await
        .map_err(|_| Error::other("The film page did not finish loading."))?
    }

    pub async fn open(&mut self) -> Result<()> {
        self.navigate(&self.url.clone()).await
    }

    pub async fn evaluate(&mut self, expression: &str) -> Result<Value> {
        let response = self
            .call(
                "Runtime.evaluate",
                json!({"expression":expression,"awaitPromise":true,"returnByValue":true}),
            )
            .await?;
        if let Some(details) = response.get("exceptionDetails") {
            let message = details["exception"]["description"]
                .as_str()
                .unwrap_or("The film script stopped.");
            return Err(Error::other(message.chars().take(600).collect::<String>()));
        }
        Ok(response["result"]["value"].clone())
    }

    pub async fn screenshot(&mut self, png: bool) -> Result<Vec<u8>> {
        let params = if png {
            json!({"format":"png"})
        } else {
            json!({"format":"jpeg","quality":95})
        };
        // A hidden tab can miss its compositor update. Retry this instant once.
        let result = match timeout(
            Duration::from_secs(15),
            self.exchange("Page.captureScreenshot", params.clone()),
        )
        .await
        {
            Ok(reply) => reply?,
            Err(_) => {
                self.call("Page.bringToFront", json!({})).await?;
                self.call("Page.captureScreenshot", params).await?
            }
        };
        let data = result["data"]
            .as_str()
            .ok_or_else(|| Error::other("The browser returned no picture."))?;
        base64::engine::general_purpose::STANDARD
            .decode(data)
            .map_err(Error::other)
    }
}

#[cfg(test)]
impl Browser {
    pub(super) fn profile(&self) -> &Path {
        &self.process.profile
    }

    pub(super) async fn test_data_page(&mut self) -> Result<()> {
        self.navigate("data:text/html,film").await?;
        if self.evaluate("1+1").await? != 2 || !self.screenshot(true).await?.starts_with(b"\x89PNG") {
            return Err(Error::other("The test page did not return the expected result."));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn debug_address_is_local() {
        assert_eq!(
            endpoint("3456\r\n/devtools/browser/f0-1\r\n").unwrap(),
            "ws://127.0.0.1:3456/devtools/browser/f0-1"
        );
        for bad in [
            "0\n/devtools/browser/ab",
            "4000\n//other",
            "4000\n/devtools/browser/../x",
            "70000\n/devtools/browser/ab",
        ] {
            assert!(endpoint(bad).is_none());
        }
    }
}
