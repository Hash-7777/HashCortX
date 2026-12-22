//! Derive a reproducible visual and musical direction from a brief and take.
use super::check::{colour, contrast};
use serde_json::{json, Value};

struct Random(u32);
impl Random {
    fn next(&mut self) -> u32 {
        self.0 = self.0.wrapping_add(0x6d2b79f5);
        let mut x = self.0;
        x = (x ^ (x >> 15)).wrapping_mul(x | 1);
        x ^= x.wrapping_add((x ^ (x >> 7)).wrapping_mul(x | 61));
        x ^ (x >> 14)
    }
    fn index(&mut self, n: usize) -> usize {
        ((self.next() as u64 * n as u64) >> 32) as usize
    }
    fn pick<'a>(&mut self, words: &'a str) -> &'a str {
        let mut parts = words.split_whitespace();
        parts.nth(self.index(parts.clone().count())).unwrap()
    }
    fn order<'a>(&mut self, words: &'a str, count: usize) -> Vec<&'a str> {
        let mut parts: Vec<_> = words.split_whitespace().collect();
        for i in (1..parts.len()).rev() {
            parts.swap(i, self.index(i + 1));
        }
        parts.truncate(count);
        parts
    }
}

struct Mood {
    name: &'static str,
    words: &'static str,
    styles: &'static str,
    tempo: u32,
    music: &'static str,
}
const MOODS: [Mood; 8] = [
    Mood {
        name: "calm",
        words: "calm quiet slow peaceful gentle soft serene sleep wellness breathe",
        styles: "editorial stage paper",
        tempo: 84,
        music: "gentle soft calm",
    },
    Mood {
        name: "bold",
        words: "bold launch power announce release loud introduce",
        styles: "vivid stage studio",
        tempo: 114,
        music: "pulse drop bright",
    },
    Mood {
        name: "playful",
        words: "playful friendly fun game toy happy joy colourful colorful",
        styles: "vivid paper stage",
        tempo: 112,
        music: "bright pulse",
    },
    Mood {
        name: "technical",
        words: "technical code software developer data dashboard engine chip analytics cloud",
        styles: "tech mono studio",
        tempo: 110,
        music: "pulse bright",
    },
    Mood {
        name: "luxury",
        words: "luxury premium elegant crafted fashion watch perfume",
        styles: "studio editorial stage",
        tempo: 88,
        music: "calm gentle",
    },
    Mood {
        name: "warm",
        words: "warm coffee home food garden family handmade community",
        styles: "paper editorial studio",
        tempo: 94,
        music: "bright gentle soft",
    },
    Mood {
        name: "serious",
        words: "serious finance legal health medical policy report results",
        styles: "paper studio editorial",
        tempo: 98,
        music: "calm pulse",
    },
    Mood {
        name: "energetic",
        words: "energetic fast speed sport fitness gym race music festival",
        styles: "vivid tech studio",
        tempo: 120,
        music: "drop pulse",
    },
];

fn named(word: &str) -> Option<[u8; 3]> {
    if word.starts_with('#') && word.len() == 4 && word.is_ascii() {
        let expanded = word[1..].chars().flat_map(|c| [c, c]).collect::<String>();
        return colour(&format!("#{expanded}"));
    }
    colour(match word {
        "red" => "#e5484d",
        "coral" => "#e8836b",
        "gold" => "#d9b46c",
        "orange" => "#f76b15",
        "yellow" => "#ffd23f",
        "mint" => "#7fd1b9",
        "blue" => "#3e63dd",
        "green" => "#30a46c",
        "teal" => "#12a594",
        "violet" | "purple" => "#8e4ec6",
        "pink" => "#e93d82",
        "cyan" => "#4fd1ff",
        c => c,
    })
}

fn hex([r, g, b]: [u8; 3]) -> String {
    format!("#{r:02x}{g:02x}{b:02x}")
}

// Reduce chroma at constant hue and lightness until the colour fits the display.
fn accent(lightness: f64, hue: f64) -> [u8; 3] {
    let (sin, cos) = hue.to_radians().sin_cos();
    let mut chroma = 0.22;
    loop {
        let (a, b) = (cos * chroma, sin * chroma);
        let l = (lightness + 0.3963377774 * a + 0.2158037573 * b).powi(3);
        let m = (lightness - 0.1055613458 * a - 0.0638541728 * b).powi(3);
        let s = (lightness - 0.0894841775 * a - 1.291485548 * b).powi(3);
        let rgb = [
            4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
            -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
            -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
        ];
        if rgb.iter().all(|x| (0.0..=1.0).contains(x)) || chroma < 0.001 {
            return rgb.map(|x| super::render::srgb(x as f32));
        }
        chroma *= 0.92;
    }
}

pub fn layout_for(offset: usize, kind: &str, occurrence: usize) -> usize {
    let count = match kind {
        "hook" | "statement" => 5,
        "title" | "stat" | "list" => 3,
        "end" | "quote" | "logo" => 2,
        _ => 1,
    };
    (offset % count + occurrence % count + kind.len() % 3) % count
}

/// Installed faces may be supplied by the host. Generic families resolve in the browser.
pub fn choose(brief: &str, take: u32, brand: &[&str], mood: Option<&str>, fonts: &[&str]) -> Value {
    let seed = format!("{brief}|{take}")
        .chars()
        .fold(0x811c9dc5u32, |h, c| (h ^ c as u32).wrapping_mul(0x01000193));
    let mut rng = Random(seed.max(1));
    let lower = brief.to_lowercase();
    let words: Vec<_> = lower
        .split(|c: char| !c.is_alphanumeric() && c != '#')
        .filter(|s| !s.is_empty())
        .collect();
    let mut chosen = &MOODS[rng.index(MOODS.len())];
    let mut best = 0;
    for m in &MOODS {
        if Some(m.name) == mood {
            chosen = m;
            break;
        }
        let score = words
            .iter()
            .filter(|w| m.words.split_whitespace().any(|v| v == **w))
            .count();
        if score > best {
            best = score;
            chosen = m;
        }
    }
    let style = rng.pick(chosen.styles);
    let (field, enters, cuts, motifs, hue) = match style {
        "paper" => (
            "#f3f1ec",
            "rise wipe words",
            "wipe cut carry slide",
            "index corners arcs",
            40.,
        ),
        "mono" => ("#090909", "type wipe mask-up", "cut carry wipe", "index corners", 220.),
        "vivid" => (
            rng.pick("#15227e #093e39 #511879 #812c19"),
            "letters words wipe",
            "slide push carry wipe",
            "arcs rings",
            80.,
        ),
        "editorial" => ("#15130f", "mask-up rise words", "carry dip push", "index arcs", 65.),
        "stage" => ("#080910", "rise mask-up words", "carry push wipe", "arcs rings", 265.),
        "tech" => (
            "#070b14",
            "type wipe rise",
            "wipe push slide carry",
            "index corners rings",
            205.,
        ),
        _ => (
            "#111116",
            "words mask-up letters",
            "push carry wipe",
            "arcs rings index",
            150.,
        ),
    };
    let mut bg = colour(field).unwrap();
    let wanted = brand
        .iter()
        .filter_map(|s| named(s))
        .next()
        .or_else(|| words.iter().filter(|w| w.starts_with('#')).find_map(|w| named(w)))
        .or_else(|| words.iter().find_map(|w| named(w)));
    if let Some(c) = wanted {
        if contrast(c, bg) < 3. {
            bg = if contrast(c, [0; 3]) > contrast(c, [255; 3]) {
                [0; 3]
            } else {
                [255; 3]
            };
        }
    }
    let light = contrast(bg, [0; 3]) > contrast(bg, [255; 3]);
    let ink = if light { [16; 3] } else { [250; 3] };
    let tone = if light { 0.48 } else { 0.82 };
    let angle = hue + rng.index(85) as f64 - 42.;
    let candidate = wanted.unwrap_or_else(|| accent(tone, angle));
    let focus = if contrast(candidate, bg) >= 3. { candidate } else { ink };
    let mix = |fraction: f64| {
        hex(std::array::from_fn(|i| {
            (bg[i] as f64 * (1. - fraction) + ink[i] as f64 * fraction).round() as u8
        }))
    };
    let surface = mix(0.08);
    let mut muted = mix(0.72);
    if contrast(colour(&muted).unwrap(), bg) < 4.5 {
        muted = hex(ink);
    }
    let count = 2 + rng.index(2);
    let transitions = rng.order(cuts, count);
    let cameras = rng.order("push pull drift-left drift-right rise", 3);
    let offset = rng.index(6);
    let layouts: Vec<_> = (0..5).map(|i| layout_for(offset, "hook", i)).collect();
    let title = match style {
        "editorial" | "paper" => "serif",
        "mono" => "monospace",
        _ => "sans-serif",
    };
    let type_pair = if fonts.len() > 1 {
        let first = rng.index(fonts.len());
        [fonts[first], fonts[(first + 1) % fonts.len()]]
    } else {
        [
            fonts.first().copied().unwrap_or(title),
            if title == "sans-serif" {
                "monospace"
            } else {
                "sans-serif"
            },
        ]
    };
    let progression = rng.pick("I-vi-IV-V I-V-vi-IV vi-IV-I-V");
    let tempo = chosen.tempo + rng.index(if chosen.name == "energetic" { 13 } else { 15 }) as u32;
    json!({"seed":seed,"take":take,"mood":chosen.name,"style":style,
        "palette":{"bg":hex(bg),"surface":surface,"ink":hex(ink),"muted":muted,
            "accent":hex(focus),"counterpoint":hex(accent(tone,angle+145.))},
        "type":type_pair,"bpm":tempo,"key":rng.index(12) as i32-5,"progression":progression,
        "score":rng.pick(chosen.music),"motif":rng.pick(motifs),"transitions":transitions,
        "entrance":rng.pick(enters),"cameras":cameras,"layoutOffset":offset,"composition":layouts})
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    fn check(d: &Value) {
        let palette = &d["palette"];
        let read = |name: &str| colour(palette[name].as_str().unwrap()).unwrap();
        assert!(contrast(read("accent"), read("bg")) >= 3.);
        assert!(contrast(read("ink"), read("bg")) >= 4.5);
        assert!(contrast(read("muted"), read("bg")) >= 4.5);
        assert!((2..=3).contains(&d["transitions"].as_array().unwrap().len()));
    }

    #[test]
    fn twenty_visibly_different_takes() {
        let mut looks = BTreeSet::new();
        for take in 0..20 {
            let d = choose("A calm product tour", take, &[], None, &[]);
            assert_eq!(d, choose("A calm product tour", take, &[], None, &[]));
            assert_eq!(d["mood"], "calm");
            check(&d);
            // Seed, take and music cannot count as a visual difference.
            looks.insert(
                json!([
                    d["palette"],
                    d["composition"],
                    d["entrance"],
                    d["transitions"],
                    d["cameras"]
                ])
                .to_string(),
            );
        }
        assert_eq!(looks.len(), 20);
    }

    #[test]
    fn brand_survives_changes_of_field() {
        for m in MOODS {
            for brand in ["#000", "#fff", "#777777", "#ee3322", "#00ff00", "#5555ff"] {
                let d = choose("technical", 1, &[brand], Some(m.name), &["one", "two"]);
                assert_eq!(d["mood"], m.name);
                assert_eq!(d["palette"]["accent"], hex(named(brand).unwrap()));
                assert_ne!(d["type"][0], d["type"][1]);
                check(&d);
            }
            for i in 0..40 {
                check(&choose(m.name, i, &[], None, &[]));
            }
        }
    }

    #[test]
    fn layouts_rotate() {
        for kind in ["hook", "statement", "title", "stat", "list", "end", "quote", "logo"] {
            for i in 0..10 {
                assert_ne!(layout_for(2, kind, i), layout_for(2, kind, i + 1));
            }
        }
    }
}
