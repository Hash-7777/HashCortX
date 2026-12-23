// ==============================================================
// HashGentic's steps in Chrome, one at a time
//
//   Coder run  -> browser_act (checked here) -> the slot
//   extension  -> "poll" (waits up to POLL_WAIT) -> the step
//   extension  -> "result" { id, result }        -> the run, cleaned here
//
// The slot holds at most one step. A step names an action this file knows,
// a tab HashGentic opened, an address on a site the person listed, or a
// control by the number the last reading gave it. Typing and pressing go
// only to a tab whose page is on a site with that switch on, and only when
// the run says the person agreed to this one (the card in the conversation);
// the extension checks the same again before it acts.
//
// Stop in Chrome ends the run whose step is in the slot; Stop in HashCortX
// ends it too. A stopped run gets no more steps, and the extension is told,
// so the frame and the card leave the page.
// ==============================================================

use serde_json::{json, Map, Value};
use std::collections::{HashMap, VecDeque};
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};

use super::sites::{self, Need, Site};

/// What a step may ask of a tab.
pub const ACTIONS: [&str; 9] = ["tabs", "open", "go", "read", "scroll", "type", "press", "close", "show"];
/// HashGentic keeps no more tabs open than this.
pub const MAX_TABS: usize = 4;
/// What may be typed into one box.
pub const MAX_TYPED: usize = 2_000;
/// A page's text as the run gets it.
pub const MAX_TEXT: usize = 12_000;
const MAX_TITLE: usize = 300;
const MAX_CONTROLS: usize = 80;
const MAX_LABEL: usize = 120;
/// The highest control number a reading gives.
const MAX_CONTROL: u64 = 2_000;

/// How long the extension's ask for a step waits before it asks again.
pub const POLL_WAIT: Duration = Duration::from_secs(20);
/// How long a run waits for the extension to carry out one step.
const ACT_WAIT: Duration = Duration::from_secs(60);
/// Chrome counts as linked while the extension asked for a step within this time.
const LINKED: Duration = Duration::from_secs(45);

struct Pending {
    id: u64,
    run: String,
    step: Value,
    delivered: bool,
}

#[derive(Default)]
struct State {
    next: u64,
    pending: Option<Pending>,
    result: Option<(u64, Value)>,
    last_poll: Option<Instant>,
    polling: usize,
    /// Runs that were stopped, newest last; a few are kept.
    stopped: VecDeque<String>,
    /// The run HashGentic last worked for, so Stop in Chrome knows which to end.
    current: Option<String>,
    /// Set when the work in Chrome is over, until the extension has heard it.
    ended: Option<String>,
    /// The host each tab was last on, from the extension's own answers.
    tabs: HashMap<u64, String>,
}

/// The one step slot between a Coder run and the extension.
#[derive(Default)]
pub struct Slot {
    state: Mutex<State>,
    changed: Condvar,
}

impl Slot {
    /// Whether the extension is linked now: asking for a step, or asked lately.
    pub fn linked(&self) -> bool {
        self.state
            .lock()
            .map(|s| s.polling > 0 || s.last_poll.is_some_and(|t| t.elapsed() < LINKED))
            .unwrap_or(false)
    }

    /// Runs a checked step for `run` and waits for the extension's answer.
    pub fn act(&self, run: &str, step: Value) -> Result<Value, String> {
        let mut s = self.state.lock().map_err(|_| "The browser link is busy.".to_string())?;
        if s.stopped.iter().any(|r| r == run) {
            return Err("Stop was pressed. Do not use the browser again in this run.".into());
        }
        if !(s.polling > 0 || s.last_poll.is_some_and(|t| t.elapsed() < LINKED)) {
            return Err("Chrome is not linked. The person opens Chrome with the HashCortX extension and connects it in Settings, HashGentic, under Browser.".into());
        }
        if s.pending.is_some() {
            return Err("Another browser step is still running. Wait for its answer.".into());
        }
        s.next += 1;
        let id = s.next;
        s.current = Some(run.to_string());
        s.ended = None;
        s.pending = Some(Pending { id, run: run.to_string(), step, delivered: false });
        self.changed.notify_all();
        let until = Instant::now() + ACT_WAIT;
        loop {
            if let Some((rid, _)) = &s.result {
                if *rid == id {
                    let (_, result) = s.result.take().unwrap_or((id, Value::Null));
                    if let (Some(tab), Some(url)) = (result["tab"].as_u64(), result["url"].as_str()) {
                        if let Some(host) = sites::host_of(url) {
                            s.tabs.insert(tab, host);
                        }
                    }
                    if result["closed"].as_bool() == Some(true) {
                        if let Some(tab) = result["tab"].as_u64() {
                            s.tabs.remove(&tab);
                        }
                    }
                    return Ok(result);
                }
            }
            if s.stopped.iter().any(|r| r == run) {
                if s.pending.as_ref().is_some_and(|p| p.id == id) {
                    s.pending = None;
                }
                return Err("Stop was pressed. Do not use the browser again in this run.".into());
            }
            let now = Instant::now();
            if now >= until {
                if s.pending.as_ref().is_some_and(|p| p.id == id) {
                    s.pending = None;
                }
                return Err("Chrome did not answer in time. The tab may still be loading; read it again before going on.".into());
            }
            s = self.changed.wait_timeout(s, until - now).map_err(|_| "The browser link is busy.".to_string())?.0;
        }
    }

    /// The host a tab was last seen on, from the extension's answers.
    pub fn tab_host(&self, tab: u64) -> Option<String> {
        self.state.lock().ok()?.tabs.get(&tab).cloned()
    }

    /// The extension's ask for work: a step, the end of the work, or nothing within `wait`.
    pub fn poll(&self, wait: Duration) -> Value {
        let Ok(mut s) = self.state.lock() else { return json!({ "ok": false, "error": "busy" }) };
        s.polling += 1;
        s.last_poll = Some(Instant::now());
        let until = Instant::now() + wait;
        let reply = loop {
            if let Some(reason) = s.ended.take() {
                break json!({ "ok": true, "end": reason });
            }
            if let Some(p) = s.pending.as_mut() {
                if !p.delivered {
                    p.delivered = true;
                    break json!({ "ok": true, "step": { "id": p.id, "run": p.run, "do": p.step } });
                }
            }
            let now = Instant::now();
            if now >= until {
                break json!({ "ok": true, "step": Value::Null });
            }
            match self.changed.wait_timeout(s, until - now) {
                Ok((guard, _)) => s = guard,
                Err(_) => return json!({ "ok": false, "error": "busy" }),
            }
        };
        s.polling -= 1;
        s.last_poll = Some(Instant::now());
        reply
    }

    /// The extension's answer to step `id`.
    pub fn answer(&self, id: u64, result: &Value) {
        if let Ok(mut s) = self.state.lock() {
            if s.pending.as_ref().is_some_and(|p| p.id == id) {
                s.pending = None;
                s.result = Some((id, clean_result(result)));
                self.changed.notify_all();
            }
        }
    }

    /// Stop pressed in HashCortX for `run`.
    pub fn stop(&self, run: &str) {
        if let Ok(mut s) = self.state.lock() {
            stop_run(&mut s, run.to_string());
            self.changed.notify_all();
        }
    }

    /// Stop pressed in Chrome: the run HashGentic is working for ends.
    pub fn stop_from_page(&self) {
        if let Ok(mut s) = self.state.lock() {
            let run = s.pending.as_ref().map(|p| p.run.clone()).or_else(|| s.current.clone());
            if let Some(run) = run {
                stop_run(&mut s, run);
            }
            self.changed.notify_all();
        }
    }

    /// The run finished: the extension takes its frame and card off the pages.
    pub fn end(&self, run: &str) {
        if let Ok(mut s) = self.state.lock() {
            if s.current.as_deref() == Some(run) && s.pending.is_none() {
                s.current = None;
                s.ended = Some("done".into());
                self.changed.notify_all();
            }
        }
    }
}

fn stop_run(s: &mut State, run: String) {
    if s.pending.as_ref().is_some_and(|p| p.run == run) {
        s.pending = None;
    }
    if !s.stopped.contains(&run) {
        s.stopped.push_back(run);
        while s.stopped.len() > 8 {
            s.stopped.pop_front();
        }
    }
    s.current = None;
    s.ended = Some("stopped".into());
}

/// A step from a Coder run, checked against the list; the step as the extension gets it, or why not.
///
/// `tab_host` gives the host the extension last reported for a tab, so typing
/// and pressing are held to the site the tab is actually on.
pub fn check_step(step: &Value, sites: &[Site], tab_host: impl Fn(u64) -> Option<String>) -> Result<Value, String> {
    let action = step["action"].as_str().unwrap_or("");
    if !ACTIONS.contains(&action) {
        return Err(format!("browser was not run: action must be one of {}.", ACTIONS.join(", ")));
    }
    let mut out = Map::new();
    out.insert("action".into(), json!(action));
    let tab = |out: &mut Map<String, Value>| -> Result<u64, String> {
        let t = step["tab"].as_u64().ok_or_else(|| format!("browser was not run: {action} needs tab, the number the last answer gave the tab."))?;
        out.insert("tab".into(), json!(t));
        Ok(t)
    };
    let url = |out: &mut Map<String, Value>| -> Result<(), String> {
        let u = step["url"].as_str().unwrap_or("").trim();
        if u.is_empty() || u.len() > 4_000 {
            return Err(format!("browser was not run: {action} needs url, the page's whole address."));
        }
        sites::allowed(u, Need::Read, sites)?;
        out.insert("url".into(), json!(u));
        Ok(())
    };
    let control = |out: &mut Map<String, Value>| -> Result<(), String> {
        match step["control"].as_u64() {
            Some(n) if (1..=MAX_CONTROL).contains(&n) => {
                out.insert("control".into(), json!(n));
                Ok(())
            }
            _ => Err(format!("browser was not run: {action} needs control, the number the last reading of the page gave it.")),
        }
    };
    // A tab's page must still be on a site that allows `need`.
    let on_site = |t: u64, need: Need| -> Result<(), String> {
        let host = tab_host(t).ok_or("browser was not run: read the tab first, so its page is known.")?;
        sites::allowed(&format!("https://{host}/"), need, sites)
            .or_else(|_| sites::allowed(&format!("http://{host}/"), need, sites))
            .map(|_| ())
    };
    match action {
        "tabs" => {}
        "open" => url(&mut out)?,
        "go" => {
            tab(&mut out)?;
            url(&mut out)?;
        }
        "read" | "close" | "show" => {
            tab(&mut out)?;
        }
        "scroll" => {
            tab(&mut out)?;
            let way = step["way"].as_str().unwrap_or("down");
            if way != "down" && way != "up" {
                return Err("browser was not run: way is down or up.".into());
            }
            out.insert("way".into(), json!(way));
        }
        "type" | "press" => {
            let need = if action == "type" { Need::Type } else { Need::Press };
            let t = tab(&mut out)?;
            control(&mut out)?;
            on_site(t, need)?;
            if action == "type" {
                let text = step["text"].as_str().ok_or("browser was not run: type needs text, what to type into the box.")?;
                if text.chars().count() > MAX_TYPED {
                    return Err(format!("browser was not run: at most {MAX_TYPED} characters are typed into one box."));
                }
                if text.chars().any(|c| c.is_control() && c != '\n' && c != '\t') {
                    return Err("browser was not run: text holds characters a person cannot type.".into());
                }
                out.insert("text".into(), json!(text));
            }
            // The run asked the person about this step and they agreed.
            if step["approved"].as_bool() != Some(true) {
                return Err(format!("browser was not run: {action} is asked about first, each time."));
            }
        }
        _ => unreachable!(),
    }
    Ok(Value::Object(out))
}

/// Characters a page's text keeps: no control characters but new lines and tabs.
fn plain(text: &str, max: usize) -> String {
    let mut out: String = text.chars().filter(|c| !c.is_control() || *c == '\n' || *c == '\t').take(max).collect();
    if text.chars().count() > max {
        out.push_str("\n[The page goes on. Scroll down and read again for more.]");
    }
    out
}

/// The extension's answer, held to the shape and the sizes the run expects.
pub fn clean_result(r: &Value) -> Value {
    let mut out = Map::new();
    out.insert("ok".into(), json!(r["ok"].as_bool().unwrap_or(false)));
    if let Some(e) = r["error"].as_str() {
        out.insert("error".into(), json!(plain(e, 400)));
    }
    if let Some(t) = r["tab"].as_u64() {
        out.insert("tab".into(), json!(t));
    }
    if let Some(u) = r["url"].as_str() {
        out.insert("url".into(), json!(plain(u, 2_000)));
    }
    if let Some(t) = r["title"].as_str() {
        out.insert("title".into(), json!(plain(t, MAX_TITLE)));
    }
    if let Some(t) = r["text"].as_str() {
        out.insert("text".into(), json!(plain(t, MAX_TEXT)));
    }
    // Why the work stopped on this page: a sign-in or a check that a person is there.
    if let Some(s) = r["stopped"].as_str() {
        if ["sign-in", "check", "person"].contains(&s) {
            out.insert("stopped".into(), json!(s));
        }
    }
    if r["closed"].as_bool() == Some(true) {
        out.insert("closed".into(), json!(true));
    }
    if let Some(list) = r["controls"].as_array() {
        let controls: Vec<Value> = list
            .iter()
            .take(MAX_CONTROLS)
            .filter_map(|c| {
                let n = c["n"].as_u64().filter(|n| (1..=MAX_CONTROL).contains(n))?;
                let kind = c["kind"].as_str().filter(|k| ["box", "button", "link", "choice", "check"].contains(k))?;
                Some(json!({ "n": n, "kind": kind, "label": plain(c["label"].as_str().unwrap_or(""), MAX_LABEL) }))
            })
            .collect();
        out.insert("controls".into(), Value::Array(controls));
    }
    if let Some(list) = r["tabs"].as_array() {
        let tabs: Vec<Value> = list
            .iter()
            .take(MAX_TABS)
            .filter_map(|t| {
                Some(json!({ "tab": t["tab"].as_u64()?, "url": plain(t["url"].as_str().unwrap_or(""), 2_000), "title": plain(t["title"].as_str().unwrap_or(""), MAX_TITLE) }))
            })
            .collect();
        out.insert("tabs".into(), Value::Array(tabs));
    }
    Value::Object(out)
}

/// What a page held is passed on only when the page is on a site whose pages
/// may be read: a listed site can send a tab on to one that is not.
pub fn only_listed(mut result: Value, sites: &[Site]) -> Value {
    let listed = result["url"].as_str().is_some_and(|u| sites::allowed(u, Need::Read, sites).is_ok());
    if let Some(o) = result.as_object_mut().filter(|_| !listed) {
        if ["text", "controls", "title"].iter().filter(|k| o.remove(**k).is_some()).count() > 0 {
            o.insert("ok".into(), json!(false));
            o.insert("error".into(), json!("The page is on a site that is not on the list, so what it holds was left out."));
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    fn list() -> Vec<Site> {
        vec![
            Site { host: "shop.example".into(), read: true, r#type: true, press: false },
            Site { host: "docs.example".into(), read: true, r#type: false, press: false },
        ]
    }

    fn on(host: &'static str) -> impl Fn(u64) -> Option<String> {
        move |_| Some(host.to_string())
    }

    #[test]
    fn only_known_actions_on_listed_sites() {
        assert!(check_step(&json!({ "action": "run_script" }), &list(), on("shop.example")).is_err());
        assert!(check_step(&json!({ "action": "tabs" }), &list(), on("shop.example")).is_ok());
        assert!(check_step(&json!({ "action": "open", "url": "https://shop.example/a" }), &list(), on("shop.example")).is_ok());
        assert!(check_step(&json!({ "action": "open", "url": "https://other.example/" }), &list(), on("shop.example")).is_err());
        assert!(check_step(&json!({ "action": "open", "url": "file:///etc/passwd" }), &list(), on("shop.example")).is_err());
        assert!(check_step(&json!({ "action": "go", "url": "https://shop.example/" }), &list(), on("shop.example")).is_err());
        assert!(check_step(&json!({ "action": "scroll", "tab": 3, "way": "left" }), &list(), on("shop.example")).is_err());
        assert!(check_step(&json!({ "action": "show", "tab": 3 }), &list(), on("shop.example")).is_ok());
        assert!(check_step(&json!({ "action": "show" }), &list(), on("shop.example")).is_err());
    }

    #[test]
    fn typing_and_pressing_need_the_switch_the_tab_and_a_yes() {
        let typed = json!({ "action": "type", "tab": 1, "control": 4, "text": "May orders", "approved": true });
        let step = check_step(&typed, &list(), on("shop.example")).unwrap();
        assert_eq!(step["text"], "May orders");
        assert!(step.get("approved").is_none(), "the yes is the app's, not the page's");
        let unasked = json!({ "action": "type", "tab": 1, "control": 4, "text": "May orders" });
        assert!(check_step(&unasked, &list(), on("shop.example")).is_err());
        assert!(check_step(&typed, &list(), on("docs.example")).is_err(), "typing switch off there");
        assert!(check_step(&typed, &list(), |_| None).is_err(), "a tab never read");
        let pressed = json!({ "action": "press", "tab": 1, "control": 2, "approved": true });
        assert!(check_step(&pressed, &list(), on("shop.example")).is_err(), "pressing switch off");
        let long = json!({ "action": "type", "tab": 1, "control": 4, "text": "x".repeat(MAX_TYPED + 1), "approved": true });
        assert!(check_step(&long, &list(), on("shop.example")).is_err());
        let odd = json!({ "action": "type", "tab": 1, "control": 4, "text": "a\u{0007}b", "approved": true });
        assert!(check_step(&odd, &list(), on("shop.example")).is_err());
        let no_control = json!({ "action": "type", "tab": 1, "control": 0, "text": "a", "approved": true });
        assert!(check_step(&no_control, &list(), on("shop.example")).is_err());
    }

    #[test]
    fn an_answer_is_held_to_its_shape_and_sizes() {
        let r = clean_result(&json!({
            "ok": true, "tab": 2, "url": "https://shop.example/", "title": "T", "text": "a".repeat(MAX_TEXT + 50),
            "stopped": "anything", "extra": "dropped",
            "controls": [{ "n": 1, "kind": "box", "label": "Search" }, { "n": 2, "kind": "script", "label": "x" }, { "n": 0, "kind": "box" }],
        }));
        assert_eq!(r["ok"], true);
        assert!(r.get("extra").is_none());
        assert!(r.get("stopped").is_none());
        assert!(r["text"].as_str().unwrap().contains("Scroll down"));
        assert_eq!(r["controls"].as_array().unwrap().len(), 1);
        assert_eq!(clean_result(&json!({ "stopped": "sign-in" }))["stopped"], "sign-in");
    }

    #[test]
    fn a_page_on_a_site_not_listed_is_not_passed_on() {
        let page = |url: &str| json!({ "ok": true, "tab": 1, "url": url, "title": "T", "text": "words", "controls": [] });
        assert_eq!(only_listed(page("https://shop.example/a"), &list()), page("https://shop.example/a"));
        for url in ["https://other.example/", "http://shop.example.other.example/", "about:blank", ""] {
            let r = only_listed(page(url), &list());
            assert!(r["ok"] == false && r["error"].is_string() && ["text", "title", "controls"].iter().all(|k| r.get(*k).is_none()), "{url}: {r}");
        }
        let plain = json!({ "ok": true, "tabs": [] });
        assert_eq!(only_listed(plain.clone(), &list()), plain);
    }

    #[test]
    fn a_step_goes_out_once_and_its_answer_comes_back() {
        let slot = Arc::new(Slot::default());
        // Not linked until the extension has asked.
        assert!(slot.act("r1", json!({ "action": "tabs" })).is_err());
        let ext = slot.clone();
        // The run acts only once the extension's first ask has come back empty:
        // a signal, not a pause, so a slow machine cannot reorder the two.
        let (asked, first_done) = std::sync::mpsc::channel();
        let worker = std::thread::spawn(move || {
            let first = ext.poll(Duration::from_millis(1));
            assert!(first["step"].is_null());
            asked.send(()).unwrap();
            let got = ext.poll(Duration::from_secs(10));
            let id = got["step"]["id"].as_u64().unwrap();
            assert_eq!(got["step"]["run"], "r1");
            ext.answer(id, &json!({ "ok": true, "tab": 7, "url": "https://shop.example/x" }));
        });
        first_done.recv().unwrap();
        let r = slot.act("r1", json!({ "action": "tabs" })).unwrap();
        assert_eq!(r["ok"], true);
        assert_eq!(slot.tab_host(7).as_deref(), Some("shop.example"));
        worker.join().unwrap();
    }

    #[test]
    fn stop_ends_the_run_in_both_places() {
        let slot = Arc::new(Slot::default());
        slot.poll(Duration::from_millis(1));
        let ext = slot.clone();
        let worker = std::thread::spawn(move || {
            let got = ext.poll(Duration::from_secs(5));
            assert!(got["step"]["id"].is_u64());
            ext.stop_from_page();
            ext.poll(Duration::from_secs(1))
        });
        let r = slot.act("r2", json!({ "action": "tabs" }));
        assert!(r.unwrap_err().contains("Stop"));
        assert_eq!(worker.join().unwrap()["end"], "stopped");
        assert!(slot.act("r2", json!({ "action": "tabs" })).unwrap_err().contains("Stop"));
        slot.stop("r3");
        assert!(slot.act("r3", json!({ "action": "tabs" })).is_err());
    }
}
