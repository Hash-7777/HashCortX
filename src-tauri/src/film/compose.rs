//! Turn a written cue sheet into music, effects and a mix.
use super::{
    audio::{self, Levels},
    encode::Scratch,
};
use serde_json::Value;
use std::{
    fs,
    io::{Error, Result},
    path::Path,
};

const MAX_SECONDS: usize = 120;

fn validate(doc: &Value) -> Result<()> {
    let seconds = doc["seconds"].as_f64().unwrap_or_default();
    if !(0.4..=MAX_SECONDS as f64).contains(&seconds) || doc.to_string().len() > 65536 {
        return Err(Error::other("Use a score of 0.4 to 120 seconds and at most 64 KiB."));
    }
    if let Some(marks) = doc.get("marks") {
        for (id, value) in marks
            .as_object()
            .ok_or_else(|| Error::other("Supply marks as named seconds."))?
        {
            if id.trim().is_empty()
                || id.chars().any(char::is_control)
                || !value.as_f64().is_some_and(|t| (0.0..seconds).contains(&t))
            {
                return Err(Error::other("Give marks single-line names and times inside the film."));
            }
        }
    }
    let list = |key: &str, section: &Value| -> Result<usize> {
        match section.get(key) {
            None => Ok(0),
            Some(Value::Array(items))
                if items
                    .iter()
                    .all(|v| if key == "chords" { v.is_array() } else { v.is_object() }) =>
            {
                Ok(items.len())
            }
            _ => Err(Error::other(format!("Check the {key} array."))),
        }
    };
    list("sections", doc)?;
    let mut count = list("hits", doc)?;
    for section in std::iter::once(doc).chain(doc["sections"].as_array().into_iter().flatten()) {
        count += list("notes", section)?;
        list("chords", section)?;
        for chord in section["chords"].as_array().into_iter().flatten() {
            count += chord.as_array().unwrap().len();
        }
    }
    if !(1..=512).contains(&count) {
        return Err(Error::other(
            "Write 1 to 512 notes, chord tones and hits per cue sheet.",
        ));
    }
    Ok(())
}

/// Write the score's files into `folder`, which must not exist yet: all of
/// them, or none.
pub fn write(folder: &Path, doc: &Value) -> Result<Levels> {
    validate(doc)?;
    if folder.try_exists()? {
        return Err(Error::other("Choose a new folder for the mix."));
    }
    let parent = folder.parent().ok_or_else(|| Error::other("Choose a mix folder."))?;
    let scratch = Scratch::new(parent)?;
    let take = scratch.0.join("take");
    let levels = audio::deliver(&take, doc)?;
    fs::write(take.join("score.json"), serde_json::to_vec_pretty(doc)?)?;
    fs::rename(&take, folder)?;
    Ok(levels)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_score_is_written_whole_into_a_new_folder_only() {
        let dir = Scratch::new(&std::env::temp_dir()).unwrap();
        let doc = json!({"seconds":1,"bpm":120,"notes":[{"voice":"pluck","midi":67}],"marks":{"land":0.5},"hits":[{"mark":"land","voice":"kick","midi":36}]});
        let folder = dir.0.join("take-1");
        let levels = write(&folder, &doc).unwrap();
        assert!(levels.peak <= -1.0 && levels.lufs.is_finite());
        for file in ["music.wav", "effects.wav", "mix.wav", "chapters.txt", "score.json"] {
            assert!(folder.join(file).is_file(), "{file}");
        }
        assert!(write(&folder, &doc).is_err());
        assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 1, "nothing half made is left beside it");
        assert!(validate(&json!({"seconds":1,"marks":{"bad":1},"notes":[{}]})).is_err());
    }
}
