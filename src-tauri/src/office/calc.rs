// ==============================================================
// Results of formulas after a change
//
// A workbook keeps each formula's last result beside it. After a change the
// results it reaches are old, and a wrong number that looks right is worse
// than none. So every formula the change reaches, through any others, is
// found, and its result worked out again here when every part of it is one
// this knows for certain; otherwise its old result is taken out, and Excel
// fills it in as it opens the file, as it does for all of them.
//
// Only plain arithmetic and the most used functions are worked out, and only
// where Excel's own rules leave no doubt. Anything else, a text used as a
// number, a search that may match in part, a name that is not a plain block
// of cells, is left to Excel.
// ==============================================================

use std::collections::{HashMap, HashSet};

use super::book::Book;
use super::formula::{self, Node, Place, RESTLESS};
use super::values::Val;

type At = (usize, u32, u32);

/// Past this much looking, results are left to Excel.
const MOST_WORK: usize = 40_000_000;
/// How many formulas deep one is followed before the ones under it are done first.
const DEEPEST: usize = 48;

struct Job {
    at: At,
    node: Option<Node>,
    looks_at: Vec<(usize, Place)>,
    /// It may look at cells it does not name.
    unsure: bool,
}

/// The formulas a change reaches, each with its new result, or None where that is Excel's to work out.
pub fn results(b: &Book, changed: &[At]) -> Vec<(At, Option<Val>)> {
    let jobs: Vec<Job> = b.cells().filter_map(|(s, c)| c.formula.as_ref().map(|f| job(b, (s, c.row, c.col), &f.text, &f.kind))).collect();
    let mut reached: HashSet<At> = HashSet::new();
    let mut fresh: Vec<At> = changed.to_vec();
    let touched: HashSet<At> = changed.iter().copied().collect();
    let mut work = 0usize;
    let mut first = true;
    let mut give_up = false;
    while first || !fresh.is_empty() {
        let mut next = Vec::new();
        for j in jobs.iter().filter(|j| !reached.contains(&j.at)) {
            work = work.saturating_add(fresh.len() * j.looks_at.len().max(1));
            // One the change wrote, one that has no result yet, and one whose cells are not all named are always done again.
            let always = first && (j.unsure || touched.contains(&j.at) || b.cell(j.at.0, j.at.1, j.at.2).is_some_and(|c| c.val == Val::Nothing));
            if always || j.looks_at.iter().any(|(s, p)| fresh.iter().any(|f| f.0 == *s && p.has(f.1, f.2))) {
                next.push(j.at);
            }
        }
        first = false;
        reached.extend(next.iter().copied());
        fresh = next;
        if work > MOST_WORK {
            give_up = true;
            break;
        }
    }
    if give_up {
        return jobs.iter().map(|j| (j.at, None)).collect();
    }
    let todo: Vec<&Job> = jobs.iter().filter(|j| reached.contains(&j.at)).collect();
    let mut m = Maker { b, jobs: todo.iter().map(|j| (j.at, *j)).collect(), done: HashMap::new(), on: HashSet::new() };
    // Forwards then backwards, until no more can be worked out: a long run of formulas may lead either way.
    for pass in 0..40 {
        let before = m.done.len();
        let mut order: Vec<At> = todo.iter().map(|j| j.at).filter(|at| !m.done.contains_key(at)).collect();
        if pass % 2 == 1 {
            order.reverse();
        }
        for at in order {
            let _ = m.cell(at, 0);
        }
        if m.done.len() == before {
            break;
        }
    }
    todo.iter().map(|j| (j.at, m.done.get(&j.at).cloned())).map(|(at, v)| (at, v.map(|v| if v == Val::Nothing { Val::Num(0.0) } else { v }))).collect()
}

fn job(b: &Book, at: At, text: &str, kind: &str) -> Job {
    let unsure = Job { at, node: None, looks_at: Vec::new(), unsure: true };
    let Ok(read) = formula::read(text) else { return unsure };
    if read.outside || read.loose || read.calls.iter().any(|(_, _, f)| RESTLESS.contains(&f.as_str())) {
        return unsure;
    }
    let mut looks_at = Vec::new();
    match settle(b, at, read.node, &mut looks_at) {
        // One that fills several cells together is Excel's to work out.
        Some(node) => Job { at, node: (kind.is_empty() || kind == "normal" || kind == "shared").then_some(node), looks_at, unsure: false },
        None => unsure,
    }
}

/// `Sales[Amount]`, or `Sales[[#This Row],[Amount]]` from a cell of that row, as the cells it is.
fn of_table(b: &Book, at: At, name: &str) -> Option<Place> {
    let (table, rest) = name.split_once('[')?;
    let (sheet, t) = b.sheets.iter().enumerate().find_map(|(i, s)| s.grid.as_ref()?.tables.iter().find(|t| t.name.to_lowercase() == table.to_lowercase()).map(|t| (i, t)))?;
    let rest = rest.strip_suffix(']')?;
    let (row, column) = match rest.strip_prefix("[#This Row],[") {
        Some(c) => (true, c.strip_suffix(']')?),
        None => (false, rest),
    };
    if column.contains(['[', ']', '#', '\'', '@']) {
        return None;
    }
    let c = t.area.c1 + t.columns.iter().position(|c| c.to_lowercase() == column.to_lowercase())? as u32;
    let (r1, r2) = (t.area.r1 + u32::from(t.head), t.area.r2 - u32::from(t.totals));
    let (r1, r2) = if row { (at.1, at.1) } else { (r1, r2) };
    (r1 <= r2 && (!row || (at.0 == sheet && t.area.has(at.1, c)))).then(|| Place { sheet: Some(b.sheets[sheet].name.clone()), r1, c1: c, r2, c2: c })
}

/// The formula with each block's sheet known and each name put in terms of cells; None when it looks somewhere that cannot be told.
fn settle(b: &Book, at: At, n: Node, out: &mut Vec<(usize, Place)>) -> Option<Node> {
    let place = |p: Place, out: &mut Vec<(usize, Place)>| {
        let s = match &p.sheet {
            Some(name) => b.sheet_named(name)?,
            None => at.0,
        };
        out.push((s, p.clone()));
        Some(Node::Cells(Place { sheet: Some(b.sheets[s].name.clone()), ..p }))
    };
    Some(match n {
        Node::Cells(p) => place(p, out)?,
        Node::Name(name) if name.contains('[') => place(of_table(b, at, &name)?, out)?,
        Node::Name(name) => {
            let says = &b.names.iter().find(|x| x.0.to_lowercase() == name.to_lowercase())?.1;
            // Two of one name, each for a sheet of its own: which is meant is not worked out here.
            if b.names.iter().filter(|x| x.0.to_lowercase() == name.to_lowercase()).count() > 1 {
                return None;
            }
            match formula::read(says).ok()?.node {
                Node::Cells(p) if p.sheet.is_some() => place(p, out)?,
                Node::Num(v) => Node::Num(v),
                _ => return None,
            }
        }
        Node::Call(f, args) => Node::Call(f, args.into_iter().map(|a| settle(b, at, a, out)).collect::<Option<Vec<_>>>()?),
        Node::Op(o, x, y) => Node::Op(o, Box::new(settle(b, at, *x, out)?), Box::new(settle(b, at, *y, out)?)),
        Node::Minus(x) => Node::Minus(Box::new(settle(b, at, *x, out)?)),
        Node::Percent(x) => Node::Percent(Box::new(settle(b, at, *x, out)?)),
        Node::Other(parts) => Node::Other(parts.into_iter().map(|a| settle(b, at, a, out)).collect::<Option<Vec<_>>>()?),
        n => n,
    })
}

/// Not worked out here: left to Excel.
struct Leave;
type Out<T> = Result<T, Leave>;

struct Maker<'a> {
    b: &'a Book,
    jobs: HashMap<At, &'a Job>,
    done: HashMap<At, Val>,
    /// Those being worked out now: meeting one again is a circle.
    on: HashSet<At>,
}

fn error(e: &str) -> Val {
    Val::Error(e.into())
}

/// A number as arithmetic takes it.
fn num(v: &Val) -> Out<Result<f64, Val>> {
    match v {
        Val::Num(n) => Ok(Ok(*n)),
        Val::Bool(b) => Ok(Ok(f64::from(u8::from(*b)))),
        Val::Nothing => Ok(Ok(0.0)),
        Val::Error(_) => Ok(Err(v.clone())),
        Val::Text(_) => Err(Leave),
    }
}

/// What a sum or a division leaves, or Excel's error for one that is no number.
fn fine(n: f64) -> Val {
    if n.is_finite() { Val::Num(n) } else { error("#NUM!") }
}

/// Two numbers as Excel compares them: by the 15 digits it shows.
fn same(a: f64, b: f64) -> bool {
    a == b || super::values::number(a) == super::values::number(b)
}

fn plain_text(t: &str) -> bool {
    !t.contains(['*', '?', '~'])
}

macro_rules! ok_or_return {
    ($e:expr) => {
        match $e {
            Ok(v) => v,
            Err(e) => return Ok(e),
        }
    };
}

impl<'a> Maker<'a> {
    fn cell(&mut self, at: At, deep: usize) -> Out<Val> {
        if let Some(v) = self.done.get(&at) {
            return Ok(v.clone());
        }
        let Some(j) = self.jobs.get(&at).copied() else {
            return Ok(self.b.cell(at.0, at.1, at.2).map_or(Val::Nothing, |c| c.val.clone()));
        };
        if deep > DEEPEST || !self.on.insert(at) {
            return Err(Leave);
        }
        let v = match &j.node {
            Some(n) => self.value(n, deep),
            None => Err(Leave),
        };
        self.on.remove(&at);
        let v = v?;
        self.done.insert(at, v.clone());
        Ok(v)
    }

    fn sheet(&self, p: &Place) -> Out<usize> {
        p.sheet.as_ref().and_then(|s| self.b.sheet_named(s)).ok_or(Leave)
    }

    /// The cells of a block that hold something, in order.
    fn block(&mut self, p: &Place, deep: usize) -> Out<Vec<((u32, u32), Val)>> {
        let s = self.sheet(p)?;
        let b = self.b;
        let Some(g) = &b.sheets[s].grid else { return Err(Leave) };
        let keys: Vec<(u32, u32)> = g.cells.range((p.r1, 0)..=(p.r2, u32::MAX)).map(|(k, _)| *k).filter(|k| p.has(k.0, k.1)).collect();
        let mut out = Vec::with_capacity(keys.len());
        for k in keys {
            match self.cell((s, k.0, k.1), deep + 1)? {
                Val::Nothing => {}
                v => out.push((k, v)),
            }
        }
        Ok(out)
    }

    fn value(&mut self, n: &Node, deep: usize) -> Out<Val> {
        Ok(match n {
            Node::Num(v) => Val::Num(*v),
            Node::Text(t) => Val::Text(t.clone()),
            Node::Bool(b) => Val::Bool(*b),
            Node::Error(e) => error(e),
            Node::Cells(p) if p.one() => {
                let s = self.sheet(p)?;
                self.cell((s, p.r1, p.c1), deep + 1)?
            }
            Node::Minus(x) => {
                let v = self.value(x, deep)?;
                fine(-ok_or_return!(num(&v)?))
            }
            Node::Percent(x) => {
                let v = self.value(x, deep)?;
                fine(ok_or_return!(num(&v)?) / 100.0)
            }
            Node::Op(op, x, y) => {
                let (a, b) = (self.value(x, deep)?, self.value(y, deep)?);
                join(op, a, b)?
            }
            Node::Call(f, args) => self.call(f, args, deep)?,
            Node::Cells(_) | Node::Name(_) | Node::Other(_) | Node::Nothing => return Err(Leave),
        })
    }

    /// The numbers an adding function takes from its arguments, or the first error in them.
    fn numbers(&mut self, args: &[Node], deep: usize) -> Out<Result<Vec<f64>, Val>> {
        let mut out = Vec::new();
        for a in args {
            if let Node::Cells(p) = a {
                for (_, v) in self.block(p, deep)? {
                    match v {
                        Val::Num(n) => out.push(n),
                        Val::Error(_) => return Ok(Err(v)),
                        _ => {}
                    }
                }
            } else {
                match num(&self.value(a, deep)?)? {
                    Ok(n) => out.push(n),
                    Err(e) => return Ok(Err(e)),
                }
            }
        }
        Ok(Ok(out))
    }

    fn call(&mut self, f: &str, args: &[Node], deep: usize) -> Out<Val> {
        let n = args.len();
        Ok(match (f, n) {
            ("SUM" | "PRODUCT" | "MIN" | "MAX" | "AVERAGE", 1..) => {
                let v = ok_or_return!(self.numbers(args, deep)?);
                match f {
                    "SUM" => fine(v.iter().sum()),
                    "PRODUCT" => fine(if v.is_empty() { 0.0 } else { v.iter().product() }),
                    "AVERAGE" if v.is_empty() => error("#DIV/0!"),
                    "AVERAGE" => fine(v.iter().sum::<f64>() / v.len() as f64),
                    _ if v.is_empty() => Val::Num(0.0),
                    "MIN" => fine(v.iter().copied().fold(f64::INFINITY, f64::min)),
                    _ => fine(v.iter().copied().fold(f64::NEG_INFINITY, f64::max)),
                }
            }
            ("COUNT" | "COUNTA", 1..) => {
                let mut k = 0usize;
                for a in args {
                    let Node::Cells(p) = a else { return Err(Leave) };
                    k += self.block(p, deep)?.iter().filter(|(_, v)| f == "COUNTA" || matches!(v, Val::Num(_))).count();
                }
                Val::Num(k as f64)
            }
            ("IF", 2 | 3) => {
                let c = self.value(&args[0], deep)?;
                let yes = ok_or_return!(num(&c)?) != 0.0;
                match if yes { Some(&args[1]) } else { args.get(2) } {
                    None => Val::Bool(false),
                    Some(Node::Nothing) => Val::Num(0.0),
                    Some(a) => self.value(a, deep)?,
                }
            }
            ("IFERROR", 2) => match self.value(&args[0], deep)? {
                Val::Error(_) => self.value(&args[1], deep)?,
                Val::Nothing => return Err(Leave),
                v => v,
            },
            ("AND" | "OR", 1..) => {
                let v = ok_or_return!(self.numbers_and_truths(args, deep)?);
                if v.is_empty() {
                    return Err(Leave);
                }
                Val::Bool(if f == "AND" { v.iter().all(|x| *x) } else { v.iter().any(|x| *x) })
            }
            ("NOT", 1) => {
                let v = self.value(&args[0], deep)?;
                Val::Bool(ok_or_return!(num(&v)?) == 0.0)
            }
            ("ROUND" | "ROUNDUP" | "ROUNDDOWN", 2) => {
                let (v, d) = (self.value(&args[0], deep)?, self.value(&args[1], deep)?);
                let (v, d) = (ok_or_return!(num(&v)?), ok_or_return!(num(&d)?).trunc());
                if d.abs() > 15.0 {
                    return Err(Leave);
                }
                // On the 15 digits Excel shows, so 2.675 is a half and goes up.
                let scale = 10f64.powi(d.abs() as i32);
                let big: f64 = super::values::number(if d < 0.0 { v / scale } else { v * scale }).parse().map_err(|_| Leave)?;
                // A hair off a whole number: which side of it Excel takes depends on digits it does not show.
                let off = (big - big.round()).abs();
                if f != "ROUND" && off > 0.0 && off <= big.abs() * 1e-12 {
                    return Err(Leave);
                }
                let whole = match f {
                    "ROUND" => big.abs().floor() + f64::from(u8::from(big.abs().fract() >= 0.5)),
                    "ROUNDUP" => big.abs().ceil(),
                    _ => big.abs().floor(),
                } * big.signum();
                fine(if whole == 0.0 { 0.0 } else if d < 0.0 { whole * scale } else { whole / scale })
            }
            ("INT" | "ABS" | "SQRT", 1) => {
                let v = self.value(&args[0], deep)?;
                let v = ok_or_return!(num(&v)?);
                match f {
                    "INT" => fine(v.floor()),
                    "ABS" => fine(v.abs()),
                    _ if v < 0.0 => error("#NUM!"),
                    _ => fine(v.sqrt()),
                }
            }
            ("MOD", 2) => {
                let (a, b) = (self.value(&args[0], deep)?, self.value(&args[1], deep)?);
                let (a, b) = (ok_or_return!(num(&a)?), ok_or_return!(num(&b)?));
                if b == 0.0 { error("#DIV/0!") } else { fine(a - b * (a / b).floor()) }
            }
            ("POWER", 2) => {
                let (a, b) = (self.value(&args[0], deep)?, self.value(&args[1], deep)?);
                join("^", a, b)?
            }
            ("SUMPRODUCT", 1..) => {
                let mut size = None;
                let mut all: Option<HashMap<(u32, u32), f64>> = None;
                for a in args {
                    let Node::Cells(p) = a else { return Err(Leave) };
                    let s = (p.r2 - p.r1, p.c2 - p.c1);
                    if *size.get_or_insert(s) != s {
                        return Ok(error("#VALUE!"));
                    }
                    let mut one = HashMap::new();
                    for ((r, c), v) in self.block(p, deep)? {
                        match v {
                            Val::Num(n) => {
                                one.insert((r - p.r1, c - p.c1), n);
                            }
                            Val::Error(_) => return Ok(v),
                            _ => {}
                        }
                    }
                    all = Some(match all {
                        None => one,
                        Some(was) => was.into_iter().filter_map(|(k, v)| one.get(&k).map(|o| (k, v * o))).collect(),
                    });
                }
                // Added in the order the cells stand in, so the same cells always give the same last digit.
                let mut v: Vec<((u32, u32), f64)> = all.unwrap_or_default().into_iter().collect();
                v.sort_by_key(|x| x.0);
                fine(v.iter().map(|x| x.1).sum())
            }
            ("SUMIF" | "AVERAGEIF", 2 | 3) => {
                let Node::Cells(p) = &args[0] else { return Err(Leave) };
                let to = match args.get(2) {
                    None => p.clone(),
                    Some(Node::Cells(t)) => t.clone(),
                    _ => return Err(Leave),
                };
                let test = self.value(&args[1], deep)?;
                self.sum_where(&to, &[(p.clone(), test)], f == "AVERAGEIF", args.get(2).is_some(), deep)?
            }
            ("SUMIFS" | "AVERAGEIFS", 3..) if n % 2 == 1 => {
                let Node::Cells(to) = &args[0] else { return Err(Leave) };
                let tests = self.tests(&args[1..], deep)?;
                self.sum_where(to, &tests, f == "AVERAGEIFS", true, deep)?
            }
            ("COUNTIF" | "COUNTIFS", 2..) if n % 2 == 0 && (f == "COUNTIFS" || n == 2) => {
                let tests = self.tests(args, deep)?;
                Val::Num(self.where_all(&tests, deep)?.len() as f64)
            }
            ("VLOOKUP", 4) => {
                let Node::Cells(p) = &args[1] else { return Err(Leave) };
                let exact = self.value(&args[3], deep)?;
                if ok_or_return!(num(&exact)?) != 0.0 {
                    return Err(Leave);
                }
                let k = self.value(&args[2], deep)?;
                let k = ok_or_return!(num(&k)?).trunc();
                if k < 1.0 || k > f64::from(p.c2 - p.c1 + 1) {
                    return Ok(error(if k < 1.0 { "#VALUE!" } else { "#REF!" }));
                }
                let want = self.value(&args[0], deep)?;
                match self.find(&want, &Place { c2: p.c1, ..p.clone() }, deep)? {
                    Err(e) => e,
                    Ok(None) => error("#N/A"),
                    Ok(Some((r, _))) => {
                        let s = self.sheet(p)?;
                        self.cell((s, r, p.c1 + k as u32 - 1), deep + 1)?
                    }
                }
            }
            ("MATCH", 3) => {
                let Node::Cells(p) = &args[1] else { return Err(Leave) };
                let how = self.value(&args[2], deep)?;
                if ok_or_return!(num(&how)?) != 0.0 || (p.r1 != p.r2 && p.c1 != p.c2) {
                    return Err(Leave);
                }
                let want = self.value(&args[0], deep)?;
                match self.find(&want, p, deep)? {
                    Err(e) => e,
                    Ok(None) => error("#N/A"),
                    Ok(Some((r, c))) => Val::Num(f64::from(r - p.r1 + c - p.c1 + 1)),
                }
            }
            ("INDEX", 2 | 3) => {
                let Node::Cells(p) = &args[0] else { return Err(Leave) };
                let a = self.value(&args[1], deep)?;
                let a = ok_or_return!(num(&a)?).trunc();
                let c = match args.get(2) {
                    Some(c) => {
                        let v = self.value(c, deep)?;
                        Some(ok_or_return!(num(&v)?).trunc())
                    }
                    None => None,
                };
                // Along a single row the one number counts columns.
                let (r, c) = match c {
                    Some(c) => (a, c),
                    None if p.r1 == p.r2 => (1.0, a),
                    None if p.c1 == p.c2 => (a, 1.0),
                    None => return Err(Leave),
                };
                if r < 1.0 || c < 1.0 {
                    return Err(Leave);
                }
                if r > f64::from(p.r2 - p.r1 + 1) || c > f64::from(p.c2 - p.c1 + 1) {
                    return Ok(error("#REF!"));
                }
                let s = self.sheet(p)?;
                self.cell((s, p.r1 + r as u32 - 1, p.c1 + c as u32 - 1), deep + 1)?
            }
            ("CONCATENATE" | "CONCAT", 1..) => {
                let mut out = String::new();
                for a in args {
                    match joined_text(&self.value(a, deep)?)? {
                        Ok(t) => out.push_str(&t),
                        Err(e) => return Ok(e),
                    }
                }
                Val::Text(out)
            }
            _ => return Err(Leave),
        })
    }

    fn numbers_and_truths(&mut self, args: &[Node], deep: usize) -> Out<Result<Vec<bool>, Val>> {
        let mut out = Vec::new();
        for a in args {
            let all = match a {
                Node::Cells(p) => self.block(p, deep)?.into_iter().map(|x| x.1).filter(|v| !matches!(v, Val::Text(_))).collect(),
                a => vec![self.value(a, deep)?],
            };
            for v in all {
                match num(&v)? {
                    Ok(n) => out.push(n != 0.0),
                    Err(e) => return Ok(Err(e)),
                }
            }
        }
        Ok(Ok(out))
    }

    fn tests(&mut self, args: &[Node], deep: usize) -> Out<Vec<(Place, Val)>> {
        let mut out = Vec::new();
        for pair in args.chunks(2) {
            let Node::Cells(p) = &pair[0] else { return Err(Leave) };
            out.push((p.clone(), self.value(&pair[1], deep)?));
        }
        Ok(out)
    }

    /// Where, counted from the corner of the first block, every test holds.
    fn where_all(&mut self, tests: &[(Place, Val)], deep: usize) -> Out<Vec<(u32, u32)>> {
        let mut kept: Option<HashSet<(u32, u32)>> = None;
        for (p, test) in tests {
            if (p.r2 - p.r1, p.c2 - p.c1) != (tests[0].0.r2 - tests[0].0.r1, tests[0].0.c2 - tests[0].0.c1) {
                return Err(Leave);
            }
            let test = Test::of(test)?;
            let mut here = HashSet::new();
            for ((r, c), v) in self.block(p, deep)? {
                if test.holds(&v)? {
                    here.insert((r - p.r1, c - p.c1));
                }
            }
            kept = Some(match kept {
                None => here,
                Some(k) => k.intersection(&here).copied().collect(),
            });
        }
        let mut out: Vec<(u32, u32)> = kept.unwrap_or_default().into_iter().collect();
        out.sort_unstable();
        Ok(out)
    }

    fn sum_where(&mut self, to: &Place, tests: &[(Place, Val)], average: bool, apart: bool, deep: usize) -> Out<Val> {
        if apart && (to.r2 - to.r1, to.c2 - to.c1) != (tests[0].0.r2 - tests[0].0.r1, tests[0].0.c2 - tests[0].0.c1) {
            return Err(Leave);
        }
        let s = self.sheet(to)?;
        let mut v = Vec::new();
        for (r, c) in self.where_all(tests, deep)? {
            match self.cell((s, to.r1 + r, to.c1 + c), deep + 1)? {
                Val::Num(n) => v.push(n),
                e @ Val::Error(_) => return Ok(e),
                _ => {}
            }
        }
        let sum: f64 = v.iter().sum();
        Ok(if !average { fine(sum) } else if v.is_empty() { error("#DIV/0!") } else { fine(sum / v.len() as f64) })
    }

    /// The first cell of a block holding exactly this.
    fn find(&mut self, want: &Val, p: &Place, deep: usize) -> Out<Result<Option<(u32, u32)>, Val>> {
        match want {
            Val::Error(_) => return Ok(Err(want.clone())),
            Val::Text(t) if !plain_text(t) => return Err(Leave),
            Val::Nothing => return Err(Leave),
            _ => {}
        }
        Ok(Ok(self.block(p, deep)?.into_iter().find(|(_, v)| alike(want, v)).map(|x| x.0)))
    }
}

fn alike(a: &Val, b: &Val) -> bool {
    match (a, b) {
        (Val::Num(a), Val::Num(b)) => same(*a, *b),
        (Val::Text(a), Val::Text(b)) => a.to_lowercase() == b.to_lowercase(),
        (Val::Bool(a), Val::Bool(b)) => a == b,
        _ => false,
    }
}

/// `">5"`, `"Rent"` or a number, as SUMIF and the like take it.
enum Test {
    Is(Val),
    Number(&'static str, f64),
}

impl Test {
    fn of(v: &Val) -> Out<Test> {
        let t = match v {
            Val::Num(n) => return Ok(Test::Number("=", *n)),
            Val::Text(t) => t.trim(),
            _ => return Err(Leave),
        };
        let op = [">=", "<=", "<>", ">", "<", "="].into_iter().find(|o| t.starts_with(o));
        let rest = t[op.map_or(0, str::len)..].trim();
        if rest.is_empty() || !plain_text(rest) {
            return Err(Leave);
        }
        match (op, super::values::given(rest, false)) {
            // "<>" counts empty cells too, and a date or a percentage is read by the person's own settings.
            (Some("<>"), _) => Err(Leave),
            (op, super::values::Given::Num(n)) => Ok(Test::Number(op.unwrap_or("="), n)),
            (None | Some("="), super::values::Given::Text(t)) => Ok(Test::Is(Val::Text(t))),
            _ => Err(Leave),
        }
    }

    fn holds(&self, v: &Val) -> Out<bool> {
        Ok(match (self, v) {
            (Test::Is(w), v) => alike(w, v),
            (Test::Number(op, n), Val::Num(v)) => match *op {
                "=" => same(*v, *n),
                ">" => v > n && !same(*v, *n),
                "<" => v < n && !same(*v, *n),
                ">=" => v >= n || same(*v, *n),
                _ => v <= n || same(*v, *n),
            },
            // A number kept as a text counts for some of these and not for others.
            (Test::Number(..), Val::Text(t)) if matches!(super::values::given(t, false), super::values::Given::Num(_)) => return Err(Leave),
            _ => false,
        })
    }
}

/// A value as `&` writes it.
fn joined_text(v: &Val) -> Out<Result<String, Val>> {
    Ok(Ok(match v {
        Val::Text(t) => t.clone(),
        Val::Nothing => String::new(),
        Val::Bool(b) => if *b { "TRUE" } else { "FALSE" }.into(),
        Val::Error(_) => return Ok(Err(v.clone())),
        Val::Num(n) if *n == 0.0 || (1e-4..1e11).contains(&n.abs()) => {
            let t = super::values::number(*n);
            // One that fills all its digits may end in another in Excel.
            if t.bytes().filter(u8::is_ascii_digit).count() >= 14 {
                return Err(Leave);
            }
            t
        }
        Val::Num(_) => return Err(Leave),
    }))
}

fn join(op: &str, a: Val, b: Val) -> Out<Val> {
    if op == "&" {
        let a = ok_or_return!(joined_text(&a)?);
        return Ok(Val::Text(a + &ok_or_return!(joined_text(&b)?)));
    }
    if matches!(op, "=" | "<>" | "<" | ">" | "<=" | ">=") {
        for v in [&a, &b] {
            if matches!(v, Val::Error(_)) {
                return Ok(v.clone());
            }
        }
        let order = match (&a, &b) {
            (Val::Text(x), Val::Text(y)) => {
                let (x, y) = (x.to_lowercase(), y.to_lowercase());
                // Which of two words comes first follows the person's language.
                if x == y { 0 } else if op == "=" || op == "<>" { 1 } else { return Err(Leave) }
            }
            (Val::Nothing, Val::Text(t)) | (Val::Text(t), Val::Nothing) => if t.is_empty() { 0 } else if op == "=" || op == "<>" { 1 } else { return Err(Leave) },
            (Val::Bool(x), Val::Bool(y)) => i32::from(*x) - i32::from(*y),
            (Val::Bool(_), Val::Nothing) | (Val::Nothing, Val::Bool(_)) => return Err(Leave),
            (Val::Bool(_), _) | (_, Val::Bool(_)) | (Val::Text(_), _) | (_, Val::Text(_)) => if op == "=" || op == "<>" { 1 } else { return Err(Leave) },
            _ => {
                let (x, y) = (ok_or_return!(num(&a)?), ok_or_return!(num(&b)?));
                if same(x, y) { 0 } else if x < y { -1 } else { 1 }
            }
        };
        return Ok(Val::Bool(match op {
            "=" => order == 0,
            "<>" => order != 0,
            "<" => order < 0,
            ">" => order > 0,
            "<=" => order <= 0,
            _ => order >= 0,
        }));
    }
    let (x, y) = (ok_or_return!(num(&a)?), ok_or_return!(num(&b)?));
    Ok(match op {
        "+" | "-" => {
            let r = if op == "+" { x + y } else { x - y };
            // What is left of two numbers alike to their last digit is nothing.
            fine(if r != 0.0 && r.abs() < x.abs().max(y.abs()) * 1e-15 { 0.0 } else { r })
        }
        "*" => fine(x * y),
        "/" if y == 0.0 => error("#DIV/0!"),
        "/" => fine(x / y),
        "^" if x == 0.0 && y == 0.0 => error("#NUM!"),
        "^" if x == 0.0 && y < 0.0 => error("#DIV/0!"),
        "^" => fine(x.powf(y)),
        _ => return Err(Leave),
    })
}

#[cfg(test)]
#[path = "calc_tests.rs"]
mod tests;
