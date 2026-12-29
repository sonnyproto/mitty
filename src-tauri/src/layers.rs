//! A shot can carry a few visual layers without adding global timeline tracks.
//! Keep agent-authored defaults and explicit user adjustments separate.
use crate::models::{Asset, CutTimeline, MediaKind, TimelineClip};
use crate::{media, project};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::path::Path;
use uuid::Uuid;

pub const BASE: &str = "base";
const OVERLAY_SCALE: f64 = 35.0;

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize, clap::Args)]
pub struct Placement {
    /// Horizontal center in percent of the frame (0 left, 50 center, 100 right).
    #[arg(long)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x: Option<f64>,
    /// Vertical center in percent of the frame (0 top, 50 center, 100 bottom).
    #[arg(long)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub y: Option<f64>,
    /// Uniform size, in percent of a fit inside the frame (1 to 400).
    #[arg(long)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scale: Option<f64>,
    /// Stacking order. Larger values are in front.
    #[arg(long, allow_negative_numbers = true)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub z: Option<i32>,
}

impl Placement {
    fn empty(&self) -> bool {
        self.x.is_none() && self.y.is_none() && self.scale.is_none() && self.z.is_none()
    }

    fn validate(&self) -> Result<(), String> {
        for value in [self.x, self.y].into_iter().flatten() {
            if !(0.0..=100.0).contains(&value) {
                return Err("layer center must be between 0 and 100 percent".into());
            }
        }
        if self.scale.is_some_and(|s| !(1.0..=400.0).contains(&s)) {
            return Err("layer scale must be between 1 and 400 percent".into());
        }
        Ok(())
    }

    fn apply(&mut self, change: &Self) {
        self.x = change.x.or(self.x);
        self.y = change.y.or(self.y);
        self.scale = change.scale.or(self.scale);
        self.z = change.z.or(self.z);
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Layer {
    pub id: String,
    pub asset_id: String,
    pub asset_rel_path: String,
    // Anchor video overlays to the shot's source clock. A trim or split
    // continues the overlay instead of restarting it at frame zero.
    #[serde(default)]
    pub anchor_sec: f64,
    #[serde(default)]
    pub layout: Placement,
    #[serde(flatten, default)]
    pub extra: BTreeMap<String, serde_json::Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Composition {
    #[serde(default, skip_serializing_if = "Placement::empty")]
    pub base: Placement,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub layers: Vec<Layer>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub overrides: BTreeMap<String, Placement>,
    #[serde(flatten, default)]
    pub extra: BTreeMap<String, serde_json::Value>,
}

// A read-only view shared by the desktop monitor and the export compositor.
// A shot's editable defaults and manual overrides remain separate on disk.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ResolvedLayer {
    id: String,
    asset_id: String,
    #[serde(skip)]
    pub asset_rel_path: String,
    pub anchor_sec: f64,
    pub x: f64,
    pub y: f64,
    pub scale: f64,
    z: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    manual: Option<Placement>,
}

impl TimelineClip {
    pub(crate) fn resolved_layers(&self) -> Vec<ResolvedLayer> {
        let shot = &self.composition;
        let mut stack = std::iter::once(None)
            .chain(shot.layers.iter().map(Some))
            .map(|layer| {
                let id = layer.map_or(BASE, |l| l.id.as_str());
                let p = shot.resolved(layer);
                ResolvedLayer {
                    id: id.to_owned(),
                    asset_id: layer.map_or(&self.asset_id, |l| &l.asset_id).clone(),
                    asset_rel_path: layer
                        .map_or(&self.asset_rel_path, |l| &l.asset_rel_path)
                        .clone(),
                    anchor_sec: layer.map_or(0.0, |l| l.anchor_sec),
                    x: p.x.unwrap_or(50.0),
                    y: p.y.unwrap_or(50.0),
                    scale: p.scale.unwrap_or(if layer.is_some() {
                        OVERLAY_SCALE
                    } else {
                        100.0
                    }),
                    z: p.z.unwrap_or(i32::from(layer.is_some())),
                    manual: shot.overrides.get(id).copied(),
                }
            })
            .collect::<Vec<_>>();
        // Preserve source order on ties, including the base.
        stack.sort_by_key(|layer| layer.z);
        stack
    }
}

pub(crate) type ShotLayers = BTreeMap<String, Vec<ResolvedLayer>>;

pub(crate) fn for_monitor(cut: &CutTimeline) -> ShotLayers {
    cut.clips
        .iter()
        .filter(|clip| {
            clip.track == "v1" && crate::nesting::child_dir(&clip.asset_rel_path).is_none()
        })
        .map(|clip| (clip.id.clone(), clip.resolved_layers()))
        .collect()
}

impl Composition {
    pub fn empty(&self) -> bool {
        self.base.empty()
            && self.layers.is_empty()
            && self.overrides.is_empty()
            && self.extra.is_empty()
    }

    pub fn validate(&self, track: &str) -> Result<(), String> {
        if self.empty() {
            return Ok(());
        }
        if track != "v1" {
            return Err("only a V1 shot can contain visual layers".into());
        }
        self.base.validate()?;
        let mut ids = HashSet::from([BASE]);
        for layer in &self.layers {
            if layer.id.trim().is_empty() || !ids.insert(&layer.id) {
                return Err(format!(
                    "invalid, reserved or duplicate layer id: {}",
                    layer.id
                ));
            }
            project::check_relative(&layer.asset_rel_path)?;
            if !matches!(
                media::classify_media(Path::new(&layer.asset_rel_path)),
                Some(MediaKind::Video | MediaKind::Image)
            ) {
                return Err("a layer must be an image or a video".into());
            }
            if !layer.anchor_sec.is_finite() || layer.anchor_sec < 0.0 {
                return Err("invalid layer time".into());
            }
            layer.layout.validate()?;
        }
        for (id, adjustment) in &self.overrides {
            if !ids.contains(id.as_str()) {
                return Err(format!("unknown layer in overrides: {id}"));
            }
            adjustment.validate()?;
        }
        Ok(())
    }

    fn resolved(&self, layer: Option<&Layer>) -> Placement {
        let (id, mut result) = match layer {
            Some(l) => (l.id.as_str(), l.layout),
            None => (BASE, self.base),
        };
        if let Some(change) = self.overrides.get(id) {
            result.apply(change);
        }
        result
    }

    fn next_z(&self) -> Result<i32, String> {
        std::iter::once(self.resolved(None).z.unwrap_or(0))
            .chain(
                self.layers
                    .iter()
                    .map(|l| self.resolved(Some(l)).z.unwrap_or(1)),
            )
            .max()
            .unwrap_or(0)
            .checked_add(1)
            .ok_or_else(|| "layer order limit reached".into())
    }

    fn layout_mut(&mut self, id: &str) -> Result<&mut Placement, String> {
        if id == BASE {
            return Ok(&mut self.base);
        }
        self.layers
            .iter_mut()
            .find(|l| l.id == id)
            .map(|l| &mut l.layout)
            .ok_or_else(|| format!("layer not found: {id}"))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, clap::Subcommand)]
#[serde(tag = "action", rename_all = "kebab-case")]
pub enum LayerEdit {
    /// Attach a still or muted video to this V1 shot. The primary image is called base.
    Add {
        clip: String,
        asset: String,
        /// Stable name to reuse when replacing a generated element.
        #[arg(long)]
        id: Option<String>,
        #[command(flatten)]
        #[serde(flatten)]
        layout: Placement,
    },
    /// Change only supplied placement values. Manual values take priority over defaults.
    Set {
        clip: String,
        id: String,
        #[command(flatten)]
        #[serde(flatten)]
        layout: Placement,
        /// Record an explicit user adjustment, as when dragging in the monitor.
        #[arg(long)]
        #[serde(default)]
        manual: bool,
    },
    /// Discard this layer's manual adjustments and restore its latest defaults.
    Reset { clip: String, id: String },
    /// Swap a visual source, preserving placement, timing, and the audio tracks.
    Replace {
        clip: String,
        id: String,
        asset: String,
    },
    /// Detach an overlay. The source media stays on disk.
    Remove { clip: String, id: String },
}

impl LayerEdit {
    pub fn source(&self) -> Option<&str> {
        match self {
            Self::Add { asset, .. } | Self::Replace { asset, .. } => Some(asset),
            _ => None,
        }
    }
    pub fn apply(&self, cut: &mut CutTimeline, assets: &[Asset]) -> Result<(), String> {
        let key = match self {
            Self::Add { clip, .. }
            | Self::Set { clip, .. }
            | Self::Reset { clip, .. }
            | Self::Remove { clip, .. }
            | Self::Replace { clip, .. } => clip,
        };
        let clip = cut
            .clips
            .iter_mut()
            .find(|c| &c.id == key)
            .ok_or_else(|| format!("clip not found: {key}"))?;
        if clip.track != "v1" {
            return Err("select a V1 shot to adjust its layers".into());
        }
        if crate::nesting::child_dir(&clip.asset_rel_path).is_some() {
            return Err("open the nested clip to adjust its layers".into());
        }
        let anchor_sec = clip.in_sec;
        let composition = &mut clip.composition;
        match self {
            Self::Add {
                asset, id, layout, ..
            } => {
                let a = visual(assets, asset)?;
                let mut layout = *layout;
                if layout.z.is_none() {
                    layout.z = Some(composition.next_z()?);
                }
                layout.scale.get_or_insert(OVERLAY_SCALE);
                composition.layers.push(Layer {
                    id: id
                        .clone()
                        .unwrap_or_else(|| format!("layer_{}", Uuid::new_v4().simple())),
                    asset_id: a.id.clone(),
                    asset_rel_path: a.rel_path.clone(),
                    anchor_sec,
                    layout,
                    extra: Default::default(),
                });
            }
            Self::Set {
                id, layout, manual, ..
            } => {
                if layout.empty() {
                    return Err("supply --x, --y, --scale or --z".into());
                }
                let authored = composition.layout_mut(id)?;
                if *manual {
                    composition
                        .overrides
                        .entry(id.clone())
                        .or_default()
                        .apply(layout);
                } else {
                    authored.apply(layout);
                }
            }
            Self::Reset { id, .. } => {
                composition.layout_mut(id)?;
                composition.overrides.remove(id);
            }
            Self::Remove { id, .. } => {
                if id == BASE {
                    return Err("the base is part of the shot".into());
                }
                composition.layout_mut(id)?;
                composition.layers.retain(|l| l.id != *id);
                composition.overrides.remove(id);
            }
            Self::Replace { id, asset, .. } => {
                let a = visual(assets, asset)?;
                if id == BASE {
                    replace_base(clip, a)?;
                } else {
                    let layer = composition
                        .layers
                        .iter_mut()
                        .find(|l| l.id == *id)
                        .ok_or_else(|| format!("layer not found: {id}"))?;
                    layer.asset_id = a.id.clone();
                    layer.asset_rel_path = a.rel_path.clone();
                }
            }
        }
        Ok(())
    }
}

fn visual<'a>(assets: &'a [Asset], key: &str) -> Result<&'a Asset, String> {
    let asset = project::find_asset(assets, key)?;
    if asset.reference_rejected {
        return Err("restore the rejected image to Core before adding it as a layer".into());
    }
    if asset.media_kind == MediaKind::Audio {
        return Err("a layer must be an image or a video".into());
    }
    Ok(asset)
}

fn replace_base(clip: &mut TimelineClip, source: &Asset) -> Result<(), String> {
    if source.media_kind != MediaKind::Video {
        return Err("the base of a V1 shot must be a video".into());
    }
    let duration = source
        .duration_ms
        .ok_or("cannot verify replacement video duration")? as f64
        / 1000.0;
    if duration + 0.001 < clip.in_sec + clip.duration_sec {
        return Err(
            "replacement is shorter than the shot's source range; trim the shot first".into(),
        );
    }
    clip.asset_rel_path = source.rel_path.clone();
    clip.asset_id = source.id.clone();
    Ok(())
}

#[cfg(test)]
mod tests {
    use crate::edit::{self, Edit};
    use crate::models::{Asset, CutTimeline};
    use serde_json::json;

    #[test]
    fn monitor_projects_only_v1_in_stable_export_order_without_editing_the_cut() {
        let cut: CutTimeline = serde_json::from_value(json!({
            "layers":{"shot":[{"assetId":"ignored"}]},
            "clips":[
                {"id":"shot","track":"v1","assetId":"take","assetRelPath":"main.mp4",
                 "startSec":1.,"inSec":0.5,"durationSec":2.,
                 "composition":{
                    "base":{"x":33.,"z":1},
                    "layers":[
                        {"id":"still","assetId":"badge","assetRelPath":"badge.png"},
                        {"id":"plate","assetId":"background","assetRelPath":"bg.mov",
                         "anchorSec":0.25,"layout":{"scale":80.,"x":12.}}
                    ],
                    "overrides":{"plate":{"x":20.,"z":-1},"base":{"y":60.}}
                 }},
                {"id":"audio","track":"a1","assetId":"take","assetRelPath":"main.mp4",
                 "startSec":0.,"inSec":0.,"durationSec":3.}
            ]
        }))
        .unwrap();
        let original = serde_json::to_value(&cut).unwrap();
        let layers = super::for_monitor(&cut);
        assert_eq!(layers["shot"][0].asset_rel_path, "bg.mov");
        assert_eq!(
            serde_json::to_value(&layers).unwrap(),
            json!({"shot":[
                {"id":"plate","assetId":"background","anchorSec":0.25,"x":20.,"y":50.,"scale":80.,"z":-1,"manual":{"x":20.,"z":-1}},
                {"id":"base","assetId":"take","anchorSec":0.,"x":33.,"y":60.,"scale":100.,"z":1,"manual":{"y":60.}},
                {"id":"still","assetId":"badge","anchorSec":0.,"x":50.,"y":50.,"scale":35.,"z":1}
            ]})
        );
        assert_eq!(serde_json::to_value(&cut).unwrap(), original);
    }

    #[test]
    fn desktop_manual_placement_survives_a_source_swap_and_resets_cleanly() {
        let mut cut:CutTimeline=serde_json::from_value(json!({
           "clips":[
             {"id":"picture","track":"v1","assetId":"take","assetRelPath":"old.mp4","linkId":"pair","startSec":0.0,"inSec":0.5,"durationSec":1.5,"notes":"keep"},
             {"id":"audio","track":"a1","assetId":"take","assetRelPath":"old.mp4","linkId":"pair","startSec":0.0,"inSec":0.5,"durationSec":1.5}
           ]
        })).unwrap();
        let original = serde_json::to_value(&cut).unwrap();
        let apply = |cut: &mut CutTimeline, command: serde_json::Value| {
            let request: Edit =
                serde_json::from_value(json!({"op":"layer","command":command})).unwrap();
            edit::apply(cut, &request, &[]).unwrap();
        };
        apply(
            &mut cut,
            json!({"action":"set","id":"base","clip":"picture","scale":85.0,"manual":true}),
        );
        apply(
            &mut cut,
            json!({"action":"set","id":"base","clip":"picture","x":72,"manual":true}),
        );
        let swap=serde_json::from_value::<Edit>(json!({"op":"layer","command":{"action":"replace","id":"base","clip":"picture","asset":"new"}})).unwrap();
        let replacement: Asset=serde_json::from_value(json!({
            "id":"new","relPath":"new.mp4","name":"new.mp4","mediaKind":"video","durationMs":2000,
            "status":"ready","sizeBytes":100,"mtimeMs":0,"canvasX":1.0,"canvasY":2.0,"picked":false,"note":""
        })).unwrap();
        assert!(swap.needs_assets());
        edit::apply(&mut cut, &swap, &[replacement]).unwrap();
        let add:Edit=serde_json::from_value(json!({"op":"layer","command":{"action":"add","clip":"picture","asset":"badge","id":"face"}})).unwrap();
        assert!(add.needs_assets());
        let adjusted = serde_json::to_value(&cut).unwrap();
        assert_eq!(
            adjusted["clips"][0]["composition"],
            json!({"overrides":{"base":{"x":72.0,"scale":85.0}}})
        );
        assert_eq!(adjusted["clips"][1], original["clips"][1]);
        apply(
            &mut cut,
            json!({"action":"reset","clip":"picture","id":"base"}),
        );
        let mut expected = original;
        expected["clips"][0]["assetId"] = json!("new");
        expected["clips"][0]["assetRelPath"] = json!("new.mp4");
        assert_eq!(serde_json::to_value(&cut).unwrap(), expected);
    }
}
