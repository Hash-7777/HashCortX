// ==============================================================
// An Excel workbook as lines, and lines back into it
//
// Each cell is a line, `B2: 1200`, under its sheet's name; with several
// sheets each line names its own, `Costs!B2: 1200`, so a line read on its
// own cannot be taken for another sheet's. A changed line changes that cell,
// a new line fills one, a line taken away empties one, and a new `=== Name
// ===` adds a sheet. Everything not named by a changed line stays as it is
// in the file: looks, widths, charts, pictures, macros.
//
// What would leave a workbook Excel has to repair, or would go round a lock
// the person set, is refused with the reason: a broken formula, a cell
// hidden under a merged one, one cell of a formula that fills many, a cell
// of a protected sheet.
//
// Before the new file is handed back it is read again from its bytes, and
// every cell compared: the changed ones hold what was asked, and every other
// one what it held.
// ==============================================================

use std::collections::{BTreeMap, BTreeSet, HashMap};

use super::book::{id_of, local, Book, Cell, Formula, Grid};
use super::calc;
use super::formula::{self, named, Place};
use super::pack::Pack;
use super::parts::{join, part_with, with_attr};
use super::values::{bare, given, shown, stored, Given, Look, Val};
use super::xml::{self, escape, Edits, Kind};
use super::Done;

/// The most cells changed at once, and the most text a workbook is shown as.
const MOST_CHANGED: usize = 20_000;
const MOST_SHOWN: usize = 12 * 1024 * 1024;

/// A cell: sheet, row, column.
type At = (usize, u32, u32);

/// A sheet's name as a line writes it before `!`.
fn before_mark(name: &str) -> String {
    let plain = name.chars().next().is_some_and(|c| c.is_alphabetic() || c == '_') && name.chars().all(|c| c.is_alphanumeric() || c == '_') && formula::cell(name).is_none();
    if plain { name.to_string() } else { format!("'{}'", name.replace('\'', "''")) }
}

fn heading(name: &str, note: &str) -> String {
    format!("=== {name} ==={note}")
}

/// What a cell's line says after its name.
fn line_of(b: &Book, c: &Cell) -> String {
    let look = b.style(c.style).look;
    match &c.formula {
        Some(f) => {
            let text = if f.text.is_empty() { "(a formula this app does not read)".to_string() } else { formula::shown(&f.text) };
            let line = format!("={}", text.replace(['\n', '\r'], " "));
            match &c.val {
                Val::Nothing => line,
                v => format!("{line} (= {})", shown(v, look, b.later).trim_matches('"')),
            }
        }
        None => shown(&c.val, look, b.later),
    }
}

/// Whether a cell has a line: one that only has a look does not.
fn has_line(c: &Cell) -> bool {
    c.formula.is_some() || c.val != Val::Nothing
}

fn note_of(b: &Book, i: usize) -> &'static str {
    match (&b.sheets[i].part, b.sheets[i].hidden) {
        (None, _) => " (a chart)",
        (_, true) => " (hidden)",
        _ => "",
    }
}

pub fn view(pack: Pack) -> Result<String, String> {
    view_of(&Book::load(pack)?)
}

fn view_of(b: &Book) -> Result<String, String> {
    let several = b.sheets.len() > 1;
    let mut out = String::new();
    for (i, s) in b.sheets.iter().enumerate() {
        out.push_str(&heading(&s.name, note_of(b, i)));
        out.push('\n');
        let before = if several { format!("{}!", before_mark(&s.name)) } else { String::new() };
        for c in s.grid.iter().flat_map(|g| g.cells.values()).filter(|c| has_line(c)) {
            out.push_str(&format!("{before}{}: {}\n", named(c.row, c.col), line_of(b, c)));
            if out.len() > MOST_SHOWN {
                return Err("The workbook is too large to show here.".into());
            }
        }
    }
    Ok(out)
}

/// The cells the lines name, and the sheets they add.
struct Asked {
    cells: BTreeMap<At, String>,
    new_sheets: Vec<String>,
}

fn asked(b: &Book, now: &str) -> Result<Asked, String> {
    let mut names: Vec<String> = b.sheets.iter().map(|s| s.name.clone()).collect();
    let mut seen = BTreeSet::new();
    let mut new_sheets = Vec::new();
    let mut cells = BTreeMap::new();
    let mut sheet: Option<usize> = None;
    let several = names.len() > 1;
    for (n, line) in now.lines().enumerate() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let bad = |why: &str| Err(format!("Line {} cannot be read: \"{}\". {why}", n + 1, line.chars().take(60).collect::<String>()));
        if let Some(name) = line.strip_prefix("=== ").and_then(|r| r.rfind(" ===").map(|i| &r[..i])) {
            let i = match names.iter().position(|x| x == name) {
                Some(i) => i,
                None => {
                    if let Err(why) = sheet_name(name, &names) {
                        return bad(&why);
                    }
                    names.push(name.to_string());
                    new_sheets.push(name.to_string());
                    names.len() - 1
                }
            };
            if !seen.insert(i) {
                return bad("That sheet's name is there twice.");
            }
            sheet = Some(i);
            continue;
        }
        let how = "Each line is a cell and what it holds, such as B2: 1200. A line break inside a cell is written ↵.";
        let Some((place, rest)) = split(line) else { return bad(how) };
        let (on, name) = match &place {
            (Some(s), c) => match names.iter().position(|x| x.to_lowercase() == s.to_lowercase()) {
                Some(i) => (i, c),
                None => return bad(&format!("The workbook has no sheet named {s}. To add one, write a line === {s} === first.")),
            },
            (None, c) => match sheet {
                // With several sheets every line shown names its own; one that does not is a guess.
                Some(i) if i >= b.sheets.len() || !several => (i, c),
                _ => return bad(&format!("This workbook has several sheets, so write the sheet before the cell, such as {}!{c}: 1200.", before_mark(&names[sheet.unwrap_or(0)]))),
            },
        };
        let Some((row, col)) = formula::cell(name) else { return bad(how) };
        if cells.insert((on, row, col), rest.to_string()).is_some() {
            return bad("That cell is there twice.");
        }
    }
    if let Some(i) = (0..b.sheets.len()).find(|i| !seen.contains(i)) {
        return Err(format!("The line {} is gone. A sheet cannot be removed or renamed here: put the line back, or ask the person to do it in Excel.", heading(&b.sheets[i].name, "")));
    }
    Ok(Asked { cells, new_sheets })
}

/// `'My Sheet'!B2: words` as its sheet, its cell and its words.
fn split(line: &str) -> Option<((Option<String>, String), &str)> {
    let (sheet, rest) = if let Some(r) = line.strip_prefix('\'') {
        let mut name = String::new();
        let mut at = 0;
        loop {
            let i = r[at..].find('\'')? + at;
            name.push_str(&r[at..i]);
            if r[i + 1..].starts_with('\'') {
                name.push('\'');
                at = i + 2;
            } else {
                break (Some(name), r[i + 1..].strip_prefix('!')?);
            }
        }
    } else {
        let colon = line.find(':')?;
        match line[..colon].rfind('!') {
            Some(i) => (Some(line[..i].to_string()), &line[i + 1..]),
            None => (None, line),
        }
    };
    let (cell, words) = rest.split_once(':')?;
    formula::cell(cell.trim()).map(|_| ((sheet, cell.trim().to_string()), words.trim()))
}

fn sheet_name(name: &str, names: &[String]) -> Result<(), String> {
    if name.is_empty() || name.chars().count() > 31 || name.contains(['[', ']', ':', '*', '?', '/', '\\']) || name.starts_with('\'') || name.ends_with('\'') {
        return Err("A sheet's name has at most 31 letters and none of [ ] : * ? / \\.".into());
    }
    if names.iter().any(|n| n.to_lowercase() == name.to_lowercase()) {
        return Err("A sheet of that name is there already.".into());
    }
    Ok(())
}

/// `was` with the lines of `now`: the new file, what it now shows, and anything worth saying.
pub fn change(bytes: Vec<u8>, was: &str, now: &str) -> Result<Done, String> {
    let mut b = Book::load(Pack::open(bytes)?)?;
    if view_of(&b)? != was {
        return Err(super::MOVED_ON.into());
    }
    if b.pack.names().iter().any(|n| n.starts_with("_xmlsignatures/")) {
        return Err(super::SIGNED.into());
    }
    let ask = asked(&b, now)?;
    let mut changes: BTreeMap<At, Given> = BTreeMap::new();
    for (at, words) in &ask.cells {
        let same = b.cell(at.0, at.1, at.2).filter(|c| has_line(c)).is_some_and(|c| bare(&line_of(&b, c)) == bare(words));
        if !same {
            changes.insert(*at, given(words, b.later));
        }
    }
    for (i, c) in b.cells().filter(|(_, c)| has_line(c)) {
        if !ask.cells.contains_key(&(i, c.row, c.col)) {
            changes.insert((i, c.row, c.col), Given::Nothing);
        }
    }
    changes.retain(|at, g| *g != Given::Nothing || b.cell(at.0, at.1, at.2).is_some_and(has_line));
    if changes.is_empty() && ask.new_sheets.is_empty() {
        return Err("Nothing in the workbook would change.".into());
    }
    if changes.len() > MOST_CHANGED {
        return Err(format!("That changes {} cells at once, and at most {MOST_CHANGED} are changed together.", changes.len()));
    }
    let old: BTreeMap<At, String> = b.cells().filter(|(_, c)| has_line(c)).map(|(i, c)| ((i, c.row, c.col), bare(&line_of(&b, c)).to_string())).collect();
    let mut notes = Vec::new();

    for name in &ask.new_sheets {
        add_sheet(&mut b, name)?;
    }
    let sheet_names: Vec<String> = b.sheets.iter().map(|s| s.name.clone()).collect();
    let mut known: Vec<String> = b.names.iter().map(|n| n.0.clone()).collect();
    known.extend(b.sheets.iter().filter_map(|s| s.grid.as_ref()).flat_map(|g| g.tables.iter().map(|t| t.name.clone())));
    for (at, g) in changes.iter_mut() {
        if let Given::Formula(f) = g {
            *f = formula::ready(f, &sheet_names, &known).map_err(|why| format!("{}: the formula ={f} was not written: {why}.", place_name(&b, *at)))?;
        }
    }

    let mut looks = Looks { text: match &b.styles_part { Some(p) => Some(b.pack.text(p)?), None => None }, added: Vec::new(), made: HashMap::new(), count: b.styles.len() as u32 };
    let mut formulas_moved = false;
    for i in 0..b.sheets.len() {
        let mine: BTreeMap<(u32, u32), &Given> = changes.range((i, 0, 0)..=(i, u32::MAX, u32::MAX)).map(|(at, g)| ((at.1, at.2), g)).collect();
        if mine.is_empty() {
            continue;
        }
        formulas_moved |= mine.iter().any(|(at, g)| matches!(g, Given::Formula(_)) || b.cell(i, at.0, at.1).is_some_and(|c| c.formula.is_some()));
        allowed(&b, i, &mine)?;
        for (part, text) in table_edits(&b, i, &mine, &mut notes)? {
            b.pack.put(&part, text.into_bytes());
        }
        let text = sheet_edits(&b, i, &mine, &mut looks)?;
        let part = b.sheets[i].part.clone().unwrap_or_default();
        b.pack.put(&part, text.into_bytes());
    }
    if !looks.added.is_empty() {
        if let (Some(part), Some(text)) = (b.styles_part.clone(), looks.written()?) {
            b.pack.put(&part, text.into_bytes());
        }
    }
    // The order formulas are worked out in is Excel's own note: without it Excel makes it again, and a wrong one is a damaged file.
    if formulas_moved {
        if let Some(part) = b.rels.iter().find(|r| r.is("calcChain")).and_then(|r| r.part.clone()).filter(|p| b.pack.has(p)) {
            let from = b.part.clone();
            part_with(&mut b.pack, &from, &part)?;
        }
    }

    // Results: worked out here where that is certain, and always by Excel as it opens the file.
    let mut next = Book::load(b.pack)?;
    if next.cells().any(|(_, c)| c.formula.is_some()) {
        ask_to_work_out(&mut next)?;
        let changed: Vec<At> = changes.keys().copied().collect();
        let results = calc::results(&next, &changed);
        let blank = results.iter().filter(|r| r.1.is_none()).count();
        if blank > 0 {
            notes.push(format!("{blank} formula result{} will be worked out when the file is opened in Excel, not before", if blank == 1 { "" } else { "s" }));
        }
        write_results(&mut next, results)?;
    }
    if next.pack.names().iter().any(|n| n.contains("pivotCache/")) {
        notes.push("a pivot table in this workbook shows the old numbers until it is refreshed in Excel".into());
    }
    next.pack.sound()?;
    let out = next.pack.write()?;

    // Read again from the bytes: nothing is handed back that does not hold what was asked, and all else as it was.
    let made = Book::load(Pack::open(out.clone())?)?;
    check(&made, &old, &changes, &sheet_names)?;
    let text = view_of(&made)?;
    Ok(Done { bytes: out, text, notes, count: changes.len(), what: "cell" })
}

fn place_name(b: &Book, at: At) -> String {
    let cell = named(at.1, at.2);
    if b.sheets.len() > 1 { format!("{}!{cell}", before_mark(&b.sheets[at.0].name)) } else { cell }
}

fn check(made: &Book, old: &BTreeMap<At, String>, changes: &BTreeMap<At, Given>, names: &[String]) -> Result<(), String> {
    let wrong = |at: At| Err(format!("The new file did not come out right at {}, so nothing was changed. This is a fault in the app, not in the request.", place_name(made, at)));
    if made.sheets.iter().map(|s| &s.name).ne(names.iter()) {
        return Err("The new file's sheets did not come out right, so nothing was changed. This is a fault in the app, not in the request.".into());
    }
    let new: BTreeMap<At, String> = made.cells().filter(|(_, c)| has_line(c)).map(|(i, c)| ((i, c.row, c.col), bare(&line_of(made, c)).to_string())).collect();
    for at in old.keys().chain(new.keys()).chain(changes.keys()) {
        let fine = match (changes.get(at), new.get(at)) {
            (None, now) => now == old.get(at),
            (Some(Given::Nothing), now) => now.is_none(),
            (Some(_), None) => false,
            (Some(want), Some(now)) => same_value(want, now, made.later),
        };
        if !fine {
            return wrong(*at);
        }
    }
    Ok(())
}

fn same_value(want: &Given, now: &str, later: bool) -> bool {
    let number = |g: &Given| match g {
        Given::Num(v) | Given::Percent(v) | Given::Date(v, _) | Given::Time(v) => Some(*v),
        _ => None,
    };
    let now = given(now, later);
    match (want, &now) {
        (Given::Formula(f), Given::Formula(n)) => formula::shown(f).replace(['\n', '\r'], " ") == *n,
        (Given::Text(a), Given::Text(b)) => a.replace("\r\n", "\n") == *b,
        // A time of day is shown to the second.
        _ => match (number(want), number(&now)) {
            (Some(a), Some(b)) => (a - b).abs() <= (a.abs() * 1e-12).max(if matches!(want, Given::Date(..) | Given::Time(_)) { 6e-6 } else { 0.0 }),
            _ => *want == now,
        },
    }
}

/// Whether these cells of a sheet may be written, or why not.
fn allowed(b: &Book, i: usize, mine: &BTreeMap<(u32, u32), &Given>) -> Result<(), String> {
    let name = |at: &(u32, u32)| place_name(b, (i, at.0, at.1));
    let Some(g) = &b.sheets[i].grid else {
        return Err(format!("{} is a chart, not a sheet of cells.", b.sheets[i].name));
    };
    if g.unplaced {
        return Err(format!("The sheet {} does not say where its cells are, so it cannot be changed safely here. Open it in Excel, save it, then try again.", b.sheets[i].name));
    }
    for (at, given) in mine {
        let cell = g.cells.get(at);
        if g.locked && b.style(cell.map_or(0, |c| c.style)).locked {
            return Err(format!("{} is locked: the person protected the sheet {}. Say so, and leave it to them to unlock it in Excel.", name(at), b.sheets[i].name));
        }
        if let Some(m) = g.merged.iter().find(|m| m.has(at.0, at.1) && (m.r1, m.c1) != *at) {
            if **given != Given::Nothing {
                return Err(format!("{} is hidden under the merged cell {}. Write to {} instead.", name(at), named(m.r1, m.c1), named(m.r1, m.c1)));
            }
        }
        if let Some(c) = g.cells.values().find(|c| c.formula.as_ref().is_some_and(|f| f.kind != "shared" && f.area.as_ref().is_some_and(|a| a.has(at.0, at.1)))) {
            return Err(format!("{} is part of the formula in {}, which fills several cells together, so it cannot be changed on its own here.", name(at), named(c.row, c.col)));
        }
        if let Given::Text(t) = given {
            if t.chars().count() > 32_767 {
                return Err(format!("{} would hold more text than Excel allows in a cell.", name(at)));
            }
        }
    }
    Ok(())
}

/// The looks new cells need that the workbook does not have yet: a cell's own with another way of showing its number.
struct Looks {
    text: Option<String>,
    added: Vec<String>,
    made: HashMap<(u32, u32), u32>,
    count: u32,
}

impl Looks {
    fn like(&mut self, style: u32, number_format: u32) -> Result<u32, String> {
        if let Some(s) = self.made.get(&(style, number_format)) {
            return Ok(*s);
        }
        let Some(text) = &self.text else { return Err("The workbook has no looks to give a date or a percentage, so write it as a plain number.".into()) };
        let list = xml::walk(text).find_map(|p| p.ok().filter(|p| p.kind == Kind::Open && local(p.name) == "cellXfs")).ok_or("The workbook's looks cannot be read.")?;
        let end = xml::close_of(text, &list)?.1;
        let mut found = None;
        let mut n = 0;
        for p in xml::Walk::from(&text[..end], list.end) {
            let p = p?;
            if local(p.name) == "xf" && matches!(p.kind, Kind::Open | Kind::Empty) {
                if n == style {
                    found = Some(p);
                    break;
                }
                n += 1;
            }
        }
        let p = found.ok_or("The workbook's looks cannot be read.")?;
        let whole = &text[p.start..xml::close_of(text, &p)?.0];
        let tag = with_attr(&with_attr(p.raw, "numFmtId", &number_format.to_string()), "applyNumberFormat", "1");
        self.added.push(format!("{tag}{}", &whole[p.raw.len()..]));
        let at = self.count;
        self.count += 1;
        self.made.insert((style, number_format), at);
        Ok(at)
    }

    fn written(&self) -> Result<Option<String>, String> {
        let Some(text) = &self.text else { return Ok(None) };
        let list = xml::walk(text).find_map(|p| p.ok().filter(|p| p.kind == Kind::Open && local(p.name) == "cellXfs")).ok_or("The workbook's looks cannot be read.")?;
        let end = xml::close_of(text, &list)?.1;
        let mut e = Edits::default();
        e.put(list.start, list.end, with_attr(list.raw, "count", &self.count.to_string()));
        e.put(end, end, self.added.concat());
        e.apply(text).map(Some)
    }
}

/// The look a cell that has none takes: that of the column above it where it runs on, or of its row or column.
fn look_for(b: &Book, g: &Grid, row: u32, col: u32, given: &Given) -> u32 {
    let above = |n: u32| row.checked_sub(n).and_then(|r| g.cells.get(&(r, col)));
    let kind = |c: &Cell| match (&c.formula, &c.val) {
        (None, Val::Text(_)) => 0,
        _ => 1,
    };
    let mine = u8::from(!matches!(given, Given::Text(_)));
    let fits = |s: u32| match given {
        Given::Date(..) | Given::Time(_) | Given::Formula(_) | Given::Text(_) => true,
        _ => matches!(b.style(s).look, Look::Plain | Look::Percent),
    };
    if let Some(one) = above(1).filter(|c| has_line(c)) {
        let runs_on = above(2).is_some_and(|two| two.style == one.style && has_line(two)) || (mine == 1 && kind(one) == 1);
        if runs_on && kind(one) == mine && fits(one.style) {
            return one.style;
        }
    }
    let row_look = g.rows.iter().find(|r| r.num == row).and_then(|r| r.style);
    let col_look = g.cols.iter().find(|(a, z, _)| (*a..=*z).contains(&col)).map(|c| c.2);
    row_look.or(col_look).filter(|s| fits(*s)).unwrap_or(0)
}

/// A cell as the file writes it, or nothing for one left without a look or a value.
fn written(b: &Book, g: &Grid, at: (u32, u32), given: &Given, looks: &mut Looks, name: &str) -> Result<String, String> {
    let here = g.cells.get(&at);
    let mut style = match here {
        Some(c) => c.style,
        None => look_for(b, g, at.0, at.1, given),
    };
    let look = b.style(style).look;
    let p = &g.prefix;
    let (kind, inner) = match given {
        Given::Nothing => ("", String::new()),
        Given::Num(v) => {
            match look {
                Look::Date | Look::DateTime => return Err(format!("{name} holds a date: write it as 2026-12-22.")),
                Look::Time => return Err(format!("{name} holds a time: write it as 14:30.")),
                Look::Percent if v.abs() > 1.0 && !matches!(here.map(|c| &c.val), Some(Val::Num(o)) if o.abs() > 1.0) => return Err(format!("{name} is a percentage: write {}% or {}.", stored(*v), super::values::number(v / 100.0))),
                _ => {}
            }
            ("", format!("<{p}v>{}</{p}v>", stored(*v)))
        }
        Given::Percent(v) => {
            if look != Look::Percent {
                style = looks.like(style, if (v * 100.0 - (v * 100.0).round()).abs() < 1e-9 { 9 } else { 10 })?;
            }
            ("", format!("<{p}v>{}</{p}v>", stored(*v)))
        }
        Given::Date(v, time) => {
            if !matches!(look, Look::Date | Look::DateTime) || (*time && look == Look::Date) {
                style = looks.like(style, if *time { 22 } else { 14 })?;
            }
            ("", format!("<{p}v>{}</{p}v>", stored(*v)))
        }
        Given::Time(v) => {
            if look != Look::Time {
                style = looks.like(style, 20)?;
            }
            ("", format!("<{p}v>{}</{p}v>", stored(*v)))
        }
        Given::Bool(v) => ("b", format!("<{p}v>{}</{p}v>", u8::from(*v))),
        Given::Error(e) => ("e", format!("<{p}v>{}</{p}v>", escape(e))),
        Given::Text(t) => ("inlineStr", format!("<{p}is><{p}t xml:space=\"preserve\">{}</{p}t></{p}is>", escape(t))),
        Given::Formula(f) => ("", format!("<{p}f>{}</{p}f>", escape(f))),
    };
    let look_attr = if style > 0 { format!(" s=\"{style}\"") } else { String::new() };
    let head = format!("<{p}c r=\"{}\"{look_attr}", named(at.0, at.1));
    Ok(match (inner.is_empty(), style) {
        (true, 0) => String::new(),
        (true, _) => format!("{head}/>"),
        _ if kind.is_empty() => format!("{head}>{inner}</{p}c>"),
        _ => format!("{head} t=\"{kind}\">{inner}</{p}c>"),
    })
}

/// A sheet's part with these cells changed.
fn sheet_edits(b: &Book, i: usize, mine: &BTreeMap<(u32, u32), &Given>, looks: &mut Looks) -> Result<String, String> {
    let g = b.sheets[i].grid.as_ref().ok_or("That sheet holds no cells.")?;
    let p = &g.prefix;
    let mut e = Edits::default();
    // A formula that fills other cells is written into each of them before the one that holds it goes.
    for c in g.cells.values() {
        let Some(Formula { kind, group, text, at, .. }) = &c.formula else { continue };
        if kind != "shared" || mine.contains_key(&(c.row, c.col)) {
            continue;
        }
        let head_goes = g.cells.values().any(|h| mine.contains_key(&(h.row, h.col)) && h.formula.as_ref().is_some_and(|f| f.kind == "shared" && f.group == *group && f.area.is_some()));
        if head_goes {
            if text.is_empty() {
                return Err(format!("{} is filled from a formula this app does not read, so it was left as it is.", place_name(b, (i, c.row, c.col))));
            }
            e.put(at.0, at.1, format!("<{p}f>{}</{p}f>", escape(text)));
        }
    }
    let mut by_row: BTreeMap<u32, Vec<(u32, String)>> = BTreeMap::new();
    for (at, given) in mine {
        let name = place_name(b, (i, at.0, at.1));
        by_row.entry(at.0).or_default().push((at.1, written(b, g, *at, given, looks, &name)?));
    }
    let mut new_rows: Vec<(usize, String)> = Vec::new();
    for (num, cells) in &by_row {
        let fresh: String = cells.iter().map(|c| c.1.as_str()).collect();
        let Some(row) = g.rows.iter().find(|r| r.num == *num) else {
            let at = g.rows.iter().find(|r| r.num > *num).map_or(g.data.3, |r| r.at.0);
            if !fresh.is_empty() {
                new_rows.push((at, format!("<{p}row r=\"{num}\">{fresh}</{p}row>")));
            }
            continue;
        };
        let tag = &g.xml[row.at.0..row.open_end];
        // The width of a row in cells is only a hint, and a wrong one is worse than none.
        let hint = xml::walk(tag).next().and_then(Result::ok).and_then(|t| t.attr_at("spans"));
        if row.empty {
            if !fresh.is_empty() {
                let open = hint.map_or(tag.to_string(), |(a, z)| format!("{}{}", tag[..a - 7].trim_end(), &tag[z + 1..]));
                e.put(row.at.0, row.at.1, format!("{}>{fresh}</{p}row>", open.trim_end_matches("/>").trim_end()));
            }
            continue;
        }
        if let Some((a, z)) = hint.filter(|(a, _)| tag[..*a].ends_with("spans=\"")) {
            e.put(row.at.0 + a - 7, row.at.0 + z + 1, "");
        }
        for (col, new) in cells {
            match g.cells.get(&(*num, *col)) {
                Some(c) => e.put(c.at.0, c.at.1, new.clone()),
                None => {
                    let at = g.cells.range((*num, *col)..=(*num, u32::MAX)).next().map_or(row.close, |(_, c)| c.at.0);
                    e.put(at, at, new.clone());
                }
            }
        }
    }
    let (start, open_end, _, _) = g.data;
    if g.data.1 == g.data.2 {
        // `<sheetData/>`: a sheet with nothing on it yet.
        let rows: String = new_rows.into_iter().map(|r| r.1).collect();
        e.put(start, open_end, format!("<{p}sheetData>{rows}</{p}sheetData>"));
    } else {
        for (at, row) in new_rows {
            e.put(at, at, row);
        }
    }
    if let Some((a, z)) = g.extent {
        let filled = mine.iter().filter(|(_, v)| ***v != Given::Nothing).map(|(at, _)| *at);
        if let Some(now) = formula::area(&g.xml[a..z]) {
            let all = filled.fold(now, |d, (r, c)| Place { sheet: None, r1: d.r1.min(r), c1: d.c1.min(c), r2: d.r2.max(r), c2: d.c2.max(c) });
            e.put(a, z, area_name(&all));
        }
    }
    e.apply(&g.xml)
}

fn area_name(p: &Place) -> String {
    if p.one() { named(p.r1, p.c1) } else { format!("{}:{}", named(p.r1, p.c1), named(p.r2, p.c2)) }
}

/// What a change does to the tables it touches: one grows over rows written right under it, and a column goes by its new name.
fn table_edits(b: &Book, i: usize, mine: &BTreeMap<(u32, u32), &Given>, notes: &mut Vec<String>) -> Result<Vec<(String, String)>, String> {
    let Some(g) = &b.sheets[i].grid else { return Ok(Vec::new()) };
    let mut out = Vec::new();
    for t in &g.tables {
        let a = &t.area;
        let text = b.pack.text(&t.part)?;
        let mut e = Edits::default();
        let on = |r: u32| mine.range((r, a.c1)..=(r, a.c2)).any(|(_, v)| **v != Given::Nothing);
        let full = |r: u32| g.cells.range((r, a.c1)..=(r, a.c2)).any(|(_, c)| has_line(c));
        let mut last = a.r2;
        if !t.totals {
            while on(last + 1) && !full(last + 1) {
                last += 1;
            }
        }
        if last > a.r2 {
            let new = area_name(&Place { r2: last, ..a.clone() });
            for p in xml::walk(&text) {
                let p = p?;
                if matches!(p.kind, Kind::Open | Kind::Empty) && matches!(local(p.name), "table" | "autoFilter") {
                    if let Some((x, z)) = p.attr_at("ref") {
                        e.put(p.start + x, p.start + z, new.clone());
                    }
                }
            }
            notes.push(format!("the table {} now runs to row {last}", t.name));
        }
        if t.head {
            let columns: Vec<xml::Piece> = xml::walk(&text).collect::<Result<Vec<_>, _>>()?.into_iter().filter(|p| matches!(p.kind, Kind::Open | Kind::Empty) && local(p.name) == "tableColumn").collect();
            for ((_, col), v) in mine.range((a.r1, a.c1)..=(a.r1, a.c2)) {
                let name = place_name(b, (i, a.r1, *col));
                let Given::Text(new) = v else { return Err(format!("{name} heads a column of the table {}, so it needs a name, as a text.", t.name)) };
                let Some(p) = columns.get((col - a.c1) as usize) else { continue };
                let was = p.attr("name").unwrap_or_default();
                if columns.iter().any(|c| c.start != p.start && c.attr("name").is_some_and(|n| n.to_lowercase() == new.to_lowercase())) {
                    return Err(format!("The table {} already has a column named {new}.", t.name));
                }
                let used = format!("{was}]");
                if b.cells().any(|(_, c)| c.formula.as_ref().is_some_and(|f| f.text.contains(&used))) || b.names.iter().any(|n| n.1.contains(&used)) || text.contains(&format!("{}]", escape(&was))) {
                    return Err(format!("{name} heads a column that formulas use by its name, {was}. Leave it, or ask the person to rename it in Excel, which changes them too."));
                }
                if let Some((x, z)) = p.attr_at("name") {
                    e.put(p.start + x, p.start + z, escape(new).replace('\n', "_x000a_"));
                }
            }
        }
        if !e.is_empty() {
            out.push((t.part.clone(), e.apply(&text)?));
        }
    }
    Ok(out)
}

/// An empty sheet added after the others.
fn add_sheet(b: &mut Book, name: &str) -> Result<(), String> {
    let like = b.sheets.iter().find_map(|s| s.part.clone()).ok_or("The file has no sheet of cells in it.")?;
    let like_text = b.pack.text(&like)?;
    let root = xml::walk(&like_text).find_map(|p| p.ok().filter(|p| p.kind == Kind::Open)).ok_or("A sheet cannot be read.")?;
    let prefix = root.name[..root.name.len() - local(root.name).len()].to_string();
    let space = if prefix.is_empty() { "xmlns".to_string() } else { format!("xmlns:{}", prefix.trim_end_matches(':')) };
    let ns = root.attr(&space).ok_or("A sheet cannot be read.")?;
    let body = format!("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<{prefix}worksheet {space}=\"{ns}\"><{prefix}sheetData></{prefix}sheetData></{prefix}worksheet>");
    let part = (1..).map(|n| format!("xl/worksheets/sheet{n}.xml")).find(|p| !b.pack.has(p)).unwrap_or_default();
    let rel_kind = b.rels.iter().find(|r| r.is("worksheet")).map(|r| r.kind.clone()).unwrap_or_default();
    b.pack.put(&part, body.clone().into_bytes());
    let from = b.part.clone();
    let id = join(&mut b.pack, &from, &part, &rel_kind, "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml")?;

    let text = b.pack.text(&from)?;
    let mut last = None;
    let mut most = 0u32;
    for p in xml::walk(&text) {
        let p = p?;
        if local(p.name) == "sheet" && p.kind != Kind::Close {
            most = most.max(p.attr("sheetId").and_then(|n| n.parse().ok()).unwrap_or(0));
            last = Some(p);
        }
    }
    let last = last.ok_or("The workbook's list of sheets cannot be read.")?;
    if id_of(&last).is_none() || last.attr("state").is_some_and(|_| !last.raw.contains("state=\"")) {
        return Err("The workbook's list of sheets cannot be read.".into());
    }
    // The name the id goes by is whatever the other sheets give it.
    let at = last.raw.find(":id=").unwrap_or(0);
    let key = &last.raw[last.raw[..at].rfind(char::is_whitespace).map_or(0, |i| i + 1)..at + 3];
    let mut e = Edits::default();
    let end = xml::close_of(&text, &last)?.0;
    // Written from the last sheet's own tag, which may say itself what its prefixes stand for.
    let mut tag = last.raw.trim_end_matches("/>").trim_end_matches('>').trim_end().to_string() + "/>";
    if let Some((x, z)) = xml::walk(&tag).next().and_then(Result::ok).and_then(|t| t.attr_at("state")) {
        tag = format!("{}{}", tag[..x - 7].trim_end(), &tag[z + 1..]);
    }
    for (k, v) in [("name", name), ("sheetId", &(most + 1).to_string()), (key, &id)] {
        tag = with_attr(&tag, k, v);
    }
    e.put(end, end, tag);
    b.pack.put(&from, e.apply(&text)?.into_bytes());
    let mut left = 1;
    b.sheets.push(super::book::Sheet { name: name.to_string(), hidden: false, part: Some(part), grid: Some(super::book::grid(body, &[], &mut left)?) });
    Ok(())
}

/// The workbook asks Excel to work out every formula as it opens.
fn ask_to_work_out(b: &mut Book) -> Result<(), String> {
    let text = b.pack.text(&b.part)?;
    let mut e = Edits::default();
    let mut after = None;
    let mut prefix = String::new();
    for p in xml::walk(&text) {
        let p = p?;
        match local(p.name) {
            "workbook" if p.kind == Kind::Open => prefix = p.name[..p.name.len() - 8].to_string(),
            "calcPr" if p.kind != Kind::Close => {
                e.put(p.start, p.end, with_attr(p.raw, "fullCalcOnLoad", "1"));
                break;
            }
            // The parts of a workbook stand in a set order.
            "sheets" | "functionGroups" | "externalReferences" | "definedNames" if p.kind != Kind::Open => after = Some(p.end),
            _ => {}
        }
    }
    if e.is_empty() {
        let at = after.ok_or("The workbook's list of sheets cannot be read.")?;
        e.put(at, at, format!("<{prefix}calcPr fullCalcOnLoad=\"1\"/>"));
    }
    let new = e.apply(&text)?;
    let part = b.part.clone();
    b.pack.put(&part, new.into_bytes());
    Ok(())
}

/// The results of formulas, each written in its cell, or taken out where it is not known.
fn write_results(b: &mut Book, results: Vec<(At, Option<Val>)>) -> Result<(), String> {
    type Cells = Vec<((u32, u32), Option<Val>)>;
    let mut by_sheet: BTreeMap<usize, Cells> = BTreeMap::new();
    for ((s, r, c), v) in results {
        by_sheet.entry(s).or_default().push(((r, c), v));
    }
    for (i, cells) in by_sheet {
        let Some(g) = &b.sheets[i].grid else { continue };
        let p = &g.prefix;
        let mut e = Edits::default();
        for (at, v) in cells {
            let Some(c) = g.cells.get(&at) else { continue };
            let Some(f) = &c.formula else { continue };
            let raw = &g.xml[c.at.0..c.at.1];
            let tag = xml::walk(raw).next().ok_or("A cell cannot be read.")??;
            let (kind, value) = match &v {
                None | Some(Val::Nothing) => ("n", String::new()),
                Some(Val::Num(n)) => ("n", stored(*n)),
                Some(Val::Text(t)) => ("str", escape(t)),
                Some(Val::Bool(t)) => ("b", u8::from(*t).to_string()),
                Some(Val::Error(t)) => ("e", escape(t)),
            };
            let value = if v.is_some() { format!("<{p}v>{value}</{p}v>") } else { String::new() };
            let open = if kind == "n" && tag.attr_at("t").is_none() { tag.raw.to_string() } else { with_attr(tag.raw, "t", kind) };
            e.put(c.at.0, c.at.1, format!("{open}{}{value}</{p}c>", &g.xml[f.at.0..f.at.1]));
        }
        let new = e.apply(&g.xml)?;
        let part = b.sheets[i].part.clone().unwrap_or_default();
        b.pack.put(&part, new.into_bytes());
    }
    Ok(())
}

#[cfg(test)]
#[path = "sheet_tests.rs"]
mod tests;
