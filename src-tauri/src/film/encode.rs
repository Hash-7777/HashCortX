//! Send a bounded stream of complete pictures to ffmpeg. Only publish a finished take.
use super::presets::{Codec, Preset};
use std::fs;
use std::io::{Error, ErrorKind, Result};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::mpsc::Receiver;

const PHONE_LIMIT: u64 = 29_000_000;

impl Preset {
    // Read only the header. A different layout must be drawn again at the right shape.
    fn check_frame(self, bytes: &[u8]) -> Result<()> {
        let format = if self.needs_png() {
            image::ImageFormat::Png
        } else {
            image::ImageFormat::Jpeg
        };
        let reader = image::ImageReader::with_format(std::io::Cursor::new(bytes), format);
        let (w, h) = reader
            .into_dimensions()
            .map_err(|_| Error::other("Could not read the film frame."))?;
        let actual = u64::from(w) * u64::from(self.height);
        let expected = u64::from(h) * u64::from(self.width);
        // Allow a single pixel of rounding when fitting a frame to the output.
        if w == 0 || h == 0 || actual.abs_diff(expected) > u64::from(w.max(h)) {
            return Err(Error::other(format!(
                "Lay out the film at {} by {} before encoding. The frame is {w} by {h}.",
                self.width, self.height
            )));
        }
        Ok(())
    }

    fn output(self) -> &'static str {
        match self.codec {
            Codec::ProRes(_) => "film.mov",
            Codec::Vp9 => "film.webm",
            Codec::Gif => "film.gif",
            Codec::Png => "%06d.png",
            _ => "film.mp4",
        }
    }

    fn command(self, program: &Path, frames: u32, audio: Option<&Path>, start: u32) -> Result<Command> {
        use Codec::*;
        if frames == 0 {
            return Err(Error::new(ErrorKind::InvalidInput, "The film has no frames."));
        }
        let mut cmd = Command::new(program);
        #[cfg(windows)]
        cmd.creation_flags(crate::commands::shell::CREATE_NO_WINDOW);
        let input = if self.needs_png() { "png" } else { "mjpeg" };
        cmd.args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-nostdin",
            "-n",
            "-progress",
            "pipe:1",
            "-f",
            "image2pipe",
            "-framerate",
            &self.fps.to_string(),
            "-c:v",
            input,
            "-i",
            "pipe:0",
        ]);
        let audio = audio.filter(|_| self.codec != Gif);
        if let Some(wav) = audio {
            if start > 0 {
                cmd.args(["-ss", &format!("{:.9}", start as f64 / self.fps as f64)]);
            }
            cmd.args(["-protocol_whitelist", "file", "-f", "wav", "-i"])
                .arg(std::env::current_dir()?.join(wav));
        }
        cmd.args(["-map", "0:v:0"]);
        let size = format!("{}:{}", self.width, self.height);
        if !matches!(self.codec, Gif | Png) {
            cmd.args([
                "-vf",
                &format!("scale={size}:flags=lanczos:out_color_matrix=bt709:out_range=tv,setsar=1"),
                "-colorspace",
                "bt709",
                "-color_primaries",
                "bt709",
                "-color_trc",
                "bt709",
                "-color_range",
                "tv",
            ]);
        }
        match self.codec {
            Avc(..) | Phone => {
                cmd.args([
                    "-c:v",
                    "libx264",
                    "-profile:v",
                    "high",
                    "-pix_fmt",
                    "yuv420p",
                    "-g",
                    &(self.fps / 2).max(1).to_string(),
                ]);
                if let Avc(mbps, _) = self.codec {
                    cmd.args(["-b:v", &format!("{mbps}M")]);
                } else {
                    // Leave space for the container and rate variation. Never cut the film short.
                    let total = PHONE_LIMIT * 7 * u64::from(self.fps) / u64::from(frames);
                    let rate = total
                        .saturating_sub(if audio.is_some() { 128_000 } else { 0 })
                        .min(3_500_000);
                    if rate < 64_000 {
                        return Err(Error::other("This film is too long for a 29 MB phone preview."));
                    }
                    let rate = rate.to_string();
                    cmd.args([
                        "-preset", "veryfast", "-b:v", &rate, "-maxrate", &rate, "-bufsize", &rate,
                    ]);
                }
            }
            Hevc => {
                cmd.args([
                    "-c:v",
                    "libx265",
                    "-pix_fmt",
                    "yuv420p10le",
                    "-tag:v",
                    "hvc1",
                    "-x265-params",
                    "log-level=error",
                ]);
            }
            ProRes(alpha) => {
                let (profile, pixels) = if alpha {
                    ("4444", "yuva444p10le")
                } else {
                    ("hq", "yuv422p10le")
                };
                cmd.args(["-c:v", "prores_ks", "-profile:v", profile, "-pix_fmt", pixels]);
                if alpha {
                    cmd.args(["-alpha_bits", "16"]);
                }
            }
            Vp9 => {
                cmd.args([
                    "-c:v",
                    "libvpx-vp9",
                    "-pix_fmt",
                    "yuva420p",
                    "-auto-alt-ref",
                    "0",
                    "-row-mt",
                    "1",
                    "-crf",
                    "28",
                    "-b:v",
                    "0",
                ]);
            }
            Gif => {
                // A palette per frame avoids buffering an entire film for a global palette.
                cmd.args(["-vf",&format!("scale={size}:flags=lanczos,split[a][b];[a]palettegen=stats_mode=single[p];[b][p]paletteuse=new=1"),"-c:v","gif"]);
            }
            Png => {
                cmd.args(["-c:v", "png", "-pix_fmt", "rgba", self.output()]);
            }
        }
        if audio.is_some() {
            let duration = f64::from(frames) / f64::from(self.fps);
            cmd.args([
                "-map",
                "1:a:0",
                "-ar",
                "48000",
                "-ac",
                "2",
                "-af",
                &format!("apad,atrim=duration={duration:.9}"),
            ]);
            match self.codec {
                Png | ProRes(_) => {
                    cmd.args(["-c:a", "pcm_s24le"]);
                }
                Vp9 => {
                    cmd.args(["-c:a", "libopus", "-b:a", "192k"]);
                }
                _ => {
                    let kbps = match self.codec {
                        Avc(_, rate) => rate,
                        Phone => 128,
                        _ => 320,
                    };
                    cmd.args(["-c:a", "aac", "-b:a", &format!("{kbps}k")]);
                }
            }
        }
        if matches!(self.codec, Avc(..) | Phone | Hevc) {
            // A stream without an edit list must not start with reordered pictures.
            cmd.args(["-bf", "0", "-movflags", "+faststart", "-use_editlist", "0"]);
        }
        if self.codec != Png {
            cmd.arg(self.output());
        } else if audio.is_some() {
            cmd.arg("sound.wav");
        }
        Ok(cmd)
    }
}

pub(super) struct Scratch(pub(super) PathBuf);

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

impl Scratch {
    pub(super) fn new(folder: &Path) -> Result<Self> {
        let dir = folder.join(format!(".film-{}", super::serve::token()?));
        fs::create_dir(&dir)?;
        Ok(Self(dir))
    }

    fn deliver(&self, preset: Preset, folder: &Path, name: &str) -> Result<PathBuf> {
        let file = self.0.join(preset.output());
        if preset.codec == Codec::Phone && file.metadata()?.len() > PHONE_LIMIT {
            return Err(Error::other(
                "The phone preview exceeds 29 MB. Reduce the length or frame rate.",
            ));
        }
        for version in 1u64.. {
            let mut dest = folder.join(format!("{name}-V{version}"));
            // Both operations fail if another render has already taken this version.
            let result = if preset.codec == Codec::Png {
                fs::create_dir(&dest)
            } else {
                dest = folder.join(format!(
                    "{name}-V{version}.{}",
                    preset.output().rsplit_once('.').unwrap().1
                ));
                fs::hard_link(&file, &dest)
            };
            match result {
                Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
                other => other?,
            }
            if preset.codec == Codec::Png {
                for entry in fs::read_dir(&self.0)? {
                    let entry = entry?;
                    fs::rename(entry.path(), dest.join(entry.file_name()))?;
                }
            }
            return Ok(dest);
        }
        unreachable!()
    }
}

// Silent image exports also work on machines without a video encoder.
// Decode one frame at a time and carry GIF rounding across frame boundaries.
async fn images(
    preset: Preset,
    scratch: &Scratch,
    frames: u32,
    mut pictures: Receiver<Vec<u8>>,
    mut progress: impl FnMut(u32),
) -> Result<()> {
    use image::codecs::gif::{GifEncoder, Repeat};
    use image::{Delay, Frame, ImageFormat};
    if frames == 0 {
        return Err(Error::other("The film has no frames."));
    }
    let mut gif = if preset.codec == Codec::Gif {
        let mut encoder = GifEncoder::new_with_speed(fs::File::create_new(scratch.0.join(preset.output()))?, 10);
        encoder.set_repeat(Repeat::Infinite).map_err(Error::other)?;
        Some(encoder)
    } else {
        None
    };
    for i in 0..frames {
        let bytes = pictures
            .recv()
            .await
            .ok_or_else(|| Error::other("The film stopped before the last frame."))?;
        preset.check_frame(&bytes)?;
        let path = scratch.0.join(format!("{:06}.png", i + 1));
        gif = tokio::task::spawn_blocking(move || -> Result<_> {
            let image = image::load_from_memory_with_format(&bytes, ImageFormat::Png).map_err(Error::other)?;
            let resized = (image.width(), image.height()) != preset.size();
            let image = if resized {
                image.resize_exact(preset.width, preset.height, image::imageops::FilterType::Lanczos3)
            } else {
                image
            };
            if let Some(ref mut encoder) = gif {
                let tick = |n: u32| (100 * u64::from(n) + u64::from(preset.fps / 2)) / u64::from(preset.fps);
                let ms = 10 * (tick(i + 1) - tick(i)) as u32;
                let frame = Frame::from_parts(image.into_rgba8(), 0, 0, Delay::from_numer_denom_ms(ms, 1));
                encoder.encode_frame(frame).map_err(Error::other)?;
            } else if resized {
                image.save_with_format(path, ImageFormat::Png).map_err(Error::other)?;
            } else {
                fs::write(path, bytes)?;
            }
            Ok(gif)
        })
        .await
        .map_err(Error::other)??;
        progress(i + 1);
    }
    Ok(())
}

/// The caller supplies exactly one encoded picture per frame at the resolved rate.
/// Drop this future to cancel. No reader or writer task outlives it.
pub async fn encode(
    preset: Preset,
    folder: &Path,
    name: &str,
    audio: Option<&Path>,
    range: std::ops::Range<u32>,
    mut pictures: Receiver<Vec<u8>>,
    mut progress: impl FnMut(u32),
) -> Result<PathBuf> {
    if name.trim().is_empty() || name.contains(['/', '\\', ':']) {
        return Err(Error::new(
            ErrorKind::InvalidInput,
            "Choose a film name without a path.",
        ));
    }
    let frames = range.end.saturating_sub(range.start);
    let scratch = Scratch::new(folder)?;
    let Some(program) = super::ffmpeg() else {
        if audio.is_none() && matches!(preset.codec, Codec::Gif | Codec::Png) {
            images(preset, &scratch, frames, pictures, progress).await?;
            return scratch.deliver(preset, folder, name);
        }
        return Err(Error::new(
            ErrorKind::NotFound,
            "A movie needs FFmpeg, and it was not found on this computer. Tell the person so: they can install it, or have a silent GIF or a folder of PNG pictures without it.",
        ));
    };
    let mut child = preset
        .command(&std::env::current_dir()?.join(program), frames, audio, range.start)?
        .current_dir(&scratch.0)
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let mut input = child.stdin.take().unwrap();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    let mut errors = child.stderr.take().unwrap();
    let write = async move {
        for _ in 0..frames {
            let bytes = pictures
                .recv()
                .await
                .ok_or_else(|| Error::other("The film stopped before the last frame."))?;
            preset.check_frame(&bytes)?;
            input.write_all(&bytes).await?;
        }
        Ok::<_, Error>(())
    };
    let report = async {
        let mut done = 0;
        while let Some(line) = lines.next_line().await? {
            if let Some(n) = line.strip_prefix("frame=").and_then(|v| v.trim().parse::<u32>().ok()) {
                done = n;
                progress(n);
            }
        }
        Ok::<_, Error>(done)
    };
    let diagnostics = async {
        let mut message = Vec::new();
        (&mut errors).take(8192).read_to_end(&mut message).await?;
        tokio::io::copy(&mut errors, &mut tokio::io::sink()).await?;
        Ok::<_, Error>(message)
    };
    let wait = async {
        let status = child.wait().await?;
        if !status.success() {
            return Err(Error::other(format!("ffmpeg stopped with {status}.")));
        }
        Ok(())
    };
    let (sent, finished) = tokio::join!(async { tokio::try_join!(write, wait) }, async {
        tokio::try_join!(report, diagnostics)
    });
    let (done, message) = finished?;
    if let Err(e) = sent {
        return Err(Error::other(format!(
            "{e} {}",
            String::from_utf8_lossy(&message).trim()
        )));
    }
    if done != frames {
        return Err(Error::other(format!("ffmpeg wrote {done} of {frames} frames.")));
    }
    scratch.deliver(preset, folder, name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::film::presets::NAMES;

    #[tokio::test]
    async fn silent_images_need_no_external_encoder() {
        use image::AnimationDecoder;
        for format in ["png", "gif"] {
            let dir = Scratch::new(&std::env::temp_dir()).unwrap();
            let preset = Preset::new(format, (16, 8), 30).unwrap();
            let (tx, rx) = tokio::sync::mpsc::channel(3);
            for n in 0..3 {
                let mut data = std::io::Cursor::new(Vec::new());
                image::RgbaImage::from_pixel(8, 4, image::Rgba([n * 80, 0, 0, 255]))
                    .write_to(&mut data, image::ImageFormat::Png)
                    .unwrap();
                tx.send(data.into_inner()).await.unwrap();
            }
            drop(tx);
            let mut done = 0;
            images(preset, &dir, 3, rx, |n| done = n).await.unwrap();
            assert_eq!(done, 3);
            if format == "png" {
                assert_eq!(
                    image::image_dimensions(dir.0.join("000003.png")).unwrap(),
                    preset.size()
                );
            } else {
                let file = fs::File::open(dir.0.join("film.gif")).unwrap();
                let frames = image::codecs::gif::GifDecoder::new(std::io::BufReader::new(file))
                    .unwrap()
                    .into_frames()
                    .collect_frames()
                    .unwrap();
                assert_eq!(frames.len(), 3);
                assert_eq!(frames[0].buffer().dimensions(), preset.size());
                assert_eq!(frames.iter().map(|f| f.delay().numer_denom_ms().0).sum::<u32>(), 100);
            }
        }
    }

    fn args(name: &str, fps: u32, frames: u32, audio: bool) -> Vec<String> {
        let preset = Preset::new(name, (640, 360), fps).unwrap();
        let cmd = preset
            .command(
                Path::new("ffmpeg"),
                frames,
                audio.then_some(Path::new("mix file.wav")),
                0,
            )
            .unwrap();
        cmd.as_std()
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect()
    }

    #[test]
    fn every_frame_must_match_the_layout() {
        let mut bytes = std::io::Cursor::new(Vec::new());
        image::RgbImage::new(320, 180)
            .write_to(&mut bytes, image::ImageFormat::Jpeg)
            .unwrap();
        let wide = Preset::new("landscape-4k", (320, 180), 30).unwrap();
        let tall = Preset::new("reel", (320, 180), 30).unwrap();
        assert!(wide.check_frame(bytes.get_ref()).is_ok());
        assert!(tall.check_frame(bytes.get_ref()).is_err());
        assert!(wide.check_frame(&[]).is_err());
    }

    #[test]
    fn every_format_sets_the_picture_and_sound() {
        let cases = [
            ("landscape-4k", "libx264", "yuv420p", "aac", "68M", "384k", "film.mp4"),
            ("landscape-1080", "libx264", "yuv420p", "aac", "12M", "384k", "film.mp4"),
            ("reel", "libx264", "yuv420p", "aac", "12M", "320k", "film.mp4"),
            ("short", "libx264", "yuv420p", "aac", "12M", "320k", "film.mp4"),
            ("reel-4k", "libx264", "yuv420p", "aac", "68M", "320k", "film.mp4"),
            ("square", "libx264", "yuv420p", "aac", "12M", "320k", "film.mp4"),
            ("portrait", "libx264", "yuv420p", "aac", "12M", "320k", "film.mp4"),
            (
                "phone-preview",
                "libx264",
                "yuv420p",
                "aac",
                "3500000",
                "128k",
                "film.mp4",
            ),
            ("hevc", "libx265", "yuv420p10le", "aac", "hvc1", "320k", "film.mp4"),
            (
                "prores",
                "prores_ks",
                "yuv422p10le",
                "pcm_s24le",
                "hq",
                "-ac 2",
                "film.mov",
            ),
            (
                "prores-alpha",
                "prores_ks",
                "yuva444p10le",
                "pcm_s24le",
                "4444",
                "-alpha_bits 16",
                "film.mov",
            ),
            (
                "webm",
                "libvpx-vp9",
                "yuva420p",
                "libopus",
                "-auto-alt-ref 0",
                "192k",
                "film.webm",
            ),
            (
                "gif",
                "gif",
                "palettegen",
                "",
                "paletteuse",
                "-framerate 30",
                "film.gif",
            ),
            ("png", "png", "rgba", "pcm_s24le", "%06d.png", "-ar 48000", "sound.wav"),
        ];
        assert_eq!(cases.len(), NAMES.len());
        for (name, video, pixels, sound, rate, extra, out) in cases {
            assert!(NAMES.contains(&name));
            let a = args(name, 60, 60, true);
            assert_eq!(a.last().unwrap(), out);
            let line = a.join(" ");
            for value in [
                "-progress pipe:1",
                "-f image2pipe",
                "-i pipe:0",
                &format!("-c:v {video}"),
                pixels,
                rate,
                extra,
            ] {
                assert!(line.contains(value), "{name} missing {value}");
            }
            if sound.is_empty() {
                assert!(!line.contains("wav"));
            } else {
                assert!(line.contains(&format!("-c:a {sound}")));
                assert!(line.contains("-ar 48000 -ac 2"));
                assert!(a.iter().any(|arg| arg.ends_with("mix file.wav")));
            }
            if out == "film.mp4" {
                assert!(line.contains("-movflags +faststart -use_editlist 0"));
                assert!(line.contains("-colorspace bt709 -color_primaries bt709 -color_trc bt709"));
            }
            assert!(!args(name, 60, 60, false).contains(&"-c:a".to_owned()));
        }
    }

    #[test]
    fn half_second_keyframes_and_upload_rates() {
        for fps in [24, 30, 60] {
            for (name, rate) in [
                ("landscape-4k", if fps == 60 { 68 } else { 45 }),
                ("landscape-1080", if fps == 60 { 12 } else { 8 }),
            ] {
                let line = args(name, fps, 60, true).join(" ");
                assert!(line.contains(&format!("-profile:v high -pix_fmt yuv420p -g {} -b:v {rate}M", fps / 2)));
            }
        }
    }

    #[test]
    fn long_phone_copy_keeps_the_whole_film() {
        let line = args("phone-preview", 30, 6300, true).join(" ");
        assert!(line.contains("-b:v 838666"));
        assert!(!line.contains("-fs "));
    }

    #[test]
    fn versioned_delivery_preserves_existing_files() {
        let folder = Scratch::new(&std::env::temp_dir()).unwrap();
        let temp = Scratch::new(&folder.0).unwrap();
        let p = Preset::new("phone-preview", (640, 360), 30).unwrap();
        let path = temp.0.join(p.output());
        fs::write(&path, b"first").unwrap();
        let first = temp.deliver(p, &folder.0, "A film.1").unwrap();
        fs::remove_file(&path).unwrap();
        fs::write(&path, b"second").unwrap();
        assert!(temp
            .deliver(p, &folder.0, "A film.1")
            .unwrap()
            .ends_with("A film.1-V2.mp4"));
        assert_eq!(fs::read(first).unwrap(), b"first");
        fs::File::create(path).unwrap().set_len(PHONE_LIMIT + 1).unwrap();
        assert!(temp.deliver(p, &folder.0, "Too big").is_err());
    }
}
