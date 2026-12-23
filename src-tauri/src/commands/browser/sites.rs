// ==============================================================
// The sites HashGentic may use in Chrome, and what it may do on each
//
// The list is the person's own: it starts empty, and a site is on it only
// because they added it in Settings. Each site carries three switches —
// read its pages, type into its boxes, press its buttons — and typing and
// pressing are still asked about every time (the renderer's card), so a
// switch says only that the question may be put at all.
//
// A site is written as a host, with a port when it needs one
// ("shop.example", "dev.example:5173"). It covers that host and the hosts
// under it: "shop.example" covers "www.shop.example". A site without a port
// covers the usual ports only, so a development server on another port of a
// listed host is not covered until it is listed with its port.
//
// Kept in ~/.hashcortx/browser/sites.json, read by the running app only.
// ==============================================================

use serde::{Deserialize, Serialize};

/// No more sites than this are kept.
pub const MAX_SITES: usize = 100;
/// A site is at most this long, port included.
const MAX_SITE_LEN: usize = 253 + 6;

/// What HashGentic may do on a page.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Need {
    Read,
    Type,
    Press,
}

impl Need {
    pub fn word(self) -> &'static str {
        match self {
            Need::Read => "read",
            Need::Type => "type",
            Need::Press => "press",
        }
    }
}

/// One site on the person's list.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Site {
    pub host: String,
    #[serde(default)]
    pub read: bool,
    #[serde(default)]
    pub r#type: bool,
    #[serde(default)]
    pub press: bool,
}

impl Site {
    fn allows(&self, need: Need) -> bool {
        match need {
            Need::Read => self.read,
            // Typing or pressing on a page means reading it first.
            Need::Type => self.read && self.r#type,
            Need::Press => self.read && self.press,
        }
    }
}

/// A site as the person typed it, made into the form the list keeps, or why not.
///
/// Takes "shop.example", "https://shop.example/orders" or "DEV.EXAMPLE:5173" and
/// gives "shop.example" and "dev.example:5173". Refuses anything that is not a
/// plain host: a wildcard, a user name, an address in brackets, a port that is
/// not a number.
pub fn normalise_site(input: &str) -> Result<String, String> {
    let mut s = input.trim().to_ascii_lowercase();
    if let Some(rest) = s.strip_prefix("https://").or_else(|| s.strip_prefix("http://")) {
        s = rest.to_string();
    }
    if let Some(end) = s.find(['/', '?', '#']) {
        s.truncate(end);
    }
    let s = s.trim_end_matches('.').to_string();
    if s.is_empty() {
        return Err("Write the site as its address, such as shop.example.".into());
    }
    if s.len() > MAX_SITE_LEN || s.contains(['@', '*', '[', ']', ' ']) {
        return Err(format!("\"{}\" is not a site address. Write it as shop.example or dev.example:5173.", input.trim()));
    }
    let (host, port) = split_port(&s)?;
    if !is_plain_host(host) {
        return Err(format!("\"{}\" is not a site address. Write it as shop.example or dev.example:5173.", input.trim()));
    }
    Ok(match port {
        Some(p) => format!("{host}:{p}"),
        None => host.to_string(),
    })
}

/// "host:port" into its two parts; the port only when it is a number from 1 to 65535.
fn split_port(s: &str) -> Result<(&str, Option<u16>), String> {
    match s.rsplit_once(':') {
        None => Ok((s, None)),
        Some((host, port)) => match port.parse::<u16>() {
            Ok(p) if p > 0 => Ok((host, Some(p))),
            _ => Err(format!("\"{s}\" has a port that is not a number from 1 to 65535.")),
        },
    }
}

/// Letters, digits, hyphens and dots, in labels no longer than 63 characters that neither start nor end with a hyphen.
fn is_plain_host(host: &str) -> bool {
    !host.is_empty()
        && host.len() <= 253
        && host.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
}

/// The host of a page address, with its port when it is not the usual one, or None.
///
/// Only http and https pages, and only addresses a browser shows plainly: no
/// user name before the host, no address in brackets. Chrome gives a host in
/// letters outside English already written in its ASCII form, which is the
/// form a site on the list is written in.
pub fn host_of(url: &str) -> Option<String> {
    let lower = url.trim().to_ascii_lowercase();
    let (rest, usual) = if let Some(r) = lower.strip_prefix("https://") {
        (r, 443)
    } else if let Some(r) = lower.strip_prefix("http://") {
        (r, 80)
    } else {
        return None;
    };
    let authority = &rest[..rest.find(['/', '?', '#']).unwrap_or(rest.len())];
    if authority.contains(['@', '[', ']', '\\']) {
        return None;
    }
    let (host, port) = split_port(authority).ok()?;
    let host = host.trim_end_matches('.');
    if !is_plain_host(host) {
        return None;
    }
    Some(match port {
        Some(p) if p != usual => format!("{host}:{p}"),
        _ => host.to_string(),
    })
}

/// The site on the list that covers `host` (as host_of gives it), if any: the
/// one that names it most closely, so a site's own switches count over those
/// of the site it is under.
pub fn site_for<'a>(host: &str, sites: &'a [Site]) -> Option<&'a Site> {
    let (h, port) = split_port(host).ok()?;
    let covers = |site: &&Site| {
        let Ok((sh, sport)) = split_port(&site.host) else { return false };
        sport == port && (h == sh || h.ends_with(&format!(".{sh}")))
    };
    sites.iter().filter(covers).max_by_key(|site| site.host.len())
}

/// Ok when the list lets HashGentic do `need` on the page at `url`; otherwise why not.
pub fn allowed(url: &str, need: Need, sites: &[Site]) -> Result<String, String> {
    let Some(host) = host_of(url) else {
        return Err("Only plain http and https web addresses can be used.".into());
    };
    match site_for(&host, sites) {
        None => Err(format!(
            "{host} is not on the list of sites HashGentic may use. The person can add it in Settings, HashGentic, under Browser."
        )),
        Some(site) if !site.allows(need) => Err(format!(
            "HashGentic may not {} on {host}: that switch is off for {} in Settings, HashGentic, under Browser.",
            need.word(),
            site.host
        )),
        Some(_) => Ok(host),
    }
}

/// The list as saved, checked again: a site that no longer reads as one is dropped, and so is a repeat.
pub fn clean_list(sites: Vec<Site>) -> Vec<Site> {
    let mut out: Vec<Site> = Vec::new();
    for site in sites {
        let Ok(host) = normalise_site(&site.host) else { continue };
        if out.iter().any(|s| s.host == host) || out.len() >= MAX_SITES {
            continue;
        }
        out.push(Site { host, ..site });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn site(host: &str, read: bool, t: bool, press: bool) -> Site {
        Site { host: host.into(), read, r#type: t, press }
    }

    #[test]
    fn a_site_is_written_as_a_plain_host() {
        assert_eq!(normalise_site("Shop.Example").unwrap(), "shop.example");
        assert_eq!(normalise_site("https://shop.example/orders?x=1").unwrap(), "shop.example");
        assert_eq!(normalise_site("DEV.EXAMPLE:5173").unwrap(), "dev.example:5173");
        assert_eq!(normalise_site("shop.example.").unwrap(), "shop.example");
        for bad in ["", "*.shop.example", "me@shop.example", "[::1]:80", "shop.example:0", "shop.example:99999", "sh op.example", "-shop.example", "shop..example", "shop_example"] {
            assert!(normalise_site(bad).is_err(), "{bad} should be refused");
        }
    }

    #[test]
    fn a_sites_own_switches_count_over_those_of_the_site_it_is_under() {
        let (wide, own) = (site("shop.example", true, true, true), site("admin.shop.example", true, false, false));
        for list in [vec![wide.clone(), own.clone()], vec![own, wide]] {
            assert!(allowed("https://admin.shop.example/", Need::Read, &list).is_ok());
            assert!(allowed("https://admin.shop.example/", Need::Press, &list).is_err());
            assert!(allowed("https://x.admin.shop.example/", Need::Type, &list).is_err());
            assert!(allowed("https://www.shop.example/", Need::Press, &list).is_ok());
        }
    }

    #[test]
    fn a_page_address_gives_its_host() {
        assert_eq!(host_of("https://www.shop.example/a").as_deref(), Some("www.shop.example"));
        assert_eq!(host_of("https://shop.example:443/").as_deref(), Some("shop.example"));
        assert_eq!(host_of("http://dev.example:5173/x").as_deref(), Some("dev.example:5173"));
        assert_eq!(host_of("HTTPS://SHOP.EXAMPLE").as_deref(), Some("shop.example"));
        for bad in ["file:///etc/hosts", "chrome://settings", "javascript:alert(1)", "https://user@shop.example/", "https://[::1]/", "ftp://shop.example/", "https://shop.example\\@other.example/"] {
            assert!(host_of(bad).is_none(), "{bad} should give no host");
        }
    }

    #[test]
    fn a_site_covers_its_own_host_and_the_ones_under_it_only() {
        let sites = vec![site("shop.example", true, false, false), site("dev.example:5173", true, true, true)];
        assert!(site_for("shop.example", &sites).is_some());
        assert!(site_for("www.shop.example", &sites).is_some());
        assert!(site_for("myshop.example", &sites).is_none());
        assert!(site_for("shop.example.other.example", &sites).is_none());
        assert!(site_for("shop.example:8080", &sites).is_none());
        assert!(site_for("dev.example:5173", &sites).is_some());
        assert!(site_for("dev.example:3000", &sites).is_none());
        assert!(site_for("dev.example", &sites).is_none());
    }

    #[test]
    fn each_switch_is_held_and_typing_needs_reading() {
        let sites = vec![site("shop.example", true, false, true), site("docs.example", false, true, true)];
        assert!(allowed("https://shop.example/", Need::Read, &sites).is_ok());
        assert!(allowed("https://shop.example/", Need::Type, &sites).is_err());
        assert!(allowed("https://shop.example/", Need::Press, &sites).is_ok());
        assert!(allowed("https://docs.example/", Need::Type, &sites).is_err());
        assert!(allowed("https://other.example/", Need::Read, &sites).is_err());
        assert!(allowed("file:///etc/hosts", Need::Read, &sites).is_err());
        assert!(allowed("https://shop.example/", Need::Read, &[]).is_err());
    }

    #[test]
    fn a_saved_list_is_checked_again() {
        let list = clean_list(vec![
            site("Shop.Example", true, false, false),
            site("shop.example", true, true, true),
            site("*.bad", true, true, true),
        ]);
        assert_eq!(list, vec![site("shop.example", true, false, false)]);
        let many = (0..MAX_SITES + 5).map(|i| site(&format!("s{i}.example"), true, false, false)).collect();
        assert_eq!(clean_list(many).len(), MAX_SITES);
    }
}
