// ==============================================================
// The package a Word or Excel file is
//
// Both are ZIP files holding XML parts. A change touches one or two of them,
// and every other part, a picture, a chart, a theme, a macro, is copied as
// the packed bytes it already was, never unpacked and packed again. So what
// is not changed cannot be lost.
//
// Read from the central directory, which is the file's own list of what it
// holds. What this does not read is refused in words rather than guessed at:
// a file locked with a password, one split over several, one so large it
// needs the 64-bit form, and one that names a part twice.
// ==============================================================

use std::collections::{BTreeMap, HashSet};
use std::io::{Read, Write};

/// The largest part unpacked, and the most unpacked from one file. A small
/// file can be made to unpack without end.
const LARGEST_PART: usize = 96 * 1024 * 1024;
const MOST_UNPACKED: usize = 256 * 1024 * 1024;
const MOST_PARTS: usize = 10_000;

const LOCAL: u32 = 0x0403_4b50;
const CENTRAL: u32 = 0x0201_4b50;
const END: u32 = 0x0605_4b50;

const DAMAGED: &str = "The file is damaged, so it was left as it is.";

struct Entry {
    name: String,
    raw_name: Vec<u8>,
    made_by: u16,
    needs: u16,
    flags: u16,
    method: u16,
    time: u16,
    date: u16,
    crc: u32,
    packed: usize,
    size: usize,
    inner: u16,
    outer: u32,
    /// Where its packed bytes start in the file.
    data: usize,
}

pub struct Pack {
    bytes: Vec<u8>,
    entries: Vec<Entry>,
    /// Parts given new contents, by name; a name not in `entries` is a new part.
    changed: BTreeMap<String, Vec<u8>>,
    gone: HashSet<String>,
    unpacked: std::cell::Cell<usize>,
}

fn u16_at(b: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_le_bytes(b.get(at..at + 2)?.try_into().ok()?))
}
fn u32_at(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(b.get(at..at + 4)?.try_into().ok()?))
}

impl Pack {
    pub fn open(bytes: Vec<u8>) -> Result<Pack, String> {
        if bytes.starts_with(&[0xD0, 0xCF, 0x11, 0xE0]) {
            return Err("The file is locked with a password, or is in the old format under a new name. Open it in Word or Excel and save it without a password as .docx or .xlsx, then try again.".into());
        }
        let entries = list(&bytes)?;
        Ok(Pack { bytes, entries, changed: BTreeMap::new(), gone: HashSet::new(), unpacked: std::cell::Cell::new(0) })
    }

    pub fn has(&self, name: &str) -> bool {
        !self.gone.contains(name) && (self.changed.contains_key(name) || self.entries.iter().any(|e| e.name == name))
    }

    pub fn names(&self) -> Vec<String> {
        let mut all: Vec<String> = self.entries.iter().map(|e| e.name.clone()).filter(|n| !self.gone.contains(n)).collect();
        all.extend(self.changed.keys().filter(|n| !self.entries.iter().any(|e| &e.name == *n)).cloned());
        all
    }

    /// A part's own bytes, unpacked and checked against its sum.
    pub fn read(&self, name: &str) -> Result<Vec<u8>, String> {
        if self.gone.contains(name) {
            return Err(format!("The file has no part named {name}."));
        }
        if let Some(b) = self.changed.get(name) {
            return Ok(b.clone());
        }
        let e = self.entries.iter().find(|e| e.name == name).ok_or_else(|| format!("The file has no part named {name}."))?;
        if e.flags & 1 != 0 {
            return Err("The file is locked with a password. Open it, save it without one, then try again.".into());
        }
        if e.size > LARGEST_PART || self.unpacked.get().saturating_add(e.size) > MOST_UNPACKED {
            return Err("The file is too large to work with here.".into());
        }
        let raw = &self.bytes[e.data..e.data + e.packed];
        let out = match e.method {
            0 => raw.to_vec(),
            8 => {
                let mut out = Vec::with_capacity(e.size.min(1 << 20));
                // One byte more than it says it holds, so a part that lies about its size is caught.
                flate2::read::DeflateDecoder::new(raw).take(e.size as u64 + 1).read_to_end(&mut out).map_err(|_| DAMAGED.to_string())?;
                out
            }
            _ => return Err("The file is packed in a way this app does not read.".into()),
        };
        let mut sum = flate2::Crc::new();
        sum.update(&out);
        if out.len() != e.size || sum.sum() != e.crc {
            return Err(DAMAGED.into());
        }
        self.unpacked.set(self.unpacked.get() + out.len());
        Ok(out)
    }

    /// A part as text. Office writes UTF-8; anything else is left alone.
    pub fn text(&self, name: &str) -> Result<String, String> {
        let text = String::from_utf8(self.read(name)?).map_err(|_| "The file is written in an encoding this app does not read.".to_string())?;
        Ok(text.strip_prefix('\u{FEFF}').map(str::to_string).unwrap_or(text))
    }

    pub fn put(&mut self, name: &str, bytes: Vec<u8>) {
        self.gone.remove(name);
        self.changed.insert(name.to_string(), bytes);
    }

    pub fn remove(&mut self, name: &str) {
        self.changed.remove(name);
        self.gone.insert(name.to_string());
    }

    /// Whether every part given new contents is whole XML, as any program that opens the file will need it to be.
    pub fn sound(&self) -> Result<(), String> {
        for (name, bytes) in &self.changed {
            let text = std::str::from_utf8(bytes).map_err(|_| super::NOT_RIGHT.to_string())?;
            super::xml::sound(text).map_err(|why| format!("{} ({name}: {why})", super::NOT_RIGHT))?;
        }
        Ok(())
    }

    /// The whole file again: changed parts packed anew, the rest as they were, in the order they were in.
    pub fn write(&self) -> Result<Vec<u8>, String> {
        let mut out: Vec<u8> = Vec::with_capacity(self.bytes.len() + 4096);
        let mut index: Vec<u8> = Vec::new();
        let mut count: u16 = 0;
        for e in self.entries.iter().filter(|e| !self.gone.contains(&e.name)) {
            match self.changed.get(&e.name) {
                Some(new) => add(&mut out, &mut index, e, new, true)?,
                None => add(&mut out, &mut index, e, &self.bytes[e.data..e.data + e.packed], false)?,
            }
            count += 1;
        }
        for (name, new) in self.changed.iter().filter(|(n, _)| !self.entries.iter().any(|e| &e.name == *n)) {
            let like = self.entries.first();
            let e = Entry {
                name: name.clone(), raw_name: name.as_bytes().to_vec(), made_by: 20, needs: 20,
                flags: if name.is_ascii() { 0 } else { 0x800 }, method: 8,
                time: like.map_or(0, |l| l.time), date: like.map_or(0x21, |l| l.date),
                crc: 0, packed: 0, size: 0, inner: 0, outer: 0, data: 0,
            };
            add(&mut out, &mut index, &e, new, true)?;
            count += 1;
        }
        let at = u32::try_from(out.len()).map_err(|_| "The file would be too large.".to_string())?;
        out.extend_from_slice(&index);
        out.extend_from_slice(&END.to_le_bytes());
        out.extend_from_slice(&[0; 4]);
        out.extend_from_slice(&count.to_le_bytes());
        out.extend_from_slice(&count.to_le_bytes());
        out.extend_from_slice(&(index.len() as u32).to_le_bytes());
        out.extend_from_slice(&at.to_le_bytes());
        out.extend_from_slice(&[0; 2]);
        Ok(out)
    }
}

/// One part added to the file being written, and its line in the list at the end.
fn add(out: &mut Vec<u8>, index: &mut Vec<u8>, e: &Entry, body: &[u8], fresh: bool) -> Result<(), String> {
    let (packed, method, crc, size) = if fresh {
        let mut enc = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
        enc.write_all(body).map_err(|e| e.to_string())?;
        let mut sum = flate2::Crc::new();
        sum.update(body);
        (enc.finish().map_err(|e| e.to_string())?, 8, sum.sum(), body.len())
    } else {
        (body.to_vec(), e.method, e.crc, e.size)
    };
    let at = u32::try_from(out.len()).map_err(|_| "The file would be too large.".to_string())?;
    // The sizes are known, so they are written here and not after the part.
    let flags = e.flags & !0x8;
    let mut same: Vec<u8> = Vec::with_capacity(26);
    for v in [e.needs.max(20), flags, method, e.time, e.date] {
        same.extend_from_slice(&v.to_le_bytes());
    }
    for v in [crc, packed.len() as u32, size as u32] {
        same.extend_from_slice(&v.to_le_bytes());
    }
    same.extend_from_slice(&(e.raw_name.len() as u16).to_le_bytes());
    same.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&LOCAL.to_le_bytes());
    out.extend_from_slice(&same);
    out.extend_from_slice(&e.raw_name);
    out.extend_from_slice(&packed);

    index.extend_from_slice(&CENTRAL.to_le_bytes());
    index.extend_from_slice(&e.made_by.to_le_bytes());
    index.extend_from_slice(&same);
    index.extend_from_slice(&[0; 4]);
    index.extend_from_slice(&e.inner.to_le_bytes());
    index.extend_from_slice(&e.outer.to_le_bytes());
    index.extend_from_slice(&at.to_le_bytes());
    index.extend_from_slice(&e.raw_name);
    Ok(())
}

fn list(b: &[u8]) -> Result<Vec<Entry>, String> {
    let not_one = || "The file does not hold what its name says: it is not a Word or Excel file.".to_string();
    if b.len() < 22 {
        return Err(not_one());
    }
    // The list's own end is looked for from the end of the file, where a comment may follow it.
    let from = b.len().saturating_sub(22 + 65_535);
    let end = (from..=b.len() - 22).rev().find(|&i| u32_at(b, i) == Some(END) && u16_at(b, i + 20).is_some_and(|c| i + 22 + c as usize == b.len())).ok_or_else(not_one)?;
    let field = |at: usize| u16_at(b, end + at).unwrap_or(0);
    let (disk, start_disk, here, all) = (field(4), field(6), field(8), field(10));
    let (size, start) = (u32_at(b, end + 12).unwrap_or(0), u32_at(b, end + 16).unwrap_or(0));
    if disk != 0 || start_disk != 0 || here != all || all == u16::MAX || size == u32::MAX || start == u32::MAX {
        return Err("The file is too large, or split into several, so it was left as it is.".into());
    }
    if all as usize > MOST_PARTS {
        return Err("The file holds too many parts to work with here.".into());
    }
    let bad = || DAMAGED.to_string();
    let mut at = start as usize;
    let mut out: Vec<Entry> = Vec::with_capacity(all as usize);
    let mut seen = HashSet::new();
    for _ in 0..all {
        if u32_at(b, at) != Some(CENTRAL) {
            return Err(bad());
        }
        let n16 = |o: usize| u16_at(b, at + o).ok_or_else(bad);
        let n32 = |o: usize| u32_at(b, at + o).ok_or_else(bad);
        let (name_len, extra_len, note_len) = (n16(28)? as usize, n16(30)? as usize, n16(32)? as usize);
        let raw_name = b.get(at + 46..at + 46 + name_len).ok_or_else(bad)?.to_vec();
        let name = String::from_utf8_lossy(&raw_name).replace('\\', "/");
        let (packed, size, header) = (n32(20)?, n32(24)?, n32(42)?);
        if packed == u32::MAX || size == u32::MAX || header == u32::MAX {
            return Err("The file is too large to work with here.".into());
        }
        // Where the part itself starts is told by its own header, whose name and extra field may differ in length.
        let h = header as usize;
        if u32_at(b, h) != Some(LOCAL) {
            return Err(bad());
        }
        let data = h + 30 + u16_at(b, h + 26).ok_or_else(bad)? as usize + u16_at(b, h + 28).ok_or_else(bad)? as usize;
        if data.checked_add(packed as usize).map_or(true, |e| e > b.len()) {
            return Err(bad());
        }
        // Two parts of one name: which is read depends on the program, so neither is.
        if !seen.insert(name.to_lowercase()) {
            return Err("The file names one of its parts twice, so it was left as it is.".into());
        }
        out.push(Entry {
            name, raw_name, made_by: n16(4)?, needs: n16(6)?, flags: n16(8)?, method: n16(10)?, time: n16(12)?, date: n16(14)?,
            crc: n32(16)?, packed: packed as usize, size: size as usize, inner: n16(36)?, outer: n32(38)?, data,
        });
        at += 46 + name_len + extra_len + note_len;
    }
    Ok(out)
}

/// A package from parts, for tests.
#[cfg(test)]
pub fn made(parts: &[(&str, &str)]) -> Vec<u8> {
    let mut end = vec![0u8; 22];
    end[..4].copy_from_slice(&END.to_le_bytes());
    let mut p = Pack::open(end).unwrap();
    let (mut out, mut index) = (Vec::new(), Vec::new());
    for (name, text) in parts {
        let e = Entry { name: name.to_string(), raw_name: name.as_bytes().to_vec(), made_by: 20, needs: 20, flags: 0, method: 8, time: 0, date: 0x21, crc: 0, packed: 0, size: 0, inner: 0, outer: 0, data: 0 };
        add(&mut out, &mut index, &e, text.as_bytes(), true).unwrap();
    }
    let at = out.len() as u32;
    out.extend_from_slice(&index);
    out.extend_from_slice(&END.to_le_bytes());
    out.extend_from_slice(&[0; 4]);
    for _ in 0..2 {
        out.extend_from_slice(&(parts.len() as u16).to_le_bytes());
    }
    out.extend_from_slice(&(index.len() as u32).to_le_bytes());
    out.extend_from_slice(&at.to_le_bytes());
    out.extend_from_slice(&[0; 2]);
    p.bytes = out.clone();
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_part_not_changed_keeps_its_packed_bytes_exactly() {
        let file = made(&[("a.xml", "<a>one</a>"), ("media/p.bin", "picture bytes picture bytes"), ("b.xml", "<b/>")]);
        let mut p = Pack::open(file.clone()).unwrap();
        let before: Vec<u8> = { let e = &p.entries[1]; file[e.data..e.data + e.packed].to_vec() };
        p.put("a.xml", b"<a>two</a>".to_vec());
        p.put("new.xml", b"<n/>".to_vec());
        p.remove("b.xml");
        let out = p.write().unwrap();
        let q = Pack::open(out.clone()).unwrap();
        assert_eq!(q.text("a.xml").unwrap(), "<a>two</a>");
        assert_eq!(q.text("new.xml").unwrap(), "<n/>");
        assert!(!q.has("b.xml"));
        let e = q.entries.iter().find(|e| e.name == "media/p.bin").unwrap();
        assert_eq!(&out[e.data..e.data + e.packed], &before[..]);
        assert_eq!(q.names(), ["a.xml", "media/p.bin", "new.xml"]);
    }

    #[test]
    fn what_is_not_a_whole_package_is_refused_in_words() {
        assert!(Pack::open(b"hello, this is a plain text file".to_vec()).err().unwrap().contains("not a Word or Excel file"));
        assert!(Pack::open(vec![0xD0, 0xCF, 0x11, 0xE0, 0, 0]).err().unwrap().contains("password"));
        let file = made(&[("a.xml", "<a>one one one one</a>")]);
        assert!(Pack::open(file[..file.len() - 5].to_vec()).is_err());
        // A byte of the part itself changed: its sum no longer agrees.
        let mut bent = file.clone();
        let at = Pack::open(file).unwrap().entries[0].data;
        bent[at + 4] ^= 0xFF;
        assert!(Pack::open(bent).unwrap().read("a.xml").is_err());
        assert!(Pack::open(made(&[("a.xml", "1"), ("A.xml", "2")])).err().unwrap().contains("twice"));
    }

    #[test]
    fn a_part_that_unpacks_to_more_than_it_says_is_refused() {
        let file = made(&[("a.xml", &"x".repeat(50_000))]);
        let mut p = Pack::open(file).unwrap();
        p.entries[0].size = 10;
        assert!(p.read("a.xml").is_err());
        p.entries[0].size = LARGEST_PART + 1;
        assert!(p.read("a.xml").unwrap_err().contains("too large"));
    }
}
