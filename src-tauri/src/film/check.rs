//! Check sampled pictures and declared cues separately. Keep evidence tied to film time.
use super::render::Still;
use image::{Rgb, RgbImage};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::io::{Error, Result};

#[derive(Debug, Clone, Copy, Ord, PartialOrd, Eq, PartialEq)]
pub enum Level {
    Error,
    Warning,
}

#[derive(Debug, Clone)]
pub struct Finding {
    pub time: f64,
    pub level: Level,
    pub rule: &'static str,
    pub subject: String,
    pub fix: &'static str,
}

#[derive(Default)]
pub struct Report {
    pub findings: Vec<Finding>,
}

impl Report {
    fn add(&mut self, time: f64, level: Level, rule: &'static str, id: &str, fix: &'static str) {
        if self.findings.iter().any(|f| f.rule == rule && f.subject == id) {
            return;
        }
        self.findings.push(Finding {
            time,
            level,
            rule,
            subject: id.into(),
            fix,
        });
    }
    pub fn summary(&self, previous: &Report) -> String {
        let mut lines = Vec::new();
        let mut current: Vec<_> = self.findings.iter().collect();
        current.sort_by(|a, b| a.level.cmp(&b.level).then_with(|| a.time.total_cmp(&b.time)));
        let same = |a: &Finding, b: &Finding| a.rule == b.rule && a.subject == b.subject;
        let label = |f: &Finding| {
            f.subject
                .chars()
                .filter(|c| !c.is_control())
                .take(36)
                .collect::<String>()
        };
        for f in current {
            let status = match previous.findings.iter().find(|old| same(old, f)) {
                Some(old) if old.level < f.level => "partly fixed",
                Some(_) => "still there",
                None => "new",
            };
            lines.push(format!(
                "{:.3}s {:?} {} {} ({status}) {}",
                f.time,
                f.level,
                f.rule,
                label(f),
                f.fix
            ));
        }
        for old in &previous.findings {
            if !self.findings.iter().any(|f| same(f, old)) {
                lines.push(format!("{:.3}s {} {} fixed", old.time, old.rule, label(old)));
            }
        }
        if lines.len() > 12 {
            let extra = lines.len() - 11;
            lines.truncate(11);
            lines.push(format!("{extra} more in the full report."));
        }
        lines.join("\n")
    }
}

fn array(value: &Value) -> &[Value] {
    value.as_array().map_or(&[], Vec::as_slice)
}
fn number(value: &Value) -> f64 {
    value.as_f64().unwrap_or(0.)
}
fn id(value: &Value) -> &str {
    value["id"].as_str().unwrap_or("unnamed")
}

pub fn times(meta: &Value, fps: u32) -> Vec<f64> {
    let end = number(&meta["duration"]);
    let frame = 1. / fps.max(1) as f64;
    let mut samples = vec![0., (end - frame).max(0.)];
    let mut last = 0.;
    if array(&meta["beats"]).is_empty() {
        let step = 60. / meta["bpm"].as_f64().unwrap_or(120.).clamp(1., 360.);
        for i in 1..=960 {
            let t = step * i as f64 / 2.;
            if t >= end {
                break;
            }
            samples.push(t);
        }
    }
    for beat in array(&meta["beats"]).iter().filter_map(Value::as_f64).chain([end]) {
        samples.extend([beat, (last + beat) / 2.]);
        last = beat;
    }
    for tr in array(&meta["transitions"]) {
        let at = number(&tr["at"]);
        let len = number(&tr["duration"]);
        for n in 0..=4 {
            samples.push(at + n as f64 * len / 4.);
        }
    }
    for t in array(&meta["cuts"]).iter().filter_map(Value::as_f64) {
        samples.extend([t - frame, t, t + frame]);
    }
    samples.extend(array(&meta["statements"]).iter().filter_map(|r| r["at"].as_f64()));
    samples.retain(|t| *t >= 0. && *t < end);
    samples.sort_by(f64::total_cmp);
    samples.dedup_by(|a, b| (*a - *b).abs() < 1e-7);
    samples
}

pub fn contrast(a: [u8; 3], b: [u8; 3]) -> f64 {
    let lum = |rgb: [u8; 3]| {
        let [r, g, b] = rgb.map(|n| {
            let v = n as f64 / 255.;
            if v <= 0.04045 {
                v / 12.92
            } else {
                ((v + 0.055) / 1.055).powf(2.4)
            }
        });
        0.2126 * r + 0.7152 * g + 0.0722 * b
    };
    let (x, y) = (lum(a), lum(b));
    (x.max(y) + 0.05) / (x.min(y) + 0.05)
}

pub(super) fn colour(s: &str) -> Option<[u8; 3]> {
    let s = s.strip_prefix('#')?;
    if !s.is_ascii() || s.len() != 6 {
        return None;
    }
    let p = |i| u8::from_str_radix(&s[i..i + 2], 16).ok();
    Some([p(0)?, p(2)?, p(4)?])
}

struct Rect<'a> {
    data: &'a Value,
    x: f64,
    y: f64,
    right: f64,
    bottom: f64,
}

impl<'a> Rect<'a> {
    fn from(b: &'a Value) -> Self {
        let x = number(&b["x"]);
        let y = number(&b["y"]);
        Self {
            data: b,
            x,
            y,
            right: x + number(&b["w"]),
            bottom: y + number(&b["h"]),
        }
    }
    fn overlaps(&self, b: &Self) -> bool {
        self.x < b.right && b.x < self.right && self.y < b.bottom && b.y < self.bottom
    }
    // Estimate the background from several points at the edge of the text.
    fn background(&self, image: &RgbImage, width: f64, height: f64) -> [u8; 3] {
        let mut pixels = Vec::new();
        for x in [self.x, (self.x + self.right) / 2., self.right] {
            for y in [self.y, self.bottom] {
                let u = ((x / width * image.width() as f64) as u32).min(image.width() - 1);
                let v = ((y / height * image.height() as f64) as u32).min(image.height() - 1);
                pixels.push(image.get_pixel(u, v).0);
            }
        }
        std::array::from_fn(|i| {
            pixels.sort_unstable_by_key(|p| p[i]);
            pixels[3][i]
        })
    }
}

fn typography(report: &mut Report, s: &Still, image: &RgbImage, (w, h): (f64, f64)) {
    use Level::*;
    let tall = h > w;
    let safe = if tall {
        (0.05, 0.14, 0.88, 0.80)
    } else {
        (0.05, 0.06, 0.95, 0.94)
    };
    let mut text: Vec<Rect<'_>> = Vec::new();
    for b in array(&s.boxes) {
        if b["kind"] != "text" || b["opacity"].as_f64() == Some(0.) {
            continue;
        }
        let r = Rect::from(b);
        let name = id(b);
        if r.x < w * safe.0
            || r.y < h * safe.1
            || r.right > w * safe.2
            || r.bottom > h * safe.3
            || r.right <= r.x
            || r.bottom <= r.y
        {
            report.add(
                s.time,
                Error,
                "safe-area",
                name,
                "Move the words inside the title area.",
            );
        }
        let size = number(&b["size"]) * 1080. / w.min(h);
        if size < if tall { 34. } else { 26. } {
            report.add(s.time, Warning, "small-text", name, "Enlarge the text for this format.");
        }
        if let Some(fg) = b["color"].as_str().and_then(colour) {
            let bg = r.background(image, w, h);
            if contrast(fg, bg) < if size >= 24. { 3. } else { 4.5 } {
                report.add(
                    s.time,
                    Error,
                    "contrast",
                    name,
                    "Choose text that stands out against the picture.",
                );
            }
        } else {
            report.add(
                s.time,
                Warning,
                "colour-missing",
                name,
                "Give the text colour as six hex digits.",
            );
        }
        if let (Some(start), Some(end), Some(words)) = (b["at"].as_f64(), b["until"].as_f64(), b["text"].as_str()) {
            let need = (0.8 + words.split_whitespace().count() as f64 / 2.5).max(1.2);
            if end - start + 1e-6 < need {
                report.add(
                    start,
                    Warning,
                    "read-time",
                    name,
                    "Hold this line longer or shorten it.",
                );
            }
        }
        for other in &text {
            if r.overlaps(other) {
                report.add(
                    s.time,
                    Error,
                    "collide-in-motion",
                    &format!("{} and {name}", id(other.data)),
                    "Separate the words or stagger their entrances.",
                );
            }
        }
        text.push(r);
    }
}

fn shift(a: &RgbImage, b: &RgbImage) -> f64 {
    a.as_raw()
        .iter()
        .zip(b.as_raw())
        .map(|(x, y)| x.abs_diff(*y) as f64)
        .sum::<f64>()
        / a.as_raw().len() as f64
}

fn empty(img: &RgbImage) -> bool {
    let first = img.get_pixel(0, 0);
    img.pixels()
        .all(|Rgb(p)| p.iter().zip(first.0).all(|(a, b)| a.abs_diff(b) < 5))
}

fn transitions(report: &mut Report, doc: &Value) {
    let mut kinds = BTreeSet::new();
    for tr in array(&doc["transitions"]) {
        let kind = tr["kind"].as_str().unwrap_or("unknown");
        kinds.insert(kind);
        let t = number(&tr["at"]);
        let duration = number(&tr["duration"]);
        if duration > 1.2 || (kind == "crossfade" && duration > 0.6) {
            report.add(t, Level::Warning, "slow-transition", kind, "Shorten the transition.");
        }
        if matches!(kind, "bounce" | "shake" | "glow" | "blur-in" | "glitch")
            || array(&doc["banned"]).iter().any(|b| b == kind)
        {
            report.add(
                t,
                Level::Error,
                "banned",
                kind,
                "Replace this move with one from the brief.",
            );
        }
    }
    if kinds.len() > 3 || (kinds.len() == 1 && array(&doc["transitions"]).len() > 1) {
        report.add(
            0.,
            Level::Warning,
            "transition-mix",
            "film",
            "Use two or three related transitions.",
        );
    }
}

pub(crate) fn validate_expected(value: &Value, count: usize) -> std::result::Result<(), String> {
    if !value.as_array().is_some_and(|items| {
        items.len() == count
            && (1..=12).contains(&count)
            && items
                .iter()
                .all(|item| item.as_object().is_some_and(|obj| !obj.is_empty()))
    }) {
        return Err("Give one nonempty expected state object per sample time.".into());
    }
    Ok(())
}

/// Compare selected fields independently of render order. No inference between samples.
pub(crate) fn compare_states(stills: &[Still], expected: &Value, fps: u32) -> std::result::Result<String, String> {
    validate_expected(expected, stills.len())?;
    let mut samples: Vec<_> = stills.iter().zip(array(expected)).enumerate().collect();
    samples.sort_by(|(_, (a, _)), (_, (b, _))| a.time.total_cmp(&b.time));
    for (index, (still, want)) in samples {
        let Some(fields) = want.as_object() else { unreachable!() };
        for (key, value) in fields {
            if still.state.get(key) != Some(value) {
                let label = key.chars().filter(|c| !c.is_control()).take(48).collect::<String>();
                let frame = (still.time * f64::from(fps)).round() as u64;
                return Ok(format!("\nFirst sampled state mismatch at {:.4}s (nearest frame {frame}, sample {}, field {label:?}). Compare the picture with the brief and inspect adjacent frames.",still.time,index+1));
            }
        }
    }
    Ok(format!(
        "\nDeclared state matched at {} sample times. Check the pixels separately.",
        stills.len()
    ))
}

fn statements(report: &mut Report, doc: &Value, stills: &[Still]) {
    for (i, rule) in array(&doc["statements"]).iter().enumerate() {
        let mut at = 0.;
        let ok = if let (Some(after), Some(before)) = (rule["after"].as_str(), rule["before"].as_str()) {
            let event = |k: &str| {
                doc["marks"][k]
                    .as_f64()
                    .or_else(|| stills.iter().find(|s| s.state[k] == true).map(|s| s.time))
            };
            match (event(after), event(before)) {
                (Some(a), Some(b)) => {
                    at = a;
                    a < b
                }
                _ => false,
            }
        } else if let Some(key) = rule["rises"].as_str() {
            let values: Vec<_> = stills
                .iter()
                .filter_map(|s| s.state[key].as_f64().map(|v| (s.time, v)))
                .collect();
            if let Some(pair) = values.windows(2).find(|v| v[0].1 > v[1].1) {
                at = pair[1].0;
                false
            } else {
                values.len() >= 2 && values[0].1 < values.last().unwrap().1
            }
        } else if let (Some(key), Some(t), Some(value)) =
            (rule["key"].as_str(), rule["at"].as_f64(), rule.get("equals"))
        {
            at = t;
            stills
                .iter()
                .any(|s| (s.time - t).abs() < 1e-6 && s.state.get(key) == Some(value))
        } else {
            false
        };
        if !ok {
            report.add(
                at,
                Level::Error,
                "statement",
                &(i + 1).to_string(),
                "Check the named event, order or value against the brief.",
            );
        }
    }
}

/// The width and height are CSS pixels. The images may be supersampled.
pub fn inspect(doc: &Value, stills: &[Still], size: (u32, u32)) -> Result<Report> {
    let mut report = Report::default();
    if stills.is_empty() || size.0 == 0 || size.1 == 0 || stills.windows(2).any(|w| w[0].time >= w[1].time) {
        return Err(Error::other("Supply pictures in time order at a positive size."));
    }
    let mut recent: Vec<(f64, RgbImage)> = Vec::new();
    let mut unmoved = stills[0].time;
    let mut arrivals: BTreeMap<i64, BTreeSet<&str>> = BTreeMap::new();
    let end_card = doc["end_card"].as_f64().unwrap_or(f64::INFINITY);
    let beat = 60. / doc["bpm"].as_f64().unwrap_or(120.).max(1.);
    for s in stills {
        let image = image::load_from_memory(&s.png).map_err(Error::other)?.to_rgb8();
        typography(&mut report, s, &image, (size.0 as f64, size.1 as f64));
        for b in array(&s.boxes) {
            if let Some(at) = b["at"].as_f64() {
                let group = arrivals.entry((at * 1000.).round() as i64).or_default();
                if group.insert(id(b)) && group.len() == 4 {
                    report.add(
                        at,
                        Level::Warning,
                        "crowded-entrance",
                        "scene",
                        "Stagger the entrances.",
                    );
                }
            }
        }
        for effect in array(&s.state["effects"]).iter().filter_map(Value::as_str) {
            if matches!(effect, "bounce" | "shake" | "glow" | "blur-in" | "glitch")
                || array(&doc["banned"]).iter().any(|b| b == effect)
            {
                report.add(s.time, Level::Error, "banned", effect, "Remove this effect.");
            }
        }
        let small = image::imageops::thumbnail(&image, 96, 54);
        if empty(&small) && (s.time == 0. || s.state["visible"] == true) {
            report.add(
                s.time,
                Level::Error,
                "empty",
                "picture",
                "Show the subject in this frame.",
            );
        }
        if let Some((_, prev)) = recent.last() {
            if shift(prev, &small) > 0.25 {
                unmoved = s.time;
            } else if s.time < end_card {
                let held = s.time - unmoved;
                if held > 2. * beat {
                    report.add(
                        unmoved,
                        Level::Error,
                        "frozen",
                        "picture",
                        "Keep a move going through the beat.",
                    );
                } else if held > 0.5 {
                    report.add(
                        unmoved,
                        Level::Warning,
                        "still",
                        "picture",
                        "Check this hold at playback speed.",
                    );
                }
            }
        }
        if recent.len() == 2 {
            let (t, middle) = &recent[1];
            let before = &recent[0].1;
            if shift(before, middle).min(shift(middle, &small)) > 4. * shift(before, &small).max(2.2) {
                report.add(
                    *t,
                    Level::Error,
                    "flash",
                    "picture",
                    "Remove the single frame that jumps.",
                );
            }
            recent.remove(0);
        }
        recent.push((s.time, small));
    }
    transitions(&mut report, doc);
    statements(&mut report, doc, stills);
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::Cursor;

    fn frame(time: f64, shade: u8) -> Still {
        let mut img = RgbImage::from_pixel(96, 54, Rgb([shade; 3]));
        for x in 0..12 {
            for y in 0..54 {
                img.put_pixel(x, y, Rgb([128; 3]));
            }
        }
        let mut buf = Cursor::new(Vec::new());
        img.write_to(&mut buf, image::ImageFormat::Png).unwrap();
        Still {
            time,
            png: buf.into_inner(),
            boxes: json!([]),
            state: json!({}),
        }
    }
    #[test]
    fn reorder_preserves_checks_and_reports_earliest_bad_sample() {
        let expected = json!([
            {"order":"ABC","checked":[]},
            {"order":"ABC","checked":["A"]},
            {"order":"BAC","checked":["A"]},
            {"order":"BAC","checked":["A"]}
        ]);
        let mut frames: Vec<_> = (0..4)
            .map(|i| {
                let mut f = frame(i as f64 * 2., 0);
                f.state = expected[i].clone();
                f.state["extra"] = json!(true);
                f
            })
            .collect();
        assert!(compare_states(&frames, &expected, 60).unwrap().contains("matched at 4"));
        frames[2].state["checked"] = json!(["A", "B"]);
        frames[3].state["order"] = json!("ABC");
        frames.reverse();
        let reversed = Value::Array(array(&expected).iter().rev().cloned().collect());
        let report = compare_states(&frames, &reversed, 60).unwrap();
        assert!(report.contains("frame 240") && report.contains("checked"));
        assert!(validate_expected(&json!([{}]), 1).is_err());
        assert!(validate_expected(&expected, 3).is_err());
        assert!(validate_expected(&json!(null), 4).is_err());
    }

    #[test]
    fn sampled_review_flags_declared_issues_without_inventing_holds() {
        let mut still = frame(4., 0);
        still.state = json!({"effects":["shake"]});
        let preset = crate::film::presets::Preset::new("landscape-1080", (1920, 1080), 30).unwrap();
        let summary = crate::film::render::review_samples(&[frame(0., 0), still], preset).unwrap();
        assert!(summary.contains("4.000s") && summary.contains("shake") && summary.contains("0/2"));
        assert!(!summary.contains("hold"));
    }

    fn text(id: &str, x: u32) -> Value {
        json!({"id":id,"kind":"text","x":x,"y":400,"w":240,"h":50,"color":"#ffffff","size":40,"at":0,"until":3,"text":"A line"})
    }
    fn rules(doc: Value, stills: &[Still]) -> Vec<&'static str> {
        inspect(&doc, stills, (1920, 1080))
            .unwrap()
            .findings
            .into_iter()
            .map(|f| f.rule)
            .collect()
    }

    #[test]
    fn samples_transition_quarters_and_statement_times() {
        let t = times(
            &json!({"duration":3,"beats":[0,1,2],"transitions":[{"at":1,"duration":1}],"cuts":[2],"statements":[{"at":0.3}]}),
            30,
        );
        for value in [0., 0.3, 0.5, 1.25, 1.5, 1.75, 2. - 1. / 30., 2., 2. + 1. / 30.] {
            assert!(t.contains(&value));
        }
        assert!(t.windows(2).all(|w| w[0] < w[1]));
    }

    #[test]
    fn opening_and_visibility_need_pixels() {
        let mut s = frame(0., 0);
        let mut buf = Cursor::new(Vec::new());
        RgbImage::new(96, 54)
            .write_to(&mut buf, image::ImageFormat::Png)
            .unwrap();
        s.png = buf.into_inner();
        assert_eq!(rules(json!({}), std::slice::from_ref(&s)), ["empty"]);
        s.time = 1.;
        s.state = json!({"visible":true});
        assert_eq!(rules(json!({}), &[s]), ["empty"]);
    }

    #[test]
    fn distinguishes_flash_cut_hold_and_end_card() {
        let bad = [frame(0., 0), frame(0.04, 255), frame(0.08, 0)];
        assert_eq!(rules(json!({}), &bad), ["flash"]);
        let cut = [frame(0., 0), frame(0.04, 255), frame(0.08, 254)];
        assert!(rules(json!({}), &cut).is_empty());
        let held = [frame(0., 0), frame(0.6, 0), frame(1.2, 0)];
        assert_eq!(rules(json!({}), &held), ["still", "frozen"]);
        assert!(rules(json!({"end_card":0.5}), &held).is_empty());
    }

    #[test]
    fn catches_only_the_mid_move_collision() {
        let mut frames = [frame(0., 0), frame(0.25, 10), frame(0.5, 20)];
        for (s, x) in frames.iter_mut().zip([400, 700, 1000]) {
            s.boxes = json!([text("a", x), text("b", 700)]);
        }
        let r = inspect(&json!({}), &frames, (1920, 1080)).unwrap();
        assert_eq!(r.findings.len(), 1);
        assert_eq!(r.findings[0].time, 0.25);
        assert_eq!(r.findings[0].rule, "collide-in-motion");
    }

    #[test]
    fn measures_actual_background_size_safe_area_and_hold() {
        let mut s = frame(0., 245);
        let mut b = text("title", 800);
        b["bg"] = json!("#000000");
        b["size"] = json!(18);
        b["until"] = json!(0.5);
        s.boxes = json!([b]);
        let report = inspect(&json!({}), &[s], (1080, 1920)).unwrap();
        let issues: Vec<_> = report.findings.iter().map(|f| f.rule).collect();
        for expected in ["safe-area", "small-text", "contrast", "read-time"] {
            assert!(issues.contains(&expected));
        }
        assert_eq!(contrast([0; 3], [255; 3]), 21.);
    }

    #[test]
    fn reports_crowds_transition_length_and_banned_moves() {
        let mut s = frame(0., 0);
        s.boxes = json!([text("a", 300), text("b", 600), text("c", 900), text("d", 1200)]);
        s.state = json!({"effects":["shake"]});
        let doc = json!({"transitions":[{"kind":"crossfade","duration":0.7},{"kind":"crossfade","duration":1.3}]});
        let found = rules(doc, &[s]);
        for rule in ["crowded-entrance", "slow-transition", "transition-mix", "banned"] {
            assert!(found.contains(&rule));
        }
    }

    #[test]
    fn reordering_preserves_the_checked_row() {
        let doc = json!({"statements":[{"after":"tap","before":"move"},{"rises":"count"},
            {"at":4,"key":"checked","equals":["A"]},{"at":4,"key":"order","equals":["B","A","C"]}]});
        let mut s = [frame(0., 0), frame(2., 10), frame(4., 20)];
        s[0].state = json!({"count":0,"checked":[]});
        s[1].state = json!({"tap":true,"count":1,"checked":["A"]});
        s[2].state = json!({"move":true,"count":1,"checked":["A"],"order":["B","A","C"]});
        assert!(rules(doc.clone(), &s).is_empty());
        s[2].state["checked"] = json!(["A", "B"]);
        assert_eq!(rules(doc, &s), ["statement"]);
    }

    #[test]
    fn ranked_report_tracks_repairs_and_limits_lines() {
        let mut first = Report::default();
        first.add(0., Level::Error, "frozen", "picture", "Keep a move going.");
        first.add(1., Level::Error, "banned", "glow", "Remove this effect.");
        let mut next = Report::default();
        assert_eq!(next.summary(&first).matches("fixed").count(), 2);
        next.add(0., Level::Error, "frozen", "picture", "Keep a move going.");
        assert!(next.summary(&first).contains("still there"));
        next.findings[0].level = Level::Warning;
        assert!(next.summary(&first).contains("partly fixed"));
        for n in 0..20 {
            next.add(n as f64, Level::Error, "blank", &n.to_string(), "Show a picture.");
        }
        let report = next.summary(&first);
        assert!(report.starts_with("0.000s Error"));
        assert_eq!(report.lines().count(), 12);
    }
}
