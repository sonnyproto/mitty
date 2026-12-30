//! Keep edited languages independent: an empty track suppresses inherited
//! cues, whereas removing an override makes those cues live again.
use super::*;

const ORIGINAL: &str = "und";

pub(crate) fn validate_language(language: &str) -> Result<(), String> {
    let mut parts = language.split('-');
    let base = parts.next().unwrap_or_default();
    if language.len() <= 35
        && (2..=3).contains(&base.len())
        && base.bytes().all(|b| b.is_ascii_lowercase())
        && parts.all(|part| {
            (2..=8).contains(&part.len())
                && part
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        })
    {
        Ok(())
    } else {
        Err("Use a lowercase subtitle language code such as en, zh-hans or pt-br.".into())
    }
}

impl SubtitleTrack {
    pub(crate) fn language(&self) -> &str {
        self.language.as_deref().unwrap_or(ORIGINAL)
    }

    pub(crate) fn track(&self, language: &str) -> Option<&Self> {
        if self.language() == language {
            Some(self)
        } else {
            self.translations.get(language)
        }
    }

    pub(crate) fn tracks(&self) -> impl Iterator<Item = (&str, &Self)> {
        std::iter::once((self.language(), self)).chain(
            self.translations
                .iter()
                .map(|(code, track)| (code.as_str(), track)),
        )
    }

    pub(crate) fn has_cues(&self) -> bool {
        self.tracks().any(|(_, track)| !track.cues.is_empty())
    }

    pub(crate) fn each_mut(&mut self, mut visit: impl FnMut(&mut Self)) {
        visit(self);
        for track in self.translations.values_mut() {
            visit(track);
        }
    }

    fn owns(&self, language: &str) -> bool {
        if language == self.language() {
            !self.inherit
        } else {
            self.translations.contains_key(language)
        }
    }

    fn check_translation(&self, language: &str) -> Result<(), String> {
        if self.inherit || !self.translations.is_empty() {
            return Err("A translation must contain just one caption track.".into());
        }
        if self
            .language
            .as_deref()
            .is_some_and(|label| label != language)
        {
            return Err(format!("The track language does not match {language}."));
        }
        self.validate_cues()
    }

    pub fn validate(&self) -> Result<(), String> {
        validate_language(self.language())?;
        if self.inherit && !self.cues.is_empty() {
            return Err("Automatic captions cannot also contain saved cues.".into());
        }
        self.validate_cues()?;
        for (language, track) in &self.translations {
            validate_language(language)?;
            if language == self.language() {
                return Err(format!("The original track already uses {language}."));
            }
            track.check_translation(language)?;
        }
        Ok(())
    }

    pub fn check_duration(&self, cut: &CutTimeline) -> Result<(), String> {
        let end = cut.duration_sec();
        for (language, track) in self.tracks() {
            let previous = cut.subtitles.as_deref().and_then(|old| old.track(language));
            track.check_cue_duration(end, previous)?;
        }
        Ok(())
    }

    fn automatic() -> Self {
        Self {
            inherit: true,
            ..Default::default()
        }
    }

    fn store(self, cut: &mut CutTimeline) -> Result<(), String> {
        self.validate()?;
        cut.subtitles = if self.inherit
            && self.language.is_none()
            && self.translations.is_empty()
            && self.extra.is_empty()
        {
            None
        } else {
            Some(self.into())
        };
        Ok(())
    }

    pub(crate) fn replace_primary(cut: &mut CutTimeline, mut track: Self) -> Result<(), String> {
        if let Some(previous) = cut.subtitles.as_ref() {
            if track.language.is_none() {
                track.language.clone_from(&previous.language);
            }
            if track.translations.is_empty() {
                track.translations.clone_from(&previous.translations);
            }
        }
        track.check_duration(cut)?;
        track.store(cut)
    }

    pub(crate) fn label_primary(cut: &mut CutTimeline, language: &str) -> Result<(), String> {
        validate_language(language)?;
        let mut tracks = cut
            .subtitles
            .as_deref()
            .cloned()
            .unwrap_or_else(Self::automatic);
        tracks.language = (language != ORIGINAL).then(|| language.to_owned());
        tracks.store(cut)
    }

    pub(crate) fn replace_language(
        cut: &mut CutTimeline,
        language: &str,
        track: Option<&Self>,
    ) -> Result<(), String> {
        validate_language(language)?;
        let mut tracks = cut
            .subtitles
            .as_deref()
            .cloned()
            .unwrap_or_else(Self::automatic);
        if let Some(track) = track {
            track.check_translation(language)?;
            track.check_cue_duration(cut.duration_sec(), tracks.track(language))?;
        }
        if language == tracks.language() {
            let mut primary = track.cloned().unwrap_or_else(Self::automatic);
            primary.language = tracks.language;
            primary.translations = tracks.translations;
            tracks = primary;
        } else if let Some(track) = track {
            tracks
                .translations
                .insert(language.to_owned(), track.clone());
        } else {
            tracks.translations.remove(language);
        }
        tracks.store(cut)
    }

    // A parent can label otherwise unlabelled source captions. An explicitly
    // named child language always stays separate from the other languages.
    fn projected_code<'a>(&self, language: &'a str, authored: Option<&'a Self>) -> &'a str {
        let label = authored.map_or(ORIGINAL, Self::language);
        if language == ORIGINAL
            && self.language() == ORIGINAL
            && !self.translations.contains_key(label)
        {
            label
        } else {
            language
        }
    }

    /// Compose a visible window of this child in the outer cut. Overrides
    /// belong to the outer document, never to other children already projected.
    pub(crate) fn project(
        &mut self,
        child: &Self,
        range: std::ops::Range<f64>,
        start: f64,
        prefix: &str,
        authored: Option<&Self>,
    ) -> usize {
        let mut count = 0;
        for (language, track) in child.tracks() {
            let code = child.projected_code(language, authored);
            // With no authored base or local sidecars, follow the first visible
            // primary language. Other children merge by code, not by position.
            if self.language.is_none()
                && self.cues.is_empty()
                && code != ORIGINAL
                && authored.is_none_or(|s| s.inherit && s.language.is_none())
                && language == child.language()
                && track
                    .cues
                    .iter()
                    .any(|cue| cue.end_sec > range.start && cue.start_sec < range.end)
            {
                if let Some(primary) = self.translations.remove(code) {
                    self.style = primary.style;
                    self.cues = primary.cues;
                    self.extra = primary.extra;
                }
                self.language = Some(code.to_owned());
            }
            if authored.is_some_and(|s| s.owns(code)) || track.cues.is_empty() {
                continue;
            }
            let dest = if self.language() == code {
                &mut *self
            } else {
                self.translations.entry(code.to_owned()).or_default()
            };
            for cue in &track.cues {
                let begin = cue.start_sec.max(range.start);
                let end = cue.end_sec.min(range.end);
                if end - begin <= 1e-9 {
                    continue;
                }
                dest.cues.push(SubtitleCue {
                    id: format!("{prefix}{}", cue.id),
                    start_sec: start + (begin - range.start),
                    end_sec: start + (end - range.start),
                    style: Some(cue.style.as_ref().unwrap_or(&track.style).clone()),
                    ..cue.clone()
                });
                count += 1;
            }
        }
        count
    }

    // Opening a nested block removes its authored caption source. Save those
    // languages at their visible cut times, leaving live sidecars unmaterialized.
    pub(crate) fn ungroup(cut: &mut CutTimeline, child: &Self, shown: &Self) {
        let mut outer = cut
            .subtitles
            .as_deref()
            .cloned()
            .unwrap_or_else(Self::automatic);
        for (language, _) in child.tracks() {
            let code = child.projected_code(language, cut.subtitles.as_deref());
            if outer.owns(code) {
                continue;
            }
            if !child.owns(language) {
                if outer.inherit && outer.language.is_none() && shown.language() == code {
                    outer.language.clone_from(&child.language);
                }
                continue;
            }
            let Some(track) = shown.track(code) else {
                continue;
            };
            let mut single = track.clone();
            single.translations.clear();
            if outer.language() == code
                || (outer.inherit && outer.language.is_none() && shown.language() == code)
            {
                single.language = (code != ORIGINAL).then(|| code.to_owned());
                single.translations = std::mem::take(&mut outer.translations);
                outer = single;
            } else {
                outer.translations.insert(code.to_owned(), single);
            }
        }
        if !outer.inherit || outer.language.is_some() || !outer.translations.is_empty() {
            cut.subtitles = Some(Arc::new(outer));
        }
    }
}
