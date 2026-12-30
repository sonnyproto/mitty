//! Project-wide subtitle combinations refer to language keys, never to copied cues.
use super::AppState;
use crate::{manifest, project, subtitles};
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, fs, path::Path};
use tauri::State;

#[tauri::command]
pub(crate) async fn prepare_whisper(download: bool) -> Result<Option<&'static str>, String> {
    crate::speech::prepare_model(download).await
}

const FILE: &str = "subtitle-presets.json";

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub(crate) struct Preset {
    id: String,
    name: String,
    languages: Vec<String>,
}

#[derive(Serialize)]
pub(crate) struct Presets {
    revision: String,
    presets: Vec<Preset>,
}

impl Presets {
    fn new(presets: Vec<Preset>) -> Result<Self, String> {
        let mut ids = HashSet::new();
        let mut names = HashSet::new();
        for item in &presets {
            if item.id.trim().is_empty() || item.id.len() > 128 || !ids.insert(&item.id) {
                return Err("Invalid or duplicate subtitle preset ID".into());
            }
            if item.name.trim().is_empty()
                || item.name.chars().count() > 60
                || item.name.contains(['/', '\\', ':'])
                || item.name.chars().any(char::is_control)
                || !names.insert(item.name.trim().to_lowercase())
            {
                return Err("Use a unique subtitle preset name of up to 60 characters without path separators".into());
            }
            if !(1..=2).contains(&item.languages.len())
                || item.languages.first() == item.languages.get(1)
            {
                return Err("Choose one or two distinct subtitle languages".into());
            }
            for language in &item.languages {
                subtitles::validate_language(language)?;
            }
        }
        Ok(Self {
            revision: project::revision(&presets),
            presets,
        })
    }

    fn read(root: &Path) -> Result<Self, String> {
        match fs::read(project::inside(root, FILE)?) {
            Ok(bytes) => {
                Self::new(serde_json::from_slice(&bytes).map_err(|e| format!("{FILE}: {e}"))?)
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Self::new(vec![]),
            Err(e) => Err(e.to_string()),
        }
    }

    fn save(self, root: &Path, expect: &str) -> Result<Self, String> {
        project::check_expected(&Self::read(root)?.revision, Some(expect))?;
        let bytes = serde_json::to_vec_pretty(&self.presets).map_err(|e| e.to_string())?;
        manifest::atomic_write(&project::inside(root, FILE)?, &bytes)?;
        Ok(self)
    }
}

#[tauri::command]
pub(crate) async fn subtitle_presets(
    project_root: String,
    state: State<'_, AppState>,
) -> Result<Presets, String> {
    Presets::read(&state.project(&project_root)?.root)
}

#[tauri::command]
pub(crate) async fn save_subtitle_presets(
    project_root: String,
    presets: Vec<Preset>,
    expect: String,
    state: State<'_, AppState>,
) -> Result<Presets, String> {
    let rt = state.project(&project_root)?;
    let _lock = rt.edit_lock()?;
    Presets::new(presets)?.save(&rt.root, &expect)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preset_order_persists_without_clobbering_external_edits() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let old = Presets::read(root).unwrap();
        assert!(!root.join(FILE).exists());
        let mut preset = Preset {
            id: "item".into(),
            name: "Japanese first".into(),
            languages: vec!["ja".into(), "en".into()],
        };
        Presets::new(vec![preset.clone()])
            .unwrap()
            .save(root, &old.revision)
            .unwrap();
        let saved = Presets::read(root).unwrap();
        assert!(Presets::new(vec![])
            .unwrap()
            .save(root, &old.revision)
            .is_err());
        assert_eq!(saved.presets[0].languages, ["ja", "en"]);
        assert!(Presets::new(vec![preset.clone(), preset.clone()]).is_err());
        for languages in [
            vec![],
            vec!["en", "en"],
            vec!["ja", "en", "zh"],
            vec!["../en"],
        ] {
            preset.languages = languages.into_iter().map(String::from).collect();
            assert!(Presets::new(vec![preset.clone()]).is_err());
        }
    }
}
