//! Episode playback is a derived view over independent act timelines.
//! The original episode cut and the per-act cuts remain independently editable.
use crate::{
    edit, manifest,
    models::{CutTimeline, EpisodeInfo, ProjectStructure},
    project, subtitles,
    worker::ProjectRuntime,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, clap::ValueEnum)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    Episode,
    Act,
    Original,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Target {
    Episode,
    Act(String),
    Original,
}

impl Target {
    pub fn new(ep: &EpisodeInfo, scope: Option<Scope>, act: Option<&str>) -> Result<Self, String> {
        // Unscoped commands from older clients still work on the original cut.
        match (scope, act) {
            (Some(Scope::Episode), None) => Ok(Self::Episode),
            (None | Some(Scope::Original), None) => Ok(Self::Original),
            (None | Some(Scope::Act), _) => Ok(Self::Act(project::act(ep, act)?.to_owned())),
            _ => Err("only the act scope accepts --act".into()),
        }
    }

    pub fn read(&self, root: &Path, ep: &EpisodeInfo) -> Result<CutTimeline, String> {
        match self {
            Self::Episode => assemble(root, ep),
            Self::Act(name) => manifest::read_cut_file(&act_cut(root, ep, name)?),
            Self::Original => manifest::read_cut(root, &ep.id, ep.implicit_root),
        }
    }

    pub fn editable_path(&self, root: &Path, ep: &EpisodeInfo) -> Result<PathBuf, String> {
        match self {
            Self::Episode => {
                Err("the assembled episode is read-only; choose an act to edit".into())
            }
            Self::Act(name) => act_cut(root, ep, name),
            Self::Original if ep.implicit_root => {
                project::check_private_dirs(root)?;
                Ok(manifest::cut_path(root, &ep.id, true))
            }
            Self::Original => project::inside(root, &format!("episodes/{}/cut.yaml", ep.id)),
        }
    }

    pub fn save(&self, root: &Path, ep: &EpisodeInfo, cut: &CutTimeline) -> Result<(), String> {
        match self {
            Self::Episode => {
                Err("episode preview is assembled from acts; edit an act instead".into())
            }
            Self::Act(name) => manifest::save_cut_file(&act_cut(root, ep, name)?, cut),
            Self::Original => manifest::save_cut(root, &ep.id, ep.implicit_root, cut),
        }
    }

    pub fn editable(ep: &EpisodeInfo) -> impl Iterator<Item = Self> + '_ {
        std::iter::once(Self::Original).chain(ep.acts.iter().cloned().map(Self::Act))
    }
}

fn act_cut(root: &Path, ep: &EpisodeInfo, name: &str) -> Result<PathBuf, String> {
    project::act(ep, Some(name))?;
    project::inside(root, &format!("{}/cut.yaml", project::act_dir(ep, name)))
}

fn order_path(root: &Path, ep: &EpisodeInfo) -> Result<PathBuf, String> {
    let rel = if ep.implicit_root {
        "acts/order.json".to_owned()
    } else {
        format!("episodes/{}/acts/order.json", ep.id)
    };
    project::inside(root, &rel)
}

pub fn ordered(root: &Path, ep: &EpisodeInfo) -> Result<Vec<String>, String> {
    let path = order_path(root, ep)?;
    if !path.exists() {
        return Ok(ep.acts.clone());
    }
    let raw = manifest::read_text(&path)?;
    let names: Vec<String> =
        serde_json::from_str(&raw).map_err(|e| format!("invalid {}: {e}", path.display()))?;
    // Removed folders disappear, new folders are appended deterministically.
    let mut remaining: HashSet<&str> = ep.acts.iter().map(String::as_str).collect();
    let mut result: Vec<_> = names
        .into_iter()
        .filter(|name| remaining.remove(name.as_str()))
        .collect();
    result.extend(
        ep.acts
            .iter()
            .filter(|a| remaining.contains(a.as_str()))
            .cloned(),
    );
    Ok(result)
}

pub fn save_order(root: &Path, ep: &EpisodeInfo, names: &[String]) -> Result<(), String> {
    let path = order_path(root, ep)?;
    let json = serde_json::to_string_pretty(names).map_err(|e| e.to_string())?;
    manifest::atomic_write(&path, format!("{json}\n").as_bytes())
}

impl ProjectRuntime {
    pub fn order_acts(
        &self,
        episode_id: &str,
        names: &[String],
        previous: Option<&[String]>,
    ) -> Result<ProjectStructure, String> {
        let _guard = self.edit_lock()?;
        let ep = project::episode(&self.structure()?, Some(episode_id))?;
        let current = ordered(&self.root, &ep)?;
        if previous.is_some_and(|p| p != current) {
            return Err("revision conflict: act order changed, refresh before reordering".into());
        }
        if names.len() != current.len()
            || names.iter().collect::<HashSet<_>>() != current.iter().collect::<HashSet<_>>()
        {
            return Err("include each act in this episode exactly once".into());
        }
        if names != current {
            save_order(&self.root, &ep, names)?;
        }
        self.structure()
    }
}

fn assemble(root: &Path, ep: &EpisodeInfo) -> Result<CutTimeline, String> {
    let mut assembled = CutTimeline::default();
    let mut captions = subtitles::SubtitleTrack::default();
    let mut sections = Vec::new();
    let mut start = 0.0;
    for name in ordered(root, ep)? {
        let act = manifest::read_cut_file(&act_cut(root, ep, &name)?)?;
        edit::validate(&act).map_err(|e| format!("{} / {name}: {e}", ep.id))?;
        // An audio tail, a leading gap, and the clip's source in-point have
        // distinct meanings. Only shift the timeline positions.
        let duration = act.duration_sec();
        sections.push(json!({"act":name,"startSec":start,"durationSec":duration}));
        let prefix = format!("{}:{name}:", name.len());
        let track = subtitles::effective(root, &act);
        for mut cue in track.cues {
            // A shortened act may still own hidden cues. Never let one
            // spill into the next act or change the episode duration.
            if cue.start_sec >= duration {
                continue;
            }
            cue.id.insert_str(0, &prefix);
            cue.start_sec += start;
            cue.end_sec = start + cue.end_sec.min(duration);
            cue.style.get_or_insert_with(|| track.style.clone());
            captions.cues.push(cue);
        }
        for mut clip in act.clips {
            clip.id.insert_str(0, &prefix);
            if let Some(link) = &mut clip.link_id {
                link.insert_str(0, &prefix);
            }
            clip.start_sec += start;
            assembled.clips.push(clip);
        }
        start += duration;
    }
    assembled.subtitles = Some(captions);
    assembled
        .extra
        .insert("sections".to_owned(), json!(sections));
    edit::validate(&assembled)?;
    Ok(assembled)
}
