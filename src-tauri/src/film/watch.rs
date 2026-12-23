//! What a finished film shows, read from its own frames as they are drawn: an
//! opening with nothing in it, a black stretch, a stretch where nothing moves.
//! Chosen stills cannot show these. A few frames of every second are read, each
//! made very small, so it costs little beside drawing them. Also the colours of
//! a look, for telling one film from the last (js/code/film-memory.js).
use image::{Rgb, RgbImage};

/// Frames read of every second.
const A_SECOND: u32 = 4;
/// A black stretch and a still one are told from this many seconds.
const BLACK: f64 = 0.4;
const STILL: f64 = 3.;
const MOST_TOLD: usize = 6;
const SMALL: (u32, u32) = (32, 18);

struct Seen {
    frame: u32,
    small: RgbImage,
}

pub struct Watch {
    fps: u32,
    first: u32,
    last: u32,
    seen: Vec<Seen>,
}

fn light(p: &Rgb<u8>) -> f64 {
    0.2126 * f64::from(p[0]) + 0.7152 * f64::from(p[1]) + 0.0722 * f64::from(p[2])
}
/// The mean light of a picture, and the distance from its darkest to its lightest part.
fn levels(small: &RgbImage) -> (f64, f64) {
    let all: Vec<f64> = small.pixels().map(light).collect();
    let (low, high) = all.iter().fold((255_f64, 0_f64), |(l, h), v| (l.min(*v), h.max(*v)));
    (all.iter().sum::<f64>() / all.len().max(1) as f64, high - low)
}
fn same(a: &RgbImage, b: &RgbImage) -> bool {
    a.as_raw().iter().zip(b.as_raw()).all(|(x, y)| x.abs_diff(*y) <= 1)
}

/// A drawn frame made small, or nothing for one that can be seen through:
/// what lies behind it is not known here.
pub fn small(bytes: &[u8]) -> Option<RgbImage> {
    let picture = image::load_from_memory(bytes).ok()?.into_rgba8();
    if picture.pixels().any(|p| p[3] < 255) {
        return None;
    }
    let tiny = image::imageops::thumbnail(&picture, SMALL.0, SMALL.1);
    Some(RgbImage::from_fn(SMALL.0, SMALL.1, |x, y| {
        let p = tiny.get_pixel(x, y);
        Rgb([p[0], p[1], p[2]])
    }))
}

impl Watch {
    pub fn new(fps: u32, frames: &std::ops::Range<u32>) -> Self {
        Self { fps: fps.max(1), first: frames.start, last: frames.end.saturating_sub(1), seen: Vec::new() }
    }
    /// Whether this frame is one to read.
    pub fn wants(&self, frame: u32) -> bool {
        frame == self.first || frame == self.last || (frame - self.first.min(frame)).is_multiple_of((self.fps / A_SECOND).max(1))
    }
    pub fn add(&mut self, frame: u32, small: Option<RgbImage>) {
        if let Some(small) = small {
            self.seen.push(Seen { frame, small });
        }
    }
    fn at(&self, frame: u32) -> f64 {
        f64::from(frame) / f64::from(self.fps)
    }
    /// The stretches, at least `least` seconds long, where each frame read goes on from the one before.
    fn stretches(&self, least: f64, goes_on: impl Fn(&Seen, &Seen) -> bool) -> Vec<(f64, f64)> {
        let mut out = Vec::new();
        let mut from = 0;
        for i in 1..=self.seen.len() {
            if i < self.seen.len() && goes_on(&self.seen[i - 1], &self.seen[i]) {
                continue;
            }
            let (a, b) = (self.at(self.seen[from].frame), self.at(self.seen[i - 1].frame));
            if b - a >= least {
                out.push((a, b));
            }
            from = i;
        }
        out
    }
    /// What the person should be told, or nothing.
    pub fn told(&self) -> Vec<String> {
        let mut out = Vec::new();
        let Some(opening) = self.seen.first() else { return out };
        if opening.frame == 0 && levels(&opening.small).1 < 6. {
            out.push("It opens on an empty frame.".to_string());
        }
        let dark = |s: &Seen| {
            let (mean, spread) = levels(&s.small);
            mean < 6. && spread < 12.
        };
        let black = self.stretches(BLACK, |a, b| dark(a) && dark(b));
        out.extend(black.iter().map(|(a, b)| format!("Black from {a:.1} to {b:.1} s.")));
        let still = self.stretches(STILL, |a, b| same(&a.small, &b.small));
        out.extend(still.iter().filter(|s| !black.iter().any(|b| b.0 <= s.0 && b.1 >= s.1)).map(|(a, b)| format!("Nothing moves from {a:.1} to {b:.1} s.")));
        let more = out.len().saturating_sub(MOST_TOLD);
        if more > 0 {
            out.truncate(MOST_TOLD);
            out.push(format!("And {more} more like these."));
        }
        out
    }
}

/// How much of a look each of 64 colours takes, together 1.
pub fn palette(pictures: &[RgbImage]) -> Vec<f32> {
    let mut bins = vec![0_u32; 64];
    for p in pictures.iter().flat_map(|i| i.pixels()) {
        bins[usize::from(p[0] >> 6) * 16 + usize::from(p[1] >> 6) * 4 + usize::from(p[2] >> 6)] += 1;
    }
    let all = bins.iter().sum::<u32>().max(1) as f32;
    bins.iter().map(|n| (*n as f32 / all * 1000.).round() / 1000.).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn flat(v: u8) -> RgbImage {
        RgbImage::from_pixel(SMALL.0, SMALL.1, Rgb([v, v, v]))
    }
    fn moving(n: u32) -> RgbImage {
        RgbImage::from_fn(SMALL.0, SMALL.1, |x, y| if (x, y) == (n % SMALL.0, 4) { Rgb([240, 200, 90]) } else { Rgb([20, 24, 40]) })
    }
    fn film(seconds: u32, draw: impl Fn(f64) -> RgbImage) -> Vec<String> {
        let mut w = Watch::new(30, &(0..seconds * 30));
        for f in (0..seconds * 30).filter(|f| w.wants(*f)).collect::<Vec<_>>() {
            w.add(f, Some(draw(f64::from(f) / 30.)));
        }
        w.told()
    }

    #[test]
    fn a_film_that_moves_all_through_says_nothing() {
        assert!(film(20, |t| moving((t * 7.) as u32)).is_empty());
        assert!(film(5, |t| if t < 2.5 { moving(0) } else { moving((t * 7.) as u32) }).is_empty());
        assert!(Watch::new(30, &(0..30)).told().is_empty());
    }

    #[test]
    fn an_empty_opening_a_black_stretch_and_a_still_one_are_told_with_their_times() {
        let told = film(20, |t| match t {
            t if t < 0.2 => flat(200),
            t if (6. ..7.).contains(&t) => flat(2),
            t if (10. ..15.).contains(&t) => moving(3),
            t => moving((t * 7.) as u32),
        });
        assert_eq!(told.len(), 3, "{told:?}");
        assert!(told[0].contains("empty frame") && told[1].starts_with("Black from 6.") && told[2].starts_with("Nothing moves from 10."), "{told:?}");
        // A dark scene with something in it is not black, and a black one is not told twice.
        assert!(film(4, |t| moving((t * 7.) as u32)).is_empty());
        assert_eq!(film(8, |_| flat(0)), ["It opens on an empty frame.", "Black from 0.0 to 8.0 s."]);
    }

    #[test]
    fn part_of_a_film_is_not_judged_by_an_opening_it_does_not_have() {
        let mut w = Watch::new(30, &(60..90));
        w.add(60, Some(flat(200)));
        assert!(w.told().is_empty());
    }

    #[test]
    fn a_frame_that_can_be_seen_through_is_left_out() {
        let png = |a: u8| {
            let mut out = std::io::Cursor::new(Vec::new());
            image::RgbaImage::from_pixel(64, 36, image::Rgba([0, 0, 0, a])).write_to(&mut out, image::ImageFormat::Png).unwrap();
            out.into_inner()
        };
        assert!(small(&png(0)).is_none() && small(&png(255)).is_some() && small(b"no").is_none());
    }

    #[test]
    fn a_palette_is_shares_of_one() {
        let p = palette(&[flat(0), flat(255)]);
        assert_eq!((p.len(), p[0], p[63]), (64, 0.5, 0.5));
    }
}
