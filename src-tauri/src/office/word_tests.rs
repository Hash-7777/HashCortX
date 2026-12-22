use super::super::pack::made;
use super::*;

const W: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PICTURE: &str = "<w:r><w:drawing><a:blip r:embed=\"rId9\"/></w:drawing></w:r>";

/// A page with these blocks, a header, and styles with one heading and nothing for lists.
fn page_of(body: &str, settings: &str) -> Vec<u8> {
    let top = format!("<Relationships><Relationship Id=\"rId1\" Type=\"{REL}/officeDocument\" Target=\"word/document.xml\"/></Relationships>");
    let doc = format!("<?xml version=\"1.0\"?><w:document xmlns:w=\"{W}\" xmlns:r=\"{REL}\" xmlns:a=\"a\"><w:body>{body}<w:sectPr><w:pgSz w:w=\"11906\"/></w:sectPr></w:body></w:document>");
    let rels = format!("<Relationships><Relationship Id=\"rId1\" Type=\"{REL}/styles\" Target=\"styles.xml\"/><Relationship Id=\"rId2\" Type=\"{REL}/header\" Target=\"header1.xml\"/><Relationship Id=\"rId3\" Type=\"{REL}/settings\" Target=\"settings.xml\"/></Relationships>");
    let styles = format!("<w:styles xmlns:w=\"{W}\"><w:style w:type=\"paragraph\" w:styleId=\"Title1\"><w:name w:val=\"heading 1\"/></w:style></w:styles>");
    let header = format!("<w:hdr xmlns:w=\"{W}\"><w:p><w:r><w:t>Harbour Ltd</w:t></w:r></w:p></w:hdr>");
    let settings = format!("<w:settings xmlns:w=\"{W}\">{settings}</w:settings>");
    made(&[
        ("[Content_Types].xml", "<Types xmlns=\"t\"></Types>"), ("_rels/.rels", &top), ("word/document.xml", &doc), ("word/_rels/document.xml.rels", &rels),
        ("word/styles.xml", &styles), ("word/header1.xml", &header), ("word/settings.xml", &settings), ("word/media/image1.png", "picture bytes"),
    ])
}

fn p(t: &str) -> String {
    format!("<w:p><w:r><w:t>{t}</w:t></w:r></w:p>")
}
fn tr(cells: &[&str]) -> String {
    format!("<w:tr>{}</w:tr>", cells.iter().map(|c| format!("<w:tc><w:tcPr><w:shd w:fill=\"EEEEEE\"/></w:tcPr>{}</w:tc>", p(c))).collect::<String>())
}

fn body() -> String {
    format!(
        "<w:p><w:pPr><w:pStyle w:val=\"Title1\"/></w:pPr><w:r><w:t>Terms</w:t></w:r></w:p>\
<w:p w:rsidR=\"00AA\"><w:pPr><w:jc w:val=\"both\"/></w:pPr><w:r><w:t xml:space=\"preserve\">Paid by </w:t></w:r><w:r><w:rPr><w:b/><w:color w:val=\"FF0000\"/></w:rPr><w:t>Blue Ltd</w:t></w:r><w:r><w:t xml:space=\"preserve\"> in </w:t></w:r><w:bookmarkStart w:id=\"1\" w:name=\"when\"/><w:r><w:t>May &amp; June</w:t></w:r><w:bookmarkEnd w:id=\"1\"/><w:r><w:t>.</w:t></w:r></w:p>\
<w:p><w:r><w:t xml:space=\"preserve\">See </w:t></w:r>{PICTURE}<w:hyperlink r:id=\"rId7\"><w:r><w:rPr><w:u w:val=\"single\"/></w:rPr><w:t>our page</w:t></w:r></w:hyperlink></w:p>\
<w:tbl><w:tblPr><w:tblW w:w=\"0\"/></w:tblPr><w:tblGrid><w:gridCol w:w=\"100\"/><w:gridCol w:w=\"100\"/></w:tblGrid>{}{}</w:tbl>\
<w:p><w:pPr><w:sectPr><w:pgSz w:w=\"5\"/></w:sectPr></w:pPr><w:r><w:t>End of part one</w:t></w:r></w:p>{}",
        tr(&["Fish", "Price"]), tr(&["Bass", "12"]), p("Last words"),
    )
}

const SEEN: &str = "# Terms\nPaid by Blue Ltd in May & June.\nSee [picture]our page\n| Fish | Price |\n| Bass | 12 |\nEnd of part one[section break]\nLast words\n--- Header ---\nHarbour Ltd\n";

fn seen(file: &[u8]) -> String {
    view(Pack::open(file.to_vec()).unwrap()).unwrap()
}
fn swap(from: &str, to: &str) -> Result<Done, String> {
    swap_in(&page_of(&body(), ""), from, to)
}
fn swap_in(file: &[u8], from: &str, to: &str) -> Result<Done, String> {
    let was = seen(file);
    assert_eq!(was.matches(from).count(), 1, "{from:?} in\n{was}");
    change(file.to_vec(), &was, &was.replace(from, to))
}
fn doc(d: &Done) -> String {
    part(d, "word/document.xml")
}
fn part(d: &Done, name: &str) -> String {
    Pack::open(d.bytes.clone()).unwrap().text(name).unwrap()
}

#[test]
fn a_document_reads_as_one_line_for_each_paragraph_and_row() {
    assert_eq!(seen(&page_of(&body(), "")), SEEN);
}

#[test]
fn only_the_words_that_differ_are_written_again() {
    let d = swap("Paid by Blue Ltd in May & June.", "Paid by Green Ltd in May & July 2027.").unwrap();
    assert_eq!(d.text, SEEN.replace("Paid by Blue Ltd in May & June.", "Paid by Green Ltd in May & July 2027."));
    let x = doc(&d);
    // The bold red name stays bold and red, the bookmark where it was, and every other paragraph the bytes it was.
    assert!(x.contains("<w:rPr><w:b/><w:color w:val=\"FF0000\"/></w:rPr><w:t xml:space=\"preserve\">Green Ltd</w:t>"), "{x}");
    assert!(x.contains("<w:bookmarkStart w:id=\"1\" w:name=\"when\"/><w:r><w:t xml:space=\"preserve\">May &amp; July 2027</w:t></w:r><w:bookmarkEnd w:id=\"1\"/>"), "{x}");
    assert!(x.contains(PICTURE) && x.contains("<w:p w:rsidR=\"00AA\"><w:pPr><w:jc w:val=\"both\"/></w:pPr>") && x.contains(&tr(&["Bass", "12"])));
    assert_eq!(part(&d, "word/media/image1.png"), "picture bytes");
    assert_eq!((d.count, d.notes.len()), (1, 0));
}

#[test]
fn words_put_beside_a_link_or_a_picture_do_not_take_its_look() {
    let x = doc(&swap("our page", "our page or call").unwrap());
    assert!(x.contains("<w:t>our page</w:t></w:r></w:hyperlink><w:r><w:t xml:space=\"preserve\"> or call</w:t></w:r></w:p>"), "{x}");
    let x = doc(&swap("our page", "our new page").unwrap());
    assert!(x.contains("<w:rPr><w:u w:val=\"single\"/></w:rPr><w:t xml:space=\"preserve\">our new page</w:t></w:r></w:hyperlink></w:p>"), "{x}");
    let x = doc(&swap("[picture]", "[picture] and ").unwrap());
    assert!(x.contains("</w:drawing></w:r><w:r><w:t xml:space=\"preserve\"> and </w:t></w:r><w:hyperlink"), "{x}");
}

#[test]
fn new_lines_look_like_the_ones_beside_them() {
    let d = swap("Last words\n", "Last words\nMore **bold** words\n# Next\n## Smaller\n- one\n  - two\nAfter\n").unwrap();
    assert!(d.text.contains("Last words\nMore bold words\n# Next\n## Smaller\n- one\n  - two\nAfter\n"), "{}", d.text);
    let x = doc(&d);
    assert!(x.contains("<w:r><w:t xml:space=\"preserve\">More </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t xml:space=\"preserve\">bold</w:t></w:r>"), "{x}");
    assert!(x.contains("<w:p><w:pPr><w:pStyle w:val=\"Title1\"/></w:pPr><w:r><w:t xml:space=\"preserve\">Next</w:t></w:r></w:p>"));
    // A heading and a list the document had no look for are given one, once.
    assert!(part(&d, "word/styles.xml").contains("w:styleId=\"Heading2\"><w:name w:val=\"heading 2\"/>"));
    assert!(part(&d, "word/numbering.xml").contains("<w:num w:numId=\"1\">") && x.contains("<w:ilvl w:val=\"1\"/><w:numId w:val=\"1\"/>"));
    assert!(part(&d, "[Content_Types].xml").contains("/word/numbering.xml") && part(&d, "word/_rels/document.xml.rels").contains("/relationships/numbering"));
    // Beside a paragraph spread over the whole line, the new one is too.
    assert!(doc(&swap("June.\n", "June.\nAnd paid once.\n").unwrap()).contains("<w:p><w:pPr><w:jc w:val=\"both\"/></w:pPr><w:r><w:t xml:space=\"preserve\">And paid once.</w:t></w:r></w:p>"));
}

#[test]
fn a_row_is_added_changed_and_taken_out() {
    let d = swap("| Bass | 12 |\n", "| Bass | 13 |\n| Squid \\| octopus | 9 |\n").unwrap();
    assert!(d.text.contains("| Bass | 13 |\n| Squid \\| octopus | 9 |\nEnd"), "{}", d.text);
    assert!(doc(&d).contains("<w:tcPr><w:shd w:fill=\"EEEEEE\"/></w:tcPr><w:p><w:r><w:t xml:space=\"preserve\">Squid | octopus</w:t></w:r></w:p></w:tc>"), "{}", doc(&d));
    assert!(!swap("| Bass | 12 |\n", "").unwrap().text.contains("Bass"));
    assert!(!doc(&swap("| Fish | Price |\n| Bass | 12 |\n", "").unwrap()).contains("w:tbl"));
    let d = swap("| Fish | Price |\n| Bass | 12 |\n", "| A | B | C |\n|---|---|---|\n| 1 | 2 | 3 |\n").unwrap();
    assert!(d.text.contains("our page\n| A | B | C |\n| 1 | 2 | 3 |\nEnd") && doc(&d).matches("<w:tbl>").count() == 1);
    assert!(swap("| Bass | 12 |\n", "| Bass | 12 |\n| Squid |\n").err().unwrap().contains("has 2 cells, and the new line has 1"));
    assert!(swap("| Bass | 12 |\n", "words\n| Bass | 12 |\n").err().unwrap().contains("between two rows"));
}

#[test]
fn a_line_taken_away_takes_its_paragraph_and_leaves_what_others_need() {
    let d = swap("Paid by Blue Ltd in May & June.\n", "").unwrap();
    assert!(d.text.starts_with("# Terms\nSee"));
    assert!(doc(&d).contains("</w:p><w:bookmarkStart w:id=\"1\" w:name=\"when\"/><w:bookmarkEnd w:id=\"1\"/><w:p>"), "a place others lead to is kept: {}", doc(&d));
    // A header left with no words is a header still, with an empty line in it.
    let d = swap("--- Header ---\nHarbour Ltd\n", "--- Header ---\n").unwrap();
    assert!(!d.text.contains("Header") && part(&d, "word/header1.xml").contains("<w:p></w:p></w:hdr>"));
    // Blank lines written only to part paragraphs are not made into empty ones.
    assert!(swap("Last words\n", "Last words\n\nOne\n\nTwo\n").unwrap().text.contains("Last words\nOne\nTwo\n---"));
}

#[test]
fn what_would_do_harm_is_refused_with_the_reason() {
    for (from, to, why) in [
        ("See [picture]our page", "See our page", "[picture] in"),
        ("Last words", "Last words [picture]", "cannot be added as words"),
        ("See [picture]", "See [picture][picture]", "more often than"),
        ("Last words\n", "Last words\nA [picture] here\n", "cannot be added as words"),
        ("End of part one[section break]\n", "", "a section of the document ends in it"),
        ("--- Header ---\n", "", "names a part of the document"),
        ("Last words\n", "Last words\n--- Footer ---\nx\n", "cannot be added here"),
        ("Last words", "**Last** words", "not how words already in it look"),
    ] {
        let e = swap(from, to).err().unwrap_or_else(|| panic!("{to} was let through"));
        assert!(e.contains(why), "{to}: {e}");
    }
    let file = page_of(&body(), "<w:documentProtection w:edit=\"readOnly\" w:enforcement=\"1\"/>");
    assert!(swap_in(&file, "Last words", "x").err().unwrap().contains("protected"));
    let file = page_of(&body(), "<w:trackRevisions/>");
    assert!(swap_in(&file, "Last words", "x").unwrap().notes[0].contains("Track Changes is on"));
    assert!(change(file.clone(), "other words", "x").err().unwrap().contains("has changed since"));
    let field = "<w:p><w:r><w:fldChar w:fldCharType=\"begin\"/></w:r><w:r><w:instrText>TOC \\o</w:instrText></w:r><w:r><w:t>Contents</w:t></w:r></w:p>";
    let file = page_of(&format!("{field}{}<w:p><w:r><w:fldChar w:fldCharType=\"end\"/></w:r></w:p>", p("Terms 1")), "");
    assert!(swap_in(&file, "Contents\n", "").err().unwrap().contains("a field"));
}

#[test]
fn plain_words_that_read_as_a_mark_are_told_apart() {
    let file = page_of(&[p("# not a heading"), p("- not an item"), p("| not a row"), p("\\ slash")].concat(), "");
    assert!(seen(&file).starts_with("\\# not a heading\n\\- not an item\n\\| not a row\n\\\\ slash\n"), "{}", seen(&file));
    let d = swap_in(&file, "\\# not a heading", "\\# still not one").unwrap();
    assert!(d.text.starts_with("\\# still not one\n") && !doc(&d).contains("pStyle"));
    let d = swap_in(&file, "\\# not a heading", "# a heading").unwrap();
    assert!(doc(&d).contains("<w:p><w:pPr><w:pStyle w:val=\"Title1\"/></w:pPr>"));
}
