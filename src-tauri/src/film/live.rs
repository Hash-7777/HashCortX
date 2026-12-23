use super::{
    encode::encode,
    presets::{Preset, NAMES},
};
use image::{DynamicImage, ImageFormat, Rgba, RgbaImage};
use std::{fs, io::Cursor, path::Path, process::Command};

fn run(program: &Path, args: &[&str], input: &Path, tail: &[&str]) -> Vec<u8> {
    let result = Command::new(program).args(args).arg(input).args(tail).output().unwrap();
    assert!(result.status.success(), "{}", String::from_utf8_lossy(&result.stderr));
    result.stdout
}

fn frame(n: u32, preset: Preset) -> Vec<u8> {
    let (w, h) = preset.size();
    // Draw in the target aspect ratio at a small size to keep the live test quick.
    let (width, height) = (320 * w / w.max(h), 320 * h / w.max(h));
    let center = 40 + (width - 80) * n / 60;
    let pic = RgbaImage::from_fn(width, height, |x, y| {
        let r = (x as i32 - center as i32).pow(2) + (y as i32 - (height / 2) as i32).pow(2);
        if r < 32 * 32 {
            Rgba([255, 173, 59, 255])
        } else if r < 36 * 36 {
            Rgba([255, 246, 219, 255])
        } else {
            Rgba([18, (30 + y / 3) as u8, (74 + x / 2) as u8, 192])
        }
    });
    let mut buf = Cursor::new(Vec::new());
    let image = DynamicImage::ImageRgba8(pic);
    if preset.needs_png() {
        image.write_to(&mut buf, ImageFormat::Png).unwrap();
    } else {
        image.to_rgb8().write_to(&mut buf, ImageFormat::Jpeg).unwrap();
    }
    buf.into_inner()
}

#[tokio::test]
#[ignore = "needs ffmpeg and ffprobe"]
async fn every_preset() {
    let ff = super::ffmpeg().expect("ffmpeg");
    let root = super::encode::Scratch::new(&std::env::temp_dir()).unwrap();
    let folder = root.0.join("film test");
    fs::create_dir(&folder).unwrap();
    let wav = folder.join("test tone.wav");
    run(
        &ff,
        &["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=2"],
        &wav,
        &[],
    );
    for &name in NAMES {
        eprintln!("Encoding {name}");
        let p = Preset::new(name, (320, 180), 30).unwrap();
        let (tx, rx) = tokio::sync::mpsc::channel(2);
        let send = async {
            for n in 0..60 {
                if tx.send(frame(n, p)).await.is_err() {
                    break;
                }
            }
            drop(tx);
        };
        let mut count = 0;
        let ((), result) = tokio::join!(send, encode(p, &folder, name, Some(&wav), 0..60, rx, |n| count = n));
        let file = result.unwrap();
        assert_eq!(count, 60);
        let input = if name == "png" {
            assert!(file.join("sound.wav").metadata().unwrap().len() > 44);
            file.join("%06d.png")
        } else {
            file
        };
        let streams = run(
            Path::new("ffprobe"),
            &["-v", "error", "-count_frames", "-show_streams", "-of", "json"],
            &input,
            &[],
        );
        let info: serde_json::Value = serde_json::from_slice(&streams).unwrap();
        let video = &info["streams"][0];
        assert_eq!(video["nb_read_frames"], "60", "{info}");
        assert_eq!(video["width"], p.size().0);
        assert_eq!(video["height"], p.size().1);
        if !matches!(name, "png" | "gif") {
            assert_eq!(info["streams"][1]["sample_rate"], "48000");
            assert_eq!(info["streams"][1]["channels"], 2);
        }
        let bytes = run(
            &ff,
            &["-v", "error", "-i"],
            &input,
            &[
                "-vf",
                "select=eq(n\\,29),scale=320:-1",
                "-frames:v",
                "1",
                "-f",
                "image2pipe",
                "-c:v",
                "png",
                "pipe:1",
            ],
        );
        let still = image::load_from_memory(&bytes).unwrap().to_rgb8();
        let gold = |x, y| {
            let [r, g, b] = still.get_pixel(x, y).0;
            r > 200 && g > 100 && b < 130
        };
        let width = (0..still.width()).filter(|&x| gold(x, still.height() / 2)).count();
        let height = (0..still.height()).filter(|&y| gold(still.width() / 2, y)).count();
        assert!(
            width > 50 && width.abs_diff(height) <= 5,
            "{name} circle measured {width} by {height}"
        );
        if let Some(dir) = std::env::var_os("FILM_STILLS") {
            fs::create_dir_all(&dir).unwrap();
            fs::write(Path::new(&dir).join(format!("{name}.png")), bytes).unwrap();
        }
    }
}

#[tokio::test]
#[ignore = "needs a headless browser"]
async fn browser_page() {
    use super::{browser::Browser, serve::Server};
    use serde_json::json;
    let dir = super::encode::Scratch::new(&std::env::temp_dir()).unwrap();
    fs::write(
        dir.0.join("index.html"),
        r##"<!doctype html>
<meta charset="utf-8"><style>body{margin:0;background:#101725}</style>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 540" width="960" height="540">
<rect width="960" height="540" fill="#101725"/>
<g fill="none" stroke="#6ed9be" stroke-width="3">
<circle cx="680" cy="270" r="180" opacity=".25"/>
<circle cx="710" cy="270" r="150" opacity=".45"/>
<circle cx="740" cy="270" r="120" opacity=".7"/>
<circle cx="770" cy="270" r="90"/>
</g><circle cx="800" cy="270" r="60" fill="#ffb959"/>
<g font-family="sans-serif" fill="#f6f8fc">
<text x="76" y="190" font-size="22" letter-spacing="4" fill="#6ed9be">HASHCORTX</text>
<text x="70" y="285" font-size="92" font-weight="bold">Motion</text>
<text x="76" y="344" font-size="24">Private page test</text></g></svg>"##,
    )
    .unwrap();
    let server = Server::start(&dir.0).await.unwrap();
    let other = Server::start(&dir.0).await.unwrap();
    let mut browser = Browser::start(&server).await.unwrap();
    let profile = browser.profile().to_owned();
    let result = async {
        browser.test_data_page().await?;
        browser
            .call(
                "Emulation.setDeviceMetricsOverride",
                json!({"width":960,"height":540,"deviceScaleFactor":1,"mobile":false}),
            )
            .await?;
        browser.open().await?;
        let offline = browser
            .evaluate(&format!(
                "Promise.all([fetch('./').then(r=>r.ok),fetch({},{{mode:'no-cors'}}).then(()=>false,()=>true)])",
                json!(other.url())
            ))
            .await?;
        let picture = browser.screenshot(true).await?;
        Ok::<_, std::io::Error>((offline, picture))
    }
    .await;
    browser.stop().await;
    other.stop().await;
    server.stop().await;
    assert!(!profile.exists());
    let (offline, bytes) = result.unwrap();
    assert_eq!(offline, json!([true, true]));
    let image = image::load_from_memory(&bytes).unwrap().to_rgb8();
    assert_eq!(image.dimensions(), (960, 540));
    assert_eq!(image.get_pixel(800, 270).0, [255, 185, 89]);
    if let Some(dir) = std::env::var_os("FILM_STILLS") {
        fs::create_dir_all(&dir).unwrap();
        fs::write(Path::new(&dir).join("browser.png"), bytes).unwrap();
    }
}

// Exercise a moving plane, seeded noise, the film clock and a shared object.
fn test_film() -> super::encode::Scratch {
    use super::render;
    let dir = super::encode::Scratch::new(&std::env::temp_dir()).unwrap();
    let page = render::STARTER
        .replace("duration:30, beats:[]", "duration:2, beats:[0,0.5,1,1.5]")
        .replace(
            "// Draw this instant with the moves in Motion.",
            r##"
    ctx.fillStyle='#101725';
    ctx.fillRect(0,0,this.width,this.height);
    const p=Motion.ease.settle(t/1.7);
    const stage=Motion.createStage();
    stage.draw(ctx,{camera:Motion.camera('push',t/2),planes:[{
      id:'sheet', w:760, h:480, pose:{x:1270,y:540,z:50*p,ry:38-32*p},
      paint(g){
        g.fillStyle='#60d8bc'; g.fillRect(0,0,760,480);
        g.fillStyle='#142c3a';
        for(let i=0;i<3;i++)g.fillRect(90,110+110*i,240+90*i+20*Math.random(),30);
      }
    }]},Motion.viewFor(canvas.width,canvas.height));
    const dot=Motion.carry({x:940,y:770},{x:1560,y:390},(t-.25)/1.4);
    ctx.fillStyle='#ffb959';ctx.beginPath();ctx.arc(dot.x,dot.y,85,0,2*Math.PI);ctx.fill();
    ctx.fillStyle='#f6f8fc';ctx.font='bold 140px sans-serif';
    ctx.fillText('Motion',150+50*t,575);
    "##,
        )
        .replace("state(t) { return {}; }", "state(t) { return {ms:Date.now(),t}; }");
    fs::write(dir.0.join("index.html"), page).unwrap();
    dir
}

#[tokio::test]
#[ignore = "needs a browser and ffmpeg"]
async fn renders_a_two_second_film() {
    let dir = test_film();
    let ff = super::ffmpeg().unwrap();
    let folder = dir.0.join("score");
    let doc = serde_json::json!({"seconds":2,"bpm":120,"chords":[[50,57,62,66]],
        "notes":[{"midi":74},{"beat":1,"midi":78},{"beat":2,"midi":81}]});
    super::audio::deliver(&folder, &doc).unwrap();
    let wav = folder.join("mix.wav");
    let preset = Preset::new("landscape-1080", (1920, 1080), 30).unwrap();
    let export = super::render::Export {
        folder: &dir.0,
        delivery: &dir.0,
        name: "Motion",
        preset,
        audio: Some(&wav),
        range: None,
        samples: 1,
    };
    let mut count = (0, 0);
    let (movie, watched) = export.run(|n, total| count = (n, total)).await.unwrap();
    assert_eq!(count, (60, 60));
    assert!(watched.is_empty(), "{watched:?}");
    // The same instant looks the same, and another does not.
    let at = |t: &str| run(&ff, &["-v", "error", "-ss", t, "-i"], &movie, &["-frames:v", "1", "-f", "image2pipe", "-c:v", "png", "pipe:1"]);
    assert_eq!(at("1"), at("1"));
    assert_ne!(at("1"), at("0"));
    let bytes = run(
        Path::new("ffprobe"),
        &["-v", "error", "-show_streams", "-show_format", "-of", "json"],
        &movie,
        &[],
    );
    let probe: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    let video = &probe["streams"][0];
    assert_eq!(video["codec_name"], "h264");
    assert_eq!(probe["streams"][1]["codec_name"], "aac");
    assert_eq!(video["width"], 1920);
    assert_eq!(video["height"], 1080);
    assert_eq!(video["r_frame_rate"], "30/1");
    assert_eq!(video["nb_frames"], "60");
    let length = probe["format"]["duration"].as_str().unwrap().parse::<f64>().unwrap();
    assert!((length - 2.).abs() <= 1. / 30., "{length} seconds");
    let meter = Command::new(&ff)
        .arg("-i")
        .arg(&movie)
        .args(["-af", "ebur128=peak=true", "-f", "null", "-"])
        .output()
        .unwrap();
    assert!(meter.status.success());
    let report = String::from_utf8_lossy(&meter.stderr);
    let loudness = report
        .rsplit_once("I:")
        .unwrap()
        .1
        .split_whitespace()
        .next()
        .unwrap()
        .parse::<f64>()
        .unwrap();
    assert!((loudness + 14.).abs() <= 1., "{loudness} LUFS");
    let peak = report
        .rsplit_once("Peak:")
        .unwrap()
        .1
        .split_whitespace()
        .next()
        .unwrap()
        .parse::<f64>()
        .unwrap();
    assert!(peak <= -1., "{peak} dBTP");
    if let Some(path) = std::env::var_os("FILM_STILLS") {
        fs::create_dir_all(&path).unwrap();
        fs::copy(&movie, Path::new(&path).join("motion.mp4")).unwrap();
    }
    let preview = super::render::Export {
        preset: Preset::new("phone-preview", preset.size(), 30).unwrap(),
        range: Some(15..18),
        samples: 2,
        ..export
    };
    let (clip, _) = preview.run(|_, _| {}).await.unwrap();
    assert!(clip.metadata().unwrap().len() > 0);
}

#[tokio::test]
#[ignore = "needs a headless browser"]
async fn renders_4k_by_supersampling() {
    let dir = test_film();
    let p = Preset::new("landscape-4k", (1920, 1080), 30).unwrap();
    let stills = super::render::stills(&dir.0, p, &[0.75, 0.0, 0.75]).await.unwrap();
    assert_eq!(stills[0].state["ms"], 750);
    let expected = serde_json::json!([{"ms":750},{"ms":0},{"ms":750}]);
    assert!(super::check::compare_states(&stills, &expected, p.fps())
        .unwrap()
        .contains("matched at 3"));
    assert_eq!(stills[0].png, stills[2].png);
    assert_ne!(stills[0].png, stills[1].png);
    let img = image::load_from_memory(&stills[0].png).unwrap();
    assert_eq!((img.width(), img.height()), (3840, 2160));
    if let Some(path) = std::env::var_os("FILM_STILLS") {
        fs::create_dir_all(&path).unwrap();
        fs::write(Path::new(&path).join("motion-4k.png"), &stills[0].png).unwrap();
    }
}

#[tokio::test]
#[ignore = "needs a headless browser"]
async fn sequence_survives_reverse_seeks_and_cut_review() {
    let dir = test_film();
    let path = dir.0.join("index.html");
    let page = fs::read_to_string(&path)
        .unwrap()
        .replace(
            "async ready() {",
            r#"async ready() {
        this.seq=Motion.sequence([{id:'open',beats:1.5},{id:'land',beats:2.5}],this.fps,120);
        Object.assign(this,{duration:this.seq.duration,cuts:this.seq.cuts,marks:this.seq.marks});
    "#,
        )
        .replace("return {ms:Date.now(),t};", "return this.seq.at(t);");
    fs::write(&path, page).unwrap();
    let p = Preset::new("phone-preview", (1280, 720), 30).unwrap();
    let super::render::Look { stills: samples, report, seconds, frame_ms } = super::render::review(&dir.0, p, &[], Some(1)).await.unwrap();
    assert!(seconds > 0. && frame_ms > 0.);
    assert!(report.contains("[0, 22, 23, 24, 59]"), "{report}");
    assert_eq!(samples[1].state["id"], "open");
    assert_eq!(samples[2].state["id"], "land");
    assert_eq!(samples[2].state["local"], 0);
    let again = super::render::stills(&dir.0, p, &[1.1, 0., 1.1]).await.unwrap();
    assert_eq!(again[0].state, again[2].state);
    assert_eq!(again[0].png, again[2].png);
}
