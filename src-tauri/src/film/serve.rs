//! A temporary, private origin for one film.
use std::io::{Error, Result};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::{JoinHandle, JoinSet};
use tokio::time::timeout;

/// Where a film page loads the drawing kit from. The app supplies it, unless
/// the film's folder has a file of its own there.
pub(super) const KIT_PATH: &str = ".kit/film.js";

pub struct Server {
    origin: String,
    url: String,
    task: JoinHandle<()>,
}

pub(super) fn token() -> Result<String> {
    let mut bytes = [0; 16];
    getrandom::fill(&mut bytes)
        .map_err(|_| Error::other("Could not create a private film address."))?;
    Ok(format!("{:032x}", u128::from_le_bytes(bytes)))
}

impl Server {
    pub async fn start(folder: &Path) -> Result<Self> {
        let meta = tokio::fs::symlink_metadata(folder).await?;
        if !meta.is_dir() || linked(&meta) {
            return Err(Error::other("Choose a film folder without a link."));
        }
        let root = Arc::new(tokio::fs::canonicalize(folder).await?);
        let socket = TcpListener::bind("127.0.0.1:0").await?;
        let address = socket.local_addr()?;
        let origin = format!("http://{address}");
        let prefix = format!("/{}/", token()?);
        let url = format!("{origin}{prefix}");
        let task = tokio::spawn(async move {
            let mut requests = JoinSet::new();
            loop {
                tokio::select! {
                    Some(_) = requests.join_next(), if !requests.is_empty()=>{},
                    incoming=socket.accept(), if requests.len()<64=>{
                        let Ok((stream,_))=incoming else {break};
                        let root=root.clone();
                        let prefix=prefix.clone();
                        requests.spawn(async move{
                            let _=timeout(Duration::from_secs(30),respond(stream,&root,&prefix)).await;
                        });
                    }
                }
            }
        });
        Ok(Self { origin, url, task })
    }
    pub fn url(&self) -> &str {
        &self.url
    }
    pub(super) fn origin(&self) -> &str {
        &self.origin
    }
    pub async fn stop(mut self) {
        self.task.abort();
        let _ = (&mut self.task).await;
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        self.task.abort();
    }
}

fn linked(meta: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    meta.is_symlink()
}

fn decode(part: &str) -> Option<String> {
    let mut bytes = part.bytes();
    let mut out = Vec::new();
    while let Some(b) = bytes.next() {
        out.push(if b == b'%' {
            let a = (bytes.next()? as char).to_digit(16)?;
            let b = (bytes.next()? as char).to_digit(16)?;
            (a * 16 + b) as u8
        } else {
            b
        });
    }
    let name = String::from_utf8(out).ok()?;
    if name.is_empty()
        || name.ends_with(['.', ' '])
        || name.contains(['/', '\\', ':'])
        || name.chars().any(char::is_control)
        || (name.starts_with('.') && name != ".kit")
    {
        return None;
    }
    Some(name)
}

fn mime(path: &Path) -> Option<&'static str> {
    Some(match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "html" => "text/html; charset=utf-8",
        "css" => "text/css",
        "js" | "mjs" => "text/javascript",
        "json" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "avif" => "image/avif",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "wav" => "audio/wav",
        "mp3" => "audio/mpeg",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "glb" => "model/gltf-binary",
        "gltf" => "model/gltf+json",
        "bin" => "application/octet-stream",
        _ => return None,
    })
}

async fn asset(root: &Path, target: &str, prefix: &str) -> Option<(tokio::fs::File, &'static str)> {
    let relative = target.split('?').next()?.strip_prefix(prefix)?;
    let relative = if relative.is_empty() { "index.html" } else { relative };
    let mut path = PathBuf::from(root);
    for part in relative.split('/') {
        path.push(decode(part)?);
        let meta = tokio::fs::symlink_metadata(&path).await.ok()?;
        if linked(&meta) || !(meta.is_dir() || meta.is_file()) {
            return None;
        }
    }
    if crate::security::denylist::is_path_denied(&path.strip_prefix(root).ok()?.to_string_lossy()) {
        return None;
    }
    let kind = mime(&path)?;
    let path = tokio::fs::canonicalize(path).await.ok()?;
    if !path.starts_with(root) || !tokio::fs::metadata(&path).await.ok()?.is_file() {
        return None;
    }
    Some((tokio::fs::File::open(path).await.ok()?, kind))
}

const POLICY:&str="default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; worker-src 'none'; sandbox allow-scripts allow-same-origin";

fn headers(kind: &str, size: u64) -> String {
    format!("HTTP/1.1 200 OK\r\nContent-Type: {kind}\r\nContent-Length: {size}\r\nContent-Security-Policy: {POLICY}\r\nReferrer-Policy: no-referrer\r\nCross-Origin-Resource-Policy: same-origin\r\nX-Content-Type-Options: nosniff\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n")
}

async fn respond(mut stream: TcpStream, root: &Path, prefix: &str) -> Result<()> {
    let mut buf = [0; 8192];
    let mut n = 0;
    while !buf[..n].windows(4).any(|s| s == b"\r\n\r\n") {
        let got = stream.read(&mut buf[n..]).await?;
        if got == 0 {
            return Ok(());
        }
        n += got;
    }
    let mut lines = std::str::from_utf8(&buf[..n]).unwrap_or_default().lines();
    let mut words = lines.next().unwrap_or_default().split_ascii_whitespace();
    let method = words.next().unwrap_or_default();
    let target = words.next().unwrap_or_default();
    let host = stream.local_addr()?.to_string();
    let mut hosts = lines
        .take_while(|s| !s.is_empty())
        .filter_map(|s| s.split_once(':'))
        .filter(|(name, _)| name.eq_ignore_ascii_case("host"))
        .map(|(_, value)| value.trim());
    if matches!(method, "GET" | "HEAD") && hosts.next() == Some(host.as_str()) && hosts.next().is_none() {
        if let Some((mut file, kind)) = asset(root, target, prefix).await {
            let size = file.metadata().await?.len();
            stream.write_all(headers(kind, size).as_bytes()).await?;
            if method == "GET" {
                tokio::io::copy(&mut file, &mut stream).await?;
            }
            return Ok(());
        }
        if target.strip_prefix(prefix) == Some(KIT_PATH) {
            let kit = super::render::KIT;
            stream.write_all(headers("text/javascript", kit.len() as u64).as_bytes()).await?;
            if method == "GET" {
                stream.write_all(kit.as_bytes()).await?;
            }
            return Ok(());
        }
    }
    stream
        .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
        .await
}

#[cfg(test)]
mod tests {
    use super::super::encode::Scratch;
    use super::*;
    #[test]
    fn only_plain_path_parts() {
        for part in [
            "", "..", "%2e%2E", "%2F", "%5c", "C%3a", "%00", ".git", "a.", "a%20", "%ff", "%", "a/b",
        ] {
            assert!(decode(part).is_none(), "{part}");
        }
        assert_eq!(decode("a%20b.png").unwrap(), "a b.png");
        assert_eq!(mime(Path::new("film.MJS")), Some("text/javascript"));
    }

    /// One plain request; the whole answer.
    async fn ask(at: &str, path: &str, host: &str) -> Option<String> {
        let mut stream = TcpStream::connect(at).await.ok()?;
        let line = format!("GET {path} HTTP/1.1\r\nHost: {host}\r\n\r\n");
        stream.write_all(line.as_bytes()).await.ok()?;
        let mut answer = String::new();
        stream.read_to_string(&mut answer).await.ok()?;
        Some(answer)
    }

    #[tokio::test]
    async fn private_origin_serves_parallel_requests_and_stops() {
        let dir = Scratch::new(&std::env::temp_dir()).unwrap();
        std::fs::write(dir.0.join("index.html"), "film").unwrap();
        std::fs::write(dir.0.join("a b.js"), "42").unwrap();
        let server = Server::start(&dir.0).await.unwrap();
        let at = server.origin().trim_start_matches("http://").to_owned();
        let root = server.url().trim_start_matches(server.origin()).to_owned();
        for answer in futures_util::future::join_all((0..20).map(|_| ask(&at, &root, &at))).await {
            let answer = answer.unwrap();
            assert!(answer.starts_with("HTTP/1.1 200") && answer.contains("default-src 'none'"), "{answer}");
            assert!(answer.ends_with("\r\n\r\nfilm"));
        }
        assert!(ask(&at, &format!("{root}a%20b.js?x"), &at).await.unwrap().ends_with("42"));
        // The kit is the app's own until the folder has one.
        let kit = format!("{root}{KIT_PATH}");
        assert!(ask(&at, &kit, &at).await.unwrap().ends_with(super::super::render::KIT));
        std::fs::create_dir(dir.0.join(".kit")).unwrap();
        std::fs::write(dir.0.join(KIT_PATH), "own").unwrap();
        assert!(ask(&at, &kit, &at).await.unwrap().ends_with("\r\n\r\nown"));
        for bad in ["/index.html".to_owned(), format!("{root}%2Findex.html"), format!("{root}no.png")] {
            assert!(ask(&at, &bad, &at).await.unwrap().starts_with("HTTP/1.1 404"), "{bad}");
        }
        assert!(ask(&at, &root, "other").await.unwrap().starts_with("HTTP/1.1 404"));
        server.stop().await;
        assert!(ask(&at, &root, &at).await.is_none());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn refuses_linked_assets() {
        let dir = Scratch::new(&std::env::temp_dir()).unwrap();
        std::fs::write(dir.0.join("a.png"), "data").unwrap();
        std::os::unix::fs::symlink(dir.0.join("a.png"), dir.0.join("b.png")).unwrap();
        assert!(asset(&dir.0, "/test/b.png", "/test/").await.is_none());
    }
}
