//! A stereo score on a 48 kHz clock: written notes and hits in, WAV files out.
use serde_json::Value;
use std::collections::VecDeque;
use std::f64::consts::PI;
use std::io::{Error, Result, Write};
use std::path::Path;

pub const RATE: usize = 48000;
pub type Frame = [f32; 2];
type Track = Vec<Frame>;

fn gain(db: f64) -> f64 {
    10_f64.powf(db / 20.)
}
fn seconds(n: usize) -> f64 {
    n as f64 / RATE as f64
}
fn index(time: f64) -> usize {
    (time * RATE as f64).round() as usize
}

#[derive(Default, Clone, Copy)]
struct Filter {
    z1: f64,
    z2: f64,
}
impl Filter {
    fn step(&mut self, x: f64, [b0, b1, b2, a1, a2]: [f64; 5]) -> f64 {
        let y = b0 * x + self.z1;
        self.z1 = b1 * x - a1 * y + self.z2;
        self.z2 = b2 * x - a2 * y;
        y
    }
}

/// K weighting and two gates over overlapping 400 ms blocks.
pub fn integrated(track: &[Frame]) -> f64 {
    const HIGH: [f64; 5] = [1., -2., 1., -1.99004745483398, 0.99007225036621];
    const SHELF: [f64; 5] = [
        1.53512485958697,
        -2.69169618940638,
        1.19839281085285,
        -1.69065929318241,
        0.73248077421585,
    ];
    let mut filters = [[Filter::default(); 2]; 2];
    let mut powers = Vec::new();
    let mut hops = [0.; 4];
    for (n, chunk) in track.chunks_exact(RATE / 10).enumerate() {
        let mut power = 0.;
        for sample in chunk {
            for (pair, x) in filters.iter_mut().zip(sample) {
                let s = pair[0].step(*x as f64, SHELF);
                power += pair[1].step(s, HIGH).powi(2);
            }
        }
        hops[n % 4] = power;
        if n >= 3 {
            let block = hops.iter().sum::<f64>() / (RATE as f64 * 0.4);
            if block > 10_f64.powf((-70. + 0.691) / 10.) {
                powers.push(block);
            }
        }
    }
    if powers.is_empty() {
        return f64::NEG_INFINITY;
    }
    let mean = |v: &[f64]| v.iter().sum::<f64>() / v.len() as f64;
    let gate = mean(&powers) * 0.1;
    powers.retain(|&p| p > gate);
    -0.691 + 10. * mean(&powers).log10()
}

/// Include the ends of the file and the three positions between adjacent samples.
pub fn true_peak(track: &[Frame]) -> f64 {
    let taps: [[f64; 24]; 3] = std::array::from_fn(|p| {
        std::array::from_fn(|k| {
            let x = PI * (k as f64 - 11. - (p + 1) as f64 / 4.);
            x.sin() / x * (0.5 + 0.5 * (x / 12.).cos())
        })
    });
    let mut peak = 0_f64;
    for (i, sample) in track.iter().enumerate() {
        peak = peak.max(sample[0].abs().max(sample[1].abs()) as f64);
        let start = i.saturating_sub(11);
        let end = (i + 13).min(track.len());
        for filter in &taps {
            let mut sum = [0.; 2];
            for (s, w) in track[start..end].iter().zip(&filter[start + 11 - i..]) {
                sum[0] += s[0] as f64 * w;
                sum[1] += s[1] as f64 * w;
            }
            peak = peak.max(sum[0].abs()).max(sum[1].abs());
        }
    }
    20. * peak.log10()
}

fn amplify(track: &mut [Frame], g: f64) {
    for x in track.iter_mut().flatten() {
        *x *= g as f32;
    }
}

// A sliding minimum followed by a moving average keeps the limiter linear in time.
fn limit(track: &mut [Frame], ceiling: f32) {
    let w = RATE / 250;
    let mut queue: VecDeque<(usize, f32)> = VecDeque::new();
    let mut minima = vec![1.; track.len()];
    for (i, [l, r]) in track.iter().enumerate().rev() {
        let need = ceiling / l.abs().max(r.abs()).max(ceiling);
        while queue.back().is_some_and(|&(_, g)| g >= need) {
            queue.pop_back();
        }
        queue.push_back((i, need));
        while queue[0].0 >= i + 2 * w {
            queue.pop_front();
        }
        minima[i] = queue[0].1;
    }
    let mut sum = 0_f64;
    for (i, frame) in track.iter_mut().enumerate() {
        sum += minima[i] as f64;
        if i >= w {
            sum -= minima[i - w] as f64;
        }
        for x in frame {
            *x *= (sum / (i + 1).min(w) as f64) as f32;
        }
    }
}

#[derive(Debug)]
pub struct Levels {
    pub lufs: f64,
    pub peak: f64,
}

pub fn master(track: &mut [Frame]) -> Result<Levels> {
    if track.iter().flatten().any(|x| !x.is_finite()) {
        return Err(Error::other("Invalid audio sample."));
    }
    let mut loud = integrated(track);
    if !loud.is_finite() {
        return Err(Error::other("The mix is silent or shorter than 0.4 seconds."));
    }
    let mut ceiling = gain(-1.15);
    for _ in 0..5 {
        amplify(track, gain(-14. - loud));
        limit(track, ceiling as f32);
        loud = integrated(track);
        let peak = true_peak(track);
        if peak <= -1. && (loud + 14.).abs() <= 0.3 {
            return Ok(Levels { lufs: loud, peak });
        }
        if peak > -1. {
            ceiling *= gain(-1.1 - peak);
        }
    }
    let peak = true_peak(track);
    if peak > -1. {
        amplify(track, gain(-1.1 - peak));
    }
    Ok(Levels {
        lufs: integrated(track),
        peak: true_peak(track),
    })
}

fn field(doc: &Value, key: &str, default: f64) -> f64 {
    doc[key].as_f64().unwrap_or(default)
}

fn play(track: &mut [Frame], note: &Value, start: f64, duration: f64) -> Result<()> {
    let pitch = field(note, "midi", 60.);
    let level = field(note, "gain", 0.17);
    if !(0.0..=127.).contains(&pitch)
        || !(0.0..=1.).contains(&level)
        || start < 0.
        || duration <= 0.
        || index(start) >= track.len()
    {
        return Err(Error::other("Check the pitch, gain and time of each note."));
    }
    let voice = note["voice"].as_str().unwrap_or("sine");
    let hz = 440. * 2_f64.powf((pitch - 69.) / 12.);
    let attack = field(note, "attack", 0.01).max(0.001);
    let decay = field(note, "decay", 0.11).max(0.001);
    let sustain = field(note, "sustain", 0.55).clamp(0., 1.);
    let release = field(note, "release", 0.18).max(0.001);
    let pan = (field(note, "pan", 0.).clamp(-1., 1.) + 1.) * PI / 4.;
    let mut seed = (index(start) as u32).wrapping_add(1);
    let mut low = 0.;
    for (i, frame) in track[index(start)..]
        .iter_mut()
        .take(index(duration + release))
        .enumerate()
    {
        let t = seconds(i);
        let phase = (t * hz).fract();
        let wave = match voice {
            "sine" => (2. * PI * phase).sin(),
            // Exponentially decaying partials keep the attack brighter than the tail.
            "pluck" => {
                let angle = 2. * PI * phase;
                (angle.sin() * 0.65 * (-4. * t).exp()
                    + (2. * angle).sin() * 0.24 * (-10. * t).exp()
                    + (3. * angle).sin() * 0.11 * (-19. * t).exp())
                    * (1. - (-800. * t).exp())
            }
            // Integrate the falling frequency so phase stays continuous.
            "kick" => (2. * PI * hz * (t + 0.05 * (1. - (-60. * t).exp()))).sin() * (-13. * t).exp(),
            "triangle" => 4. * (phase - 0.5).abs() - 1.,
            "saw" => {
                low += 0.17 * (2. * phase - 1. - low);
                low
            }
            "noise" => {
                seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                low += 0.3 * (seed as f64 / u32::MAX as f64 * 2. - 1. - low);
                low
            }
            _ => return Err(Error::other("Choose sine, triangle, saw, pluck, kick or noise.")),
        };
        let envelope = if t < attack {
            t / attack
        } else {
            sustain + (1. - sustain) * (1. - (t - attack) / decay).max(0.)
        };
        let x = wave * level * envelope * (1. - (t - duration).max(0.) / release).max(0.);
        frame[0] += (x * pan.cos()) as f32;
        frame[1] += (x * pan.sin()) as f32;
    }
    Ok(())
}

fn plate(track: &mut [Frame], wet: f32) {
    if wet == 0. {
        return;
    }
    for ch in 0..2 {
        let mut delays = [1423, 1601, 1867, 1999].map(|n| vec![0_f32; n + ch * 47]);
        let mut diffuse = vec![0.; 241 + ch * 16];
        for (i, frame) in track.iter_mut().enumerate() {
            let mut sum = 0.;
            for line in &mut delays {
                let k = i % line.len();
                sum += line[k] * 0.25;
                line[k] = frame[ch] + 0.64 * line[k];
            }
            let j = i % diffuse.len();
            let out = diffuse[j] - 0.5 * sum;
            diffuse[j] = sum + 0.5 * out;
            frame[ch] += wet * out;
        }
    }
}

fn notes<'a>(doc: &'a Value, key: &str) -> &'a [Value] {
    doc[key].as_array().map_or(&[], Vec::as_slice)
}

/// Notes use beats. Hits use named marks in seconds. Chords are arrays of MIDI pitches.
fn music(doc: &Value) -> Result<Track> {
    let duration = field(doc, "seconds", 0.);
    let bpm = field(doc, "bpm", 120.);
    if !(0.4..=600.).contains(&duration) || !(20.0..=300.).contains(&bpm) {
        return Err(Error::other(
            "Choose a score length from 0.4 to 600 seconds and a tempo from 20 to 300.",
        ));
    }
    let mut track = vec![[0.; 2]; index(duration)];
    let beat = 60. / bpm;
    for section in std::iter::once(doc).chain(notes(doc, "sections")) {
        let offset = field(section, "beat", 0.);
        for n in notes(section, "notes") {
            play(
                &mut track,
                n,
                (offset + field(n, "beat", 0.)) * beat,
                field(n, "beats", 1.) * beat,
            )?;
        }
        for (i, chord) in notes(section, "chords").iter().enumerate() {
            let span = field(section, "chord_beats", 4.);
            for pitch in chord
                .as_array()
                .ok_or_else(|| Error::other("Give each chord as a list of pitches."))?
            {
                let midi = pitch.as_u64().ok_or_else(|| Error::other("Use whole MIDI pitches."))?;
                play(
                    &mut track,
                    &serde_json::json!({"midi":midi,"gain":0.085,"attack":0.06,"release":0.35}),
                    (offset + i as f64 * span) * beat,
                    span * beat,
                )?;
            }
        }
    }
    finish(&mut track, doc);
    Ok(track)
}

fn effects(doc: &Value, len: usize) -> Result<Track> {
    let mut track = vec![[0.; 2]; len];
    for hit in notes(doc, "hits") {
        let mark = hit["mark"]
            .as_str()
            .ok_or_else(|| Error::other("Name the mark for this hit."))?;
        let at = doc["marks"][mark]
            .as_f64()
            .ok_or_else(|| Error::other("The hit names a missing mark."))?;
        play(
            &mut track,
            hit,
            at + field(hit, "offset", 0.),
            field(hit, "seconds", 0.08),
        )?;
    }
    finish(&mut track, doc);
    Ok(track)
}

fn finish(track: &mut [Frame], doc: &Value) {
    plate(track, field(doc, "reverb", 0.15).clamp(0., 1.) as f32);
    let len = track.len();
    for (i, s) in track.iter_mut().rev().take((RATE / 20).min(len)).enumerate() {
        for x in s {
            *x *= i as f32 / (RATE / 20) as f32;
        }
    }
}

pub fn wav(mut out: impl Write, track: &[Frame]) -> Result<()> {
    let bytes = u32::try_from(track.len() * 6 + 36).map_err(|_| Error::other("The WAV file is too long."))?;
    out.write_all(b"RIFF")?;
    out.write_all(&bytes.to_le_bytes())?;
    out.write_all(b"WAVEfmt \x10\0\0\0\x01\0\x02\0")?;
    out.write_all(&(RATE as u32).to_le_bytes())?;
    out.write_all(&((RATE * 6) as u32).to_le_bytes())?;
    out.write_all(b"\x06\0\x18\0data")?;
    out.write_all(&(bytes - 36).to_le_bytes())?;
    for &x in track.iter().flatten() {
        let value = (x.clamp(-1., 1.) * 8388607.).round() as i32;
        out.write_all(&value.to_le_bytes()[..3])?;
    }
    Ok(())
}

fn stamp(ms: usize) -> String {
    format!(
        "{:02}:{:02}:{:02},{:03}",
        ms / 3600000,
        ms / 60000 % 60,
        ms / 1000 % 60,
        ms % 1000
    )
}

pub struct Score {
    pub music: Track,
    pub effects: Track,
    pub mix: Track,
    pub levels: Levels,
}

pub fn score(doc: &Value) -> Result<Score> {
    let music = music(doc)?;
    let effects = effects(doc, music.len())?;
    let mut mix = music.clone();
    for (x, y) in mix.iter_mut().flatten().zip(effects.iter().flatten()) {
        *x += y;
    }
    let levels = master(&mut mix)?;
    Ok(Score { music, effects, mix, levels })
}

/// Write into a new folder only.
pub fn deliver(folder: &Path, doc: &Value) -> Result<Levels> {
    let score = score(doc)?;
    std::fs::create_dir(folder)?;
    let save = |name: &str, track: &[Frame]| -> Result<()> {
        let mut file = std::io::BufWriter::new(std::fs::File::create_new(folder.join(name))?);
        wav(&mut file, track)?;
        file.flush()
    };
    save("music.wav", &score.music)?;
    save("effects.wav", &score.effects)?;
    save("mix.wav", &score.mix)?;
    let mut chapters = doc["marks"]
        .as_object()
        .into_iter()
        .flatten()
        .filter_map(|(name, t)| t.as_f64().map(|s| ((s * 1000.).round() as usize, name)))
        .collect::<Vec<_>>();
    chapters.sort();
    let mut file = std::fs::File::create_new(folder.join("chapters.txt"))?;
    for (ms, name) in chapters {
        writeln!(file, "{} {name}", stamp(ms))?;
    }
    Ok(score.levels)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn three_mixes_meet_both_targets() {
        for (freq, level) in [(1000., 0.2), (90., 0.05), (7000., 0.96)] {
            let mut signal = (0..RATE)
                .map(|i| [(level * (2. * PI * freq * seconds(i)).sin()) as f32; 2])
                .collect::<Track>();
            if freq == 1000. {
                assert!((integrated(&signal) + 14.).abs() < 0.1);
            }
            if freq == 90. {
                signal[RATE / 2] = [1.5, -1.5];
            }
            let levels = master(&mut signal).unwrap();
            assert!((levels.lufs + 14.).abs() < 0.5 && levels.peak <= -1., "{levels:?}");
        }
        assert!(master(&mut vec![[0.; 2]; RATE]).is_err());
        assert!(master(&mut [[f32::NAN; 2]]).is_err());
    }

    #[test]
    fn score_tracks_marks_and_writes_stereo() {
        let doc = json!({"seconds":1,"sections":[{"chords":[[48,55,64]],"notes":[{"voice":"saw"},{"voice":"triangle"}]}],
            "marks":{"go":0.5},"hits":[{"mark":"go","voice":"noise"}]});
        let out = score(&doc).unwrap();
        assert_eq!(out.mix.len(), RATE);
        assert!(out.effects[..RATE / 2].iter().flatten().all(|x| *x == 0.));
        assert!(out.effects[RATE / 2..].iter().flatten().any(|x| *x != 0.));
        let mut bytes = vec![];
        wav(&mut bytes, &out.mix).unwrap();
        assert_eq!(bytes.len(), 44 + 6 * RATE);
        assert_eq!(&bytes[36..40], b"data");
        assert_eq!(&bytes[24..28], &48000_u32.to_le_bytes());
        assert!(score(&json!({"seconds":1,"hits":[{"mark":"absent"}]})).is_err());
        assert!(score(&json!({"seconds":1,"notes":[{"midi":128}]})).is_err());
    }

    #[test]
    fn first_and_last_hits_use_absolute_sample_time() {
        let last = 179.913;
        let doc = json!({"marks":{"first":0.0,"last":last},"hits":[{"mark":"first"},{"mark":"last"}],"reverb":0});
        let track = effects(&doc, 180 * RATE).unwrap();
        for time in [0., last] {
            let at = index(time);
            let onset = track[at..].iter().position(|s| s[0] != 0.).unwrap();
            assert!(onset < RATE / 60);
            if at > 0 {
                assert_eq!(track[at - 1], [0.; 2]);
            }
        }
    }
}
