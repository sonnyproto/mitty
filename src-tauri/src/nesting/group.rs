//! Move blocks between a timeline and a nested clip without changing what
//! plays. Both operations work on settled cuts and refuse unclear overlaps.
use super::{child_dir, EPSILON};
use crate::{
    edit,
    models::{asset_id_for_rel_path, ClipData, CutTimeline, TimelineClip},
    subtitles::SubtitleTrack,
};
use mitty_timeline::{
    playback::{LOUDEST_DB, SILENT_DB},
    rounded,
};
use std::collections::HashSet;
use uuid::Uuid;

fn end(clip: &TimelineClip) -> f64 {
    clip.start_sec + clip.duration_sec
}

fn overlaps(clip: &TimelineClip, from: f64, to: f64) -> bool {
    end(clip) > from + EPSILON && clip.start_sec < to - EPSILON
}

fn extent<'a>(clips: impl Iterator<Item = &'a TimelineClip>) -> Option<(f64, f64)> {
    clips.fold(None, |range, clip| {
        let (from, to) = range.unwrap_or((f64::INFINITY, 0.));
        Some((clip.start_sec.min(from), end(clip).max(to)))
    })
}

/// Take the selected blocks out of `cut` and return them as a new clip's cut.
/// A linked V1+A1 block pointing at `rel` replaces them.
pub(crate) fn group(
    cut: &mut CutTimeline,
    ids: &[String],
    rel: &str,
) -> Result<CutTimeline, String> {
    let selected = ids
        .iter()
        .map(|id| edit::selected(cut, id))
        .collect::<Result<Vec<_>, _>>()?;
    let (inside, outside): (Vec<_>, Vec<_>) = cut
        .clips
        .iter()
        .cloned()
        .partition(|clip| selected.iter().any(|s| edit::same_group(s, clip)));
    let (start, stop) = extent(inside.iter()).ok_or("Select the blocks to group.")?;
    let key = format!("lnk_{}", Uuid::new_v4().simple());
    let mut blocks = Vec::new();
    for (track, lanes) in [("v1", &["v1"][..]), ("a1", &["a1", "a2"][..])] {
        let own = extent(
            inside
                .iter()
                .filter(|clip| lanes.contains(&clip.track.as_str())),
        );
        let free = |&(from, to): &(f64, f64)| {
            !outside
                .iter()
                .any(|clip| clip.track == track && overlaps(clip, from, to))
        };
        // Prefer the whole clip. A J or L-cut with a neighbour shows only the
        // part this lane had before.
        let range = match own {
            Some((from, to)) => [(start, stop), (from, stop), (start, to), (from, to)]
                .into_iter()
                .find(free)
                .ok_or("Other blocks sit between these. Select them too, then group.")?,
            None if track == "a1" && free(&(start, stop)) => (start, stop),
            None => continue,
        };
        blocks.push(ClipData {
            extra: Default::default(),
            composition: Default::default(),
            id: format!("{}_{key}", &track[..1]),
            track: track.into(),
            link_id: Some(key.clone()),
            asset_id: asset_id_for_rel_path(rel),
            asset_rel_path: rel.into(),
            start_sec: rounded(range.0),
            in_sec: rounded(range.0 - start),
            duration_sec: rounded(range.1 - range.0),
            fade_in_sec: 0.,
            fade_out_sec: 0.,
            volume_db: 0.,
            muted: false,
            to_end: range.1 + EPSILON >= stop,
        });
    }
    if let [only] = &mut blocks[..] {
        only.link_id = None;
    }
    let at = cut
        .clips
        .iter()
        .position(|clip| clip.id == inside[0].id)
        .unwrap_or(0);
    cut.clips = outside;
    cut.clips
        .splice(at..at, blocks.into_iter().map(TimelineClip::from));
    let mut child = CutTimeline {
        clips: inside,
        ..Default::default()
    };
    for clip in &mut child.clips {
        clip.start_sec = rounded(clip.start_sec - start);
    }
    Ok(child)
}

/// Replace a nested clip with its own blocks, one level deep. `captions` is
/// what the timeline showed before, for a child with authored subtitles.
pub(crate) fn ungroup(
    cut: &mut CutTimeline,
    id: &str,
    child: &CutTimeline,
    captions: SubtitleTrack,
) -> Result<(), String> {
    let picked = edit::selected(cut, id)?.clone();
    let rel = &picked.asset_rel_path;
    child_dir(rel).ok_or("Select a nested clip to ungroup.")?;
    let is_block =
        |clip: &TimelineClip| edit::same_group(&picked, clip) && clip.asset_rel_path == *rel;
    let mut opened: Vec<TimelineClip> = Vec::new();
    for block in cut.clips.iter().filter(|clip| is_block(clip)) {
        if block.fade_in_sec > 0. || block.fade_out_sec > 0. {
            return Err("Clear this clip's fades before ungrouping it.".into());
        }
        let lanes = match block.track.as_str() {
            "v1" => &["v1"][..],
            "a1" => &["a1", "a2"][..],
            _ => return Err("Only a nested clip on V1 and A1 can be ungrouped.".into()),
        };
        let (from, to) = (block.in_sec, block.in_sec + block.duration_sec);
        for item in &child.clips {
            let (begin, stop) = (item.start_sec.max(from), end(item).min(to));
            if !lanes.contains(&item.track.as_str()) || stop - begin < 0.001 {
                continue;
            }
            let mut item = item.clone();
            if begin > item.start_sec + EPSILON {
                item.in_sec = rounded(item.in_sec + begin - item.start_sec);
                item.fade_in_sec = 0.;
            }
            if stop < end(&item) - EPSILON {
                item.fade_out_sec = 0.;
                item.to_end = false;
            }
            if item.track != "v1" {
                item.muted |= block.muted;
                item.volume_db = match block.volume_db {
                    db if db.min(item.volume_db) <= SILENT_DB => SILENT_DB,
                    db => (db + item.volume_db).max(SILENT_DB),
                };
                if item.volume_db > LOUDEST_DB {
                    return Err("Lower this clip's volume before ungrouping it.".into());
                }
            }
            item.start_sec = rounded(begin + block.start_sec - from);
            item.resize(rounded(stop - begin));
            opened.push(item);
        }
    }
    let busy = cut.clips.iter().any(|clip| {
        clip.track == "a2"
            && opened
                .iter()
                .any(|item| item.track == "a2" && overlaps(clip, item.start_sec, end(item)))
    });
    if busy {
        return Err(
            "Both this timeline and the nested clip have sound on A2 here. Move one of them first."
                .into(),
        );
    }
    let taken: HashSet<&String> = cut
        .clips
        .iter()
        .filter(|clip| !is_block(clip))
        .flat_map(|clip| std::iter::once(&clip.id).chain(&clip.link_id))
        .collect();
    if opened
        .iter()
        .flat_map(|item| std::iter::once(&item.id).chain(&item.link_id))
        .any(|id| taken.contains(id))
    {
        // The same clip can be opened twice on one timeline.
        let suffix = format!("_u{}", Uuid::new_v4().simple());
        for item in &mut opened {
            item.id.push_str(&suffix);
            if let Some(link) = &mut item.link_id {
                link.push_str(&suffix);
            }
        }
    }
    let at = cut.clips.iter().position(is_block).unwrap_or(0);
    cut.clips.retain(|clip| !is_block(clip));
    cut.clips.splice(at..at, opened);
    if let Some(child) = child.subtitles.as_deref() {
        SubtitleTrack::ungroup(cut, child, &captions);
    }
    Ok(())
}
