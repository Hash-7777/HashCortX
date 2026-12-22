// ==============================================================
// What a cell holds, as words
//
// A cell is shown on one line, and the same words written back mean the same
// cell: a date as 2026-12-22, a percentage as 12.5%, a formula with its =.
// A text that would read as something else, such as "0123" or "TRUE", stands
// in quotation marks, so what is a text stays one.
// ==============================================================

use super::formula;

/// A line break inside a cell or a paragraph, on a line of its own meaning one cell or paragraph.
pub const BREAK: char = '↵';

#[derive(Clone, Debug, PartialEq)]
pub enum Val {
    Nothing,
    Num(f64),
    Text(String),
    Bool(bool),
    Error(String),
}

/// What a line says a cell is to hold.
#[derive(Clone, Debug, PartialEq)]
pub enum Given {
    Nothing,
    Num(f64),
    Percent(f64),
    /// Days since the workbook's first day, and whether a time of day is named.
    Date(f64, bool),
    Time(f64),
    Bool(bool),
    Error(String),
    Text(String),
    Formula(String),
}

/// How a cell shows a number.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Look {
    Plain,
    Percent,
    Date,
    DateTime,
    Time,
    /// Shown as it was typed.
    Text,
}

/// The look a number format gives, from its number and, for one of the workbook's own, its code.
pub fn look(id: u32, code: Option<&str>) -> Look {
    let Some(code) = code else {
        return match id {
            9 | 10 => Look::Percent,
            14..=17 | 27..=31 | 36 | 50..=54 | 57 | 58 => Look::Date,
            18..=21 | 32..=35 | 55 | 56 => Look::Time,
            22 => Look::DateTime,
            49 => Look::Text,
            _ => Look::Plain,
        };
    };
    let mut plain = String::new();
    let mut cs = code.chars();
    let mut lasting = false;
    while let Some(c) = cs.next() {
        match c {
            '"' => while cs.next().is_some_and(|c| c != '"') {},
            '\\' | '_' | '*' => {
                cs.next();
            }
            '[' => {
                let inner: String = cs.by_ref().take_while(|c| *c != ']').collect::<String>().to_lowercase();
                // `[h]` counts hours past a day: a length of time, not a time of day.
                lasting |= !inner.is_empty() && (inner.chars().all(|c| c == 'h') || inner.chars().all(|c| c == 'm') || inner.chars().all(|c| c == 's'));
            }
            ';' => break,
            c => plain.push(c.to_ascii_lowercase()),
        }
    }
    let clock = plain.contains("am/pm") || plain.contains("a/p");
    let p = plain.replace("am/pm", "").replace("a/p", "").replace("general", "");
    if p.trim() == "@" {
        return Look::Text;
    }
    if p.contains('%') {
        return Look::Percent;
    }
    if lasting {
        return Look::Plain;
    }
    let time = clock || p.contains('h') || p.contains('s');
    let date = p.contains('y') || p.contains('d') || (p.contains('m') && !time);
    match (date, time) {
        (true, true) => Look::DateTime,
        (true, false) => Look::Date,
        (false, true) => Look::Time,
        _ => Look::Plain,
    }
}

/// A number with the 15 digits Excel shows, without the noise past them.
pub fn number(v: f64) -> String {
    if !v.is_finite() {
        return "0".into();
    }
    let r: f64 = format!("{v:.14e}").parse().unwrap_or(v);
    stored(if r == 0.0 { 0.0 } else { r })
}

/// A number as the file keeps it, exactly.
pub fn stored(v: f64) -> String {
    let a = v.abs();
    if a != 0.0 && !(1e-7..1e15).contains(&a) {
        format!("{v:E}")
    } else {
        format!("{v}")
    }
}

const DAY: f64 = 86_400.0;
/// Days between the two first days Excel counts from.
const LATER_START: i64 = 1462;

/// Days from 1970-01-01 to a date, and back.
fn days_of(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468
}
fn date_of(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(m <= 2), m, doy - (153 * mp + 2) / 5 + 1)
}

/// A number of days as a date, or None where Excel's count and the calendar disagree (before March 1900).
fn as_date(v: f64, later: bool) -> Option<String> {
    let v = if later { v + LATER_START as f64 } else { v };
    let secs = (v * DAY).round();
    let day = (secs / DAY).floor();
    if !(61.0..2_958_466.0).contains(&day) {
        return None;
    }
    let (y, m, d) = date_of(day as i64 - 25_569);
    let left = secs - day * DAY;
    Some(if left == 0.0 { format!("{y:04}-{m:02}-{d:02}") } else { format!("{y:04}-{m:02}-{d:02} {}", clock(left as u32)) })
}

fn clock(secs: u32) -> String {
    let (h, m, s) = (secs / 3600, secs / 60 % 60, secs % 60);
    if s == 0 { format!("{h:02}:{m:02}") } else { format!("{h:02}:{m:02}:{s:02}") }
}

fn read_clock(s: &str) -> Option<f64> {
    let p: Vec<&str> = s.split(':').collect();
    if !(2..=3).contains(&p.len()) || p.iter().enumerate().any(|(i, x)| x.is_empty() || x.len() > 2 || (i > 0 && x.len() != 2) || !x.bytes().all(|b| b.is_ascii_digit())) {
        return None;
    }
    let n: Vec<u32> = p.iter().filter_map(|x| x.parse().ok()).collect();
    let (h, m, sec) = (n[0], n[1], n.get(2).copied().unwrap_or(0));
    (h < 24 && m < 60 && sec < 60).then(|| f64::from(h * 3600 + m * 60 + sec) / DAY)
}

fn read_date(s: &str, later: bool) -> Option<(f64, bool)> {
    let (date, time) = match s.split_once([' ', 'T']) {
        Some((d, t)) => (d, Some(read_clock(t)?)),
        None => (s, None),
    };
    let b = date.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' || !date.bytes().enumerate().all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit()) {
        return None;
    }
    let (y, m, d): (i64, i64, i64) = (date[..4].parse().ok()?, date[5..7].parse().ok()?, date[8..].parse().ok()?);
    let days = days_of(y, m, d);
    if date_of(days) != (y, m, d) {
        return None;
    }
    let v = days + 25_569 - if later { LATER_START } else { 0 };
    (v >= if later { 0 } else { 61 }).then(|| (v as f64 + time.unwrap_or(0.0), time.is_some()))
}

/// A plain number as a person types one, commas between thousands allowed.
fn read_number(s: &str) -> Option<f64> {
    let body = s.strip_prefix('-').unwrap_or(s);
    let (mant, exp) = match body.find(['e', 'E']) {
        Some(i) => (&body[..i], Some(&body[i + 1..])),
        None => (body, None),
    };
    let (whole, part) = match mant.split_once('.') {
        Some((w, p)) => (w, Some(p)),
        None => (mant, None),
    };
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let whole = if whole.contains(',') {
        let g: Vec<&str> = whole.split(',').collect();
        if g[0].is_empty() || g[0].len() > 3 || !digits(g[0]) || g[1..].iter().any(|x| x.len() != 3 || !digits(x)) {
            return None;
        }
        g.concat()
    } else {
        whole.to_string()
    };
    // ".5" has nothing before its point.
    let begins = digits(&whole) || (whole.is_empty() && part.is_some());
    if !begins || (whole.len() > 1 && whole.starts_with('0')) || part.is_some_and(|p| !digits(p)) {
        return None;
    }
    // A longer one is a number on a card or an account: as a number it would lose its last digits.
    if whole.len() > 15 && exp.is_none() {
        return None;
    }
    if exp.is_some_and(|e| !digits(e.strip_prefix(['-', '+']).unwrap_or(e))) {
        return None;
    }
    let text = format!("{}{}.{}{}", if s.starts_with('-') { "-" } else { "" }, if whole.is_empty() { "0" } else { &whole }, part.unwrap_or("0"), exp.map(|e| format!("e{e}")).unwrap_or_default());
    text.parse::<f64>().ok().filter(|v| v.is_finite())
}

/// What a line's words say the cell is to hold. `later` for a workbook that counts its days from 1904.
pub fn given(s: &str, later: bool) -> Given {
    let s = s.trim();
    if s.is_empty() {
        return Given::Nothing;
    }
    if s.len() > 1 && s.starts_with('"') && s.ends_with('"') {
        return Given::Text(s[1..s.len() - 1].replace(BREAK, "\n"));
    }
    if s.len() > 1 && s.starts_with('=') {
        return Given::Formula(bare(s)[1..].trim().to_string());
    }
    if s == "TRUE" || s == "FALSE" {
        return Given::Bool(s == "TRUE");
    }
    if formula::is_error(s) {
        return Given::Error(s.to_string());
    }
    if let Some(v) = read_number(s) {
        return Given::Num(v);
    }
    if let Some(v) = s.strip_suffix('%').and_then(read_number) {
        return Given::Percent(format!("{:.14e}", v / 100.0).parse().unwrap_or(v / 100.0));
    }
    if let Some((v, time)) = read_date(s, later) {
        return Given::Date(v, time);
    }
    if let Some(v) = read_clock(s) {
        return Given::Time(v);
    }
    Given::Text(s.replace(BREAK, "\n"))
}

/// A cell's value as its line shows it.
pub fn shown(v: &Val, look: Look, later: bool) -> String {
    match v {
        Val::Nothing => String::new(),
        Val::Bool(b) => if *b { "TRUE" } else { "FALSE" }.into(),
        Val::Error(e) => e.clone(),
        Val::Num(n) => match look {
            Look::Percent => format!("{}%", number(n * 100.0)),
            Look::Time if (0.0..1.0).contains(n) && (n * DAY).round() < DAY => clock((n * DAY).round() as u32),
            Look::Date | Look::DateTime | Look::Time => as_date(*n, later).unwrap_or_else(|| number(*n)),
            _ => number(*n),
        },
        Val::Text(t) => {
            let t = t.replace("_x000D_", "").replace("\r\n", "\n").replace('\r', "\n");
            let line = t.replace('\n', &BREAK.to_string());
            // One made of digits is marked too, though it would read back the same: it looks like a number and is not one.
            if t.trim() == t && t.parse::<f64>().is_err() && !t.is_empty() && given(&line, later) == Given::Text(t) { line } else { format!("\"{line}\"") }
        }
    }
}

/// A formula's line without the result shown after it.
pub fn bare(s: &str) -> &str {
    if s.starts_with('=') && s.ends_with(')') {
        if let Some(i) = s.rfind(" (= ") {
            return s[..i].trim_end();
        }
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_a_cell_holds_reads_back_as_the_same() {
        for later in [false, true] {
            for t in ["Rent", "0123", "1200", "1,200", "TRUE", "2026-12-22", "9:30", "25%", "=A1", "#N/A", " lead", "", "\"quoted\"", "two\nlines", "1.2.3", "-", "1e5", "4111111111111111", "50 %", "-5"] {
                assert_eq!(given(&shown(&Val::Text(t.into()), Look::Plain, later), later), Given::Text(t.into()), "{t:?}");
            }
            for v in [0.0, 1200.0, -0.25, 1234567.891, 1e-9, 2.5e20, 0.1 + 0.2] {
                match given(&shown(&Val::Num(v), Look::Plain, later), later) {
                    Given::Num(b) => assert!((v - b).abs() <= v.abs() * 1e-14, "{v} {b}"),
                    g => panic!("{v}: {g:?}"),
                }
            }
        }
        assert_eq!(shown(&Val::Text("0123".into()), Look::Plain, false), "\"0123\"");
        assert_eq!(shown(&Val::Text("Rent".into()), Look::Plain, false), "Rent");
        assert_eq!(shown(&Val::Num(0.1 + 0.2), Look::Plain, false), "0.3");
    }

    #[test]
    fn dates_times_and_percentages_are_shown_as_a_person_writes_them() {
        assert_eq!(shown(&Val::Num(46_378.0), Look::Date, false), "2026-12-22");
        assert_eq!(given("2026-12-22", false), Given::Date(46_378.0, false));
        assert_eq!(given("2026-12-22 09:30", false), Given::Date(46_378.0 + 9.5 / 24.0, true));
        assert_eq!(given("2026-02-30", false), Given::Text("2026-02-30".into()));
        assert_eq!(shown(&Val::Num(46_378.0 - 1462.0), Look::Date, true), "2026-12-22");
        assert_eq!(shown(&Val::Num(0.395_833_333_333_333), Look::Time, false), "09:30");
        assert_eq!(shown(&Val::Num(0.125), Look::Percent, false), "12.5%");
        assert_eq!(given("12.5%", false), Given::Percent(0.125));
        assert_eq!(shown(&Val::Num(59.0), Look::Date, false), "59");
        for d in [61, 25_569, 36_585, 46_378, 73_050, 2_958_465] {
            let s = as_date(f64::from(d), false).unwrap();
            assert_eq!(read_date(&s, false).unwrap().0, f64::from(d), "{s}");
        }
    }

    #[test]
    fn a_number_format_says_how_a_number_looks() {
        for (code, want) in [
            ("yyyy-mm-dd", Look::Date), ("d mmm yyyy h:mm", Look::DateTime), ("h:mm AM/PM", Look::Time), ("[h]:mm", Look::Plain), ("0.0%", Look::Percent),
            ("#,##0.00 \"days\"", Look::Plain), ("_-* #,##0.00\\ \"€\"_-", Look::Plain), ("[Red]0.00", Look::Plain), ("@", Look::Text), ("General", Look::Plain),
            ("[$-409]mmmm d, yyyy;@", Look::Date), ("mmm-yy", Look::Date),
        ] {
            assert_eq!(look(170, Some(code)), want, "{code}");
        }
        assert_eq!(look(14, None), Look::Date);
        assert_eq!(look(0, None), Look::Plain);
    }

    #[test]
    fn a_result_after_a_formula_is_not_part_of_it() {
        assert_eq!(bare("=SUM(B2:B4) (= 3750)"), "=SUM(B2:B4)");
        assert_eq!(bare("=SUM(B2:B4)"), "=SUM(B2:B4)");
        assert_eq!(given("=SUM(B2:B4) (= 3750)", false), Given::Formula("SUM(B2:B4)".into()));
        assert_eq!(bare("note (= 3)"), "note (= 3)");
    }
}
