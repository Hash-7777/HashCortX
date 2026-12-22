// ==============================================================
// Reading XML by where each piece lies
//
// A change to a document is made by replacing a few bytes of a part and
// leaving all the others, so what matters is not a tree but where each tag
// and piece of text starts and ends. This walks a part once and says so.
//
// Nothing outside the part is ever read: one that declares a document type,
// which is how XML names outside files and makes text that grows without
// end, is refused.
// ==============================================================

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind {
    Open,
    Close,
    /// `<a/>`
    Empty,
    Text,
    /// A comment or an instruction.
    Other,
}

#[derive(Clone, Copy, Debug)]
pub struct Piece<'a> {
    pub kind: Kind,
    /// The tag's name with its prefix, such as `w:p`; '' for text.
    pub name: &'a str,
    pub start: usize,
    pub end: usize,
    /// The piece as it is written.
    pub raw: &'a str,
}

impl<'a> Piece<'a> {
    pub fn attr(&self, name: &str) -> Option<String> {
        self.attr_at(name).map(|(s, e)| unescape(&self.raw[s..e]))
    }

    /// Where an attribute's value lies within `raw`.
    pub fn attr_at(&self, name: &str) -> Option<(usize, usize)> {
        let mut at = None;
        self.each(|key, from, to| {
            if key == name {
                at = Some((from, to));
            }
            at.is_none()
        });
        at
    }

    /// The names of its attributes, or None when it is not written whole.
    fn names(&self) -> Option<Vec<&'a str>> {
        let mut out = Vec::new();
        self.each(|key, _, _| {
            out.push(key);
            true
        }).then_some(out)
    }

    /// Each attribute's name and where its value lies, until `take` says no more. False where one is not whole.
    fn each(&self, mut take: impl FnMut(&'a str, usize, usize) -> bool) -> bool {
        let b = self.raw.as_bytes();
        let mut i = 1 + self.name.len();
        loop {
            while i < b.len() && b[i].is_ascii_whitespace() {
                i += 1;
            }
            let key = i;
            while i < b.len() && !b[i].is_ascii_whitespace() && !matches!(b[i], b'=' | b'>' | b'/') {
                i += 1;
            }
            let key_end = i;
            while i < b.len() && b[i].is_ascii_whitespace() {
                i += 1;
            }
            if i >= b.len() || b[i] != b'=' {
                // What ends a tag: `>` or `/>`, with nothing before it.
                return key == key_end && matches!(&b[key.min(b.len())..], b">" | b"/>");
            }
            i += 1;
            while i < b.len() && b[i].is_ascii_whitespace() {
                i += 1;
            }
            let Some(quote) = b.get(i).copied().filter(|q| matches!(q, b'"' | b'\'')) else { return false };
            let from = i + 1;
            let Some(to) = b[from..].iter().position(|c| *c == quote).map(|n| n + from) else { return false };
            if !take(&self.raw[key..key_end], from, to) {
                return true;
            }
            i = to + 1;
        }
    }
}

/// Walks a part, piece by piece.
pub struct Walk<'a> {
    pub xml: &'a str,
    at: usize,
}

pub fn walk(xml: &str) -> Walk<'_> {
    Walk { xml, at: 0 }
}

impl<'a> Walk<'a> {
    pub fn from(xml: &'a str, at: usize) -> Walk<'a> {
        Walk { xml, at }
    }
}

const BROKEN: &str = "The file is damaged inside, so it was left as it is.";

impl<'a> Iterator for Walk<'a> {
    type Item = Result<Piece<'a>, String>;

    fn next(&mut self) -> Option<Self::Item> {
        let start = self.at;
        let rest = self.xml.get(start..)?;
        if rest.is_empty() {
            return None;
        }
        let stop = |w: &mut Self, why: &str| {
            w.at = w.xml.len();
            Some(Err(why.to_string()))
        };
        let (kind, len) = if !rest.starts_with('<') {
            (Kind::Text, rest.find('<').unwrap_or(rest.len()))
        } else if rest.starts_with("<!--") {
            match rest.find("-->") {
                Some(n) => (Kind::Other, n + 3),
                None => return stop(self, BROKEN),
            }
        } else if rest.starts_with("<?") {
            match rest.find("?>") {
                Some(n) => (Kind::Other, n + 2),
                None => return stop(self, BROKEN),
            }
        } else if rest.starts_with("<!") {
            return stop(self, "The file is written in a way this app does not read, so it was left as it is.");
        } else {
            // A tag ends at the first '>' outside quotes.
            let mut quote = 0u8;
            let end = rest.bytes().position(|c| match (quote, c) {
                (0, b'>') => true,
                (0, b'"' | b'\'') => {
                    quote = c;
                    false
                }
                (q, c) => {
                    if q == c {
                        quote = 0;
                    }
                    false
                }
            });
            let Some(end) = end else { return stop(self, BROKEN) };
            let raw = &rest[..=end];
            (if raw.starts_with("</") { Kind::Close } else if raw.ends_with("/>") { Kind::Empty } else { Kind::Open }, end + 1)
        };
        let raw = &rest[..len];
        let name = match kind {
            Kind::Text | Kind::Other => "",
            _ => {
                let from = if kind == Kind::Close { 2 } else { 1 };
                let n = raw[from..].find(|c: char| c.is_ascii_whitespace() || c == '>' || c == '/').unwrap_or(0);
                if n == 0 {
                    return stop(self, BROKEN);
                }
                &raw[from..from + n]
            }
        };
        self.at = start + len;
        Some(Ok(Piece { kind, name, start, end: start + len, raw }))
    }
}

/// Where the element opened by `open` ends, its closing tag included, and where that tag starts.
pub fn close_of(xml: &str, open: &Piece) -> Result<(usize, usize), String> {
    if open.kind == Kind::Empty {
        return Ok((open.end, open.end));
    }
    let mut depth = 1;
    for p in Walk::from(xml, open.end) {
        let p = p?;
        if p.name != open.name {
            continue;
        }
        match p.kind {
            Kind::Open => depth += 1,
            Kind::Close => {
                depth -= 1;
                if depth == 0 {
                    return Ok((p.end, p.start));
                }
            }
            _ => {}
        }
    }
    Err(BROKEN.into())
}

/// Whether a part is whole: every tag closed in its turn, one element holding
/// all the others, and every prefix given a meaning where it is used. A part
/// that is not is one another program refuses to open.
pub fn sound(xml: &str) -> Result<(), String> {
    let mut open: Vec<(&str, usize)> = Vec::new();
    let mut known: Vec<&str> = vec!["xml", "xmlns"];
    let mut roots = 0;
    for p in walk(xml) {
        let p = p?;
        match p.kind {
            Kind::Open | Kind::Empty => {
                roots += usize::from(open.is_empty());
                let had = known.len();
                let names = p.names().ok_or_else(|| format!("the tag {} is not whole", p.name))?;
                known.extend(names.iter().filter_map(|n| n.strip_prefix("xmlns:")));
                for n in names.iter().copied().filter(|n| !n.starts_with("xmlns")).chain([p.name]) {
                    if let Some((prefix, _)) = n.split_once(':') {
                        if !known.contains(&prefix) {
                            return Err(format!("{n} has no meaning there"));
                        }
                    }
                }
                let mut once = names.clone();
                once.sort_unstable();
                if once.windows(2).any(|w| w[0] == w[1]) {
                    return Err(format!("the tag {} says a thing twice", p.name));
                }
                if p.kind == Kind::Open {
                    open.push((p.name, had));
                } else {
                    known.truncate(had);
                }
            }
            Kind::Close => match open.pop() {
                Some((name, had)) if name == p.name => known.truncate(had),
                _ => return Err(format!("{} is closed out of turn", p.name)),
            },
            Kind::Text if open.is_empty() && !p.raw.trim().is_empty() => return Err("text outside every tag".into()),
            _ => {}
        }
    }
    if open.is_empty() && roots == 1 { Ok(()) } else { Err("a tag is not closed".into()) }
}

/// Every element of this name, opening tags only.
pub fn all<'a>(xml: &'a str, name: &str) -> Result<Vec<Piece<'a>>, String> {
    let mut out = Vec::new();
    for p in walk(xml) {
        let p = p?;
        if p.name == name && p.kind != Kind::Close {
            out.push(p);
        }
    }
    Ok(out)
}

pub fn unescape(s: &str) -> String {
    if !s.contains('&') {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        rest = &rest[i..];
        let (c, n) = entity(rest);
        out.push(c);
        rest = &rest[n..];
    }
    out.push_str(rest);
    out
}

/// The character a piece of text starts with, and how many bytes write it.
pub fn entity(s: &str) -> (char, usize) {
    if s.starts_with('&') {
        if let Some(end) = s.bytes().take(12).position(|b| b == b';') {
            let name = &s[1..end];
            let c = match name {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                _ => name.strip_prefix("#x").or_else(|| name.strip_prefix("#X")).and_then(|h| u32::from_str_radix(h, 16).ok())
                    .or_else(|| name.strip_prefix('#').and_then(|d| d.parse().ok())).and_then(char::from_u32),
            };
            if let Some(c) = c {
                return (c, end + 1);
            }
        }
    }
    let c = s.chars().next().unwrap_or('\0');
    (c, c.len_utf8().max(1))
}

/// Text as XML writes it, without the characters XML cannot hold.
pub fn escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\t' | '\n' | '\r' => out.push(c),
            c if (c as u32) < 0x20 || c == '\u{FFFE}' || c == '\u{FFFF}' => {}
            c => out.push(c),
        }
    }
    out
}

/// Replacements in a text, each a range and what to put there, none overlapping.
#[derive(Default)]
pub struct Edits(Vec<(usize, usize, String)>);

impl Edits {
    pub fn put(&mut self, from: usize, to: usize, text: impl Into<String>) {
        self.0.push((from, to, text.into()));
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub fn apply(mut self, text: &str) -> Result<String, String> {
        // Those at one place keep the order they were given in.
        self.0.sort_by_key(|e| (e.0, e.1));
        let mut out = String::with_capacity(text.len() + 256);
        let mut at = 0;
        for (from, to, new) in self.0 {
            if from < at || to < from || !text.is_char_boundary(from) || !text.is_char_boundary(to) {
                return Err("The change could not be placed in the file, so it was left as it is.".into());
            }
            out.push_str(&text[at..from]);
            out.push_str(&new);
            at = to;
        }
        out.push_str(&text[at..]);
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pieces_say_where_they_lie() {
        let xml = r#"<?xml version="1.0"?><a x="1 > 0" y='two &amp; three'><b/>text &lt;<!-- <c> --></a>"#;
        let all: Vec<Piece> = walk(xml).map(|p| p.unwrap()).collect();
        assert_eq!(all.iter().map(|p| p.kind).collect::<Vec<_>>(), [Kind::Other, Kind::Open, Kind::Empty, Kind::Text, Kind::Other, Kind::Close]);
        assert_eq!(all[1].attr("x").as_deref(), Some("1 > 0"));
        assert_eq!(all[1].attr("y").as_deref(), Some("two & three"));
        assert_eq!(all[1].attr("z"), None);
        assert!(all.iter().all(|p| &xml[p.start..p.end] == p.raw));
        assert_eq!(close_of(xml, &all[1]).unwrap().0, xml.len());
    }

    #[test]
    fn a_part_that_is_not_whole_is_told() {
        for good in ["<a/>", "<?xml version=\"1.0\"?>\n<a xmlns:r=\"x\"><b r:id=\"1\"/> t </a>\n", "<a><b xmlns:r='x' r:id='1'></b></a>", "<x:a xmlns:x=\"u\" />"] {
            assert_eq!(sound(good), Ok(()), "{good}");
        }
        for bad in ["<a><b></a></b>", "<a>", "<a/><b/>", "<a r:id=\"1\"/>", "<a><b xmlns:r=\"x\"/><c r:id=\"1\"/></a>", "<a b=\"1\" b=\"2\"/>", "<a b=1/>", "<a b/>", "<a/>x", "", "</a>"] {
            assert!(sound(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_part_that_declares_a_document_type_is_refused() {
        let xml = r#"<!DOCTYPE a [<!ENTITY b "bbbb">]><a>&b;</a>"#;
        assert!(walk(xml).any(|p| p.is_err()));
        assert!(walk("<a").any(|p| p.is_err()));
        assert!(walk("<a><!-- never closed").any(|p| p.is_err()));
    }

    #[test]
    fn text_goes_in_and_out_as_it_was() {
        for s in ["a < b & c > \"d\"", "Grüße ↵ 日本", ""] {
            assert_eq!(unescape(&escape(s)), s);
        }
        assert_eq!(unescape("&#8226;&#x41;&nope;"), "•A&nope;");
        assert_eq!(escape("a\u{1}b"), "ab");
    }

    #[test]
    fn edits_are_placed_together_and_never_over_one_another() {
        let mut e = Edits::default();
        e.put(4, 7, "2");
        e.put(0, 0, "zero ");
        e.put(8, 8, "x");
        assert_eq!(e.apply("one two three").unwrap(), "zero one 2 xthree");
        let mut bad = Edits::default();
        bad.put(0, 5, "a");
        bad.put(3, 6, "b");
        assert!(bad.apply("one two").is_err());
    }
}
