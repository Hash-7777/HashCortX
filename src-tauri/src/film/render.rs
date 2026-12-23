//! Ordered, bounded frame capture. Each tab owns one clock and one page.
use super::browser::{Browser, Page};
use super::encode::encode;
use super::presets::Preset;
use super::serve::Server;
use super::watch::Watch;
use futures_util::future::try_join_all;
use image::{DynamicImage, ImageFormat, RgbaImage};
use serde_json::{json, Value};
use std::io::{Cursor, Error, Result};
use std::ops::Range;
use std::path::{Path, PathBuf};
use tokio::sync::mpsc;

pub const KIT: &str = include_str!("kit/film.js");
pub const STARTER: &str = include_str!("kit/starter.html");

#[derive(Clone, Copy)]
struct Layout {
    width: u32,
    height: u32,
    scale: u32,
    shape: &'static str,
}
fn layout((w, h): (u32, u32)) -> Layout {
    let scale = if w.max(h) >= 3840 && w % 2 == 0 && h % 2 == 0 {
        2
    } else {
        1
    };
    Layout {
        width: w / scale,
        height: h / scale,
        scale,
        shape: match w.cmp(&h) {
            std::cmp::Ordering::Less => "vertical",
            std::cmp::Ordering::Equal => "square",
            _ => "landscape",
        },
    }
}

async fn load(page: &mut Page, preset: Preset) -> Result<Value> {
    let l = layout(preset.size());
    page.call(
        "Emulation.setDeviceMetricsOverride",
        json!({"width":l.width,"height":l.height,"deviceScaleFactor":l.scale,"mobile":false}),
    )
    .await?;
    if preset.needs_png() {
        page.call(
            "Emulation.setDefaultBackgroundColorOverride",
            json!({"color":{"r":0,"g":0,"b":0,"a":0}}),
        )
        .await?;
    }
    page.open().await?;
    let setup = json!({"width":l.width,"height":l.height,"fps":preset.fps(),"shape":l.shape});
    page.evaluate(&format!(
        r#"(async () => {{
        const f = window.__film, s = {setup};
        if (!f || typeof f.render !== 'function' || !(f.duration > 0)) throw Error('Missing film or duration.');
        if (s.shape !== 'landscape' && typeof f.layout !== 'function') throw Error('Lay out this format separately.');
        Object.assign(f, {{width:s.width, height:s.height, fps:s.fps}});
        await f.layout?.(s.shape);
        await f.ready();
        await document.fonts.ready;
        await Promise.all([...document.images].map(i => i.decode()));
        return {{duration:f.duration,beats:f.beats||[],marks:f.marks||{{}},cuts:f.cuts||[],transitions:f.transitions||[],statements:f.statements||[]}};
    }})()"#
    ))
    .await
}

pub struct Still {
    pub time: f64,
    pub png: Vec<u8>,
    pub boxes: Value,
    pub state: Value,
}

/// Arbitrarily spaced stills cannot prove a hold, a cut or motion between them.
pub fn review_samples(stills: &[Still], preset: Preset) -> Result<String> {
    let l = layout(preset.size());
    let mut report = super::check::Report::default();
    let mut annotated = 0;
    for still in stills {
        if still.boxes.as_array().is_some_and(|v| !v.is_empty()) {
            annotated += 1;
        }
        let one = super::check::inspect(&json!({}), std::slice::from_ref(still), (l.width, l.height))?;
        for f in one.findings {
            if !report.findings.iter().any(|had| had.rule == f.rule && had.subject == f.subject) {
                report.findings.push(f);   // said once, at the first frame it is seen in
            }
        }
    }
    let summary = report.summary(&Default::default());
    Ok(format!("Sampled frame checks only. Boxes declared on {annotated}/{} frames. Review unmarked text and motion separately.\n{}",
        stills.len(), if summary.is_empty() { "No sampled issues flagged." } else { &summary }))
}

async fn draw(page: &mut Page, t: f64, inspect: bool) -> Result<Value> {
    page.evaluate(&format!(
        r#"(async () => {{
        const f=window.__film, t={t};
        window.Motion?.seek(t,f.seed);
        await f.render(t);
        await Promise.all([...document.images].map(i => i.decode()));
        return {inspect} ? {{boxes:f.boxes?.(t)||[],state:f.state?.(t)||{{}}}} : null;
    }})()"#
    ))
    .await
}

fn duration(meta: &Value) -> Result<f64> {
    meta["duration"]
        .as_f64()
        .filter(|d| *d > 0.0 && d.is_finite())
        .ok_or_else(|| Error::other("Choose a positive film length."))
}

// Keep a whole boundary together, even when a review needs several calls.
fn cut_samples(meta: &Value, fps: u32, page: usize) -> Result<(Vec<f64>, String)> {
    let rate = fps as f64;
    let count = (duration(meta)? * rate).round() as u32;
    if count == 0 {
        return Err(Error::other("The film has no complete output frames."));
    }
    let mut cuts = Vec::new();
    for value in meta["cuts"]
        .as_array()
        .ok_or_else(|| Error::other("Declare cuts as an array of seconds."))?
    {
        let t = value
            .as_f64()
            .filter(|v| *v >= 0.)
            .ok_or_else(|| Error::other("Invalid cut time."))?;
        let f = (t * rate - 1e-8).ceil() as u32;
        if f >= count {
            return Err(Error::other("Cut lies beyond the last output frame."));
        }
        if f > 0 {
            cuts.push(f);
        }
    }
    cuts.sort_unstable();
    cuts.dedup();
    let pages = cuts.len().div_ceil(3).max(1);
    if !(1..=pages).contains(&page) {
        return Err(Error::other(format!("Choose cut_page from 1 to {pages}.")));
    }
    let mut frames = Vec::new();
    if page == 1 {
        frames.push(0);
    }
    if cuts.is_empty() {
        frames.push(count / 2);
    }
    for &f in cuts.iter().skip(3 * (page - 1)).take(3) {
        frames.extend([f - 1, f, (f + 1).min(count - 1)]);
    }
    if page == pages {
        frames.push(count - 1);
    }
    frames.sort_unstable();
    frames.dedup();
    let label = if cuts.is_empty() {
        "No declared cuts. Sampling start, middle and end.".to_owned()
    } else {
        format!("Declared cuts, page {page} of {pages}.")
    };
    let report = format!("{label} Frames at {fps} fps: {frames:?}.");
    Ok((frames.into_iter().map(|f| f as f64 / rate).collect(), report))
}

/// Only the pictures, for the live tests.
#[cfg(test)]
pub async fn stills(folder: &Path, preset: Preset, times: &[f64]) -> Result<Vec<Still>> {
    Ok(review(folder, preset, times, None).await?.stills)
}

/// A look at a film: its frames, where they were taken, and how long the film is and one frame takes.
pub struct Look {
    pub stills: Vec<Still>,
    pub report: String,
    pub seconds: f64,
    pub frame_ms: f64,
}

pub async fn review(folder: &Path, preset: Preset, times: &[f64], page: Option<usize>) -> Result<Look> {
    let server = Server::start(folder).await?;
    let mut browser = Browser::start(&server).await?;
    let result = async {
        let meta = load(&mut browser, preset).await?;
        let end = duration(&meta)?;
        let (samples, report) = match page {
            Some(n) if times.is_empty() => cut_samples(&meta, preset.fps(), n)?,
            Some(_) => return Err(Error::other("Choose cut_page or times.")),
            None if times.is_empty() => (super::check::times(&meta, preset.fps()), String::new()),
            None => (times.to_vec(), String::new()),
        };
        let mut out = Vec::new();
        let began = std::time::Instant::now();
        for t in samples {
            if !(0.0..end).contains(&t) {
                return Err(Error::other("A still falls outside the film."));
            }
            let info = draw(&mut browser, t, true).await?;
            out.push(Still {
                time: t,
                png: browser.screenshot(true).await?,
                boxes: info["boxes"].clone(),
                state: info["state"].clone(),
            });
        }
        let frame_ms = began.elapsed().as_secs_f64() * 1000. / out.len().max(1) as f64;
        Ok(Look { stills: out, report, seconds: end, frame_ms })
    }
    .await;
    browser.stop().await;
    server.stop().await;
    result
}

fn linear(x: u8) -> f32 {
    let c = x as f32 / 255.;
    if c <= 0.04045 {
        c / 12.92
    } else {
        ((c + 0.055) / 1.055).powf(2.4)
    }
}
pub(super) fn srgb(c: f32) -> u8 {
    let v = if c <= 0.0031308 {
        c * 12.92
    } else {
        1.055 * c.powf(1. / 2.4) - 0.055
    };
    (v * 255.).round() as u8
}

fn blend(images: Vec<Vec<u8>>, png: bool) -> Result<Vec<u8>> {
    let mut sums: Vec<[f32; 4]> = Vec::new();
    let mut size = (0, 0);
    let count = images.len() as f32;
    let lut: [f32; 256] = std::array::from_fn(|i| linear(i as u8));
    for bytes in images {
        let img = image::load_from_memory(&bytes).map_err(Error::other)?.to_rgba8();
        if sums.is_empty() {
            size = img.dimensions();
            sums.resize(img.pixels().len(), [0.; 4]);
        }
        if size != img.dimensions() {
            return Err(Error::other("Frame size changed during motion blur."));
        }
        for (sum, pixel) in sums.iter_mut().zip(img.pixels()) {
            let a = pixel[3] as f32 / 255.;
            for i in 0..3 {
                sum[i] += lut[pixel[i] as usize] * a;
            }
            sum[3] += a;
        }
    }
    let mut output = RgbaImage::new(size.0, size.1);
    for (pixel, sum) in output.pixels_mut().zip(sums) {
        if sum[3] > 0. {
            for i in 0..3 {
                pixel[i] = srgb(sum[i] / sum[3]);
            }
            pixel[3] = (255. * sum[3] / count).round() as u8;
        }
    }
    let mut buf = Cursor::new(Vec::new());
    if png {
        output.write_to(&mut buf, ImageFormat::Png).map_err(Error::other)?;
    } else {
        let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, 95);
        encoder
            .encode_image(&DynamicImage::ImageRgba8(output).to_rgb8())
            .map_err(Error::other)?;
    }
    Ok(buf.into_inner())
}

fn shutter(frame: u32, fps: u32, samples: u32, cuts: &[f64]) -> Vec<f64> {
    let t = f64::from(frame) / f64::from(fps);
    let start = cuts.iter().copied().filter(|v| *v <= t).fold(0., f64::max);
    let end = cuts.iter().copied().filter(|v| *v > t).fold(f64::INFINITY, f64::min);
    (0..samples)
        .map(|n| {
            let dt = ((n as f64 + 0.5) / samples as f64 - 0.5) * 0.5 / fps as f64;
            (t + dt).clamp(start, (end - 1e-9).max(t))
        })
        .collect()
}

async fn capture(page: &mut Page, preset: Preset, index: u32, samples: u32, cuts: &[f64]) -> Result<Vec<u8>> {
    let mut pictures = Vec::new();
    for t in shutter(index, preset.fps(), samples, cuts) {
        draw(page, t, false).await?;
        pictures.push(page.screenshot(samples > 1 || preset.needs_png()).await?);
    }
    if samples == 1 {
        return Ok(pictures.pop().unwrap());
    }
    tokio::task::spawn_blocking(move || blend(pictures, preset.needs_png()))
        .await
        .map_err(Error::other)?
}

pub struct Export<'a> {
    pub preset: Preset,
    pub folder: &'a Path,
    pub delivery: &'a Path,
    pub name: &'a str,
    pub audio: Option<&'a Path>,
    /// Absolute frame indices, with an exclusive end.
    pub range: Option<Range<u32>>,
    pub samples: u32,
}

impl Export<'_> {
    /// The film's file, and what its frames show that the person should be told (watch.rs).
    pub async fn run(&self, progress: impl FnMut(u32, u32)) -> Result<(PathBuf, Vec<String>)> {
        let server = Server::start(self.folder).await?;
        let mut browser = Browser::start(&server).await?;
        let result = self.stream(&mut browser, progress).await;
        browser.stop().await;
        server.stop().await;
        result
    }

    async fn stream(&self, browser: &mut Browser, mut progress: impl FnMut(u32, u32)) -> Result<(PathBuf, Vec<String>)> {
        let p = self.preset;
        let meta = load(browser, p).await?;
        let seconds = duration(&meta)?;
        let total = (seconds * p.fps() as f64).round() as u32;
        let range = self.range.clone().unwrap_or(0..total);
        if range.is_empty() || range.end > total || !(1..=8).contains(&self.samples) {
            return Err(Error::other("Choose frames inside the film and one to eight samples."));
        }
        let mut cuts: Vec<_> = meta["cuts"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_f64)
            .collect();
        cuts.push(seconds);
        let count = range.end - range.start;
        let workers = (std::thread::available_parallelism().map_or(1, usize::from) / 2)
            .clamp(1, 4)
            // Avoid spinning up extra tabs for short range edits.
            .min((count as usize).div_ceil(8));
        let mut tabs = Vec::new();
        for _ in 1..workers {
            let mut tab = browser.tab().await?;
            load(&mut tab, p).await?;
            tabs.push(tab);
        }
        let (tx, rx) = mpsc::channel(workers);
        let interval = range.clone();
        let mut watch = Watch::new(p.fps(), &range);
        let produce = async move {
            let mut frame = range.start;
            let mut indices = range;
            loop {
                let group = std::iter::once(&mut **browser)
                    .chain(tabs.iter_mut())
                    .zip(&mut indices)
                    .map(|(page, index)| capture(page, p, index, self.samples, &cuts));
                let batch = try_join_all(group).await?;
                if batch.is_empty() {
                    break;
                }
                for bytes in batch {
                    if watch.wants(frame) {
                        let copy = bytes.clone();
                        watch.add(frame, tokio::task::spawn_blocking(move || super::watch::small(&copy)).await.map_err(Error::other)?);
                    }
                    frame += 1;
                    if tx.send(bytes).await.is_err() {
                        return Ok(watch);
                    }
                }
            }
            Ok::<_, Error>(watch)
        };
        let consume = encode(p, self.delivery, self.name, self.audio, interval, rx, |n| {
            progress(n, count)
        });
        let (watch, file) = tokio::try_join!(produce, consume)?;
        Ok((file, watch.told()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn review_keeps_neighbouring_frames_together() {
        let meta = json!({"duration":2,"cuts":[1.95,0.5,0.701,1.,0.5]});
        let frames = |page| {
            cut_samples(&meta, 30, page)
                .unwrap()
                .0
                .iter()
                .map(|t| (t * 30.).round() as u32)
                .collect::<Vec<_>>()
        };
        assert_eq!(frames(1), [0, 14, 15, 16, 21, 22, 23, 29, 30, 31]);
        assert_eq!(frames(2), [58, 59]);
        assert!(cut_samples(&meta, 30, 3).is_err());
        assert!(cut_samples(&json!({"duration":1,"cuts":[1]}), 30, 1).is_err());
    }

    #[test]
    fn a_finding_in_two_frames_is_said_once_at_the_first() {
        let mut png = Cursor::new(Vec::new());
        RgbaImage::from_fn(1920, 1080, |x, _| image::Rgba([(x / 8) as u8, 40, 90, 255])).write_to(&mut png, ImageFormat::Png).unwrap();
        let state = json!({"effects":["glow"]});
        let still = |time| Still { time, png: png.get_ref().clone(), boxes: json!([]), state: state.clone() };
        let preset = Preset::new("landscape-1080", (1920, 1080), 30).unwrap();
        let review = review_samples(&[still(0.5), still(1.5)], preset).unwrap();
        assert_eq!(review.matches("banned glow").count(), 1, "{review}");
        assert!(review.contains("0.500s"));
    }

    #[test]
    fn supersampling_preserves_layout() {
        for (size, expected) in [
            ((3840, 2160), (1920, 1080, 2, "landscape")),
            ((2160, 3840), (1080, 1920, 2, "vertical")),
            ((1080, 1350), (1080, 1350, 1, "vertical")),
            ((1080, 1080), (1080, 1080, 1, "square")),
        ] {
            let l = layout(size);
            assert_eq!((l.width, l.height, l.scale, l.shape), expected);
        }
    }

    #[test]
    fn shutter_does_not_cross_a_cut() {
        assert!(shutter(60, 60, 8, &[1.]).iter().all(|t| *t >= 1.));
        assert!(shutter(0, 60, 4, &[]).iter().all(|t| *t >= 0.));
        assert_eq!(shutter(100, 50, 1, &[]), [2.]);
    }

    #[test]
    fn blend_uses_linear_light_and_alpha() {
        let sample = |pixel| {
            let mut buf = Cursor::new(Vec::new());
            RgbaImage::from_pixel(1, 1, image::Rgba(pixel))
                .write_to(&mut buf, ImageFormat::Png)
                .unwrap();
            buf.into_inner()
        };
        let white = sample([255; 4]);
        let black = sample([0, 0, 0, 255]);
        let check = |pictures| {
            image::load_from_memory(&blend(pictures, true).unwrap())
                .unwrap()
                .to_rgba8()
                .get_pixel(0, 0)
                .0
        };
        assert_eq!(check(vec![white.clone(), black]), [188, 188, 188, 255]);
        assert_eq!(check(vec![white, sample([0; 4])]), [255, 255, 255, 128]);
    }

    #[test]
    fn the_page_and_the_kit_keep_no_clock_of_their_own() {
        for banned in ["setTimeout(", "setInterval(", "requestAnimationFrame("] {
            assert!(!KIT.contains(banned) && !STARTER.contains(banned));
        }
    }
}
