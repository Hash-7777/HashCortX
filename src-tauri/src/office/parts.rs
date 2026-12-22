// ==============================================================
// How the parts of a Word or Excel file are joined
//
// A part names the others it uses by an id, and a list beside it says where
// each id leads. This reads those lists, and adds to or takes from them.
// ==============================================================

use super::pack::Pack;
use super::xml::{self, Edits};

pub struct Rel {
    pub id: String,
    pub kind: String,
    /// The part it leads to, from the top of the file; None for an address outside it.
    pub part: Option<String>,
}

impl Rel {
    /// Whether it leads to this kind of part, whichever of the two forms of the standard the file follows.
    pub fn is(&self, kind: &str) -> bool {
        self.kind.rsplit('/').next() == Some(kind)
    }
}

/// The name of the list beside a part.
fn list_of(part: &str) -> String {
    match part.rsplit_once('/') {
        Some((dir, name)) => format!("{dir}/_rels/{name}.rels"),
        None => format!("_rels/{part}.rels"),
    }
}

/// `../media/a.png` from `xl/worksheets` is `xl/media/a.png`.
fn resolve(from: &str, target: &str) -> String {
    let mut at: Vec<&str> = if target.starts_with('/') { Vec::new() } else { from.rsplit_once('/').map(|(d, _)| d.split('/').collect()).unwrap_or_default() };
    for step in target.split('/') {
        match step {
            "" | "." => {}
            ".." => {
                at.pop();
            }
            s => at.push(s),
        }
    }
    at.join("/")
}

/// What a part leads to; '' is the file itself.
pub fn rels(pack: &Pack, part: &str) -> Result<Vec<Rel>, String> {
    let list = if part.is_empty() { "_rels/.rels".to_string() } else { list_of(part) };
    if !pack.has(&list) {
        return Ok(Vec::new());
    }
    let text = pack.text(&list)?;
    Ok(xml::all(&text, "Relationship")?.iter().map(|p| Rel {
        id: p.attr("Id").unwrap_or_default(),
        kind: p.attr("Type").unwrap_or_default(),
        part: (p.attr("TargetMode").as_deref() != Some("External")).then(|| resolve(part, &p.attr("Target").unwrap_or_default())),
    }).collect())
}

/// The part everything else hangs from.
pub fn main_part(pack: &Pack) -> Result<String, String> {
    rels(pack, "")?.into_iter().find(|r| r.is("officeDocument")).and_then(|r| r.part).filter(|p| pack.has(p)).ok_or_else(|| "The file has no document in it that can be read.".to_string())
}

/// A tag with an attribute set, added when it has none of that name.
pub fn with_attr(tag: &str, name: &str, value: &str) -> String {
    let piece = match xml::walk(tag).next() {
        Some(Ok(p)) => p,
        _ => return tag.to_string(),
    };
    if let Some((a, b)) = piece.attr_at(name) {
        return format!("{}{}{}", &tag[..a], xml::escape(value), &tag[b..]);
    }
    let end = if piece.raw.ends_with("/>") { piece.end - 2 } else { piece.end - 1 };
    format!("{} {name}=\"{}\"{}", tag[..end].trim_end(), xml::escape(value), &tag[end..])
}

/// A new part made known: its kind of contents, and the id `from` will use for it.
pub fn join(pack: &mut Pack, from: &str, part: &str, rel_kind: &str, content: &str) -> Result<String, String> {
    let types = "[Content_Types].xml";
    let text = pack.text(types)?;
    let end = text.rfind("</Types>").ok_or("The file's list of parts cannot be read.")?;
    let mut e = Edits::default();
    e.put(end, end, format!("<Override PartName=\"/{part}\" ContentType=\"{content}\"/>"));
    pack.put(types, e.apply(&text)?.into_bytes());

    let used: Vec<String> = rels(pack, from)?.into_iter().map(|r| r.id).collect();
    let id = (1..).map(|n| format!("rId{n}")).find(|id| !used.contains(id)).unwrap_or_default();
    let list = list_of(from);
    let text = pack.text(&list)?;
    let end = text.rfind("</Relationships>").ok_or("The file's list of parts cannot be read.")?;
    let mut e = Edits::default();
    e.put(end, end, format!("<Relationship Id=\"{id}\" Type=\"{rel_kind}\" Target=\"/{part}\"/>"));
    pack.put(&list, e.apply(&text)?.into_bytes());
    Ok(id)
}

/// A part taken out, and what named it.
pub fn part_with(pack: &mut Pack, from: &str, part: &str) -> Result<(), String> {
    let list = list_of(from);
    for (name, tag, key) in [("[Content_Types].xml".to_string(), "Override", "PartName"), (list, "Relationship", "Target")] {
        let text = pack.text(&name)?;
        let mut e = Edits::default();
        for p in xml::all(&text, tag)? {
            if resolve(from, &p.attr(key).unwrap_or_default()) == part {
                e.put(p.start, xml::close_of(&text, &p)?.0, "");
            }
        }
        if !e.is_empty() {
            pack.put(&name, e.apply(&text)?.into_bytes());
        }
    }
    pack.remove(part);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_place_is_worked_out_from_the_part_that_names_it() {
        assert_eq!(resolve("xl/worksheets/sheet1.xml", "../media/a.png"), "xl/media/a.png");
        assert_eq!(resolve("xl/workbook.xml", "worksheets/sheet1.xml"), "xl/worksheets/sheet1.xml");
        assert_eq!(resolve("xl/workbook.xml", "/xl/styles.xml"), "xl/styles.xml");
        assert_eq!(resolve("", "word/document.xml"), "word/document.xml");
        assert_eq!(list_of("xl/workbook.xml"), "xl/_rels/workbook.xml.rels");
    }

    #[test]
    fn an_attribute_is_set_whether_or_not_it_was_there() {
        assert_eq!(with_attr("<a b=\"1\" c=\"2\"/>", "b", "9"), "<a b=\"9\" c=\"2\"/>");
        assert_eq!(with_attr("<a b=\"1\"/>", "c", "x&y"), "<a b=\"1\" c=\"x&amp;y\"/>");
        assert_eq!(with_attr("<a>", "c", "1"), "<a c=\"1\">");
    }
}
