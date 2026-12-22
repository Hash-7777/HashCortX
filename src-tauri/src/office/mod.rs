// ==============================================================
// Word and Excel files, read as lines and changed in place
//
// A coding agent changes a file by naming the words to change. A Word or an
// Excel file is not words but a package of parts, so it could only be made
// anew, which loses what the maker of the new one does not know about: a
// chart, a picture, the look of a paragraph. Here such a file is shown as
// plain lines, one for each cell or paragraph, and when the lines are
// changed only the bytes of what those lines stand for are written again.
//
//   pack.rs      the package: every part not changed is copied as it was
//   xml.rs       a part, by where each piece of it lies
//   parts.rs     how parts name one another
//   values.rs    what a cell holds, as words
//   formula.rs   reading a formula
//   book.rs      reading a workbook
//   sheet.rs     a workbook as lines, and lines back into it
//   calc.rs      results a change reaches
//   page.rs      reading a document
//   word.rs      a document as lines, and lines back into it
//
// Everything here works on bytes handed to it and hands bytes back. Which
// files may be read or written is decided in commands/office.rs, by the
// rules every other file is held to.
// ==============================================================

mod book;
mod calc;
mod formula;
mod pack;
mod page;
mod parts;
mod sheet;
mod values;
mod word;
mod xml;

use std::path::Path;

/// Said when the file is not what the lines being changed were read from.
const MOVED_ON: &str = "The file has changed since it was read. Read it again, then make the change.";
const NOT_RIGHT: &str = "The new file did not come out right, so nothing was changed. This is a fault in the app, not in the request.";
const SIGNED: &str = "The file carries a digital signature, which any change would break, so it was left as it is. Say so, and leave it to the person.";

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind {
    Word,
    Excel,
}

/// The new file, what it now shows, and what is worth saying about it.
pub struct Done {
    pub bytes: Vec<u8>,
    pub text: String,
    pub notes: Vec<String>,
    pub count: usize,
    pub what: &'static str,
}

/// What kind of file this is by its name, or None for one not worked with here.
pub fn kind_of(path: &Path) -> Option<Kind> {
    match path.extension()?.to_string_lossy().to_lowercase().as_str() {
        "docx" | "docm" => Some(Kind::Word),
        "xlsx" | "xlsm" => Some(Kind::Excel),
        _ => None,
    }
}

/// The file as lines.
pub fn view(kind: Kind, bytes: Vec<u8>) -> Result<String, String> {
    let pack = pack::Pack::open(bytes)?;
    match kind {
        Kind::Word => word::view(pack),
        Kind::Excel => sheet::view(pack),
    }
}

/// The file with its lines changed from `was` to `now`.
pub fn change(kind: Kind, bytes: Vec<u8>, was: &str, now: &str) -> Result<Done, String> {
    match kind {
        Kind::Word => word::change(bytes, was, now),
        Kind::Excel => sheet::change(bytes, was, now),
    }
}
