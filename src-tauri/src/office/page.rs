// ==============================================================
// Reading a Word document
//
// Each paragraph, and each row of a table, with every character in it and
// where that character is written, so that a change can replace those
// characters alone (word.rs). What is not a character, a picture, a
// footnote's number, an equation, stands in the text as a mark in square
// brackets and is never taken apart.
// ==============================================================

use super::values::BREAK;
use super::xml::{self, Kind, Piece};

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum What {
    Char,
    /// A tab or a line break: an element of its own, which may come and go.
    Mark,
    /// A picture and the like: it stays.
    Fixed,
}

pub struct Item {
    /// The character, or the mark it is shown as.
    pub show: String,
    pub what: What,
    pub at: (usize, usize),
    pub run: Option<usize>,
    /// Which piece of text it is a character of.
    pub text: Option<usize>,
    /// Inside a link or a field, whose look is its own.
    pub linked: bool,
    /// Where what it lies in ends, a link or a field whole: what is put there is outside it.
    pub out: usize,
}

pub struct Run {
    /// Its look, as written, or ''.
    pub look: String,
}

pub struct Text {
    pub open: (usize, usize),
    /// Whether spaces at its ends are kept.
    pub keeps: bool,
}

#[derive(Default)]
pub struct Para {
    pub at: (usize, usize),
    pub open_end: usize,
    /// Where its closing tag starts; the end of an empty one.
    pub close: usize,
    pub empty: bool,
    /// Its own properties, where they lie.
    pub props: Option<(usize, usize)>,
    /// `## `, `- ` or ''.
    pub mark: String,
    pub items: Vec<Item>,
    pub runs: Vec<Run>,
    pub texts: Vec<Text>,
    pub section: bool,
    /// Why it cannot be taken out whole, or ''.
    pub held: &'static str,
    /// Bookmarks in it, as written, which other places may lead to.
    pub bookmarks: String,
}

pub struct Cell {
    /// Its opening tag's end and its properties, as written.
    pub props: String,
    pub paras: Vec<Para>,
    /// Holds more than paragraphs.
    pub more: bool,
    /// Tables inside it, which are not read.
    pub tables: usize,
    /// Joined to the cells above or below it.
    pub tall: bool,
}

pub struct Row {
    pub at: (usize, usize),
    pub table: usize,
    pub props: String,
    pub cells: Vec<Cell>,
}

pub enum Block {
    Para(Para),
    Row(Row),
    /// Something shown and left alone.
    Thing((usize, usize), String),
}

pub struct Table {
    pub at: (usize, usize),
    pub rows: Vec<usize>,
    /// Its properties and its columns, as written.
    pub props: String,
    pub grid: String,
}

/// What blocks lie in: the page itself, or a box in it.
pub struct Home {
    pub deep: usize,
    pub blocks: usize,
}

pub struct Part {
    pub name: String,
    pub xml: String,
    /// The line that stands before it, '' for the page itself.
    pub label: String,
    pub blocks: Vec<Block>,
    pub home: Vec<usize>,
    pub tables: Vec<Table>,
    pub homes: Vec<Home>,
}

/// A paragraph style: its id, its name in small letters, the one it is based on, its list level if it makes a list.
pub struct Style {
    pub id: String,
    pub name: String,
    pub based: String,
    pub list: Option<bool>,
}

#[derive(Default)]
pub struct Styles(pub Vec<Style>);

impl Styles {
    pub fn read(text: &str) -> Result<Styles, String> {
        let mut out: Vec<Style> = Vec::new();
        let mut on = false;
        for p in xml::walk(text) {
            let p = p?;
            match (p.kind, p.name) {
                (Kind::Open, "w:style") => {
                    on = p.attr("w:type").as_deref() == Some("paragraph");
                    if on {
                        out.push(Style { id: p.attr("w:styleId").unwrap_or_default(), name: String::new(), based: String::new(), list: None });
                    }
                }
                (Kind::Close, "w:style") => on = false,
                (Kind::Open | Kind::Empty, name) if on => {
                    let Some(s) = out.last_mut() else { continue };
                    let val = || p.attr("w:val").unwrap_or_default();
                    match name {
                        "w:name" => s.name = val().to_lowercase(),
                        "w:basedOn" => s.based = val(),
                        "w:numId" => s.list = Some(val() != "0"),
                        _ => {}
                    }
                }
                _ => {}
            }
        }
        Ok(Styles(out))
    }

    fn chain<'a>(&'a self, id: &str) -> impl Iterator<Item = &'a Style> {
        let mut at = self.0.iter().find(|s| s.id == id);
        let mut left = 20;
        std::iter::from_fn(move || {
            let s = at?;
            left -= 1;
            at = if left > 0 { self.0.iter().find(|n| n.id == s.based) } else { None };
            Some(s)
        })
    }

    /// Which heading a style is, itself or by what it is based on.
    pub fn heading(&self, id: &str) -> Option<usize> {
        self.chain(id).find_map(|s| s.name.strip_prefix("heading ")?.trim().parse().ok().filter(|n| (1..=9).contains(n)))
    }

    fn list(&self, id: &str) -> bool {
        self.chain(id).find_map(|s| s.list).unwrap_or(false)
    }

    pub fn named(&self, name: &str) -> Option<&Style> {
        self.0.iter().find(|s| s.name == name)
    }
}

struct Reader<'a> {
    xml: &'a str,
    pieces: Vec<Piece<'a>>,
    /// Where each opening piece's closing one is, by number; itself for the others.
    ends: Vec<usize>,
    styles: &'a Styles,
    out: Part,
    deep: usize,
}

/// The fields a paragraph's line runs through: how many are open, and the first thing in the one that is.
#[derive(Default)]
struct Fields {
    open: i32,
    torn: bool,
    from: Option<usize>,
}

/// Blocks inside blocks past this are left out of reach.
const DEEPEST: usize = 40;

/// A part read into its blocks.
pub fn read(name: &str, xml: String, styles: &Styles) -> Result<Part, String> {
    let empty = Part { name: name.to_string(), xml: String::new(), label: String::new(), blocks: Vec::new(), home: Vec::new(), tables: Vec::new(), homes: Vec::new() };
    let mut out = {
        let pieces = xml::walk(&xml).collect::<Result<Vec<_>, _>>()?;
        let mut ends: Vec<usize> = (0..pieces.len()).collect();
        let mut open = Vec::new();
        for (i, p) in pieces.iter().enumerate() {
            match p.kind {
                Kind::Open => open.push(i),
                Kind::Close => match open.pop() {
                    Some(o) if pieces[o].name == p.name => ends[o] = i,
                    _ => return Err("The document is damaged inside, so it was left as it is.".into()),
                },
                _ => {}
            }
        }
        if !open.is_empty() || xml.contains("<![CDATA[") {
            return Err("The document is damaged inside, so it was left as it is.".into());
        }
        let root = pieces.iter().position(|p| p.kind == Kind::Open).ok_or("The document is empty.")?;
        if !pieces[root].name.starts_with("w:") {
            return Err("The document is written in a way this app does not read, so it was left as it is.".into());
        }
        let mut r = Reader { xml: &xml, ends, styles, out: empty, deep: 0, pieces };
        let end = r.ends[root];
        r.inside(root + 1, end)?;
        r.out
    };
    out.xml = xml;
    Ok(out)
}

impl<'a> Reader<'a> {
    /// The elements directly between two pieces.
    fn children(&self, from: usize, to: usize) -> Vec<usize> {
        let mut out = Vec::new();
        let mut i = from;
        while i < to {
            if matches!(self.pieces[i].kind, Kind::Open | Kind::Empty) {
                out.push(i);
            }
            i = self.ends[i] + 1;
        }
        out
    }
    fn child(&self, i: usize, name: &str) -> Option<usize> {
        self.children(i + 1, self.ends[i]).into_iter().find(|&c| self.pieces[c].name == name)
    }
    fn range(&self, i: usize) -> (usize, usize) {
        (self.pieces[i].start, self.pieces[self.ends[i]].end)
    }
    fn raw(&self, i: usize) -> String {
        let (a, b) = self.range(i);
        self.xml[a..b].to_string()
    }

    /// Everything a part holds: the page, or each footnote in turn.
    fn inside(&mut self, from: usize, to: usize) -> Result<(), String> {
        let kids = self.children(from, to);
        let boxes: Vec<usize> = kids.iter().copied().filter(|&k| matches!(self.pieces[k].name, "w:body" | "w:footnote" | "w:endnote")).collect();
        if boxes.is_empty() {
            return self.blocks(from, to);
        }
        for b in boxes {
            // The lines drawn above footnotes are kept as notes too.
            if self.pieces[b].attr("w:type").is_some_and(|t| t != "normal") {
                continue;
            }
            self.blocks(b + 1, self.ends[b])?;
        }
        Ok(())
    }

    fn blocks(&mut self, from: usize, to: usize) -> Result<(), String> {
        self.deep += 1;
        if self.deep > DEEPEST {
            return Err("The document is nested too deeply to work with here.".into());
        }
        let home = self.out.homes.len();
        self.out.homes.push(Home { deep: self.deep, blocks: 0 });
        for k in self.children(from, to) {
            match self.pieces[k].name {
                "w:p" => {
                    let p = self.para(k)?;
                    self.push(Block::Para(p), home);
                }
                "w:tbl" => self.table(k, home)?,
                "w:sdt" => {
                    if let Some(c) = self.child(k, "w:sdtContent") {
                        self.out.homes[home].blocks += 1;
                        self.blocks(c + 1, self.ends[c])?;
                    }
                }
                "w:customXml" | "w:smartTag" => {
                    self.out.homes[home].blocks += 1;
                    self.blocks(k + 1, self.ends[k])?;
                }
                "w:altChunk" => self.push(Block::Thing(self.range(k), "[another document]".into()), home),
                "mc:AlternateContent" | "m:oMathPara" => {
                    let what = self.drawn(k);
                    self.push(Block::Thing(self.range(k), what), home);
                }
                _ => {}
            }
        }
        self.deep -= 1;
        Ok(())
    }

    fn push(&mut self, b: Block, home: usize) {
        self.out.blocks.push(b);
        self.out.home.push(home);
        self.out.homes[home].blocks += 1;
    }

    /// Elements of one name, looked for through the boxes that may be drawn round them.
    fn through(&self, i: usize, name: &str) -> Vec<usize> {
        let mut out = Vec::new();
        for k in self.children(i + 1, self.ends[i]) {
            match self.pieces[k].name {
                n if n == name => out.push(k),
                "w:sdt" | "w:sdtContent" | "w:customXml" => out.extend(self.through(k, name)),
                _ => {}
            }
        }
        out
    }

    fn table(&mut self, t: usize, home: usize) -> Result<(), String> {
        let table = self.out.tables.len();
        let part = |r: &Self, n: &str| r.child(t, n).map(|i| r.raw(i)).unwrap_or_default();
        let (props, grid) = (part(self, "w:tblPr"), part(self, "w:tblGrid"));
        self.out.tables.push(Table { at: self.range(t), rows: Vec::new(), props, grid });
        self.out.homes[home].blocks += 1;
        for row in self.through(t, "w:tr") {
            let mut cells = Vec::new();
            for c in self.through(row, "w:tc") {
                let mut cell = Cell { props: self.child(c, "w:tcPr").map(|i| self.raw(i)).unwrap_or_default(), paras: Vec::new(), more: false, tables: 0, tall: false };
                cell.tall = cell.props.contains("<w:vMerge");
                self.cell(c, &mut cell)?;
                cells.push(cell);
            }
            let props = self.children(row + 1, self.ends[row]).into_iter().filter(|&k| matches!(self.pieces[k].name, "w:trPr" | "w:tblPrEx")).map(|k| self.raw(k)).collect();
            self.out.tables[table].rows.push(self.out.blocks.len());
            self.out.blocks.push(Block::Row(Row { at: self.range(row), table, props, cells }));
            self.out.home.push(home);
        }
        Ok(())
    }

    fn cell(&self, c: usize, cell: &mut Cell) -> Result<(), String> {
        for k in self.children(c + 1, self.ends[c]) {
            match self.pieces[k].name {
                "w:p" => cell.paras.push(self.para(k)?),
                "w:tbl" | "w:altChunk" | "mc:AlternateContent" => {
                    cell.more = true;
                    cell.tables += usize::from(self.pieces[k].name == "w:tbl");
                }
                "w:sdt" | "w:sdtContent" | "w:customXml" => {
                    // A paragraph in a box of its own is read and not added to.
                    cell.more = true;
                    self.cell(k, cell)?;
                }
                _ => {}
            }
        }
        Ok(())
    }

    fn para(&self, i: usize) -> Result<Para, String> {
        let p = &self.pieces[i];
        let at = self.range(i);
        let mut out = Para { at, open_end: p.end, close: self.pieces[self.ends[i]].start, empty: p.kind == Kind::Empty, ..Para::default() };
        if out.empty {
            out.close = at.1;
        }
        let mut f = Fields::default();
        for k in self.children(i + 1, self.ends[i]) {
            let first = out.items.len();
            self.line(k, &mut out, false, &mut f);
            let end = self.range(k).1;
            out.items[first..].iter_mut().for_each(|i| i.out = end);
            // A field is several runs: what is put after it goes after the last.
            if f.open > 0 {
                f.from.get_or_insert(first);
            } else if let Some(from) = f.from.take() {
                out.items[from..].iter_mut().filter(|i| i.linked).for_each(|i| i.out = end);
            }
        }
        if let Some(k) = self.child(i, "w:pPr") {
            out.props = Some(self.range(k));
            self.look(k, &mut out);
        }
        let raw = &self.xml[at.0..at.1];
        let count = |t: &str| raw.matches(t).count();
        if f.open != 0 || f.torn {
            out.held = "a field, such as a table of contents, runs through it";
        } else if count("<w:commentRangeStart") != count("<w:commentRangeEnd") {
            out.held = "a comment runs through it";
        } else if raw.contains("RangeStart ") && raw.contains("<w:move") || count("<w:permStart") != count("<w:permEnd") {
            out.held = "a tracked move or a permission runs through it";
        }
        if out.section {
            out.items.push(Item { show: "[section break]".into(), what: What::Fixed, at: (out.close, out.close), run: None, text: None, linked: false, out: out.close });
        }
        Ok(out)
    }

    /// The mark a paragraph's look puts before it.
    fn look(&self, props: usize, out: &mut Para) {
        let mut style = String::new();
        let (mut list, mut level) = (None, 0usize);
        for k in self.children(props + 1, self.ends[props]) {
            match self.pieces[k].name {
                "w:pStyle" => style = self.pieces[k].attr("w:val").unwrap_or_default(),
                "w:sectPr" => out.section = true,
                "w:numPr" => {
                    list = Some(true);
                    for n in self.children(k + 1, self.ends[k]) {
                        let v = self.pieces[n].attr("w:val").unwrap_or_default();
                        match self.pieces[n].name {
                            "w:ilvl" => level = v.parse().unwrap_or(0).min(8),
                            "w:numId" => list = Some(v != "0"),
                            _ => {}
                        }
                    }
                }
                _ => {}
            }
        }
        out.mark = if let Some(n) = self.styles.heading(&style) {
            format!("{} ", "#".repeat(n))
        } else if list.unwrap_or_else(|| self.styles.list(&style)) {
            format!("{}- ", "  ".repeat(level))
        } else {
            String::new()
        };
    }

    /// One thing in a paragraph's line: a run of words, or a box of runs.
    fn line(&self, k: usize, out: &mut Para, linked: bool, f: &mut Fields) {
        let linked = match self.pieces[k].name {
            "w:r" => return self.run(k, out, linked, f),
            "m:oMath" | "m:oMathPara" => {
                let at = self.range(k);
                return out.items.push(Item { show: "[equation]".into(), what: What::Fixed, at, run: None, text: None, linked, out: at.1 });
            }
            "w:bookmarkStart" | "w:bookmarkEnd" => return out.bookmarks.push_str(&self.raw(k)),
            "w:hyperlink" | "w:fldSimple" => true,
            "w:smartTag" | "w:sdt" | "w:sdtContent" | "w:ins" | "w:moveTo" | "w:customXml" | "w:dir" | "w:bdo" => linked,
            _ => return,
        };
        for c in self.children(k + 1, self.ends[k]) {
            self.line(c, out, linked, f);
        }
    }

    fn run(&self, r: usize, out: &mut Para, linked: bool, f: &mut Fields) {
        let run = out.runs.len();
        out.runs.push(Run { look: self.child(r, "w:rPr").map(|k| self.raw(k)).unwrap_or_default() });
        let linked = linked || f.open > 0;
        for k in self.children(r + 1, self.ends[r]) {
            let p = &self.pieces[k];
            let mut put = |show: String, what: What| out.items.push(Item { show, what, at: self.range(k), run: Some(run), text: None, linked, out: 0 });
            match p.name {
                "w:t" => {
                    if p.kind == Kind::Empty {
                        continue;
                    }
                    let text = out.texts.len();
                    out.texts.push(Text { open: (p.start, p.end), keeps: p.attr("xml:space").as_deref() == Some("preserve") });
                    let mut at = p.end;
                    let end = self.pieces[self.ends[k]].start;
                    while at < end {
                        let (c, n) = xml::entity(&self.xml[at..end]);
                        let show = if matches!(c, '\n' | '\r') { ' ' } else { c };
                        out.items.push(Item { show: show.to_string(), what: What::Char, at: (at, at + n), run: Some(run), text: Some(text), linked, out: 0 });
                        at += n;
                    }
                }
                "w:tab" | "w:ptab" => put("\t".into(), What::Mark),
                "w:br" => match p.attr("w:type").as_deref() {
                    Some("page") => put("[page break]".into(), What::Mark),
                    Some("column") => put("[column break]".into(), What::Fixed),
                    _ => put(BREAK.to_string(), What::Mark),
                },
                "w:cr" => put(BREAK.to_string(), What::Mark),
                "w:noBreakHyphen" => put("\u{2011}".into(), What::Mark),
                "w:sym" => put("[symbol]".into(), What::Fixed),
                "w:drawing" | "w:pict" | "w:object" | "mc:AlternateContent" | "w:ruby" => {
                    let what = self.drawn(k);
                    put(what, What::Fixed);
                }
                "w:footnoteReference" | "w:endnoteReference" => {
                    let kind = if p.name == "w:footnoteReference" { "footnote" } else { "endnote" };
                    put(format!("[{kind} {}]", p.attr("w:id").unwrap_or_default()), What::Fixed);
                }
                "w:fldChar" => match p.attr("w:fldCharType").as_deref() {
                    Some("begin") => f.open += 1,
                    Some("end") => {
                        f.open -= 1;
                        f.torn |= f.open < 0;
                    }
                    _ => {}
                },
                _ => {}
            }
        }
    }

    /// What a drawing is, in a word, with the words written in it.
    fn drawn(&self, i: usize) -> String {
        let (mut words, mut on, mut skip) = (String::new(), false, 0usize);
        let (mut chart, mut picture) = (false, false);
        for k in i..=self.ends[i] {
            let p = &self.pieces[k];
            // The older way of drawing the same thing, kept beside the newer one.
            if p.name == "mc:Fallback" && p.kind == Kind::Open {
                skip = self.ends[k];
            }
            if k < skip {
                continue;
            }
            match (p.kind, p.name) {
                (Kind::Open | Kind::Empty, "c:chart" | "cx:chart") => chart = true,
                (Kind::Open | Kind::Empty, "pic:pic" | "v:imagedata" | "a:blip") => picture = true,
                (Kind::Open, "w:t" | "a:t" | "m:t") => on = true,
                (Kind::Close, "w:t" | "a:t" | "m:t") => on = false,
                (Kind::Close, "w:p" | "a:p") if !words.ends_with(' ') && !words.is_empty() => words.push(' '),
                (Kind::Text, _) if on => words.push_str(&xml::unescape(p.raw)),
                _ => {}
            }
        }
        let words: String = words.replace(['[', ']', '\n', '\r', '|', BREAK, '¶'], " ").split_whitespace().collect::<Vec<_>>().join(" ").chars().take(200).collect();
        match (chart, picture, words.is_empty(), self.pieces[i].name) {
            (true, ..) => "[chart]".into(),
            (_, _, false, "m:oMathPara") => "[equation]".into(),
            (_, _, false, _) => format!("[text box: {words}]"),
            (_, true, ..) => "[picture]".into(),
            (.., "m:oMathPara") => "[equation]".into(),
            _ => "[drawing]".into(),
        }
    }
}

impl Para {
    pub fn text(&self) -> String {
        self.items.iter().map(|i| i.show.as_str()).collect()
    }
}

/// Paragraphs of one cell, on the row's one line.
pub const NEXT: &str = " ¶ ";

pub fn cell_text(c: &Cell) -> String {
    let mut words = c.paras.iter().map(|p| p.text().trim().to_string()).collect::<Vec<_>>().join(NEXT);
    words.push_str(&" [table]".repeat(c.tables));
    words.trim().to_string()
}

/// Whether plain words would read as a mark at the start of a line.
fn reads_as_mark(t: &str) -> bool {
    let hashes = t.bytes().take_while(|b| *b == b'#').count();
    ((1..=9).contains(&hashes) && t[hashes..].starts_with(' ')) || t.trim_start_matches(' ').starts_with("- ") || t.starts_with('|') || t.starts_with("--- ") || t.starts_with('\\')
}

impl Block {
    /// The block's line.
    pub fn line(&self) -> String {
        match self {
            Block::Para(p) => {
                let t = p.text();
                if p.mark.is_empty() && reads_as_mark(&t) { format!("\\{t}") } else { format!("{}{t}", p.mark) }
            }
            Block::Row(r) => {
                let cells: Vec<String> = r.cells.iter().map(|c| cell_text(c).replace('|', "\\|")).collect();
                format!("| {} |", cells.join(" | "))
            }
            Block::Thing(_, s) => s.clone(),
        }
    }

    pub fn at(&self) -> (usize, usize) {
        match self {
            Block::Para(p) => p.at,
            Block::Row(r) => r.at,
            Block::Thing(at, _) => *at,
        }
    }
}

/// A line as its mark and its words.
pub fn parse(line: &str) -> (String, &str) {
    if let Some(t) = line.strip_prefix('\\') {
        return (String::new(), t);
    }
    let hashes = line.bytes().take_while(|b| *b == b'#').count();
    if (1..=9).contains(&hashes) && line[hashes..].starts_with(' ') {
        return (line[..=hashes].to_string(), &line[hashes + 1..]);
    }
    let gap = line.len() - line.trim_start_matches(' ').len();
    if let Some(t) = line[gap..].strip_prefix("- ") {
        return (format!("{}- ", "  ".repeat((gap / 2).min(8))), t);
    }
    (String::new(), line)
}

/// A table row's line as its cells, or None for any other line.
pub fn row_cells(line: &str) -> Option<Vec<String>> {
    let t = line.trim().strip_prefix('|')?;
    let mut out = vec![String::new()];
    let mut cs = t.chars().peekable();
    while let Some(c) = cs.next() {
        match c {
            '\\' if cs.peek() == Some(&'|') => {
                cs.next();
                out.last_mut()?.push('|');
            }
            '|' => out.push(String::new()),
            c => out.last_mut()?.push(c),
        }
    }
    // The line ends with a |, after which there is nothing.
    if out.len() < 2 || !out.last()?.trim().is_empty() {
        return None;
    }
    out.pop();
    Some(out.into_iter().map(|c| c.trim().to_string()).collect())
}
