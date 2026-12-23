// ==============================================================
// Films: motion graphics HashGentic writes as a page and this makes into a movie
//
// A film is one folder of the open project: index.html, which draws any
// instant it is asked for, and the pictures, fonts and sounds it uses. The
// model writes it as it writes any other file. The page draws with a small
// kit the app supplies (kit/film.js). Here that page is opened in a
// browser already on the computer and drawn frame by frame:
//
//   film_stills   a few chosen frames, for the model to look at, with checks
//   film_export   every frame in order, joined into a movie, a GIF or pictures
//   film_score    music and sound effects from written notes
//   film_guide    one chapter on how a good film is made; "start" gives the
//                 page a new film begins from
//
// The browser is started for the film alone and ended with it: hidden, on an
// empty profile that is deleted after, never the person's own. It is given one
// address, served from this computer under a random name (serve.rs), and every
// other address leads nowhere (browser.rs). A movie is joined by FFmpeg when
// it is installed; a GIF or a folder of pictures needs nothing more.
//
// Every place is held to the open project as any file the agent touches is,
// and a film is always a new file: nothing is written over.
// ==============================================================

mod audio;
mod browser;
mod check;
mod compose;
mod direction;
mod encode;
mod guide;
#[cfg(test)]
mod live;
mod presets;
mod render;
mod serve;
mod watch;

use std::io::Cursor;
use std::path::PathBuf;
use std::time::Duration;

use base64::Engine;
use serde::Serialize;
use serde_json::Value;
use tauri::ipc::Channel;

use crate::commands::fs::guard_agent_path;
use crate::commands::shell::StopFlag;
use presets::Preset;

/// The longest side of a picture shown to a model.
const SHOWN_SIDE: u32 = 1280;
/// A picture over this many bytes is sent as a photograph instead.
const SHOWN_BYTES: usize = 1_000_000;
/// The most instants one look at a film may ask for.
const MOST_TIMES: usize = 12;

/// FFmpeg, looked for as a command would be, or where Windows' own installer puts it.
fn ffmpeg() -> Option<PathBuf> {
    crate::commands::host::program("ffmpeg").or_else(|| {
        let links = PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join(r"Microsoft\WinGet\Links\ffmpeg.exe");
        links.is_file().then_some(links)
    })
}

#[derive(Serialize)]
pub struct FilmPicture {
    time: f64,
    base64: String,
}

#[derive(Serialize)]
pub struct FilmLook {
    pictures: Vec<FilmPicture>,
    review: String,
    /// The colours of these frames (watch.rs palette), the film's length, and the time one frame took.
    palette: Vec<f32>,
    seconds: f64,
    frame_ms: f64,
}

#[derive(Serialize)]
pub struct FilmMade {
    path: String,
    frames: u32,
    width: u32,
    height: u32,
    fps: u32,
    seconds: f64,
    /// An empty opening, a black stretch or a still one, seen in the finished frames.
    watched: Vec<String>,
}

#[derive(Serialize)]
pub struct FilmMix {
    path: String,
    loudness: f64,
    peak: f64,
}

/// How far an export is.
#[derive(Clone, Serialize)]
pub struct FilmProgress {
    done: u32,
    total: u32,
}

/// A place the agent may use: inside the open project, and no protected one.
fn allowed(place: &str) -> Result<PathBuf, String> {
    guard_agent_path(place)?;
    Ok(PathBuf::from(place))
}

/// The film's folder, inside the project, with its page in it.
fn film_folder(folder: &str) -> Result<PathBuf, String> {
    let path = allowed(folder)?;
    if path.join("index.html").is_file() {
        return Ok(path);
    }
    Err(format!("{folder} has no index.html, so there is no film there yet. Write the page first, from film_guide chapter start."))
}

fn preset(format: Option<String>, fps: Option<u32>) -> Result<Preset, String> {
    let format = format.unwrap_or_else(|| "landscape-1080".into());
    let fps = fps.unwrap_or(30);
    if !matches!(fps, 24 | 30 | 60) {
        return Err("Choose 24, 30 or 60 frames per second.".into());
    }
    Preset::new(&format, (1920, 1080), fps).map_err(|e| format!("{e} The formats are: {}.", presets::NAMES.join(", ")))
}

/// `work`, or a refusal as soon as the run it belongs to is stopped.
async fn unless_stopped<T>(cancel_key: Option<String>, work: impl std::future::Future<Output = std::io::Result<T>>) -> Result<T, String> {
    let stop = StopFlag::register(cancel_key);
    let stopped = async {
        while !stop.is_set() {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    };
    tokio::select! {
        done = work => done.map_err(|e| e.to_string()),
        _ = stopped => Err("Stopped, so the film was not finished.".into()),
    }
}

/// A drawn frame, no larger than a model looks at, as base64.
fn shown(png: &[u8]) -> Result<String, String> {
    let picture = image::load_from_memory(png).map_err(|e| e.to_string())?;
    let picture = if picture.width().max(picture.height()) > SHOWN_SIDE {
        picture.resize(SHOWN_SIDE, SHOWN_SIDE, image::imageops::FilterType::Triangle)
    } else {
        picture
    };
    let mut out = Cursor::new(Vec::new());
    picture.write_to(&mut out, image::ImageFormat::Png).map_err(|e| e.to_string())?;
    if out.get_ref().len() > SHOWN_BYTES {
        out = Cursor::new(Vec::new());
        picture.to_rgb8().write_to(&mut out, image::ImageFormat::Jpeg).map_err(|e| e.to_string())?;
    }
    Ok(base64::engine::general_purpose::STANDARD.encode(out.into_inner()))
}

/// One chapter of the guide. `start` also gives the page a new film begins
/// from and, for a `brief`, a direction to take: another `take` of the same
/// brief is given another one.
#[tauri::command]
pub async fn film_guide(chapter: String, brief: Option<String>, take: Option<u32>) -> Result<String, String> {
    let mut text = guide::read(&chapter)?.to_owned();
    if chapter == "start" {
        text.push_str("\nindex.html to begin from:\n");
        text.push_str(render::STARTER);
        if let Some(brief) = brief.as_deref().map(str::trim).filter(|b| !b.is_empty()) {
            let direction = direction::choose(brief, take.unwrap_or(1).max(1), &[], None, &[]);
            text.push_str(&format!("\nA direction suggested for this brief, to adapt to the material: {direction}\n"));
        }
    }
    Ok(text)
}

/// Draw a film at `times`, or around its cuts (`cut_page`, three cuts a page),
/// and check what was drawn. `expected` is the state each time should be in.
#[tauri::command]
pub async fn film_stills(
    folder: String,
    format: Option<String>,
    fps: Option<u32>,
    times: Option<Vec<f64>>,
    cut_page: Option<usize>,
    expected: Option<Value>,
    cancel_key: Option<String>,
) -> Result<FilmLook, String> {
    let path = film_folder(&folder)?;
    let preset = preset(format, fps)?;
    let times = times.unwrap_or_default();
    if times.len() > MOST_TIMES {
        return Err(format!("Choose at most {MOST_TIMES} times for one look."));
    }
    let page = match (times.is_empty(), cut_page) {
        (true, page) => Some(page.unwrap_or(1).max(1)),
        (false, None) => None,
        (false, Some(_)) => return Err("Choose times or cut_page, not both.".into()),
    };
    if let Some(value) = &expected {
        if page.is_some() {
            return Err("Give times for the expected states to be checked at.".into());
        }
        check::validate_expected(value, times.len())?;
    }
    let render::Look { stills, report, seconds, frame_ms } = unless_stopped(cancel_key, render::review(&path, preset, &times, page)).await?;
    crate::commands::off_main(move || {
        let mut review = render::review_samples(&stills, preset).map_err(|e| e.to_string())?;
        if let Some(value) = &expected {
            review.push_str(&check::compare_states(&stills, value, preset.fps())?);
        }
        let pictures = stills.iter().map(|s| shown(&s.png).map(|base64| FilmPicture { time: s.time, base64 })).collect::<Result<_, _>>()?;
        let small: Vec<_> = stills.iter().filter_map(|s| watch::small(&s.png)).collect();
        Ok(FilmLook { pictures, review: format!("{report} {review}").trim().to_string(), palette: if small.is_empty() { Vec::new() } else { watch::palette(&small) }, seconds, frame_ms })
    })
    .await
}

/// Draw every frame of a film, or the frames from the first of `frames` up to
/// the second, and write it beside the film as a new file.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn film_export(
    folder: String,
    name: String,
    format: Option<String>,
    fps: Option<u32>,
    audio: Option<String>,
    frames: Option<(u32, u32)>,
    motion_blur: Option<bool>,
    cancel_key: Option<String>,
    on_progress: Channel<FilmProgress>,
) -> Result<FilmMade, String> {
    let path = film_folder(&folder)?;
    let preset = preset(format, fps)?;
    let audio = audio.map(|a| allowed(&a)).transpose()?;
    if audio.as_ref().is_some_and(|a| !a.is_file() || !a.extension().is_some_and(|e| e.eq_ignore_ascii_case("wav"))) {
        return Err("The sound must be a WAV file in the project.".into());
    }
    let mut made = 0;
    let export = render::Export {
        preset,
        folder: &path,
        delivery: &path,
        name: &name,
        audio: audio.as_deref(),
        range: frames.map(|(first, end)| first..end),
        samples: if motion_blur == Some(true) { 4 } else { 1 },
    };
    let (file, watched) = unless_stopped(
        cancel_key,
        export.run(|done, total| {
            made = done;
            let _ = on_progress.send(FilmProgress { done, total });
        }),
    )
    .await?;
    let (width, height) = preset.size();
    let fps = preset.fps();
    Ok(FilmMade { path: file.to_string_lossy().into_owned(), frames: made, width, height, fps, seconds: f64::from(made) / f64::from(fps), watched })
}

/// Write the music and effects `score` describes into `folder`, a new one.
#[tauri::command]
pub async fn film_score(folder: String, score: Value) -> Result<FilmMix, String> {
    let path = allowed(&folder)?;
    crate::commands::off_main(move || {
        let levels = compose::write(&path, &score).map_err(|e| e.to_string())?;
        Ok(FilmMix { path: path.join("mix.wav").to_string_lossy().into_owned(), loudness: levels.lufs, peak: levels.peak })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_picture_is_made_small_enough_to_look_at() {
        let wide = image::RgbImage::from_fn(3840, 2160, |x, y| image::Rgb([x as u8, y as u8, (x ^ y) as u8]));
        let mut png = Cursor::new(Vec::new());
        wide.write_to(&mut png, image::ImageFormat::Png).unwrap();
        let bytes = base64::engine::general_purpose::STANDARD.decode(shown(png.get_ref()).unwrap()).unwrap();
        let small = image::load_from_memory(&bytes).unwrap();
        assert_eq!((small.width(), small.height()), (1280, 720));
        assert!(shown(b"not a picture").is_err());
    }

    #[tokio::test]
    async fn the_first_chapter_gives_the_page_and_a_direction_for_the_brief() {
        let ask = |brief: Option<&str>, take| film_guide("start".into(), brief.map(str::to_owned), take);
        let plain = ask(None, None).await.unwrap();
        assert!(plain.contains("window.__film") && !plain.contains("A direction suggested"));
        let first = ask(Some("A launch film for a small bakery"), None).await.unwrap();
        assert!(first.contains("A direction suggested"));
        assert_eq!(first, ask(Some("A launch film for a small bakery"), Some(1)).await.unwrap());
        assert_ne!(first, ask(Some("A launch film for a small bakery"), Some(2)).await.unwrap());
        assert!(!film_guide("music".into(), Some("A film".into()), None).await.unwrap().contains("window.__film"));
        assert!(film_guide("nothing".into(), None, None).await.unwrap_err().contains("start"));
    }

    #[test]
    fn a_format_or_rate_that_is_not_one_is_refused_with_the_ones_there_are() {
        assert!(preset(Some("reel".into()), Some(30)).is_ok());
        assert!(preset(None, Some(25)).is_err());
        assert!(preset(Some("wide".into()), None).unwrap_err().contains("landscape-1080"));
    }

    #[tokio::test]
    async fn work_that_is_stopped_ends_at_once() {
        let key = format!("film-{}", std::process::id());
        crate::commands::shell::shell_cancel(key.clone());
        let long = async {
            tokio::time::sleep(Duration::from_secs(30)).await;
            Ok(())
        };
        let ended = tokio::time::timeout(Duration::from_secs(2), unless_stopped(Some(key), long)).await.unwrap();
        assert!(ended.unwrap_err().contains("Stopped"));
        assert_eq!(unless_stopped(None, async { Ok(5) }).await, Ok(5));
    }
}
