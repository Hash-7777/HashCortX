// ==============================================================
// Reading an Excel workbook
//
// Every sheet, and for each cell what it holds, how it looks and where in
// the part it is written, so that a change can replace that cell alone
// (sheet.rs). Results of formulas are the ones the file was saved with.
// ==============================================================

use std::collections::{BTreeMap, HashMap};

use super::formula::{self, Place};
use super::pack::Pack;
use super::parts::{main_part, rels, Rel};
use super::values::{look, Look, Val};
use super::xml::{self, Kind, Piece};

/// The most cells of one workbook worked with here.
const MOST_CELLS: usize = 400_000;

pub struct Formula {
    /// As the file keeps it, without `=`. '' for a cell filled from another's.
    pub text: String,
    /// Where its element lies.
    pub at: (usize, usize),
    pub kind: String,
    /// The group of cells one formula fills.
    pub group: Option<String>,
    pub area: Option<Place>,
}

pub struct Cell {
    pub row: u32,
    pub col: u32,
    pub at: (usize, usize),
    pub style: u32,
    pub formula: Option<Formula>,
    pub val: Val,
}

pub struct Row {
    pub num: u32,
    pub at: (usize, usize),
    /// Where its opening tag ends, and where its closing one starts; the same for an empty one.
    pub open_end: usize,
    pub close: usize,
    pub empty: bool,
    pub style: Option<u32>,
}

pub struct Table {
    pub part: String,
    pub name: String,
    pub area: Place,
    pub head: bool,
    pub totals: bool,
    pub columns: Vec<String>,
}

pub struct Grid {
    pub xml: String,
    /// `x:` where the part names its tags so, usually ''.
    pub prefix: String,
    pub rows: Vec<Row>,
    /// By row, then column.
    pub cells: BTreeMap<(u32, u32), Cell>,
    /// The element the rows are in: whole, the end of its opening tag, the start of its closing one.
    pub data: (usize, usize, usize, usize),
    pub merged: Vec<Place>,
    pub locked: bool,
    /// Where the block of cells in use is written.
    pub extent: Option<(usize, usize)>,
    /// Columns given a look: first, last, look.
    pub cols: Vec<(u32, u32, u32)>,
    pub tables: Vec<Table>,
    /// A row or a cell in it does not say where it is.
    pub unplaced: bool,
}

pub struct Sheet {
    pub name: String,
    pub hidden: bool,
    /// None for a sheet that is a chart.
    pub part: Option<String>,
    pub grid: Option<Grid>,
}

#[derive(Clone, Copy)]
pub struct Style {
    pub look: Look,
    pub locked: bool,
}

pub struct Book {
    pub pack: Pack,
    pub part: String,
    pub sheets: Vec<Sheet>,
    pub styles: Vec<Style>,
    pub styles_part: Option<String>,
    /// Whether it counts its days from 1904.
    pub later: bool,
    /// The names it gives to cells, each with what it stands for.
    pub names: Vec<(String, String)>,
    pub rels: Vec<Rel>,
}

/// A tag's name without its prefix.
pub fn local(name: &str) -> &str {
    name.rsplit(':').next().unwrap_or(name)
}

/// The text of the elements named `t` between two places, the readings of Japanese words left out.
fn text_in(xml: &str, from: usize, to: usize) -> Result<String, String> {
    let mut out = String::new();
    let (mut on, mut aside) = (false, 0);
    for p in xml::Walk::from(&xml[..to], from) {
        let p = p?;
        match (p.kind, local(p.name)) {
            (Kind::Open, "rPh") => aside += 1,
            (Kind::Close, "rPh") => aside -= 1,
            (Kind::Open, "t") => on = aside == 0,
            (Kind::Close, "t") => on = false,
            (Kind::Text, _) if on => out.push_str(&xml::unescape(p.raw)),
            _ => {}
        }
    }
    Ok(out)
}

fn strings(text: &str) -> Result<Vec<String>, String> {
    let mut out = Vec::new();
    let mut from = 0;
    for p in xml::walk(text) {
        let p = p?;
        match (p.kind, local(p.name)) {
            (Kind::Open, "si") => from = p.end,
            (Kind::Close, "si") => out.push(text_in(text, from, p.start)?),
            (Kind::Empty, "si") => out.push(String::new()),
            _ => {}
        }
    }
    Ok(out)
}

/// How each of the workbook's looks shows a number, and whether it locks its cell.
fn styles(text: &str) -> Result<Vec<Style>, String> {
    let mut codes: HashMap<u32, String> = HashMap::new();
    let mut out: Vec<Style> = Vec::new();
    let mut on = false;
    for p in xml::walk(text) {
        let p = p?;
        match (p.kind, local(p.name)) {
            (Kind::Open | Kind::Empty, "numFmt") => {
                if let Some(id) = p.attr("numFmtId").and_then(|n| n.parse().ok()) {
                    codes.insert(id, p.attr("formatCode").unwrap_or_default());
                }
            }
            (Kind::Open, "cellXfs") => on = true,
            (Kind::Close, "cellXfs") => on = false,
            (Kind::Open | Kind::Empty, "xf") if on => {
                let id = p.attr("numFmtId").and_then(|n| n.parse().ok()).unwrap_or(0);
                out.push(Style { look: look(id, codes.get(&id).map(String::as_str)), locked: true });
            }
            (Kind::Open | Kind::Empty, "protection") if on => {
                if let (Some(s), Some("0" | "false")) = (out.last_mut(), p.attr("locked").as_deref()) {
                    s.locked = false;
                }
            }
            _ => {}
        }
    }
    Ok(out)
}

fn yes(p: &Piece, name: &str) -> bool {
    matches!(p.attr(name).as_deref(), Some("1" | "true" | "on"))
}

/// One sheet's cells.
pub fn grid(text: String, strings: &[String], left: &mut usize) -> Result<Grid, String> {
    let mut g = Grid {
        xml: String::new(), prefix: String::new(), rows: Vec::new(), cells: BTreeMap::new(), data: (0, 0, 0, 0), merged: Vec::new(), locked: false,
        extent: None, cols: Vec::new(), tables: Vec::new(), unplaced: false,
    };
    let mut inside = false;
    let (mut row, mut col) = (0u32, 0u32);
    // The cell being read: its kind of value, and where its value or text started.
    let mut kind = String::new();
    let mut cell: Option<Cell> = None;
    let mut value = String::new();
    let mut from = 0;
    let mut root = true;
    let mut on_value = false;
    let mut formula_on = false;
    for p in xml::walk(&text) {
        let p = p?;
        let name = local(p.name);
        let opens = matches!(p.kind, Kind::Open | Kind::Empty);
        if opens && root {
            g.prefix = p.name[..p.name.len() - name.len()].to_string();
            root = false;
        }
        if !inside {
            match name {
                "sheetData" if opens => {
                    g.data = (p.start, p.end, p.end, p.end);
                    inside = p.kind == Kind::Open;
                }
                "dimension" if opens => g.extent = p.attr_at("ref").map(|(a, b)| (p.start + a, p.start + b)),
                "col" if opens => {
                    if let (Some(a), Some(b), Some(s)) = (p.attr("min"), p.attr("max"), p.attr("style")) {
                        if let (Ok(a), Ok(b), Ok(s)) = (a.parse(), b.parse(), s.parse()) {
                            g.cols.push((a, b, s));
                        }
                    }
                }
                "mergeCell" if opens => g.merged.extend(p.attr("ref").and_then(|r| formula::area(&r))),
                "sheetProtection" if opens => g.locked = yes(&p, "sheet"),
                _ => {}
            }
            continue;
        }
        match (p.kind, name) {
            (Kind::Close, "sheetData") => {
                inside = false;
                g.data.1 = p.end;
                g.data.3 = p.start;
            }
            (Kind::Open | Kind::Empty, "row") => {
                g.unplaced |= p.attr_at("r").is_none();
                row = p.attr("r").and_then(|r| r.parse().ok()).unwrap_or(row + 1);
                col = 0;
                if g.rows.last().is_some_and(|l| l.num >= row) || row == 0 || row > formula::LAST_ROW {
                    return Err("A sheet's rows are out of order, so the file was left as it is.".into());
                }
                let style = if yes(&p, "customFormat") { p.attr("s").and_then(|s| s.parse().ok()) } else { None };
                g.rows.push(Row { num: row, at: (p.start, p.end), open_end: p.end, close: p.end, empty: p.kind == Kind::Empty, style });
            }
            (Kind::Close, "row") => {
                if let Some(r) = g.rows.last_mut() {
                    r.at.1 = p.end;
                    r.close = p.start;
                }
            }
            (Kind::Open | Kind::Empty, "c") => {
                let here = p.attr("r").and_then(|r| formula::cell(&r));
                g.unplaced |= here.is_none();
                let (r, c) = here.unwrap_or((row, col + 1));
                if r != row || c <= col || c > formula::LAST_COL {
                    return Err("A sheet's cells are out of order, so the file was left as it is.".into());
                }
                col = c;
                *left = left.checked_sub(1).ok_or("The workbook holds too many cells to work with here.")?;
                kind = p.attr("t").unwrap_or_default();
                value.clear();
                let c = Cell { row, col, at: (p.start, p.end), style: p.attr("s").and_then(|s| s.parse().ok()).unwrap_or(0), formula: None, val: Val::Nothing };
                if p.kind == Kind::Empty {
                    g.cells.insert((row, col), c);
                } else {
                    cell = Some(c);
                }
            }
            (Kind::Close, "c") => {
                if let Some(mut c) = cell.take() {
                    c.at.1 = p.end;
                    c.val = held(&kind, &value, strings)?;
                    g.cells.insert((row, col), c);
                }
            }
            (Kind::Open | Kind::Empty, "f") => {
                if let Some(c) = cell.as_mut() {
                    c.formula = Some(Formula {
                        text: String::new(), at: (p.start, p.end), kind: p.attr("t").unwrap_or_default(), group: p.attr("si"),
                        area: p.attr("ref").and_then(|r| formula::area(&r)),
                    });
                }
                formula_on = p.kind == Kind::Open;
            }
            (Kind::Close, "f") => {
                formula_on = false;
                if let Some(f) = cell.as_mut().and_then(|c| c.formula.as_mut()) {
                    f.at.1 = p.end;
                }
            }
            (Kind::Open, "v") => on_value = true,
            (Kind::Close, "v") => on_value = false,
            (Kind::Open, "is") => from = p.end,
            (Kind::Close, "is") => value = text_in(&text, from, p.start)?,
            (Kind::Text, _) if formula_on => {
                if let Some(f) = cell.as_mut().and_then(|c| c.formula.as_mut()) {
                    f.text.push_str(&xml::unescape(p.raw));
                }
            }
            (Kind::Text, _) if on_value => value.push_str(&xml::unescape(p.raw)),
            _ => {}
        }
    }
    if inside {
        return Err("A sheet is damaged, so the file was left as it is.".into());
    }
    g.xml = text;
    fill_groups(&mut g);
    Ok(g)
}

/// A cell's value from what the file says it is.
fn held(kind: &str, value: &str, strings: &[String]) -> Result<Val, String> {
    Ok(match kind {
        "s" => Val::Text(value.trim().parse::<usize>().ok().and_then(|i| strings.get(i)).cloned().ok_or("A cell names a text the file does not have, so the file was left as it is.")?),
        "inlineStr" | "str" => Val::Text(value.to_string()),
        "b" => Val::Bool(value.trim() == "1" || value.trim() == "true"),
        "e" => Val::Error(value.trim().to_string()),
        _ if value.trim().is_empty() => Val::Nothing,
        "d" => Val::Text(value.to_string()),
        _ => Val::Num(value.trim().parse().map_err(|_| "A cell holds a number that cannot be read, so the file was left as it is.")?),
    })
}

/// A formula filled over several cells is written once: the others are given how it reads from them.
fn fill_groups(g: &mut Grid) {
    let heads: HashMap<String, (u32, u32, String)> = g.cells.values().filter_map(|c| {
        let f = c.formula.as_ref()?;
        (f.kind == "shared" && !f.text.is_empty()).then(|| (f.group.clone().unwrap_or_default(), (c.row, c.col, f.text.clone())))
    }).collect();
    for c in g.cells.values_mut() {
        let Some(f) = c.formula.as_mut() else { continue };
        if f.kind != "shared" || !f.text.is_empty() {
            continue;
        }
        if let Some((r, k, text)) = heads.get(f.group.as_deref().unwrap_or_default()) {
            f.text = formula::moved(text, i64::from(c.row) - i64::from(*r), i64::from(c.col) - i64::from(*k)).unwrap_or_default();
        }
    }
}

impl Book {
    pub fn load(pack: Pack) -> Result<Book, String> {
        let part = main_part(&pack)?;
        let rels_here = rels(&pack, &part)?;
        let of = |kind: &str| rels_here.iter().find(|r| r.is(kind)).and_then(|r| r.part.clone()).filter(|p| pack.has(p));
        let text = pack.text(&part)?;
        let shared = match of("sharedStrings") {
            Some(p) => strings(&pack.text(&p)?)?,
            None => Vec::new(),
        };
        let styles_part = of("styles");
        let looks = match &styles_part {
            Some(p) => styles(&pack.text(p)?)?,
            None => Vec::new(),
        };
        let mut sheets = Vec::new();
        let mut names = Vec::new();
        let (mut later, mut naming, mut left) = (false, None, MOST_CELLS);
        for p in xml::walk(&text) {
            let p = p?;
            let opens = matches!(p.kind, Kind::Open | Kind::Empty);
            match local(p.name) {
                "workbook" if opens => {}
                "workbookPr" if opens => later = yes(&p, "date1904"),
                "sheet" if opens => {
                    let id = id_of(&p);
                    let rel = rels_here.iter().find(|r| Some(&r.id) == id.as_ref());
                    let part = rel.filter(|r| r.is("worksheet")).and_then(|r| r.part.clone());
                    let grid = match &part {
                        Some(part) => {
                            let mut g = grid(pack.text(part)?, &shared, &mut left)?;
                            g.tables = tables(&pack, part)?;
                            Some(g)
                        }
                        None => None,
                    };
                    sheets.push(Sheet { name: p.attr("name").unwrap_or_default(), hidden: p.attr("state").is_some_and(|s| s != "visible"), part, grid });
                }
                "definedName" => match p.kind {
                    Kind::Open => naming = Some((p.attr("name").unwrap_or_default(), p.end)),
                    Kind::Close => {
                        if let Some((name, from)) = naming.take() {
                            names.push((name, xml::unescape(&text[from..p.start])));
                        }
                    }
                    _ => {}
                },
                _ => {}
            }
        }
        if sheets.iter().all(|s| s.grid.is_none()) {
            return Err("The file has no sheet of cells in it.".into());
        }
        Ok(Book { pack, part, sheets, styles: looks, styles_part, later, names, rels: rels_here })
    }

    pub fn style(&self, i: u32) -> Style {
        self.styles.get(i as usize).copied().unwrap_or(Style { look: Look::Plain, locked: true })
    }

    /// Every cell, sheet by sheet.
    pub fn cells(&self) -> impl Iterator<Item = (usize, &Cell)> {
        self.sheets.iter().enumerate().flat_map(|(i, s)| s.grid.iter().flat_map(move |g| g.cells.values().map(move |c| (i, c))))
    }

    pub fn cell(&self, sheet: usize, row: u32, col: u32) -> Option<&Cell> {
        self.sheets.get(sheet)?.grid.as_ref()?.cells.get(&(row, col))
    }

    pub fn sheet_named(&self, name: &str) -> Option<usize> {
        self.sheets.iter().position(|s| s.name.to_lowercase() == name.to_lowercase())
    }
}

/// The id a sheet is found by, whatever prefix the attribute is given.
pub fn id_of(p: &Piece) -> Option<String> {
    let at = p.raw.find(":id=")?;
    let from = p.raw[..at].rfind(char::is_whitespace)? + 1;
    p.attr(&p.raw[from..at + 3])
}

fn tables(pack: &Pack, sheet: &str) -> Result<Vec<Table>, String> {
    let mut out: Vec<Table> = Vec::new();
    for part in rels(pack, sheet)?.into_iter().filter(|r| r.is("table")).filter_map(|r| r.part) {
        let text = pack.text(&part)?;
        let here = out.len();
        for p in xml::walk(&text) {
            let p = p?;
            if p.kind == Kind::Close {
                continue;
            }
            if local(p.name) == "tableColumn" && out.len() > here {
                out[here].columns.push(p.attr("name").unwrap_or_default());
            }
            if local(p.name) == "table" {
                if let Some(area) = p.attr("ref").and_then(|r| formula::area(&r)) {
                    let count = |n: &str, or: u32| p.attr(n).and_then(|v| v.parse().ok()).unwrap_or(or);
                    out.push(Table { name: p.attr("displayName").or_else(|| p.attr("name")).unwrap_or_default(), area, head: count("headerRowCount", 1) > 0, totals: count("totalsRowCount", 0) > 0, part: part.clone(), columns: Vec::new() });
                }
            }
        }
    }
    Ok(out)
}
