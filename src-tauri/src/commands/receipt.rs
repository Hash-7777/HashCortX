// ==============================================================
// Printing a receipt from the ERP's till
//
// A receipt is a page sized for an 80 mm roll that asks to be printed as it
// opens (src/js/systems/receipt.js). The desktop app writes it to one fixed
// file and opens that in the system's browser, whose print dialog knows the
// person's printers, receipt printers included:
//
//   ~/.hashcortx/receipts/receipt.html
//
// JS calls:
//   invoke("receipt_open", { html })
//
// The caller names no path: the file is always the one above, replaced each
// time, written atomically, and refused when empty or larger than a receipt
// could be. The folder is under the app's own private folder.
// ==============================================================

use std::fs;
use std::path::{Path, PathBuf};

/// A receipt is a few kilobytes; this only stops a runaway caller.
const MAX_RECEIPT_BYTES: usize = 2 * 1024 * 1024;

fn receipt_path_in(home: &Path) -> PathBuf {
    home.join(".hashcortx")
        .join("receipts")
        .join("receipt.html")
}

fn receipt_path() -> PathBuf {
    receipt_path_in(&dirs::home_dir().unwrap_or_else(|| PathBuf::from(".")))
}

fn write_receipt(path: &Path, html: &str) -> Result<(), String> {
    if html.trim().is_empty() {
        return Err("there is no receipt to print".into());
    }
    if html.len() > MAX_RECEIPT_BYTES {
        return Err("the receipt is too large to print".into());
    }
    let dir = path.parent().ok_or("the receipt has no folder")?;
    crate::security::private_dir::create(dir)
        .map_err(|e| format!("the receipt folder could not be made: {e}"))?;
    let tmp = path.with_extension("html.tmp");
    fs::write(&tmp, html).map_err(|e| format!("the receipt could not be written: {e}"))?;
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("the receipt could not be put in place: {e}")
    })
}

/// Write the receipt and open it in the system's browser, which prints it.
#[tauri::command]
pub fn receipt_open(html: String) -> Result<(), String> {
    let path = receipt_path();
    write_receipt(&path, &html)?;
    tauri_plugin_opener::open_path(&path, None::<&str>)
        .map_err(|e| format!("the receipt was saved but could not be opened: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("hc-receipt-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn the_receipt_goes_to_one_fixed_file_under_hashcortx() {
        assert_eq!(
            receipt_path_in(Path::new("/home/sam")),
            Path::new("/home/sam/.hashcortx/receipts/receipt.html")
        );
    }

    #[test]
    fn each_receipt_replaces_the_last_and_leaves_one_file() {
        let path = scratch("replace").join("receipts").join("receipt.html");
        write_receipt(&path, "<p>one</p>").unwrap();
        write_receipt(&path, "<p>two</p>").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "<p>two</p>");
        assert_eq!(fs::read_dir(path.parent().unwrap()).unwrap().count(), 1);
    }

    #[test]
    fn an_empty_or_oversized_receipt_is_refused_and_the_last_one_stays() {
        let path = scratch("refuse").join("receipts").join("receipt.html");
        write_receipt(&path, "<p>kept</p>").unwrap();
        assert!(write_receipt(&path, "   ").is_err());
        assert!(write_receipt(&path, &"x".repeat(MAX_RECEIPT_BYTES + 1)).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "<p>kept</p>");
    }
}
