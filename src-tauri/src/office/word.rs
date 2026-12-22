// ==============================================================
// A Word document as lines, and lines back into it
//
// Each paragraph is a line: `## ` before a heading, `- ` before a list item,
// `| a | b |` for a table's row. Headers, footers and footnotes come after
// the page, each under a line that names them. A picture or a footnote's
// number stands in the text as a mark, such as [picture].
//
// A changed line changes only the words in it that differ, so the bold, the
// links and the pictures around them stay. A new line becomes a paragraph
// that looks like the ones beside it, a new row like the rows beside it, and
// a line taken away takes its paragraph with it. What cannot be done without
// harm is refused with the reason, and before the new file is handed back
// it is read again and every line compared with what was asked.
// ==============================================================

use std::collections::HashMap;

use super::pack::Pack;
use super::page::{self, cell_text, parse, read, row_cells, Block, Item, Para, Part, Row, Styles, What, NEXT};
use super::parts::{main_part, rels};
use super::values::BREAK;
use super::xml::{self, escape, Edits, Kind};
use super::Done;

const MOST_SHOWN: usize = 12 * 1024 * 1024;
/// How much comparing two texts may take before it is done in larger pieces.
const MOST_WORK: usize = 40_000_000;

struct Doc {
    pack: Pack,
    parts: Vec<Part>,
    styles: Styles,
    styles_part: Option<String>,
    tracked: bool,
    locked: bool,
}

fn load(pack: Pack) -> Result<Doc, String> {
    let main = main_part(&pack)?;
    let links = rels(&pack, &main)?;
    let of = |kind: &str| links.iter().filter(|r| r.is(kind)).filter_map(|r| r.part.clone()).filter(|p| pack.has(p)).collect::<Vec<_>>();
    let styles_part = of("styles").into_iter().next();
    let styles = match &styles_part {
        Some(p) => Styles::read(&pack.text(p)?)?,
        None => Styles::default(),
    };
    let on = |v: Option<String>| !matches!(v.as_deref(), Some("0" | "false" | "off"));
    let (mut tracked, mut locked) = (false, false);
    for p in of("settings") {
        for t in xml::walk(&pack.text(&p)?) {
            let t = t?;
            match t.name {
                "w:trackRevisions" if t.kind != Kind::Close => tracked = on(t.attr("w:val")),
                "w:documentProtection" if t.kind != Kind::Close => locked = t.attr("w:enforcement").is_some() && on(t.attr("w:enforcement")),
                _ => {}
            }
        }
    }
    let mut parts = vec![read(&main, pack.text(&main)?, &styles)?];
    for (kind, name) in [("header", "Header"), ("footer", "Footer"), ("footnotes", "Footnotes"), ("endnotes", "Endnotes")] {
        let mut n = 0;
        for p in of(kind) {
            let mut part = read(&p, pack.text(&p)?, &styles)?;
            // One with nothing written in it is not shown.
            if !part.blocks.iter().any(|b| match b {
                Block::Para(p) => p.items.iter().any(|i| i.what == What::Char && !i.show.trim().is_empty()),
                Block::Row(r) => r.cells.iter().any(|c| !cell_text(c).is_empty()),
                Block::Thing(..) => false,
            }) {
                continue;
            }
            n += 1;
            part.label = if n == 1 { format!("--- {name} ---") } else { format!("--- {name} {n} ---") };
            parts.push(part);
        }
    }
    Ok(Doc { pack, parts, styles, styles_part, tracked, locked })
}

impl Doc {
    /// The part its lists are kept in, or '' for a document with none, the text of it, and a number no list has.
    fn lists(&self) -> Result<(String, String, u32), String> {
        let main = &self.parts[0].name;
        let part = rels(&self.pack, main)?.into_iter().find(|r| r.is("numbering")).and_then(|r| r.part).filter(|p| self.pack.has(p));
        let Some(part) = part else { return Ok((String::new(), String::new(), 1)) };
        let text = self.pack.text(&part)?;
        let mut most = 0;
        for p in xml::walk(&text) {
            let p = p?;
            let id = match p.name {
                "w:num" => "w:numId",
                "w:abstractNum" => "w:abstractNumId",
                _ => continue,
            };
            most = most.max(p.attr(id).and_then(|n| n.parse().ok()).unwrap_or(0));
        }
        Ok((part, text, most + 1))
    }

    /// The document's lists with a plain bulleted one of this number added: the part, its text, and whether the part is new.
    fn with_list(&self, id: u32) -> Result<(String, String, bool), String> {
        let (part, text, _) = self.lists()?;
        let levels: String = (0..9).map(|n| format!(
            "<w:lvl w:ilvl=\"{n}\"><w:start w:val=\"1\"/><w:numFmt w:val=\"bullet\"/><w:lvlText w:val=\"{}\"/><w:lvlJc w:val=\"left\"/><w:pPr><w:ind w:left=\"{}\" w:hanging=\"360\"/></w:pPr></w:lvl>",
            ["•", "◦", "▪"][n % 3], 720 * (n + 1),
        )).collect();
        let kind = format!("<w:abstractNum w:abstractNumId=\"{id}\"><w:multiLevelType w:val=\"hybridMultilevel\"/>{levels}</w:abstractNum>");
        let list = format!("<w:num w:numId=\"{id}\"><w:abstractNumId w:val=\"{id}\"/></w:num>");
        if part.is_empty() {
            let root = xml::walk(&self.parts[0].xml).find_map(|p| p.ok().filter(|p| p.kind == Kind::Open)).and_then(|p| p.attr("xmlns:w")).ok_or("The document cannot be read.")?;
            return Ok(("word/numbering.xml".into(), format!("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<w:numbering xmlns:w=\"{root}\">{kind}{list}</w:numbering>"), true));
        }
        // Every kind of list stands before every list.
        let mut e = Edits::default();
        let mut kinds = None;
        let mut last = None;
        for p in xml::walk(&text) {
            let p = p?;
            match (p.name, p.kind) {
                ("w:num", Kind::Open | Kind::Empty) => {
                    kinds.get_or_insert(p.start);
                }
                ("w:num", Kind::Close) => last = Some(p.end),
                ("w:numbering", Kind::Close) => {
                    let end = last.unwrap_or(p.start);
                    e.put(kinds.unwrap_or(end), kinds.unwrap_or(end), kind.clone());
                    e.put(end, end, list.clone());
                }
                _ => {}
            }
        }
        if e.is_empty() {
            return Err("The document's lists cannot be read, so an item cannot be added to it here.".into());
        }
        Ok((part, e.apply(&text)?, false))
    }
}

/// One line of the document: which part, and which block of it, or the line that names the part.
#[derive(Clone)]
struct Line {
    part: usize,
    block: Option<usize>,
    text: String,
}

fn lines(d: &Doc) -> Result<Vec<Line>, String> {
    let mut out = Vec::new();
    let mut size = 0;
    for (i, p) in d.parts.iter().enumerate() {
        if !p.label.is_empty() {
            out.push(Line { part: i, block: None, text: p.label.clone() });
        }
        for (b, block) in p.blocks.iter().enumerate() {
            let text = block.line();
            size += text.len();
            if size > MOST_SHOWN {
                return Err("The document is too large to show here.".into());
            }
            out.push(Line { part: i, block: Some(b), text });
        }
    }
    Ok(out)
}

fn joined(l: &[Line]) -> String {
    l.iter().map(|l| format!("{}\n", l.text)).collect()
}

pub fn view(pack: Pack) -> Result<String, String> {
    lines(&load(pack)?).map(|l| joined(&l))
}

/// Which of `a` and `b` go together, in order: those alike, as many as can be.
fn alike<T: PartialEq>(a: &[T], b: &[T]) -> Vec<(usize, usize)> {
    let head = a.iter().zip(b).take_while(|(x, y)| x == y).count();
    let tail = a[head..].iter().rev().zip(b[head..].iter().rev()).take_while(|(x, y)| x == y).count();
    let mut out: Vec<(usize, usize)> = (0..head).map(|i| (i, i)).collect();
    let (x, y) = (&a[head..a.len() - tail], &b[head..b.len() - tail]);
    if !x.is_empty() && !y.is_empty() && x.len().saturating_mul(y.len()) <= MOST_WORK {
        // Longest run in common, kept as one byte for each pair: which way the best path goes.
        let w = y.len() + 1;
        let mut way = vec![0u8; (x.len() + 1) * w];
        let mut below = vec![0u32; w];
        for i in (0..x.len()).rev() {
            let mut here = vec![0u32; w];
            for j in (0..y.len()).rev() {
                (here[j], way[i * w + j]) = if x[i] == y[j] { (below[j + 1] + 1, 1) } else if below[j] >= here[j + 1] { (below[j], 2) } else { (here[j + 1], 3) };
            }
            below = here;
        }
        let (mut i, mut j) = (0, 0);
        while i < x.len() && j < y.len() {
            match way[i * w + j] {
                1 => {
                    out.push((head + i, head + j));
                    i += 1;
                    j += 1;
                }
                2 => i += 1,
                _ => j += 1,
            }
        }
    }
    out.extend((0..tail).map(|k| (a.len() - tail + k, b.len() - tail + k)));
    out
}

fn words_of(t: &str) -> Vec<&str> {
    t.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect()
}

/// How like two lines are, from 0, which never go together, to a little over 1.
fn likeness(old: &Block, new: &str) -> f64 {
    let row = row_cells(new);
    match (old, &row) {
        (Block::Row(r), Some(c)) if r.cells.len() == c.len() => {}
        (Block::Para(_), None) => {}
        _ => return 0.0,
    }
    if let Block::Para(p) = old {
        // One that is a picture and nothing else is taken out by a line without it, not written over.
        let words = p.items.iter().any(|i| i.what == What::Char && !i.show.trim().is_empty());
        if !words && p.items.iter().any(|i| i.what == What::Fixed && !new.contains(&i.show)) {
            return 0.0;
        }
    }
    let line = old.line();
    let (a, b) = (words_of(&line), words_of(new));
    let mut left: HashMap<&str, usize> = HashMap::new();
    for w in &a {
        *left.entry(w).or_default() += 1;
    }
    let both = b.iter().filter(|w| left.get_mut(**w).is_some_and(|n| *n > 0 && { *n -= 1; true })).count();
    let near = if a.len() + b.len() == 0 { 1.0 } else { 2.0 * both as f64 / (a.len() + b.len()) as f64 };
    0.05 + if parse(&line).0 == parse(new).0 { near } else { near / 2.0 }
}

/// Old lines and new ones between two that stayed: which new one each old one became.
fn paired(old: &[&Block], new: &[&str]) -> Vec<(usize, usize)> {
    if old.len().saturating_mul(new.len()) > 200_000 {
        return (0..old.len().min(new.len())).filter(|&i| likeness(old[i], new[i]) > 0.0).map(|i| (i, i)).collect();
    }
    let w = new.len() + 1;
    let near: Vec<f64> = old.iter().flat_map(|o| new.iter().map(|n| likeness(o, n)).collect::<Vec<_>>()).collect();
    let mut best = vec![0f64; (old.len() + 1) * w];
    for i in (0..old.len()).rev() {
        for j in (0..new.len()).rev() {
            let s = near[i * new.len() + j];
            let together = if s > 0.0 { s + best[(i + 1) * w + j + 1] } else { 0.0 };
            best[i * w + j] = together.max(best[(i + 1) * w + j]).max(best[i * w + j + 1]);
        }
    }
    let (mut i, mut j, mut out) = (0, 0, Vec::new());
    while i < old.len() && j < new.len() {
        let s = near[i * new.len() + j];
        if s > 0.0 && best[i * w + j] == s + best[(i + 1) * w + j + 1] {
            out.push((i, j));
            i += 1;
            j += 1;
        } else if best[i * w + j] == best[(i + 1) * w + j] {
            i += 1;
        } else {
            j += 1;
        }
    }
    out
}

/// A piece of new text: a character or a mark, and whether it is to be bold.
#[derive(Clone, PartialEq, Debug)]
struct Tok {
    show: String,
    what: What,
    bold: bool,
}

/// New words as pieces. `marks` are the ones the paragraph holds already, which are the same ones and not words.
fn toks(text: &str, marks: &[&str], bold: bool) -> Vec<Tok> {
    let mut out = Vec::new();
    let mut on = false;
    let mut at = 0;
    while at < text.len() {
        let rest = &text[at..];
        if bold && rest.starts_with("**") && (on || rest[2..].find("**").is_some_and(|n| n > 0 && !rest[2..].starts_with(' '))) {
            on = !on;
            at += 2;
            continue;
        }
        if let Some(m) = marks.iter().find(|m| rest.starts_with(**m)) {
            out.push(Tok { show: m.to_string(), what: What::Fixed, bold: false });
            at += m.len();
            continue;
        }
        if rest.starts_with("[page break]") {
            out.push(Tok { show: "[page break]".into(), what: What::Mark, bold: false });
            at += 12;
            continue;
        }
        let c = rest.chars().next().unwrap_or(' ');
        let what = if c == '\t' || c == BREAK { What::Mark } else { What::Char };
        out.push(Tok { show: c.to_string(), what, bold: on });
        at += c.len_utf8();
    }
    out
}

fn shown(t: &[Tok]) -> String {
    t.iter().map(|t| t.show.as_str()).collect()
}

/// Where words start and end in a run of pieces: a change replaces whole words.
fn words(show: &[&str], letters: &[bool]) -> Vec<(usize, usize)> {
    let mut out: Vec<(usize, usize)> = Vec::new();
    for (i, s) in show.iter().enumerate() {
        let part = letters[i] && s.chars().all(char::is_alphanumeric);
        match out.last_mut() {
            Some(l) if part && l.1 == i && letters[i - 1] && show[i - 1].chars().all(char::is_alphanumeric) => l.1 = i + 1,
            _ => out.push((i, i + 1)),
        }
    }
    out
}

/// A look without what belongs to one place only: who changed it, and the marks of a link.
fn plain_look(look: &str) -> String {
    without(look, &["w:rPrChange", "w:pPrChange", "w:ins", "w:del", "w:moveFrom", "w:moveTo", "w:sectPr", "w:pageBreakBefore"])
}

fn without(raw: &str, names: &[&str]) -> String {
    let mut e = Edits::default();
    let mut past = 0;
    for p in xml::walk(raw).map_while(Result::ok) {
        if p.start >= past && p.kind != Kind::Close && names.contains(&p.name) {
            let end = xml::close_of(raw, &p).map_or(p.end, |c| c.0);
            e.put(p.start, end, "");
            past = end;
        }
    }
    e.apply(raw).unwrap_or_default()
}

fn bold_look(look: &str) -> String {
    let look = without(look, &["w:b"]);
    if look.is_empty() || look == "<w:rPr/>" {
        return "<w:rPr><w:b/></w:rPr>".into();
    }
    // Bold stands after the style and the font, where there are any.
    let mut at = look.find('>').map_or(0, |i| i + 1);
    for p in xml::walk(&look).map_while(Result::ok) {
        if matches!(p.name, "w:rStyle" | "w:rFonts") && p.kind != Kind::Open {
            at = p.end;
        }
    }
    format!("{}<w:b/>{}", &look[..at], &look[at..])
}

/// The inside of a run for these pieces, all of one look.
fn inner(t: &[Tok]) -> String {
    let mut out = String::new();
    let mut text = String::new();
    let flush = |text: &mut String, out: &mut String| {
        if !text.is_empty() {
            out.push_str(&format!("<w:t xml:space=\"preserve\">{}</w:t>", escape(text)));
            text.clear();
        }
    };
    for t in t {
        if t.what == What::Char {
            text.push_str(&t.show);
            continue;
        }
        flush(&mut text, &mut out);
        out.push_str(match t.show.as_str() {
            "\t" => "<w:tab/>",
            "[page break]" => "<w:br w:type=\"page\"/>",
            _ => "<w:br/>",
        });
    }
    flush(&mut text, &mut out);
    out
}

/// Whole runs for these pieces.
fn runs(t: &[Tok], look: &str) -> String {
    let mut out = String::new();
    let mut from = 0;
    while from < t.len() {
        let to = (from..t.len()).find(|&i| t[i].bold != t[from].bold).unwrap_or(t.len());
        let look = if t[from].bold { bold_look(look) } else { look.to_string() };
        out.push_str(&format!("<w:r>{look}{}</w:r>", inner(&t[from..to])));
        from = to;
    }
    out
}

/// The look most of a paragraph's words have, links aside.
fn main_look(p: &Para) -> String {
    let mut size: HashMap<&str, usize> = HashMap::new();
    for i in p.items.iter().filter(|i| i.what == What::Char && !i.linked) {
        if let Some(r) = i.run {
            *size.entry(p.runs[r].look.as_str()).or_default() += 1;
        }
    }
    let mut all: Vec<(&str, usize)> = size.into_iter().collect();
    all.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(b.0)));
    all.first().map(|l| plain_look(l.0)).unwrap_or_default()
}

/// A new paragraph with this look.
fn fresh(props: &str, look: &str, t: &[Tok]) -> String {
    format!("<w:p>{props}{}</w:p>", runs(t, look))
}

/// A paragraph's words changed to `new`, in place. What it then shows.
fn reword(p: &Para, new: &str, bold_marks: bool, e: &mut Edits) -> Result<String, String> {
    let was = p.text();
    if was == new {
        return Ok(was);
    }
    let mut marks: Vec<&str> = p.items.iter().filter(|i| i.what == What::Fixed).map(|i| i.show.as_str()).collect();
    marks.sort_by_key(|m| std::cmp::Reverse(m.len()));
    marks.dedup();
    let new = toks(new, &marks, bold_marks && !was.contains("**"));
    let want = shown(&new);
    if want == was {
        return Err(format!("\"{}\" already says this. Only the words of a document can be changed here, not how words already in it look; say so, and leave the look to the person.", short(&was)));
    }
    let old_show: Vec<&str> = p.items.iter().map(|i| i.show.as_str()).collect();
    let new_show: Vec<&str> = new.iter().map(|t| t.show.as_str()).collect();
    let old_words = words(&old_show, &p.items.iter().map(|i| i.what == What::Char).collect::<Vec<_>>());
    let new_words = words(&new_show, &new.iter().map(|t| t.what == What::Char).collect::<Vec<_>>());
    let a: Vec<(String, bool)> = old_words.iter().map(|w| (old_show[w.0..w.1].concat(), p.items[w.0].what == What::Fixed)).collect();
    let b: Vec<(String, bool)> = new_words.iter().map(|w| (new_show[w.0..w.1].concat(), new[w.0].what == What::Fixed)).collect();
    if a.len().saturating_mul(b.len()) > MOST_WORK {
        return Err(format!("The paragraph \"{}\" is too long to change so much of at once: change a part of it at a time.", short(&was)));
    }
    let mut pairs = alike(&a, &b);
    pairs.push((a.len(), b.len()));
    let mut kept: Vec<usize> = Vec::new();
    let (mut i, mut j) = (0, 0);
    for (x, y) in pairs {
        let gone = old_words.get(i).filter(|_| x > i).map_or(p.items.len(), |w| w.0)..old_words.get(x).map_or(p.items.len(), |w| w.0);
        let come = new_words.get(j).filter(|_| y > j).map_or(new.len(), |w| w.0)..new_words.get(y).map_or(new.len(), |w| w.0);
        let gone = if x > i { gone } else { gone.end..gone.end };
        let come = if y > j { come } else { come.end..come.end };
        if let Some(f) = p.items[gone.clone()].iter().find(|i| i.what == What::Fixed) {
            return Err(format!("{} in \"{}\" stays where it is: keep it in the line. To take the paragraph out with it, take the whole line away.", f.show, short(&was)));
        }
        if new[come.clone()].iter().any(|t| t.what == What::Fixed) {
            return Err(format!("A line has {} more often than the document does: a picture or a note cannot be added this way.", new[come].iter().find(|t| t.what == What::Fixed).map_or("", |t| &t.show)));
        }
        no_marks(&shown(&new[come.clone()]))?;
        for it in &p.items[gone.clone()] {
            e.put(it.at.0, it.at.1, "");
            kept.extend(it.text);
        }
        if !come.is_empty() {
            place(p, gone, &new[come], &mut kept, e);
        }
        i = x + 1;
        j = y + 1;
    }
    // Spaces at the ends of a piece of text are dropped unless it says they are kept.
    kept.sort_unstable();
    kept.dedup();
    for t in kept.into_iter().map(|t| &p.texts[t]).filter(|t| !t.keeps) {
        e.put(t.open.1 - 1, t.open.1 - 1, " xml:space=\"preserve\"");
    }
    Ok(want)
}

/// New pieces put where `gone` was, looking like what was there or beside it.
fn place(p: &Para, gone: std::ops::Range<usize>, new: &[Tok], kept: &mut Vec<usize>, e: &mut Edits) {
    let before = gone.start.checked_sub(1).map(|i| &p.items[i]);
    let after = p.items.get(gone.end);
    let word = |i: &Item| i.what == What::Char;
    // Where, whether that is after the item there, and the item.
    let (item, past): (Option<&Item>, bool) = if !gone.is_empty() {
        (Some(&p.items[gone.start]), false)
    } else {
        match (before, after) {
            (Some(b), Some(a)) if word(b) && word(a) => if b.linked && !a.linked { (Some(a), false) } else { (Some(b), true) },
            (Some(b), _) if word(b) && !b.linked => (Some(b), true),
            (_, Some(a)) if word(a) && !a.linked => (Some(a), false),
            _ => (None, true),
        }
    };
    match item {
        Some(it) if it.run.is_some() && (it.text.is_some() || it.what == What::Mark) => {
            let look = plain_look(&p.runs[it.run.unwrap_or(0)].look);
            let at = if past { it.at.1 } else { it.at.0 };
            let plain = new.iter().all(|t| t.what == What::Char && !t.bold);
            let text = match (it.text, plain) {
                (Some(t), true) => {
                    kept.push(t);
                    escape(&shown(new))
                }
                (Some(t), false) => {
                    // Out of the piece of text and the run, and back into both.
                    kept.push(t);
                    format!("</w:t></w:r>{}<w:r>{look}<w:t xml:space=\"preserve\">", runs(new, &look))
                }
                (None, _) if new.iter().any(|t| t.bold) => format!("</w:r>{}<w:r>{look}", runs(new, &look)),
                (None, _) => inner(new),
            };
            e.put(at, at, text);
        }
        _ => {
            // Beside a picture, a note's number or a link: a run of its own, looking like the paragraph's other words.
            let at = match before {
                Some(b) => b.out,
                None => p.props.map_or(p.open_end, |x| x.1),
            };
            let text = runs(new, &main_look(p));
            if p.empty {
                // `<w:p/>` is opened to hold them.
                e.put(p.at.1 - 2, p.at.1, format!(">{text}</w:p>"));
            } else {
                e.put(at, at, text);
            }
        }
    }
}

fn short(t: &str) -> String {
    let s: String = t.chars().take(50).collect();
    if s.len() < t.len() { format!("{s}…") } else { s }
}

/// The looks of a part's paragraphs, for the ones added to it.
struct Looks<'a> {
    d: &'a Doc,
    /// Headings the document has no style for yet, to be added to its styles.
    new_headings: Vec<usize>,
    /// The number of a list the document does not have yet, to be added to its lists.
    new_list: Option<u32>,
}

impl Looks<'_> {
    /// The properties and the look of words for a new paragraph with this mark beside block `at` of a part.
    fn of(&mut self, part: &Part, mark: &str, before: Option<usize>, after: Option<usize>) -> Result<(String, String), String> {
        let para = |i: usize| match &part.blocks[i] {
            Block::Para(p) if p.mark == mark && (!mark.is_empty() || p.items.iter().any(|i| i.what == What::Char)) => Some(p),
            _ => None,
        };
        let same_box = |i: usize| before.or(after).map_or(true, |b| part.home[b] == part.home[i]);
        let beside = before.and_then(para).or_else(|| after.and_then(para));
        let found = beside.or_else(|| {
            if mark.is_empty() {
                // The look most of the page's words have.
                let mut by: HashMap<&str, (usize, usize)> = HashMap::new();
                for (i, p) in (0..part.blocks.len()).filter_map(|i| para(i).map(|p| (i, p))).filter(|(i, _)| same_box(*i)) {
                    let k = p.props.map_or("", |(a, b)| &part.xml[a..b]);
                    let x = by.entry(k).or_insert((0, i));
                    x.0 += p.items.len();
                }
                return by.into_values().max_by_key(|x| (x.0, std::cmp::Reverse(x.1))).and_then(|x| para(x.1));
            }
            let from = before.or(after).unwrap_or(0);
            let mut all: Vec<usize> = (0..part.blocks.len()).filter(|&i| para(i).is_some()).collect();
            all.sort_by_key(|&i| i.abs_diff(from));
            all.first().and_then(|&i| para(i))
        });
        if let Some(p) = found {
            return Ok((plain_look(p.props.map_or("", |(a, b)| &part.xml[a..b])), main_look(p)));
        }
        if mark.starts_with('#') {
            let n = mark.trim().len();
            let id = match self.d.styles.0.iter().find(|s| s.name == format!("heading {n}")) {
                Some(s) => s.id.clone(),
                None => {
                    if !self.new_headings.contains(&n) {
                        self.new_headings.push(n);
                    }
                    format!("Heading{n}")
                }
            };
            return Ok((format!("<w:pPr><w:pStyle w:val=\"{}\"/></w:pPr>", escape(&id)), String::new()));
        }
        if mark.is_empty() {
            return Ok((String::new(), String::new()));
        }
        // A list: another level of one the document has, or its style for one.
        let level = mark.find('-').unwrap_or(0) / 2;
        if let Some((p, numbers)) = part.blocks.iter().filter_map(|b| match b {
            Block::Para(p) if p.mark.ends_with("- ") => p.props.map(|(a, b)| (p, plain_look(&part.xml[a..b]))),
            _ => None,
        }).find(|(_, x)| x.contains("<w:numPr>")) {
            let i = numbers.find("<w:numPr>").unwrap_or(0) + 9;
            return Ok((format!("{}<w:ilvl w:val=\"{level}\"/>{}", &numbers[..i], without(&numbers[i..], &["w:ilvl"])), main_look(p)));
        }
        let name = if level == 0 { "list bullet".to_string() } else { format!("list bullet {}", level + 1) };
        if let Some(s) = self.d.styles.named(&name) {
            return Ok((format!("<w:pPr><w:pStyle w:val=\"{}\"/></w:pPr>", escape(&s.id)), String::new()));
        }
        let id = match self.new_list {
            Some(id) => id,
            None => *self.new_list.insert(self.d.lists()?.2),
        };
        let style = self.d.styles.named("list paragraph").map(|s| format!("<w:pStyle w:val=\"{}\"/>", escape(&s.id))).unwrap_or_default();
        Ok((format!("<w:pPr>{style}<w:numPr><w:ilvl w:val=\"{level}\"/><w:numId w:val=\"{id}\"/></w:numPr></w:pPr>"), String::new()))
    }
}

/// A heading's style, for a document that has none.
fn heading_style(n: usize) -> String {
    let size = [32, 28, 26, 24, 24, 22, 22, 22, 22][n.clamp(1, 9) - 1];
    format!("<w:style w:type=\"paragraph\" w:styleId=\"Heading{n}\"><w:name w:val=\"heading {n}\"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before=\"240\" w:after=\"80\"/><w:outlineLvl w:val=\"{}\"/></w:pPr><w:rPr><w:b/><w:sz w:val=\"{size}\"/></w:rPr></w:style>", n - 1)
}

/// The words of one cell changed to `new`.
fn recell(c: &page::Cell, new: &str, part: &Part, e: &mut Edits) -> Result<(), String> {
    let was = cell_text(c);
    if was == new {
        return Ok(());
    }
    if c.more {
        return Err(format!("The cell that says \"{}\" holds a table or a form field, so it cannot be changed here.", short(&was)));
    }
    let want: Vec<&str> = new.split(NEXT.trim()).map(str::trim).collect();
    let many = c.paras.len();
    for (i, p) in c.paras.iter().enumerate() {
        match want.get(i) {
            Some(w) if p.text().trim() != *w => {
                reword(p, w, true, e)?;
            }
            Some(_) => {}
            // A paragraph taken out of a cell; its first always stays.
            None if p.items.iter().any(|i| i.what == What::Fixed) => return Err(format!("A picture or a note in the cell \"{}\" stays where it is: keep it in the line.", short(&was))),
            None => e.put(p.at.0, p.at.1, ""),
        }
    }
    if let Some(last) = c.paras.last().filter(|_| want.len() > many) {
        let props = plain_look(last.props.map_or("", |(a, b)| &part.xml[a..b]));
        let look = main_look(last);
        e.put(last.at.1, last.at.1, want[many..].iter().map(|w| fresh(&props, &look, &toks(w, &[], true))).collect::<String>());
    }
    Ok(())
}

/// A new row like `like`, holding these words.
fn new_row(like: &Row, words: &[String], part: &Part) -> Result<String, String> {
    if like.cells.len() != words.len() {
        return Err(format!("A row of that table has {} cells, and the new line has {}: | {} |.", like.cells.len(), words.len(), short(&words.join(" | "))));
    }
    if like.cells.iter().any(|c| c.tall) {
        return Err("The table joins cells across rows there, so a row cannot be added beside them here. Say so, and leave it to the person.".into());
    }
    let mut out = format!("<w:tr>{}", without(&like.props, &["w:tblHeader", "w:ins", "w:del", "w:trPrChange", "w:cnfStyle"]));
    for (c, w) in like.cells.iter().zip(words) {
        let (props, look) = c.paras.first().map_or((String::new(), String::new()), |p| (plain_look(p.props.map_or("", |(a, b)| &part.xml[a..b])), main_look(p)));
        let paras: String = w.split(NEXT.trim()).map(|w| fresh(&props, &look, &toks(w.trim(), &[], true))).collect();
        out.push_str(&format!("<w:tc>{}{paras}</w:tc>", without(&c.props, &["w:tcPrChange", "w:cnfStyle", "w:cellIns", "w:cellDel"])));
    }
    out.push_str("</w:tr>");
    Ok(out)
}

/// A whole new table, its first row as headings: like one the document has with as many columns, or plain with thin lines.
fn new_table(rows: &[Vec<String>], part: &Part) -> Result<String, String> {
    let n = rows[0].len();
    if rows.iter().any(|r| r.len() != n) {
        return Err("Every row of a new table needs the same number of cells.".into());
    }
    let row = |i: usize| match &part.blocks[i] {
        Block::Row(r) => Some(r),
        _ => None,
    };
    for t in &part.tables {
        let all: Vec<&Row> = t.rows.iter().filter_map(|&i| row(i)).collect();
        if all.len() > 1 && all.iter().all(|r| r.cells.len() == n && !r.cells.iter().any(|c| c.tall || c.props.contains("<w:gridSpan"))) {
            let body: String = rows.iter().enumerate().map(|(i, w)| new_row(all[usize::from(i > 0)], w, part)).collect::<Result<String, _>>()?;
            return Ok(format!("<w:tbl>{}{}{body}</w:tbl>", t.props, t.grid));
        }
    }
    let line = |side: &str| format!("<w:{side} w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"auto\"/>");
    let props = part.tables.iter().map(|t| t.props.clone()).find(|p| p.contains("<w:tblStyle")).unwrap_or_else(|| {
        format!("<w:tblPr><w:tblW w:w=\"5000\" w:type=\"pct\"/><w:tblBorders>{}</w:tblBorders></w:tblPr>", ["top", "left", "bottom", "right", "insideH", "insideV"].map(line).concat())
    });
    let grid = format!("<w:tblGrid>{}</w:tblGrid>", "<w:gridCol/>".repeat(n));
    let mut body = String::new();
    for (i, r) in rows.iter().enumerate() {
        let cells: String = r.iter().map(|w| {
            let mut t = toks(w, &[], true);
            t.iter_mut().for_each(|t| t.bold |= i == 0 && t.what == What::Char);
            format!("<w:tc>{}</w:tc>", fresh("", "", &t))
        }).collect();
        body.push_str(&format!("<w:tr>{cells}</w:tr>"));
    }
    Ok(format!("<w:tbl>{props}{grid}{body}</w:tbl>"))
}

/// A line of a table that only draws the rule under its headings.
fn rule(line: &str) -> bool {
    let t = line.trim();
    t.starts_with('|') && t.contains("--") && t.chars().all(|c| matches!(c, '|' | '-' | ':' | ' '))
}

fn is_label(line: &str) -> bool {
    line.starts_with("--- ") && line.ends_with(" ---") && line.len() > 8
}

/// `was` with the lines of `now`: the new file, what it now shows, and anything worth saying.
pub fn change(bytes: Vec<u8>, was: &str, now: &str) -> Result<Done, String> {
    let d = load(Pack::open(bytes)?)?;
    let old = lines(&d)?;
    if joined(&old) != was {
        return Err(super::MOVED_ON.into());
    }
    if d.pack.names().iter().any(|n| n.starts_with("_xmlsignatures/")) {
        return Err(super::SIGNED.into());
    }
    if d.locked {
        return Err("The document is protected against changes. Say so, and leave it to the person to unlock it in Word.".into());
    }
    let now = now.replace("\r\n", "\n");
    let mut new: Vec<&str> = now.strip_suffix('\n').unwrap_or(&now).split('\n').collect();
    let a: Vec<&str> = old.iter().map(|l| l.text.trim_end()).collect();
    let b: Vec<&str> = new.iter().map(|l| l.trim_end()).collect();
    if a.len().abs_diff(b.len()) > 20_000 {
        return Err("That changes too much of the document at once: change a part of it at a time.".into());
    }
    // Lines a person writes between paragraphs only to part them: the document parts them itself.
    let spaced = old.iter().any(|l| l.text.trim().is_empty());
    let kept: Vec<bool> = {
        let stay: std::collections::HashSet<usize> = alike(&a, &b).into_iter().map(|p| p.1).collect();
        b.iter().enumerate().map(|(i, l)| stay.contains(&i) || !((l.is_empty() && !spaced) || rule(l))).collect()
    };
    let mut k = kept.iter();
    new.retain(|_| *k.next().unwrap_or(&true));
    let b: Vec<&str> = new.iter().map(|l| l.trim_end()).collect();

    let mut w = Writer { d: &d, old: &old, edits: d.parts.iter().map(|_| Edits::default()).collect(), want: Vec::new(), looks: Looks { d: &d, new_headings: Vec::new(), new_list: None }, count: 0 };
    let mut pairs = alike(&a, &b);
    pairs.push((a.len(), b.len()));
    let (mut i, mut j) = (0, 0);
    for (x, y) in pairs {
        w.hunk(i..x, &new[j..y])?;
        if x < old.len() {
            w.want.push((old[x].part, old[x].text.clone()));
        }
        i = x + 1;
        j = y + 1;
    }
    let Writer { edits, want, looks, count, .. } = w;
    let (headings, list) = (looks.new_headings, looks.new_list);
    // A header left with no words is no longer shown, nor is the line that names it.
    let silent: Vec<bool> = d.parts.iter().enumerate().map(|(i, p)| !p.label.is_empty() && !want.iter().any(|(w, t)| *w == i && *t != p.label && !marks_only(t))).collect();
    let want: Vec<String> = want.into_iter().filter(|(i, _)| !silent[*i]).map(|w| w.1).collect();
    if count == 0 {
        return Err("Nothing in the document would change.".into());
    }
    let mut notes = Vec::new();
    if d.tracked {
        notes.push("Track Changes is on in this document, and these changes are made without its marks: tell the person".to_string());
    }
    let contents = d.parts[0].xml.contains("TOC \\") && want.iter().filter(|l| l.starts_with('#')).ne(old.iter().map(|l| &l.text).filter(|l| l.starts_with('#')));
    if contents {
        notes.push("the table of contents shows the old headings until it is updated in Word".into());
    }
    let mut out: Vec<(String, String)> = Vec::new();
    for (p, e) in d.parts.iter().zip(edits) {
        if !e.is_empty() {
            out.push((p.name.clone(), e.apply(&p.xml)?));
        }
    }
    if !headings.is_empty() {
        let part = d.styles_part.clone().ok_or("The document has no styles, so a heading cannot be added to it here.")?;
        let text = d.pack.text(&part)?;
        let end = text.rfind("</w:styles>").ok_or("The document's styles cannot be read, so a heading cannot be added to it here.")?;
        out.push((part, format!("{}{}{}", &text[..end], headings.iter().map(|n| heading_style(*n)).collect::<String>(), &text[end..])));
    }
    let mut join_list = None;
    if let Some(id) = list {
        let (part, text, fresh) = d.with_list(id)?;
        if fresh {
            // The kind of link is written as the document's own links are.
            let kind = rels(&d.pack, &d.parts[0].name)?.into_iter().find_map(|r| r.kind.rfind("/relationships/").map(|i| format!("{}/relationships/numbering", &r.kind[..i])));
            join_list = Some((part.clone(), kind.unwrap_or_else(|| "http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering".into())));
        }
        out.push((part, text));
    }
    let main = d.parts[0].name.clone();
    let mut pack = d.pack;
    if let Some((part, kind)) = join_list {
        super::parts::join(&mut pack, &main, &part, &kind, "application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml")?;
    }
    for (name, text) in out {
        pack.put(&name, text.into_bytes());
    }
    pack.sound()?;
    let bytes = pack.write()?;

    // Read again from the bytes: nothing is handed back that does not say, line for line, what was asked.
    let made = lines(&load(Pack::open(bytes.clone())?)?)?;
    let agree = |x: &str, y: &str| x.split_whitespace().eq(y.split_whitespace());
    if made.len() != want.len() || made.iter().zip(&want).any(|(m, w)| !agree(&m.text, w)) {
        let at = made.iter().zip(&want).position(|(m, w)| !agree(&m.text, w)).unwrap_or(made.len().min(want.len()));
        return Err(format!("{} (line {}: \"{}\")", super::NOT_RIGHT, at + 1, short(want.get(at).map_or("", String::as_str))));
    }
    Ok(Done { bytes, text: joined(&made), notes, count, what: "line" })
}

/// The old lines that go, each by its part and its block.
type Going = std::collections::HashSet<(usize, usize)>;

struct Writer<'a> {
    d: &'a Doc,
    old: &'a [Line],
    edits: Vec<Edits>,
    /// Every line the new document should show.
    want: Vec<(usize, String)>,
    looks: Looks<'a>,
    count: usize,
}

impl Writer<'_> {
    /// The lines between two that stayed: some changed, some gone, some new.
    fn hunk(&mut self, gone: std::ops::Range<usize>, new: &[&str]) -> Result<(), String> {
        if gone.is_empty() && new.is_empty() {
            return Ok(());
        }
        if let Some(l) = self.old[gone.clone()].iter().find(|l| l.block.is_none()) {
            return Err(format!("The line {} is gone or changed. It names a part of the document: put it back.", l.text));
        }
        if let Some(l) = new.iter().find(|l| is_label(l)) {
            return Err(format!("{l}: a header, a footer or a set of notes cannot be added here. Say so, and leave it to the person."));
        }
        let d = self.d;
        let blocks: Vec<&Block> = gone.clone().filter_map(|i| self.old[i].block.map(|b| &d.parts[self.old[i].part].blocks[b])).collect();
        let mut pairs = paired(&blocks, new);
        pairs.push((blocks.len(), new.len()));
        let (mut i, mut j) = (0, 0);
        // What really goes: a line that became another one stays.
        let going: Going = (0..blocks.len()).filter(|n| !pairs.iter().any(|p| p.0 == *n)).map(|n| (self.old[gone.start + n].part, self.old[gone.start + n].block.unwrap_or(0))).collect();
        for (x, y) in pairs {
            // What is new goes after the last line before it, whether that one stays or goes.
            self.add(gone.start + i, &new[j..y], &going)?;
            for g in i..x {
                self.take_out(gone.start + g, &going)?;
            }
            if x < blocks.len() {
                self.rewrite(gone.start + x, new[y])?;
            }
            i = x + 1;
            j = y + 1;
        }
        Ok(())
    }

    fn rewrite(&mut self, at: usize, new: &str) -> Result<(), String> {
        let l = &self.old[at];
        let part = &self.d.parts[l.part];
        let Some(b) = l.block else { return Ok(()) };
        self.count += 1;
        let e = &mut self.edits[l.part];
        match &part.blocks[b] {
            Block::Thing(_, s) => return Err(format!("{s} cannot be changed here.")),
            Block::Row(r) => {
                let cells = row_cells(new).unwrap_or_default();
                for (c, w) in r.cells.iter().zip(&cells) {
                    recell(c, w, part, e)?;
                }
                let shown: Vec<String> = r.cells.iter().zip(&cells).map(|(c, w)| if cell_text(c) == *w { w.clone() } else { unbolded(w, &cell_text(c)) }).map(|c| c.replace('|', "\\|")).collect();
                self.want.push((l.part, format!("| {} |", shown.join(" | "))));
            }
            Block::Para(p) => {
                let (mark, text) = parse(new);
                // A mark of a deeper level than the document can show reads back as the deepest.
                if mark != p.mark {
                    let (before, after) = (b.checked_sub(1).filter(|&i| part.home[i] == part.home[b]), Some(b + 1).filter(|&i| i < part.blocks.len() && part.home[i] == part.home[b]));
                    let (props, _) = self.looks.of(part, &mark, before, after)?;
                    // Where a section ends is written in its last paragraph, and stays there.
                    let section = p.props.map(|(x, y)| &part.xml[x..y]).and_then(|x| Some(&x[x.find("<w:sectPr")?..x.rfind("</w:pPr>")?])).unwrap_or("");
                    let props = if section.is_empty() { props } else if props.is_empty() { format!("<w:pPr>{section}</w:pPr>") } else { props.replace("</w:pPr>", &format!("{section}</w:pPr>")) };
                    match p.props {
                        Some((x, y)) => e.put(x, y, props),
                        None if p.empty => return Err("An empty line cannot be made a heading or a list item: write its words with it.".into()),
                        None => e.put(p.open_end, p.open_end, props),
                    }
                }
                let text = if p.text() == text { text.to_string() } else { reword(p, text, true, e)? };
                self.want.push((l.part, line_of(&mark, &text)));
            }
        }
        Ok(())
    }

    fn take_out(&mut self, at: usize, out: &Going) -> Result<(), String> {
        let l = &self.old[at];
        let part = &self.d.parts[l.part];
        let Some(b) = l.block else { return Ok(()) };
        self.count += 1;
        let going = |i: usize| out.contains(&(l.part, i));
        match &part.blocks[b] {
            Block::Thing(at, _) => self.edits[l.part].put(at.0, at.1, ""),
            Block::Row(r) => {
                let t = &part.tables[r.table];
                if t.rows.iter().all(|&i| going(i)) {
                    // The whole table goes with its first row.
                    if t.rows.first() == Some(&b) {
                        self.edits[l.part].put(t.at.0, t.at.1, "");
                    }
                } else if r.cells.iter().any(|c| c.tall) {
                    return Err(format!("The row \"{}\" is joined to the rows beside it, so it cannot be taken out here.", short(&l.text)));
                } else {
                    self.edits[l.part].put(r.at.0, r.at.1, "");
                }
            }
            Block::Para(p) => {
                if p.section || !p.held.is_empty() {
                    let why = if p.section { "a section of the document ends in it, with its page size and headers" } else { p.held };
                    return Err(format!("The line \"{}\" cannot be taken out: {why}. Change its words instead.", short(&l.text)));
                }
                if !part.label.is_empty() && part.label.contains("notes") {
                    return Err("A footnote is taken out by the person, in Word, where its number goes with it. Its words can be changed here.".into());
                }
                let home = part.home[b];
                let others = (0..part.blocks.len()).filter(|&i| part.home[i] == home && !going(i)).count() + part.homes[home].blocks.saturating_sub((0..part.blocks.len()).filter(|&i| part.home[i] == home).count());
                let first = (0..part.blocks.len()).find(|&i| part.home[i] == home) == Some(b);
                if others == 0 && first {
                    // A page or a box needs one paragraph: the last one left is emptied.
                    let props = p.props.map_or("", |(x, y)| &part.xml[x..y]);
                    self.edits[l.part].put(p.at.0, p.at.1, format!("<w:p>{props}{}</w:p>", p.bookmarks));
                    self.want.push((l.part, p.mark.clone()));
                } else {
                    self.edits[l.part].put(p.at.0, p.at.1, p.bookmarks.clone());
                }
            }
        }
        Ok(())
    }

    /// New lines put before line `at` of the old ones, `out` being those that go.
    fn add(&mut self, at: usize, new: &[&str], out: &Going) -> Result<(), String> {
        if new.is_empty() {
            return Ok(());
        }
        let d = self.d;
        let before = at.checked_sub(1).map(|i| &self.old[i]);
        let after = self.old.get(at);
        // A line that names a part has the part after it; any other line is in the part of the one before.
        let part_i = match (before, after) {
            (Some(b), None) => b.part,
            (Some(b), _) if b.block.is_some() => b.part,
            (_, Some(a)) => a.part,
            (None, None) => 0,
        };
        let part = &d.parts[part_i];
        if part.label.contains("notes") {
            return Err("A line cannot be added among the notes: a note is made by the person, in Word, where its number is placed. Its words can be changed here.".into());
        }
        let before = before.filter(|l| l.part == part_i).and_then(|l| l.block);
        let after = after.filter(|l| l.part == part_i).and_then(|l| l.block);
        // A table all of whose rows go is not one to add rows to.
        let going = |t: usize| part.tables[t].rows.iter().all(|r| out.contains(&(part_i, *r)));
        let row = |i: Option<usize>| i.and_then(|i| match &part.blocks[i] {
            Block::Row(r) => Some(r),
            _ => None,
        });
        let deep = |i: usize| part.homes[part.home[i]].deep;
        let spot = |i: usize, past: bool| {
            let at = match &part.blocks[i] {
                Block::Row(r) => part.tables[r.table].at,
                b => b.at(),
            };
            if past { at.1 } else { at.0 }
        };
        let (place, home) = match (before, after) {
            (Some(b), Some(a)) if deep(a) < deep(b) => (spot(a, false), part.home[a]),
            (Some(b), _) => (spot(b, true), part.home[b]),
            (None, Some(a)) => (spot(a, false), part.home[a]),
            (None, None) => return Err("The document has no paragraph to write beside, so nothing can be added here.".into()),
        };
        let cut = matches!((row(before), row(after)), (Some(r), Some(s)) if r.table == s.table);
        let above = row(before).map(|r| r.table).filter(|&t| !going(t));
        let below = row(after).map(|r| r.table).filter(|&t| !going(t));
        let mut last_row = above;
        let mut i = 0;
        while i < new.len() {
            self.count += 1;
            if row_cells(new[i]).is_none() {
                if cut {
                    return Err(format!("\"{}\" would stand between two rows of a table. Put it before or after the table, or write it as a row: | … |.", short(new[i])));
                }
                last_row = None;
                let (mark, text) = parse(new[i]);
                let (props, look) = self.looks.of(part, &mark, before.filter(|&b| row(Some(b)).is_none()), after.filter(|&a| row(Some(a)).is_none()))?;
                let t = toks(text, &[], true);
                no_marks(text)?;
                self.edits[part_i].put(place, place, fresh(&props, &look, &t));
                self.want.push((part_i, line_of(&mark, &shown(&t))));
                i += 1;
                continue;
            }
            let end = (i..new.len()).find(|&k| row_cells(new[k]).is_none()).unwrap_or(new.len());
            let rows: Vec<Vec<String>> = (i..end).filter_map(|k| row_cells(new[k])).collect();
            let table = last_row.or(below.filter(|_| end == new.len()));
            let text = match table {
                Some(t) => {
                    let all = &part.tables[t].rows;
                    // Beside the headings, a new row looks like the rows under them.
                    let near = if last_row.is_some() { before } else { after };
                    let like = near.and_then(|n| all.iter().position(|&r| r == n)).map_or(0, |k| if k == 0 && all.len() > 1 { 1 } else { k });
                    let Some(like) = row(all.get(like).copied()) else { return Err("That table has no row to follow.".into()) };
                    rows.iter().map(|r| new_row(like, r, part)).collect::<Result<String, _>>()?
                }
                None => {
                    if part.homes[home].deep > 1 && after.map_or(true, |f| part.home[f] != home) {
                        return Err("A table cannot be the last thing in a box or a header.".into());
                    }
                    new_table(&rows, part)?
                }
            };
            let at = match table {
                Some(_) if last_row.is_some() => row(before).map_or(place, |r| r.at.1),
                Some(_) => row(after).map_or(place, |r| r.at.0),
                None => place,
            };
            self.edits[part_i].put(at, at, text);
            self.count += rows.len() - 1;
            for r in &rows {
                self.want.push((part_i, format!("| {} |", r.iter().map(|c| unbolded(c, "").replace('|', "\\|")).collect::<Vec<_>>().join(" | "))));
            }
            last_row = None;
            i = end;
        }
        Ok(())
    }
}

/// New words may not name something only the document can hold: written as words, it would read as if it were there.
fn no_marks(text: &str) -> Result<(), String> {
    match ["[picture]", "[chart]", "[equation]", "[drawing]", "[section break]", "[text box:", "[footnote ", "[endnote "].iter().find(|m| text.contains(**m)) {
        Some(m) => Err(format!("{}] stands for something in the document and cannot be added as words: the person adds it in Word.", m.trim_end_matches([']', ' ', ':']))),
        None => Ok(()),
    }
}

/// Whether a line holds no words, only marks or nothing.
fn marks_only(t: &str) -> bool {
    let mut deep = 0;
    parse(t).1.chars().all(|c| {
        deep += i32::from(c == '[') - i32::from(c == ']');
        deep > 0 || matches!(c, ']' | '|') || c.is_whitespace()
    })
}

/// Words as they read once `**` around some of them has become bold.
fn unbolded(new: &str, was: &str) -> String {
    shown(&toks(new, &[], !was.contains("**")))
}

fn line_of(mark: &str, text: &str) -> String {
    let p = Block::Para(Para { mark: mark.to_string(), items: vec![Item { show: text.to_string(), what: What::Char, at: (0, 0), run: None, text: None, linked: false, out: 0 }], ..Para::default() });
    p.line()
}

#[cfg(test)]
#[path = "word_tests.rs"]
mod tests;
