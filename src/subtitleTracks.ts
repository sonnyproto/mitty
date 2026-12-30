import type { Edit } from "./control";
import { TimelineIndex } from "./timelineWindow.ts";
import type { SubtitleTrack, SubtitleCue } from "./types";

export interface SubtitleSelection {
  editing?: string;
  preview?: string[] | null;
}

export function separateTracks({ translations, inherit: _inherit, ...primary }: SubtitleTrack) {
  const original = primary.language ?? "und";
  return { original, tracks: { [original]: primary, ...translations } as Record<string, SubtitleTrack> };
}

// The confirmed snapshot remains unchanged until Rust accepts the edit.
export function projectSubtitleEdit(current: SubtitleTrack, edit: Edit): SubtitleTrack {
  if (edit.op === "subtitles") return { ...current, ...edit.subtitles };
  if (edit.op === "subtitlePrimaryLanguage") return { ...current, language: edit.language };
  if (edit.op !== "subtitleLanguage") return current;
  const translations = { ...current.translations };
  if (edit.subtitles) translations[edit.language] = edit.subtitles;
  else delete translations[edit.language];
  return { ...current, translations };
}

// The overlay stacks from the bottom. The transport reports reading order.
// Only index visible languages and share the editing index with S1.
export function captionSampler(tracks: Record<string, SubtitleTrack>, preview: string[] | null,
  editing: string, lane: TimelineIndex<SubtitleCue>) {
  const rows = (preview ?? []).map(code => ({
    code, style: tracks[code].style,
    index: code === editing ? lane : new TimelineIndex(tracks[code].cues),
  }));
  let previous: SubtitleCue[][] = [];
  let result = { cues: [] as SubtitleCue[], text: null as string | null };
  return (time: number, draft: SubtitleCue | null) => {
    const active = rows.map(({ code, index }) => index.at(time, draft && code === editing ? [draft] : []));
    if (active.every((list, i) => list.length === previous[i]?.length &&
      list.every((cue, j) => previous[i][j] === cue))) return result;
    previous = active;
    const cues: SubtitleCue[] = [];
    for (let i = rows.length - 1; i >= 0; --i) {
      const { code, style } = rows[i];
      for (const cue of active[i]) cues.push({ ...cue, id: code + ":" + cue.id, style: cue.style ?? style });
    }
    result = { cues, text: active.flat().map(cue => cue.text).join("\n") || null };
    return result;
  };
}
