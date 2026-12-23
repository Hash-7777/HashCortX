// ==============================================================
// The person's own skills: writing one, adding a folder, taking one away
//
// commands/skills.rs reads skills and nothing else; this is the part that
// writes, kept apart from it. It is reached only from Settings → Skills, by a
// click: no agent has a tool for it, since a guide left here is followed in
// every later conversation.
//
//   · Everything is written in .agents/skills in the home folder, in the open
//     format, so other agents that read it use the same skills. A name is
//     lowercase letters, digits and single hyphens, so it cannot be a path.
//   · What is only this app's is kept under `metadata`, as the format asks: a
//     title as the person wrote it, the words that call the skill, and the
//     parts of the app it is for. Every other line at the top of a file that
//     was there before is kept as it was.
//   · A folder is added through the system's own picker, opened here, so no
//     path comes from the page. It is copied within limits: no links, no
//     hidden files, nothing from a protected place.
//   · Taking one away moves it to the app's folder instead of deleting it. A
//     skill that is a link to somewhere else has the link moved, not the work.
//
// JS calls: invoke("skill_read", { name }) -> SkillText,
//           invoke("skill_write", { skill, was }) -> name,
//           invoke("skill_add_folder") -> name or null when nothing was picked,
//           invoke("skill_remove", { name }) -> where it was moved,
//           invoke("skills_reveal") opens the folder.
// Called only by js/skill-files.js.
// ==============================================================

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri_plugin_dialog::DialogExt;

use super::off_main;
use super::skills::{head, GUIDE, PERSONAL};
use crate::security::denylist::is_path_denied;

/// Characters of a guide, a description and the short fields.
const GUIDE_MOST: usize = 60_000;
const ABOUT_MOST: usize = 1024;
const SHORT_MOST: usize = 400;
/// What a folder that is added may hold.
const FILES_MOST: usize = 300;
const BYTES_MOST: u64 = 30 * 1024 * 1024;
const DEPTH_MOST: usize = 6;

/// A skill as the person edits it.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct SkillText {
    name: String,
    title: String,
    about: String,
    words: String,
    modes: String,
    guide: String,
    /// How many files lie beside the guide.
    beside: usize,
}

fn plain_name(name: &str) -> Result<&str, String> {
    let fits = !name.is_empty()
        && name.len() <= 64
        && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && !name.starts_with('-')
        && !name.ends_with('-')
        && !name.contains("--");
    if fits { Ok(name) } else { Err("a skill's name is lowercase letters, digits and single hyphens".into()) }
}

fn one_line(text: &str, most: usize) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(most).collect()
}

/// The folder of the person's own skill of this name, and the guide in it.
fn own(base: &Path, name: &str) -> Result<PathBuf, String> {
    for entry in fs::read_dir(base).into_iter().flatten().flatten() {
        let folder = entry.path();
        let Ok(text) = fs::read_to_string(folder.join(GUIDE)) else { continue };
        if head(&text.replace("\r\n", "\n")).is_some_and(|h| h.name.eq_ignore_ascii_case(name)) {
            return Ok(folder);
        }
    }
    Err(format!("there is no skill of yours called {name}"))
}

/// The lines between the two `---`, and what follows them.
fn parts(text: &str) -> (&str, &str) {
    let Some(rest) = text.trim_start_matches('\u{feff}').strip_prefix("---\n") else { return ("", text) };
    let Some(end) = rest.find("\n---") else { return ("", text) };
    let after = &rest[end + 4..];
    (&rest[..end], after.find('\n').map_or("", |i| &after[i + 1..]))
}

/// The lines at the top that are not this app's to write, as they were: the
/// other fields, and what others keep under `metadata`.
fn kept(top: &str) -> (Vec<&str>, Vec<&str>) {
    let (mut fields, mut meta, mut field) = (Vec::new(), Vec::new(), "");
    for line in top.lines() {
        if !line.starts_with([' ', '\t']) {
            field = line.split(':').next().unwrap_or("").trim();
        }
        match field {
            "name" | "description" => {}
            "metadata" if line.starts_with([' ', '\t']) => {
                if !line.trim_start().starts_with("hashcortx-") {
                    meta.push(line);
                }
            }
            "metadata" => {}
            _ => fields.push(line),
        }
    }
    (fields, meta)
}

fn written(skill: &SkillText, before: &str) -> String {
    let (fields, meta) = kept(parts(before).0);
    let mut top = vec![format!("name: {}", skill.name), "description: >-".into(), format!("  {}", one_line(&skill.about, ABOUT_MOST))];
    top.extend(fields.iter().map(|l| (*l).to_string()));
    let ours: Vec<String> = [("title", &skill.title), ("words", &skill.words), ("modes", &skill.modes)]
        .iter()
        .map(|(key, value)| (key, one_line(value, SHORT_MOST)))
        .filter(|(_, value)| !value.is_empty())
        .map(|(key, value)| format!("  hashcortx-{key}: {}", serde_json::Value::String(value)))
        .collect();
    if !ours.is_empty() || !meta.is_empty() {
        top.push("metadata:".into());
        top.extend(meta.iter().map(|l| (*l).to_string()));
        top.extend(ours);
    }
    format!("---\n{}\n---\n\n{}\n", top.join("\n"), skill.guide.replace("\r\n", "\n").trim())
}

fn read(base: &Path, name: &str) -> Result<SkillText, String> {
    let folder = own(base, name)?;
    let text = fs::read_to_string(folder.join(GUIDE)).map_err(|e| e.to_string())?.replace("\r\n", "\n");
    if text.len() > GUIDE_MOST {
        return Err("this guide is too long to change here; open its folder and change it in an editor".into());
    }
    let h = head(&text).ok_or("the guide's first lines could not be read")?;
    let beside = files_of(&folder).map(|f| f.len().saturating_sub(1)).unwrap_or(0);
    Ok(SkillText { name: h.name, title: h.title, about: h.about, words: h.words, modes: h.modes, guide: parts(&text).1.trim().into(), beside })
}

/// Write a new skill, or the one called `was`, under the name it has now.
fn write(base: &Path, mut skill: SkillText, was: Option<&str>) -> Result<String, String> {
    plain_name(&skill.name)?;
    skill.about = one_line(&skill.about, ABOUT_MOST);
    if skill.about.is_empty() || skill.guide.trim().is_empty() {
        return Err("a skill needs when to use it, and its steps".into());
    }
    if skill.guide.len() > GUIDE_MOST {
        return Err("the steps are too long for one skill".into());
    }
    let taken = own(base, &skill.name).ok();
    let mut folder = match was {
        Some(was) => own(base, was)?,
        None => base.join(&skill.name),
    };
    if taken.as_ref().is_some_and(|t| *t != folder) || (was.is_none() && (taken.is_some() || folder.exists())) {
        return Err(format!("you already have a skill called {}", skill.name));
    }
    let before = fs::read_to_string(folder.join(GUIDE)).unwrap_or_default().replace("\r\n", "\n");
    // The format wants the folder named as the skill is. One that is a link stays where it leads.
    if let Some(was) = was.filter(|w| *w != skill.name) {
        let (named, to) = (folder.file_name().is_some_and(|n| n.eq_ignore_ascii_case(was)), base.join(&skill.name));
        if named && !folder.is_symlink() && !to.exists() {
            fs::rename(&folder, &to).map_err(|e| format!("the skill could not be renamed: {e}"))?;
            folder = to;
        }
    }
    fs::create_dir_all(&folder).map_err(|e| format!("the skill's folder could not be made: {e}"))?;
    let (path, next) = (folder.join(GUIDE), folder.join(".SKILL.md.new"));
    fs::write(&next, written(&skill, &before)).and_then(|()| fs::rename(&next, &path)).map_err(|e| {
        let _ = fs::remove_file(&next);
        format!("the skill could not be saved: {e}")
    })?;
    Ok(skill.name)
}

/// The files of a folder that are copied with a skill: no links, nothing hidden.
fn files_of(folder: &Path) -> Result<Vec<PathBuf>, String> {
    let (mut out, mut waiting, mut bytes) = (Vec::new(), vec![(folder.to_path_buf(), 0)], 0);
    while let Some((dir, depth)) = waiting.pop() {
        for entry in fs::read_dir(&dir).map_err(|e| e.to_string())?.flatten() {
            let (name, kind) = (entry.file_name().to_string_lossy().to_string(), entry.file_type().map_err(|e| e.to_string())?);
            if name.starts_with('.') || matches!(name.as_str(), "node_modules" | "__pycache__") || kind.is_symlink() {
                continue;
            }
            if kind.is_dir() {
                if depth < DEPTH_MOST {
                    waiting.push((entry.path(), depth + 1));
                }
                continue;
            }
            bytes += entry.metadata().map(|m| m.len()).unwrap_or(0);
            out.push(entry.path());
            if out.len() > FILES_MOST || bytes > BYTES_MOST {
                return Err(format!("that folder is too large for a skill: at most {FILES_MOST} files and {} MB", BYTES_MOST / 1024 / 1024));
            }
        }
    }
    Ok(out)
}

/// Copy a skill's folder in. The picked folder may be the skill, or hold only it.
fn add(base: &Path, picked: &Path) -> Result<String, String> {
    let from = picked.canonicalize().map_err(|e| e.to_string())?;
    if is_path_denied(&from.to_string_lossy()) {
        return Err("that is a protected place".into());
    }
    let text = fs::read_to_string(from.join(GUIDE)).map_err(|_| "that folder has no SKILL.md: pick the folder the skill's guide is in")?.replace("\r\n", "\n");
    let h = head(&text).ok_or("its SKILL.md does not begin with a name and a description, between two lines of ---")?;
    let name = plain_name(&h.name.to_lowercase().replace(['_', '.'], "-")).map(str::to_string)?;
    let to = base.join(&name);
    if to.exists() || own(base, &h.name).is_ok() {
        return Err(format!("you already have a skill called {name}"));
    }
    let files = files_of(&from)?;
    let next = base.join(format!(".{name}.new"));
    let _ = fs::remove_dir_all(&next);
    let copied = files.iter().try_for_each(|file| {
        let place = next.join(file.strip_prefix(&from).map_err(std::io::Error::other)?);
        fs::create_dir_all(place.parent().unwrap_or(&next))?;
        fs::copy(file, place).map(|_| ())
    });
    copied.and_then(|()| fs::rename(&next, &to)).map_err(|e| {
        let _ = fs::remove_dir_all(&next);
        format!("the skill could not be copied: {e}")
    })?;
    Ok(h.name)
}

/// Move a skill out of the way, never over one moved before.
fn remove(base: &Path, aside: &Path, name: &str) -> Result<PathBuf, String> {
    let folder = own(base, name)?;
    crate::security::private_dir::create(aside).map_err(|e| format!("the folder for removed skills could not be made: {e}"))?;
    let to = (1..1000).map(|n| aside.join(if n == 1 { name.to_string() } else { format!("{name}-{n}") })).find(|p| !p.exists() && !p.is_symlink());
    let to = to.ok_or("the folder for removed skills is full")?;
    fs::rename(&folder, &to).map_err(|e| format!("the skill could not be moved: {e}"))?;
    Ok(to)
}

fn base() -> Result<PathBuf, String> {
    let base = dirs::home_dir().ok_or("the home folder could not be found")?.join(PERSONAL);
    fs::create_dir_all(&base).map_err(|e| format!("the skills folder could not be made: {e}"))?;
    Ok(base)
}

#[tauri::command]
pub async fn skill_read(name: String) -> Result<SkillText, String> {
    off_main(move || read(&base()?, &name)).await
}

#[tauri::command]
pub async fn skill_write(skill: SkillText, was: Option<String>) -> Result<String, String> {
    off_main(move || write(&base()?, skill, was.as_deref())).await
}

#[tauri::command]
pub async fn skill_add_folder(app: tauri::AppHandle) -> Result<Option<String>, String> {
    off_main(move || {
        let Some(picked) = app.dialog().file().set_title("Add a skill: pick its folder").blocking_pick_folder() else { return Ok(None) };
        add(&base()?, &picked.into_path().map_err(|e| e.to_string())?).map(Some)
    })
    .await
}

#[tauri::command]
pub async fn skill_remove(name: String) -> Result<String, String> {
    off_main(move || {
        let aside = dirs::home_dir().ok_or("the home folder could not be found")?.join(".hashcortx").join("removed-skills");
        remove(&base()?, &aside, &name).map(|p| p.to_string_lossy().into_owned())
    })
    .await
}

/// Open the skills folder in the system's file manager.
#[tauri::command]
pub async fn skills_reveal() -> Result<(), String> {
    off_main(|| tauri_plugin_opener::open_path(base()?, None::<&str>).map_err(|e| format!("the skills folder could not be opened: {e}"))).await
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Place(PathBuf);
    impl Place {
        fn new(name: &str) -> Self {
            let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("target").join(format!("{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&root);
            fs::create_dir_all(root.join("own")).unwrap();
            Self(root.canonicalize().unwrap())
        }
        fn own(&self) -> PathBuf {
            self.0.join("own")
        }
        fn put(&self, at: &str, text: &str) {
            let path = self.0.join(at);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
        }
    }
    impl Drop for Place {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn skill(name: &str) -> SkillText {
        SkillText { name: name.into(), about: "Use for a \"round\": pharmacies # today".into(), guide: "1. Look.\n2. Write.".into(), ..Default::default() }
    }

    #[test]
    fn what_is_written_is_read_back_the_same() {
        let p = Place::new("skill-write");
        let one = SkillText { title: "جولة \"الصيدليات\"".into(), words: "round, visit: pharmacy".into(), modes: "chats erp".into(), ..skill("round") };
        assert_eq!(write(&p.own(), one.clone(), None).unwrap(), "round");
        assert_eq!(read(&p.own(), "round").unwrap(), one);
        assert!(write(&p.own(), one, None).unwrap_err().contains("already"));
        for bad in ["", "../up", "a b", "A", "-a", "a-", "a--b", "a/b", "a.b", &"a".repeat(65)] {
            assert!(write(&p.own(), skill(bad), None).is_err(), "{bad}");
        }
        assert!(write(&p.own(), SkillText { guide: " \n".into(), ..skill("empty") }, None).is_err());
        assert!(!p.own().join("empty").exists());
    }

    #[test]
    fn a_change_keeps_what_others_wrote_at_the_top_and_beside_it() {
        let p = Place::new("skill-change");
        p.put("own/film/SKILL.md", "---\nname: film\ndescription: >\n  Makes\n  films.\nlicense: MIT\nmetadata:\n  author: someone\n  hashcortx-words: old\nallowed-tools: Read\n---\n# Old\n");
        p.put("own/film/scripts/cut.py", "print(1)");
        write(&p.own(), SkillText { words: "movie".into(), ..skill("movies") }, Some("film")).unwrap();
        let text = fs::read_to_string(p.own().join("movies/SKILL.md")).unwrap();
        for line in ["name: movies", "license: MIT", "allowed-tools: Read", "  author: someone", "  hashcortx-words: \"movie\"", "1. Look."] {
            assert!(text.contains(line), "{line}\n{text}");
        }
        assert!(!text.contains("old") && !text.contains("Makes") && !text.contains("# Old"));
        assert!(p.own().join("movies/scripts/cut.py").exists() && !p.own().join("film").exists());
        assert_eq!(read(&p.own(), "movies").unwrap().beside, 1);
        write(&p.own(), skill("other"), None).unwrap();
        assert!(write(&p.own(), skill("other"), Some("movies")).unwrap_err().contains("already"));
        assert!(write(&p.own(), skill("x"), Some("gone")).is_err());
    }

    #[test]
    fn a_folder_is_added_whole_and_only_when_it_is_a_skill() {
        let p = Place::new("skill-add");
        p.put("from/SKILL.md", "---\nname: Sound_Kit\ndescription: Makes sounds.\n---\nTap.\n");
        p.put("from/scripts/tap.py", "print(1)");
        p.put("from/.env", "KEY=1");
        p.put("from/node_modules/a.js", "1");
        p.put("plain/readme.md", "x");
        assert_eq!(add(&p.own(), &p.0.join("from")).unwrap(), "Sound_Kit");
        let to = p.own().join("sound-kit");
        assert!(to.join("scripts/tap.py").exists() && !to.join(".env").exists() && !to.join("node_modules").exists());
        assert!(add(&p.own(), &p.0.join("from")).unwrap_err().contains("already"));
        assert!(add(&p.own(), &p.0.join("plain")).unwrap_err().contains("no SKILL.md"));
        for n in 0..=FILES_MOST {
            p.put(&format!("big/f{n}.txt"), "x");
        }
        p.put("big/SKILL.md", "---\nname: big\ndescription: x\n---\nx\n");
        assert!(add(&p.own(), &p.0.join("big")).unwrap_err().contains("too large"));
        assert!(!p.own().join("big").exists() && !p.own().join(".big.new").exists());
    }

    #[test]
    fn one_taken_away_is_moved_and_never_over_another() {
        let p = Place::new("skill-remove");
        let aside = p.0.join("aside");
        for end in ["round", "round-2"] {
            write(&p.own(), skill("round"), None).unwrap();
            assert_eq!(remove(&p.own(), &aside, "round").unwrap(), aside.join(end));
            assert!(aside.join(end).join(GUIDE).exists() && !p.own().join("round").exists());
        }
        assert!(remove(&p.own(), &aside, "round").is_err() && remove(&p.own(), &aside, "../own").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_link_to_somewhere_else_is_moved_and_the_work_stays() {
        let p = Place::new("skill-link");
        p.put("work/SKILL.md", "---\nname: lent\ndescription: x\n---\nx\n");
        std::os::unix::fs::symlink(p.0.join("work"), p.own().join("lent")).unwrap();
        std::os::unix::fs::symlink(p.0.join("own"), p.0.join("work/out")).unwrap();
        assert_eq!(read(&p.own(), "lent").unwrap().beside, 0);
        remove(&p.own(), &p.0.join("aside"), "lent").unwrap();
        assert!(p.0.join("work/SKILL.md").exists() && !p.own().join("lent").exists());
    }
}
