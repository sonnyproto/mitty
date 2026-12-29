use crate::{cut_history::SharedCutState, subtitles};
use serde::{ser::SerializeMap, Serialize, Serializer};
use serde_json::{value::RawValue, Value};
use std::{
    io::{BufWriter, Write},
    path::Path,
};

// The desktop and headless dispatcher own their results. Only the client
// borrows JSON, from its already validated, newline-delimited socket frame.
pub(crate) type Reply = Result<Payload<'static>, String>;

#[derive(Debug, Serialize)]
#[serde(untagged)]
pub(crate) enum Payload<'a> {
    Json(Value),
    Cut(Box<CutReply>),
    Remote(&'a RawValue),
}

#[derive(Debug)]
pub(crate) struct CutReply {
    episode: String,
    scope: &'static str,
    act: Option<String>,
    state: SharedCutState,
    sidecars: Option<subtitles::SubtitleTrack>,
}

impl CutReply {
    pub(super) fn new(
        root: &Path,
        episode: &str,
        scope: &'static str,
        act: Option<String>,
        state: SharedCutState,
    ) -> Self {
        // Authored S1 (including an empty track) already lives in the snapshot.
        // Read sidecars afresh: they can change without changing its revision.
        let sidecars = state
            .cut
            .subtitles
            .is_none()
            .then(|| match &state.program {
                Some(program) => program
                    .cut
                    .subtitles
                    .as_deref()
                    .cloned()
                    .unwrap_or_default(),
                None => subtitles::effective(root, &state.cut),
            })
            .filter(|track| !track.cues.is_empty());
        Self {
            episode: episode.to_owned(),
            scope,
            act,
            state,
            sidecars,
        }
    }

    pub(crate) fn changed(&self) -> bool {
        self.state.changed
    }
}

impl Serialize for CutReply {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let cut = self.state.cut.as_ref();
        let mut data = serializer.serialize_map(None)?;
        data.serialize_entry("episode", &self.episode)?;
        data.serialize_entry("scope", self.scope)?;
        data.serialize_entry("act", &self.act)?;
        data.serialize_entry("revision", &self.state.revision)?;
        data.serialize_entry("cut", cut)?;
        if let Some(track) = cut.subtitles.as_deref().or(self.sidecars.as_ref()) {
            data.serialize_entry("subtitles", track)?;
        }
        data.end()
    }
}

pub(super) fn success(output: impl Write, data: Payload<'_>) -> Result<(), String> {
    #[derive(Serialize)]
    struct Success<'a> {
        ok: bool,
        data: Payload<'a>,
    }
    write_line(output, &Success { ok: true, data })
}

// Bound the scratch space for both the bridge and stdout independently of
// timeline length. Flush explicitly to catch a disconnected reader.
pub(crate) fn write_line(output: impl Write, message: &impl Serialize) -> Result<(), String> {
    let mut writer = BufWriter::with_capacity(64 * 1024, output);
    serde_json::to_writer(&mut writer, message).map_err(|e| e.to_string())?;
    writer
        .write_all(b"\n")
        .and_then(|_| writer.flush())
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{cut_history::CutState, project};
    use serde_json::json;

    #[test]
    fn cut_wire_format_matches_headless_and_legacy_clients() {
        let dir = tempfile::tempdir().unwrap();
        let state = CutState {
            cut: serde_json::from_value(json!({
                "custom": {"z": 9, "a": "猫\n".repeat(25000)},
                "clips": [{
                    "id":"v", "assetId":"asset", "assetRelPath":"x.mov", "track":"v1",
                    "inSec":0.125, "startSec":0., "durationSec":5., "note":"custom"
                }],
                "subtitles": {"cues":[{"id":"s", "startSec":0., "endSec":1., "text":"你好\n🎬"}]}
            }))
            .unwrap(),
            can_undo: true,
            can_redo: false,
        };
        let expected = json!({
            "episode":"ep", "scope":"act", "act":"开场",
            "revision":project::revision(&state.cut),
            "cut":state.cut, "subtitles":state.cut.subtitles
        });
        let payload = Payload::Cut(Box::new(CutReply::new(
            dir.path(),
            "ep",
            "act",
            Some("开场".into()),
            state.into(),
        )));
        let mut wire = Vec::new();
        write_line(&mut wire, &Ok::<_, String>(&payload)).unwrap();
        assert!(wire.len() > 64 * 1024);
        assert_eq!(wire.iter().filter(|&&b| b == b'\n').count(), 1);
        assert_eq!(
            serde_json::from_slice::<Value>(&wire).unwrap(),
            json!({"Ok":expected})
        );

        let raw: Result<&RawValue, String> = serde_json::from_slice(&wire).unwrap();
        let (mut local, mut remote) = (Vec::new(), Vec::new());
        success(&mut local, payload).unwrap();
        success(&mut remote, Payload::Remote(raw.unwrap())).unwrap();
        assert_eq!(remote, local);
        assert_eq!(
            serde_json::from_slice::<Value>(&local).unwrap(),
            json!({"ok":true,"data":expected})
        );
    }
}
