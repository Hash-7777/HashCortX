use super::super::pack::made;
use super::*;

const MAIN: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/// A small workbook: `Costs` with a table of rents, `Notes` with a text, a picture kept beside them, and Excel's own note of the order formulas are worked out in.
fn workbook(costs: &str, more: &[(&str, &str)]) -> Vec<u8> {
    let types = "<?xml version=\"1.0\"?><Types xmlns=\"t\"><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/xl/calcChain.xml\" ContentType=\"c\"/></Types>";
    let top = format!("<Relationships><Relationship Id=\"rId1\" Type=\"{REL}/officeDocument\" Target=\"xl/workbook.xml\"/></Relationships>");
    let book = format!("<workbook xmlns=\"{MAIN}\" xmlns:r=\"{REL}\"><sheets><sheet name=\"Costs\" sheetId=\"1\" r:id=\"rId1\"/><sheet name=\"My Notes\" sheetId=\"4\" r:id=\"rId2\"/></sheets><definedNames><definedName name=\"Rate\">Costs!$D$1</definedName></definedNames></workbook>");
    let rels = format!("<Relationships><Relationship Id=\"rId1\" Type=\"{REL}/worksheet\" Target=\"worksheets/sheet1.xml\"/><Relationship Id=\"rId2\" Type=\"{REL}/worksheet\" Target=\"worksheets/sheet2.xml\"/><Relationship Id=\"rId3\" Type=\"{REL}/styles\" Target=\"styles.xml\"/><Relationship Id=\"rId4\" Type=\"{REL}/sharedStrings\" Target=\"sharedStrings.xml\"/><Relationship Id=\"rId5\" Type=\"{REL}/calcChain\" Target=\"calcChain.xml\"/></Relationships>");
    let styles = "<styleSheet><numFmts count=\"1\"><numFmt numFmtId=\"164\" formatCode=\"yyyy\\-mm\\-dd\"/></numFmts><cellXfs count=\"5\"><xf numFmtId=\"0\" fontId=\"0\"/><xf numFmtId=\"4\" fontId=\"1\"/><xf numFmtId=\"164\" fontId=\"0\"/><xf numFmtId=\"9\" fontId=\"0\"/><xf numFmtId=\"0\" fontId=\"0\"><protection locked=\"0\"/></xf></cellXfs></styleSheet>";
    let strings = "<sst><si><t>Item</t></si><si><t>Cost</t></si><si><r><t>Re</t></r><r><t>nt</t></r></si><si><t>0123</t></si></sst>";
    let costs = format!("<worksheet xmlns=\"{MAIN}\"><dimension ref=\"A1:D5\"/><sheetData>{costs}</sheetData><mergeCells count=\"1\"><mergeCell ref=\"F1:G2\"/></mergeCells></worksheet>");
    let notes = format!("<worksheet xmlns=\"{MAIN}\"><sheetData><row r=\"1\"><c r=\"A1\" t=\"s\"><v>3</v></c><c r=\"B1\"><f>Costs!B5*2</f><v>3000</v></c></row></sheetData></worksheet>");
    let mut parts: Vec<(&str, &str)> = vec![
        ("[Content_Types].xml", types), ("_rels/.rels", &top), ("xl/workbook.xml", &book), ("xl/_rels/workbook.xml.rels", &rels), ("xl/styles.xml", styles), ("xl/sharedStrings.xml", strings),
        ("xl/calcChain.xml", "<calcChain><c r=\"B5\" i=\"1\"/></calcChain>"), ("xl/worksheets/sheet1.xml", &costs), ("xl/worksheets/sheet2.xml", &notes), ("xl/media/image1.png", "picture bytes"),
    ];
    parts.extend_from_slice(more);
    made(&parts)
}

const COSTS: &str = "<row r=\"1\" spans=\"1:4\"><c r=\"A1\" t=\"s\"><v>0</v></c><c r=\"B1\" t=\"s\"><v>1</v></c><c r=\"D1\" s=\"3\"><v>0.2</v></c></row>\
<row r=\"2\" spans=\"1:4\"><c r=\"A2\" t=\"s\"><v>2</v></c><c r=\"B2\" s=\"1\"><v>1000</v></c><c r=\"C2\" s=\"2\"><v>46378</v></c></row>\
<row r=\"3\" spans=\"1:4\"><c r=\"A3\" t=\"inlineStr\"><is><t>Food &amp; drink</t></is></c><c r=\"B3\" s=\"1\"><v>500</v></c><c r=\"C3\" s=\"2\"><v>46379</v></c></row>\
<row r=\"5\"><c r=\"A5\"/><c r=\"B5\" s=\"1\"><f>SUM(B2:B4)</f><v>1500</v></c></row>";

fn seen(file: &[u8]) -> String {
    view(Pack::open(file.to_vec()).unwrap()).unwrap()
}
fn swap(file: &[u8], from: &str, to: &str) -> Result<Done, String> {
    let was = seen(file);
    assert_eq!(was.matches(from).count(), 1, "{from:?} in\n{was}");
    change(file.to_vec(), &was, &was.replace(from, to))
}
fn part(file: &[u8], name: &str) -> String {
    Pack::open(file.to_vec()).unwrap().text(name).unwrap()
}

#[test]
fn a_workbook_reads_as_one_line_for_each_cell() {
    assert_eq!(seen(&workbook(COSTS, &[])), "=== Costs ===\nCosts!A1: Item\nCosts!B1: Cost\nCosts!D1: 20%\nCosts!A2: Rent\nCosts!B2: 1000\nCosts!C2: 2026-12-22\nCosts!A3: Food & drink\nCosts!B3: 500\nCosts!C3: 2026-12-23\nCosts!B5: =SUM(B2:B4) (= 1500)\n=== My Notes ===\n'My Notes'!A1: \"0123\"\n'My Notes'!B1: =Costs!B5*2 (= 3000)\n");
}

#[test]
fn a_changed_line_changes_that_cell_and_the_results_it_reaches() {
    let file = workbook(COSTS, &[]);
    let d = swap(&file, "Costs!B2: 1000", "Costs!B2: 1,200.50").unwrap();
    assert!(d.text.contains("Costs!B2: 1200.5\n") && d.text.contains("=SUM(B2:B4) (= 1700.5)") && d.text.contains("=Costs!B5*2 (= 3401)"), "{}", d.text);
    assert_eq!((d.count, d.notes.len()), (1, 0));
    let sheet = part(&d.bytes, "xl/worksheets/sheet1.xml");
    // Its look stays, and the cells beside it are the bytes they were.
    assert!(sheet.contains("<c r=\"B2\" s=\"1\"><v>1200.5</v></c><c r=\"C2\" s=\"2\"><v>46378</v></c>"), "{sheet}");
    assert!(sheet.contains("<c r=\"A3\" t=\"inlineStr\"><is><t>Food &amp; drink</t></is></c>"));
    assert_eq!(part(&d.bytes, "xl/media/image1.png"), "picture bytes");
    assert_eq!(part(&d.bytes, "xl/styles.xml"), part(&file, "xl/styles.xml"));
    assert!(part(&d.bytes, "xl/workbook.xml").contains("</definedNames><calcPr fullCalcOnLoad=\"1\"/></workbook>"));
}

#[test]
fn a_new_line_fills_a_cell_and_one_taken_away_empties_it() {
    let file = workbook(COSTS, &[]);
    let d = swap(&file, "Costs!B5: =SUM(B2:B4) (= 1500)\n", "Costs!A4: Power\nCosts!B4: 80\nCosts!C4: 2027-01-05\nCosts!E4: 30%\nCosts!B5: =SUM(B2:B4)\n").unwrap();
    assert!(d.text.contains("Costs!C4: 2027-01-05\n") && d.text.contains("(= 1580)") && d.text.contains("Costs!E4: 30%"), "{}", d.text);
    let sheet = part(&d.bytes, "xl/worksheets/sheet1.xml");
    // The row goes between its neighbours, each cell looking like the column above it.
    assert!(sheet.contains("</row><row r=\"4\"><c r=\"A4\" t=\"inlineStr\"><is><t xml:space=\"preserve\">Power</t></is></c><c r=\"B4\" s=\"1\"><v>80</v></c><c r=\"C4\" s=\"2\"><v>46392</v></c><c r=\"E4\" s=\"5\">"), "{sheet}");
    assert!(sheet.contains("<dimension ref=\"A1:E5\"/>"));
    assert!(part(&d.bytes, "xl/styles.xml").contains("<cellXfs count=\"6\">"));
    let e = swap(&d.bytes, "Costs!B4: 80\n", "").unwrap();
    assert!(!e.text.contains("Costs!B4") && e.text.contains("(= 1500)"));
    assert!(part(&e.bytes, "xl/worksheets/sheet1.xml").contains("<c r=\"B4\" s=\"1\"/>"));
}

#[test]
fn a_formula_changed_takes_excels_own_order_of_work_with_it() {
    let file = workbook(COSTS, &[]);
    assert!(Pack::open(swap(&file, "Costs!B2: 1000", "Costs!B2: 1").unwrap().bytes).unwrap().has("xl/calcChain.xml"));
    let d = swap(&file, "Costs!B5: =SUM(B2:B4)", "Costs!B5: =sum(b2:b4)*(1+Rate)").unwrap();
    assert!(d.text.contains("Costs!B5: =SUM(B2:B4)*(1+Rate) (= 1800)"), "{}", d.text);
    let p = Pack::open(d.bytes).unwrap();
    assert!(!p.has("xl/calcChain.xml") && !p.text("[Content_Types].xml").unwrap().contains("calcChain") && !p.text("xl/_rels/workbook.xml.rels").unwrap().contains("calcChain"));
}

#[test]
fn a_result_this_cannot_be_sure_of_is_left_to_excel_and_said() {
    let file = workbook(&COSTS.replace("SUM(B2:B4)", "STDEV(B2:B4)"), &[]);
    let d = swap(&file, "Costs!B2: 1000", "Costs!B2: 900").unwrap();
    assert!(d.text.contains("Costs!B5: =STDEV(B2:B4)\n") && d.text.contains("'My Notes'!B1: =Costs!B5*2\n"), "{}", d.text);
    assert!(d.notes[0].starts_with("2 formula results will be worked out when the file is opened"), "{:?}", d.notes);
    // One the change does not reach keeps the result it had.
    let e = swap(&file, "Costs!A2: Rent", "Costs!A2: Home").unwrap();
    assert!(e.text.contains("=STDEV(B2:B4) (= 1500)") && e.notes.is_empty());
}

#[test]
fn a_new_heading_adds_a_sheet() {
    let file = workbook(COSTS, &[]);
    let was = seen(&file);
    let d = change(file, &was, &format!("{was}=== Next year ===\nA1: Total\nB1: =Costs!B5*1.1\n'Next year'!A2: TRUE\n")).unwrap();
    assert!(d.text.ends_with("=== Next year ===\n'Next year'!A1: Total\n'Next year'!B1: =Costs!B5*1.1 (= 1650)\n'Next year'!A2: TRUE\n"), "{}", d.text);
    assert!(part(&d.bytes, "xl/workbook.xml").contains("<sheet name=\"Next year\" sheetId=\"5\" r:id=\"rId6\"/></sheets>"));
    assert!(part(&d.bytes, "[Content_Types].xml").contains("PartName=\"/xl/worksheets/sheet3.xml\""));

    // Some programs give a prefix its meaning on each sheet's own tag, and hide a sheet there.
    let mut p = Pack::open(workbook(COSTS, &[])).unwrap();
    let own = p.text("xl/workbook.xml").unwrap().replace(&format!(" xmlns:r=\"{REL}\""), "").replace("<sheet name", &format!("<sheet xmlns:r=\"{REL}\" state=\"hidden\" name"));
    p.put("xl/workbook.xml", own.into_bytes());
    let file = p.write().unwrap();
    let was = seen(&file);
    let d = change(file, &was, &format!("{was}=== Next year ===\nA1: 1\n")).unwrap();
    assert!(part(&d.bytes, "xl/workbook.xml").contains(&format!("<sheet xmlns:r=\"{REL}\" name=\"Next year\" sheetId=\"5\" r:id=\"rId6\"/>")), "{}", part(&d.bytes, "xl/workbook.xml"));
}

#[test]
fn a_formula_filled_over_many_cells_keeps_the_others_when_its_first_goes() {
    let rows = "<row r=\"1\"><c r=\"A1\"><v>1</v></c><c r=\"B1\"><f t=\"shared\" ref=\"B1:B3\" si=\"0\">A1*2</f><v>2</v></c></row><row r=\"2\"><c r=\"A2\"><v>2</v></c><c r=\"B2\"><f t=\"shared\" si=\"0\"/><v>4</v></c></row><row r=\"3\"><c r=\"A3\"><v>3</v></c><c r=\"B3\"><f t=\"shared\" si=\"0\"/><v>6</v></c></row>";
    let file = workbook(rows, &[]);
    assert!(seen(&file).contains("Costs!B3: =A3*2 (= 6)"));
    let d = swap(&file, "Costs!B1: =A1*2 (= 2)", "Costs!B1: 10").unwrap();
    assert!(d.text.contains("Costs!B1: 10\n") && d.text.contains("Costs!B2: =A2*2 (= 4)") && d.text.contains("Costs!B3: =A3*2 (= 6)"), "{}", d.text);
    assert!(!part(&d.bytes, "xl/worksheets/sheet1.xml").contains("shared"));
}

#[test]
fn what_would_break_a_workbook_or_go_round_a_lock_is_refused() {
    let file = workbook(COSTS, &[]);
    for (from, to, why) in [
        ("Costs!B2: 1000", "Costs!B2: =SUM(B3", "not closed"),
        ("Costs!B2: 1000", "Costs!B2: =Bills!A1", "no sheet named Bills"),
        ("Costs!C2: 2026-12-22", "Costs!C2: 12", "holds a date"),
        ("Costs!D1: 20%", "Costs!D1: 25", "write 25% or 0.25"),
        ("Costs!B2: 1000", "Costs!G2: 4\nCosts!B2: 1000", "under the merged cell F1"),
        ("Costs!B2: 1000", "Costs!B2: 1\nCosts!B2: 2", "there twice"),
        ("Costs!B2: 1000", "B2: 1000", "write the sheet before the cell"),
        ("Costs!B2: 1000", "Bills!B2: 1000", "no sheet named Bills"),
        ("Costs!B2: 1000", "one thousand", "Each line is a cell"),
        ("=== Costs ===", "=== Bills ===", "=== Costs === is gone"),
        ("=== My Notes ===\n", "=== a/b ===\n=== My Notes ===\n", "none of"),
    ] {
        let e = swap(&file, from, to).err().unwrap_or_else(|| panic!("{to} was let through"));
        assert!(e.contains(why), "{to}: {e}");
    }
    assert!(change(file.clone(), "something else", "x").err().unwrap().contains("has changed since"));
    let was = seen(&file);
    assert!(change(file, &was, &was).err().unwrap().contains("Nothing"));

    let locked = |s: &str| s.replace("</sheetData>", "</sheetData><sheetProtection sheet=\"1\"/>");
    let sheet = locked(&part(&workbook(&COSTS.replace("r=\"B3\" s=\"1\"", "r=\"B3\" s=\"4\""), &[]), "xl/worksheets/sheet1.xml"));
    let mut p = Pack::open(workbook(COSTS, &[])).unwrap();
    p.put("xl/worksheets/sheet1.xml", sheet.into_bytes());
    let file = p.write().unwrap();
    assert!(swap(&file, "Costs!B2: 1000", "Costs!B2: 1").err().unwrap().contains("is locked"));
    assert!(swap(&file, "Costs!B3: 500", "Costs!B3: 1").is_ok(), "a cell the person left open is written");
}

#[test]
fn a_table_grows_over_rows_written_under_it_and_a_heading_keeps_its_column() {
    let rows = "<row r=\"1\"><c r=\"A1\" t=\"s\"><v>0</v></c><c r=\"B1\" t=\"s\"><v>1</v></c></row><row r=\"2\"><c r=\"A2\" t=\"s\"><v>2</v></c><c r=\"B2\"><v>10</v></c></row><row r=\"9\"><c r=\"B9\"><f>SUM(Bills[Cost])</f><v>10</v></c></row>";
    let rels = format!("<Relationships><Relationship Id=\"rId1\" Type=\"{REL}/table\" Target=\"../tables/table1.xml\"/></Relationships>");
    let table = "<table id=\"1\" name=\"Bills\" displayName=\"Bills\" ref=\"A1:B2\"><autoFilter ref=\"A1:B2\"/><tableColumns count=\"2\"><tableColumn id=\"1\" name=\"Item\"/><tableColumn id=\"2\" name=\"Cost\"/></tableColumns></table>";
    let file = workbook(rows, &[("xl/worksheets/_rels/sheet1.xml.rels", &rels), ("xl/tables/table1.xml", table)]);
    let d = swap(&file, "Costs!B2: 10\n", "Costs!B2: 10\nCosts!A3: Food\nCosts!B3: 5\n").unwrap();
    assert!(d.text.contains("Costs!B9: =SUM(Bills[Cost]) (= 15)"), "{}", d.text);
    assert!(part(&d.bytes, "xl/tables/table1.xml").contains("ref=\"A1:B3\"><autoFilter ref=\"A1:B3\"/>"));
    assert_eq!(d.notes, ["the table Bills now runs to row 3"]);
    let e = swap(&file, "Costs!A1: Item", "Costs!A1: Thing").unwrap();
    assert!(part(&e.bytes, "xl/tables/table1.xml").contains("name=\"Thing\""));
    assert!(swap(&file, "Costs!B1: Cost", "Costs!B1: Price").err().unwrap().contains("use by its name"));
}

#[test]
fn text_is_kept_as_text_and_a_line_break_as_one() {
    let file = workbook(COSTS, &[]);
    let d = swap(&file, "Costs!A2: Rent", "Costs!A2: \"00441\"").unwrap();
    assert!(d.text.contains("Costs!A2: \"00441\"\n"));
    let d = swap(&file, "Costs!A2: Rent", "Costs!A2: two↵lines <b> & more").unwrap();
    assert!(d.text.contains("Costs!A2: two↵lines <b> & more\n"));
    assert!(part(&d.bytes, "xl/worksheets/sheet1.xml").contains("two\nlines &lt;b&gt; &amp; more</t>"));
}
