//! How a film is made, a chapter at a time: the model is given only the one it
//! asks for. They are part of the app, so no file is read.
macro_rules! chapters {
    ($($name:literal),+ $(,)?) => {
        const CHAPTERS: &[(&str, &str)] = &[
            $(($name, include_str!(concat!("kit/guide/", $name, ".md")))),+
        ];
    };
}
chapters!(
    "start",
    "ideas",
    "hook",
    "kit",
    "brief",
    "direction",
    "banned",
    "timing",
    "text",
    "camera",
    "3d",
    "cad",
    "record",
    "sound",
    "formats",
    "checks",
    "critic",
    "product-film",
    "reel",
    "explainer",
    "editing",
    "shots",
    "reference",
    "music",
    "sync",
    "engines"
);

pub fn names() -> Vec<&'static str> {
    CHAPTERS.iter().map(|entry| entry.0).collect()
}

pub fn read(name: &str) -> Result<&'static str, String> {
    CHAPTERS
        .iter()
        .find(|entry| entry.0 == name)
        .map(|entry| entry.1)
        .ok_or_else(|| format!("Choose one chapter from {}.", names().join(", ")))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn every_chapter_is_bounded_and_individually_available() {
        assert_eq!(names().len(), 26);
        for &(name, body) in CHAPTERS {
            assert!(!body.trim().is_empty() && body.chars().count() <= 3500);
            assert_eq!(read(name).unwrap(), body);
        }
        // Every name the kit chapter gives is one the kit has, and the page to
        // start from loads the kit under the name the app serves it by.
        let kit = super::super::render::KIT;
        let exports = &kit[kit.rfind("window.Motion").unwrap()..];
        for name in read("kit").unwrap().split("Motion.").skip(1) {
            let name: String = name.chars().take_while(|c| c.is_ascii_alphanumeric()).collect();
            assert!(exports.contains(&name), "{name}");
        }
        assert!(super::super::render::STARTER.contains(super::super::serve::KIT_PATH));
        assert!(read("../brief").is_err());
        assert!(!read("brief").unwrap().contains("cameraAt("));
        assert!(read("camera").unwrap().contains("cameraAt("));
    }
}
