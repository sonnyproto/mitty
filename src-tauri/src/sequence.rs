//! Episode playback is a derived view over independent act timelines.
//! The original episode cut and the per-act cuts remain independently editable.
use crate::{
    edit, manifest,
    models::{CutTimeline, EpisodeInfo},
    nesting::{self, Program, Resolver},
    project, subtitles,
};
use mitty_timeline::playback::Gain;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::{Path, PathBuf},
    sync::Arc,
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
            Self::Episode => assemble(root, ep, ordered(root, ep)?, |path| {
                manifest::read_cut_file(path).map(Arc::new)
            })
            .map(|(cut, _)| cut),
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

    /// How another clip's timeline refers to this cut.
    pub(crate) fn source(&self, ep: &EpisodeInfo) -> Option<String> {
        match self {
            Self::Act(name) => Some(nesting::source(ep, name)),
            _ => None,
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

pub(crate) fn order_path(root: &Path, ep: &EpisodeInfo) -> Result<PathBuf, String> {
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

// Only the read-only assembly has sections. Count objects while their act
// is known, including empty acts that share the next section's start time.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ActSection {
    act: String,
    index: usize,
    start_sec: f64,
    duration_sec: f64,
    clip_count: usize,
    cue_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    first_video_id: Option<String>,
}

/// Clips inside another clip already play there. Skip them in the episode.
/// A program is returned only when something had to be opened.
pub(crate) fn assemble(
    root: &Path,
    ep: &EpisodeInfo,
    names: Vec<String>,
    mut read: impl FnMut(&Path) -> Result<Arc<CutTimeline>, String>,
) -> Result<(CutTimeline, Option<Program>), String> {
    let mut acts = HashMap::new();
    let mut children = HashMap::new();
    for name in &names {
        let act = read(&act_cut(root, ep, name)?)?;
        edit::validate(&act).map_err(|e| format!("{} / {name}: {e}", ep.id))?;
        let inner: Vec<_> = nesting::children(&act)
            .into_iter()
            .filter_map(|rel| nesting::child_name(ep, rel))
            .map(str::to_owned)
            .collect();
        if !inner.is_empty() {
            children.insert(name.clone(), inner);
        }
        acts.insert(name.clone(), act);
    }
    let nested = acts.values().any(|act| nesting::has_children(act));
    let names = if children.is_empty() {
        names
    } else {
        nesting::top_level(&names, &children)
    };
    let mut resolver = Resolver::new(root, read);
    let mut gains: BTreeMap<String, Vec<Gain>> = BTreeMap::new();
    let mut problems = Vec::new();
    let mut assembled = CutTimeline::default();
    let mut captions = subtitles::SubtitleTrack::default();
    let mut sections = Vec::new();
    let mut start = 0.0;
    for name in names {
        let mut act = acts.remove(&name).ok_or("missing act")?;
        let prefix = format!("{}:{name}:", name.len());
        let mut duration = act.duration_sec();
        if nesting::has_children(&act) {
            let rel = nesting::source(ep, &name);
            act = resolver.open(Some(&rel), act);
            duration = act.duration_sec();
            let program = resolver.program(Some(&rel), &act);
            problems.extend(program.problems);
            gains.extend(
                program
                    .gains
                    .into_iter()
                    .map(|(id, gain)| (format!("{prefix}{id}"), gain)),
            );
            act = Arc::new(program.cut);
        }
        // An audio tail, a leading gap, and the clip's source in-point have
        // distinct meanings. Only shift the timeline positions.
        let track = subtitles::effective(root, &act);
        let cue_start = captions.cues.len();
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
        sections.push(ActSection {
            act: name,
            index: sections.len(),
            start_sec: start,
            duration_sec: duration,
            clip_count: act.clips.len(),
            cue_count: captions.cues.len() - cue_start,
            first_video_id: act
                .clips
                .iter()
                .filter(|clip| clip.track == "v1")
                .min_by(|a, b| a.start_sec.total_cmp(&b.start_sec))
                .map(|clip| clip.asset_id.clone()),
        });
        let first = assembled.clips.len();
        match Arc::try_unwrap(act) {
            Ok(owned) => assembled.clips.extend(owned.clips),
            Err(shared) => assembled.clips.extend_from_slice(&shared.clips),
        }
        for clip in &mut assembled.clips[first..] {
            clip.id.insert_str(0, &prefix);
            if let Some(link) = &mut clip.link_id {
                link.insert_str(0, &prefix);
            }
            clip.start_sec += start;
        }
        start += duration;
    }
    assembled.subtitles = Some(Arc::new(captions));
    Arc::make_mut(&mut assembled.extra).insert("sections".to_owned(), json!(sections));
    edit::validate_program(&assembled)?;
    if !nested {
        return Ok((assembled, None));
    }
    let program = Program::new(assembled.clone(), gains, problems, start);
    // The track view has three lanes. Extra voices share A2 there.
    for clip in &mut assembled.clips {
        if !matches!(clip.track.as_str(), "v1" | "a1" | "a2") {
            clip.track = "a2".into();
        }
    }
    Ok((assembled, Some(program)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_follow_act_order_and_count_only_assembled_content() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let ep = EpisodeInfo {
            id: "ep".into(),
            label: "Example".into(),
            acts: ["Opening", "Empty", "桥段", "Voice"]
                .map(String::from)
                .into(),
            implicit_root: true,
        };
        let clip = |track: &str, id: &str, start: f64, duration: f64| {
            json!({"track":track,"id":id,"assetId":id,"assetRelPath":format!("{id}.mp4"),
                "startSec":start,"durationSec":duration,"inSec":0.5})
        };
        let opening = json!({
            "sections":[{"act":"ignored","clipCount":42}],
            "clips":[clip("v1","second",2.,1.), clip("v1","first",0.5,2.),
                     clip("a1","sound",0.2,2.), clip("a2","tail",1.,3.)],
            "subtitles":{"cues":[
                {"id":"visible","text":"hello","startSec":0.25,"endSec":4.5},
                {"id":"hidden","text":"bye","startSec":4.,"endSec":5.}
            ]}
        });
        let bridge = json!({"clips":[clip("v1","bridge",0.,1.)]});
        let voice = json!({"clips":[clip("a2","voice",0.7,5.3)]});
        std::fs::write(
            root.join("bridge.srt"),
            "1\n00:00:00,500 --> 00:00:01,500\nnext",
        )
        .unwrap();
        for (name, cut) in [("Opening", opening), ("桥段", bridge), ("Voice", voice)] {
            Target::Act(name.into())
                .save(root, &ep, &serde_json::from_value(cut).unwrap())
                .unwrap();
        }
        let path = act_cut(root, &ep, "Opening").unwrap();
        let before = std::fs::read(&path).unwrap();
        let episode = Target::Episode.read(root, &ep).unwrap();
        assert_eq!(
            episode.extra["sections"],
            json!([
                {"act":"Opening","startSec":0.,"durationSec":4.,"index":0,"clipCount":4,"cueCount":1,"firstVideoId":"first"},
                {"act":"Empty","startSec":4.,"durationSec":0.,"index":1,"clipCount":0,"cueCount":0},
                {"act":"桥段","startSec":4.,"durationSec":1.,"index":2,"clipCount":1,"cueCount":1,"firstVideoId":"bridge"},
                {"act":"Voice","startSec":5.,"durationSec":6.,"index":3,"clipCount":1,"cueCount":0},
            ])
        );
        assert_eq!(std::fs::read(&path).unwrap(), before);
    }
}
