use super::super::pack::made;
use super::super::pack::Pack;
use super::*;

/// A sheet of these cells, each a name and what it holds, with every formula worked out from nothing.
fn worked(cells: &[(&str, &str)]) -> HashMap<String, Option<Val>> {
    let mut rows: std::collections::BTreeMap<u32, std::collections::BTreeMap<u32, String>> = Default::default();
    for (name, v) in cells {
        let (r, c) = formula::cell(name).unwrap();
        let xml = match v.strip_prefix('=') {
            Some(f) => format!("<c r=\"{name}\"><f>{}</f></c>", super::super::xml::escape(f)),
            None => match v.parse::<f64>() {
                Ok(n) => format!("<c r=\"{name}\"><v>{n}</v></c>"),
                Err(_) if *v == "TRUE" => format!("<c r=\"{name}\" t=\"b\"><v>1</v></c>"),
                Err(_) => format!("<c r=\"{name}\" t=\"str\"><v>{v}</v></c>"),
            },
        };
        rows.entry(r).or_default().insert(c, xml);
    }
    let data: String = rows.iter().map(|(r, cs)| format!("<row r=\"{r}\">{}</row>", cs.values().map(String::as_str).collect::<String>())).collect();
    let file = made(&[
        ("_rels/.rels", "<Relationships><Relationship Id=\"rId1\" Type=\"x/officeDocument\" Target=\"xl/workbook.xml\"/></Relationships>"),
        ("xl/workbook.xml", "<workbook xmlns:r=\"r\"><sheets><sheet name=\"S\" sheetId=\"1\" r:id=\"rId1\"/></sheets></workbook>"),
        ("xl/_rels/workbook.xml.rels", "<Relationships><Relationship Id=\"rId1\" Type=\"x/worksheet\" Target=\"s.xml\"/></Relationships>"),
        ("xl/s.xml", &format!("<worksheet><sheetData>{data}</sheetData></worksheet>")),
    ]);
    let b = Book::load(Pack::open(file).unwrap()).unwrap();
    results(&b, &[]).into_iter().map(|((_, r, c), v)| (formula::named(r, c), v)).collect()
}

fn one(f: &str) -> Option<Val> {
    let cells = [("A1", "10"), ("A2", "2.5"), ("A3", "Rent"), ("A5", "TRUE"), ("B1", "Rent"), ("B2", "food"), ("B3", "Power"), ("C1", "100"), ("C2", "200"), ("C3", "300"), ("Z1", f)];
    worked(&cells).remove("Z1").unwrap()
}

#[test]
fn plain_sums_and_the_most_used_functions_are_worked_out() {
    for (f, want) in [
        ("=A1+A2*2", 15.0), ("=-A1^2", 100.0), ("=(A1-A2)/3", 2.5), ("=10%*A1", 1.0), ("=SUM(A1:A9)", 12.5), ("=AVERAGE(A1:A9)", 6.25), ("=COUNT(A1:A9)", 2.0), ("=COUNTA(A1:A9)", 4.0),
        ("=MIN(A1:A2)", 2.5), ("=MAX(C1:C3,A1)", 300.0), ("=ROUND(2.675,2)", 2.68), ("=ROUND(-1250,-2)", -1300.0), ("=ROUNDDOWN(-2.99,1)", -2.9), ("=ROUNDUP(2.01,1)", 2.1),
        ("=MOD(-7,3)", 2.0), ("=INT(-2.5)", -3.0), ("=SUMIF(B1:B3,\"RENT\",C1:C3)", 100.0), ("=SUMIF(C1:C3,\">=200\")", 500.0), ("=COUNTIF(C1:C3,\"<300\")", 2.0),
        ("=SUMIFS(C1:C3,B1:B3,\"food\",C1:C3,\">0\")", 200.0), ("=VLOOKUP(\"power\",B1:C3,2,FALSE)", 300.0), ("=INDEX(C1:C3,MATCH(\"food\",B1:B3,0))", 200.0),
        ("=SUMPRODUCT(C1:C3,C1:C3)", 140_000.0), ("=IF(A1>5,,1)", 0.0), ("=0.1+0.2-0.3", 0.0), ("=A9", 0.0), ("=INDEX(A1:A9,9)", 0.0),
    ] {
        match one(f) {
            Some(Val::Num(v)) => assert!((v - want).abs() < 1e-9, "{f}: {v}"),
            v => panic!("{f}: {v:?}"),
        }
    }
    for (f, want) in [("=A3&\" \"&A1", "Rent 10"), ("=IF(A1=10,\"yes\",\"no\")", "yes"), ("=A5&INDEX(A1:A9,9)", "TRUE"), ("=IFERROR(1/0,\"none\")", "none")] {
        assert_eq!(one(f), Some(Val::Text(want.into())), "{f}");
    }
    for (f, want) in [("=1/0", "#DIV/0!"), ("=SUM(1,1/0)", "#DIV/0!"), ("=VLOOKUP(\"x\",B1:C3,2,FALSE)", "#N/A"), ("=INDEX(C1:C3,4)", "#REF!"), ("=0^0", "#NUM!"), ("=SQRT(-1)", "#NUM!")] {
        assert_eq!(one(f), Some(Val::Error(want.into())), "{f}");
    }
    assert_eq!(one("=AND(A1>5,A5)"), Some(Val::Bool(true)));
    assert_eq!(one("=0.1+0.2=0.3"), Some(Val::Bool(true)));
}

#[test]
fn what_leaves_a_doubt_is_left_to_excel() {
    for f in [
        "=A3+1", "=TODAY()", "=MEDIAN(C1:C3)", "=VLOOKUP(\"po*\",B1:C3,2,FALSE)", "=VLOOKUP(150,C1:C3,1)", "=COUNTIF(B1:B3,\"<>Rent\")", "=\"a\"<\"b\"", "=SUM(INDIRECT(\"A1\"))", "=SUM(C1:INDEX(C1:C3,2))",
        "=C1:C3*2", "=(1/3)&\"\"", "=Unknown", "=SUM(Z1)",
    ] {
        assert_eq!(one(f), None, "{f}");
    }
}

#[test]
fn a_long_run_of_formulas_is_followed_either_way_and_a_circle_is_left() {
    let names: Vec<(String, String)> = (2..=3000).map(|r| (format!("A{r}"), format!("=A{}+1", r - 1))).collect();
    let mut down: Vec<(&str, &str)> = names.iter().map(|(a, b)| (a.as_str(), b.as_str())).collect();
    down.push(("A1", "1"));
    assert_eq!(worked(&down)["A3000"], Some(Val::Num(3000.0)));
    let names: Vec<(String, String)> = (1..=2999).map(|r| (format!("A{r}"), format!("=A{}+1", r + 1))).collect();
    let mut up: Vec<(&str, &str)> = names.iter().map(|(a, b)| (a.as_str(), b.as_str())).collect();
    up.push(("A3000", "1"));
    assert_eq!(worked(&up)["A1"], Some(Val::Num(3000.0)));
    let round = worked(&[("A1", "=B1"), ("B1", "=A1+1"), ("C1", "=1+1")]);
    assert_eq!((round["A1"].clone(), round["B1"].clone(), round["C1"].clone()), (None, None, Some(Val::Num(2.0))));
}
