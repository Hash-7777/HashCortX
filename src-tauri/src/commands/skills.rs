// ==============================================================
// Agent skills: folders with a SKILL.md that teach one kind of work
//
// The open format several agents share. A skill is a folder: SKILL.md, with a
// name and a description between two lines of ---, then the guide, and beside
// it whatever the guide uses. The project's own are looked for in
// .agents/skills and skills, the person's in .agents/skills in the home
// folder; of two with one name, the project's is used.
//
// The person's folder is outside the open project, so it is reached here and
// not through the agent's file tools: this reads the skills folders and
// nothing else, only text, and only files that really lie inside the skill.
// A link in a project may not lead out of the project. A name starting with a
// dot is never read, nor any place the app protects (security/denylist.rs).
//
// It only reads; commands/skill_store.rs is what writes the person's own. What
// a guide leads a model to do goes through the permission guard and the
// sandbox like anything else (docs/SECURITY.md).
//
// JS calls: invoke("skills_find") -> [{ name, title, about, words, modes, own }],
//           invoke("skill_open", { name, file, line }) -> SkillPage.
// Called only by js/code/skills.js and js/skill-files.js.
// ==============================================================

use std::collections::VecDeque;
use std::fs::File;
use std::io::Read;
use std::path::{Component, Path, PathBuf};

use serde::Serialize;

use super::off_main;
use crate::security::{denylist::is_path_denied, root_jail};

/// Where a project keeps skills, best first.
const PROJECT: &[&str] = &[".agents/skills", "skills"];
/// Where a person keeps skills for every project.
pub(super) const PERSONAL: &str = ".agents/skills";
pub(super) const GUIDE: &str = "SKILL.md";
/// The most skills listed, and folders looked in for each place.
const MOST: usize = 40;
const MOST_FOLDERS: usize = 400;
/// Bytes of a guide's start read for its name and description.
const HEAD: u64 = 16 * 1024;
/// Bytes of a guide or a file given at a time, and the largest file read.
const PAGE: usize = 16 * 1024;
const LARGEST: u64 = 2 * 1024 * 1024;
/// The most files named beside a guide, and how deep they are looked for.
const MOST_FILES: usize = 60;
const DEPTH: usize = 3;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Skill {
    name: String,
    /// Its name as the person wrote it, when that is more than the name can hold.
    title: String,
    about: String,
    /// The words that call it, and the parts of the app it is for, as this app keeps them.
    words: String,
    modes: String,
    /// Whether it is the person's own, and not the open project's.
    own: bool,
    #[serde(skip)]
    folder: PathBuf,
}

/// A guide, or a file beside it, from a line on.
#[derive(Debug, Serialize)]
pub struct SkillPage {
    name: String,
    own: bool,
    file: String,
    folder: String,
    text: String,
    /// The line to go on from, when there is more.
    next: Option<usize>,
    /// The files beside the guide, with its first page.
    beside: Vec<String>,
}

/// The skills of the open project and of the person, one of each name.
fn find(project: Option<&Path>, home: Option<&Path>) -> Vec<Skill> {
    let mut out: Vec<Skill> = Vec::new();
    let mut add = |base: &Path, inside: Option<&Path>| {
        let mut folders: Vec<PathBuf> = std::fs::read_dir(base).into_iter().flatten().flatten().take(MOST_FOLDERS).map(|e| e.path()).collect();
        folders.sort();
        for folder in folders {
            let Ok(folder) = folder.canonicalize() else { continue };
            if inside.is_some_and(|root| !folder.starts_with(root)) || is_path_denied(&folder.to_string_lossy()) {
                continue;
            }
            let Some(h) = inside_of(&folder, GUIDE).ok().and_then(|p| start_of(&p)).and_then(|t| head(&t)) else { continue };
            if out.len() < MOST && !out.iter().any(|s| s.name.eq_ignore_ascii_case(&h.name)) {
                out.push(Skill { name: h.name, title: h.title, about: h.about, words: h.words, modes: h.modes, own: inside.is_none(), folder });
            }
        }
    };
    if let Some(root) = project.and_then(|p| p.canonicalize().ok()) {
        for place in PROJECT {
            add(&root.join(place), Some(&root));
        }
    }
    if let Some(home) = home {
        add(&home.join(PERSONAL), None);
    }
    out
}

fn start_of(path: &Path) -> Option<String> {
    let mut bytes = Vec::new();
    File::open(path).ok()?.take(HEAD).read_to_end(&mut bytes).ok()?;
    Some(String::from_utf8_lossy(&bytes).replace("\r\n", "\n"))
}

/// Where a file of a skill really is, when it is one: a file inside its folder, by a plain name.
fn inside_of(folder: &Path, file: &str) -> Result<PathBuf, String> {
    let plain = !file.is_empty() && Path::new(file).components().all(|c| matches!(c, Component::Normal(n) if !n.to_string_lossy().starts_with('.')));
    if !plain {
        return Err(format!("{file} is not a file of the skill"));
    }
    let path = folder.join(file).canonicalize().map_err(|_| format!("the skill has no file {file}"))?;
    if !path.starts_with(folder) || is_path_denied(&path.to_string_lossy()) || !path.is_file() {
        return Err(format!("{file} is not a file of the skill"));
    }
    Ok(path)
}

fn text_of(folder: &Path, file: &str) -> Result<String, String> {
    let path = inside_of(folder, file)?;
    if std::fs::metadata(&path).map_err(|e| e.to_string())?.len() > LARGEST {
        return Err(format!("{file} is too large to read"));
    }
    let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
    if bytes.contains(&0) {
        return Err(format!("{file} is not text; a command can use it by its path"));
    }
    Ok(String::from_utf8_lossy(&bytes).replace("\r\n", "\n"))
}

/// What the lines between `---` at the top say.
#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct Head {
    pub(super) name: String,
    pub(super) title: String,
    pub(super) about: String,
    pub(super) words: String,
    pub(super) modes: String,
}

/// The name and description from the lines between `---` at the top, and what
/// this app keeps under `metadata`.
pub(super) fn head(text: &str) -> Option<Head> {
    let rest = text.trim_start_matches('\u{feff}').strip_prefix("---\n")?;
    let head = &rest[..rest.find("\n---")?];
    let (mut h, mut about, mut in_about, mut in_meta) = (Head::default(), String::new(), false, false);
    for line in head.lines() {
        if line.starts_with([' ', '\t']) {
            // The next lines of a long description, folded into one.
            if in_about {
                about.push(' ');
                about.push_str(line.trim());
            }
            if let Some((key, value)) = line.split_once(':').filter(|_| in_meta) {
                let value = plain(value.trim());
                match key.trim() {
                    "hashcortx-title" => h.title = value,
                    "hashcortx-words" => h.words = value,
                    "hashcortx-modes" => h.modes = value,
                    _ => {}
                }
            }
            continue;
        }
        (in_about, in_meta) = (false, line.trim_end() == "metadata:");
        let Some((key, value)) = line.split_once(':') else { continue };
        let value = value.trim();
        match key.trim() {
            "name" => h.name = unquoted(value).to_string(),
            "description" => {
                in_about = true;
                if !matches!(value, ">" | "|" | ">-" | "|-" | ">+" | "|+") {
                    about = value.to_string();
                }
            }
            _ => {}
        }
    }
    h.about = unquoted(about.trim()).split_whitespace().collect::<Vec<_>>().join(" ");
    let fits = !h.name.is_empty() && h.name.len() <= 64 && h.name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'));
    (fits && !h.about.is_empty()).then_some(h)
}

/// A short value as it was written: in quotes, with what they escape, or bare.
fn plain(value: &str) -> String {
    let text = serde_json::from_str::<String>(value).unwrap_or_else(|_| unquoted(value).to_string());
    text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(400).collect()
}

fn unquoted(s: &str) -> &str {
    ['"', '\''].iter().find_map(|q| s.strip_prefix(*q)?.strip_suffix(*q)).unwrap_or(s)
}

/// The guide of a skill, or a file beside it, from a line on.
fn open(skills: &[Skill], name: &str, file: &str, line: usize) -> Result<SkillPage, String> {
    let wanted = name.trim().trim_start_matches(['$', '/']);
    let Some(skill) = skills.iter().find(|s| s.name.eq_ignore_ascii_case(wanted)) else {
        let names: Vec<&str> = skills.iter().map(|s| s.name.as_str()).collect();
        return Err(if names.is_empty() { "there are no skills here".into() } else { format!("there is no skill called {wanted}. There are: {}", names.join(", ")) });
    };
    let file = if file.trim().is_empty() { GUIDE } else { file.trim() };
    let text = text_of(&skill.folder, file)?;
    let first = line.max(1);
    let (mut page, mut next, mut at) = (String::new(), None, 0);
    for l in text.lines() {
        at += 1;
        if at < first {
            continue;
        }
        if !page.is_empty() && page.len() + l.len() > PAGE {
            next = Some(at);
            break;
        }
        page.extend(l.chars().take(PAGE));
        page.push('\n');
    }
    if page.is_empty() {
        return Err(format!("{file} has {at} lines"));
    }
    let beside = if file == GUIDE && first == 1 { beside(&skill.folder) } else { Vec::new() };
    Ok(SkillPage { name: skill.name.clone(), own: skill.own, file: file.into(), folder: shown(&skill.folder), text: page, next, beside })
}

/// A folder as a command takes it: without the mark Windows puts before a resolved path.
fn shown(folder: &Path) -> String {
    let text = folder.to_string_lossy();
    text.strip_prefix(r"\\?\").filter(|t| !t.starts_with("UNC")).unwrap_or(&text).to_string()
}

/// The other files of a skill, nearest first.
fn beside(folder: &Path) -> Vec<String> {
    let mut out = Vec::new();
    let mut waiting = VecDeque::from([(folder.to_path_buf(), 0)]);
    while let Some((dir, depth)) = waiting.pop_front() {
        let mut entries: Vec<_> = std::fs::read_dir(&dir).into_iter().flatten().flatten().collect();
        entries.sort_by_key(|e| e.file_name());
        for e in entries {
            let name = e.file_name().to_string_lossy().to_string();
            let Ok(kind) = e.file_type() else { continue };
            if name.starts_with('.') || matches!(name.as_str(), "node_modules" | "__pycache__" | GUIDE) {
                continue;
            }
            if kind.is_dir() && depth < DEPTH {
                waiting.push_back((e.path(), depth + 1));
            } else if kind.is_file() {
                if out.len() == MOST_FILES {
                    out.push("and more".into());
                    return out;
                }
                if let Ok(rel) = e.path().strip_prefix(folder) {
                    out.push(rel.to_string_lossy().replace('\\', "/"));
                }
            }
        }
    }
    out
}

fn here() -> Vec<Skill> {
    find(root_jail::root().as_deref(), dirs::home_dir().as_deref())
}

/// The skills there are: a name and what each is for.
#[tauri::command]
pub async fn skills_find() -> Result<Vec<Skill>, String> {
    off_main(|| Ok(here())).await
}

/// A skill's guide, or a file beside it, a page at a time.
#[tauri::command]
pub async fn skill_open(name: String, file: Option<String>, line: Option<usize>) -> Result<SkillPage, String> {
    off_main(move || open(&here(), &name, file.as_deref().unwrap_or(""), line.unwrap_or(1))).await
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Place(PathBuf);
    impl Place {
        fn new(name: &str) -> Self {
            // Not the system's temporary folder, which is a protected place on a Mac.
            let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("target").join(format!("{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&root);
            std::fs::create_dir_all(&root).unwrap();
            Self(root.canonicalize().unwrap())
        }
        fn write(&self, at: &str, text: &str) {
            let path = self.0.join(at);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        fn at(&self, at: &str) -> PathBuf {
            self.0.join(at)
        }
    }
    impl Drop for Place {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn guide(name: &str, about: &str) -> String {
        format!("---\nname: {name}\ndescription: {about}\n---\nRun the script.\n")
    }

    #[test]
    fn a_guide_says_its_name_and_what_it_is_for() {
        let is = |t: &str, name: &str, about: &str| assert_eq!(head(t).map(|h| (h.name, h.about)), Some((name.into(), about.into())), "{t}");
        is("---\nname: sound\ndescription: Makes sounds: taps, doors.\nlicense: MIT\n---\n# x", "sound", "Makes sounds: taps, doors.");
        is("---\nname: \"film\"\ndescription: >-\n  Makes films\n  from code.\nmetadata:\n  a: b\n---\n", "film", "Makes films from code.");
        for bad in ["---\nname: ../up\ndescription: x\n---\n", "---\nname: a b\ndescription: x\n---\n", "---\nname: x\n---\n", "# no head", "---\nname: x\ndescription: never closed"] {
            assert_eq!(head(bad), None, "{bad}");
        }
        let ours = head("---\nname: x\ndescription: d\nmetadata:\n  author: a\n  hashcortx-words: \"round, \\\"visit\\\"\"\n  hashcortx-modes: chats erp\nlicense: MIT\n  hashcortx-title: not under metadata\n---\n").unwrap();
        assert_eq!((ours.words.as_str(), ours.modes.as_str(), ours.title.as_str()), ("round, \"visit\"", "chats erp", ""));
    }

    #[test]
    fn the_projects_skill_comes_before_the_persons_of_the_same_name() {
        let p = Place::new("skills-find");
        p.write("project/skills/film/SKILL.md", &guide("film", "mine"));
        p.write("project/.agents/skills/notes/SKILL.md", &guide("notes", "x").replace('\n', "\r\n"));
        p.write("home/.agents/skills/film/SKILL.md", &guide("Film", "personal"));
        p.write("home/.agents/skills/sound/SKILL.md", &guide("sound", "noises"));
        p.write("home/.agents/skills/plain/README.md", "not a skill");
        let all = find(Some(&p.at("project")), Some(&p.at("home")));
        let seen: Vec<_> = all.iter().map(|s| (s.name.as_str(), s.about.as_str(), s.own)).collect();
        assert_eq!(seen, [("notes", "x", false), ("film", "mine", false), ("sound", "noises", true)]);
        assert_eq!(find(None, Some(&p.at("home"))).len(), 2);
        assert!(find(None, None).is_empty());
    }

    #[test]
    fn a_guide_and_its_files_are_given_a_page_at_a_time_and_nothing_else_is() {
        let p = Place::new("skills-open");
        p.write("skills/film/SKILL.md", &guide("film", "films"));
        p.write("skills/film/references/long.md", &"a line of the long file\n".repeat(3000));
        p.write("skills/film/scripts/cut.py", "print(1)\n");
        p.write("skills/film/.env", "KEY=1");
        p.write("skills/film/.hidden/note.md", "x");
        p.write("skills/film/still.bin", "a\0b");
        p.write("private.txt", "private");
        let all = find(Some(&p.0), None);
        let first = open(&all, " $FILM", "", 0).unwrap();
        assert!(first.text.contains("Run the script.") && first.next.is_none());
        assert_eq!(first.beside, ["still.bin", "references/long.md", "scripts/cut.py"]);
        let page = open(&all, "film", "references/long.md", 1).unwrap();
        let next = page.next.unwrap();
        assert!(page.text.len() <= PAGE + 1 && page.beside.is_empty() && next > 500);
        assert!(open(&all, "film", "references/long.md", 2900).unwrap().next.is_none());
        assert!(open(&all, "film", "references/long.md", 9000).unwrap_err().contains("3000 lines"));
        let outside = p.at("private.txt").to_string_lossy().to_string();
        for file in ["../../private.txt", "references/../../../private.txt", outside.as_str(), ".env", ".hidden/note.md", "missing.md", "still.bin", "references", "."] {
            assert!(open(&all, "film", file, 1).is_err(), "{file}");
        }
        assert!(open(&all, "other", "", 1).unwrap_err().contains("There are: film"));
        assert!(open(&[], "other", "", 1).unwrap_err().contains("no skills"));
    }

    #[cfg(unix)]
    #[test]
    fn a_link_may_not_lead_out_of_the_project_or_out_of_a_skill() {
        use std::os::unix::fs::symlink;
        let p = Place::new("skills-links");
        p.write("away/SKILL.md", &guide("away", "x"));
        p.write("project/skills/film/SKILL.md", &guide("film", "x"));
        symlink(p.at("away"), p.at("project/skills/away")).unwrap();
        symlink(p.at("away/SKILL.md"), p.at("project/skills/film/out.md")).unwrap();
        std::fs::create_dir_all(p.at("project/skills/lent")).unwrap();
        symlink(p.at("away/SKILL.md"), p.at("project/skills/lent/SKILL.md")).unwrap();
        let all = find(Some(&p.at("project")), None);
        assert_eq!(all.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), ["film"]);
        assert!(open(&all, "film", "out.md", 1).is_err());
        assert!(open(&all, "film", "", 1).unwrap().beside.is_empty());
        // A person's own folder may link to where they keep the skill.
        std::fs::create_dir_all(p.at("home/.agents/skills")).unwrap();
        symlink(p.at("away"), p.at("home/.agents/skills/away")).unwrap();
        assert_eq!(find(None, Some(&p.at("home"))).len(), 1);
    }
}
